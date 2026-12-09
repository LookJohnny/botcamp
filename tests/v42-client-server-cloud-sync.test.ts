import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  CircleSummaryView,
  SyncPullResponse,
  SyncPushResponse,
  SyncReplicateResult,
  SyncStatusView,
} from "../packages/contracts/src/index.js";
import {
  BotCampApiGateway,
  type AuthSessionResult,
  type BotPlaybookView,
  type PlatformMessageView,
  type PlatformThreadSummary,
  type PublicActorView,
  type WorkspaceTaskView,
} from "../services/api/src/index.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

const activeServers: http.Server[] = [];
const activeGateways: BotCampApiGateway[] = [];
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/**
 * Invokes a real `http.Server` returned by `BotCampApiGateway.createNodeHttpServer()`
 * using the standard Fetch API `Response` contract (used as fallback only when a
 * network-isolated sandbox denies `connect` EPERM on loopback sockets).
 */
async function invokeNodeHttpServerAsFetch(
  server: http.Server,
  targetUrl: URL,
  init?: RequestInit,
): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  const reqHeaders: Record<string, string> = {
    host: targetUrl.host,
  };
  if (init?.headers) {
    const hdrs = new Headers(init.headers);
    hdrs.forEach((val, key) => {
      reqHeaders[key.toLowerCase()] = val;
    });
  }

  let rawBodyBuf: Buffer | null = null;
  if (typeof init?.body === "string") {
    rawBodyBuf = Buffer.from(init.body, "utf8");
  } else if (init?.body instanceof Uint8Array) {
    rawBodyBuf = Buffer.from(init.body);
  }
  if (rawBodyBuf !== null && !reqHeaders["content-length"]) {
    reqHeaders["content-length"] = String(rawBodyBuf.byteLength);
  }

  return new Promise<Response>((resolve) => {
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
    req.url = `${targetUrl.pathname}${targetUrl.search}`;
    req.headers = reqHeaders;
    req.destroyed = false;
    req.paused = false;
    req.pause = () => {
      req.paused = true;
    };
    req.destroy = () => {
      req.destroyed = true;
    };

    const outHeaders = new Headers();
    const outChunks: Buffer[] = [];
    const res = {
      statusCode: 200,
      writableEnded: false,
      getHeader(name: string) {
        return outHeaders.get(name) ?? undefined;
      },
      setHeader(name: string, value: string | number | readonly string[]) {
        if (Array.isArray(value)) {
          outHeaders.delete(name);
          for (const v of value) {
            outHeaders.append(name, String(v));
          }
        } else {
          outHeaders.set(name, String(value));
        }
      },
      writeHead(
        statusCode: number,
        headersObj?: Record<string, string | number | readonly string[]>,
      ) {
        res.statusCode = statusCode;
        if (headersObj) {
          for (const [k, v] of Object.entries(headersObj)) {
            res.setHeader(k, v);
          }
        }
        return res;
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
        const bodyBuf = Buffer.concat(outChunks);
        const isNullBodyStatus =
          res.statusCode === 204 ||
          res.statusCode === 205 ||
          res.statusCode === 304;
        resolve(
          new Response(isNullBodyStatus ? null : bodyBuf, {
            status: res.statusCode,
            headers: outHeaders,
          }),
        );
      },
    };

    server.emit(
      "request",
      req as unknown as http.IncomingMessage,
      res as unknown as http.ServerResponse,
    );
    queueMicrotask(() => {
      if (rawBodyBuf !== null && !req.destroyed) {
        req.emit("data", rawBodyBuf);
      }
      if (!req.destroyed) {
        req.emit("end");
      }
    });
  });
}

async function closeServer(server: http.Server): Promise<void> {
  if (!server.listening) {
    return;
  }
  await new Promise<void>((resolve) => {
    try {
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
      server.close(() => resolve());
    } catch {
      resolve();
    }
  });
}

async function tryListenLoopback(server: http.Server): Promise<number | null> {
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
    const addr = server.address() as AddressInfo | null;
    if (!addr) {
      return null;
    }
    // Verify loopback TCP connect is permitted in this runtime environment
    await globalThis.fetch(`http://127.0.0.1:${String(addr.port)}/healthz`);
    return addr.port;
  } catch {
    await closeServer(server);
    return null;
  }
}

function extractCookiePair(setCookieHeader: string | null): string {
  if (!setCookieHeader) return "";
  return setCookieHeader.split(";")[0]?.trim() ?? "";
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) {
      await closeServer(srv);
    }
  }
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
  delete process.env["BOTCAMP_CORS_ORIGINS"];
});

describe("v4.2 client-server architecture, multi-platform cloud sync & deployment stack", () => {
  it("runs two real Node HTTP servers end-to-end: bidirectional cloud sync, zero-duplicate idempotency, SSRF guard, health probes, CORS, and session cookies", async () => {
    const cloudDir = makeTempDir("botcamp-v42-cloud-");
    const localDir = makeTempDir("botcamp-v42-local-");

    // 1. Spin up TWO real Node HTTP BotCamp servers:
    //    - Cloud Server: unseeded fail-closed production semantics (`BOTCAMP_DISABLE_DEMO_SEED=true`)
    //    - Local Desktop Server: clean workspace bootstrap with default local workstation account
    const cloudGateway = new BotCampApiGateway({
      deploymentMode: "saas",
      platformDbPath: path.join(cloudDir, "cloud.sqlite"),
      autoSeedPlatform: false,
      cleanWorkspaceBootstrap: false,
      allowDevImpersonation: false,
      defaultBrowserPrincipalId: null,
    });
    activeGateways.push(cloudGateway);
    const cloudServer = cloudGateway.createNodeHttpServer();
    activeServers.push(cloudServer);

    const liveCloudPort = await tryListenLoopback(cloudServer);
    const useLiveTcp = liveCloudPort !== null;
    const cloudBaseUrl = `http://127.0.0.1:${String(liveCloudPort ?? 18421)}`;

    const serverRegistry = new Map<string, http.Server>();
    serverRegistry.set(cloudBaseUrl, cloudServer);

    const testFetch: typeof fetch = async (input, init) => {
      if (useLiveTcp) {
        return globalThis.fetch(input, init);
      }
      const urlStr =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      const parsed = new URL(urlStr);
      const targetServer = serverRegistry.get(parsed.origin);
      if (!targetServer) {
        throw new Error(`Unexpected unrouted test fetch origin: ${parsed.origin}`);
      }
      return invokeNodeHttpServerAsFetch(targetServer, parsed, init);
    };

    const desktopGateway = new BotCampApiGateway({
      deploymentMode: "saas",
      platformDbPath: path.join(localDir, "desktop.sqlite"),
      autoSeedPlatform: true,
      cleanWorkspaceBootstrap: true,
      allowDevImpersonation: true,
      defaultBrowserPrincipalId: "pr_alice",
      allowLoopbackSync: true,
      ...(!useLiveTcp ? { cloudSyncFetch: testFetch } : {}),
    });
    activeGateways.push(desktopGateway);
    const desktopServer = desktopGateway.createNodeHttpServer();
    activeServers.push(desktopServer);

    const liveDesktopPort = useLiveTcp
      ? await tryListenLoopback(desktopServer)
      : null;
    const desktopBaseUrl = `http://127.0.0.1:${String(liveDesktopPort ?? 18422)}`;
    serverRegistry.set(desktopBaseUrl, desktopServer);

    // 2. Verify /healthz and /readyz probes on both servers
    const cloudHealthRes = await testFetch(`${cloudBaseUrl}/healthz`);
    expect(cloudHealthRes.status).toBe(200);
    const cloudHealth = (await cloudHealthRes.json()) as {
      readonly status: string;
      readonly ok: boolean;
      readonly db_ok: boolean;
      readonly deployment_mode: string;
      readonly server_instance_id: string;
    };
    expect(cloudHealth.status).toBe("ok");
    expect(cloudHealth.ok).toBe(true);
    expect(cloudHealth.db_ok).toBe(true);
    expect(cloudHealth.deployment_mode).toBe("saas");
    expect(cloudHealth.server_instance_id).toMatch(/^srv_/);

    const cloudReadyRes = await testFetch(`${cloudBaseUrl}/readyz`);
    expect(cloudReadyRes.status).toBe(200);
    const cloudReady = (await cloudReadyRes.json()) as {
      readonly status: string;
      readonly ready: boolean;
      readonly db_ok: boolean;
      readonly deployment_mode: string;
      readonly server_instance_id: string;
    };
    expect(cloudReady.status).toBe("ok");
    expect(cloudReady.ready).toBe(true);
    expect(cloudReady.db_ok).toBe(true);
    expect(cloudReady.deployment_mode).toBe("saas");

    const desktopHealthRes = await testFetch(`${desktopBaseUrl}/healthz`);
    expect(desktopHealthRes.status).toBe(200);
    const desktopHealth = (await desktopHealthRes.json()) as {
      readonly server_instance_id: string;
      readonly db_ok: boolean;
    };
    expect(desktopHealth.db_ok).toBe(true);
    expect(desktopHealth.server_instance_id).not.toBe(
      cloudHealth.server_instance_id,
    );

    // 3. Verify controlled CORS preflight & header exposure
    process.env["BOTCAMP_CORS_ORIGINS"] = "https://web.botcamp.example";

    const allowedCorsPreflight = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/status`,
      {
        method: "OPTIONS",
        headers: { Origin: "https://web.botcamp.example" },
      },
    );
    expect(allowedCorsPreflight.status).toBe(204);
    expect(
      allowedCorsPreflight.headers.get("access-control-allow-origin"),
    ).toBe("https://web.botcamp.example");
    const allowedHeaders =
      allowedCorsPreflight.headers.get("access-control-allow-headers") ?? "";
    expect(allowedHeaders).toContain("Content-Type");
    expect(allowedHeaders).toContain("Authorization");
    expect(allowedHeaders).toContain("Last-Event-ID");

    const loopbackCorsPreflight = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/status`,
      {
        method: "OPTIONS",
        headers: { Origin: "http://localhost:5173" },
      },
    );
    expect(loopbackCorsPreflight.status).toBe(204);
    expect(
      loopbackCorsPreflight.headers.get("access-control-allow-origin"),
    ).toBe("http://localhost:5173");

    const blockedCorsPreflight = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/status`,
      {
        method: "OPTIONS",
        headers: { Origin: "https://evil-untrusted.example" },
      },
    );
    expect(blockedCorsPreflight.status).toBe(204);
    expect(
      blockedCorsPreflight.headers.get("access-control-allow-origin"),
    ).toBeNull();

    // 4. Register user on Cloud Server & verify HttpOnly Session Cookie + CSRF Guard + Logout
    const registerRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/auth/register`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          handle: "alice_cloud",
          display_name: "Alice Cloud",
          password: "strong-cloud-password-2026",
          bio: "Initial cloud bio",
          role_title: "Founder",
        }),
      },
    );
    expect(registerRes.status).toBe(201);
    const registerSetCookie = registerRes.headers.get("set-cookie");
    expect(registerSetCookie).toContain("botcamp_session=");
    expect(registerSetCookie).toContain("HttpOnly");
    expect(registerSetCookie).toContain("SameSite=Lax");
    expect(registerSetCookie).toContain("Path=/");
    expect(registerSetCookie).toContain("Max-Age=2592000");

    const registered = (await registerRes.json()) as AuthSessionResult;
    expect(registered.actor.handle).toBe("alice_cloud");
    const initialCookiePair = extractCookiePair(registerSetCookie);
    expect(initialCookiePair).toBe(
      `botcamp_session=${registered.session_token}`,
    );

    // Safe GET with ONLY session cookie (no Authorization header) succeeds
    const cookieMeRes = await testFetch(`${cloudBaseUrl}/v1/platform/auth/me`, {
      headers: { Cookie: initialCookiePair },
    });
    expect(cookieMeRes.status).toBe(200);
    const cookieMe = (await cookieMeRes.json()) as {
      readonly actor: PublicActorView;
    };
    expect(cookieMe.actor.handle).toBe("alice_cloud");

    // Cross-site mutating POST with ONLY session cookie is BLOCKED (CSRF defense!)
    const csrfPostRes = await testFetch(`${cloudBaseUrl}/v1/platform/circles`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Cookie: initialCookiePair,
        Origin: "https://evil-csrf.example",
        "Sec-Fetch-Site": "cross-site",
      },
      body: JSON.stringify({
        title: "Should Be Blocked",
        manifesto: "CSRF test",
        steward_rules_zh: "CSRF test",
      }),
    });
    expect(csrfPostRes.status).toBe(401);

    // Logout clears cookie and revokes session token
    const logoutRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/auth/logout`,
      {
        method: "POST",
        headers: {
          Cookie: initialCookiePair,
          Origin: cloudBaseUrl,
          "Sec-Fetch-Site": "same-origin",
        },
      },
    );
    expect(logoutRes.status).toBe(200);
    const logoutSetCookie = logoutRes.headers.get("set-cookie");
    expect(logoutSetCookie).toContain("botcamp_session=;");
    expect(logoutSetCookie).toContain("Max-Age=0");

    // Revoked cookie can no longer authenticate
    const postLogoutMeRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/auth/me`,
      {
        headers: { Cookie: initialCookiePair },
      },
    );
    expect(postLogoutMeRes.status).toBe(401);

    // 5. Verify SSRF protection against cloud metadata IPs and RFC1918 private addresses
    for (const forbiddenUrl of [
      "http://169.254.169.254/latest/meta-data",
      "http://100.100.100.200/latest/meta-data",
      "http://10.0.0.12:4020",
      "http://192.168.1.50:4020",
      "http://public.botcamp.example",
    ]) {
      const ssrfRes = await testFetch(
        `${desktopBaseUrl}/v1/platform/sync/upstream`,
        {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            "x-actor-handle": "alice",
          },
          body: JSON.stringify({
            upstream_url: forbiddenUrl,
            remote_handle: "alice_cloud",
            password: "strong-cloud-password-2026",
          }),
        },
      );
      expect(ssrfRes.status, `Expected 400 SSRF block for ${forbiddenUrl}`).toBe(
        400,
      );
      const ssrfBody = (await ssrfRes.json()) as {
        readonly error: { readonly code: string };
      };
      expect(ssrfBody.error.code).toBe("SSRF_TARGET_BLOCKED");
    }

    // 6. Bind Local Desktop Server to Cloud Server via PUT /v1/platform/sync/upstream
    const bindRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/upstream`,
      {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-actor-handle": "alice",
        },
        body: JSON.stringify({
          upstream_url: cloudBaseUrl,
          remote_handle: "alice_cloud",
          password: "strong-cloud-password-2026",
          auto_sync: false,
        }),
      },
    );
    expect(bindRes.status).toBe(200);
    const bindStatus = (await bindRes.json()) as SyncStatusView;
    expect(bindStatus.upstream.configured).toBe(true);
    expect(bindStatus.upstream.upstream_url).toBe(cloudBaseUrl);
    expect(bindStatus.upstream.remote_handle).toBe("alice_cloud");
    expect(bindStatus.upstream.auto_sync).toBe(false);
    const initialDesktopBotCount = bindStatus.counts.custom_bots;
    expect(initialDesktopBotCount).toBe(2);
    // Remote token must never leak in API status JSON
    expect(JSON.stringify(bindStatus)).not.toContain("bcs_");

    // 7. Create rich entities on Local Desktop Server:
    //    (a) Saved Message note
    //    (b) Custom Assistant Bot + Playbook memory rule
    //    (c) Autonomous Circle
    //    (d) Deliverable Workspace Task with artifacts + variant_candidates + selected_variant_id
    //    (e) Profile preferences update
    const desktopHeaders = {
      "content-type": "application/json",
      "x-actor-handle": "alice",
    };

    const prefPatchRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/auth/me`,
      {
        method: "PATCH",
        headers: desktopHeaders,
        body: JSON.stringify({
          display_name: "Alice Workstation",
          bio: "Building sovereign multi-device AI workflows",
          role_title: "Staff Systems Engineer",
        }),
      },
    );
    expect(prefPatchRes.status).toBe(200);

    const savedThreadRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/im/saved`,
      { headers: desktopHeaders },
    );
    expect(savedThreadRes.status).toBe(200);
    const savedThreadPayload = (await savedThreadRes.json()) as {
      readonly thread: PlatformThreadSummary;
    };
    const savedNoteRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/im/threads/${savedThreadPayload.thread.thread_id}/messages`,
      {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({
          body: "Q3 Product Sync Memo: keep SQLite WAL + Caddy flush_interval -1",
        }),
      },
    );
    expect(savedNoteRes.status).toBe(201);

    const botCreateRes = await testFetch(`${desktopBaseUrl}/v1/platform/bots`, {
      method: "POST",
      headers: desktopHeaders,
      body: JSON.stringify({
        handle: "research_partner",
        display_name: "深度调研搭档",
        bio: "专精架构对标与竞品拆解",
        role_title: "调研专家",
        avatar_emoji: "🧭",
        avatar_hue: 165,
        system_prompt: "先给结论，再用表格列出关键证据与风险。",
        ask_questions: "请确认目标受众与截止时间。",
        reject_rules: "拒绝无事实来源的猜测。",
        bot_engine: "builtin",
      }),
    });
    expect(botCreateRes.status).toBe(201);

    const memRuleRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/bots/research_partner/playbook/rules`,
      {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({
          rule_kind: "must_ask",
          rule_text: "开始调研前务必先确认客户预算区间与上线窗口。",
        }),
      },
    );
    expect(memRuleRes.status).toBe(201);

    const circleCreateRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/circles`,
      {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({
          slug: "ai-builders-hangzhou",
          title: "杭州 AI 工程圈",
          manifesto: "分享真实可复现的 Agent 工程实践与开源架构。",
          steward_rules_zh: "谢绝培训广告与无源码标题党。",
          mineral_tone: "celadon",
          geo_city: "杭州",
        }),
      },
    );
    expect(circleCreateRes.status).toBe(201);

    const localAlice = desktopGateway.platformStore.resolveActorByHandle("alice");
    const localBot =
      desktopGateway.platformStore.resolveActorByHandle("research_partner");
    if (!localAlice || !localBot) {
      throw new Error("Expected local alice and research_partner actors");
    }
    const createdTask = desktopGateway.platformStore.createWorkspaceTask({
      explicitTaskId: "wt_sync_deliverable_01",
      threadId: null,
      title: "多端云同步协议设计文档",
      goal: "输出增量拉取与幂等推送的架构设计草案",
      requestedByActorId: localAlice.actor_id,
      assignedBotActorId: localBot.actor_id,
      status: "delivered",
      revision: 1,
      summary: "已完成增量游标、LWW 合并与 SSRF 边界设计。",
      artifacts: [
        {
          filename: "cloud-sync-spec.md",
          language: "markdown",
          content: "# Cloud Sync Spec\n\n- Idempotent push\n- Incremental pull\n",
          summary: "核心架构说明书",
        },
      ],
      variantCandidates: [
        {
          variant_id: "var_a",
          label: "精简版方案",
          author_bot_handle: "research_partner",
          author_display_name: "深度调研搭档",
          summary: "零外部依赖 SQLite WAL 方案",
          filename: "cloud-sync-spec.md",
          language: "markdown",
          content: "# Cloud Sync Spec (Lean)\n",
        },
      ],
      selectedVariantId: "var_a",
    });
    expect(createdTask.task_id).toBe("wt_sync_deliverable_01");

    // 8. Replicate Local Desktop -> Cloud Server
    const replicate1Res = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      {
        method: "POST",
        headers: desktopHeaders,
      },
    );
    expect(replicate1Res.status).toBe(200);
    const replicate1 = (await replicate1Res.json()) as SyncReplicateResult;
    expect(replicate1.pushed_items).toBeGreaterThanOrEqual(4);
    expect(replicate1.synced_at).toBeTruthy();
    expect(replicate1.status.upstream.last_synced_at).toBe(replicate1.synced_at);
    expect(replicate1.status.upstream.last_error).toBeNull();

    // 9. Device 2 (Mobile / Web client) logs into Cloud Server and immediately receives all synced entities!
    const device2LoginRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/auth/login`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          handle: "alice_cloud",
          password: "strong-cloud-password-2026",
        }),
      },
    );
    expect(device2LoginRes.status).toBe(200);
    const loginSetCookie = device2LoginRes.headers.get("set-cookie");
    expect(loginSetCookie).toContain("botcamp_session=");
    const device2Session = (await device2LoginRes.json()) as AuthSessionResult;
    const device2Headers = {
      "content-type": "application/json",
      Authorization: `Bearer ${device2Session.session_token}`,
    };

    // 9a. Preferences synced
    const cloudMeRes = await testFetch(`${cloudBaseUrl}/v1/platform/auth/me`, {
      headers: device2Headers,
    });
    expect(cloudMeRes.status).toBe(200);
    const cloudMe = (await cloudMeRes.json()) as {
      readonly actor: PublicActorView;
    };
    expect(cloudMe.actor.display_name).toBe("Alice Workstation");
    expect(cloudMe.actor.bio).toBe("Building sovereign multi-device AI workflows");
    expect(cloudMe.actor.role_title).toBe("Staff Systems Engineer");

    // 9b. Saved Message synced
    const cloudSavedRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/im/saved`,
      { headers: device2Headers },
    );
    expect(cloudSavedRes.status).toBe(200);
    const cloudSavedThread = (
      (await cloudSavedRes.json()) as { readonly thread: PlatformThreadSummary }
    ).thread;
    const cloudSavedMsgsRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/im/threads/${cloudSavedThread.thread_id}/messages`,
      { headers: device2Headers },
    );
    expect(cloudSavedMsgsRes.status).toBe(200);
    const cloudSavedMsgs = (
      (await cloudSavedMsgsRes.json()) as {
        readonly messages: readonly PlatformMessageView[];
      }
    ).messages;
    expect(cloudSavedMsgs.map((m) => m.body)).toContain(
      "Q3 Product Sync Memo: keep SQLite WAL + Caddy flush_interval -1",
    );

    // 9c. Custom Assistant Bot + Playbook memory rule synced
    const cloudBotsRes = await testFetch(`${cloudBaseUrl}/v1/platform/bots`, {
      headers: device2Headers,
    });
    expect(cloudBotsRes.status).toBe(200);
    const cloudBots = (
      (await cloudBotsRes.json()) as { readonly items: readonly PublicActorView[] }
    ).items;
    expect(cloudBots.some((b) => b.handle === "research_partner")).toBe(true);

    const cloudPlaybookRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/bots/research_partner/playbook`,
      { headers: device2Headers },
    );
    expect(cloudPlaybookRes.status).toBe(200);
    const cloudPlaybook = (await cloudPlaybookRes.json()) as BotPlaybookView;
    expect(
      cloudPlaybook.memories.some((m) =>
        m.rule_text.includes("确认客户预算区间与上线窗口"),
      ),
    ).toBe(true);

    // 9d. Circle synced and joined
    const cloudCirclesRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/circles`,
      { headers: device2Headers },
    );
    expect(cloudCirclesRes.status).toBe(200);
    const cloudCircles = (await cloudCirclesRes.json()) as {
      readonly joined: readonly CircleSummaryView[];
    };
    expect(
      cloudCircles.joined.some(
        (c) =>
          c.slug === "ai-builders-hangzhou" &&
          c.geo_city === "杭州" &&
          c.mineral_tone === "celadon",
      ),
    ).toBe(true);

    // 9e. Deliverable Workspace Task with artifacts & variant candidates synced
    const cloudTasksRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/workspace/tasks`,
      { headers: device2Headers },
    );
    expect(cloudTasksRes.status).toBe(200);
    const cloudTasks = (
      (await cloudTasksRes.json()) as { readonly items: readonly WorkspaceTaskView[] }
    ).items;
    const syncedTaskOnCloud = cloudTasks.find(
      (t) => t.task_id === "wt_sync_deliverable_01",
    );
    expect(syncedTaskOnCloud).toBeDefined();
    expect(syncedTaskOnCloud?.artifacts[0]?.filename).toBe("cloud-sync-spec.md");
    expect(syncedTaskOnCloud?.variant_candidates?.[0]?.variant_id).toBe("var_a");
    expect(syncedTaskOnCloud?.selected_variant_id).toBe("var_a");

    // 10. Device 2 creates & edits items directly on Cloud Server
    const cloudNote2Res = await testFetch(
      `${cloudBaseUrl}/v1/platform/im/threads/${cloudSavedThread.thread_id}/messages`,
      {
        method: "POST",
        headers: device2Headers,
        body: JSON.stringify({
          body: "Captured on Mobile PWA: add offline manifest & hybrid runner mode",
        }),
      },
    );
    expect(cloudNote2Res.status).toBe(201);

    const cloudBot2Res = await testFetch(`${cloudBaseUrl}/v1/platform/bots`, {
      method: "POST",
      headers: device2Headers,
      body: JSON.stringify({
        handle: "mobile_writer",
        display_name: "移动端写作助理",
        bio: "随时整理手机语音速记成结构化纪要",
        role_title: "写作助理",
        avatar_emoji: "✍️",
        avatar_hue: 220,
        bot_engine: "builtin",
      }),
    });
    expect(cloudBot2Res.status).toBe(201);

    const cloudCircle2Res = await testFetch(
      `${cloudBaseUrl}/v1/platform/circles`,
      {
        method: "POST",
        headers: device2Headers,
        body: JSON.stringify({
          slug: "mobile-founders",
          title: "移动端独立开发者圈",
          manifesto: "讨论 PWA、本地优先与多端同步体验。",
          steward_rules_zh: "保持纯粹工程交流。",
          mineral_tone: "terracotta",
          geo_city: "上海",
        }),
      },
    );
    expect(cloudCircle2Res.status).toBe(201);

    // Ensure slightly later timestamp for LWW preference update on Cloud
    await new Promise((resolve) => setTimeout(resolve, 15));
    const cloudPrefUpdateRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/auth/me`,
      {
        method: "PATCH",
        headers: device2Headers,
        body: JSON.stringify({
          bio: "Updated from Mobile Device 2 — multi-device sync live!",
        }),
      },
    );
    expect(cloudPrefUpdateRes.status).toBe(200);

    // 11. Replicate Cloud Server -> Local Desktop Server
    const replicate2Res = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      {
        method: "POST",
        headers: desktopHeaders,
      },
    );
    expect(replicate2Res.status).toBe(200);
    const replicate2 = (await replicate2Res.json()) as SyncReplicateResult;
    const expectedTotalBots = initialDesktopBotCount + 2;
    expect(replicate2.pulled_items).toBeGreaterThanOrEqual(4);
    expect(replicate2.status.counts.saved_messages).toBe(2);
    expect(replicate2.status.counts.custom_bots).toBe(expectedTotalBots);
    expect(replicate2.status.counts.circles_joined).toBe(2);
    expect(replicate2.status.counts.tasks).toBe(1);

    // Verify Device 2's changes are live on Local Desktop
    const localMeRes = await testFetch(`${desktopBaseUrl}/v1/platform/auth/me`, {
      headers: desktopHeaders,
    });
    const localMe = (await localMeRes.json()) as {
      readonly actor: PublicActorView;
    };
    expect(localMe.actor.bio).toBe(
      "Updated from Mobile Device 2 — multi-device sync live!",
    );

    const localSavedMsgsRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/im/threads/${savedThreadPayload.thread.thread_id}/messages`,
      { headers: desktopHeaders },
    );
    const localSavedMsgs = (
      (await localSavedMsgsRes.json()) as {
        readonly messages: readonly PlatformMessageView[];
      }
    ).messages;
    expect(localSavedMsgs).toHaveLength(2);
    expect(localSavedMsgs.map((m) => m.body)).toContain(
      "Captured on Mobile PWA: add offline manifest & hybrid runner mode",
    );

    const localCirclesRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/circles`,
      { headers: desktopHeaders },
    );
    const localCircles = (await localCirclesRes.json()) as {
      readonly joined: readonly CircleSummaryView[];
    };
    expect(localCircles.joined.map((c) => c.slug)).toEqual(
      expect.arrayContaining(["ai-builders-hangzhou", "mobile-founders"]),
    );

    // 12. Repeated idempotent syncs & manual bundle re-push produce ZERO duplicates!
    const replicate3Res = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      {
        method: "POST",
        headers: desktopHeaders,
      },
    );
    expect(replicate3Res.status).toBe(200);
    const replicate3 = (await replicate3Res.json()) as SyncReplicateResult;
    expect(replicate3.pulled_items).toBe(0);
    expect(replicate3.pushed_items).toBe(0);
    expect(replicate3.status.counts).toEqual({
      saved_messages: 2,
      bookmarks: 0,
      custom_bots: expectedTotalBots,
      tasks: 1,
      circles_joined: 2,
    });

    // Pull complete bundle from Cloud and push it back twice (same key + brand-new key)
    const fullPullRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0&limit=200`,
      { headers: device2Headers },
    );
    expect(fullPullRes.status).toBe(200);
    const fullPull = (await fullPullRes.json()) as SyncPullResponse;
    expect(fullPull.has_more).toBe(false);
    expect(fullPull.bundle.saved_notes).toHaveLength(2);
    expect(fullPull.bundle.custom_bots).toHaveLength(expectedTotalBots);
    expect(fullPull.bundle.circles).toHaveLength(2);
    expect(fullPull.bundle.tasks).toHaveLength(1);

    const replayPush1Res = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: device2Headers,
        body: JSON.stringify({
          client_device_id: "dev_mobile_test_1",
          idempotency_key: "idem_replay_001",
          bundle: fullPull.bundle,
        }),
      },
    );
    expect(replayPush1Res.status).toBe(200);
    const replayPush1 = (await replayPush1Res.json()) as SyncPushResponse;
    expect(replayPush1.accepted).toBe(true);
    expect(replayPush1.applied_count).toBe(0);

    // Same idempotency_key replay -> 200 accepted, applied_count === 0
    const replayPush2Res = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: device2Headers,
        body: JSON.stringify({
          client_device_id: "dev_mobile_test_1",
          idempotency_key: "idem_replay_001",
          bundle: fullPull.bundle,
        }),
      },
    );
    expect(replayPush2Res.status).toBe(200);
    const replayPush2 = (await replayPush2Res.json()) as SyncPushResponse;
    expect(replayPush2.applied_count).toBe(0);

    // Same idempotency_key with altered payload -> 409 conflict
    const conflictPushRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: device2Headers,
        body: JSON.stringify({
          client_device_id: "dev_mobile_test_1",
          idempotency_key: "idem_replay_001",
          bundle: {
            ...fullPull.bundle,
            saved_notes: [
              ...fullPull.bundle.saved_notes,
              {
                client_sync_id: "sync_note_conflict",
                content_hash: "abc",
                body: "Different payload under reused idempotency key",
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              },
            ],
          },
        }),
      },
    );
    expect(conflictPushRes.status).toBe(409);

    // Brand-new idempotency_key with identical bundle -> LWW/hash dedup keeps applied_count === 0 and zero duplicates
    const replayPush3Res = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: device2Headers,
        body: JSON.stringify({
          client_device_id: "dev_mobile_test_1",
          idempotency_key: "idem_replay_002",
          bundle: fullPull.bundle,
        }),
      },
    );
    expect(replayPush3Res.status).toBe(200);
    const replayPush3 = (await replayPush3Res.json()) as SyncPushResponse;
    expect(replayPush3.applied_count).toBe(0);

    const cloudStatusAfter = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/status`, {
        headers: device2Headers,
      })
    ).json()) as SyncStatusView;
    expect(cloudStatusAfter.counts).toEqual({
      saved_messages: 2,
      bookmarks: 0,
      custom_bots: expectedTotalBots,
      tasks: 1,
      circles_joined: 2,
    });

    // 13. Toggle auto_sync on and then unbind cleanly via DELETE /v1/platform/sync/upstream
    const enableAutoRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/upstream`,
      {
        method: "PUT",
        headers: desktopHeaders,
        body: JSON.stringify({
          upstream_url: cloudBaseUrl,
          remote_token: device2Session.session_token,
          auto_sync: true,
        }),
      },
    );
    expect(enableAutoRes.status).toBe(200);
    const autoStatus = (await enableAutoRes.json()) as SyncStatusView;
    expect(autoStatus.upstream.auto_sync).toBe(true);

    const removeRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/upstream`,
      {
        method: "DELETE",
        headers: desktopHeaders,
      },
    );
    expect(removeRes.status).toBe(200);
    const removedStatus = (await removeRes.json()) as SyncStatusView;
    expect(removedStatus.upstream.configured).toBe(false);
    expect(removedStatus.upstream.upstream_url).toBeNull();
  });

  it("ships valid 1-command cloud deployment stack and portable cross-platform release scripts", () => {
    const composePath = path.join(
      REPO_ROOT,
      "deploy",
      "docker-compose.cloud.yml",
    );
    const caddyPath = path.join(REPO_ROOT, "deploy", "Caddyfile");
    const readmePath = path.join(REPO_ROOT, "deploy", "README.md");
    const buildScriptPath = path.join(
      REPO_ROOT,
      "scripts",
      "build-portable-release.sh",
    );
    const installScriptPath = path.join(
      REPO_ROOT,
      "scripts",
      "install-cloud-or-cli.sh",
    );

    expect(fs.existsSync(composePath)).toBe(true);
    expect(fs.existsSync(caddyPath)).toBe(true);
    expect(fs.existsSync(readmePath)).toBe(true);
    expect(fs.existsSync(buildScriptPath)).toBe(true);
    expect(fs.existsSync(installScriptPath)).toBe(true);

    const composeYaml = fs.readFileSync(composePath, "utf8");
    expect(composeYaml).toContain("caddy:2-alpine");
    expect(composeYaml).toContain("./Caddyfile:/etc/caddy/Caddyfile:ro");
    expect(composeYaml).toContain('BOTCAMP_DISABLE_DEMO_SEED: "true"');
    expect(composeYaml).toContain("botcamp_cloud_data:/app/.botcamp-data");
    expect(composeYaml).toContain("/healthz");
    expect(composeYaml).not.toContain("POSTGRES_PASSWORD");

    const caddyfile = fs.readFileSync(caddyPath, "utf8");
    expect(caddyfile).toContain("/v1/platform/events*");
    expect(caddyfile).toContain("flush_interval -1");
    expect(caddyfile).toContain("reverse_proxy api:4020");

    for (const scriptPath of [buildScriptPath, installScriptPath]) {
      const check = spawnSync("bash", ["-n", scriptPath], { encoding: "utf8" });
      expect(check.status, `bash -n failed for ${scriptPath}: ${check.stderr}`).toBe(
        0,
      );
    }
  });
});
