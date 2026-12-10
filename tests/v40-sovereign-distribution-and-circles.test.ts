import { EventEmitter } from "node:events";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  CirclePairingView,
  CircleSubFilterFacet,
  CircleSummaryView,
  DistributionMilestoneNotice,
} from "../packages/contracts/src/index.js";
import {
  BotCampApiGateway,
  type CampOverviewView,
  type CloudLlmProviderView,
  type OnboardingStateView,
  type PlatformMessageView,
  type PlatformRealtimeEvent,
  type PlatformSocialPostView,
  type PlatformThreadSummary,
  type PublicActorView,
  type ScreeningSessionView,
  type SwitchableAccountView,
  type WorkspaceTaskView,
} from "../services/api/src/index.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

const activeGateways: BotCampApiGateway[] = [];
const tempDirs: string[] = [];

function trackGateway(gw: BotCampApiGateway): BotCampApiGateway {
  activeGateways.push(gw);
  return gw;
}

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeEphemeralDbPath(prefix: string): string {
  return path.join(makeTempDir(prefix), "platform.sqlite");
}

afterEach(() => {
  while (activeGateways.length > 0) {
    const gw = activeGateways.pop();
    try {
      gw?.close();
    } catch {
      // Ignore cleanup errors
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

interface HttpJsonResponse<T = unknown> {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: T;
}

/**
 * Invokes the real `http.Server` returned by `BotCampApiGateway.createNodeHttpServer()`
 * end-to-end (raw HTTP framing, header normalization, JSON serialization, security headers)
 * without opening a listening socket.
 */
async function invokeHttpJson<T = unknown>(
  server: http.Server,
  params: {
    readonly method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
    readonly path: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: unknown;
  },
): Promise<HttpJsonResponse<T>> {
  const rawPayload =
    params.body !== undefined ? Buffer.from(JSON.stringify(params.body), "utf8") : null;
  const reqHeaders: Record<string, string> = {
    ...(params.headers ?? {}),
  };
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
    req.method = params.method;
    req.url = params.path;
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
        if (cb) {
          cb();
        }
        const text = Buffer.concat(outChunks).toString("utf8");
        let parsed: unknown = text;
        if (text.length > 0) {
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = text;
          }
        }
        resolve({
          status: res.statusCode,
          headers: resHeaders,
          body: parsed as T,
        });
      },
    };

    server.emit(
      "request",
      req as unknown as http.IncomingMessage,
      res as unknown as http.ServerResponse,
    );

    queueMicrotask(() => {
      if (rawPayload !== null && !req.paused && !req.destroyed) {
        req.emit("data", rawPayload);
      }
      if (!req.paused && !req.destroyed) {
        req.emit("end");
      }
    });
  });
}

interface RegisteredSession {
  readonly actor: PublicActorView;
  readonly token: string;
  readonly headers: Readonly<Record<string, string>>;
}

async function registerUser(
  server: http.Server,
  handle: string,
  displayName: string,
  password = "Password123!",
): Promise<RegisteredSession> {
  const res = await invokeHttpJson<{
    readonly actor: PublicActorView;
    readonly session_token: string;
  }>(server, {
    method: "POST",
    path: "/v1/platform/auth/register",
    body: { handle, display_name: displayName, password },
  });
  expect(res.status).toBe(201);
  expect(res.body.actor.handle).toBe(handle);
  expect(res.body.session_token.length).toBeGreaterThan(8);
  return {
    actor: res.body.actor,
    token: res.body.session_token,
    headers: { authorization: `Bearer ${res.body.session_token}` },
  };
}

interface CircleListPayload {
  readonly joined: readonly CircleSummaryView[];
  readonly discover: readonly CircleSummaryView[];
  readonly total: number;
}

interface CircleDetailPayload {
  readonly circle: CircleSummaryView;
  readonly facets: readonly CircleSubFilterFacet[];
  readonly pinned_posts: readonly PlatformSocialPostView[];
  readonly stream_posts: readonly PlatformSocialPostView[];
  readonly essence_posts: readonly PlatformSocialPostView[];
  readonly pairings: readonly CirclePairingView[];
}

interface SocialFeedPayload {
  readonly tab: string;
  readonly items: readonly PlatformSocialPostView[];
  readonly has_more: boolean;
  readonly notifications: readonly DistributionMilestoneNotice[];
}

function createCleanGatewayAndServer(prefix: string): {
  readonly dbPath: string;
  readonly gateway: BotCampApiGateway;
  readonly server: http.Server;
} {
  const dbPath = makeEphemeralDbPath(prefix);
  const gateway = trackGateway(
    new BotCampApiGateway({
      platformDbPath: dbPath,
      autoSeedPlatform: false,
      allowDevImpersonation: false,
      defaultBrowserPrincipalId: null,
    }),
  );
  const server = gateway.createNodeHttpServer();
  return { dbPath, gateway, server };
}

describe("BotCamp v4.0 — Sovereign Information Distribution Platform & Autonomous Circles (圈子)", () => {
  it("Test 1 — 10-Second Autonomous Circle Creation & Steward Hatching", async () => {
    const { server } = createCleanGatewayAndServer("botcamp-v40-t1-");
    const founder = await registerUser(server, "lin_founder", "林主理");
    const member = await registerUser(server, "chen_member", "陈圈友");

    // Clean-slate verification: zero demo circles seeded when autoSeedPlatform=false
    const emptyList = await invokeHttpJson<CircleListPayload>(server, {
      method: "GET",
      path: "/v1/platform/circles",
      headers: founder.headers,
    });
    expect(emptyList.status).toBe(200);
    expect(emptyList.body.joined).toHaveLength(0);
    expect(emptyList.body.discover).toHaveLength(0);
    expect(emptyList.body.total).toBe(0);

    // 10-second autonomous circle creation with plain-Chinese Steward rule
    const stewardRulesZh =
      "只留个人直租转租，静默拦截中介引流与公寓托管水帖";
    const createRes = await invokeHttpJson<{ readonly circle: CircleSummaryView }>(
      server,
      {
        method: "POST",
        path: "/v1/platform/circles",
        headers: founder.headers,
        body: {
          title: "杭州当地找房圈",
          manifesto: "仅限杭州租客个人转租与房东直租，真实居住互助。",
          geo_city: "杭州",
          mineral_tone: "celadon",
          steward_rules_zh: stewardRulesZh,
        },
      },
    );
    expect(createRes.status).toBe(201);
    const created = createRes.body.circle;
    expect(created.title).toBe("杭州当地找房圈");
    expect(created.geo_city).toBe("杭州");
    expect(created.monogram).toBe("房");
    expect(created.mineral_tone).toBe("celadon");
    expect(created.steward_rules_zh).toBe(stewardRulesZh);
    expect(created.joined_by_me).toBe(true);
    expect(created.my_role).toBe("founder");
    expect(created.member_count).toBe(1);

    // Dedicated Steward Bot was auto-hatched and exists as a real bot profile
    expect(typeof created.steward_bot_handle).toBe("string");
    expect((created.steward_bot_handle ?? "").length).toBeGreaterThan(2);
    expect(created.steward_bot_display_name.length).toBeGreaterThan(0);

    const stewardProfile = await invokeHttpJson<{
      readonly actor: PublicActorView;
    }>(server, {
      method: "GET",
      path: `/v1/platform/profiles/${encodeURIComponent(created.steward_bot_handle ?? "")}`,
      headers: founder.headers,
    });
    expect(stewardProfile.status).toBe(200);
    expect(stewardProfile.body.actor.kind).toBe("bot");
    expect(stewardProfile.body.actor.handle).toBe(created.steward_bot_handle);

    // Founder sees the new Circle under `joined`
    const founderCircles = await invokeHttpJson<CircleListPayload>(server, {
      method: "GET",
      path: "/v1/platform/circles",
      headers: founder.headers,
    });
    expect(founderCircles.status).toBe(200);
    expect(founderCircles.body.joined.map((c) => c.circle_id)).toContain(
      created.circle_id,
    );
    expect(founderCircles.body.discover.map((c) => c.circle_id)).not.toContain(
      created.circle_id,
    );

    // Another user sees it under `discover`, then transitions to `joined` with role="member"
    const memberBefore = await invokeHttpJson<CircleListPayload>(server, {
      method: "GET",
      path: "/v1/platform/circles",
      headers: member.headers,
    });
    expect(memberBefore.status).toBe(200);
    expect(memberBefore.body.discover.map((c) => c.circle_id)).toContain(
      created.circle_id,
    );

    const joinRes = await invokeHttpJson<{
      readonly circle: CircleSummaryView;
      readonly joined: boolean;
    }>(server, {
      method: "POST",
      path: `/v1/platform/circles/${created.circle_id}/join`,
      headers: member.headers,
    });
    expect(joinRes.status).toBe(200);
    expect(joinRes.body.joined).toBe(true);
    expect(joinRes.body.circle.my_role).toBe("member");
    expect(joinRes.body.circle.member_count).toBe(2);

    // Non-founder cannot mutate Steward governance rules; founder can
    const forbiddenSteward = await invokeHttpJson(server, {
      method: "PATCH",
      path: `/v1/platform/circles/${created.circle_id}/steward`,
      headers: member.headers,
      body: { steward_rules_zh: "允许随意发广告" },
    });
    expect(forbiddenSteward.status).toBe(403);

    const updatedSteward = await invokeHttpJson<{
      readonly circle: CircleSummaryView;
    }>(server, {
      method: "PATCH",
      path: `/v1/platform/circles/${created.circle_id}/steward`,
      headers: founder.headers,
      body: {
        steward_rules_zh:
          "只留个人直租转租与避坑实测，静默拦截中介引流与公寓托管水帖",
      },
    });
    expect(updatedSteward.status).toBe(200);
    expect(updatedSteward.body.circle.steward_rules_zh).toContain("避坑实测");
  });

  it("Test 2 — Zero-Form Flexible Posting + Implicit Enrichment + Auto-Screening", async () => {
    const { server } = createCleanGatewayAndServer("botcamp-v40-t2-");
    const tenant = await registerUser(server, "sublet_alice", "滨江转租小苏");

    const circleRes = await invokeHttpJson<{ readonly circle: CircleSummaryView }>(
      server,
      {
        method: "POST",
        path: "/v1/platform/circles",
        headers: tenant.headers,
        body: {
          title: "杭州当地找房圈",
          manifesto: "仅限个人直租转租，零中介真实互助。",
          geo_city: "杭州",
          mineral_tone: "celadon",
          steward_rules_zh: "只留个人直租转租，静默拦截中介引流与公寓托管水帖",
        },
      },
    );
    expect(circleRes.status).toBe(201);
    const circle = circleRes.body.circle;

    // Xiaohongshu-style single-box flexible post: ONLY `body`, `circle_id`, `allow_agent_assist: true`
    // Explicitly omits `title` and omits manual `screening` fields!
    const postRes = await invokeHttpJson<{
      readonly post: PlatformSocialPostView;
    }>(server, {
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: tenant.headers,
      body: {
        body: "杭州滨江长河1号线个人转租朝南一居室。步行6分钟到长河地铁站，租金 2650/月，民水民电押一付一，月底前可入住，无中介费，中介勿扰。",
        circle_id: circle.circle_id,
        allow_agent_assist: true,
      },
    });
    expect(postRes.status).toBe(201);
    const post = postRes.body.post;

    // 1. Crisp editorial title was auto-derived from the opening sentence
    expect(post.title).toBe("杭州滨江长河1号线个人转租朝南一居室");
    expect(post.title.length).toBeGreaterThan(4);
    expect(post.title.length).toBeLessThanOrEqual(38);

    // 2. Circle origin emblem attached
    expect(post.circle?.circle_id).toBe(circle.circle_id);
    expect(post.circle?.monogram).toBe("房");

    // 3. Implicit distribution enrichment extracted modality, geo hierarchy, budget & tags
    expect(post.distribution).not.toBeNull();
    expect(post.distribution?.content_modality).toBe("supply");
    expect(post.distribution?.geo_city).toBe("杭州");
    expect(post.distribution?.geo_district).toBe("滨江");
    expect(post.distribution?.steward_verified_label).toContain("个人直租");

    const criteria = post.distribution?.implicit_criteria ?? null;
    expect(criteria).not.toBeNull();
    expect(criteria?.budget_min).toBe(2650);
    expect(criteria?.budget_max).toBe(2650);
    expect(criteria?.must_have_tags).toEqual(
      expect.arrayContaining(["杭州", "滨江", "个人转租", "一居室"]),
    );
    expect(criteria?.dealbreakers).toContain("不接中介");
    expect((criteria?.auto_questions ?? "").length).toBeGreaterThan(5);

    // 4. Zero-form auto-screening auto-wired to the dedicated Circle Steward Bot
    expect(post.screening?.enabled).toBe(true);
    expect(post.screening?.bot?.handle).toBe(circle.steward_bot_handle);
    expect((post.screening?.goal ?? "").length).toBeGreaterThan(0);
    expect((post.screening?.questions ?? "").length).toBeGreaterThan(0);
    expect((post.screening?.reject_rules ?? "").length).toBeGreaterThan(0);
  });

  it("Test 3 — Circle Steward AI Anti-Broker / Anti-Scalper / Anti-Water Gate", async () => {
    const { gateway, server } = createCleanGatewayAndServer("botcamp-v40-t3-");
    const founder = await registerUser(server, "hz_keeper", "杭州圈主");
    const spammer = await registerUser(server, "broker_spam", "全城房产号");
    const observer = await registerUser(server, "clean_reader", "安静读者");

    // Create housing Circle & fan-support Circle
    const housingRes = await invokeHttpJson<{ readonly circle: CircleSummaryView }>(
      server,
      {
        method: "POST",
        path: "/v1/platform/circles",
        headers: founder.headers,
        body: {
          title: "杭州当地找房圈",
          manifesto: "仅限个人直租转租，静默过滤中介引流。",
          geo_city: "杭州",
          mineral_tone: "celadon",
          steward_rules_zh: "只留个人直租转租，静默拦截中介引流与公寓托管水帖",
        },
      },
    );
    expect(housingRes.status).toBe(201);
    const housingCircle = housingRes.body.circle;

    const fanRes = await invokeHttpJson<{ readonly circle: CircleSummaryView }>(
      server,
      {
        method: "POST",
        path: "/v1/platform/circles",
        headers: founder.headers,
        body: {
          title: "杭州巡演原价应援圈",
          manifesto: "只留原价转票与观演 Repo，严禁黄牛溢价与代拍。",
          geo_city: "杭州",
          mineral_tone: "plum",
          steward_rules_zh: "只留原价转票与观演Repo，静默拦截黄牛溢价与代拍押金",
        },
      },
    );
    expect(fanRes.status).toBe(201);
    const fanCircle = fanRes.body.circle;

    // Seed 1 authentic personal sublet post into housingCircle
    const realPostRes = await invokeHttpJson<{
      readonly post: PlatformSocialPostView;
    }>(server, {
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: founder.headers,
      body: {
        body: "杭州滨江个人转租阳光主卧，2600/月，民水民电押一付一，步行长河站6分钟，无中介费，中介勿扰。",
        circle_id: housingCircle.circle_id,
      },
    });
    expect(realPostRes.status).toBe(201);
    const realPostId = realPostRes.body.post.post_id;

    // Subscribe observer to realtime SSE hub to confirm intercepted spam NEVER leaks over SSE
    const observerEvents: PlatformRealtimeEvent[] = [];
    const unsubscribe = gateway.platformEvents.subscribe(
      observer.actor.actor_id,
      (evt) => {
        observerEvents.push(evt);
      },
    );

    try {
      // 1. Spammer posts obvious fake broker spam into 杭州当地找房圈
      const brokerPostRes = await invokeHttpJson<{
        readonly post: PlatformSocialPostView;
      }>(server, {
        method: "POST",
        path: "/v1/platform/social/posts",
        headers: spammer.headers,
        body: {
          body: "房源充足全城皆有，管家直营零押金拎包入住，加微看百套多套可选",
          circle_id: housingCircle.circle_id,
        },
      });
      expect(brokerPostRes.status).toBe(201);
      const brokerPostId = brokerPostRes.body.post.post_id;

      // 2. Spammer posts a short check-in water filler post into 杭州当地找房圈 (no title!)
      const waterPostRes = await invokeHttpJson<{
        readonly post: PlatformSocialPostView;
      }>(server, {
        method: "POST",
        path: "/v1/platform/social/posts",
        headers: spammer.headers,
        body: {
          body: "每日签到打卡水经验",
          circle_id: housingCircle.circle_id,
        },
      });
      expect(waterPostRes.status).toBe(201);
      const waterPostId = waterPostRes.body.post.post_id;

      // 3. Spammer posts scalper spam into 杭州巡演原价应援圈
      const scalperPostRes = await invokeHttpJson<{
        readonly post: PlatformSocialPostView;
      }>(server, {
        method: "POST",
        path: "/v1/platform/social/posts",
        headers: spammer.headers,
        body: {
          body: "内部票溢价出，前排保真押金代拍保出，私信发座位图",
          circle_id: fanCircle.circle_id,
        },
      });
      expect(scalperPostRes.status).toBe(201);
      const scalperPostId = scalperPostRes.body.post.post_id;

      // Observer fetching Circle Space sees steward_intercepted_7d incremented & ZERO spam
      const housingDetail = await invokeHttpJson<CircleDetailPayload>(server, {
        method: "GET",
        path: `/v1/platform/circles/${housingCircle.circle_id}`,
        headers: observer.headers,
      });
      expect(housingDetail.status).toBe(200);
      expect(housingDetail.body.circle.steward_intercepted_7d).toBe(2);
      const housingStreamIds = housingDetail.body.stream_posts.map(
        (p) => p.post_id,
      );
      expect(housingStreamIds).toContain(realPostId);
      expect(housingStreamIds).not.toContain(brokerPostId);
      expect(housingStreamIds).not.toContain(waterPostId);

      // Observer fetching Discovery Feed & Circle-filtered Feed DOES NOT see ANY spam
      const publicFeed = await invokeHttpJson<SocialFeedPayload>(server, {
        method: "GET",
        path: "/v1/platform/social/feed",
        headers: observer.headers,
      });
      expect(publicFeed.status).toBe(200);
      const publicIds = publicFeed.body.items.map((p) => p.post_id);
      expect(publicIds).toContain(realPostId);
      expect(publicIds).not.toContain(brokerPostId);
      expect(publicIds).not.toContain(waterPostId);
      expect(publicIds).not.toContain(scalperPostId);

      const circleFeed = await invokeHttpJson<SocialFeedPayload>(server, {
        method: "GET",
        path: `/v1/platform/social/feed?circle_id=${housingCircle.circle_id}`,
        headers: observer.headers,
      });
      expect(circleFeed.status).toBe(200);
      const circleFeedIds = circleFeed.body.items.map((p) => p.post_id);
      expect(circleFeedIds).toContain(realPostId);
      expect(circleFeedIds).not.toContain(brokerPostId);
      expect(circleFeedIds).not.toContain(waterPostId);

      // Fan circle Steward intercepted the scalper post too
      const fanDetail = await invokeHttpJson<CircleDetailPayload>(server, {
        method: "GET",
        path: `/v1/platform/circles/${fanCircle.circle_id}`,
        headers: observer.headers,
      });
      expect(fanDetail.status).toBe(200);
      expect(fanDetail.body.circle.steward_intercepted_7d).toBe(1);
      expect(fanDetail.body.stream_posts.map((p) => p.post_id)).not.toContain(
        scalperPostId,
      );

      // Realtime SSE fanout for steward-filtered posts never leaked to observer
      const leakedIds = new Set([brokerPostId, waterPostId, scalperPostId]);
      const leakedEvents = observerEvents.filter((evt) => {
        if (evt.type !== "social.post.created") return false;
        const postPayload = (
          evt.payload as { readonly post?: { readonly post_id?: string } }
        ).post;
        return postPayload?.post_id !== undefined && leakedIds.has(postPayload.post_id);
      });
      expect(leakedEvents).toHaveLength(0);
    } finally {
      unsubscribe();
    }
  });

  it("Test 4 — Intra-Circle Bidirectional Pairing (求租 ⇄ 个人转租) & 1-Click Handoff to 对接中心", async () => {
    const { server } = createCleanGatewayAndServer("botcamp-v40-t4-");
    const host = await registerUser(server, "binjiang_host", "滨江转租房主");
    const seeker = await registerUser(server, "binjiang_seeker", "长河求租小周");

    // 1. Founder creates 杭州当地找房圈 & posts a flexible personal sublet
    const circleRes = await invokeHttpJson<{ readonly circle: CircleSummaryView }>(
      server,
      {
        method: "POST",
        path: "/v1/platform/circles",
        headers: host.headers,
        body: {
          title: "杭州当地找房圈",
          manifesto: "个人直租转租与同城求租互助。",
          geo_city: "杭州",
          mineral_tone: "celadon",
          steward_rules_zh: "只留个人直租转租，静默拦截中介引流与公寓托管水帖",
        },
      },
    );
    expect(circleRes.status).toBe(201);
    const circle = circleRes.body.circle;

    const subletRes = await invokeHttpJson<{
      readonly post: PlatformSocialPostView;
    }>(server, {
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: host.headers,
      body: {
        body: "杭州滨江长河地铁站附近个人转租朝南一居室，步行6分钟到1号线，租金2650/月，民水民电押一付一，五月底前入住，无中介费，谢绝中介。",
        circle_id: circle.circle_id,
        allow_agent_assist: true,
      },
    });
    expect(subletRes.status).toBe(201);
    const subletPost = subletRes.body.post;
    expect(subletPost.distribution?.content_modality).toBe("supply");

    // 2. Second member joins the circle & posts a flexible apartment-seeking note
    const joinRes = await invokeHttpJson(server, {
      method: "POST",
      path: `/v1/platform/circles/${circle.circle_id}/join`,
      headers: seeker.headers,
    });
    expect(joinRes.status).toBe(200);

    const seekRes = await invokeHttpJson<{
      readonly post: PlatformSocialPostView;
    }>(server, {
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: seeker.headers,
      body: {
        body: "求租滨江长河地铁站附近一居室，预算 2500-2900/月，五月底入住，谢绝中介",
        circle_id: circle.circle_id,
      },
    });
    expect(seekRes.status).toBe(201);
    const seekPost = seekRes.body.post;
    expect(seekPost.distribution?.content_modality).toBe("demand");
    expect(seekPost.distribution?.geo_city).toBe("杭州");
    expect(seekPost.distribution?.geo_district).toBe("滨江");
    expect(seekPost.distribution?.implicit_criteria?.budget_min).toBe(2500);
    expect(seekPost.distribution?.implicit_criteria?.budget_max).toBe(2900);

    // 3. Circle Detail surfaces an active bidirectional pairing (match_score_100 >= 70)
    const detailRes = await invokeHttpJson<CircleDetailPayload>(server, {
      method: "GET",
      path: `/v1/platform/circles/${circle.circle_id}`,
      headers: seeker.headers,
    });
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.circle.steward_paired_7d).toBeGreaterThanOrEqual(1);
    expect(detailRes.body.facets.map((f) => f.label_zh)).toEqual(
      expect.arrayContaining(["个人转租", "求租寻室友"]),
    );

    const matchedPairing = detailRes.body.pairings.find(
      (p) =>
        (p.post_a.post_id === subletPost.post_id &&
          p.post_b.post_id === seekPost.post_id) ||
        (p.post_a.post_id === seekPost.post_id &&
          p.post_b.post_id === subletPost.post_id),
    );
    expect(matchedPairing).toBeDefined();
    expect(matchedPairing?.match_score_100).toBeGreaterThanOrEqual(70);
    expect(matchedPairing?.status).toBe("suggested");
    expect(matchedPairing?.involves_me).toBe(true);
    expect((matchedPairing?.highlights ?? []).length).toBeGreaterThan(0);

    // 4. 1-Click Connect atomically opens/links a real `screening_sessions` thread (对接中心)
    const connectRes = await invokeHttpJson<{
      readonly pairing: CirclePairingView;
      readonly session: ScreeningSessionView | null;
      readonly thread: PlatformThreadSummary;
    }>(server, {
      method: "POST",
      path: `/v1/platform/circles/${circle.circle_id}/pairings/${matchedPairing?.pairing_id ?? ""}/connect`,
      headers: seeker.headers,
    });
    expect(connectRes.status).toBe(200);
    expect(connectRes.body.pairing.status).toBe("connected");
    expect(connectRes.body.session).not.toBeNull();
    const session = connectRes.body.session as ScreeningSessionView;
    const thread = connectRes.body.thread;

    expect(connectRes.body.pairing.screening_session_id).toBe(
      session.session_id,
    );
    expect(connectRes.body.pairing.thread_id).toBe(thread.thread_id);
    expect(session.thread_id).toBe(thread.thread_id);
    expect(session.source_kind).toBe("post");
    expect(session.source_post_id).toBe(subletPost.post_id);
    expect(session.assistant_bot.handle).toBe(circle.steward_bot_handle);
    expect(session.host.handle).toBe(host.actor.handle);
    expect(session.applicant.handle).toBe(seeker.actor.handle);

    // Both parties see the linked screening session in 对接中心 (`GET /v1/platform/screening/sessions`)
    const hostSessions = await invokeHttpJson<{
      readonly items: readonly ScreeningSessionView[];
    }>(server, {
      method: "GET",
      path: "/v1/platform/screening/sessions?role=host",
      headers: host.headers,
    });
    expect(hostSessions.status).toBe(200);
    expect(hostSessions.body.items.map((s) => s.session_id)).toContain(
      session.session_id,
    );

    const seekerSessions = await invokeHttpJson<{
      readonly items: readonly ScreeningSessionView[];
    }>(server, {
      method: "GET",
      path: "/v1/platform/screening/sessions?role=applicant",
      headers: seeker.headers,
    });
    expect(seekerSessions.status).toBe(200);
    expect(seekerSessions.body.items.map((s) => s.session_id)).toContain(
      session.session_id,
    );

    // Reception thread messages contain the Steward pairing handoff summary
    const threadMsgs = await invokeHttpJson<{
      readonly messages: readonly PlatformMessageView[];
    }>(server, {
      method: "GET",
      path: `/v1/platform/im/threads/${thread.thread_id}/messages`,
      headers: seeker.headers,
    });
    expect(threadMsgs.status).toBe(200);
    expect(
      threadMsgs.body.messages.some((m) => m.body.includes("守圈撮合推荐")),
    ).toBe(true);
  });

  it("Test 5 — Essence Wiki Archiving, FTS5 CJK Bigram Recall, Feedback & Pagination", async () => {
    const { dbPath, server } = createCleanGatewayAndServer("botcamp-v40-t5-");
    const founder = await registerUser(server, "wiki_founder", "攻略主理人");
    const viewerB = await registerUser(server, "viewer_beta", "反馈读者B");
    const viewerC = await registerUser(server, "viewer_gamma", "翻页读者C");
    const authorD = await registerUser(server, "author_delta", "山野作者D");
    const authorE = await registerUser(server, "author_epsilon", "咖啡作者E");

    const circleRes = await invokeHttpJson<{ readonly circle: CircleSummaryView }>(
      server,
      {
        method: "POST",
        path: "/v1/platform/circles",
        headers: founder.headers,
        body: {
          title: "杭州当地找房圈",
          manifesto: "沉淀真实租房攻略与个人直租转租。",
          geo_city: "杭州",
          mineral_tone: "celadon",
          steward_rules_zh: "只留个人直租转租与实测攻略，静默拦截中介广告",
        },
      },
    );
    expect(circleRes.status).toBe(201);
    const circle = circleRes.body.circle;

    // 1. Publish a detailed housing pitfall guide to archive into 精选沉淀 Wiki
    const guideRes = await invokeHttpJson<{
      readonly post: PlatformSocialPostView;
    }>(server, {
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: founder.headers,
      body: {
        title: "杭州租房合同避坑指南（2026实测版）",
        body: "1. 签约前必须核对房东房产证原件与身份证原件；\n2. 明确民水民电计费方式，避免商水商电翻倍；\n3. 入住当天对空调、墙面、水电表逐项拍照留存交割单；\n4. 押一付一退押条款写清自然损耗不扣押金，实测有效防坑。",
        circle_id: circle.circle_id,
      },
    });
    expect(guideRes.status).toBe(201);
    const guidePost = guideRes.body.post;

    // 2. Publish a Binjiang sublet post where "滨江转租" is NOT a contiguous substring
    //    (proves true SQLite FTS5 CJK bigram recall rather than substring matching!)
    const subletRes = await invokeHttpJson<{
      readonly post: PlatformSocialPostView;
    }>(server, {
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: founder.headers,
      body: {
        title: "长河站一居室无中介费个人出",
        body: "房子位于杭州滨江区长河地铁口步行5分钟，因工作调动急需个人转租，月租2700民水民电，可随时看房。",
        circle_id: circle.circle_id,
      },
    });
    expect(subletRes.status).toBe(201);
    const subletPost = subletRes.body.post;
    expect(subletPost.title.includes("滨江转租")).toBe(false);
    expect(subletPost.body.includes("滨江转租")).toBe(false);

    // 3. Publish additional distinct posts by multiple authors for multi-page pagination
    const extraBodies: readonly {
      readonly author: RegisteredSession;
      readonly title: string;
      readonly body: string;
    }[] = [
      {
        author: authorD,
        title: "九溪到十里琅珰春季踩线实测攻略",
        body: "全程5.4公里累计爬升380米，九溪烟树入口和龙井村茶农小卖部均有补给点，实测穿防滑徒步鞋更稳。",
      },
      {
        author: authorE,
        title: "杭州中山北路独立手冲咖啡自费探店",
        body: "自费实测两款浅烘水洗埃塞豆，柑橘与白桃风味清晰干净，无团购软广。",
      },
      {
        author: viewerC,
        title: "西湖区午潮山周末轻徒步路线记录",
        body: "早上8点山脚出发往返6.2公里，林荫覆盖高补给方便，适合新手拉练。",
      },
    ];
    for (const item of extraBodies) {
      const res = await invokeHttpJson(server, {
        method: "POST",
        path: "/v1/platform/social/posts",
        headers: item.author.headers,
        body: { title: item.title, body: item.body },
      });
      expect(res.status).toBe(201);
    }

    // 4. Essence Wiki Archiving: non-founder rejected (403); founder succeeds (200)
    const forbiddenEssence = await invokeHttpJson(server, {
      method: "POST",
      path: `/v1/platform/circles/${circle.circle_id}/essence/${guidePost.post_id}`,
      headers: viewerB.headers,
      body: { is_essence: true },
    });
    expect(forbiddenEssence.status).toBe(403);

    const archiveRes = await invokeHttpJson<{
      readonly post: PlatformSocialPostView;
      readonly circle: CircleSummaryView;
    }>(server, {
      method: "POST",
      path: `/v1/platform/circles/${circle.circle_id}/essence/${guidePost.post_id}`,
      headers: founder.headers,
      body: { is_essence: true, is_pinned: true },
    });
    expect(archiveRes.status).toBe(200);
    expect(archiveRes.body.post.distribution?.is_circle_essence).toBe(true);
    expect(archiveRes.body.post.distribution?.is_circle_pinned).toBe(true);
    expect(archiveRes.body.circle.essence_count).toBe(1);

    const detailAfterEssence = await invokeHttpJson<CircleDetailPayload>(
      server,
      {
        method: "GET",
        path: `/v1/platform/circles/${circle.circle_id}`,
        headers: viewerB.headers,
      },
    );
    expect(detailAfterEssence.status).toBe(200);
    expect(
      detailAfterEssence.body.essence_posts.map((p) => p.post_id),
    ).toContain(guidePost.post_id);
    expect(
      detailAfterEssence.body.pinned_posts.map((p) => p.post_id),
    ).toContain(guidePost.post_id);

    // 5. FTS5 CJK Bigram Multi-Term Recall (`?q=滨江 转租`, non-adjacent in post body)
    const ftsRes = await invokeHttpJson<SocialFeedPayload>(server, {
      method: "GET",
      path: `/v1/platform/social/feed?q=${encodeURIComponent("滨江 转租")}`,
      headers: viewerB.headers,
    });
    expect(ftsRes.status).toBe(200);
    expect(ftsRes.body.items.map((p) => p.post_id)).toContain(
      subletPost.post_id,
    );

    // 6. Feedback (`high_value` updates stats idempotently; `not_interested` hides post per-viewer)
    const hvRes1 = await invokeHttpJson<{
      readonly ok: true;
      readonly score: number;
    }>(server, {
      method: "POST",
      path: `/v1/platform/social/posts/${guidePost.post_id}/feedback`,
      headers: viewerB.headers,
      body: { kind: "high_value" },
    });
    expect(hvRes1.status).toBe(200);
    expect(hvRes1.body).toEqual({ ok: true, score: 2 });

    // Idempotent duplicate feedback must not double-count
    const hvRes2 = await invokeHttpJson<{
      readonly ok: true;
      readonly score: number;
    }>(server, {
      method: "POST",
      path: `/v1/platform/social/posts/${guidePost.post_id}/feedback`,
      headers: viewerB.headers,
      body: { kind: "high_value" },
    });
    expect(hvRes2.status).toBe(200);

    const guideDetail = await invokeHttpJson<{
      readonly post: PlatformSocialPostView;
    }>(server, {
      method: "GET",
      path: `/v1/platform/social/posts/${guidePost.post_id}`,
      headers: viewerB.headers,
    });
    expect(guideDetail.status).toBe(200);
    expect(guideDetail.body.post.distribution?.high_value_count).toBe(1);

    const dismissRes = await invokeHttpJson<{
      readonly ok: true;
      readonly score: number;
    }>(server, {
      method: "POST",
      path: `/v1/platform/social/posts/${subletPost.post_id}/feedback`,
      headers: viewerB.headers,
      body: { kind: "not_interested" },
    });
    expect(dismissRes.status).toBe(200);
    expect(dismissRes.body).toEqual({ ok: true, score: -1 });

    // Dismissed post is hidden for Viewer B...
    const feedViewerB = await invokeHttpJson<SocialFeedPayload>(server, {
      method: "GET",
      path: "/v1/platform/social/feed",
      headers: viewerB.headers,
    });
    expect(feedViewerB.status).toBe(200);
    expect(feedViewerB.body.items.map((p) => p.post_id)).not.toContain(
      subletPost.post_id,
    );

    // ...while remaining visible for Viewer C!
    const feedViewerCAll = await invokeHttpJson<SocialFeedPayload>(server, {
      method: "GET",
      path: "/v1/platform/social/feed",
      headers: viewerC.headers,
    });
    expect(feedViewerCAll.status).toBe(200);
    expect(feedViewerCAll.body.items.map((p) => p.post_id)).toContain(
      subletPost.post_id,
    );

    // 7. Pagination (`action=refresh&limit=2` -> `has_more: true` -> `action=load_more&limit=2`)
    const page1 = await invokeHttpJson<SocialFeedPayload>(server, {
      method: "GET",
      path: "/v1/platform/social/feed?action=refresh&limit=2",
      headers: viewerC.headers,
    });
    expect(page1.status).toBe(200);
    expect(page1.body.items).toHaveLength(2);
    expect(page1.body.has_more).toBe(true);
    const page1Ids = new Set(page1.body.items.map((p) => p.post_id));

    const page2 = await invokeHttpJson<SocialFeedPayload>(server, {
      method: "GET",
      path: "/v1/platform/social/feed?action=load_more&limit=2",
      headers: viewerC.headers,
    });
    expect(page2.status).toBe(200);
    expect(page2.body.items.length).toBeGreaterThanOrEqual(1);
    for (const p of page2.body.items) {
      expect(page1Ids.has(p.post_id)).toBe(false);
    }

    // 8. Persistence across SQLite DB reopen
    const reopenedGateway = trackGateway(
      new BotCampApiGateway({
        platformDbPath: dbPath,
        autoSeedPlatform: false,
        allowDevImpersonation: false,
        defaultBrowserPrincipalId: null,
      }),
    );
    const reopenedServer = reopenedGateway.createNodeHttpServer();
    const reopenedDetail = await invokeHttpJson<CircleDetailPayload>(
      reopenedServer,
      {
        method: "GET",
        path: `/v1/platform/circles/${circle.circle_id}`,
        headers: founder.headers,
      },
    );
    expect(reopenedDetail.status).toBe(200);
    expect(reopenedDetail.body.essence_posts.map((p) => p.post_id)).toContain(
      guidePost.post_id,
    );
  });

  it("Test 6 — Editorial UI Static Guardrails & Clean-Room Invariants", () => {
    const plazaPath = path.join(
      REPO_ROOT,
      "apps/web/src/client/components/PlazaStage.tsx",
    );
    const sidebarPath = path.join(
      REPO_ROOT,
      "apps/web/src/client/components/ContextSidebar.tsx",
    );

    const plazaSrc = fs.readFileSync(plazaPath, "utf8");
    const sidebarSrc = fs.readFileSync(sidebarPath, "utf8");

    // Required Autonomous Circles & Quiet-Luxury Editorial UI markers
    expect(sidebarSrc).toContain("my-circles-dock");
    expect(plazaSrc).toContain("create-circle-modal");
    expect(plazaSrc).toContain("精选沉淀 Wiki");
    expect(plazaSrc).toContain("圈内撮合");

    // Clean-Room & Anti-Clutter Guardrails across both UI components
    for (const [label, src] of [
      ["PlazaStage.tsx", plazaSrc],
      ["ContextSidebar.tsx", sidebarSrc],
    ] as const) {
      expect(src, `${label} must not reference localStorage`).not.toMatch(
        /\blocalStorage\b/,
      );
      expect(src, `${label} must not contain http:// literals`).not.toContain(
        "http://",
      );
      expect(src, `${label} must not contain https:// literals`).not.toContain(
        "https://",
      );
      expect(
        src,
        `${label} must not contain Weibo-style check-in XP clutter`,
      ).not.toContain("每日签到 +10");
      expect(
        src,
        `${label} must not contain gamified check-in banners`,
      ).not.toMatch(/连续签到|签到领积分|超话签到/);
    }
  });

  it("Test 7 — Clean Workspace Bootstrap Mode (Zero Fake Use Cases, Zero Tutorial Clutter)", async () => {
    const dbPath = makeEphemeralDbPath("botcamp-v40-clean-ws-");
    const gateway = trackGateway(
      new BotCampApiGateway({
        platformDbPath: dbPath,
        autoSeedPlatform: true,
        cleanWorkspaceBootstrap: true,
        defaultBrowserPrincipalId: "pr_alice",
        allowDevImpersonation: true,
      }),
    );
    const server = gateway.createNodeHttpServer();

    // 1. Accounts: ONLY 1 clean human owner ("Me") + 3 clean general-purpose built-in assistants
    const accountsRes = await invokeHttpJson<{
      readonly humans: readonly SwitchableAccountView[];
      readonly bots: readonly SwitchableAccountView[];
    }>(server, {
      method: "GET",
      path: "/v1/platform/auth/accounts",
    });
    expect(accountsRes.status).toBe(200);
    expect(accountsRes.body.humans).toHaveLength(1);
    const owner = accountsRes.body.humans[0];
    expect(owner?.actor_id).toBe("act_alice");
    expect(owner?.handle).toBe("alice");
    expect(owner?.display_name).toBe("Me");
    expect(owner?.role_title).toBe("");
    expect(owner?.bio).toBe("");
    expect(owner?.avatar_emoji).toBe("A");
    expect(owner?.avatar_hue).toBe(220);
    expect(owner?.requires_password).toBe(false);

    const botHandles = [...accountsRes.body.bots]
      .map((b) => b.handle)
      .sort();
    expect(botHandles).toEqual(["data_helper", "doc_helper", "guide"]);
    expect(
      accountsRes.body.bots.find((b) => b.handle === "doc_helper")
        ?.display_name,
    ).toBe("文档助手");
    expect(
      accountsRes.body.bots.find((b) => b.handle === "data_helper")
        ?.display_name,
    ).toBe("分析助手");
    expect(
      accountsRes.body.bots.find((b) => b.handle === "guide")?.display_name,
    ).toBe("接待助手");

    // 2. Zero-friction passwordless login as default owner `@alice`
    const loginRes = await invokeHttpJson<{
      readonly session_token: string;
      readonly actor: PublicActorView;
    }>(server, {
      method: "POST",
      path: "/v1/platform/auth/login",
      body: { handle: "alice" },
    });
    expect(loginRes.status).toBe(200);
    const headers = {
      authorization: `Bearer ${loginRes.body.session_token}`,
    };

    // 3. IM Threads: ONLY empty Saved Messages (`我的收藏`), ZERO fake use-case or tutorial threads
    const threadsRes = await invokeHttpJson<{
      readonly items: readonly PlatformThreadSummary[];
    }>(server, {
      method: "GET",
      path: "/v1/platform/im/threads",
      headers,
    });
    expect(threadsRes.status).toBe(200);
    expect(threadsRes.body.items).toHaveLength(1);
    const savedThread = threadsRes.body.items[0];
    expect(savedThread?.is_saved_messages).toBe(true);
    expect(savedThread?.title).toBe("我的收藏");

    const savedMsgsRes = await invokeHttpJson<{
      readonly messages: readonly PlatformMessageView[];
    }>(server, {
      method: "GET",
      path: `/v1/platform/im/threads/${savedThread?.thread_id ?? ""}/messages`,
      headers,
    });
    expect(savedMsgsRes.status).toBe(200);
    expect(savedMsgsRes.body.messages).toHaveLength(0);

    // 4. Onboarding is already completed (`step1..step3 = 1`) and does NOT spawn a fake guide thread
    const onboardingRes = await invokeHttpJson<OnboardingStateView>(server, {
      method: "GET",
      path: "/v1/platform/onboarding/state",
      headers,
    });
    expect(onboardingRes.status).toBe(200);
    expect(onboardingRes.body.is_all_completed).toBe(true);
    expect(onboardingRes.body.completed_count).toBe(3);

    const threadsAfterOnboarding = await invokeHttpJson<{
      readonly items: readonly PlatformThreadSummary[];
    }>(server, {
      method: "GET",
      path: "/v1/platform/im/threads",
      headers,
    });
    expect(threadsAfterOnboarding.status).toBe(200);
    expect(threadsAfterOnboarding.body.items).toHaveLength(1);

    // 5. Plaza feed, Circles, Workspace tasks & Screening sessions are 100% empty
    const feedRes = await invokeHttpJson<SocialFeedPayload>(server, {
      method: "GET",
      path: "/v1/platform/social/feed",
      headers,
    });
    expect(feedRes.status).toBe(200);
    expect(feedRes.body.items).toHaveLength(0);

    const circlesRes = await invokeHttpJson<CircleListPayload>(server, {
      method: "GET",
      path: "/v1/platform/circles",
      headers,
    });
    expect(circlesRes.status).toBe(200);
    expect(circlesRes.body.joined).toHaveLength(0);
    expect(circlesRes.body.discover).toHaveLength(0);
    expect(circlesRes.body.total).toBe(0);

    const tasksRes = await invokeHttpJson<{
      readonly items: readonly WorkspaceTaskView[];
    }>(server, {
      method: "GET",
      path: "/v1/platform/workspace/tasks",
      headers,
    });
    expect(tasksRes.status).toBe(200);
    expect(tasksRes.body.items).toHaveLength(0);

    const screeningRes = await invokeHttpJson<{
      readonly items: readonly ScreeningSessionView[];
    }>(server, {
      method: "GET",
      path: "/v1/platform/screening/sessions",
      headers,
    });
    expect(screeningRes.status).toBe(200);
    expect(screeningRes.body.items).toHaveLength(0);

    // 6. 3D Camp overview shows ONLY the 3 clean assistants & ZERO fake canteen/demo visitor funnel
    const campRes = await invokeHttpJson<CampOverviewView>(server, {
      method: "GET",
      path: "/v1/platform/camp/overview",
      headers,
    });
    expect(campRes.status).toBe(200);
    expect(
      campRes.body.villagers.map((v) => v.handle).sort(),
    ).toEqual(["data_helper", "doc_helper", "guide"]);
    expect(campRes.body.visitor_funnel).toHaveLength(0);
    expect(campRes.body.pending_escalations).toHaveLength(0);
    expect(campRes.body.uncollected_harvests).toHaveLength(0);

    // 7. Built-in AI provider templates remain available for BYO API key setup
    const providersRes = await invokeHttpJson<{
      readonly providers: readonly CloudLlmProviderView[];
    }>(server, {
      method: "GET",
      path: "/v1/platform/ai/providers",
      headers,
    });
    expect(providersRes.status).toBe(200);
    expect(providersRes.body.providers.map((p) => p.provider_id)).toEqual(
      expect.arrayContaining([
        "prov_openai",
        "prov_deepseek",
        "prov_anthropic",
      ]),
    );

    // 8. Publishing a real post does NOT lazily spawn a guide tutorial thread
    const postRes = await invokeHttpJson<{
      readonly post: PlatformSocialPostView;
    }>(server, {
      method: "POST",
      path: "/v1/platform/social/posts",
      headers,
      body: { body: "记录第一条真实的个人工作笔记。" },
    });
    expect(postRes.status).toBe(201);
    const threadsAfterPost = await invokeHttpJson<{
      readonly items: readonly PlatformThreadSummary[];
    }>(server, {
      method: "GET",
      path: "/v1/platform/im/threads",
      headers,
    });
    expect(threadsAfterPost.status).toBe(200);
    expect(threadsAfterPost.body.items).toHaveLength(1);

    // 9. Restart idempotency: reopening SQLite with cleanWorkspaceBootstrap preserves profile edits
    const patchRes = await invokeHttpJson<{ readonly actor: PublicActorView }>(
      server,
      {
        method: "PATCH",
        path: "/v1/platform/profiles/me",
        headers,
        body: { display_name: "Johnny" },
      },
    );
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.actor.display_name).toBe("Johnny");

    const reopened = trackGateway(
      new BotCampApiGateway({
        platformDbPath: dbPath,
        autoSeedPlatform: true,
        cleanWorkspaceBootstrap: true,
        defaultBrowserPrincipalId: "pr_alice",
        allowDevImpersonation: true,
      }),
    );
    const reopenedServer = reopened.createNodeHttpServer();
    const reopenedMe = await invokeHttpJson<{
      readonly actor: PublicActorView;
    }>(reopenedServer, {
      method: "GET",
      path: "/v1/platform/auth/me",
      headers,
    });
    expect(reopenedMe.status).toBe(200);
    expect(reopenedMe.body.actor.display_name).toBe("Johnny");

    // 10. Static verification that cli.ts defaults to cleanWorkspaceBootstrap unless BOTCAMP_ENABLE_DEMO_SEED=true
    const cliSrc = fs.readFileSync(
      path.join(REPO_ROOT, "services", "api", "src", "cli.ts"),
      "utf8",
    );
    expect(cliSrc).toContain("cleanWorkspaceBootstrap");
    expect(cliSrc).toContain("enableLegacyDemoSeed");
  });
});
