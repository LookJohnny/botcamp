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
  | "social.post_updated"
  | "social.comment.created"
  | "workspace.task.updated"
  | "runner.status.updated"
  | "profile.updated"
  | "screening.session.updated"
  | "onboarding.updated"
  | "camp.updated"
  | "sync.applied";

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
  readonly listener: (
    event: PlatformRealtimeEvent,
    preformattedFrame: string,
  ) => void;
}

const DEFAULT_TYPING_TTL_MS = 5_000;
const DEFAULT_MAX_HISTORY_SIZE = 2_000;
const SSE_KEEPALIVE_INTERVAL_MS = 20_000;
const SSE_FANOUT_SYNC_THRESHOLD = 16;
const SSE_FANOUT_BATCH_SIZE = 64;
const SSE_MAX_CONSECUTIVE_DROPS = 32;

export function formatSseFrame(
  event: PlatformRealtimeEvent,
  options?: { readonly omitId?: boolean },
): string {
  const idPrefix = options?.omitId ? "" : `id: ${String(event.seq)}\n`;
  return `${idPrefix}event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

export interface ExternalEventEnvelope<T = unknown> {
  readonly origin_node_id: string;
  readonly type: PlatformEventType;
  readonly actor_handle: string | null;
  readonly target_actor_ids: readonly string[] | null;
  readonly payload: T;
  readonly timestamp: string;
  readonly event_id?: string;
}

export interface ExternalEventBusAdapter {
  publish(envelope: ExternalEventEnvelope): void | Promise<void>;
  subscribe(
    onEnvelope: (envelope: ExternalEventEnvelope) => void,
  ): () => void;
  close?(): void | Promise<void>;
}

export interface PlatformEventHubOptions {
  readonly nodeId?: string;
  readonly externalBus?: ExternalEventBusAdapter;
  readonly maxHistorySize?: number;
}

/**
 * Process-local multi-hub shared event bus for testing, benchmarking, and
 * single-host multi-gateway fan-out via `ExternalEventBusAdapter`.
 */
export class InMemorySharedEventBus implements ExternalEventBusAdapter {
  private readonly listeners = new Set<
    (envelope: ExternalEventEnvelope) => void
  >();

  publish(envelope: ExternalEventEnvelope): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(envelope);
      } catch {
        // Isolate misbehaving subscriber from bus fanout
      }
    }
  }

  subscribe(
    onEnvelope: (envelope: ExternalEventEnvelope) => void,
  ): () => void {
    this.listeners.add(onEnvelope);
    return () => {
      this.listeners.delete(onEnvelope);
    };
  }

  getListenerCount(): number {
    return this.listeners.size;
  }

  close(): void {
    this.listeners.clear();
  }
}

/**
 * In-process millisecond-latency realtime event bus powering `GET /v1/platform/events`
 * SSE streams, `Last-Event-ID` replay, 5-second auto-expiring typing indicators,
 * and optional multi-node fan-out via `ExternalEventBusAdapter`.
 */
export class PlatformEventHub {
  readonly nodeId: string;
  private nextSeq = 1;
  private readonly serverEpoch = `ep_${randomUUID().slice(0, 12)}`;
  private readonly subscribers = new Map<string, SubscriberEntry>();
  private readonly history: StoredRealtimeEvent[] = [];
  private readonly maxHistorySize: number;
  private readonly typingEntries = new Map<string, TypingEntry>();
  private readonly activeSseCleanups = new Set<() => void>();
  private readonly sseKeepaliveWriters = new Set<() => void>();
  private readonly externalBus: ExternalEventBusAdapter | null;
  private externalBusUnsubscribe: (() => void) | null = null;
  private sharedHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private droppedSlowTotal = 0;
  private closed = false;

  constructor(options?: PlatformEventHubOptions) {
    this.nodeId =
      options?.nodeId && options.nodeId.trim().length > 0
        ? options.nodeId.trim()
        : `node_${randomUUID().slice(0, 12)}`;
    this.maxHistorySize =
      options?.maxHistorySize !== undefined &&
      Number.isInteger(options.maxHistorySize) &&
      options.maxHistorySize > 0
        ? options.maxHistorySize
        : DEFAULT_MAX_HISTORY_SIZE;
    this.externalBus = options?.externalBus ?? null;
    if (this.externalBus) {
      this.externalBusUnsubscribe = this.externalBus.subscribe((envelope) => {
        if (this.closed) {
          return;
        }
        if (envelope.origin_node_id === this.nodeId) {
          return;
        }
        this.publishLocal({
          type: envelope.type,
          actorHandle: envelope.actor_handle,
          targetActorIds: envelope.target_actor_ids,
          payload: envelope.payload,
          timestamp: envelope.timestamp,
        });
      });
    }
  }

  getDroppedSlowCount(): number {
    return this.droppedSlowTotal;
  }

  getServerEpoch(): string {
    return this.serverEpoch;
  }

  getHistoryFloor(): number {
    const oldest = this.history[0];
    if (oldest) {
      return oldest.event.seq;
    }
    return this.getLatestSeq() + 1;
  }

  computeSseNegotiation(params?: {
    readonly sinceSeq?: number;
    readonly lastEpoch?: string | null;
  }): {
    readonly latestSeq: number;
    readonly historyFloor: number;
    readonly requestedSinceSeq: number | null;
    readonly resetRequired: boolean;
  } {
    const latestSeq = this.getLatestSeq();
    const historyFloor = this.getHistoryFloor();
    const requestedSinceSeq =
      params?.sinceSeq !== undefined &&
      Number.isInteger(params.sinceSeq) &&
      params.sinceSeq >= 0
        ? params.sinceSeq
        : null;
    const trimmedLastEpoch = params?.lastEpoch?.trim() || null;
    const epochMismatch =
      trimmedLastEpoch !== null && trimmedLastEpoch !== this.serverEpoch;
    const seqOutOfWindow =
      requestedSinceSeq !== null &&
      (requestedSinceSeq > latestSeq || requestedSinceSeq < historyFloor - 1);
    return {
      latestSeq,
      historyFloor,
      requestedSinceSeq,
      resetRequired: Boolean(epochMismatch || seqOutOfWindow),
    };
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
    const event = this.publishLocal(params);

    if (this.externalBus && !this.closed) {
      const envelope: ExternalEventEnvelope<T> = Object.freeze({
        origin_node_id: this.nodeId,
        type: event.type,
        actor_handle: event.actor_handle,
        target_actor_ids:
          params.targetActorIds !== undefined && params.targetActorIds !== null
            ? Object.freeze([...params.targetActorIds])
            : null,
        payload: event.payload,
        timestamp: event.timestamp,
        event_id: event.id,
      });
      try {
        const res = this.externalBus.publish(envelope);
        if (
          res !== undefined &&
          res !== null &&
          typeof (res as Promise<void>).catch === "function"
        ) {
          void (res as Promise<void>).catch(() => {
            // Isolate external bus errors from local SSE delivery
          });
        }
      } catch {
        // Isolate synchronous external bus errors from local SSE delivery
      }
    }

    return event;
  }

  private publishLocal<T>(params: {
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
    if (this.history.length > this.maxHistorySize) {
      this.history.shift();
    }

    // Pre-serialize the SSE frame once per publish instead of once per subscriber
    const preformattedFrame = formatSseFrame(event);
    const matchedSubscribers: SubscriberEntry[] = [];
    for (const sub of this.subscribers.values()) {
      if (targetSet !== null && !targetSet.has(sub.actorId)) {
        continue;
      }
      matchedSubscribers.push(sub);
    }

    if (matchedSubscribers.length === 0) {
      return event;
    }

    const deliverEntry = (sub: SubscriberEntry): void => {
      if (this.closed || !this.subscribers.has(sub.subscriberId)) {
        return;
      }
      try {
        sub.listener(event, preformattedFrame);
      } catch {
        // Isolate misbehaving listener from the fanout loop
      }
    };

    if (this.subscribers.size <= SSE_FANOUT_SYNC_THRESHOLD) {
      for (const sub of matchedSubscribers) {
        deliverEntry(sub);
      }
      return event;
    }

    let cursor = 0;
    const drainBatch = (): void => {
      if (this.closed) {
        return;
      }
      const end = Math.min(
        cursor + SSE_FANOUT_BATCH_SIZE,
        matchedSubscribers.length,
      );
      for (; cursor < end; cursor += 1) {
        const sub = matchedSubscribers[cursor];
        if (sub) {
          deliverEntry(sub);
        }
      }
      if (cursor < matchedSubscribers.length && !this.closed) {
        setImmediate(drainBatch);
      }
    };
    setImmediate(drainBatch);

    return event;
  }

  subscribe(
    actorId: string,
    listener: (event: PlatformRealtimeEvent) => void,
  ): () => void {
    return this.subscribeWithFrame(actorId, (event) => {
      listener(event);
    });
  }

  private subscribeWithFrame(
    actorId: string,
    listener: (event: PlatformRealtimeEvent, preformattedFrame: string) => void,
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
    readonly lastEpoch?: string | null;
  }): () => void {
    const { res, actorId, actorHandle, sinceSeq, lastEpoch } = params;
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
      "x-content-type-options": "nosniff",
    });

    let cleaned = false;
    let unsubscribe = (): void => {};
    let writeKeepalive = (): void => {};
    let consecutiveDrops = 0;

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

    const writeSafe = (chunk: string): void => {
      if (cleaned || res.writableEnded || res.destroyed) {
        cleanup();
        return;
      }
      if (res.writableNeedDrain) {
        consecutiveDrops += 1;
        this.droppedSlowTotal += 1;
        if (consecutiveDrops >= SSE_MAX_CONSECUTIVE_DROPS) {
          cleanup();
        }
        return;
      }
      consecutiveDrops = 0;
      try {
        res.write(chunk);
      } catch {
        cleanup();
      }
    };

    const negotiation = this.computeSseNegotiation({
      ...(sinceSeq !== undefined ? { sinceSeq } : {}),
      ...(lastEpoch !== undefined ? { lastEpoch } : {}),
    });

    const missedEvents =
      negotiation.requestedSinceSeq !== null && !negotiation.resetRequired
        ? this.getEventsSince(negotiation.requestedSinceSeq, actorId)
        : [];

    const welcomeEvent: PlatformRealtimeEvent = Object.freeze({
      id: `conn_${randomUUID().slice(0, 8)}`,
      seq: negotiation.latestSeq,
      type: "connected",
      timestamp: new Date().toISOString(),
      actor_handle: actorHandle,
      payload: Object.freeze({
        handle: actorHandle,
        seq: negotiation.latestSeq,
        latest_seq: negotiation.latestSeq,
        server_epoch: this.serverEpoch,
        history_floor: negotiation.historyFloor,
        reset_required: negotiation.resetRequired,
      }),
    });
    // Omit `id:` on `connected` when replaying missed events so Last-Event-ID advances monotonically per replayed frame
    writeSafe(formatSseFrame(welcomeEvent, { omitId: missedEvents.length > 0 }));

    for (const missed of missedEvents) {
      writeSafe(formatSseFrame(missed));
    }

    unsubscribe = this.subscribeWithFrame(
      actorId,
      (_event, preformattedFrame) => {
        writeSafe(preformattedFrame);
      },
    );

    writeKeepalive = (): void => {
      writeSafe(": keepalive\n\n");
    };
    this.sseKeepaliveWriters.add(writeKeepalive);
    this.ensureSharedHeartbeatRunning();

    this.activeSseCleanups.add(cleanup);
    return cleanup;
  }

  close(): void {
    this.closed = true;
    if (this.externalBusUnsubscribe !== null) {
      try {
        this.externalBusUnsubscribe();
      } catch {
        // Ignore unsubscribe cleanup failure
      }
      this.externalBusUnsubscribe = null;
    }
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
