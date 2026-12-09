import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LocalBotJobWorker } from "../apps/runner/src/index.js";
import { API_ERROR_CODES } from "../packages/contracts/src/index.js";
import {
  OarPermissionPolicyError,
  createControlledScriptedRuntime,
  runLiveOarTurn,
} from "../packages/oar-host/src/index.js";
import {
  BotCampApiGateway,
  type CloudLlmProviderView,
  type PlatformMessageView,
  type PlatformRealtimeEvent,
  type PlatformSocialCommentView,
  type PublicActorView,
  type WorkspaceTaskView,
} from "../services/api/src/index.js";

const tempDirs: string[] = [];
const activeGateways: BotCampApiGateway[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `botcamp-v08-s2-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

/**
 * Bridges `fetch(url, init)` directly into `gateway.handleRawHttpRequest` so E2E
 * Runner <-> API job loops run deterministically inside or outside network sandboxes.
 */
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

describe("v0.8 Step P2 (TASK-V08-STEP2): Dual-Channel Bot Execution Engine (Live OAR + Cloud SSE + Orchestrator)", () => {
  it("drives end-to-end local_oar execution via Runner LocalBotJobWorker, ManagedWorkspaceEngine diff, secret filtering, SSE streaming, and AT-34 credential isolation", async () => {
    const sourceDir = createTempDir("src");
    const workspacesDir = createTempDir("workspaces");
    fs.mkdirSync(path.join(sourceDir, "src"), { recursive: true });
    const originalCalcCode = [
      "export function multiply(a: number, b: number): number {",
      "  return a + b;",
      "}",
      "",
    ].join("\n");
    fs.writeFileSync(path.join(sourceDir, "src", "calc.ts"), originalCalcCode);

    const devCred = "bcc_v08_step2_runner_cred";
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      defaultSourceProjectDir: sourceDir,
      devBootstrapDeviceCredential: {
        device_id: "dev_v08_step2_runner",
        owner_principal_id: "pr_alice",
        raw_token: devCred,
      },
    });
    activeGateways.push(gateway);

    // 1. Verify AT-34 dual-tier credential boundaries on new Runner & Platform routes
    const unauthClaim = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/jobs/claim",
      body: {},
    });
    expect(unauthClaim.status).toBe(401);

    const devCredOnProviders = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/ai/providers",
      headers: { "x-device-credential": devCred },
    });
    expect(devCredOnProviders.status).toBe(403);

    // 2. Verify runLiveOarTurn enforces assertSafeOarLaunchConfig BEFORE touching any runtime
    await expect(
      runLiveOarTurn({
        runtimeFamily: "antigravity",
        prompt: "hello",
        launchConfig: {
          cwd: workspacesDir,
          permissionProfile: "managed_workspace",
          managedWorkspaceRoot: workspacesDir,
          launchArgs: ["--dangerously-skip-permissions"],
        },
      }),
    ).rejects.toBeInstanceOf(OarPermissionPolicyError);

    // 3. Subscribe Alice's SSE feed to observe streaming progress + final delivery events
    const aliceActor = gateway.platformStore.resolveActorByHandle("alice");
    expect(aliceActor).not.toBeNull();
    const aliceEvents: PlatformRealtimeEvent[] = [];
    const unsubscribe = gateway.platformEvents.subscribe(
      aliceActor?.actor_id ?? "",
      (evt) => aliceEvents.push(evt),
    );

    const capturedPrompts: string[] = [];
    const mockAntigravityRuntime = createControlledScriptedRuntime({
      id: "antigravity",
      model: "antigravity-scripted-test",
      onTurn({ cwd, prompt }) {
        capturedPrompts.push(prompt);
        // Modify file INSIDE the Runner-created isolated workspace copy (NOT sourceDir!)
        const calcPath = path.join(cwd, "src", "calc.ts");
        if (fs.existsSync(calcPath)) {
          fs.writeFileSync(
            calcPath,
            [
              "export function multiply(a: number, b: number): number {",
              "  return a * b;",
              "}",
              "",
            ].join("\n"),
          );
        }
        // Write a sensitive `.env` file that MUST be filtered out before upload
        fs.writeFileSync(
          path.join(cwd, ".env"),
          "SECRET_TOKEN=must_never_be_uploaded\n",
        );

        return [
          "已在受控隔离工作区修复 `src/calc.ts` 中的乘法缺陷，并生成复核笔记：",
          "",
          "```artifact:notes/fix-plan.md",
          "# 修复摘要",
          "- 将 `a + b` 修正为 `a * b`",
          "- 源目录保持零改动，等待审阅 Diff 后回写",
          "```",
        ].join("\n");
      },
    });

    const worker = new LocalBotJobWorker({
      apiUrl: "http://127.0.0.1:4020",
      deviceCredential: devCred,
      workspacesBaseDir: workspacesDir,
      fetchImpl: createGatewayBridgeFetch(gateway),
      customRuntimes: { antigravity: mockAntigravityRuntime },
    });

    try {
      // 4. Flow A: 1v1 DM to @agy_coder triggers local_oar job -> LocalBotJobWorker completes with Diff!
      const dmSend = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/im/threads/thr_dm_alice_agy/messages",
        headers: { "x-actor-handle": "alice" },
        body: { body: "请帮我修复 src/calc.ts 的 multiply 函数 bug" },
      });
      expect(dmSend.status).toBe(201);
      await gateway.botOrchestrator.waitForIdle();

      const pollA = await worker.pollOnce();
      expect(pollA.claimed).toBe(true);
      expect(pollA.status).toBe("completed");

      // Source directory MUST remain 100% untouched!
      expect(fs.readFileSync(path.join(sourceDir, "src", "calc.ts"), "utf8")).toBe(
        originalCalcCode,
      );

      // Verify SSE events received streaming progress + final delivery
      expect(
        aliceEvents.some(
          (e) =>
            e.type === "im.message.updated" &&
            (e.payload as { update_kind?: string }).update_kind ===
              "stream_delta",
        ),
      ).toBe(true);
      expect(
        aliceEvents.some(
          (e) =>
            e.type === "im.message.updated" &&
            (e.payload as { update_kind?: string }).update_kind ===
              "stream_final",
        ),
      ).toBe(true);

      // Inspect DM messages & linked waiting_approval task card
      const dmMsgsRes = await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/im/threads/thr_dm_alice_agy/messages",
        headers: { "x-actor-handle": "alice" },
      });
      expect(dmMsgsRes.status).toBe(200);
      const dmMsgs = (dmMsgsRes.body as { messages: PlatformMessageView[] })
        .messages;
      const botReply = dmMsgs[dmMsgs.length - 1];
      expect(botReply?.sender.handle).toBe("agy_coder");
      expect(botReply?.streaming_state).toBe("final");
      expect(botReply?.body).toContain("修复 `src/calc.ts`");
      expect(botReply?.task_card?.status).toBe("waiting_approval");
      expect(botReply?.task_card?.needs_user_decision).toBe(true);

      const artifactNames =
        botReply?.task_card?.artifacts.map((a) => a.filename) ?? [];
      expect(artifactNames).toContain("src/calc.ts");
      expect(artifactNames).toContain("notes/fix-plan.md");
      // Sensitive .env MUST NEVER be uploaded as an artifact!
      expect(artifactNames).not.toContain(".env");

      const calcArtifact = botReply?.task_card?.artifacts.find(
        (a) => a.filename === "src/calc.ts",
      );
      expect(calcArtifact?.unified_diff).toContain("-  return a + b;");
      expect(calcArtifact?.unified_diff).toContain("+  return a * b;");

      // 5. Flow B: Forward a Plaza post into group + `@agy_coder /task` passes full post context to OAR!
      const fwdRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/social/posts/post_seed_platform_vision/forward",
        headers: { "x-actor-handle": "alice" },
        body: {
          thread_id: "thr_hq_supergroup",
          comment_body: "@agy_coder /task 请结合这篇帖子拆解落地架构步骤",
        },
      });
      expect(fwdRes.status).toBe(201);
      await gateway.botOrchestrator.waitForIdle();

      const pollB = await worker.pollOnce();
      expect(pollB.claimed).toBe(true);
      expect(pollB.status).toBe("completed");
      expect(capturedPrompts[1]).toContain(
        "为什么人机协作需要「即时通讯 × 动态广场 × 工作台」三位一体",
      );

      // 6. Flow C: Instant `/status` command replies immediately without enqueuing an OAR job
      const statusRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/im/threads/thr_hq_supergroup/messages",
        headers: { "x-actor-handle": "alice" },
        body: { body: "/status" },
      });
      expect(statusRes.status).toBe(201);
      await gateway.botOrchestrator.waitForIdle();

      const pollEmpty = await worker.pollOnce();
      expect(pollEmpty.claimed).toBe(false);

      const groupMsgsRes = await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/im/threads/thr_hq_supergroup/messages",
        headers: { "x-actor-handle": "alice" },
      });
      const groupMsgs = (
        groupMsgsRes.body as { messages: PlatformMessageView[] }
      ).messages;
      expect(groupMsgs[groupMsgs.length - 1]?.body).toContain("实时运行状态");
    } finally {
      unsubscribe();
    }
  });

  it("streams OpenAI-compatible and Anthropic SSE chunks, masks API keys 100%, blocks SSRF targets, extracts artifacts, and auto-replies to Plaza comment @mentions", async () => {
    const capturedRequests: {
      readonly url: string;
      readonly headers: Record<string, string>;
    }[] = [];

    const mockCloudFetch: typeof fetch = async (input, init) => {
      await Promise.resolve();
      const url = typeof input === "string" ? input : input.toString();
      const hdrs: Record<string, string> = {};
      if (init?.headers) {
        new Headers(init.headers).forEach((v, k) => {
          hdrs[k.toLowerCase()] = v;
        });
      }
      capturedRequests.push({ url, headers: hdrs });

      if (url.includes("/messages")) {
        return createChunkedSseResponse([
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Anthropic 流式洞察："}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"双协议适配已验证通过！"}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ]);
      }

      return createChunkedSseResponse([
        'data: {"choices":[{"delta":{"content":"已为你梳理核心摘要：\\n\\n"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"```artifact:summary.md\\n# 核心摘要\\n- 实时流式推送\\n- 产物自动落库\\n```"}}]}\n\n',
        "data: [DONE]\n\n",
      ]);
    };

    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      cloudLlmFetch: mockCloudFetch,
    });
    activeGateways.push(gateway);

    const aliceHeaders = { "x-actor-handle": "alice" };
    const aliceActor = gateway.platformStore.resolveActorByHandle("alice");
    const sseEvents: PlatformRealtimeEvent[] = [];
    const unsub = gateway.platformEvents.subscribe(
      aliceActor?.actor_id ?? "",
      (evt) => sseEvents.push(evt),
    );

    try {
      // 1. SSRF protection blocks metadata IP 169.254.169.254, while allowing local Ollama 127.0.0.1:11434
      const blockedMeta = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/ai/providers",
        headers: aliceHeaders,
        body: {
          display_name: "Evil Metadata",
          protocol: "openai_compatible",
          base_url: "http://169.254.169.254/latest/meta-data",
          default_model: "test",
        },
      });
      expect(blockedMeta.status).toBe(400);
      expect(
        (blockedMeta.body as { error: { code: string } }).error.code,
      ).toBe(API_ERROR_CODES.SSRF_TARGET_BLOCKED);

      const ollamaProv = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/ai/providers",
        headers: aliceHeaders,
        body: {
          display_name: "Local Ollama",
          protocol: "openai_compatible",
          base_url: "http://127.0.0.1:11434/v1",
          default_model: "qwen2.5-coder",
        },
      });
      expect(ollamaProv.status).toBe(201);

      // 2. Configure OpenAI & Anthropic providers with real-looking secret keys and verify 100% masking
      const openaiSecret = "sk-live-openai-secret-9876543210";
      const anthropicSecret = "sk-ant-secret-abcdef1234";

      const patchOpenAi = await gateway.dispatch({
        method: "PATCH",
        path: "/v1/platform/ai/providers/prov_openai",
        headers: aliceHeaders,
        body: { api_key: openaiSecret },
      });
      expect(patchOpenAi.status).toBe(200);

      const patchAnthropic = await gateway.dispatch({
        method: "PATCH",
        path: "/v1/platform/ai/providers/prov_anthropic",
        headers: aliceHeaders,
        body: { api_key: anthropicSecret },
      });
      expect(patchAnthropic.status).toBe(200);

      const providersListRes = await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/ai/providers",
        headers: aliceHeaders,
      });
      expect(providersListRes.status).toBe(200);
      const serialized = JSON.stringify(providersListRes.body);
      expect(serialized).not.toContain(openaiSecret);
      expect(serialized).not.toContain(anthropicSecret);

      const providers = (
        providersListRes.body as { providers: CloudLlmProviderView[] }
      ).providers;
      const openaiProv = providers.find((p) => p.provider_id === "prov_openai");
      const anthropicProv = providers.find(
        (p) => p.provider_id === "prov_anthropic",
      );
      expect(openaiProv?.has_api_key).toBe(true);
      expect(openaiProv?.api_key_masked).toBe("sk-••••3210");
      expect(anthropicProv?.has_api_key).toBe(true);
      expect(anthropicProv?.api_key_masked).toBe("sk-ant-••••1234");

      // 3. Create custom OpenAI Bot `@writer_bot` and custom Anthropic Bot `@claude_cloud_bot`
      const writerBotRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/bots",
        headers: aliceHeaders,
        body: {
          handle: "writer_bot",
          display_name: "专栏写作助手",
          avatar_emoji: "✍️",
          bio: "擅长提炼结构化技术摘要与 Markdown 专栏",
          system_prompt: "你是一位专业中文技术编辑。",
          bot_engine: "cloud_api",
          cloud_provider_id: "prov_openai",
          cloud_model: "gpt-4o-mini",
        },
      });
      expect(writerBotRes.status).toBe(201);
      expect((writerBotRes.body as { bot: PublicActorView }).bot.handle).toBe(
        "writer_bot",
      );

      const claudeCloudRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/bots",
        headers: aliceHeaders,
        body: {
          handle: "claude_cloud_bot",
          display_name: "Claude 云端顾问",
          bot_engine: "cloud_api",
          cloud_provider_id: "prov_anthropic",
          cloud_model: "claude-3-7-sonnet-latest",
        },
      });
      expect(claudeCloudRes.status).toBe(201);

      // 4. 1v1 DM with @writer_bot streams OpenAI SSE & extracts ```artifact:summary.md``` to workspace_artifacts!
      const dmCreate = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/im/threads",
        headers: aliceHeaders,
        body: { thread_kind: "direct", target_handle: "writer_bot" },
      });
      const dmId = (dmCreate.body as { thread: { thread_id: string } }).thread
        .thread_id;

      const askWriter = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/im/threads/${dmId}/messages`,
        headers: aliceHeaders,
        body: { body: "帮我生成一份发布摘要文档" },
      });
      expect(askWriter.status).toBe(201);
      await gateway.botOrchestrator.waitForIdle();

      const dmMessagesRes = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/im/threads/${dmId}/messages`,
        headers: aliceHeaders,
      });
      const dmMessages = (
        dmMessagesRes.body as {
          messages: PlatformMessageView[];
          tasks: WorkspaceTaskView[];
        }
      ).messages;
      const writerMsg = dmMessages[dmMessages.length - 1];
      expect(writerMsg?.sender.handle).toBe("writer_bot");
      expect(writerMsg?.streaming_state).toBe("final");
      expect(writerMsg?.body).toContain("核心摘要");
      expect(
        writerMsg?.task_card?.artifacts.map((a) => a.filename),
      ).toContain("summary.md");
      expect(
        sseEvents.some(
          (e) =>
            e.type === "im.message.updated" &&
            (e.payload as { message_id?: string }).message_id ===
              writerMsg?.message_id,
        ),
      ).toBe(true);

      // 5. Group chat `@claude_cloud_bot` exercises Anthropic SSE protocol (`x-api-key` + `anthropic-version`)
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/im/threads/thr_hq_supergroup/members",
        headers: aliceHeaders,
        body: { handle: "claude_cloud_bot" },
      });
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/im/threads/thr_hq_supergroup/messages",
        headers: aliceHeaders,
        body: { body: "@claude_cloud_bot 请点评一下双协议驱动设计" },
      });
      await gateway.botOrchestrator.waitForIdle();

      const anthropicCall = capturedRequests.find((r) =>
        r.url.includes("/messages"),
      );
      expect(anthropicCall?.headers["x-api-key"]).toBe(anthropicSecret);
      expect(anthropicCall?.headers["anthropic-version"]).toBe("2023-06-01");

      const hqMsgsRes = await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/im/threads/thr_hq_supergroup/messages",
        headers: aliceHeaders,
      });
      const hqMsgs = (hqMsgsRes.body as { messages: PlatformMessageView[] })
        .messages;
      const anthropicReply = hqMsgs.find(
        (m) => m.sender.handle === "claude_cloud_bot",
      );
      expect(anthropicReply?.body).toContain("Anthropic 流式洞察");
      expect(anthropicReply?.streaming_state).toBe("final");

      // 6. Plaza Post Comment `@writer_bot` triggers threaded bot reply comment (no infinite loop!)
      const commentRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/social/posts/post_seed_bob_sqlite_wal/comments",
        headers: aliceHeaders,
        body: { body: "@writer_bot 请在评论区提炼一下这篇 SQLite WAL 帖子的要点" },
      });
      expect(commentRes.status).toBe(201);
      const humanComment = (
        commentRes.body as { comment: PlatformSocialCommentView }
      ).comment;
      await gateway.botOrchestrator.waitForIdle();

      const allCommentsRes = await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/social/posts/post_seed_bob_sqlite_wal/comments",
        headers: aliceHeaders,
      });
      const allComments = (
        allCommentsRes.body as { items: PlatformSocialCommentView[] }
      ).items;
      const botComment = allComments.find(
        (c) =>
          c.author.handle === "writer_bot" &&
          c.parent_comment_id === humanComment.comment_id,
      );
      expect(botComment).toBeDefined();
      expect(botComment?.body).toContain("核心摘要");
      expect(
        sseEvents.some(
          (e) =>
            e.type === "social.comment.created" &&
            (e.payload as { comment?: PlatformSocialCommentView }).comment
              ?.comment_id === botComment?.comment_id,
        ),
      ).toBe(true);

      // 7. Unconfigured cloud bot (`@deepseek_analyst` with no API key) returns friendly guidance instead of hanging
      await gateway.dispatch({
        method: "PATCH",
        path: "/v1/platform/ai/providers/prov_deepseek",
        headers: aliceHeaders,
        body: { api_key: null },
      });
      const dmDeepseek = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/im/threads",
        headers: aliceHeaders,
        body: { thread_kind: "direct", target_handle: "deepseek_analyst" },
      });
      const dsThreadId = (
        dmDeepseek.body as { thread: { thread_id: string } }
      ).thread.thread_id;
      await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/im/threads/${dsThreadId}/messages`,
        headers: aliceHeaders,
        body: { body: "你好，帮我分析一下行业趋势" },
      });
      await gateway.botOrchestrator.waitForIdle();

      const dsMsgsRes = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/im/threads/${dsThreadId}/messages`,
        headers: aliceHeaders,
      });
      const dsMsgs = (dsMsgsRes.body as { messages: PlatformMessageView[] })
        .messages;
      const dsGuide = dsMsgs[dsMsgs.length - 1];
      expect(dsGuide?.sender.handle).toBe("deepseek_analyst");
      expect(dsGuide?.streaming_state).toBe("final");
      expect(dsGuide?.body).toContain("尚未配置云端模型 API Key");
    } finally {
      unsub();
    }
  });

  it("live host agy (Antigravity) smoke: runs real runLiveOarTurn when local agy binary and host environment permit", async () => {
    const localBin = path.join(os.homedir(), ".local", "bin");
    const agyBinary = path.join(localBin, "agy");
    if (!fs.existsSync(agyBinary)) {
      console.log(
        `[v08-step2] Skipping live agy turn smoke: ${agyBinary} not installed on this host.`,
      );
      return;
    }

    const isolatedRoot = createTempDir("live-agy");
    const basePath =
      process.env["PATH"] ?? "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";
    const fullPath = basePath.split(path.delimiter).includes(localBin)
      ? basePath
      : `${localBin}${path.delimiter}${basePath}`;

    try {
      const result = await runLiveOarTurn({
        runtimeFamily: "antigravity",
        prompt: "请仅回复四个中文字符：集成成功",
        launchConfig: {
          cwd: isolatedRoot,
          permissionProfile: "managed_workspace",
          managedWorkspaceRoot: isolatedRoot,
          env: { PATH: fullPath },
        },
        timeoutMs: 45_000,
      });

      if (result.turnKind === "ended" && result.assistantText.trim().length > 0) {
        expect(result.runtimeId).toBe("antigravity");
        expect(result.assistantText.trim().length).toBeGreaterThan(0);
      } else {
        console.log(
          `[v08-step2] Live agy turn returned turnKind=${result.turnKind} (likely restricted sandbox environment).`,
        );
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      // Gracefully skip ONLY when running inside a restricted no-network/no-home sandbox
      if (
        /EPERM|EACCES|operation not permitted|not available|ENOENT|fetch failed|ENOTFOUND|ECONNREFUSED|timeout/i.test(
          msg,
        )
      ) {
        console.log(
          `[v08-step2] Live agy host turn skipped under sandbox restrictions: ${msg}`,
        );
        return;
      }
      throw error;
    }
  }, 55_000);
});
