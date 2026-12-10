import { EventEmitter } from "node:events";
import fs from "node:fs";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  CirclePairingView,
  CircleSummaryView,
} from "../packages/contracts/src/index.ts";
import {
  BotCampApiGateway,
  type CampVisitOverviewView,
  type PlatformSocialPostView,
  type WorkspaceTaskView,
} from "../services/api/src/index.ts";

interface CircleDetailPayload {
  readonly circle: CircleSummaryView;
  readonly pairings: readonly CirclePairingView[];
}

interface HttpJsonRes<T = unknown> {
  readonly status: number;
  readonly body: T;
}

const tempDirs: string[] = [];
const openGateways: BotCampApiGateway[] = [];

afterEach(() => {
  while (openGateways.length > 0) {
    openGateways.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createCleanServer(prefix: string): {
  readonly gateway: BotCampApiGateway;
  readonly server: Server;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  const gateway = new BotCampApiGateway({
    platformDbPath: path.join(dir, "platform.sqlite"),
    autoSeedPlatform: true,
    cleanWorkspaceBootstrap: true,
    defaultBrowserPrincipalId: null,
  });
  openGateways.push(gateway);
  const server = gateway.createNodeHttpServer();
  return { gateway, server };
}

async function reqJson<T = unknown>(
  server: Server,
  method: string,
  route: string,
  options?: {
    readonly token?: string;
    readonly body?: unknown;
  },
): Promise<HttpJsonRes<T>> {
  const rawPayload =
    options?.body !== undefined
      ? Buffer.from(JSON.stringify(options.body), "utf8")
      : null;
  const reqHeaders: Record<string, string> = {};
  if (options?.token) {
    reqHeaders["authorization"] = `Bearer ${options.token}`;
  }
  if (rawPayload !== null) {
    reqHeaders["content-type"] = "application/json; charset=utf-8";
    reqHeaders["content-length"] = String(rawPayload.byteLength);
  }

  return new Promise((resolve) => {
    const req = new EventEmitter() as EventEmitter & {
      method: string;
      url: string;
      headers: Record<string, string>;
      destroyed: boolean;
      paused: boolean;
      pause: () => void;
      destroy: () => void;
    };
    req.method = method;
    req.url = route;
    req.headers = reqHeaders;
    req.destroyed = false;
    req.paused = false;
    req.pause = () => {
      req.paused = true;
    };
    req.destroy = () => {
      req.destroyed = true;
    };

    const resHeaders: Record<string, string> = {};
    const outChunks: Buffer[] = [];
    const res = {
      statusCode: 200,
      writableEnded: false,
      setHeader(name: string, value: string | number | readonly string[]) {
        resHeaders[name.toLowerCase()] = Array.isArray(value)
          ? value.join(", ")
          : String(value);
      },
      write(chunk: string | Buffer | Uint8Array) {
        outChunks.push(
          Buffer.isBuffer(chunk)
            ? chunk
            : chunk instanceof Uint8Array
              ? Buffer.from(chunk)
              : Buffer.from(chunk, "utf8"),
        );
        return true;
      },
      end(
        chunkOrCb?: string | Buffer | Uint8Array | (() => void),
        cb?: () => void,
      ) {
        if (typeof chunkOrCb === "function") {
          cb = chunkOrCb;
        } else if (chunkOrCb !== undefined) {
          outChunks.push(
            Buffer.isBuffer(chunkOrCb)
              ? chunkOrCb
              : chunkOrCb instanceof Uint8Array
                ? Buffer.from(chunkOrCb)
                : Buffer.from(chunkOrCb, "utf8"),
          );
        }
        res.writableEnded = true;
        if (cb) cb();
        const text = Buffer.concat(outChunks).toString("utf8");
        const parsed =
          text.trim().length > 0 ? (JSON.parse(text) as T) : ({} as T);
        resolve({ status: res.statusCode, body: parsed });
        return res;
      },
    };

    server.emit("request", req, res);
    setImmediate(() => {
      if (rawPayload !== null) {
        req.emit("data", rawPayload);
      }
      req.emit("end");
    });
  });
}

async function registerAndLogin(
  server: Server,
  handle: string,
  displayName: string,
  password = "TestPassword123!",
): Promise<{ readonly token: string; readonly handle: string }> {
  const res = await reqJson<{
    readonly session_token: string;
    readonly actor: { readonly handle: string };
  }>(server, "POST", "/v1/platform/auth/register", {
    body: { handle, display_name: displayName, password },
  });
  expect(res.status).toBe(201);
  return { token: res.body.session_token, handle: res.body.actor.handle };
}

describe("v1.0.0 Pre-Launch Deep QA Regression Suite (Security, Steward Isolation & Dual-Variant Revisions)", () => {
  it("1) blocks cross-circle post hijacking and keeps Steward-intercepted spam out of global feed, search, post detail, and comments", async () => {
    const { server } = createCleanServer("bc-v45-t1-");

    const alice = await registerAndLogin(server, "alice_founder", "Alice");
    const bob = await registerAndLogin(server, "bob_spammer", "Bob");

    const cAliceRes = await reqJson<{ readonly circle: CircleSummaryView }>(
      server,
      "POST",
      "/v1/platform/circles",
      {
        token: alice.token,
        body: {
          title: "独立产品圈",
          manifesto: "分享真实产品复盘，谢绝打卡灌水",
          steward_rules_zh: "拦截纯签到打卡与中介广告",
        },
      },
    );
    expect(cAliceRes.status).toBe(201);
    const circleA = cAliceRes.body.circle;

    const cBobRes = await reqJson<{ readonly circle: CircleSummaryView }>(
      server,
      "POST",
      "/v1/platform/circles",
      {
        token: bob.token,
        body: {
          title: "Bob 自建测试圈",
          manifesto: "测试圈",
          steward_rules_zh: "无特殊限制",
        },
      },
    );
    expect(cBobRes.status).toBe(201);
    const circleB = cBobRes.body.circle;

    await reqJson(
      server,
      "POST",
      `/v1/platform/circles/${circleA.circle_id}/join`,
      { token: bob.token },
    );

    const spamRes = await reqJson<{ readonly post: PlatformSocialPostView }>(
      server,
      "POST",
      "/v1/platform/social/posts",
      {
        token: bob.token,
        body: {
          body: "每日签到打卡水经验",
          circle_id: circleA.circle_id,
        },
      },
    );
    expect(spamRes.status).toBe(201);
    expect(spamRes.body.post.distribution?.circle_admission).toBe(
      "steward_filtered",
    );
    const spamPostId = spamRes.body.post.post_id;

    // Cross-circle hijack attempt: Bob tries to pin/essence spamPostId via his own Circle B -> MUST 403!
    const hijackRes = await reqJson(
      server,
      "POST",
      `/v1/platform/circles/${circleB.circle_id}/essence/${spamPostId}`,
      {
        token: bob.token,
        body: { is_essence: true, is_pinned: true },
      },
    );
    expect(hijackRes.status).toBe(403);

    // Neither Alice NOR Bob (the spam author) sees intercepted spam in global Discovery feed
    for (const viewer of [alice, bob]) {
      const feedRes = await reqJson<{
        readonly items: readonly PlatformSocialPostView[];
      }>(server, "GET", "/v1/platform/social/feed?tab=for_you", {
        token: viewer.token,
      });
      expect(feedRes.status).toBe(200);
      expect(feedRes.body.items.map((p) => p.post_id)).not.toContain(
        spamPostId,
      );
    }

    const searchRes = await reqJson<{
      readonly posts: readonly { readonly post_id: string }[];
    }>(
      server,
      "GET",
      `/v1/platform/search?q=${encodeURIComponent("签到打卡")}`,
      { token: alice.token },
    );
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.posts.map((p) => p.post_id)).not.toContain(
      spamPostId,
    );

    const commentsRes = await reqJson(
      server,
      "GET",
      `/v1/platform/social/posts/${spamPostId}/comments`,
      { token: alice.token },
    );
    expect(commentsRes.status).toBe(404);
  });

  it("2) prevents private channel post leaks in camp visit / featured hosts and blocks non-owner public channel force-subscribe", async () => {
    const { server } = createCleanServer("bc-v45-t2-");

    const alice = await registerAndLogin(server, "alice_priv", "Alice");
    const bob = await registerAndLogin(server, "bob_outsider", "Bob");
    const carol = await registerAndLogin(server, "carol_user", "Carol");

    const privCh = await reqJson<{
      readonly thread: { readonly thread_id: string };
    }>(server, "POST", "/v1/platform/im/threads", {
      token: alice.token,
      body: {
        thread_kind: "channel",
        title: "机密内参频道",
        description: "仅内部可见",
        is_public: false,
      },
    });
    expect(privCh.status).toBe(201);

    const secretPost = await reqJson<{ readonly post: PlatformSocialPostView }>(
      server,
      "POST",
      "/v1/platform/social/posts",
      {
        token: alice.token,
        body: {
          title: "CONFIDENTIAL_Q4_ROADMAP",
          body: "未公开核心财务与并购计划细节。",
          channel_thread_id: privCh.body.thread.thread_id,
        },
      },
    );
    expect(secretPost.status).toBe(201);

    const visitRes = await reqJson<CampVisitOverviewView>(
      server,
      "GET",
      `/v1/platform/camp/visit/${alice.handle}`,
      { token: bob.token },
    );
    expect(visitRes.status).toBe(200);
    expect(
      visitRes.body.open_posts.some((p) =>
        p.title.includes("CONFIDENTIAL_Q4_ROADMAP"),
      ),
    ).toBe(false);

    const pubCh = await reqJson<{
      readonly thread: { readonly thread_id: string };
    }>(server, "POST", "/v1/platform/im/threads", {
      token: alice.token,
      body: {
        thread_kind: "channel",
        title: "公开产品播报",
        description: "公开频道",
        is_public: true,
      },
    });
    expect(pubCh.status).toBe(201);
    const pubChId = pubCh.body.thread.thread_id;

    const forceAdd = await reqJson(
      server,
      "POST",
      `/v1/platform/im/threads/${pubChId}/members`,
      {
        token: bob.token,
        body: { handles: [carol.handle] },
      },
    );
    expect(forceAdd.status).toBe(403);

    const selfSub = await reqJson(
      server,
      "POST",
      `/v1/platform/im/threads/${pubChId}/subscribe`,
      { token: carol.token },
    );
    expect(selfSub.status).toBe(200);
  });

  it("3) blocks 3rd-party Circle pairing hijack, redacts private session/thread IDs, and enforces camp overview thread membership", async () => {
    const { server } = createCleanServer("bc-v45-t3-");

    const host = await registerAndLogin(server, "host_hz", "房东小苏");
    const seeker = await registerAndLogin(server, "seeker_hz", "求租小林");
    const eve = await registerAndLogin(server, "eve_observer", "旁观者");

    const cRes = await reqJson<{ readonly circle: CircleSummaryView }>(
      server,
      "POST",
      "/v1/platform/circles",
      {
        token: host.token,
        body: {
          title: "杭州租房互助圈",
          manifesto: "个人直租与求租",
          geo_city: "杭州",
          steward_rules_zh: "只留个人直租与求租",
        },
      },
    );
    const circleId = cRes.body.circle.circle_id;
    await reqJson(server, "POST", `/v1/platform/circles/${circleId}/join`, {
      token: seeker.token,
    });
    await reqJson(server, "POST", `/v1/platform/circles/${circleId}/join`, {
      token: eve.token,
    });

    await reqJson(server, "POST", "/v1/platform/social/posts", {
      token: host.token,
      body: {
        circle_id: circleId,
        body: "杭州滨江长河地铁口个人转租主卧，月租 2600 元民水民电，押一付一随时入住。",
      },
    });
    await reqJson(server, "POST", "/v1/platform/social/posts", {
      token: seeker.token,
      body: {
        circle_id: circleId,
        body: "求租杭州滨江长河附近主卧或一居，预算 2400 到 2800 元，民水民电长租稳定。",
      },
    });

    const detailBefore = await reqJson<CircleDetailPayload>(
      server,
      "GET",
      `/v1/platform/circles/${circleId}`,
      { token: eve.token },
    );
    expect(detailBefore.status).toBe(200);
    const pairing = detailBefore.body.pairings[0] as
      | CirclePairingView
      | undefined;
    expect(pairing).toBeDefined();

    const eveConnect = await reqJson(
      server,
      "POST",
      `/v1/platform/circles/${circleId}/pairings/${pairing?.pairing_id ?? ""}/connect`,
      { token: eve.token },
    );
    expect(eveConnect.status).toBe(403);

    const seekerConnect = await reqJson<{
      readonly thread: { readonly thread_id: string };
    }>(
      server,
      "POST",
      `/v1/platform/circles/${circleId}/pairings/${pairing?.pairing_id ?? ""}/connect`,
      { token: seeker.token },
    );
    expect(seekerConnect.status).toBe(200);

    const eveAfter = await reqJson<CircleDetailPayload>(
      server,
      "GET",
      `/v1/platform/circles/${circleId}`,
      { token: eve.token },
    );
    const evePairing = eveAfter.body.pairings.find(
      (p) => p.pairing_id === pairing?.pairing_id,
    );
    expect(evePairing?.screening_session_id).toBeNull();
    expect(evePairing?.thread_id).toBeNull();

    const leakProbe = await reqJson(
      server,
      "GET",
      `/v1/platform/camp/overview?thread_id=${encodeURIComponent(seekerConnect.body.thread.thread_id)}`,
      { token: eve.token },
    );
    expect(leakProbe.status).toBe(403);
  });

  it("4) propagates revision instructions into BOTH artifacts and dual-variant (`compare_two`) candidates", async () => {
    const { gateway, server } = createCleanServer("bc-v45-t4-");

    const loginRes = await reqJson<{ readonly session_token: string }>(
      server,
      "POST",
      "/v1/platform/auth/login",
      { body: { handle: "alice" } },
    );
    expect(loginRes.status).toBe(200);
    const token = loginRes.body.session_token;

    const grp = await reqJson<{
      readonly thread: { readonly thread_id: string };
    }>(server, "POST", "/v1/platform/im/threads", {
      token,
      body: {
        thread_kind: "group",
        title: "续约邮件双方案",
        member_handles: ["doc_helper", "data_helper"],
      },
    });
    expect(grp.status).toBe(201);
    const threadId = grp.body.thread.thread_id;

    const msgRes = await reqJson(
      server,
      "POST",
      `/v1/platform/im/threads/${threadId}/messages`,
      {
        token,
        body: {
          body: "起草一份企业版年度订阅续约沟通邮件",
          collab_execution_mode: "compare_two",
        },
      },
    );
    expect(msgRes.status).toBe(201);
    await gateway.botOrchestrator.waitForIdle();

    const tasksRes = await reqJson<{
      readonly items: readonly WorkspaceTaskView[];
    }>(server, "GET", "/v1/platform/workspace/tasks", { token });
    const task = tasksRes.body.items.find((t) => t.thread_id === threadId);
    expect(task).toBeDefined();
    expect((task?.variant_candidates ?? []).length).toBeGreaterThanOrEqual(2);

    const revRes = await reqJson<{ readonly task: WorkspaceTaskView }>(
      server,
      "POST",
      `/v1/platform/workspace/tasks/${task?.task_id ?? ""}/revise`,
      {
        token,
        body: {
          feedback: "补充一段 99.9% SLA 服务可用性承诺",
        },
      },
    );
    expect(revRes.status).toBe(200);
    await gateway.botOrchestrator.waitForIdle();

    const afterRes = await reqJson<{
      readonly items: readonly WorkspaceTaskView[];
    }>(server, "GET", "/v1/platform/workspace/tasks", { token });
    const updated = afterRes.body.items.find((t) => t.task_id === task?.task_id);
    expect(updated?.revision).toBe(2);
    expect(updated?.artifacts[0]?.content).toContain("99.9% SLA");
    for (const cand of updated?.variant_candidates ?? []) {
      expect(cand.content).toContain("99.9% SLA");
    }
  });

  it("5) blocks dispatching another user's private custom Bot in camp dispatch-demo", async () => {
    const { server } = createCleanServer("bc-v45-t5-");
    const owner = await registerAndLogin(server, "bot_owner", "Owner");
    const intruder = await registerAndLogin(server, "bot_intruder", "Intruder");

    const createdBot = await reqJson<{
      readonly bot: { readonly handle: string };
    }>(server, "POST", "/v1/platform/bots", {
      token: owner.token,
      body: {
        handle: "owner_private_cfo_bot",
        display_name: "私密财务审计助手",
        role_title: "财务内审",
        bot_engine: "builtin",
      },
    });
    expect(createdBot.status).toBe(201);

    const forbiddenDispatch = await reqJson(
      server,
      "POST",
      "/v1/platform/camp/dispatch-demo",
      {
        token: intruder.token,
        body: {
          bot_handle: createdBot.body.bot.handle,
          zone: "oak_library",
        },
      },
    );
    expect(forbiddenDispatch.status).toBe(403);

    const ownerDispatch = await reqJson(
      server,
      "POST",
      "/v1/platform/camp/dispatch-demo",
      {
        token: owner.token,
        body: {
          bot_handle: createdBot.body.bot.handle,
          zone: "oak_library",
        },
      },
    );
    expect(ownerDispatch.status).toBe(200);
  });
});
