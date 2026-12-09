import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BotCampApiGateway,
  type AuthSessionResult,
  type PlatformMessageView,
  type PlatformRealtimeEvent,
  type PlatformSocialCommentView,
  type PlatformSocialPostView,
  type PlatformThreadSummary,
  type ProfileListItemView,
  type SocialProfileDetailView,
  type SwitchableAccountView,
  type WorkspaceTaskView,
} from "../services/api/src/index.js";

const tempDirs: string[] = [];
const activeGateways: BotCampApiGateway[] = [];
const activeServers: http.Server[] = [];

function createTempDbPath(label: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `botcamp-v08-${label}-`));
  tempDirs.push(dir);
  return path.join(dir, "platform.sqlite");
}

function isSandboxLoopbackEperm(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const cause = "cause" in error ? (error as { cause?: unknown }).cause : error;
  if (typeof cause !== "object" || cause === null) {
    return false;
  }
  const code = (cause as { code?: unknown }).code;
  const address = (cause as { address?: unknown }).address;
  return (
    code === "EPERM" &&
    (address === undefined || address === "127.0.0.1" || address === "::1")
  );
}

interface SseCollector {
  readonly statusCode: number;
  readonly contentType: string;
  readonly events: PlatformRealtimeEvent[];
  readonly waitForEvent: (
    predicate: (evt: PlatformRealtimeEvent) => boolean,
    timeoutMs?: number,
  ) => Promise<PlatformRealtimeEvent>;
  readonly close: () => void;
}

function createSseFrameParser(): {
  readonly events: PlatformRealtimeEvent[];
  readonly feedChunk: (chunk: string) => void;
  readonly waitForEvent: (
    predicate: (evt: PlatformRealtimeEvent) => boolean,
    timeoutMs?: number,
  ) => Promise<PlatformRealtimeEvent>;
} {
  const events: PlatformRealtimeEvent[] = [];
  const waiters: {
    readonly predicate: (evt: PlatformRealtimeEvent) => boolean;
    readonly resolve: (evt: PlatformRealtimeEvent) => void;
    readonly timer: ReturnType<typeof setTimeout>;
  }[] = [];
  let buffer = "";

  const flushFrame = (rawFrame: string): void => {
    const lines = rawFrame.split(/\r?\n/);
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) {
      return;
    }
    const parsed = JSON.parse(dataLines.join("\n")) as PlatformRealtimeEvent;
    events.push(parsed);
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const w = waiters[i];
      if (w && w.predicate(parsed)) {
        clearTimeout(w.timer);
        waiters.splice(i, 1);
        w.resolve(parsed);
      }
    }
  };

  return {
    events,
    feedChunk: (chunk: string) => {
      buffer += chunk;
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        flushFrame(frame);
        boundary = buffer.indexOf("\n\n");
      }
    },
    waitForEvent: (predicate, timeoutMs = 4000) => {
      const existing = events.find(predicate);
      if (existing) {
        return Promise.resolve(existing);
      }
      return new Promise<PlatformRealtimeEvent>((resEvt, rejEvt) => {
        const timer = setTimeout(() => {
          rejEvt(
            new Error(
              `Timed out waiting for SSE event. Received so far: ${events.map((e) => e.type).join(", ")}`,
            ),
          );
        }, timeoutMs);
        waiters.push({ predicate, resolve: resEvt, timer });
      });
    },
  };
}

/**
 * Invokes the exact Node HTTP `createNodeHttpServer()` request handler in-process
 * ONLY when a no-network sandbox explicitly denies outbound loopback `connect` (`EPERM`).
 */
function openInProcessSseCollector(params: {
  readonly server: http.Server;
  readonly pathWithQuery: string;
  readonly headers?: Readonly<Record<string, string>>;
}): SseCollector {
  const parser = createSseFrameParser();
  const fakeReq = new EventEmitter() as unknown as http.IncomingMessage;
  Object.assign(fakeReq, {
    method: "GET",
    url: params.pathWithQuery,
    headers: {
      accept: "text/event-stream",
      ...(params.headers ?? {}),
    },
  });

  const resEmitter = new EventEmitter();
  const responseHeaders: Record<string, string> = {};
  const fakeRes = Object.assign(resEmitter, {
    statusCode: 200,
    writableEnded: false,
    destroyed: false,
    setHeader(name: string, value: string | number | readonly string[]): void {
      responseHeaders[name.toLowerCase()] = Array.isArray(value)
        ? value.join(", ")
        : String(value);
    },
    writeHead(
      code: number,
      hdrs?: Record<string, string | number | readonly string[]>,
    ): unknown {
      fakeRes.statusCode = code;
      if (hdrs) {
        for (const [k, v] of Object.entries(hdrs)) {
          responseHeaders[k.toLowerCase()] = Array.isArray(v)
            ? v.join(", ")
            : String(v);
        }
      }
      return fakeRes;
    },
    write(chunk: string | Buffer): boolean {
      parser.feedChunk(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
      return true;
    },
    end(chunk?: string | Buffer): unknown {
      if (chunk !== undefined) {
        parser.feedChunk(
          typeof chunk === "string" ? chunk : chunk.toString("utf8"),
        );
      }
      fakeRes.writableEnded = true;
      resEmitter.emit("close");
      return fakeRes;
    },
  });

  params.server.emit(
    "request",
    fakeReq,
    fakeRes as unknown as http.ServerResponse,
  );

  return {
    statusCode: fakeRes.statusCode,
    contentType: responseHeaders["content-type"] ?? "",
    events: parser.events,
    waitForEvent: parser.waitForEvent,
    close: () => {
      fakeRes.writableEnded = true;
      (fakeReq as unknown as EventEmitter).emit("close");
      resEmitter.emit("close");
    },
  };
}

function openLiveSseCollector(params: {
  readonly server: http.Server;
  readonly port: number;
  readonly pathWithQuery: string;
  readonly headers?: Readonly<Record<string, string>>;
}): Promise<SseCollector> {
  return new Promise((resolve, reject) => {
    const parser = createSseFrameParser();
    const req = http.request(
      {
        host: "127.0.0.1",
        port: params.port,
        path: params.pathWithQuery,
        method: "GET",
        headers: {
          accept: "text/event-stream",
          ...(params.headers ?? {}),
        },
      },
      (res) => {
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => parser.feedChunk(chunk));
        resolve({
          statusCode: res.statusCode ?? 0,
          contentType: String(res.headers["content-type"] ?? ""),
          events: parser.events,
          waitForEvent: parser.waitForEvent,
          close: () => {
            req.destroy();
          },
        });
      },
    );

    req.on("error", (err) => {
      if (isSandboxLoopbackEperm(err)) {
        resolve(
          openInProcessSseCollector({
            server: params.server,
            pathWithQuery: params.pathWithQuery,
            ...(params.headers ? { headers: params.headers } : {}),
          }),
        );
        return;
      }
      reject(err);
    });
    req.end();
  });
}

async function httpJson<T = unknown>(params: {
  readonly gateway: BotCampApiGateway;
  readonly port: number;
  readonly method: "GET" | "POST" | "PATCH";
  readonly path: string;
  readonly token?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: unknown;
}): Promise<{ readonly status: number; readonly body: T }> {
  const payload =
    params.body !== undefined ? JSON.stringify(params.body) : undefined;
  const reqHeaders: Record<string, string> = {
    ...(payload !== undefined
      ? {
          "content-type": "application/json; charset=utf-8",
          "content-length": String(Buffer.byteLength(payload, "utf8")),
        }
      : {}),
    ...(params.token ? { authorization: `Bearer ${params.token}` } : {}),
    ...(params.headers ?? {}),
  };

  try {
    return await new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: params.port,
          path: params.path,
          method: params.method,
          headers: reqHeaders,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            const parsed =
              text.length > 0 ? (JSON.parse(text) as T) : (null as T);
            resolve({ status: res.statusCode ?? 0, body: parsed });
          });
        },
      );
      req.on("error", reject);
      if (payload !== undefined) {
        req.write(payload);
      }
      req.end();
    });
  } catch (err) {
    if (!isSandboxLoopbackEperm(err)) {
      throw err;
    }
    const dispatched = await params.gateway.handleRawHttpRequest({
      method: params.method,
      url: params.path,
      headers: reqHeaders,
      ...(payload !== undefined ? { rawBody: payload } : {}),
    });
    return {
      status: dispatched.status,
      body: dispatched.body as T,
    };
  }
}

afterEach(async () => {
  while (activeGateways.length > 0) {
    activeGateways.pop()?.close();
  }
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("v0.8 Step P1 (TASK-V08-STEP1): SQLite WAL Platform Store, Telegram IM, Social Plaza & Live SSE", () => {
  it("persists accounts, follows, groups, replies, reactions, posts, threaded comments, forwards, and workspace tasks across real SQLite restart with zero data loss", async () => {
    const dbPath = createTempDbPath("restart-durability");

    // ─── Instance 1: Fresh SQLite WAL database ─────────────────────────────
    const gw1 = new BotCampApiGateway({ platformDbPath: dbPath });
    activeGateways.push(gw1);

    // 1. Seeded accounts have clean @handles and display names (zero raw pr_alice/dom_alice_work leaks)
    const accountsRes = await gw1.dispatch({
      method: "GET",
      path: "/v1/platform/auth/accounts",
    });
    expect(accountsRes.status).toBe(200);
    const accountsData = accountsRes.body as {
      humans: SwitchableAccountView[];
      bots: SwitchableAccountView[];
    };
    expect(accountsData.humans.map((h) => h.handle)).toEqual(
      expect.arrayContaining(["alice", "bob", "maya"]),
    );
    expect(accountsData.bots.map((b) => b.handle)).toEqual(
      expect.arrayContaining([
        "agy_coder",
        "claude_reviewer",
        "deepseek_analyst",
      ]),
    );
    const accountsSerialized = JSON.stringify(accountsData);
    expect(accountsSerialized).not.toContain("pr_alice");
    expect(accountsSerialized).not.toContain("dom_alice_work");
    expect(accountsSerialized).not.toContain("password_hash");

    // 2. Register new password-protected human account @charlie
    const regRes = await gw1.dispatch({
      method: "POST",
      path: "/v1/platform/auth/register",
      body: {
        handle: "@Charlie",
        display_name: "周明 Charlie",
        password: "super-secret-pass-2026",
        bio: "全栈创作者，热爱 BotCamp 协作流",
        role_title: "架构师",
      },
    });
    expect(regRes.status).toBe(201);
    const charlieAuth = regRes.body as AuthSessionResult;
    expect(charlieAuth.actor.handle).toBe("charlie");
    expect(charlieAuth.actor.display_name).toBe("周明 Charlie");
    expect(charlieAuth.session_token).toMatch(/^bcs_/);

    // Wrong password rejected; correct password accepted
    const badLogin = await gw1.dispatch({
      method: "POST",
      path: "/v1/platform/auth/login",
      body: { handle: "charlie", password: "wrong-password" },
    });
    expect(badLogin.status).toBe(401);

    const charlieHeaders = {
      authorization: `Bearer ${charlieAuth.session_token}`,
    };

    // Update profile via PATCH /v1/platform/auth/me
    const patchMe = await gw1.dispatch({
      method: "PATCH",
      path: "/v1/platform/auth/me",
      headers: charlieHeaders,
      body: {
        bio: "专注实时人机协作与本地优先存储",
        avatar_emoji: "🦊",
      },
    });
    expect(patchMe.status).toBe(200);
    expect(
      (patchMe.body as { actor: { bio: string; avatar_emoji: string } }).actor,
    ).toMatchObject({
      bio: "专注实时人机协作与本地优先存储",
      avatar_emoji: "🦊",
    });

    // 3. Follow @maya and inspect profile detail
    const followRes = await gw1.dispatch({
      method: "POST",
      path: "/v1/platform/profiles/maya/follow",
      headers: charlieHeaders,
    });
    expect(followRes.status).toBe(200);
    expect((followRes.body as { is_following: boolean }).is_following).toBe(true);

    // 4. Direct 1v1 thread with @agy_coder is idempotently reused
    const dm1 = await gw1.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: charlieHeaders,
      body: { thread_kind: "direct", target_handle: "agy_coder" },
    });
    expect(dm1.status).toBe(201);
    const dm1Thread = (
      dm1.body as { thread: PlatformThreadSummary; created: boolean }
    ).thread;
    const dm2 = await gw1.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: charlieHeaders,
      body: { thread_kind: "direct", target_handle: "agy_coder" },
    });
    expect(dm2.status).toBe(200);
    expect(
      (dm2.body as { thread: PlatformThreadSummary; created: boolean }).thread
        .thread_id,
    ).toBe(dm1Thread.thread_id);

    // 5. Create group with @bob, then invite @agy_coder -> auto system join message
    const grpRes = await gw1.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: charlieHeaders,
      body: {
        thread_kind: "group",
        title: "v0.8 架构冲刺小组",
        description: "持久化和实时消息联调群",
        member_handles: ["bob"],
        workspace_label: "botcamp/services/api",
      },
    });
    expect(grpRes.status).toBe(201);
    const groupThread = (grpRes.body as { thread: PlatformThreadSummary }).thread;
    expect(groupThread.thread_kind).toBe("group");

    const inviteBotRes = await gw1.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${groupThread.thread_id}/members`,
      headers: charlieHeaders,
      body: { handle: "agy_coder" },
    });
    expect(inviteBotRes.status).toBe(200);
    const invitePayload = inviteBotRes.body as {
      added_handles: string[];
      system_message: PlatformMessageView;
    };
    expect(invitePayload.added_handles).toEqual(["agy_coder"]);
    expect(invitePayload.system_message.message_kind).toBe("system");
    expect(invitePayload.system_message.body).toContain("@agy_coder");

    // 6. Send message with @mentions + /task, reply to it, and react with 🔥
    const msg1Res = await gw1.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${groupThread.thread_id}/messages`,
      headers: charlieHeaders,
      body: {
        body: "@agy_coder /task 检查 SQLite WAL 重启恢复路径 @bob",
        client_message_id: "charlie_msg_001",
      },
    });
    expect(msg1Res.status).toBe(201);
    const msg1 = (msg1Res.body as { message: PlatformMessageView }).message;
    expect(msg1.mentions).toEqual(["agy_coder", "bob"]);
    expect(msg1.commands).toEqual([
      { cmd: "/task", arg: "检查 SQLite WAL 重启恢复路径 @bob" },
    ]);

    const replyRes = await gw1.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${groupThread.thread_id}/messages`,
      headers: { "x-actor-handle": "bob" },
      body: {
        body: "收到！我同步核对一下重启后的 WAL 索引完整性。",
        reply_to_message_id: msg1.message_id,
      },
    });
    expect(replyRes.status).toBe(201);
    const replyMsg = (replyRes.body as { message: PlatformMessageView }).message;
    expect(replyMsg.reply_to?.message_id).toBe(msg1.message_id);
    expect(replyMsg.reply_to?.sender_handle).toBe("charlie");

    const reactMsgRes = await gw1.dispatch({
      method: "POST",
      path: `/v1/platform/im/messages/${replyMsg.message_id}/react`,
      headers: charlieHeaders,
      body: { emoji: "🔥" },
    });
    expect(reactMsgRes.status).toBe(200);

    // 7. Create a Social Plaza post with code artifact, react, bookmark, threaded comments & forward to group
    const postRes = await gw1.dispatch({
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: charlieHeaders,
      body: {
        title: "SQLite WAL 持久层架构落地手记",
        body: "分享我们在 BotCamp v0.8 中落地原生 SQLite WAL 的实测经验！ #SQLite #实战复盘",
        artifact: {
          title: "WAL 配置片段",
          filename: "wal.sql",
          language: "sql",
          content: "PRAGMA journal_mode = WAL;\nPRAGMA foreign_keys = ON;",
        },
      },
    });
    expect(postRes.status).toBe(201);
    const createdPost = (postRes.body as { post: PlatformSocialPostView }).post;
    expect(createdPost.tags).toEqual(
      expect.arrayContaining(["SQLite", "实战复盘"]),
    );
    expect(createdPost.artifact?.filename).toBe("wal.sql");

    await gw1.dispatch({
      method: "POST",
      path: `/v1/platform/social/posts/${createdPost.post_id}/react`,
      headers: charlieHeaders,
      body: { emoji: "🚀" },
    });
    await gw1.dispatch({
      method: "POST",
      path: `/v1/platform/social/posts/${createdPost.post_id}/bookmark`,
      headers: charlieHeaders,
    });

    const cmt1Res = await gw1.dispatch({
      method: "POST",
      path: `/v1/platform/social/posts/${createdPost.post_id}/comments`,
      headers: { "x-actor-handle": "maya" },
      body: { body: "非常清晰的实践总结！" },
    });
    expect(cmt1Res.status).toBe(201);
    const cmt1 = (cmt1Res.body as { comment: PlatformSocialCommentView }).comment;

    const cmt2Res = await gw1.dispatch({
      method: "POST",
      path: `/v1/platform/social/posts/${createdPost.post_id}/comments`,
      headers: charlieHeaders,
      body: {
        body: "@agy_coder 后续可以把这篇里的模板固化到脚手架里。",
        parent_comment_id: cmt1.comment_id,
      },
    });
    expect(cmt2Res.status).toBe(201);
    const cmt2 = (cmt2Res.body as { comment: PlatformSocialCommentView }).comment;
    expect(cmt2.parent_comment_id).toBe(cmt1.comment_id);
    expect(cmt2.mentions).toEqual(["agy_coder"]);

    const forwardRes = await gw1.dispatch({
      method: "POST",
      path: `/v1/platform/social/posts/${createdPost.post_id}/forward`,
      headers: charlieHeaders,
      body: {
        thread_id: groupThread.thread_id,
        comment_body: "@agy_coder 帮我把这篇帖子里的 WAL 方案拆解成落地迁移清单",
      },
    });
    expect(forwardRes.status).toBe(201);
    const fwdPayload = forwardRes.body as {
      thread_id: string;
      message: PlatformMessageView;
      post: PlatformSocialPostView;
    };
    expect(fwdPayload.message.forwarded_post?.post_id).toBe(createdPost.post_id);
    expect(fwdPayload.message.mentions).toEqual(["agy_coder"]);
    expect(fwdPayload.post.forward_count).toBe(1);

    // 8. Approve -> Accept -> Publish seeded workspace task to Social Feed
    const approveRes = await gw1.dispatch({
      method: "POST",
      path: "/v1/platform/workspace/tasks/wt_sse_reconnect_guard/approve",
      headers: { "x-actor-handle": "alice" },
    });
    expect(approveRes.status).toBe(200);
    expect((approveRes.body as { task: WorkspaceTaskView }).task.status).toBe(
      "delivered",
    );

    const acceptRes = await gw1.dispatch({
      method: "POST",
      path: "/v1/platform/workspace/tasks/wt_sse_reconnect_guard/accept",
      headers: { "x-actor-handle": "alice" },
    });
    expect(acceptRes.status).toBe(200);
    expect((acceptRes.body as { task: WorkspaceTaskView }).task.status).toBe(
      "accepted",
    );

    const publishRes = await gw1.dispatch({
      method: "POST",
      path: "/v1/platform/workspace/tasks/wt_sse_reconnect_guard/publish-to-feed",
      headers: { "x-actor-handle": "alice" },
      body: { channel_thread_id: "thr_ch_engineering" },
    });
    expect(publishRes.status).toBe(201);
    const publishedTaskPost = (
      publishRes.body as { post: PlatformSocialPostView; task: WorkspaceTaskView }
    ).post;
    expect(publishedTaskPost.source_task_id).toBe("wt_sse_reconnect_guard");
    expect(publishedTaskPost.artifact?.filename).toBe(
      "services/api/src/reconnect-buffer.ts",
    );

    // ─── HARD RESTART: Close Gateway #1 & SQLite, reopen Gateway #2 on same .sqlite file ───
    gw1.close();
    activeGateways.pop();
    expect(fs.existsSync(dbPath)).toBe(true);

    const gw2 = new BotCampApiGateway({ platformDbPath: dbPath });
    activeGateways.push(gw2);

    // A. Existing session token & password login both survive restart
    const meAfterRestart = await gw2.dispatch({
      method: "GET",
      path: "/v1/platform/auth/me",
      headers: charlieHeaders,
    });
    expect(meAfterRestart.status).toBe(200);
    expect(
      (
        meAfterRestart.body as {
          actor: { handle: string; bio: string; avatar_emoji: string };
        }
      ).actor,
    ).toMatchObject({
      handle: "charlie",
      bio: "专注实时人机协作与本地优先存储",
      avatar_emoji: "🦊",
    });

    const loginAfterRestart = await gw2.dispatch({
      method: "POST",
      path: "/v1/platform/auth/login",
      body: { handle: "charlie", password: "super-secret-pass-2026" },
    });
    expect(loginAfterRestart.status).toBe(200);

    // B. Follow relationship survives restart
    const mayaProfile = await gw2.dispatch({
      method: "GET",
      path: "/v1/platform/profiles/maya",
      headers: charlieHeaders,
    });
    expect(mayaProfile.status).toBe(200);
    expect((mayaProfile.body as SocialProfileDetailView).is_following).toBe(true);

    // C. Group thread, members, system join msg, replies, 🔥 reaction, and forwarded post survive restart
    const messagesAfterRestart = await gw2.dispatch({
      method: "GET",
      path: `/v1/platform/im/threads/${groupThread.thread_id}/messages`,
      headers: charlieHeaders,
    });
    expect(messagesAfterRestart.status).toBe(200);
    const restoredMsgs = (
      messagesAfterRestart.body as {
        thread: PlatformThreadSummary;
        messages: PlatformMessageView[];
      }
    ).messages;
    expect(restoredMsgs.length).toBeGreaterThanOrEqual(5);

    const restoredReply = restoredMsgs.find(
      (m) => m.message_id === replyMsg.message_id,
    );
    expect(restoredReply?.reply_to?.message_id).toBe(msg1.message_id);
    expect(restoredReply?.reactions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          emoji: "🔥",
          count: 1,
          reacted_by_me: true,
          handles: ["charlie"],
        }),
      ]),
    );

    const restoredForward = restoredMsgs.find(
      (m) => m.forwarded_post?.post_id === createdPost.post_id,
    );
    expect(restoredForward).toBeDefined();
    expect(restoredForward?.forwarded_post?.title).toBe(
      "SQLite WAL 持久层架构落地手记",
    );
    expect(restoredForward?.mentions).toEqual(["agy_coder"]);

    // D. Social feed post, bookmark, 🚀 reaction, threaded comments, and published task post survive restart
    const feedAfterRestart = await gw2.dispatch({
      method: "GET",
      path: "/v1/platform/social/feed?tab=for_you&tag=实战复盘",
      headers: charlieHeaders,
    });
    expect(feedAfterRestart.status).toBe(200);
    const feedItems = (
      feedAfterRestart.body as { items: PlatformSocialPostView[] }
    ).items;
    expect(feedItems).toHaveLength(1);
    const restoredPost = feedItems[0];
    expect(restoredPost?.post_id).toBe(createdPost.post_id);
    expect(restoredPost?.bookmarked_by_me).toBe(true);
    expect(restoredPost?.forward_count).toBe(1);
    expect(restoredPost?.comment_count).toBe(2);
    expect(restoredPost?.reactions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ emoji: "🚀", count: 1, reacted_by_me: true }),
      ]),
    );

    const commentsAfterRestart = await gw2.dispatch({
      method: "GET",
      path: `/v1/platform/social/posts/${createdPost.post_id}/comments`,
      headers: charlieHeaders,
    });
    expect(commentsAfterRestart.status).toBe(200);
    const restoredComments = (
      commentsAfterRestart.body as { items: PlatformSocialCommentView[] }
    ).items;
    expect(restoredComments).toHaveLength(2);
    expect(restoredComments[1]?.parent_comment_id).toBe(cmt1.comment_id);
    expect(restoredComments[1]?.parent_preview?.author_handle).toBe("maya");
    expect(restoredComments[1]?.mentions).toEqual(["agy_coder"]);

    // E. Workspace task state + published_post_id survive restart
    const taskAfterRestart = await gw2.dispatch({
      method: "GET",
      path: "/v1/platform/workspace/tasks/wt_sse_reconnect_guard",
      headers: charlieHeaders,
    });
    expect(taskAfterRestart.status).toBe(200);
    const restoredTask = (taskAfterRestart.body as { task: WorkspaceTaskView })
      .task;
    expect(restoredTask.status).toBe("accepted");
    expect(restoredTask.published_post_id).toBe(publishedTaskPost.post_id);

    // F. Profile search works cleanly across humans & bots
    const botDirectory = await gw2.dispatch({
      method: "GET",
      path: "/v1/platform/profiles?kind=bot&q=antigravity",
      headers: charlieHeaders,
    });
    expect(botDirectory.status).toBe(200);
    const botItems = (botDirectory.body as { items: ProfileListItemView[] })
      .items;
    expect(botItems.map((i) => i.actor.handle)).toContain("agy_coder");
  });

  it("fans out real-time SSE events across dual clients, supports typing TTL + Last-Event-ID replay + Runner status push, zeroes unread_count on read receipts (✓✓), and enforces credential isolation", async () => {
    const devCred = "bcc_v08_step1_device_cred_test";
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      devBootstrapDeviceCredential: {
        device_id: "dev_v08_test_01",
        owner_principal_id: "pr_alice",
        raw_token: devCred,
      },
    });
    activeGateways.push(gateway);

    // Strict gateway without defaultBrowserPrincipalId rejects unauthenticated platform requests with 401
    const unauthCheck = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/im/threads",
    });
    expect(unauthCheck.status).toBe(401);

    // Hard AT-34 credential isolation: device control credential blocked with 403 on /v1/platform/*
    const devCredBlocked = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/im/threads",
      headers: { "x-device-credential": devCred },
    });
    expect(devCredBlocked.status).toBe(403);

    const server = gateway.createNodeHttpServer();
    activeServers.push(server);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve()),
    );
    const port = (server.address() as AddressInfo).port;

    // Login Account A (@alice) and Account B (@bob)
    const aliceLogin = await httpJson<AuthSessionResult>({
      gateway,
      port,
      method: "POST",
      path: "/v1/platform/auth/login",
      body: { handle: "alice" },
    });
    expect(aliceLogin.status).toBe(200);
    const aliceToken = aliceLogin.body.session_token;

    const bobLogin = await httpJson<AuthSessionResult>({
      gateway,
      port,
      method: "POST",
      path: "/v1/platform/auth/login",
      body: { handle: "bob" },
    });
    expect(bobLogin.status).toBe(200);
    const bobToken = bobLogin.body.session_token;

    // Device control credential ALSO blocked with 403 on live SSE endpoint!
    const badSse = await openLiveSseCollector({
      server,
      port,
      pathWithQuery: `/v1/platform/events?token=${encodeURIComponent(devCred)}`,
    });
    expect(badSse.statusCode).toBe(403);
    badSse.close();

    // Connect both Alice and Bob to live GET /v1/platform/events SSE streams
    const aliceSse = await openLiveSseCollector({
      server,
      port,
      pathWithQuery: `/v1/platform/events?token=${encodeURIComponent(aliceToken)}`,
    });
    const bobSse = await openLiveSseCollector({
      server,
      port,
      pathWithQuery: `/v1/platform/events?token=${encodeURIComponent(bobToken)}`,
    });

    try {
      expect(aliceSse.statusCode).toBe(200);
      expect(aliceSse.contentType).toContain("text/event-stream");
      expect(bobSse.statusCode).toBe(200);

      const bobConnected = await bobSse.waitForEvent(
        (e) => e.type === "connected",
      );
      await aliceSse.waitForEvent((e) => e.type === "connected");
      const seqBeforeEvents = bobConnected.seq;

      // 1. Alice triggers typing indicator (short TTL) -> Bob receives im.typing true, then auto-expire false
      const dmRes = await httpJson<{ thread: PlatformThreadSummary }>({
        gateway,
        port,
        method: "POST",
        path: "/v1/platform/im/threads",
        token: aliceToken,
        body: { thread_kind: "direct", target_handle: "bob" },
      });
      const dmThreadId = dmRes.body.thread.thread_id;

      const typingRes = await httpJson({
        gateway,
        port,
        method: "POST",
        path: `/v1/platform/im/threads/${dmThreadId}/typing`,
        token: aliceToken,
        body: { is_typing: true, ttl_ms: 80 },
      });
      expect(typingRes.status).toBe(200);

      const typingStartEvt = await bobSse.waitForEvent(
        (e) =>
          e.type === "im.typing" &&
          (e.payload as { thread_id: string; is_typing: boolean }).thread_id ===
            dmThreadId &&
          (e.payload as { is_typing: boolean }).is_typing === true,
      );
      expect(typingStartEvt.actor_handle).toBe("alice");

      await bobSse.waitForEvent(
        (e) =>
          e.type === "im.typing" &&
          (e.payload as { thread_id: string; is_typing: boolean }).thread_id ===
            dmThreadId &&
          (e.payload as { is_typing: boolean }).is_typing === false,
      );

      // 2. Alice sends a message -> Bob receives im.message.created live
      const sendRes = await httpJson<{ message: PlatformMessageView }>({
        gateway,
        port,
        method: "POST",
        path: `/v1/platform/im/threads/${dmThreadId}/messages`,
        token: aliceToken,
        body: { body: "Bob 你看下这个实时消息流延迟，是不是毫秒级到达？" },
      });
      expect(sendRes.status).toBe(201);
      const sentMsg = sendRes.body.message;

      const msgEvt = await bobSse.waitForEvent(
        (e) =>
          e.type === "im.message.created" &&
          (e.payload as { message: PlatformMessageView }).message.message_id ===
            sentMsg.message_id,
      );
      expect(msgEvt.actor_handle).toBe("alice");

      // 3. Alice adds 🎉 reaction -> Bob receives im.message.updated live
      const reactRes = await httpJson({
        gateway,
        port,
        method: "POST",
        path: `/v1/platform/im/messages/${sentMsg.message_id}/react`,
        token: aliceToken,
        body: { emoji: "🎉" },
      });
      expect(reactRes.status).toBe(200);
      await bobSse.waitForEvent(
        (e) =>
          e.type === "im.message.updated" &&
          (e.payload as { message_id: string; emoji: string }).message_id ===
            sentMsg.message_id &&
          (e.payload as { emoji: string }).emoji === "🎉",
      );

      // 4. Alice publishes a plaza post -> Bob receives social.post.created live
      const postRes = await httpJson<{ post: PlatformSocialPostView }>({
        gateway,
        port,
        method: "POST",
        path: "/v1/platform/social/posts",
        token: aliceToken,
        body: {
          title: "实时事件总线联调通过",
          body: "双端 SSE 推送已全链路打通！ #SSE #BotCamp",
        },
      });
      expect(postRes.status).toBe(201);
      await bobSse.waitForEvent(
        (e) =>
          e.type === "social.post.created" &&
          (e.payload as { post: PlatformSocialPostView }).post.post_id ===
            postRes.body.post.post_id,
      );

      // 5. Runner heartbeat emits runner.status.updated live AND updates @agy_coder profile status
      const hbRes = await httpJson({
        gateway,
        port,
        method: "POST",
        path: "/v1/runner/heartbeat",
        headers: { "x-device-credential": devCred },
        body: {
          paused_locally: false,
          active_workspace_roots: ["/Users/johnnyliu/Desktop/botcamp"],
          runtime_inspections: [
            {
              connector_id: "oar-antigravity-local",
              state: "available",
              runtime_installed: true,
              authenticated: true,
              model_ready: true,
              device_online: true,
              os_sandbox_enforced: true,
              permission_boundary_note: "受控工作区副本隔离",
              adapter_version: "0.2.0",
              runtime_version: "0.143.0 (antigravity/1.5.21)",
            },
          ],
        },
      });
      expect(hbRes.status).toBe(200);
      await bobSse.waitForEvent((e) => e.type === "runner.status.updated");

      const agyProfileRes = await httpJson<SocialProfileDetailView>({
        gateway,
        port,
        method: "GET",
        path: "/v1/platform/profiles/agy_coder",
        token: aliceToken,
      });
      expect(agyProfileRes.status).toBe(200);
      expect(agyProfileRes.body.bot_runtime_status?.state).toBe("available");

      // 6. Privacy boundary: Alice's private DM with @maya must NOT push to Bob's SSE
      const aliceMayaDm = await httpJson<{ thread: PlatformThreadSummary }>({
        gateway,
        port,
        method: "POST",
        path: "/v1/platform/im/threads",
        token: aliceToken,
        body: { thread_kind: "direct", target_handle: "maya" },
      });
      const secretRes = await httpJson<{ message: PlatformMessageView }>({
        gateway,
        port,
        method: "POST",
        path: `/v1/platform/im/threads/${aliceMayaDm.body.thread.thread_id}/messages`,
        token: aliceToken,
        body: { body: "仅 Alice 与 Maya 可见的私密讨论" },
      });
      expect(secretRes.status).toBe(201);

      // 7. Unread count & Read receipts (✓✓): Bob sees unread > 0, marks read -> unread === 0 & Alice receives im.read + read_by_count >= 1
      const bobThreadsBefore = await httpJson<{
        items: PlatformThreadSummary[];
      }>({
        gateway,
        port,
        method: "GET",
        path: "/v1/platform/im/threads",
        token: bobToken,
      });
      const bobDmBefore = bobThreadsBefore.body.items.find(
        (t) => t.thread_id === dmThreadId,
      );
      expect(bobDmBefore?.unread_count).toBeGreaterThanOrEqual(1);

      const readRes = await httpJson<{
        unread_count: number;
        last_read_seq: number;
      }>({
        gateway,
        port,
        method: "POST",
        path: `/v1/platform/im/threads/${dmThreadId}/read`,
        token: bobToken,
        body: {},
      });
      expect(readRes.status).toBe(200);
      expect(readRes.body.unread_count).toBe(0);

      // Alice receives im.read SSE event from Bob
      const readEvt = await aliceSse.waitForEvent(
        (e) =>
          e.type === "im.read" &&
          (e.payload as { thread_id: string; reader_handle: string })
            .thread_id === dmThreadId &&
          (e.payload as { reader_handle: string }).reader_handle === "bob",
      );
      expect(readEvt.actor_handle).toBe("bob");

      // Bob's thread list now shows unread_count === 0
      const bobThreadsAfter = await httpJson<{
        items: PlatformThreadSummary[];
      }>({
        gateway,
        port,
        method: "GET",
        path: "/v1/platform/im/threads",
        token: bobToken,
      });
      const bobDmAfter = bobThreadsAfter.body.items.find(
        (t) => t.thread_id === dmThreadId,
      );
      expect(bobDmAfter?.unread_count).toBe(0);

      // Alice sees read_by_count >= 1 (✓✓) on her sent message
      const aliceMsgs = await httpJson<{ messages: PlatformMessageView[] }>({
        gateway,
        port,
        method: "GET",
        path: `/v1/platform/im/threads/${dmThreadId}/messages`,
        token: aliceToken,
      });
      const updatedSent = aliceMsgs.body.messages.find(
        (m) => m.message_id === sentMsg.message_id,
      );
      expect(updatedSent?.read_by_count).toBeGreaterThanOrEqual(1);
      expect(updatedSent?.read_by_handles).toContain("bob");

      // Confirm Bob NEVER received Alice's private message to Maya
      const leakedToBob = bobSse.events.some(
        (e) =>
          e.type === "im.message.created" &&
          (e.payload as { message?: PlatformMessageView }).message
            ?.message_id === secretRes.body.message.message_id,
      );
      expect(leakedToBob).toBe(false);

      // 8. Reconnect replay via Last-Event-ID replays missed events for Bob (without leaking Alice-Maya DM)
      const replayedSse = await openLiveSseCollector({
        server,
        port,
        pathWithQuery: `/v1/platform/events?token=${encodeURIComponent(bobToken)}&since_seq=${String(seqBeforeEvents)}`,
      });
      try {
        await replayedSse.waitForEvent(
          (e) =>
            e.type === "im.message.created" &&
            (e.payload as { message: PlatformMessageView }).message
              .message_id === sentMsg.message_id,
        );
        const replayedLeak = replayedSse.events.some(
          (e) =>
            e.type === "im.message.created" &&
            (e.payload as { message?: PlatformMessageView }).message
              ?.message_id === secretRes.body.message.message_id,
        );
        expect(replayedLeak).toBe(false);
      } finally {
        replayedSse.close();
      }
    } finally {
      aliceSse.close();
      bobSse.close();
    }
  });
});
