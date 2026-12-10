import fs from "node:fs";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { CircleSummaryView } from "../packages/contracts/src/index.ts";
import {
  BotCampApiGateway,
  type CampOverviewView,
  type PlatformSocialPostView,
  type ScreeningSessionView,
  type WorkspaceTaskView,
} from "../services/api/src/index.ts";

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
  urlPath: string,
  opts?: {
    readonly token?: string;
    readonly body?: unknown;
    readonly headers?: Record<string, string>;
  },
): Promise<HttpJsonRes<T>> {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const startAndSend = (port: number): void => {
      const payload =
        opts?.body !== undefined ? JSON.stringify(opts.body) : undefined;
      const headers: Record<string, string> = {
        accept: "application/json",
        ...(opts?.headers ?? {}),
      };
      if (opts?.token) {
        headers["authorization"] = `Bearer ${opts.token}`;
      }
      if (payload !== undefined) {
        headers["content-type"] = "application/json";
        headers["content-length"] = String(Buffer.byteLength(payload));
      }

      void fetch(`http://127.0.0.1:${String(port)}${urlPath}`, {
        method,
        headers,
        ...(payload !== undefined ? { body: payload } : {}),
      })
        .then(async (res) => {
          const text = await res.text();
          const parsed = text.length > 0 ? (JSON.parse(text) as T) : ({} as T);
          resolve({ status: res.status, body: parsed });
        })
        .catch(reject);
    };

    if (addr && typeof addr === "object") {
      startAndSend(addr.port);
      return;
    }
    server.listen(0, "127.0.0.1", () => {
      const bound = server.address();
      if (!bound || typeof bound !== "object") {
        reject(new Error("Failed to bind ephemeral server"));
        return;
      }
      startAndSend(bound.port);
    });
  });
}

async function registerUser(
  server: Server,
  handle: string,
  displayName: string,
  password = "StrongPassword123!",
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

describe("v1.1 5-Agent User Evaluation Fixes & Scale Upgrades", () => {
  it("1) isolates 3D Camp custom bots per tenant, binds shared-bot task authority to requester (never @alice), and generates domain-specific deliverables", async () => {
    const { gateway, server } = createCleanServer("bc-v46-t1-");
    const xiaoxia = await registerUser(server, "xiaoxia", "林小夏");
    const zhou = await registerUser(server, "partner_zhou", "周合伙人");

    // @xiaoxia creates her private screening assistant
    const customBot = await reqJson<{
      readonly bot: { readonly handle: string };
    }>(server, "POST", "/v1/platform/bots", {
      token: xiaoxia.token,
      body: {
        handle: "xiaoxia_private_helper",
        display_name: "夏屿商务初筛小助理",
        role_title: "品牌供应商初筛",
        bot_engine: "builtin",
      },
    });
    expect(customBot.status).toBe(201);

    // @partner_zhou's 3D Camp overview MUST NOT leak @xiaoxia's private assistant
    const zhouCamp = await reqJson<CampOverviewView>(
      server,
      "GET",
      "/v1/platform/camp/overview",
      { token: zhou.token },
    );
    expect(zhouCamp.status).toBe(200);
    expect(
      zhouCamp.body.villagers.some(
        (v) => v.handle === customBot.body.bot.handle,
      ),
    ).toBe(false);

    // @xiaoxia runs a domain task using shared system assistants: authority_owner_handle MUST be "xiaoxia" (not "alice")
    // and deliverable content MUST incorporate her actual ceramic supplier facets!
    const grp = await reqJson<{
      readonly thread: { readonly thread_id: string };
    }>(server, "POST", "/v1/platform/im/threads", {
      token: xiaoxia.token,
      body: {
        thread_kind: "group",
        title: "陶瓷香氛供应商询盘",
        member_handles: ["doc_helper"],
      },
    });
    expect(grp.status).toBe(201);

    const msg = await reqJson(
      server,
      "POST",
      `/v1/platform/im/threads/${grp.body.thread.thread_id}/messages`,
      {
        token: xiaoxia.token,
        body: {
          body: "@doc_helper /task 陶瓷香氛器皿代工厂首次询盘清单（起订量、打样费用、交期、质检标准、环保包装要求）",
        },
      },
    );
    expect(msg.status).toBe(201);
    await gateway.botOrchestrator.waitForIdle();

    const tasks = await reqJson<{
      readonly items: readonly WorkspaceTaskView[];
    }>(server, "GET", "/v1/platform/workspace/tasks", {
      token: xiaoxia.token,
    });
    const myTask = tasks.body.items.find(
      (t) => t.thread_id === grp.body.thread.thread_id,
    );
    expect(myTask).toBeDefined();
    expect(myTask?.authority_owner_handle).toBe("xiaoxia");
    const draftContent = myTask?.artifacts[0]?.content ?? "";
    expect(draftContent).toContain("起订量");
    expect(draftContent).toContain("打样费用");
    expect(draftContent).toContain("质检标准");
  });

  it("2) blocks private-channel published task & profile leaks and prevents channel subscribers from broadcasting", async () => {
    const { gateway, server } = createCleanServer("bc-v46-t2-");
    const owner = await registerUser(server, "chan_owner", "Owner");
    const sub = await registerUser(server, "chan_sub", "Subscriber");
    const outsider = await registerUser(server, "outsider_u", "Outsider");

    // Private channel + invite subscriber
    const privCh = await reqJson<{
      readonly thread: { readonly thread_id: string };
    }>(server, "POST", "/v1/platform/im/threads", {
      token: owner.token,
      body: {
        thread_kind: "channel",
        title: "内部董事会频道",
        is_public: false,
      },
    });
    expect(privCh.status).toBe(201);
    const privChId = privCh.body.thread.thread_id;

    await reqJson(
      server,
      "POST",
      `/v1/platform/im/threads/${privChId}/members`,
      {
        token: owner.token,
        body: { handles: [sub.handle] },
      },
    );

    // Subscriber cannot broadcast in channel
    const subBroadcast = await reqJson(
      server,
      "POST",
      `/v1/platform/im/threads/${privChId}/messages`,
      {
        token: sub.token,
        body: { body: "Subscriber unauthorized broadcast" },
      },
    );
    expect(subBroadcast.status).toBe(403);

    // Owner creates private task, publishes to PRIVATE channel, then revises to v2 with secret
    const grp = await reqJson<{
      readonly thread: { readonly thread_id: string };
    }>(server, "POST", "/v1/platform/im/threads", {
      token: owner.token,
      body: {
        thread_kind: "group",
        title: "私密并购组",
        member_handles: ["doc_helper"],
      },
    });
    await reqJson(
      server,
      "POST",
      `/v1/platform/im/threads/${grp.body.thread.thread_id}/messages`,
      {
        token: owner.token,
        body: { body: "@doc_helper /task 起草内部并购备忘录" },
      },
    );
    await gateway.botOrchestrator.waitForIdle();

    const ownerTasks = await reqJson<{
      readonly items: readonly WorkspaceTaskView[];
    }>(server, "GET", "/v1/platform/workspace/tasks", { token: owner.token });
    const taskId = ownerTasks.body.items[0]?.task_id ?? "";
    expect(taskId.length).toBeGreaterThan(0);

    const acceptPriv = await reqJson(
      server,
      "POST",
      `/v1/platform/workspace/tasks/${taskId}/accept`,
      {
        token: owner.token,
        body: {},
      },
    );
    expect(acceptPriv.status).toBe(200);

    const pubPriv = await reqJson(
      server,
      "POST",
      `/v1/platform/workspace/tasks/${taskId}/publish-to-feed`,
      {
        token: owner.token,
        body: {
          title: "PRIVATE_CHANNEL_MEMO",
          channel_thread_id: privChId,
          allow_template_reuse: false,
        },
      },
    );
    expect([200, 201]).toContain(pubPriv.status);

    // Outsider MUST get 403 on source task, MUST NOT enumerate it, and MUST NOT see it on owner's profile
    const outsiderTask = await reqJson(
      server,
      "GET",
      `/v1/platform/workspace/tasks/${taskId}`,
      { token: outsider.token },
    );
    expect(outsiderTask.status).toBe(403);

    const outsiderProfile = await reqJson<{
      readonly recent_posts: readonly PlatformSocialPostView[];
    }>(server, "GET", `/v1/platform/profiles/${owner.handle}`, {
      token: outsider.token,
    });
    expect(outsiderProfile.status).toBe(200);
    expect(
      outsiderProfile.body.recent_posts.some((p) =>
        p.title.includes("PRIVATE_CHANNEL_MEMO"),
      ),
    ).toBe(false);
  });

  it("3) enforces hard numeric & negation thresholds in AI screening, custom Circle Steward rules, persistent reputation, and tokenized Chinese search", async () => {
    const { gateway, server } = createCleanServer("bc-v46-t3-");
    const vc = await registerUser(server, "vc_host", "周合伙人");
    const applicant = await registerUser(server, "early_team", "早期团队");

    // Create Circle with custom Steward rule excluding domestic traditional outsourcing & budget < 5000
    const circleRes = await reqJson<{ readonly circle: CircleSummaryView }>(
      server,
      "POST",
      "/v1/platform/circles",
      {
        token: vc.token,
        body: {
          title: "出海 SaaS 早期投融资圈",
          manifesto: "专注跨境企业软件种子轮对接",
          geo_city: "杭州",
          steward_rules_zh:
            "禁止纯国内传统企业官网定制与小程序外包开发；项目预算不少于5000元",
        },
      },
    );
    expect(circleRes.status).toBe(201);
    const circleId = circleRes.body.circle.circle_id;

    await reqJson(server, "POST", `/v1/platform/circles/${circleId}/join`, {
      token: applicant.token,
    });

    // Violating post ("小程序外包开发" / "预算只有 100 元") is intercepted by Steward
    const spamPost = await reqJson<{ readonly post: PlatformSocialPostView }>(
      server,
      "POST",
      "/v1/platform/social/posts",
      {
        token: applicant.token,
        body: {
          circle_id: circleId,
          body: "承接纯国内传统企业官网定制与小程序外包开发，每个项目预算只有 100 元！",
        },
      },
    );
    expect(spamPost.status).toBe(201);
    expect(spamPost.body.post.distribution?.circle_admission).toBe(
      "steward_filtered",
    );

    // Leave & rejoin circle MUST NOT reset lowered reputation back to 0.5
    const detailAfterSpam = await reqJson<{
      readonly circle: CircleSummaryView;
    }>(server, "GET", `/v1/platform/circles/${circleId}`, {
      token: applicant.token,
    });
    const loweredRep = detailAfterSpam.body.circle.my_reputation_score ?? 0.5;
    expect(loweredRep).toBeLessThan(0.5);

    await reqJson(server, "POST", `/v1/platform/circles/${circleId}/leave`, {
      token: applicant.token,
    });
    await reqJson(server, "POST", `/v1/platform/circles/${circleId}/join`, {
      token: applicant.token,
    });
    const detailAfterRejoin = await reqJson<{
      readonly circle: CircleSummaryView;
    }>(server, "GET", `/v1/platform/circles/${circleId}`, {
      token: applicant.token,
    });
    expect(detailAfterRejoin.body.circle.my_reputation_score).toBeCloseTo(
      loweredRep,
      3,
    );

    // VC publishes thesis post with inline screening rules ("至少 3 家付费企业客户")
    const vcPost = await reqJson<{ readonly post: PlatformSocialPostView }>(
      server,
      "POST",
      "/v1/platform/social/posts",
      {
        token: vc.token,
        body: {
          circle_id: circleId,
          body: "寻找杭州出海 B2B SaaS 种子轮项目，要求至少 3 家付费企业客户，欢迎聊聊续约率与营收结构。",
          screening_questions: "请问目前有几家付费企业客户？年续约率如何？",
          screening_reject_rules: "少于 3 家付费企业客户请礼貌婉拒",
        },
      },
    );
    expect(vcPost.status).toBe(201);

    // Multi-keyword tokenized Chinese search ("杭州 出海") + wildcard "_" escaping
    const searchHit = await reqJson<{
      readonly circles?: readonly CircleSummaryView[];
      readonly posts: readonly PlatformSocialPostView[];
    }>(
      server,
      "GET",
      `/v1/platform/search?q=${encodeURIComponent("杭州 出海")}`,
      { token: vc.token },
    );
    expect(searchHit.status).toBe(200);
    expect(searchHit.body.posts.length).toBeGreaterThanOrEqual(1);
    expect((searchHit.body.circles ?? []).length).toBeGreaterThanOrEqual(1);

    const wildcardProbe = await reqJson<{
      readonly actors: readonly { readonly handle: string }[];
    }>(server, "GET", `/v1/platform/search?q=${encodeURIComponent("___")}`, {
      token: vc.token,
    });
    expect(wildcardProbe.status).toBe(200);
    expect(wildcardProbe.body.actors.length).toBe(0);

    // Applicant enters AI screening explicitly violating hard threshold ("只有 1 家付费企业客户")
    const openScr = await reqJson<{
      readonly session: ScreeningSessionView;
      readonly thread: { readonly thread_id: string };
    }>(
      server,
      "POST",
      `/v1/platform/social/posts/${encodeURIComponent(vcPost.body.post.post_id)}/inquire`,
      {
        token: applicant.token,
        body: {},
      },
    );
    expect([200, 201]).toContain(openScr.status);

    await reqJson(
      server,
      "POST",
      `/v1/platform/im/threads/${openScr.body.thread.thread_id}/messages`,
      {
        token: applicant.token,
        body: {
          body: "我们做杭州出海 SaaS 产品，但目前明确只有 1 家付费企业客户，低于 3 家要求，而且团队完全不会后端开发。",
        },
      },
    );
    await gateway.botOrchestrator.waitForIdle();

    const scrAfter = await reqJson<{ readonly session: ScreeningSessionView }>(
      server,
      "GET",
      `/v1/platform/screening/sessions/${openScr.body.session.session_id}`,
      { token: vc.token },
    );
    expect(scrAfter.status).toBe(200);
    expect(scrAfter.body.session.match_score ?? 100).toBeLessThanOrEqual(40);
    expect(scrAfter.body.session.status).not.toBe("matched");
  });
});
