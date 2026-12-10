import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  BotCampApiGateway,
  type BotScenarioTemplateView,
  type OnboardingStateView,
  type PlatformMessageView,
  type PlatformRealtimeEvent,
  type PlatformSocialPostView,
  type PlatformThreadSummary,
  type PublicActorView,
  type ScreeningSessionView,
} from "../services/api/src/index.js";

const tempDirs: string[] = [];
const activeGateways: BotCampApiGateway[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(
    path.join(os.tmpdir(), `botcamp-v10-s2-${prefix}-`),
  );
  tempDirs.push(dir);
  return dir;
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

async function sendRunnerHeartbeat(
  gateway: BotCampApiGateway,
  devCred: string,
): Promise<void> {
  const res = await gateway.dispatch({
    method: "POST",
    path: "/v1/runner/heartbeat",
    headers: { "x-device-credential": devCred },
    body: {
      runtime_inspections: [
        {
          connector_id: "oar-antigravity-local",
          state: "available",
          runtime_installed: true,
          authenticated: true,
          model_ready: true,
          device_online: true,
          os_sandbox_enforced: false,
          permission_boundary_note: "受控只读初筛",
          adapter_version: "0.2.0",
          runtime_version: "1.6.0",
          observed_at: new Date().toISOString(),
        },
      ],
    },
  });
  expect(res.status).toBe(200);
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

describe("BotCamp v1.0 Step U2 (TASK-V10-STEP2): Zero-Jargon 10-Second Bot Adoption & Pinned @guide Interactive Onboarding", () => {
  it("1) exposes 6 jargon-free scenario templates, adopts a Bot without handle/bot_engine/system_prompt, auto-binds best engine, and runs full screening", async () => {
    const gateway = new BotCampApiGateway({ platformDbPath: ":memory:" });
    activeGateways.push(gateway);

    const laozhang = await registerHuman(gateway, {
      handle: "laozhang_cook",
      display_name: "老张",
      role_title: "电子厂后勤主管",
    });
    const lijie = await registerHuman(gateway, {
      handle: "lijie_s2",
      display_name: "李姐",
    });

    // 1. Fetch 6 everyday life scenario templates & verify zero technical jargon
    const tplRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/bots/templates",
      headers: laozhang.headers,
    });
    expect(tplRes.status).toBe(200);
    const tplBody = tplRes.body as {
      items: readonly BotScenarioTemplateView[];
      templates: readonly BotScenarioTemplateView[];
    };
    expect(tplBody.items.length).toBe(6);
    const expectedIds = [
      "tpl_hiring_screen",
      "tpl_rental_idle",
      "tpl_biz_gatekeeper",
      "tpl_event_buddy",
      "tpl_group_secretary",
      "tpl_daily_helper",
    ];
    expect(tplBody.items.map((t) => t.template_id)).toEqual(expectedIds);

    const forbiddenJargon =
      /\b(?:API Key|Base URL|CLI|OAR|managed_workspace|System Prompt|Unified Diff)\b/i;
    for (const tpl of tplBody.items) {
      const joined = `${tpl.title} ${tpl.subtitle} ${tpl.default_role_title} ${tpl.sample_ask_questions} ${tpl.sample_reject_rules} ${tpl.sample_welcome}`;
      expect(forbiddenJargon.test(joined)).toBe(false);
    }

    // 2. Zero-jargon 10-second adoption: NO handle, NO bot_engine, NO system_prompt
    const adoptRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/bots",
      headers: laozhang.headers,
      body: {
        display_name: "老张食堂招工助理",
        template_id: "tpl_hiring_screen",
        ask_questions: "做过多少人大锅菜？哪天能试菜？",
        reject_rules: "只做月子餐或西点的不合适",
      },
    });
    expect(adoptRes.status).toBe(201);
    const adoptedBot = (adoptRes.body as { bot: PublicActorView }).bot;
    expect(adoptedBot.handle).toMatch(/^asst_[a-z0-9]{1,8}_[a-z0-9]{4}$/);
    expect(adoptedBot.display_name).toBe("老张食堂招工助理");
    expect(adoptedBot.owner_handle).toBe("laozhang_cook");
    expect(adoptedBot.bot_template_id).toBe("tpl_hiring_screen");
    expect(adoptedBot.bot_ask_questions).toBe("做过多少人大锅菜？哪天能试菜？");
    expect(adoptedBot.bot_reject_rules).toBe("只做月子餐或西点的不合适");
    // No cloud API key & no online Runner -> auto-binds builtin read_only_probe
    expect(adoptedBot.bot_engine).toBe("builtin");
    expect(adoptedBot.default_permission_profile).toBe("read_only_probe");

    const synthesizedPrompt = gateway.platformStore.getActorSystemPrompt(
      adoptedBot.actor_id,
    );
    expect(synthesizedPrompt).toContain("老张食堂招工助理");
    expect(synthesizedPrompt).toContain("做过多少人大锅菜");
    expect(synthesizedPrompt).toContain("只做月子餐或西点的不合适");

    // Chat directly with the adopted builtin Bot -> warm, persona-aligned, zero-jargon reply
    const dmRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: laozhang.headers,
      body: { thread_kind: "direct", target_handle: adoptedBot.handle },
    });
    expect(dmRes.status).toBe(201);
    const dmThreadId = (dmRes.body as { thread: PlatformThreadSummary }).thread
      .thread_id;

    await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${dmThreadId}/messages`,
      headers: laozhang.headers,
      body: { body: "你好，介绍一下你能做什么" },
    });
    await gateway.botOrchestrator.waitForIdle();

    const dmMsgs = (
      (
        await gateway.dispatch({
          method: "GET",
          path: `/v1/platform/im/threads/${dmThreadId}/messages`,
          headers: laozhang.headers,
        })
      ).body as { messages: readonly PlatformMessageView[] }
    ).messages;
    const botIntro = dmMsgs[dmMsgs.length - 1];
    expect(botIntro?.sender.handle).toBe(adoptedBot.handle);
    expect(botIntro?.body).toContain("老张食堂招工助理");
    expect(botIntro?.body).toContain("做过多少人大锅菜");
    expect(forbiddenJargon.test(botIntro?.body ?? "")).toBe(false);

    // 3. Immediately use the adopted Bot to publish a screening hiring post (auto-binds owner's adopted bot!)
    const postRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: laozhang.headers,
      body: {
        post_category: "hiring",
        title: "招 200 人电子厂食堂大锅饭快炒主厨",
        body: "包吃住月薪 8500，急招大锅菜快炒主厨。",
        screening: {
          enabled: true,
          goal: "招200人食堂大锅饭快炒主厨",
          questions: adoptedBot.bot_ask_questions,
          reject_rules: adoptedBot.bot_reject_rules,
        },
      },
    });
    expect(postRes.status).toBe(201);
    const post = (postRes.body as { post: PlatformSocialPostView }).post;
    expect(post.screening?.bot?.handle).toBe(adoptedBot.handle);

    const inqRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/social/posts/${post.post_id}/inquire`,
      headers: lijie.headers,
      body: {
        initial_message: "我只做过六年高端产妇月子餐和营养汤，想来应聘厨师",
      },
    });
    expect(inqRes.status).toBe(201);
    const sessionId = (inqRes.body as { session: ScreeningSessionView }).session
      .session_id;
    await gateway.botOrchestrator.waitForIdle();

    const detailRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/screening/sessions/${sessionId}`,
      headers: laozhang.headers,
    });
    expect(detailRes.status).toBe(200);
    expect(
      (detailRes.body as { session: ScreeningSessionView }).session.status,
    ).toBe("mismatched");

    // 4. Verify engine auto-selection priority: online local OAR > builtin, and configured cloud API > local OAR
    const devCred = "bcc_v10_s2_auto_engine";
    const autoGw = new BotCampApiGateway({
      platformDbPath: ":memory:",
      devBootstrapDeviceCredential: {
        device_id: "dev_v10_s2",
        owner_principal_id: "pr_alice",
        raw_token: devCred,
      },
    });
    activeGateways.push(autoGw);
    await sendRunnerHeartbeat(autoGw, devCred);

    const user2 = await registerHuman(autoGw, {
      handle: "suqing_auto",
      display_name: "苏晴",
    });

    const oarAutoBotRes = await autoGw.dispatch({
      method: "POST",
      path: "/v1/platform/bots",
      headers: user2.headers,
      body: {
        display_name: "苏晴档期把关助手",
        template_id: "tpl_biz_gatekeeper",
        bot_engine: "auto",
      },
    });
    expect(oarAutoBotRes.status).toBe(201);
    const oarAutoBot = (oarAutoBotRes.body as { bot: PublicActorView }).bot;
    expect(oarAutoBot.bot_engine).toBe("local_oar");
    expect(oarAutoBot.oar_runtime_family).toBe("antigravity");
    expect(oarAutoBot.default_permission_profile).toBe("read_only_probe");

    // Now configure a Cloud API provider with a non-empty API key -> auto-selects `cloud_api` first
    const provRes = await autoGw.dispatch({
      method: "POST",
      path: "/v1/platform/ai/providers",
      headers: user2.headers,
      body: {
        provider_id: "prov_auto_test",
        display_name: "Auto Cloud Provider",
        protocol: "openai_compatible",
        base_url: "https://api.example.com/v1",
        default_model: "auto-chat-1",
        api_key: "sk-auto-select-demo",
      },
    });
    expect(provRes.status).toBe(201);

    const cloudAutoBotRes = await autoGw.dispatch({
      method: "POST",
      path: "/v1/platform/bots",
      headers: user2.headers,
      body: {
        display_name: "苏晴云端把关助手",
        template_id: "tpl_biz_gatekeeper",
      },
    });
    expect(cloudAutoBotRes.status).toBe(201);
    const cloudAutoBot = (cloudAutoBotRes.body as { bot: PublicActorView }).bot;
    expect(cloudAutoBot.bot_engine).toBe("cloud_api");
    expect(cloudAutoBot.cloud_provider_id).toBe("prov_auto_test");
    expect(cloudAutoBot.cloud_model).toBe("auto-chat-1");
  });

  it("2) auto-pins @guide onboarding thread for every human, tracks 3-step progress via demo actions, bot adoption, screening post & profile gatekeeper", async () => {
    const gateway = new BotCampApiGateway({ platformDbPath: ":memory:" });
    activeGateways.push(gateway);

    const newcomer = await registerHuman(gateway, {
      handle: "xiaochen_new",
      display_name: "小陈",
    });

    const onboardingEvents: PlatformRealtimeEvent[] = [];
    const unsub = gateway.platformEvents.subscribe(
      newcomer.actor.actor_id,
      (evt) => {
        if (evt.type === "onboarding.updated") {
          onboardingEvents.push(evt);
        }
      },
    );

    try {
      // 1. Pinned `@guide` thread appears at top of GET /v1/platform/im/threads with warm welcome message
      const threadsRes = await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/im/threads",
        headers: newcomer.headers,
      });
      expect(threadsRes.status).toBe(200);
      const threads = (
        threadsRes.body as { items: readonly PlatformThreadSummary[] }
      ).items;
      const guideThread = threads.find((t) => t.peer_actor?.handle === "guide");
      expect(guideThread).toBeDefined();
      if (!guideThread) {
        throw new Error("Expected pinned @guide onboarding thread");
      }
      expect(guideThread.pinned).toBe(true);
      expect(guideThread.peer_actor?.display_name).toBe("小营 · 新手引导官");
      expect(threads[0]?.thread_id).toBe(guideThread.thread_id);

      const guideMsgsInitial = (
        (
          await gateway.dispatch({
            method: "GET",
            path: `/v1/platform/im/threads/${guideThread.thread_id}/messages`,
            headers: newcomer.headers,
          })
        ).body as { messages: readonly PlatformMessageView[] }
      ).messages;
      expect(guideMsgsInitial.length).toBe(1);
      expect(guideMsgsInitial[0]?.sender.handle).toBe("guide");
      expect(guideMsgsInitial[0]?.body).toContain("小陈");
      expect(guideMsgsInitial[0]?.body).not.toContain("API Key");
      expect(guideMsgsInitial[0]?.body).not.toContain("managed_workspace");

      // 2. Check initial onboarding state
      const state0Res = await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/onboarding/state",
        headers: newcomer.headers,
      });
      expect(state0Res.status).toBe(200);
      const state0 = state0Res.body as OnboardingStateView;
      expect(state0.guide_thread_id).toBe(guideThread?.thread_id);
      expect(state0.step1_demo_done).toBe(false);
      expect(state0.step2_bot_adopted).toBe(false);
      expect(state0.step3_post_published).toBe(false);
      expect(state0.completed_count).toBe(0);
      expect(state0.total_steps).toBe(3);
      expect(state0.is_all_completed).toBe(false);
      expect(state0.templates.length).toBe(6);

      // 3. Step 1 interactive sandbox actions: try_mismatch_demo & try_match_demo
      const mismatchDemoRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/onboarding/action",
        headers: newcomer.headers,
        body: { action: "try_mismatch_demo" },
      });
      expect(mismatchDemoRes.status).toBe(200);
      const mismatchBody = mismatchDemoRes.body as {
        state: OnboardingStateView;
        messages: readonly PlatformMessageView[];
      };
      expect(mismatchBody.state.step1_demo_done).toBe(true);
      expect(mismatchBody.state.completed_count).toBe(1);
      expect(mismatchBody.messages.length).toBe(2);
      expect(mismatchBody.messages[0]?.body).toContain("产妇月子餐");
      expect(mismatchBody.messages[1]?.sender.handle).toBe("guide");
      expect(mismatchBody.messages[1]?.body).toContain("方向不符");
      expect(mismatchBody.messages[1]?.body).toContain("22 分");

      const matchDemoRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/onboarding/action",
        headers: newcomer.headers,
        body: { action: "try_match_demo" },
      });
      expect(matchDemoRes.status).toBe(200);
      const matchBody = matchDemoRes.body as {
        state: OnboardingStateView;
        messages: readonly PlatformMessageView[];
      };
      expect(matchBody.state.step1_demo_done).toBe(true);
      expect(matchBody.messages[0]?.body).toContain("10年大锅菜主厨");
      expect(matchBody.messages[1]?.body).toContain("高度匹配");
      expect(matchBody.messages[1]?.body).toContain("95 分");
      expect(matchBody.messages[1]?.body).toContain("本人一键接手");

      // 4. Step 2: adopting a Bot auto-completes step2_bot_adopted
      const adoptRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/bots",
        headers: newcomer.headers,
        body: {
          display_name: "小陈租房小管家",
          template_id: "tpl_rental_idle",
        },
      });
      expect(adoptRes.status).toBe(201);
      const createdBot = (adoptRes.body as { bot: PublicActorView }).bot;

      const state2 = (
        await gateway.dispatch({
          method: "GET",
          path: "/v1/platform/onboarding/state",
          headers: newcomer.headers,
        })
      ).body as OnboardingStateView;
      expect(state2.step2_bot_adopted).toBe(true);
      expect(state2.adopted_bot?.handle).toBe(createdBot.handle);
      expect(state2.completed_count).toBe(2);

      // 5. Step 3: publishing a screening post completes step3_post_published -> is_all_completed === true
      const postRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/social/posts",
        headers: newcomer.headers,
        body: {
          post_category: "marketplace",
          title: "两室一厅直租免中介费",
          body: "靠近地铁站，精装拎包入住，仅限爱干净的租客。",
          screening: {
            enabled: true,
            goal: "找爱干净稳定长租的直租租客",
            questions: "几号起租？几人入住？",
            reject_rules: "中介和二房东勿扰",
          },
        },
      });
      expect(postRes.status).toBe(201);

      const state3 = (
        await gateway.dispatch({
          method: "GET",
          path: "/v1/platform/onboarding/state",
          headers: newcomer.headers,
        })
      ).body as OnboardingStateView;
      expect(state3.step1_demo_done).toBe(true);
      expect(state3.step2_bot_adopted).toBe(true);
      expect(state3.step3_post_published).toBe(true);
      expect(state3.completed_count).toBe(3);
      expect(state3.is_all_completed).toBe(true);

      // Verify `onboarding.updated` SSE events fired along the journey
      expect(onboardingEvents.length).toBeGreaterThanOrEqual(4);

      // 6. Reset progress & verify enabling profile gatekeeper also completes step3
      const resetRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/onboarding/action",
        headers: newcomer.headers,
        body: { action: "reset_progress" },
      });
      expect(resetRes.status).toBe(200);
      expect(
        (resetRes.body as { state: OnboardingStateView }).state.completed_count,
      ).toBe(0);

      const gkRes = await gateway.dispatch({
        method: "PATCH",
        path: "/v1/platform/profiles/me",
        headers: newcomer.headers,
        body: {
          gatekeeper: {
            enabled: true,
            welcome_tip: "请先说明来意～",
            rules: "推销广告礼貌回绝",
          },
        },
      });
      expect(gkRes.status).toBe(200);

      const afterGkState = (
        await gateway.dispatch({
          method: "GET",
          path: "/v1/platform/onboarding/state",
          headers: newcomer.headers,
        })
      ).body as OnboardingStateView;
      expect(afterGkState.step3_post_published).toBe(true);
    } finally {
      unsub();
    }
  });

  it("3) creates a real assistant Bot directly from one plain-language sentence in @guide chat and returns an interactive bot card", async () => {
    const gateway = new BotCampApiGateway({ platformDbPath: ":memory:" });
    activeGateways.push(gateway);

    const bossZhang = await registerHuman(gateway, {
      handle: "zhang_boss",
      display_name: "张主任",
    });

    const stateBefore = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/onboarding/state",
        headers: bossZhang.headers,
      })
    ).body as OnboardingStateView;
    const guideThreadId = stateBefore.guide_thread_id;

    // 1. General question in @guide DM does NOT mistakenly create a Bot
    const askHelpRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${guideThreadId}/messages`,
      headers: bossZhang.headers,
      body: { body: "这平台怎么用？" },
    });
    expect(askHelpRes.status).toBe(201);
    await gateway.botOrchestrator.waitForIdle();

    const botsAfterHelp = (
      (
        await gateway.dispatch({
          method: "GET",
          path: "/v1/platform/bots",
          headers: bossZhang.headers,
        })
      ).body as { items: readonly PublicActorView[] }
    ).items.filter((b) => b.owner_handle === "zhang_boss");
    expect(botsAfterHelp.length).toBe(0);

    // 2. Send one plain-language sentence to @guide -> creates a real Bot on the spot!
    const createViaChatRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${guideThreadId}/messages`,
      headers: bossZhang.headers,
      body: {
        body: "帮我建一个招工厂大锅饭厨师的初筛助理，叫宏达招工小帮手，月子餐和纯学徒不要，问清最快哪天能来试菜",
      },
    });
    expect(createViaChatRes.status).toBe(201);
    await gateway.botOrchestrator.waitForIdle();

    // Verify real Bot persisted in PlatformStore owned by zhang_boss with extracted slots
    const zhangBots = (
      (
        await gateway.dispatch({
          method: "GET",
          path: "/v1/platform/bots",
          headers: bossZhang.headers,
        })
      ).body as { items: readonly PublicActorView[] }
    ).items.filter((b) => b.owner_handle === "zhang_boss");
    expect(zhangBots.length).toBe(1);
    const createdBot = zhangBots[0];
    if (!createdBot) {
      throw new Error("Expected newly created Bot owned by zhang_boss");
    }
    expect(createdBot.display_name).toBe("宏达招工小帮手");
    expect(createdBot.bot_template_id).toBe("tpl_hiring_screen");
    expect(createdBot.bot_reject_rules).toContain("月子餐");
    expect(createdBot.bot_reject_rules).toContain("纯学徒");
    expect(createdBot.bot_ask_questions).toContain("试菜");

    // Verify @guide replied with a warm celebration message + structured `bot_card` attachment
    const guideMsgs = (
      (
        await gateway.dispatch({
          method: "GET",
          path: `/v1/platform/im/threads/${guideThreadId}/messages`,
          headers: bossZhang.headers,
        })
      ).body as { messages: readonly PlatformMessageView[] }
    ).messages;
    const celebration = guideMsgs[guideMsgs.length - 1];
    expect(celebration?.sender.handle).toBe("guide");
    expect(celebration?.body).toContain("宏达招工小帮手");
    const card = celebration?.attachments.find((a) => a.kind === "bot_card");
    expect(card).toBeDefined();
    expect(card?.bot_handle).toBe(createdBot.handle);
    expect(card?.bot_display_name).toBe("宏达招工小帮手");

    // Verify onboarding progress automatically marked step2_bot_adopted === true
    const stateAfter = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/onboarding/state",
        headers: bossZhang.headers,
      })
    ).body as OnboardingStateView;
    expect(stateAfter.step2_bot_adopted).toBe(true);
    expect(stateAfter.adopted_bot?.handle).toBe(createdBot.handle);
  });

  it("4) losslessly hot-migrates an existing pre-Step-U2 SQLite DB and auto-provisions pinned @guide for legacy humans", async () => {
    const dbDir = createTempDir("legacy-s2");
    const dbPath = path.join(dbDir, "platform.sqlite");
    const ts = "2026-12-03T10:00:00.000Z";

    const legacy = new DatabaseSync(dbPath);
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
      `);
      legacy
        .prepare(
          `INSERT INTO platform_actors (actor_id, handle, display_name, kind, is_demo_account, created_at, updated_at)
           VALUES ('act_old_user', 'old_user', '老用户阿明', 'human', 1, ?, ?)`,
        )
        .run(ts, ts);
    } finally {
      legacy.close();
    }

    const gw = new BotCampApiGateway({ platformDbPath: dbPath });
    activeGateways.push(gw);

    const headers = { "x-actor-handle": "old_user" };
    const threadsRes = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/im/threads",
      headers,
    });
    expect(threadsRes.status).toBe(200);
    const items = (
      threadsRes.body as { items: readonly PlatformThreadSummary[] }
    ).items;
    const guideThread = items.find((t) => t.peer_actor?.handle === "guide");
    expect(guideThread).toBeDefined();
    expect(guideThread?.pinned).toBe(true);

    const adoptRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/bots",
      headers,
      body: {
        display_name: "阿明徒步搭子管家",
        template_id: "tpl_event_buddy",
      },
    });
    expect(adoptRes.status).toBe(201);
    expect(
      (adoptRes.body as { bot: PublicActorView }).bot.bot_template_id,
    ).toBe("tpl_event_buddy");
  });
});
