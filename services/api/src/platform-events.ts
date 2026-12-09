import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";

export type PlatformEventType =
  | "connected"
  | "im.message.created"
  | "im.message.updated"
  | "im.thread.updated"
  | "im.typing"
  | "im.read"
  | "social.post.created"
  | "social.post.updated"
  | "social.comment.created"
  | "workspace.task.updated"
  | "runner.status.updated"
  | "profile.updated"
  | "screening.session.updated"
  | "onboarding.updated"
  | "camp.updated";

export interface PlatformRealtimeEvent<T = unknown> {
  readonly id: string;
  readonly seq: number;
  readonly type: PlatformEventType;
  readonly timestamp: string;
  readonly actor_handle: string | null;
  readonly payload: T;
}

interface StoredRealtimeEvent {
  readonly event: PlatformRealtimeEvent;
  readonly targetActorIds: ReadonlySet<string> | null;
}

export interface ActiveTyperView {
  readonly thread_id: string;
  readonly handle: string;
  readonly display_name: string;
  readonly is_typing: boolean;
  readonly expires_at: string;
}

interface TypingEntry {
  readonly threadId: string;
  readonly actorId: string;
  readonly handle: string;
  readonly displayName: string;
  readonly expiresAtMs: number;
  readonly expiresAtIso: string;
  readonly memberActorIds: readonly string[];
  readonly timer: ReturnType<typeof setTimeout>;
}

interface SubscriberEntry {
  readonly subscriberId: string;
  readonly actorId: string;
  readonly listener: (event: PlatformRealtimeEvent) => void;
}

const DEFAULT_TYPING_TTL_MS = 5_000;
const MAX_HISTORY_SIZE = 250;
const SSE_KEEPALIVE_INTERVAL_MS = 20_000;

export function formatSseFrame(event: PlatformRealtimeEvent): string {
  return `id: ${String(event.seq)}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/**
 * In-process millisecond-latency realtime event bus powering `GET /v1/platform/events`
 * SSE streams, `Last-Event-ID` replay, and 5-second auto-expiring typing indicators.
 */
export class PlatformEventHub {
  private nextSeq = 1;
  private readonly serverEpoch = `ep_${randomUUID().slice(0, 12)}`;
  private readonly subscribers = new Map<string, SubscriberEntry>();
  private readonly history: StoredRealtimeEvent[] = [];
  private readonly typingEntries = new Map<string, TypingEntry>();
  private readonly activeSseCleanups = new Set<() => void>();
  private readonly sseKeepaliveWriters = new Set<() => void>();
  private sharedHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  getServerEpoch(): string {
    return this.serverEpoch;
  }

  private ensureSharedHeartbeatRunning(): void {
    if (
      this.closed ||
      this.sharedHeartbeatTimer !== null ||
      this.sseKeepaliveWriters.size === 0
    ) {
      return;
    }
    this.sharedHeartbeatTimer = setInterval(() => {
      for (const writeKeepalive of [...this.sseKeepaliveWriters]) {
        try {
          writeKeepalive();
        } catch {
          // Isolate broken writer from shared heartbeat loop
        }
      }
    }, SSE_KEEPALIVE_INTERVAL_MS);
    this.sharedHeartbeatTimer.unref();
  }

  private stopSharedHeartbeatIfIdle(): void {
    if (
      this.sseKeepaliveWriters.size === 0 &&
      this.sharedHeartbeatTimer !== null
    ) {
      clearInterval(this.sharedHeartbeatTimer);
      this.sharedHeartbeatTimer = null;
    }
  }

  publish<T>(params: {
    readonly type: PlatformEventType;
    readonly actorHandle?: string | null;
    readonly targetActorIds?: readonly string[] | null;
    readonly payload: T;
    readonly timestamp?: string;
  }): PlatformRealtimeEvent<T> {
    const seq = this.nextSeq++;
    const event: PlatformRealtimeEvent<T> = Object.freeze({
      id: `evt_${String(seq)}_${randomUUID().slice(0, 8)}`,
      seq,
      type: params.type,
      timestamp: params.timestamp ?? new Date().toISOString(),
      actor_handle: params.actorHandle ?? null,
      payload: params.payload,
    });

    const targetSet =
      params.targetActorIds !== undefined && params.targetActorIds !== null
        ? new Set(params.targetActorIds)
        : null;

    this.history.push({ event, targetActorIds: targetSet });
    if (this.history.length > MAX_HISTORY_SIZE) {
      this.history.shift();
    }

    for (const sub of this.subscribers.values()) {
      if (targetSet !== null && !targetSet.has(sub.actorId)) {
        continue;
      }
      try {
        sub.listener(event);
      } catch {
        // Isolate misbehaving listener from the fanout loop
      }
    }

    return event;
  }

  subscribe(
    actorId: string,
    listener: (event: PlatformRealtimeEvent) => void,
  ): () => void {
    const subscriberId = `sub_${randomUUID()}`;
    this.subscribers.set(subscriberId, {
      subscriberId,
      actorId,
      listener,
    });
    return () => {
      this.subscribers.delete(subscriberId);
    };
  }

  getEventsSince(
    sinceSeq: number,
    actorId: string,
  ): readonly PlatformRealtimeEvent[] {
    const out: PlatformRealtimeEvent[] = [];
    for (const entry of this.history) {
      if (entry.event.seq <= sinceSeq) {
        continue;
      }
      if (
        entry.targetActorIds !== null &&
        !entry.targetActorIds.has(actorId)
      ) {
        continue;
      }
      out.push(entry.event);
    }
    return Object.freeze(out);
  }

  getLatestSeq(): number {
    return this.nextSeq - 1;
  }

  getSubscriberCount(): number {
    return this.subscribers.size;
  }

  setTyping(params: {
    readonly threadId: string;
    readonly actorId: string;
    readonly handle: string;
    readonly displayName: string;
    readonly memberActorIds: readonly string[];
    readonly isTyping: boolean;
    readonly ttlMs?: number;
  }): ActiveTyperView {
    const key = `${params.threadId}::${params.actorId}`;
    const existing = this.typingEntries.get(key);
    if (existing) {
      clearTimeout(existing.timer);
      this.typingEntries.delete(key);
    }

    const nowMs = Date.now();
    if (!params.isTyping) {
      const stopped: ActiveTyperView = Object.freeze({
        thread_id: params.threadId,
        handle: params.handle,
        display_name: params.displayName,
        is_typing: false,
        expires_at: new Date(nowMs).toISOString(),
      });
      this.publish({
        type: "im.typing",
        actorHandle: params.handle,
        targetActorIds: params.memberActorIds,
        payload: stopped,
      });
      return stopped;
    }

    const ttlMs = params.ttlMs ?? DEFAULT_TYPING_TTL_MS;
    const expiresAtMs = nowMs + ttlMs;
    const expiresAtIso = new Date(expiresAtMs).toISOString();

    const timer = setTimeout(() => {
      const current = this.typingEntries.get(key);
      if (!current || current.expiresAtMs !== expiresAtMs) {
        return;
      }
      this.typingEntries.delete(key);
      if (!this.closed) {
        this.publish({
          type: "im.typing",
          actorHandle: params.handle,
          targetActorIds: params.memberActorIds,
          payload: Object.freeze({
            thread_id: params.threadId,
            handle: params.handle,
            display_name: params.displayName,
            is_typing: false,
            expires_at: new Date().toISOString(),
          }),
        });
      }
    }, ttlMs);
    timer.unref();

    this.typingEntries.set(key, {
      threadId: params.threadId,
      actorId: params.actorId,
      handle: params.handle,
      displayName: params.displayName,
      expiresAtMs,
      expiresAtIso,
      memberActorIds: [...params.memberActorIds],
      timer,
    });

    const active: ActiveTyperView = Object.freeze({
      thread_id: params.threadId,
      handle: params.handle,
      display_name: params.displayName,
      is_typing: true,
      expires_at: expiresAtIso,
    });
    this.publish({
      type: "im.typing",
      actorHandle: params.handle,
      targetActorIds: params.memberActorIds,
      payload: active,
    });
    return active;
  }

  clearTypingSilently(threadId: string, actorId: string): void {
    const key = `${threadId}::${actorId}`;
    const existing = this.typingEntries.get(key);
    if (!existing) {
      return;
    }
    clearTimeout(existing.timer);
    this.typingEntries.delete(key);
    if (!this.closed) {
      this.publish({
        type: "im.typing",
        actorHandle: existing.handle,
        targetActorIds: existing.memberActorIds,
        payload: Object.freeze({
          thread_id: existing.threadId,
          handle: existing.handle,
          display_name: existing.displayName,
          is_typing: false,
          expires_at: new Date().toISOString(),
        }),
      });
    }
  }

  getActiveTypers(threadId: string): readonly ActiveTyperView[] {
    const nowMs = Date.now();
    const active: ActiveTyperView[] = [];
    for (const [key, entry] of this.typingEntries.entries()) {
      if (entry.expiresAtMs <= nowMs) {
        clearTimeout(entry.timer);
        this.typingEntries.delete(key);
        continue;
      }
      if (entry.threadId === threadId) {
        active.push(
          Object.freeze({
            thread_id: entry.threadId,
            handle: entry.handle,
            display_name: entry.displayName,
            is_typing: true,
            expires_at: entry.expiresAtIso,
          }),
        );
      }
    }
    return Object.freeze(active);
  }

  /**
   * Attaches a live Node HTTP `ServerResponse` as a standard `text/event-stream` SSE channel.
   * Returns a cleanup callback invoked automatically on client disconnect or hub close.
   */
  attachSseStream(params: {
    readonly res: ServerResponse;
    readonly actorId: string;
    readonly actorHandle: string;
    readonly sinceSeq?: number;
  }): () => void {
    const { res, actorId, actorHandle, sinceSeq } = params;
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
      "x-content-type-options": "nosniff",
    });

    const writeSafe = (chunk: string): void => {
      if (res.writableEnded || res.destroyed) {
        return;
      }
      try {
        res.write(chunk);
      } catch {
        cleanup();
      }
    };

    const welcomeEvent: PlatformRealtimeEvent = Object.freeze({
      id: `conn_${randomUUID().slice(0, 8)}`,
      seq: this.getLatestSeq(),
      type: "connected",
      timestamp: new Date().toISOString(),
      actor_handle: actorHandle,
      payload: Object.freeze({
        handle: actorHandle,
        latest_seq: this.getLatestSeq(),
        server_epoch: this.serverEpoch,
      }),
    });
    writeSafe(formatSseFrame(welcomeEvent));

    if (sinceSeq !== undefined && Number.isInteger(sinceSeq) && sinceSeq >= 0) {
      for (const missed of this.getEventsSince(sinceSeq, actorId)) {
        writeSafe(formatSseFrame(missed));
      }
    }

    const unsubscribe = this.subscribe(actorId, (event) => {
      writeSafe(formatSseFrame(event));
    });

    const writeKeepalive = (): void => {
      writeSafe(": keepalive\n\n");
    };
    this.sseKeepaliveWriters.add(writeKeepalive);
    this.ensureSharedHeartbeatRunning();

    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) {
        return;
      }
      cleaned = true;
      this.sseKeepaliveWriters.delete(writeKeepalive);
      this.stopSharedHeartbeatIfIdle();
      unsubscribe();
      this.activeSseCleanups.delete(cleanup);
      if (!res.writableEnded && !res.destroyed) {
        try {
          res.end();
        } catch {
          // Ignore socket already closed
        }
      }
    };

    this.activeSseCleanups.add(cleanup);
    return cleanup;
  }

  close(): void {
    this.closed = true;
    if (this.sharedHeartbeatTimer !== null) {
      clearInterval(this.sharedHeartbeatTimer);
      this.sharedHeartbeatTimer = null;
    }
    this.sseKeepaliveWriters.clear();
    for (const entry of this.typingEntries.values()) {
      clearTimeout(entry.timer);
    }
    this.typingEntries.clear();
    for (const cleanup of [...this.activeSseCleanups]) {
      cleanup();
    }
    this.activeSseCleanups.clear();
    this.subscribers.clear();
  }
}
