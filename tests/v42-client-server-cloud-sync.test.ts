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
    expect([401, 403]).toContain(csrfPostRes.status);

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
    expect(initialDesktopBotCount).toBeGreaterThanOrEqual(0);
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

  async function spinUpCloudAndDesktopPair(options?: {
    readonly interceptFetch?: (
      baseFetch: typeof fetch,
    ) => typeof fetch;
  }) {
    const cloudDir = makeTempDir("botcamp-v11-cloud-");
    const localDir = makeTempDir("botcamp-v11-local-");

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
    const cloudBaseUrl = `http://127.0.0.1:${String(liveCloudPort ?? 18521)}`;

    const serverRegistry = new Map<string, http.Server>();
    serverRegistry.set(cloudBaseUrl, cloudServer);

    const rawFetch: typeof fetch = async (input, init) => {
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
    const syncFetch = options?.interceptFetch
      ? options.interceptFetch(rawFetch)
      : rawFetch;

    const desktopGateway = new BotCampApiGateway({
      deploymentMode: "saas",
      platformDbPath: path.join(localDir, "desktop.sqlite"),
      autoSeedPlatform: true,
      cleanWorkspaceBootstrap: true,
      allowDevImpersonation: true,
      defaultBrowserPrincipalId: "pr_alice",
      allowLoopbackSync: true,
      ...(!useLiveTcp || options?.interceptFetch
        ? { cloudSyncFetch: syncFetch }
        : {}),
    });
    activeGateways.push(desktopGateway);
    const desktopServer = desktopGateway.createNodeHttpServer();
    activeServers.push(desktopServer);

    const liveDesktopPort = useLiveTcp
      ? await tryListenLoopback(desktopServer)
      : null;
    const desktopBaseUrl = `http://127.0.0.1:${String(liveDesktopPort ?? 18522)}`;
    serverRegistry.set(desktopBaseUrl, desktopServer);

    // Register cloud user & bind desktop -> cloud
    const regRes = await rawFetch(`${cloudBaseUrl}/v1/platform/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        handle: "alice_v11",
        display_name: "Alice v1.1",
        password: "strong-v11-password-2026",
      }),
    });
    expect(regRes.status).toBe(201);
    const cloudSession = (await regRes.json()) as AuthSessionResult;
    const cloudHeaders = {
      "content-type": "application/json",
      Authorization: `Bearer ${cloudSession.session_token}`,
    };
    const desktopHeaders = {
      "content-type": "application/json",
      "x-actor-handle": "alice",
    };

    const bindRes = await rawFetch(
      `${desktopBaseUrl}/v1/platform/sync/upstream`,
      {
        method: "PUT",
        headers: desktopHeaders,
        body: JSON.stringify({
          upstream_url: cloudBaseUrl,
          remote_token: cloudSession.session_token,
          auto_sync: false,
        }),
      },
    );
    expect(bindRes.status).toBe(200);

    return {
      cloudGateway,
      desktopGateway,
      cloudBaseUrl,
      desktopBaseUrl,
      cloudHeaders,
      desktopHeaders,
      cloudSession,
      testFetch: rawFetch,
    };
  }

  it("v1.1 fix #1: preserves immutable Saved-Note client_sync_id across PATCH edits, propagates delete/bookmark/circle-leave tombstones, and blocks pre-delete resurrection", async () => {
    const {
      cloudBaseUrl,
      desktopBaseUrl,
      cloudHeaders,
      desktopHeaders,
      testFetch,
    } = await spinUpCloudAndDesktopPair();

    // 1. Create a native Saved Note on Desktop and replicate to Cloud
    const desktopSavedThread = (
      (await (
        await testFetch(`${desktopBaseUrl}/v1/platform/im/saved`, {
          headers: desktopHeaders,
        })
      ).json()) as { readonly thread: PlatformThreadSummary }
    ).thread;

    const noteCreateRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/im/threads/${desktopSavedThread.thread_id}/messages`,
      {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({ body: "Immutable Note v1" }),
      },
    );
    expect(noteCreateRes.status).toBe(201);
    const createdMsg = (
      (await noteCreateRes.json()) as { readonly message: PlatformMessageView }
    ).message;
    const expectedStableSyncId = `sync_note_${createdMsg.message_id}`;

    const pull1 = (await (
      await testFetch(`${desktopBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: desktopHeaders,
      })
    ).json()) as SyncPullResponse;
    expect(pull1.bundle.saved_notes).toHaveLength(1);
    expect(pull1.bundle.saved_notes[0]?.client_sync_id).toBe(
      expectedStableSyncId,
    );

    const rep1Res = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(rep1Res.status).toBe(200);

    // 2. Edit the Saved Note via PATCH /v1/platform/im/messages/:id on Desktop -> replicate to Cloud
    await new Promise((r) => setTimeout(r, 15));
    const patchRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/im/messages/${createdMsg.message_id}`,
      {
        method: "PATCH",
        headers: desktopHeaders,
        body: JSON.stringify({ body: "Immutable Note v2 (edited on desktop)" }),
      },
    );
    expect(patchRes.status).toBe(200);

    const pullAfterPatch = (await (
      await testFetch(`${desktopBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: desktopHeaders,
      })
    ).json()) as SyncPullResponse;
    expect(pullAfterPatch.bundle.saved_notes).toHaveLength(1);
    expect(pullAfterPatch.bundle.saved_notes[0]?.client_sync_id).toBe(
      expectedStableSyncId,
    );

    const rep2Res = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(rep2Res.status).toBe(200);

    // Cloud must have EXACTLY 1 note with the edited body (ZERO ghost duplicate!)
    const cloudSavedThread = (
      (await (
        await testFetch(`${cloudBaseUrl}/v1/platform/im/saved`, {
          headers: cloudHeaders,
        })
      ).json()) as { readonly thread: PlatformThreadSummary }
    ).thread;
    const cloudMsgsAfterDesktopEdit = (
      (await (
        await testFetch(
          `${cloudBaseUrl}/v1/platform/im/threads/${cloudSavedThread.thread_id}/messages`,
          { headers: cloudHeaders },
        )
      ).json()) as { readonly messages: readonly PlatformMessageView[] }
    ).messages;
    expect(cloudMsgsAfterDesktopEdit).toHaveLength(1);
    expect(cloudMsgsAfterDesktopEdit[0]?.body).toBe(
      "Immutable Note v2 (edited on desktop)",
    );

    // 3. Edit that SAME note on Cloud -> replicate back to Desktop (still ZERO duplicates!)
    await new Promise((r) => setTimeout(r, 15));
    const cloudMsgId = cloudMsgsAfterDesktopEdit[0]?.message_id;
    expect(cloudMsgId).toBeTruthy();
    const cloudPatchRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/im/messages/${cloudMsgId}`,
      {
        method: "PATCH",
        headers: cloudHeaders,
        body: JSON.stringify({ body: "Immutable Note v3 (edited on cloud)" }),
      },
    );
    expect(cloudPatchRes.status).toBe(200);

    const rep3Res = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(rep3Res.status).toBe(200);
    const desktopMsgsAfterCloudEdit = (
      (await (
        await testFetch(
          `${desktopBaseUrl}/v1/platform/im/threads/${desktopSavedThread.thread_id}/messages`,
          { headers: desktopHeaders },
        )
      ).json()) as { readonly messages: readonly PlatformMessageView[] }
    ).messages;
    expect(desktopMsgsAfterCloudEdit).toHaveLength(1);
    expect(desktopMsgsAfterCloudEdit[0]?.body).toBe(
      "Immutable Note v3 (edited on cloud)",
    );

    // Capture a pre-delete cached bundle from Cloud BEFORE deleting the note
    const preDeleteCloudPull = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncPullResponse;
    expect(preDeleteCloudPull.bundle.saved_notes).toHaveLength(1);

    // 4. Delete/retract the Saved Note on Desktop -> pull exposes tombstone -> replicate deletes on Cloud
    await new Promise((r) => setTimeout(r, 15));
    const delRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/im/messages/${createdMsg.message_id}`,
      {
        method: "DELETE",
        headers: desktopHeaders,
      },
    );
    expect(delRes.status).toBe(200);

    const pullWithTombstone = (await (
      await testFetch(`${desktopBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: desktopHeaders,
      })
    ).json()) as SyncPullResponse;
    const noteTombstone = pullWithTombstone.bundle.saved_notes.find(
      (n) => n.client_sync_id === expectedStableSyncId,
    );
    expect(noteTombstone?.deleted).toBe(true);
    expect(typeof noteTombstone?.deleted_at).toBe("string");

    const repDeleteRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(repDeleteRes.status).toBe(200);
    const repDelete = (await repDeleteRes.json()) as SyncReplicateResult;
    expect(repDelete.pushed_items).toBeGreaterThanOrEqual(1);

    const cloudStatusAfterDel = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/status`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncStatusView;
    expect(cloudStatusAfterDel.counts.saved_messages).toBe(0);

    // 5. Push stale pre-delete cached bundle back to Cloud -> MUST NOT resurrect deleted note!
    const staleResurrectPushRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "stale_offline_device",
          idempotency_key: "idem_stale_resurrect_note_1",
          bundle: {
            preferences: null,
            saved_notes: preDeleteCloudPull.bundle.saved_notes,
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [],
          },
        }),
      },
    );
    expect(staleResurrectPushRes.status).toBe(200);
    const staleResurrectPush =
      (await staleResurrectPushRes.json()) as SyncPushResponse;
    expect(staleResurrectPush.applied_count).toBe(0);

    const cloudStatusStillDeleted = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/status`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncStatusView;
    expect(cloudStatusStillDeleted.counts.saved_messages).toBe(0);

    // 6. Direct push of a deleted: true Saved Note & Bookmark tombstone applies (`applied_count >= 1`)
    const directTombPushRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_mobile_del",
          idempotency_key: "idem_direct_tombstone_1",
          bundle: {
            preferences: null,
            saved_notes: [
              {
                client_sync_id: "sync_note_remote_deleted_only",
                content_hash: "e3b0c44298fc1c149afbf4c8996fb924",
                body: "",
                created_at: "2026-05-01T00:00:00.000Z",
                updated_at: "2026-05-02T00:00:00.000Z",
                deleted: true,
                deleted_at: "2026-05-02T00:00:00.000Z",
              },
            ],
            bookmarks: [
              {
                post_id: "post_deleted_bm_01",
                updated_at: "2026-05-02T00:00:00.000Z",
                deleted: true,
                deleted_at: "2026-05-02T00:00:00.000Z",
              },
            ],
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [],
          },
        }),
      },
    );
    expect(directTombPushRes.status).toBe(200);
    const directTombPush = (await directTombPushRes.json()) as SyncPushResponse;
    expect(directTombPush.applied_count).toBe(2);

    // 7. Native bookmark removal creates a persistent tombstone exposed in pull
    const postRes = await testFetch(`${cloudBaseUrl}/v1/platform/social/posts`, {
      method: "POST",
      headers: cloudHeaders,
      body: JSON.stringify({
        title: "Bookmark Sync Post",
        body: "Testing bookmark removal tombstones",
      }),
    });
    expect(postRes.status).toBe(201);
    const createdPost = (
      (await postRes.json()) as { readonly post: { readonly post_id: string } }
    ).post;

    // Bookmark ON then OFF
    const bmOnRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/social/posts/${createdPost.post_id}/bookmark`,
      { method: "POST", headers: cloudHeaders },
    );
    expect(bmOnRes.status).toBe(200);
    const preUnbmPull = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncPullResponse;
    expect(
      preUnbmPull.bundle.bookmarks?.some(
        (b) => b.post_id === createdPost.post_id && !b.deleted,
      ),
    ).toBe(true);

    await new Promise((r) => setTimeout(r, 15));
    const bmOffRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/social/posts/${createdPost.post_id}/bookmark`,
      { method: "POST", headers: cloudHeaders },
    );
    expect(bmOffRes.status).toBe(200);

    const postUnbmPull = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncPullResponse;
    const bmTombstone = postUnbmPull.bundle.bookmarks?.find(
      (b) => b.post_id === createdPost.post_id,
    );
    expect(bmTombstone?.deleted).toBe(true);
    expect(typeof bmTombstone?.deleted_at).toBe("string");

    // Stale pre-unbookmark push must not resurrect the bookmark
    const staleBmRes = await testFetch(`${cloudBaseUrl}/v1/platform/sync/push`, {
      method: "POST",
      headers: cloudHeaders,
      body: JSON.stringify({
        client_device_id: "stale_bm_device",
        idempotency_key: "idem_stale_bm_resurrect",
        bundle: {
          preferences: null,
          saved_notes: [],
          bookmarks: preUnbmPull.bundle.bookmarks ?? [],
          custom_bots: [],
          tasks: [],
          circles: [],
          read_cursors: [],
        },
      }),
    });
    expect(staleBmRes.status).toBe(200);
    expect(((await staleBmRes.json()) as SyncPushResponse).applied_count).toBe(0);

    // 8. Circle leave (`joined: false`) syncs across servers & resists stale resurrection
    // Register Bob on Desktop to create a circle that Alice joins as a non-founder member
    const bobRegRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/auth/register`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          handle: "bob_circle_host",
          display_name: "Bob Host",
          password: "bob-password-2026",
        }),
      },
    );
    expect(bobRegRes.status).toBe(201);
    const bobSession = (await bobRegRes.json()) as AuthSessionResult;
    const bobHeaders = {
      "content-type": "application/json",
      Authorization: `Bearer ${bobSession.session_token}`,
    };

    const bobCircleRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/circles`,
      {
        method: "POST",
        headers: bobHeaders,
        body: JSON.stringify({
          slug: "rust-systems-hangzhou",
          title: "Rust 系统编程圈",
          manifesto: "讨论异步 IO、存储引擎与零拷贝实践。",
          steward_rules_zh: "保持高信噪比技术交流。",
          mineral_tone: "slate",
          geo_city: "杭州",
        }),
      },
    );
    expect(bobCircleRes.status).toBe(201);

    const aliceJoinRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/circles/rust-systems-hangzhou/join`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(aliceJoinRes.status).toBe(200);

    // Replicate join Desktop -> Cloud
    const repJoinRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(repJoinRes.status).toBe(200);

    const cloudCirclesJoined = (
      (await (
        await testFetch(`${cloudBaseUrl}/v1/platform/circles`, {
          headers: cloudHeaders,
        })
      ).json()) as { readonly joined: readonly CircleSummaryView[] }
    ).joined;
    expect(
      cloudCirclesJoined.some((c) => c.slug === "rust-systems-hangzhou"),
    ).toBe(true);

    // Capture pre-leave bundle from Cloud
    const preLeaveCloudPull = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncPullResponse;

    // Alice leaves circle on Desktop
    await new Promise((r) => setTimeout(r, 15));
    const aliceLeaveRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/circles/rust-systems-hangzhou/leave`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(aliceLeaveRes.status).toBe(200);

    // Desktop pull exposes `joined: false` tombstone
    const desktopLeavePull = (await (
      await testFetch(`${desktopBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: desktopHeaders,
      })
    ).json()) as SyncPullResponse;
    const leftCircleItem = desktopLeavePull.bundle.circles.find(
      (c) => c.slug === "rust-systems-hangzhou",
    );
    expect(leftCircleItem?.joined).toBe(false);
    expect(leftCircleItem?.deleted).toBe(true);

    // Replicate leave Desktop -> Cloud
    const repLeaveRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(repLeaveRes.status).toBe(200);
    const repLeave = (await repLeaveRes.json()) as SyncReplicateResult;
    expect(repLeave.pushed_items).toBeGreaterThanOrEqual(1);

    const cloudCirclesAfterLeave = (
      (await (
        await testFetch(`${cloudBaseUrl}/v1/platform/circles`, {
          headers: cloudHeaders,
        })
      ).json()) as { readonly joined: readonly CircleSummaryView[] }
    ).joined;
    expect(
      cloudCirclesAfterLeave.some((c) => c.slug === "rust-systems-hangzhou"),
    ).toBe(false);

    // Stale pre-leave bundle must NOT resurrect circle membership on Cloud
    const staleJoinRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "stale_circle_device",
          idempotency_key: "idem_stale_circle_resurrect",
          bundle: {
            preferences: null,
            saved_notes: [],
            custom_bots: [],
            tasks: [],
            circles: preLeaveCloudPull.bundle.circles,
            read_cursors: [],
          },
        }),
      },
    );
    expect(staleJoinRes.status).toBe(200);
    expect(((await staleJoinRes.json()) as SyncPushResponse).applied_count).toBe(
      0,
    );
  });

  it("v1.1 fix #2: rejects >500 items on single /push with 400 VALIDATION_FAILED, chunks replicate-now into <=200 pages with per-chunk cursor advancement, and preserves concurrent local edits during pull", async () => {
    const pushChunkSizes: number[] = [];
    let failOnSecondPush = false;
    let pushCallCounter = 0;

    const {
      cloudBaseUrl,
      desktopBaseUrl,
      cloudHeaders,
      desktopHeaders,
      testFetch,
    } = await spinUpCloudAndDesktopPair({
      interceptFetch: (baseFetch) => async (input, init) => {
        const urlStr =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (
          urlStr.endsWith("/v1/platform/sync/push") &&
          init?.method === "POST" &&
          typeof init.body === "string"
        ) {
          pushCallCounter += 1;
          const parsed = JSON.parse(init.body) as {
            readonly bundle: {
              readonly preferences: unknown;
              readonly saved_notes?: readonly unknown[];
              readonly bookmarks?: readonly unknown[];
              readonly custom_bots?: readonly unknown[];
              readonly tasks?: readonly unknown[];
              readonly circles?: readonly unknown[];
              readonly read_cursors?: readonly unknown[];
            };
          };
          const b = parsed.bundle;
          const total =
            (b.preferences ? 1 : 0) +
            (b.saved_notes?.length ?? 0) +
            (b.bookmarks?.length ?? 0) +
            (b.custom_bots?.length ?? 0) +
            (b.tasks?.length ?? 0) +
            (b.circles?.length ?? 0) +
            (b.read_cursors?.length ?? 0);
          pushChunkSizes.push(total);
          if (failOnSecondPush && pushCallCounter === 2) {
            return new Response(
              JSON.stringify({
                error: {
                  code: "POLICY_VIOLATION",
                  message: "Simulated transient chunk #2 failure",
                },
              }),
              {
                status: 503,
                headers: { "content-type": "application/json" },
              },
            );
          }
        }
        return baseFetch(input, init);
      },
    });

    // 1. Single POST /sync/push with 501 saved_notes -> 400 VALIDATION_FAILED (no silent .slice(0, 500))
    const oversizedNotes = Array.from({ length: 501 }, (_, idx) => ({
      client_sync_id: `sync_note_over_${String(idx)}`,
      content_hash: `hash_${String(idx)}`,
      body: `Oversized note #${String(idx)}`,
      created_at: "2026-06-01T00:00:00.000Z",
      updated_at: "2026-06-01T00:00:00.000Z",
    }));
    const overPushRes = await testFetch(`${cloudBaseUrl}/v1/platform/sync/push`, {
      method: "POST",
      headers: cloudHeaders,
      body: JSON.stringify({
        client_device_id: "dev_bulk",
        idempotency_key: "idem_oversized_501",
        bundle: {
          preferences: null,
          saved_notes: oversizedNotes,
          custom_bots: [],
          tasks: [],
          circles: [],
          read_cursors: [],
        },
      }),
    });
    expect(overPushRes.status).toBe(400);
    const overBody = (await overPushRes.json()) as {
      readonly error: { readonly code: string };
    };
    expect(overBody.error.code).toBe("VALIDATION_FAILED");

    // 2. Seed 520 local Saved Notes on Desktop (via 2 valid pushes of 260 each)
    for (let batch = 0; batch < 2; batch += 1) {
      const notes = Array.from({ length: 260 }, (_, idx) => {
        const n = batch * 260 + idx;
        return {
          client_sync_id: `sync_note_bulk_${String(n).padStart(4, "0")}`,
          body: `Bulk desktop note #${String(n)}`,
          created_at: "2026-06-01T01:00:00.000Z",
          updated_at: "2026-06-01T01:00:00.000Z",
        };
      });
      const seedRes = await testFetch(`${desktopBaseUrl}/v1/platform/sync/push`, {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({
          client_device_id: "dev_seed",
          idempotency_key: `idem_seed_batch_${String(batch)}`,
          bundle: {
            preferences: null,
            saved_notes: notes,
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [],
          },
        }),
      });
      expect(seedRes.status).toBe(200);
    }

    // Simulate failure on chunk #2 first so we verify per-chunk cursor advancement + last_error persistence!
    failOnSecondPush = true;
    pushCallCounter = 0;
    pushChunkSizes.length = 0;

    const failedRepRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(failedRepRes.status).toBe(502);

    const statusAfterPartialFail = (await (
      await testFetch(`${desktopBaseUrl}/v1/platform/sync/status`, {
        headers: desktopHeaders,
      })
    ).json()) as SyncStatusView;
    // Chunk #1 was acked so last_pushed_seq advanced > 0, and last_error was persisted!
    expect(statusAfterPartialFail.upstream.last_pushed_seq).toBeGreaterThan(0);
    expect(statusAfterPartialFail.upstream.last_pushed_seq).toBeLessThan(
      statusAfterPartialFail.latest_sync_seq,
    );
    expect(statusAfterPartialFail.upstream.last_error).toContain(
      "Simulated transient chunk #2 failure",
    );

    // Retry replication with transient failure resolved -> pushes ONLY remaining chunks (all <= 200)
    failOnSecondPush = false;
    const retryRepRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(retryRepRes.status).toBe(200);
    const retryRep = (await retryRepRes.json()) as SyncReplicateResult;
    expect(retryRep.status.upstream.last_error).toBeNull();
    expect(pushChunkSizes.length).toBeGreaterThanOrEqual(3);
    for (const sz of pushChunkSizes) {
      expect(sz).toBeLessThanOrEqual(200);
    }

    // Cloud must have ALL 520 notes without truncation!
    const cloudStatusAfterBulk = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/status`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncStatusView;
    expect(cloudStatusAfterBulk.counts.saved_messages).toBe(520);

    // 3. Concurrent local edit during multi-page pull MUST NOT be dropped by bare entity_key dedup!
    // Cloud currently has 520 notes (`sync_note_bulk_0000`..`sync_note_bulk_0519`), so pulling from
    // `since_seq=0` takes 3 pages (200 + 200 + 120). `sync_note_bulk_0000` is pulled on Page 1 and
    // added to `pulledEntityVersions`. Before Page 2 completes, we mutate `sync_note_bulk_0000`
    // locally on `local2`. Because dedup tracks `(entity_key, hash::updated_at)`, `local2` MUST
    // push the concurrent local edit back to Cloud!
    let injectedConcurrentEdit = false;
    let pullPageCount = 0;
    const concurrentNoteId = "sync_note_bulk_0000";

    const cloudSeqBeforeConcurrent = (
      (await (
        await testFetch(`${cloudBaseUrl}/v1/platform/sync/status`, {
          headers: cloudHeaders,
        })
      ).json()) as SyncStatusView
    ).latest_sync_seq;

    const local2Dir = makeTempDir("botcamp-v11-concurrent-");
    const local2BaseUrl = "http://127.0.0.1:18599";
    const local2GatewayRef: { current: BotCampApiGateway | null } = {
      current: null,
    };
    const local2Registry = new Map<string, http.Server>();
    const local2Fetch: typeof fetch = async (input, init) => {
      const urlStr =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (urlStr.includes("/v1/platform/sync/pull?")) {
        pullPageCount += 1;
        if (pullPageCount === 2 && !injectedConcurrentEdit) {
          injectedConcurrentEdit = true;
          // Page 1 already applied `sync_note_bulk_0000` and recorded it in `pulledEntityVersions`.
          // Mutate `sync_note_bulk_0000` locally BEFORE page 2 returns!
          const alice2 =
            local2GatewayRef.current?.platformStore.resolveActorByHandle("alice");
          if (alice2 && local2GatewayRef.current) {
            local2GatewayRef.current.platformStore.cloudSync.pushDelta(alice2.actor_id, {
              client_device_id: "local2_concurrent_editor",
              idempotency_key: "idem_local2_concurrent_edit",
              bundle: {
                preferences: null,
                saved_notes: [
                  {
                    client_sync_id: concurrentNoteId,
                    content_hash: "ignored",
                    body: "CONCURRENT LOCAL EDIT DURING PULL",
                    created_at: "2026-06-01T01:00:00.000Z",
                    updated_at: "2026-07-02T00:00:00.000Z",
                  },
                ],
                custom_bots: [],
                tasks: [],
                circles: [],
                read_cursors: [],
              },
            });
          }
        }
      }
      const parsed = new URL(urlStr);
      const srv = local2Registry.get(parsed.origin);
      if (srv) {
        return invokeNodeHttpServerAsFetch(srv, parsed, init);
      }
      return testFetch(input, init);
    };

    const local2Gateway = new BotCampApiGateway({
      deploymentMode: "saas",
      platformDbPath: path.join(local2Dir, "desktop2.sqlite"),
      autoSeedPlatform: true,
      cleanWorkspaceBootstrap: true,
      allowDevImpersonation: true,
      defaultBrowserPrincipalId: "pr_alice",
      allowLoopbackSync: true,
      cloudSyncFetch: local2Fetch,
    });
    local2GatewayRef.current = local2Gateway;
    activeGateways.push(local2Gateway);
    const local2Server = local2Gateway.createNodeHttpServer();
    activeServers.push(local2Server);
    local2Registry.set(local2BaseUrl, local2Server);

    const bind2Res = await local2Fetch(
      `${local2BaseUrl}/v1/platform/sync/upstream`,
      {
        method: "PUT",
        headers: desktopHeaders,
        body: JSON.stringify({
          upstream_url: cloudBaseUrl,
          remote_token: cloudHeaders.Authorization.replace("Bearer ", ""),
          auto_sync: false,
        }),
      },
    );
    expect(bind2Res.status).toBe(200);

    const repConcurrentRes = await local2Fetch(
      `${local2BaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(repConcurrentRes.status).toBe(200);
    expect(injectedConcurrentEdit).toBe(true);

    const cloudDeltaAfterConcurrent = (await (
      await testFetch(
        `${cloudBaseUrl}/v1/platform/sync/pull?since_seq=${String(cloudSeqBeforeConcurrent)}&limit=200`,
        { headers: cloudHeaders },
      )
    ).json()) as SyncPullResponse;
    const updatedOnCloud = cloudDeltaAfterConcurrent.bundle.saved_notes.find(
      (n) => n.client_sync_id === concurrentNoteId,
    );
    expect(updatedOnCloud?.body).toBe("CONCURRENT LOCAL EDIT DURING PULL");
  });

  it("v1.1 fix #3, #4, #5: validates strict ISO-8601 timestamps, same-batch LWW [2029, 2028], omitted-timestamp idempotency retry, clamped read_cursors, and avatar_emoji/avatar_hue preference sync", async () => {
    const {
      cloudBaseUrl,
      desktopBaseUrl,
      cloudHeaders,
      desktopHeaders,
      testFetch,
    } = await spinUpCloudAndDesktopPair();

    // 1. Strict ISO-8601 validation rejects malformed created_at / updated_at / deleted_at with 400
    for (const badTs of ["not-a-date", "zzz", "2026-02-30T00:00:00Z", ""]) {
      const badRes = await testFetch(`${cloudBaseUrl}/v1/platform/sync/push`, {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_ts_test",
          idempotency_key: `idem_bad_ts_${badTs || "empty"}`,
          bundle: {
            preferences: null,
            saved_notes: [
              {
                client_sync_id: "sync_note_bad_ts",
                body: "Bad timestamp note",
                created_at: "2026-05-01T00:00:00.000Z",
                updated_at: badTs,
              },
            ],
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [],
          },
        }),
      });
      expect(badRes.status, `Expected 400 for updated_at="${badTs}"`).toBe(400);
      const errBody = (await badRes.json()) as {
        readonly error: { readonly code: string };
      };
      expect(errBody.error.code).toBe("VALIDATION_FAILED");
    }

    const badDeletedAtRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_ts_test",
          idempotency_key: "idem_bad_deleted_at",
          bundle: {
            preferences: null,
            saved_notes: [
              {
                client_sync_id: "sync_note_bad_del_ts",
                body: "",
                deleted: true,
                deleted_at: "zzz",
                updated_at: "2026-05-01T00:00:00.000Z",
              },
            ],
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [],
          },
        }),
      },
    );
    expect(badDeletedAtRes.status).toBe(400);

    // 2. Same-batch LWW `[NEWEST@2029, OLDER@2028]` MUST keep `NEWEST@2029` (both fresh & existing!)
    const seedExistingRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_lww",
          idempotency_key: "idem_lww_seed",
          bundle: {
            preferences: null,
            saved_notes: [
              {
                client_sync_id: "sync_note_same_batch_existing",
                body: "BASELINE@2026",
                created_at: "2026-01-01T00:00:00.000Z",
                updated_at: "2026-01-01T00:00:00.000Z",
              },
            ],
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [],
          },
        }),
      },
    );
    expect(seedExistingRes.status).toBe(200);

    const sameBatchLwwRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_lww",
          idempotency_key: "idem_lww_same_batch",
          bundle: {
            preferences: null,
            saved_notes: [
              {
                client_sync_id: "sync_note_same_batch_existing",
                body: "NEWEST@2029",
                created_at: "2026-01-01T00:00:00.000Z",
                updated_at: "2029-01-01T00:00:00.000Z",
              },
              {
                client_sync_id: "sync_note_same_batch_existing",
                body: "OLDER@2028",
                created_at: "2026-01-01T00:00:00.000Z",
                updated_at: "2028-01-01T00:00:00.000Z",
              },
              // Also verify numeric epoch-ms comparison across timezone offsets:
              // 2029-05-31T23:00:00Z > 2029-06-01T00:30:00+02:00 (which is 2029-05-31T22:30:00Z)
              {
                client_sync_id: "sync_note_tz_lww",
                body: "NEWER_UTC_2300",
                created_at: "2029-05-31T22:00:00.000Z",
                updated_at: "2029-05-31T23:00:00.000Z",
              },
              {
                client_sync_id: "sync_note_tz_lww",
                body: "OLDER_OFFSET_2230",
                created_at: "2029-05-31T22:00:00.000Z",
                updated_at: "2029-06-01T00:30:00+02:00",
              },
            ],
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [],
          },
        }),
      },
    );
    expect(sameBatchLwwRes.status).toBe(200);

    const pullLww = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncPullResponse;
    expect(
      pullLww.bundle.saved_notes.find(
        (n) => n.client_sync_id === "sync_note_same_batch_existing",
      )?.body,
    ).toBe("NEWEST@2029");
    expect(
      pullLww.bundle.saved_notes.find(
        (n) => n.client_sync_id === "sync_note_tz_lww",
      )?.body,
    ).toBe("NEWER_UTC_2300");

    // 3. Omitted-timestamp idempotency retry returns cached 200 instead of 409!
    const omittedTsPayload = {
      client_device_id: "dev_retry",
      idempotency_key: "idem_omitted_ts_retry_01",
      bundle: {
        preferences: null,
        saved_notes: [
          {
            client_sync_id: "sync_note_omitted_ts",
            body: "Note sent without timestamps",
          },
        ],
        custom_bots: [],
        tasks: [],
        circles: [],
        read_cursors: [],
      },
    };
    const omitPush1 = await testFetch(`${cloudBaseUrl}/v1/platform/sync/push`, {
      method: "POST",
      headers: cloudHeaders,
      body: JSON.stringify(omittedTsPayload),
    });
    expect(omitPush1.status).toBe(200);
    expect(((await omitPush1.json()) as SyncPushResponse).applied_count).toBe(1);

    await new Promise((r) => setTimeout(r, 25));
    const omitPush2 = await testFetch(`${cloudBaseUrl}/v1/platform/sync/push`, {
      method: "POST",
      headers: cloudHeaders,
      body: JSON.stringify(omittedTsPayload),
    });
    expect(omitPush2.status).toBe(200);
    expect(((await omitPush2.json()) as SyncPushResponse).applied_count).toBe(0);

    // Same key with altered body still returns 409
    const omitPushConflict = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          ...omittedTsPayload,
          bundle: {
            ...omittedTsPayload.bundle,
            saved_notes: [
              {
                client_sync_id: "sync_note_omitted_ts",
                body: "Altered body with same key",
              },
            ],
          },
        }),
      },
    );
    expect(omitPushConflict.status).toBe(409);

    // 4. Read cursor validation & clamping (`last_read_seq < 0` -> 400; huge seq clamped to actual thread max seq)
    const negCursorRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_cursor",
          idempotency_key: "idem_neg_cursor",
          bundle: {
            preferences: null,
            saved_notes: [],
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [{ thread_id: "saved_messages", last_read_seq: -1 }],
          },
        }),
      },
    );
    expect(negCursorRes.status).toBe(400);

    // Create a group thread on Cloud with 2 messages, then push last_read_seq = 9007199254740991
    const groupRes = await testFetch(`${cloudBaseUrl}/v1/platform/im/threads`, {
      method: "POST",
      headers: cloudHeaders,
      body: JSON.stringify({
        thread_kind: "group",
        title: "Cursor Clamp Test Thread",
      }),
    });
    expect(groupRes.status).toBe(201);
    const groupThread = (
      (await groupRes.json()) as { readonly thread: PlatformThreadSummary }
    ).thread;

    const msgA = await testFetch(
      `${cloudBaseUrl}/v1/platform/im/threads/${groupThread.thread_id}/messages`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({ body: "Message A" }),
      },
    );
    expect(msgA.status).toBe(201);
    const msgB = await testFetch(
      `${cloudBaseUrl}/v1/platform/im/threads/${groupThread.thread_id}/messages`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({ body: "Message B" }),
      },
    );
    expect(msgB.status).toBe(201);
    const msgBView = (
      (await msgB.json()) as { readonly message: PlatformMessageView }
    ).message;
    const actualThreadMaxSeq = msgBView.seq;

    const clampCursorRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_cursor",
          idempotency_key: "idem_huge_cursor",
          bundle: {
            preferences: null,
            saved_notes: [],
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [
              {
                thread_id: groupThread.thread_id,
                last_read_seq: 9007199254740991,
              },
            ],
          },
        }),
      },
    );
    expect(clampCursorRes.status).toBe(200);

    // Verify pulled read cursor is clamped to actualThreadMaxSeq (NOT 9007199254740991)
    const pullClamped = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncPullResponse;
    const syncedCursor = pullClamped.bundle.read_cursors.find(
      (rc) => rc.thread_id === groupThread.thread_id,
    );
    expect(syncedCursor?.last_read_seq).toBe(actualThreadMaxSeq);
    expect(syncedCursor?.last_read_seq).toBeLessThan(9007199254740991);

    // 5. Sync `avatar_emoji` & `avatar_hue` in Preferences bidirectionally
    await new Promise((r) => setTimeout(r, 15));
    const avatarPatchDesktopRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/auth/me`,
      {
        method: "PATCH",
        headers: desktopHeaders,
        body: JSON.stringify({
          avatar_emoji: "🦊",
          avatar_hue: 42,
        }),
      },
    );
    expect(avatarPatchDesktopRes.status).toBe(200);

    const repAvatar1 = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(repAvatar1.status).toBe(200);

    const cloudMeAfterAvatar = (
      (await (
        await testFetch(`${cloudBaseUrl}/v1/platform/auth/me`, {
          headers: cloudHeaders,
        })
      ).json()) as { readonly actor: PublicActorView }
    ).actor;
    expect(cloudMeAfterAvatar.avatar_emoji).toBe("🦊");
    expect(cloudMeAfterAvatar.avatar_hue).toBe(42);

    // Reverse direction: update ONLY avatar_emoji & avatar_hue on Cloud -> Desktop
    await new Promise((r) => setTimeout(r, 15));
    const avatarPatchCloudRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/auth/me`,
      {
        method: "PATCH",
        headers: cloudHeaders,
        body: JSON.stringify({
          avatar_emoji: "🚀",
          avatar_hue: 275,
        }),
      },
    );
    expect(avatarPatchCloudRes.status).toBe(200);

    const repAvatar2 = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(repAvatar2.status).toBe(200);

    const desktopMeAfterAvatar = (
      (await (
        await testFetch(`${desktopBaseUrl}/v1/platform/auth/me`, {
          headers: desktopHeaders,
        })
      ).json()) as { readonly actor: PublicActorView }
    ).actor;
    expect(desktopMeAfterAvatar.avatar_emoji).toBe("🚀");
    expect(desktopMeAfterAvatar.avatar_hue).toBe(275);
  });

  it("v1.1 fix #6 & #7: keeps read-path /status and /pull free of BEGIN IMMEDIATE, prevents assigning synced tasks to another user's private Bot, blocks self-loop upstream binding, and persists last_error", async () => {
    const {
      cloudGateway,
      cloudBaseUrl,
      desktopBaseUrl,
      cloudHeaders,
      desktopHeaders,
      testFetch,
    } = await spinUpCloudAndDesktopPair();

    // 1. Initialize baseline once via GET /status, then verify subsequent GET /status and GET /pull
    //    do NOT execute BEGIN IMMEDIATE write transactions!
    const initStatusRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/status`,
      { headers: cloudHeaders },
    );
    expect(initStatusRes.status).toBe(200);

    const cloudDb = (
      cloudGateway.platformStore as unknown as {
        readonly db: { exec: (sql: string) => void };
      }
    ).db;
    const origExec = cloudDb.exec.bind(cloudDb);
    let beginImmediateCount = 0;
    cloudDb.exec = (sql: string) => {
      if (/BEGIN\s+IMMEDIATE/i.test(sql)) {
        beginImmediateCount += 1;
      }
      return origExec(sql);
    };
    try {
      const readStatusRes = await testFetch(
        `${cloudBaseUrl}/v1/platform/sync/status`,
        { headers: cloudHeaders },
      );
      expect(readStatusRes.status).toBe(200);

      const readPullRes = await testFetch(
        `${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0&limit=200`,
        { headers: cloudHeaders },
      );
      expect(readPullRes.status).toBe(200);
      expect(beginImmediateCount).toBe(0);
    } finally {
      cloudDb.exec = origExec;
    }

    // 2. Synced tasks must NEVER be assigned to another user's private Bot
    const bobCloudRegRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/auth/register`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          handle: "bob_private_owner",
          display_name: "Bob Private",
          password: "bob-private-password-2026",
        }),
      },
    );
    expect(bobCloudRegRes.status).toBe(201);
    const bobCloudSession = (await bobCloudRegRes.json()) as AuthSessionResult;
    const bobCloudHeaders = {
      "content-type": "application/json",
      Authorization: `Bearer ${bobCloudSession.session_token}`,
    };
    const bobBotRes = await testFetch(`${cloudBaseUrl}/v1/platform/bots`, {
      method: "POST",
      headers: bobCloudHeaders,
      body: JSON.stringify({
        handle: "bob_secret_bot",
        display_name: "Bob 私有助手",
        bio: "Bob exclusive bot",
        bot_engine: "builtin",
      }),
    });
    expect(bobBotRes.status).toBe(201);
    const bobBotActor =
      cloudGateway.platformStore.resolveActorByHandle("bob_secret_bot");
    expect(bobBotActor).toBeDefined();

    // Push tasks for Alice referencing bob_secret_bot AND null handle
    const taskPushRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_task_sec",
          idempotency_key: "idem_task_private_bot_guard",
          bundle: {
            preferences: null,
            saved_notes: [],
            custom_bots: [],
            tasks: [
              {
                task_id: "wt_guard_named_bob",
                title: "Named Bob Bot Task",
                goal: "Must not bind to Bob's private bot",
                status: "delivered",
                revision: 1,
                summary: "Security test",
                assigned_bot_handle: "bob_secret_bot",
                artifacts: [],
                variant_candidates: [],
                selected_variant_id: null,
                created_at: "2026-08-01T00:00:00.000Z",
                updated_at: "2026-08-01T00:00:00.000Z",
              },
              {
                task_id: "wt_guard_fallback",
                title: "Fallback Bot Task",
                goal: "Fallback must not bind to Bob's private bot",
                status: "delivered",
                revision: 1,
                summary: "Security test",
                assigned_bot_handle: null,
                artifacts: [],
                variant_candidates: [],
                selected_variant_id: null,
                created_at: "2026-08-01T00:00:00.000Z",
                updated_at: "2026-08-01T00:00:00.000Z",
              },
            ],
            circles: [],
            read_cursors: [],
          },
        }),
      },
    );
    expect(taskPushRes.status).toBe(200);

    const cloudTasksRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/workspace/tasks`,
      { headers: cloudHeaders },
    );
    expect(cloudTasksRes.status).toBe(200);
    const cloudTasks = (
      (await cloudTasksRes.json()) as {
        readonly items: readonly WorkspaceTaskView[];
      }
    ).items;
    for (const tid of ["wt_guard_named_bob", "wt_guard_fallback"]) {
      const t = cloudTasks.find((item) => item.task_id === tid);
      expect(t).toBeDefined();
      expect(t?.assigned_bot.actor_id).not.toBe(bobBotActor?.actor_id);
    }

    // 3. Self-loop upstream binding guard rejects binding a server to its own server_instance_id
    const selfLoopRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/upstream`,
      {
        method: "PUT",
        headers: desktopHeaders,
        body: JSON.stringify({
          upstream_url: desktopBaseUrl,
          remote_handle: "alice",
          password: "ignored",
        }),
      },
    );
    expect(selfLoopRes.status).toBe(400);
    const selfLoopBody = (await selfLoopRes.json()) as {
      readonly error: { readonly code: string; readonly message: string };
    };
    expect(selfLoopBody.error.code).toBe("VALIDATION_FAILED");
    expect(selfLoopBody.error.message).toContain(
      "不能将当前服务器自身绑定为上游云端服务器",
    );

    // Because Desktop already had an upstream configured, the failed probe also persisted last_error!
    const statusAfterSelfLoop = (await (
      await testFetch(`${desktopBaseUrl}/v1/platform/sync/status`, {
        headers: desktopHeaders,
      })
    ).json()) as SyncStatusView;
    expect(statusAfterSelfLoop.upstream.last_error).toContain(
      "不能将当前服务器自身绑定为上游云端服务器",
    );
  });
});
