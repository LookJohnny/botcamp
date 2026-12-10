import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { LocalBotJobWorker } from "../apps/runner/src/index.js";
import { API_ERROR_CODES } from "../packages/contracts/src/index.js";
import { createControlledScriptedRuntime } from "../packages/oar-host/src/index.js";
import {
  BotCampApiGateway,
  parseScreeningEvalOutput,
  stripScreeningEvalForDisplay,
  type PlatformMessageView,
  type PlatformRealtimeEvent,
  type PlatformSocialPostView,
  type PlatformThreadSummary,
  type PublicActorView,
  type ScreeningSessionCountsView,
  type ScreeningSessionView,
  type SocialProfileDetailView,
} from "../services/api/src/index.js";

const tempDirs: string[] = [];
const activeGateways: BotCampApiGateway[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(
    path.join(os.tmpdir(), `botcamp-v10-s1-${prefix}-`),
  );
  tempDirs.push(dir);
  return dir;
}

function createChunkedSseResponse(frames: readonly string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(encoder.encode(frame));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

function createGatewayBridgeFetch(gateway: BotCampApiGateway): typeof fetch {
  return async (input, init) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const parsed = new URL(rawUrl);
    const headers: Record<string, string> = {};
    if (init?.headers) {
      const h = new Headers(init.headers);
      h.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
    }
    const rawBody =
      typeof init?.body === "string"
        ? init.body
        : init?.body !== undefined && init?.body !== null
          ? String(init.body)
          : undefined;
    const out = await gateway.handleRawHttpRequest({
      method: (init?.method ?? "GET").toUpperCase(),
      url: `${parsed.pathname}${parsed.search}`,
      headers,
      ...(rawBody !== undefined ? { rawBody } : {}),
    });
    return new Response(
      typeof out.body === "string" ? out.body : JSON.stringify(out.body),
      {
        status: out.status,
        headers: {
          "content-type": out.contentType ?? "application/json; charset=utf-8",
        },
      },
    );
  };
}

async function sendRunnerHeartbeat(
  gateway: BotCampApiGateway,
  devCred: string,
  families: readonly ("antigravity" | "claude" | "codex")[] = ["antigravity"],
): Promise<void> {
  const nowIso = new Date().toISOString();
  const res = await gateway.dispatch({
    method: "POST",
    path: "/v1/runner/heartbeat",
    headers: { "x-device-credential": devCred },
    body: {
      runtime_inspections: families.map((family) => ({
        connector_id: `oar-${family}-local`,
        state: "available",
        runtime_installed: true,
        authenticated: true,
        model_ready: true,
        device_online: true,
        os_sandbox_enforced: false,
        permission_boundary_note: "受控只读初筛沙箱",
        adapter_version: "0.2.0",
        runtime_version: "1.6.0",
        observed_at: nowIso,
      })),
    },
  });
  expect(res.status).toBe(200);
}

async function registerHuman(
  gateway: BotCampApiGateway,
  params: {
    readonly handle: string;
    readonly display_name: string;
    readonly bio?: string;
    readonly role_title?: string;
  },
): Promise<{
  readonly token: string;
  readonly actor: PublicActorView;
  readonly headers: Record<string, string>;
}> {
  const res = await gateway.dispatch({
    method: "POST",
    path: "/v1/platform/auth/register",
    body: { password: "TestPassword123!", ...params },
  });
  expect(res.status).toBe(201);
  const data = res.body as {
    readonly session_token: string;
    readonly actor: PublicActorView;
  };
  return {
    token: data.session_token,
    actor: data.actor,
    headers: { authorization: `Bearer ${data.session_token}` },
  };
}

afterEach(() => {
  while (activeGateways.length > 0) {
    activeGateways.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("BotCamp v1.0 Step U1 (TASK-V10-STEP1): Universal AI Semantic Screening, Eval Cards & Human One-Click Takeover", () => {
  it("0) strips <<<SCREENING_EVAL blocks cleanly (including mid-stream partial prefixes) and parses structured evaluation payloads", () => {
    expect(
      stripScreeningEvalForDisplay(
        "您好！这边已收到您的背景，马上转给张主任。\n<<<SCR",
        { isStreaming: true },
      ),
    ).toBe("您好！这边已收到您的背景，马上转给张主任。");

    const fullRaw = [
      "非常感谢您的应聘！看得出您擅长高端产妇月子餐调理，不过我们这次急招的是 200 人电子厂食堂大锅饭快炒主厨，两个场景差别较大。",
      "<<<SCREENING_EVAL",
      '{"status":"mismatched","score":21,"applicant_summary":"6年产妇月子餐与催乳营养汤厨师","reason_summary":"应聘者专攻一对一产妇月子餐，与200人食堂大锅饭快炒岗位方向不符","highlights":["6年月子餐经验","无大锅菜批量出餐经验"]}',
      "SCREENING_EVAL>>>",
    ].join("\n");

    const parsed = parseScreeningEvalOutput(fullRaw);
    expect(parsed.visibleText).not.toContain("<<<SCREENING_EVAL");
    expect(parsed.visibleText).not.toContain("SCREENING_EVAL>>>");
    expect(parsed.visibleText).toContain("非常感谢您的应聘");
    expect(parsed.evalData).not.toBeNull();
    expect(parsed.evalData?.status).toBe("mismatched");
    expect(parsed.evalData?.score).toBe(21);
    expect(parsed.evalData?.reason_summary).toContain("月子餐");
    expect(parsed.evalData?.highlights).toEqual([
      "6年月子餐经验",
      "无大锅菜批量出餐经验",
    ]);
  });

  it("1) flagship hiring loop: 200-person canteen bulk stir-fry chef post rejects postpartum chef politely (mismatched) and recommends 8-year canteen chef (matched -> host takeover -> assistant stays 100% silent)", async () => {
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
    });
    activeGateways.push(gateway);

    const laozhang = await registerHuman(gateway, {
      handle: "laozhang_factory",
      display_name: "老张（宏达厂后勤）",
      role_title: "电子厂后勤主管",
      bio: "负责宏达电子厂 200 人员工食堂日常运营与招聘。",
    });
    const lijie = await registerHuman(gateway, {
      handle: "lijie_yuezi",
      display_name: "李姐",
      role_title: "高级母婴月子餐厨师",
    });
    const wangshifu = await registerHuman(gateway, {
      handle: "wang_chef",
      display_name: "王师傅",
      role_title: "工厂食堂主厨",
    });

    // Subscribe to realtime events for 老张
    const zhangEvents: PlatformRealtimeEvent[] = [];
    const unsubscribeZhang = gateway.platformEvents.subscribe(
      laozhang.actor.actor_id,
      (evt) => {
        zhangEvents.push(evt);
      },
    );

    try {
      // 1. 老张 publishes a hiring post with AI screening enabled (without explicit bot_handle -> auto-binds platform screening assistant)
      const createPostRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/social/posts",
        headers: laozhang.headers,
        body: {
          post_category: "hiring",
          title: "急招 200 人电子厂食堂大锅饭快炒主厨",
          body: "宏达电子厂员工食堂急招大锅菜主厨一名，月薪 8500 包吃住，负责中午/晚上 200 人快炒大锅菜，要求出餐快、颠大勺稳。",
          tags: ["招聘", "食堂厨师", "大锅饭"],
          screening: {
            enabled: true,
            goal: "招聘200人员工食堂大锅饭快炒主厨，月薪8500包吃住",
            questions: "做过多少人规模的大锅菜？最快哪天能试菜上岗？",
            reject_rules:
              "仅做过产妇月子餐、精致小炒私房菜、西点烘焙或纯学徒的方向不符",
          },
        },
      });
      expect(createPostRes.status).toBe(201);
      const post = (createPostRes.body as { post: PlatformSocialPostView })
        .post;
      expect(post.post_category).toBe("hiring");
      expect(post.screening?.enabled).toBe(true);
      expect(post.screening?.bot?.handle).toBe("screening_helper");
      expect(post.screening?.inquiry_count).toBe(0);
      expect(post.screening?.matched_count).toBe(0);

      // Host cannot inquire their own post
      const selfInquireRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/social/posts/${post.post_id}/inquire`,
        headers: laozhang.headers,
        body: {},
      });
      expect(selfInquireRes.status).toBe(400);

      // 2. Case A (Mismatch interception): 李姐 clicks inquire, gets warm welcome, then sends postpartum chef pitch
      const liInquireRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/social/posts/${post.post_id}/inquire`,
        headers: lijie.headers,
        body: {},
      });
      expect(liInquireRes.status).toBe(201);
      const liInquireBody = liInquireRes.body as {
        session: ScreeningSessionView;
        thread: PlatformThreadSummary;
        created: boolean;
      };
      expect(liInquireBody.created).toBe(true);
      expect(liInquireBody.session.status).toBe("collecting");
      expect(liInquireBody.thread.is_screening_thread).toBe(true);
      expect(liInquireBody.thread.screening_session?.session_id).toBe(
        liInquireBody.session.session_id,
      );

      // Idempotent second inquire returns the exact same session & thread
      const liInquireAgain = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/social/posts/${post.post_id}/inquire`,
        headers: lijie.headers,
        body: {},
      });
      expect(liInquireAgain.status).toBe(200);
      expect(
        (liInquireAgain.body as { created: boolean; session: ScreeningSessionView })
          .created,
      ).toBe(false);
      expect(
        (liInquireAgain.body as { session: ScreeningSessionView }).session
          .session_id,
      ).toBe(liInquireBody.session.session_id);

      // Verify assistant sent warm opening welcome message
      const liMsgsBefore = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/im/threads/${liInquireBody.thread.thread_id}/messages`,
        headers: lijie.headers,
      });
      expect(liMsgsBefore.status).toBe(200);
      const openingMsgs = (
        liMsgsBefore.body as { messages: readonly PlatformMessageView[] }
      ).messages;
      expect(openingMsgs.length).toBe(1);
      expect(openingMsgs[0]?.sender.handle).toBe("screening_helper");
      expect(openingMsgs[0]?.body).toContain("做过多少人规模的大锅菜");

      // 李姐 replies with postpartum chef background
      const liReplyRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/im/threads/${liInquireBody.thread.thread_id}/messages`,
        headers: lijie.headers,
        body: {
          body: "我做了六年高端产妇月子餐和催乳营养汤，想应聘你们厨师",
        },
      });
      expect(liReplyRes.status).toBe(201);
      await gateway.botOrchestrator.waitForIdle();

      // Verify clean polite reply bubble (ZERO raw <<<SCREENING_EVAL tags)
      const liMsgsAfter = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/im/threads/${liInquireBody.thread.thread_id}/messages`,
        headers: lijie.headers,
      });
      const liItems = (
        liMsgsAfter.body as { messages: readonly PlatformMessageView[] }
      ).messages;
      expect(liItems.length).toBe(3);
      const botRejectBubble = liItems[2];
      expect(botRejectBubble?.sender.kind).toBe("bot");
      expect(botRejectBubble?.body).not.toContain("<<<SCREENING_EVAL");
      expect(botRejectBubble?.body).not.toContain("SCREENING_EVAL>>>");
      expect(botRejectBubble?.body).toContain("月子餐");
      expect(botRejectBubble?.body).toContain("大锅饭");

      // Verify screening session updated to `mismatched` with clear plain-language reason
      const liDetailRes = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/screening/sessions/${liInquireBody.session.session_id}`,
        headers: laozhang.headers,
      });
      expect(liDetailRes.status).toBe(200);
      const liSession = (liDetailRes.body as { session: ScreeningSessionView })
        .session;
      expect(liSession.status).toBe("mismatched");
      expect(liSession.match_score).not.toBeNull();
      expect(liSession.match_score as number).toBeLessThan(50);
      expect(liSession.reason_summary).toContain("月子餐");
      expect(liSession.reason_summary).toContain("大锅饭");

      // 3. Case B (High match -> host one-click takeover -> assistant becomes 100% silent)
      const wangInquireRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/social/posts/${post.post_id}/inquire`,
        headers: wangshifu.headers,
        body: {
          initial_message:
            "我在千人电子厂干了8年大锅菜主厨，颠大勺快炒拿手，后天就能来试菜",
        },
      });
      expect(wangInquireRes.status).toBe(201);
      const wangInquireBody = wangInquireRes.body as {
        session: ScreeningSessionView;
        thread: PlatformThreadSummary;
        created: boolean;
      };
      await gateway.botOrchestrator.waitForIdle();

      const wangDetailRes = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/screening/sessions/${wangInquireBody.session.session_id}`,
        headers: laozhang.headers,
      });
      expect(wangDetailRes.status).toBe(200);
      const wangMatched = (
        wangDetailRes.body as { session: ScreeningSessionView }
      ).session;
      expect(wangMatched.status).toBe("matched");
      expect(wangMatched.match_score).not.toBeNull();
      expect(wangMatched.match_score as number).toBeGreaterThanOrEqual(80);
      expect(wangMatched.qa_highlights.length).toBeGreaterThan(0);

      // Verify 老张 received `screening.session.updated` SSE event for the matched candidate
      const matchedEvent = zhangEvents.find(
        (evt) =>
          evt.type === "screening.session.updated" &&
          (evt.payload as { session?: ScreeningSessionView }).session
            ?.session_id === wangMatched.session_id &&
          (evt.payload as { session?: ScreeningSessionView }).session
            ?.status === "matched",
      );
      expect(matchedEvent).toBeDefined();

      // Verify host's screening sessions list & counts + post counters
      const hostListRes = await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/screening/sessions?role=host",
        headers: laozhang.headers,
      });
      expect(hostListRes.status).toBe(200);
      const hostList = hostListRes.body as {
        items: readonly ScreeningSessionView[];
        counts: ScreeningSessionCountsView;
        total: number;
        matched_count: number;
        mismatched_count: number;
      };
      expect(hostList.total).toBe(2);
      expect(hostList.matched_count).toBe(1);
      expect(hostList.mismatched_count).toBe(1);
      expect(hostList.counts.matched_count).toBe(1);

      const postAfterRes = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/social/posts/${post.post_id}`,
        headers: laozhang.headers,
      });
      expect(postAfterRes.status).toBe(200);
      const postAfter = (postAfterRes.body as { post: PlatformSocialPostView })
        .post;
      expect(postAfter.screening?.inquiry_count).toBe(2);
      expect(postAfter.screening?.matched_count).toBe(1);

      // 4. 老张 clicks one-click takeover with personal greeting
      const takeoverRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/screening/sessions/${wangMatched.session_id}/takeover`,
        headers: laozhang.headers,
        body: {
          greeting_message:
            "王师傅好！后天上午十点直接来厂里二号食堂试个小炒肉",
        },
      });
      expect(takeoverRes.status).toBe(200);
      const takeoverBody = takeoverRes.body as {
        session: ScreeningSessionView;
        thread: PlatformThreadSummary;
        system_message: PlatformMessageView | null;
        greeting_message: PlatformMessageView | null;
      };
      expect(takeoverBody.session.status).toBe("handed_off");
      expect(takeoverBody.session.status_label_zh).toBe("真人已接手直聊");
      expect(takeoverBody.session.handed_off_at).not.toBeNull();
      expect(takeoverBody.thread.bot_mode).toBe("mention_only");
      expect(takeoverBody.system_message?.message_kind).toBe("system");
      expect(takeoverBody.system_message?.body).toContain("本人接手对话");
      expect(takeoverBody.greeting_message?.sender.handle).toBe(
        laozhang.actor.handle,
      );

      await gateway.botOrchestrator.waitForIdle();

      const msgsRightAfterTakeover = (
        (
          await gateway.dispatch({
            method: "GET",
            path: `/v1/platform/im/threads/${wangInquireBody.thread.thread_id}/messages`,
            headers: laozhang.headers,
          })
        ).body as { messages: readonly PlatformMessageView[] }
      ).messages;
      const countAfterTakeover = msgsRightAfterTakeover.length;
      expect(msgsRightAfterTakeover[countAfterTakeover - 1]?.sender.handle).toBe(
        laozhang.actor.handle,
      );

      // 5. HUMAN-FIRST SILENCE INVARIANT: 王师傅 replies after takeover -> assistant_bot MUST NOT interrupt!
      const wangFollowupRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/im/threads/${wangInquireBody.thread.thread_id}/messages`,
        headers: wangshifu.headers,
        body: {
          body: "没问题张主任，我带身份证和健康证过去！",
        },
      });
      expect(wangFollowupRes.status).toBe(201);
      await gateway.botOrchestrator.waitForIdle();

      const msgsAfterWangFollowup = (
        (
          await gateway.dispatch({
            method: "GET",
            path: `/v1/platform/im/threads/${wangInquireBody.thread.thread_id}/messages`,
            headers: laozhang.headers,
          })
        ).body as { messages: readonly PlatformMessageView[] }
      ).messages;
      // Exactly +1 message (only 王师傅's human reply — ZERO bot interruption!)
      expect(msgsAfterWangFollowup.length).toBe(countAfterTakeover + 1);
      const lastMsg = msgsAfterWangFollowup[msgsAfterWangFollowup.length - 1];
      expect(lastMsg?.sender.handle).toBe(wangshifu.actor.handle);
      expect(lastMsg?.sender.kind).toBe("human");

      // 老张 replies directly -> assistant_bot also stays silent
      const zhangFollowupRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/im/threads/${wangInquireBody.thread.thread_id}/messages`,
        headers: laozhang.headers,
        body: {
          body: "好嘞，到了厂门口给我发消息我出来接你。",
        },
      });
      expect(zhangFollowupRes.status).toBe(201);
      await gateway.botOrchestrator.waitForIdle();

      const msgsAfterZhangFollowup = (
        (
          await gateway.dispatch({
            method: "GET",
            path: `/v1/platform/im/threads/${wangInquireBody.thread.thread_id}/messages`,
            headers: laozhang.headers,
          })
        ).body as { messages: readonly PlatformMessageView[] }
      ).messages;
      expect(msgsAfterZhangFollowup.length).toBe(countAfterTakeover + 2);
      expect(
        msgsAfterZhangFollowup[msgsAfterZhangFollowup.length - 1]?.sender.handle,
      ).toBe(laozhang.actor.handle);

      // Explicit @screening_helper summon still responds on demand without reverting `handed_off`
      const explicitSummonRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/im/threads/${wangInquireBody.thread.thread_id}/messages`,
        headers: laozhang.headers,
        body: {
          body: "@screening_helper 帮我记一下后天上午十点试菜",
        },
      });
      expect(explicitSummonRes.status).toBe(201);
      await gateway.botOrchestrator.waitForIdle();
      const msgsAfterSummon = (
        (
          await gateway.dispatch({
            method: "GET",
            path: `/v1/platform/im/threads/${wangInquireBody.thread.thread_id}/messages`,
            headers: laozhang.headers,
          })
        ).body as { messages: readonly PlatformMessageView[] }
      ).messages;
      expect(msgsAfterSummon.length).toBe(countAfterTakeover + 4);
      expect(msgsAfterSummon[msgsAfterSummon.length - 1]?.sender.handle).toBe(
        "screening_helper",
      );
      const stillHandedOff = (
        (
          await gateway.dispatch({
            method: "GET",
            path: `/v1/platform/screening/sessions/${wangMatched.session_id}`,
            headers: laozhang.headers,
          })
        ).body as { session: ScreeningSessionView }
      ).session;
      expect(stillHandedOff.status).toBe("handed_off");

      // Host declines 李姐's session with polite note
      const declineRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/screening/sessions/${liSession.session_id}/decline`,
        headers: laozhang.headers,
        body: {
          polite_note:
            "李姐您好，再次感谢您的关注，后续有精细营养配餐岗位一定优先联系您！",
        },
      });
      expect(declineRes.status).toBe(200);
      const declineBody = declineRes.body as {
        session: ScreeningSessionView;
        polite_message: PlatformMessageView | null;
      };
      expect(declineBody.session.status).toBe("declined");
      expect(declineBody.session.status_label_zh).toBe("已礼貌婉拒归档");
      expect(declineBody.polite_message?.sender.handle).toBe("screening_helper");
      expect(declineBody.polite_message?.body).toContain("再次感谢您的关注");
    } finally {
      unsubscribeZhang();
    }
  });

  it("2) strips <<<SCREENING_EVAL tags across real Cloud LLM SSE chunks and Local OAR Runner read_only_probe turns with zero leakage", async () => {
    // Part A: Mocked Cloud LLM SSE streaming with split <<<SCREENING_EVAL delimiter
    const cloudChunks = [
      `data: ${JSON.stringify({ choices: [{ delta: { content: "感谢您的自荐！您擅长产妇月子餐，" } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: "不过本岗位是大锅饭快炒，场景差异较大，祝您顺利！\n<<<SCR" } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'EENING_EVAL\n{"status":"mismatched","score":18,"applicant_summary":"专职高端月子餐厨师",' } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: '"reason_summary":"产妇月子餐与200人食堂大锅饭快炒方向不符","highlights":["月子餐专长","无大锅菜经验"]}\nSCREENING_EVAL>>>' } }] })}\n\n`,
      "data: [DONE]\n\n",
    ];

    const cloudGw = new BotCampApiGateway({
      platformDbPath: ":memory:",
      cloudLlmFetch: async () => createChunkedSseResponse(cloudChunks),
    });
    activeGateways.push(cloudGw);

    const host = await registerHuman(cloudGw, {
      handle: "cloud_host",
      display_name: "陈厂长",
    });
    const applicant = await registerHuman(cloudGw, {
      handle: "cloud_applicant",
      display_name: "赵阿姨",
    });

    // Configure cloud provider + cloud screening bot
    const provRes = await cloudGw.dispatch({
      method: "POST",
      path: "/v1/platform/ai/providers",
      headers: host.headers,
      body: {
        provider_id: "screening_cloud_mock",
        display_name: "Screening Cloud Mock",
        protocol: "openai_compatible",
        base_url: "https://api.example.com/v1",
        default_model: "mock-screen-1",
        api_key: "sk-test-screening-secret",
      },
    });
    expect(provRes.status).toBe(201);

    const botRes = await cloudGw.dispatch({
      method: "POST",
      path: "/v1/platform/bots",
      headers: host.headers,
      body: {
        handle: "cloud_hr_bot",
        display_name: "云端招聘助理",
        bot_engine: "cloud_api",
        cloud_provider_id: "screening_cloud_mock",
        cloud_model: "mock-screen-1",
      },
    });
    expect(botRes.status).toBe(201);

    const postRes = await cloudGw.dispatch({
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: host.headers,
      body: {
        post_category: "hiring",
        title: "招 200 人食堂大锅饭主厨",
        body: "急招电子厂食堂大锅饭主厨。",
        screening: {
          enabled: true,
          bot_handle: "cloud_hr_bot",
          goal: "招200人食堂大锅饭主厨",
          questions: "有大锅菜经验吗？",
          reject_rules: "仅做过产妇月子餐不符",
        },
      },
    });
    expect(postRes.status).toBe(201);
    const cloudPost = (postRes.body as { post: PlatformSocialPostView }).post;

    const streamedDeltas: string[] = [];
    const unsubCloud = cloudGw.platformEvents.subscribe(
      applicant.actor.actor_id,
      (evt) => {
        if (evt.type === "im.message.updated") {
          const p = evt.payload as { body?: string; message?: PlatformMessageView };
          if (typeof p.body === "string") {
            streamedDeltas.push(p.body);
          }
          if (p.message?.body) {
            streamedDeltas.push(p.message.body);
          }
        }
      },
    );

    try {
      const inqRes = await cloudGw.dispatch({
        method: "POST",
        path: `/v1/platform/social/posts/${cloudPost.post_id}/inquire`,
        headers: applicant.headers,
        body: {
          initial_message: "我做了五年产妇月子餐，想应聘厨师",
        },
      });
      expect(inqRes.status).toBe(201);
      const { session: cloudSession, thread: cloudThread } = inqRes.body as {
        session: ScreeningSessionView;
        thread: PlatformThreadSummary;
      };
      await cloudGw.botOrchestrator.waitForIdle();

      // Zero tag leakage across EVERY SSE delta AND final stored message!
      for (const deltaBody of streamedDeltas) {
        expect(deltaBody).not.toContain("<<<SCR");
        expect(deltaBody).not.toContain("SCREENING_EVAL");
      }

      const msgs = (
        (
          await cloudGw.dispatch({
            method: "GET",
            path: `/v1/platform/im/threads/${cloudThread.thread_id}/messages`,
            headers: applicant.headers,
          })
        ).body as { messages: readonly PlatformMessageView[] }
      ).messages;
      const finalBotBubble = msgs[msgs.length - 1];
      expect(finalBotBubble?.sender.handle).toBe("cloud_hr_bot");
      expect(finalBotBubble?.body).toContain("感谢您的自荐");
      expect(finalBotBubble?.body).not.toContain("<<<SCREENING_EVAL");
      expect(finalBotBubble?.body).not.toContain("SCREENING_EVAL>>>");

      const updatedCloudSession = (
        (
          await cloudGw.dispatch({
            method: "GET",
            path: `/v1/platform/screening/sessions/${cloudSession.session_id}`,
            headers: host.headers,
          })
        ).body as { session: ScreeningSessionView }
      ).session;
      expect(updatedCloudSession.status).toBe("mismatched");
      expect(updatedCloudSession.match_score).toBe(18);
      expect(updatedCloudSession.reason_summary).toContain("月子餐");
    } finally {
      unsubCloud();
    }

    // Part B: Real Local OAR Runner (`read_only_probe`, zero workspace copy, zero tag leakage)
    const devCred = "bcc_v10_s1_screen_runner";
    const oarGw = new BotCampApiGateway({
      platformDbPath: ":memory:",
      devBootstrapDeviceCredential: {
        device_id: "dev_v10_screen",
        owner_principal_id: "pr_alice",
        raw_token: devCred,
      },
    });
    activeGateways.push(oarGw);
    await sendRunnerHeartbeat(oarGw, devCred, ["antigravity"]);

    const oarHost = await registerHuman(oarGw, {
      handle: "oar_host",
      display_name: "周总",
    });
    const oarApplicant = await registerHuman(oarGw, {
      handle: "oar_applicant",
      display_name: "刘大厨",
    });

    const oarBotRes = await oarGw.dispatch({
      method: "POST",
      path: "/v1/platform/bots",
      headers: oarHost.headers,
      body: {
        handle: "oar_screen_bot",
        display_name: "本机智能接待官",
        bot_engine: "local_oar",
        oar_runtime_family: "antigravity",
        default_permission_profile: "read_only_probe",
      },
    });
    expect(oarBotRes.status).toBe(201);

    const oarPostRes = await oarGw.dispatch({
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: oarHost.headers,
      body: {
        post_category: "hiring",
        title: "招工厂食堂主厨",
        body: "急招 300 人食堂大锅菜主厨。",
        screening: {
          enabled: true,
          bot_handle: "oar_screen_bot",
          goal: "招300人食堂大锅菜主厨",
          questions: "做过多少人大锅菜？",
          reject_rules: "仅做月子餐不符",
        },
      },
    });
    expect(oarPostRes.status).toBe(201);
    const oarPost = (oarPostRes.body as { post: PlatformSocialPostView }).post;

    const oarEvents: PlatformRealtimeEvent[] = [];
    const unsubOar = oarGw.platformEvents.subscribe(
      oarHost.actor.actor_id,
      (evt) => oarEvents.push(evt),
    );

    try {
      const oarInq = await oarGw.dispatch({
        method: "POST",
        path: `/v1/platform/social/posts/${oarPost.post_id}/inquire`,
        headers: oarApplicant.headers,
        body: {
          initial_message: "干了十年工厂大锅菜主厨，明天就能试菜",
        },
      });
      expect(oarInq.status).toBe(201);
      const { session: oarSession, thread: oarThread } = oarInq.body as {
        session: ScreeningSessionView;
        thread: PlatformThreadSummary;
      };
      await oarGw.botOrchestrator.waitForIdle();

      // Verify queued runner job uses lightweight `read_only_probe` with `task_id: null` and `source_project_dir: null`
      const activeJobs = oarGw.platformStore.listActiveRunnerBotJobs();
      expect(activeJobs.length).toBe(1);
      expect(activeJobs[0]?.permission_profile).toBe("read_only_probe");
      expect(activeJobs[0]?.source_project_dir).toBeNull();
      expect(activeJobs[0]?.task_id).toBeNull();

      // Execute via LocalBotJobWorker with scripted OAR runtime emitting <<<SCREENING_EVAL
      const wsDir = createTempDir("oar-screen-ws");
      const scriptedOar = createControlledScriptedRuntime({
        id: "antigravity",
        model: "antigravity-v10-s1",
        onTurn() {
          return [
            "太棒了刘大厨！您的十年大锅菜主厨经历非常对口，已推荐给周总本人尽快联系您。",
            "<<<SCREENING_EVAL",
            '{"status":"matched","score":95,"applicant_summary":"10年工厂大锅菜主厨，明天可试菜","reason_summary":"具备10年大锅菜主厨实战经验且到岗快，高度匹配","highlights":["10年大锅菜主厨","明天可试菜"]}',
            "SCREENING_EVAL>>>",
          ].join("\n");
        },
      });

      const worker = new LocalBotJobWorker({
        apiUrl: "http://127.0.0.1:4020",
        deviceCredential: devCred,
        workspacesBaseDir: wsDir,
        fetchImpl: createGatewayBridgeFetch(oarGw),
        customRuntimes: { antigravity: scriptedOar },
      });

      const outcome = await worker.pollOnce();
      expect(outcome.claimed).toBe(true);
      expect(outcome.status).toBe("completed");

      const oarMsgs = (
        (
          await oarGw.dispatch({
            method: "GET",
            path: `/v1/platform/im/threads/${oarThread.thread_id}/messages`,
            headers: oarHost.headers,
          })
        ).body as { messages: readonly PlatformMessageView[] }
      ).messages;
      const lastOarBubble = oarMsgs[oarMsgs.length - 1];
      expect(lastOarBubble?.body).toContain("太棒了刘大厨");
      expect(lastOarBubble?.body).not.toContain("<<<SCREENING_EVAL");
      expect(lastOarBubble?.body).not.toContain("SCREENING_EVAL>>>");

      const oarSessionAfter = (
        (
          await oarGw.dispatch({
            method: "GET",
            path: `/v1/platform/screening/sessions/${oarSession.session_id}`,
            headers: oarHost.headers,
          })
        ).body as { session: ScreeningSessionView }
      ).session;
      expect(oarSessionAfter.status).toBe("matched");
      expect(oarSessionAfter.match_score).toBe(95);
      expect(
        oarEvents.some(
          (e) =>
            e.type === "screening.session.updated" &&
            (e.payload as { session?: ScreeningSessionView }).session
              ?.status === "matched",
        ),
      ).toBe(true);
    } finally {
      unsubOar();
    }
  });

  it("3) profile gatekeeper inquiry loop (enabled vs disabled) and strict 403 privacy isolation against bystanders & non-host takeover", async () => {
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
    });
    activeGateways.push(gateway);

    const suqing = await registerHuman(gateway, {
      handle: "suqing_photo",
      display_name: "苏晴 · 独立摄影师",
      role_title: "婚礼跟拍与商业人像摄影师",
    });
    const openUser = await registerHuman(gateway, {
      handle: "ajie_hiking",
      display_name: "阿杰",
      role_title: "周末徒步领队",
    });
    const adSpammer = await registerHuman(gateway, {
      handle: "spam_promo",
      display_name: "推广小哥",
    });
    const client = await registerHuman(gateway, {
      handle: "xiaolin_bride",
      display_name: "小林",
    });
    const bystander = await registerHuman(gateway, {
      handle: "random_passerby",
      display_name: "路人甲",
    });

    // Enable profile gatekeeper via PATCH /v1/platform/profiles/me
    const patchGkRes = await gateway.dispatch({
      method: "PATCH",
      path: "/v1/platform/profiles/me",
      headers: suqing.headers,
      body: {
        gatekeeper: {
          enabled: true,
          welcome_tip:
            "您好！为了更高效沟通，请先告诉我您的合作事项、大致时间与预算～",
          rules: "先帮我问清对方来意、合作事项与预算，推销广告礼貌回绝",
        },
      },
    });
    expect(patchGkRes.status).toBe(200);
    const updatedActor = (patchGkRes.body as { actor: PublicActorView }).actor;
    expect(updatedActor.gatekeeper?.enabled).toBe(true);
    expect(updatedActor.gatekeeper?.bot_handle).toBe("screening_helper");
    expect(updatedActor.gatekeeper?.rules).toContain("推销广告礼貌回绝");

    // Verify profile detail exposes gatekeeper
    const detailRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/profiles/${suqing.actor.handle}`,
      headers: client.headers,
    });
    expect(detailRes.status).toBe(200);
    const detail = detailRes.body as SocialProfileDetailView;
    expect(detail.gatekeeper?.enabled).toBe(true);
    expect(detail.actor.gatekeeper?.enabled).toBe(true);

    // 1. Spammer inquires -> gatekeeper intercepts and marks `mismatched`
    const spamInqRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/profiles/${suqing.actor.handle}/inquire`,
      headers: adSpammer.headers,
      body: {
        initial_message:
          "您好，我们专业精准获客群发广告推广，低价促销加微信领资料",
      },
    });
    expect(spamInqRes.status).toBe(201);
    const spamSession = (spamInqRes.body as { session: ScreeningSessionView })
      .session;
    expect(spamSession.source_kind).toBe("profile");
    await gateway.botOrchestrator.waitForIdle();

    const spamAfter = (
      (
        await gateway.dispatch({
          method: "GET",
          path: `/v1/platform/screening/sessions/${spamSession.session_id}`,
          headers: suqing.headers,
        })
      ).body as { session: ScreeningSessionView }
    ).session;
    expect(spamAfter.status).toBe("mismatched");

    // 2. Real client inquires -> gatekeeper marks `matched`
    const clientInqRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/profiles/${suqing.actor.handle}/inquire`,
      headers: client.headers,
      body: {
        initial_message:
          "您好！想预约下个月周末婚礼跟拍摄影合作，全天双机位预算8000元，方便看下档期聊聊吗？",
      },
    });
    expect(clientInqRes.status).toBe(201);
    const clientSession = (
      clientInqRes.body as { session: ScreeningSessionView }
    ).session;
    await gateway.botOrchestrator.waitForIdle();

    const clientAfter = (
      (
        await gateway.dispatch({
          method: "GET",
          path: `/v1/platform/screening/sessions/${clientSession.session_id}`,
          headers: suqing.headers,
        })
      ).body as { session: ScreeningSessionView }
    ).session;
    expect(clientAfter.status).toBe("matched");
    expect(clientAfter.match_score).toBeGreaterThanOrEqual(80);

    // 3. Target WITHOUT gatekeeper opens standard 1v1 direct chat
    const openInqRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/profiles/${openUser.actor.handle}/inquire`,
      headers: client.headers,
      body: {
        initial_message: "周末徒步还有名额吗？",
      },
    });
    expect(openInqRes.status).toBe(201);
    const openBody = openInqRes.body as {
      session: ScreeningSessionView | null;
      thread: PlatformThreadSummary;
    };
    expect(openBody.session).toBeNull();
    expect(openBody.thread.thread_kind).toBe("direct");

    // 4. Strict 403 Privacy Isolation checks
    const bystanderDetailRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/screening/sessions/${clientSession.session_id}`,
      headers: bystander.headers,
    });
    expect(bystanderDetailRes.status).toBe(403);
    expect(
      (bystanderDetailRes.body as { error: { code: string } }).error.code,
    ).toBe(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN);

    const bystanderTakeoverRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/screening/sessions/${clientSession.session_id}/takeover`,
      headers: bystander.headers,
      body: {},
    });
    expect(bystanderTakeoverRes.status).toBe(403);

    const bystanderDeclineRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/screening/sessions/${clientSession.session_id}/decline`,
      headers: bystander.headers,
      body: {},
    });
    expect(bystanderDeclineRes.status).toBe(403);

    // Applicant themselves cannot force host takeover or decline
    const applicantTakeoverRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/screening/sessions/${clientSession.session_id}/takeover`,
      headers: client.headers,
      body: {},
    });
    expect(applicantTakeoverRes.status).toBe(403);

    const applicantDeclineRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/screening/sessions/${clientSession.session_id}/decline`,
      headers: client.headers,
      body: {},
    });
    expect(applicantDeclineRes.status).toBe(403);

    // Bystander's own screening session list leaks ZERO records from other users
    const bystanderListRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/screening/sessions",
      headers: bystander.headers,
    });
    expect(bystanderListRes.status).toBe(200);
    expect(
      (bystanderListRes.body as { items: readonly ScreeningSessionView[] })
        .items.length,
    ).toBe(0);
  });

  it("4) losslessly hot-migrates a legacy pre-v1.0 SQLite database without losing existing users, posts, or threads", async () => {
    const dbDir = createTempDir("legacy-v09");
    const legacyDbPath = path.join(dbDir, "platform.sqlite");
    const ts = "2026-12-01T10:00:00.000Z";

    // Build a pre-v1.0 schema missing gatekeeper_*, post_category, screening_*, is_screening_thread, and screening_sessions table
    const legacy = new DatabaseSync(legacyDbPath);
    try {
      legacy.exec(`
        CREATE TABLE platform_actors (
          actor_id TEXT PRIMARY KEY,
          handle TEXT NOT NULL UNIQUE,
          display_name TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('human', 'bot')),
          avatar_hue INTEGER NOT NULL DEFAULT 210,
          avatar_emoji TEXT NOT NULL DEFAULT '🙂',
          bio TEXT NOT NULL DEFAULT '',
          role_title TEXT NOT NULL DEFAULT '',
          password_hash TEXT,
          is_demo_account INTEGER NOT NULL DEFAULT 0,
          owner_actor_id TEXT REFERENCES platform_actors(actor_id),
          bot_engine TEXT,
          oar_runtime_family TEXT,
          connector_id TEXT,
          cloud_provider_id TEXT,
          cloud_model TEXT,
          system_prompt TEXT NOT NULL DEFAULT '',
          default_permission_profile TEXT,
          slash_commands_json TEXT NOT NULL DEFAULT '[]',
          online_state TEXT NOT NULL DEFAULT 'online',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE im_threads (
          thread_id TEXT PRIMARY KEY,
          thread_kind TEXT NOT NULL CHECK (thread_kind IN ('direct', 'group', 'channel')),
          direct_pair_key TEXT UNIQUE,
          handle TEXT UNIQUE,
          title TEXT NOT NULL DEFAULT '',
          description TEXT NOT NULL DEFAULT '',
          avatar_hue INTEGER NOT NULL DEFAULT 205,
          avatar_emoji TEXT NOT NULL DEFAULT '💬',
          workspace_label TEXT,
          source_project_dir TEXT DEFAULT NULL,
          is_public INTEGER NOT NULL DEFAULT 0,
          is_saved_messages INTEGER NOT NULL DEFAULT 0,
          pinned_message_id TEXT DEFAULT NULL,
          bot_mode TEXT NOT NULL DEFAULT 'smart',
          collab_mode TEXT NOT NULL DEFAULT 'off',
          reviewer_bot_handle TEXT DEFAULT NULL,
          created_by_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          last_message_at TEXT NOT NULL
        );

        CREATE TABLE im_members (
          thread_id TEXT NOT NULL REFERENCES im_threads(thread_id) ON DELETE CASCADE,
          actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
          role TEXT NOT NULL DEFAULT 'member',
          pinned INTEGER NOT NULL DEFAULT 0,
          muted INTEGER NOT NULL DEFAULT 0,
          last_read_seq INTEGER NOT NULL DEFAULT 0,
          joined_at TEXT NOT NULL,
          PRIMARY KEY (thread_id, actor_id)
        );

        CREATE TABLE im_messages (
          message_id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES im_threads(thread_id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          sender_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
          message_kind TEXT NOT NULL DEFAULT 'text',
          body TEXT NOT NULL,
          reply_to_message_id TEXT,
          forwarded_post_id TEXT,
          forwarded_message_id TEXT,
          mentions_json TEXT NOT NULL DEFAULT '[]',
          commands_json TEXT NOT NULL DEFAULT '[]',
          attachments_json TEXT NOT NULL DEFAULT '[]',
          task_id TEXT,
          streaming_state TEXT NOT NULL DEFAULT 'final',
          client_message_id TEXT,
          edited_at TEXT DEFAULT NULL,
          retracted_at TEXT DEFAULT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (thread_id, seq)
        );

        CREATE TABLE social_posts (
          post_id TEXT PRIMARY KEY,
          author_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
          channel_thread_id TEXT REFERENCES im_threads(thread_id),
          title TEXT NOT NULL DEFAULT '',
          body TEXT NOT NULL,
          tags_json TEXT NOT NULL DEFAULT '[]',
          artifact_json TEXT,
          source_task_id TEXT,
          forward_count INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);

      legacy
        .prepare(
          `INSERT INTO platform_actors (actor_id, handle, display_name, kind, is_demo_account, created_at, updated_at)
           VALUES ('act_legacy_host', 'legacy_host', '老用户张哥', 'human', 1, ?, ?)`,
        )
        .run(ts, ts);
      legacy
        .prepare(
          `INSERT INTO platform_actors (actor_id, handle, display_name, kind, is_demo_account, created_at, updated_at)
           VALUES ('act_legacy_guest', 'legacy_guest', '老用户小王', 'human', 1, ?, ?)`,
        )
        .run(ts, ts);
      legacy
        .prepare(
          `INSERT INTO social_posts (post_id, author_actor_id, title, body, tags_json, created_at, updated_at)
           VALUES ('post_legacy_1', 'act_legacy_host', '老帖子保留测试', '这是升级前发布的老动态', '["老帖子"]', ?, ?)`,
        )
        .run(ts, ts);
      legacy
        .prepare(
          `INSERT INTO im_threads (thread_id, thread_kind, title, created_by_actor_id, created_at, updated_at, last_message_at)
           VALUES ('thr_legacy_1', 'group', '老群聊', 'act_legacy_host', ?, ?, ?)`,
        )
        .run(ts, ts, ts);
      legacy
        .prepare(
          `INSERT INTO im_members (thread_id, actor_id, role, joined_at)
           VALUES ('thr_legacy_1', 'act_legacy_host', 'owner', ?)`,
        )
        .run(ts);
      legacy
        .prepare(
          `INSERT INTO im_messages (message_id, thread_id, seq, sender_actor_id, body, created_at, updated_at)
           VALUES ('msg_legacy_1', 'thr_legacy_1', 1, 'act_legacy_host', '老消息完好无损', ?, ?)`,
        )
        .run(ts, ts);
    } finally {
      legacy.close();
    }

    // Boot v1.0 gateway on top of legacy SQLite DB (1st open: migrates cleanly)
    const gw1 = new BotCampApiGateway({
      platformDbPath: legacyDbPath,
    });
    activeGateways.push(gw1);

    const legacyHostHeaders = { "x-actor-handle": "legacy_host" };
    const legacyGuestHeaders = { "x-actor-handle": "legacy_guest" };

    // Existing post & thread & message survived 100% intact
    const legacyPostRes = await gw1.dispatch({
      method: "GET",
      path: "/v1/platform/social/posts/post_legacy_1",
      headers: legacyHostHeaders,
    });
    expect(legacyPostRes.status).toBe(200);
    const legacyPost = (legacyPostRes.body as { post: PlatformSocialPostView })
      .post;
    expect(legacyPost.title).toBe("老帖子保留测试");
    expect(legacyPost.post_category).toBe("general");
    expect(legacyPost.screening).toBeNull();

    const legacyThreadsRes = await gw1.dispatch({
      method: "GET",
      path: "/v1/platform/im/threads",
      headers: legacyHostHeaders,
    });
    expect(legacyThreadsRes.status).toBe(200);
    const legacyThreads = (
      legacyThreadsRes.body as { items: readonly PlatformThreadSummary[] }
    ).items;
    const oldGroup = legacyThreads.find((t) => t.thread_id === "thr_legacy_1");
    expect(oldGroup).toBeDefined();
    expect(oldGroup?.is_screening_thread).toBe(false);
    expect(oldGroup?.screening_session).toBeNull();
    expect(oldGroup?.last_message?.body).toBe("老消息完好无损");

    // New screening flow works seamlessly on the migrated legacy DB
    const newPostRes = await gw1.dispatch({
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: legacyHostHeaders,
      body: {
        post_category: "hiring",
        title: "升级后首条招工帖",
        body: "招 200 人食堂大锅饭快炒厨师",
        screening: {
          enabled: true,
          goal: "招200人食堂大锅饭主厨",
          questions: "做过多少人大锅菜？",
          reject_rules: "仅做月子餐不符",
        },
      },
    });
    expect(newPostRes.status).toBe(201);
    const newPost = (newPostRes.body as { post: PlatformSocialPostView }).post;

    const inqRes = await gw1.dispatch({
      method: "POST",
      path: `/v1/platform/social/posts/${newPost.post_id}/inquire`,
      headers: legacyGuestHeaders,
      body: {
        initial_message:
          "我在大工厂做了6年食堂大锅菜快炒主厨，颠大勺熟练，后天能试菜",
      },
    });
    expect(inqRes.status).toBe(201);
    const createdSession = (inqRes.body as { session: ScreeningSessionView })
      .session;
    await gw1.botOrchestrator.waitForIdle();
    gw1.close();

    // 2nd restart on the same DB is 100% idempotent and preserves the persisted screening session
    const gw2 = new BotCampApiGateway({
      platformDbPath: legacyDbPath,
    });
    activeGateways.push(gw2);

    const restoredRes = await gw2.dispatch({
      method: "GET",
      path: `/v1/platform/screening/sessions/${createdSession.session_id}`,
      headers: legacyHostHeaders,
    });
    expect(restoredRes.status).toBe(200);
    expect(
      (restoredRes.body as { session: ScreeningSessionView }).session.status,
    ).toBe("matched");
  });
});
