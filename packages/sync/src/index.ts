import {
  API_ERROR_CODES,
  BotCampApiError,
  definePackageBoundary,
} from "@botcamp/contracts";

export const MAX_SYNC_REPLAY_LIMIT = 500;

export const SYNC_PACKAGE = definePackageBoundary({
  name: "@botcamp/sync",
  layer: "package",
  runtimeTarget: "universal",
  contractLifecycle: "frozen",
  responsibility:
    "Monotonic conversation cursors, offline incremental replay, idempotent deduplication, and revocation cache purging.",
});

export interface SequencedConversationMessage {
  readonly message_id: string;
  readonly conversation_id: string;
  readonly resource_domain_id: string;
  readonly sender_principal_id: string;
  readonly client_message_id: string;
  readonly seq: number;
  readonly body: string;
  readonly cited_object_ids: readonly string[];
  readonly created_at: string;
}

export interface SendMessageInput {
  readonly conversation_id: string;
  readonly resource_domain_id: string;
  readonly sender_principal_id: string;
  readonly client_message_id: string;
  readonly body: string;
  readonly cited_object_ids?: readonly string[];
  readonly created_at?: string;
}

export interface IncrementalReplayResult {
  readonly conversation_id: string;
  readonly from_after_seq: number;
  readonly next_cursor_seq: number;
  readonly has_more: boolean;
  readonly messages: readonly SequencedConversationMessage[];
}

export interface ClientSyncProjection {
  readonly messages: readonly SequencedConversationMessage[];
  readonly last_applied_seq: number;
  readonly deduplicated_count: number;
}

/**
 * Monotonic per-conversation message & cursor sync engine (ADR-001 Option A, G0-02):
 * - Assigns strictly gap-free monotonic `seq` (1, 2, ..., N) per conversation.
 * - Deduplicates retries via `(conversation_id, sender_principal_id, client_message_id)`.
 * - Enforces authorized `ResourceDomain` membership before replaying any cursor range.
 * - Purges revoked object references from cached client projections (`AT-11`).
 */
export class ConversationSyncEngine {
  private readonly conversationStreams = new Map<
    string,
    SequencedConversationMessage[]
  >();
  private readonly clientIdempotencyIndex = new Map<
    string,
    SequencedConversationMessage
  >();
  private readonly readCursors = new Map<string, number>();
  private nextMessageSerial = 1;

  appendMessage(input: SendMessageInput): {
    readonly message: SequencedConversationMessage;
    readonly deduplicated: boolean;
  } {
    const dedupKey = `${input.conversation_id}::${input.sender_principal_id}::${input.client_message_id}`;
    const existing = this.clientIdempotencyIndex.get(dedupKey);
    if (existing) {
      return { message: existing, deduplicated: true };
    }

    let stream = this.conversationStreams.get(input.conversation_id);
    if (!stream) {
      stream = [];
      this.conversationStreams.set(input.conversation_id, stream);
    }

    const seq = stream.length + 1;
    const messageId = `msg_${String(this.nextMessageSerial++)}`;
    const message: SequencedConversationMessage = Object.freeze({
      message_id: messageId,
      conversation_id: input.conversation_id,
      resource_domain_id: input.resource_domain_id,
      sender_principal_id: input.sender_principal_id,
      client_message_id: input.client_message_id,
      seq,
      body: input.body,
      cited_object_ids: Object.freeze([...(input.cited_object_ids ?? [])]),
      created_at: input.created_at ?? new Date().toISOString(),
    });

    stream.push(message);
    this.clientIdempotencyIndex.set(dedupKey, message);
    return { message, deduplicated: false };
  }

  replayAfterCursor(params: {
    readonly conversation_id: string;
    readonly after_seq: number;
    readonly limit?: number;
    readonly authorizeDomain: (resourceDomainId: string) => boolean;
  }): IncrementalReplayResult {
    if (!Number.isSafeInteger(params.after_seq) || params.after_seq < 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid sync cursor "after_seq": expected a non-negative safe integer, got ${String(params.after_seq)}.`,
      );
    }

    const maxBatch =
      params.limit === undefined ? MAX_SYNC_REPLAY_LIMIT : params.limit;
    if (
      !Number.isSafeInteger(maxBatch) ||
      maxBatch < 1 ||
      maxBatch > MAX_SYNC_REPLAY_LIMIT
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid sync replay "limit": expected a safe integer in 1..${String(MAX_SYNC_REPLAY_LIMIT)}, got ${String(params.limit)}.`,
      );
    }

    const stream = this.conversationStreams.get(params.conversation_id) ?? [];
    const first = stream[0];
    if (first && !params.authorizeDomain(first.resource_domain_id)) {
      const checkedDomains = new Set<string>([first.resource_domain_id]);
      let anyAuthorizedDomain = false;
      for (const msg of stream) {
        if (checkedDomains.has(msg.resource_domain_id)) {
          continue;
        }
        checkedDomains.add(msg.resource_domain_id);
        if (params.authorizeDomain(msg.resource_domain_id)) {
          anyAuthorizedDomain = true;
          break;
        }
      }
      if (!anyAuthorizedDomain) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `Sync replay denied for conversation "${params.conversation_id}" in domain "${first.resource_domain_id}".`,
        );
      }
    }

    const visible: SequencedConversationMessage[] = [];
    let scanIndex = Math.min(params.after_seq, stream.length);
    let lastScannedSeq = params.after_seq;

    while (scanIndex < stream.length && visible.length < maxBatch) {
      const msg = stream[scanIndex];
      scanIndex += 1;
      if (!msg) {
        continue;
      }
      lastScannedSeq = msg.seq;
      if (params.authorizeDomain(msg.resource_domain_id)) {
        visible.push(msg);
      }
    }

    return Object.freeze({
      conversation_id: params.conversation_id,
      from_after_seq: params.after_seq,
      next_cursor_seq: lastScannedSeq,
      has_more: scanIndex < stream.length,
      messages: Object.freeze(visible),
    });
  }

  advanceReadCursor(
    principalId: string,
    conversationId: string,
    seq: number,
  ): number {
    if (!Number.isSafeInteger(seq) || seq < 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid read cursor "seq": expected a non-negative safe integer, got ${String(seq)}.`,
      );
    }
    const key = `${principalId}::${conversationId}`;
    const current = this.readCursors.get(key) ?? 0;
    const updated = Math.max(current, seq);
    this.readCursors.set(key, updated);
    return updated;
  }

  getReadCursor(principalId: string, conversationId: string): number {
    return this.readCursors.get(`${principalId}::${conversationId}`) ?? 0;
  }

  getConversationStream(
    conversationId: string,
  ): readonly SequencedConversationMessage[] {
    return this.conversationStreams.get(conversationId) ?? [];
  }
}

/**
 * Reconciles incoming incremental/replayed batches on the client into a strictly
 * ordered, duplicate-free projection.
 */
export function mergeSyncedMessages(
  existing: readonly SequencedConversationMessage[],
  incoming: readonly SequencedConversationMessage[],
): ClientSyncProjection {
  const bySeq = new Map<number, SequencedConversationMessage>();
  const seenIds = new Set<string>();
  let deduplicatedCount = 0;

  for (const msg of existing) {
    bySeq.set(msg.seq, msg);
    seenIds.add(msg.message_id);
  }

  for (const msg of incoming) {
    if (bySeq.has(msg.seq) || seenIds.has(msg.message_id)) {
      deduplicatedCount += 1;
      continue;
    }
    bySeq.set(msg.seq, msg);
    seenIds.add(msg.message_id);
  }

  const ordered = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  const last = ordered[ordered.length - 1];

  return Object.freeze({
    messages: Object.freeze(ordered),
    last_applied_seq: last ? last.seq : 0,
    deduplicated_count: deduplicatedCount,
  });
}

/**
 * Immediately strips revoked object citations and cached excerpts from a client
 * sync projection upon grant revocation (`AT-11`).
 */
export function purgeRevokedFromProjection(
  messages: readonly SequencedConversationMessage[],
  revokedObjectId: string,
): readonly SequencedConversationMessage[] {
  return Object.freeze(
    messages.map((msg) => {
      if (!msg.cited_object_ids.includes(revokedObjectId)) {
        return msg;
      }
      return Object.freeze({
        ...msg,
        body: "[引用来源已撤销访问权限]",
        cited_object_ids: Object.freeze(
          msg.cited_object_ids.filter((id) => id !== revokedObjectId),
        ),
      });
    }),
  );
}
