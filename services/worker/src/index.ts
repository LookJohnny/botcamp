import {
  definePackageBoundary,
  validateEventEnvelope,
  type EventEnvelope,
} from "@botcamp/contracts";

export const WORKER_SERVICE = definePackageBoundary({
  name: "@botcamp/worker",
  layer: "service",
  runtimeTarget: "node",
  contractLifecycle: "frozen",
  responsibility:
    "Background Outbox dispatcher, Inbox idempotent event consumer, isolated document indexer, and staging/scoped-grant TTL lifecycle GC worker.",
});

const DEFAULT_MAX_OUTBOX_RETRIES = 3;
const DEFAULT_MAX_RETAINED_OUTBOX_ENTRIES = 10_000;
const DEFAULT_MAX_INBOX_DEDUPE_ENTRIES = 50_000;
const DEFAULT_MAX_DEAD_LETTER_ENTRIES = 1_000;
const DEFAULT_MAX_GC_CLEANUP_RETRIES = 3;

export interface OutboxInboxWorkerOptions {
  readonly maxHandlerRetries?: number;
  readonly maxRetainedOutboxEntries?: number;
  readonly maxInboxDedupeEntries?: number;
}

export interface OutboxIsolatedError {
  readonly consumer_group: string;
  readonly event_id: string;
  readonly attempt_count: number;
  readonly message: string;
  readonly dead_lettered: boolean;
  readonly occurred_at: string;
}

export interface OutboxDeadLetterRecord {
  readonly consumer_group: string;
  readonly envelope: EventEnvelope;
  readonly attempt_count: number;
  readonly last_error: string;
  readonly dead_lettered_at: string;
}

export interface OutboxDrainResult {
  readonly processedCount: number;
  readonly skippedDuplicates: number;
  readonly failedCount?: number;
  readonly isolatedErrors?: readonly OutboxIsolatedError[];
}

interface OutboxQueueItem {
  readonly envelope: EventEnvelope;
  readonly processedBy: Set<string>;
  readonly duplicateConfirmedBy: Set<string>;
  readonly failedAttemptsByGroup: Map<string, number>;
  readonly deadLetteredBy: Set<string>;
}

/**
 * Transactional Outbox / Idempotent Inbox Worker Engine (Chapter 9):
 * Ensures at-least-once Outbox delivery with deterministic `(consumerGroup, event_id)`
 * Inbox deduplication, isolates per-event handler failures (never aborting subsequent
 * events) with bounded retries + dead-letter recording, and prunes completed entries
 * so queue/inbox memory remains bounded.
 */
export class OutboxInboxWorker {
  private readonly outboxQueue: OutboxQueueItem[] = [];
  private readonly inboxProcessed = new Set<string>();
  private readonly knownConsumerGroups = new Set<string>();
  private readonly deadLetterQueue: OutboxDeadLetterRecord[] = [];
  private readonly maxHandlerRetries: number;
  private readonly maxRetainedOutboxEntries: number;
  private readonly maxInboxDedupeEntries: number;

  constructor(options?: OutboxInboxWorkerOptions) {
    this.maxHandlerRetries = Math.max(
      1,
      options?.maxHandlerRetries ?? DEFAULT_MAX_OUTBOX_RETRIES,
    );
    this.maxRetainedOutboxEntries = Math.max(
      1,
      options?.maxRetainedOutboxEntries ?? DEFAULT_MAX_RETAINED_OUTBOX_ENTRIES,
    );
    this.maxInboxDedupeEntries = Math.max(
      1,
      options?.maxInboxDedupeEntries ?? DEFAULT_MAX_INBOX_DEDUPE_ENTRIES,
    );
  }

  private recordInboxProcessed(dedupKey: string): void {
    this.inboxProcessed.add(dedupKey);
    while (this.inboxProcessed.size > this.maxInboxDedupeEntries) {
      const oldest = this.inboxProcessed.values().next();
      if (oldest.done) {
        break;
      }
      this.inboxProcessed.delete(oldest.value);
    }
  }

  private recordDeadLetter(record: OutboxDeadLetterRecord): void {
    this.deadLetterQueue.push(record);
    if (this.deadLetterQueue.length > DEFAULT_MAX_DEAD_LETTER_ENTRIES) {
      this.deadLetterQueue.splice(
        0,
        this.deadLetterQueue.length - DEFAULT_MAX_DEAD_LETTER_ENTRIES,
      );
    }
  }

  private isSatisfiedByAllKnownGroups(
    item: OutboxQueueItem,
    requireDuplicateConfirmation: boolean,
  ): boolean {
    if (this.knownConsumerGroups.size === 0) {
      return false;
    }
    for (const group of this.knownConsumerGroups) {
      if (item.deadLetteredBy.has(group)) {
        continue;
      }
      if (requireDuplicateConfirmation) {
        if (!item.duplicateConfirmedBy.has(group)) {
          return false;
        }
      } else if (!item.processedBy.has(group) && !item.duplicateConfirmedBy.has(group)) {
        return false;
      }
    }
    return true;
  }

  private enforceOutboxCapacity(): void {
    if (this.outboxQueue.length <= this.maxRetainedOutboxEntries) {
      return;
    }
    // First remove entries already processed or dead-lettered by all known consumer groups
    let idx = 0;
    while (
      this.outboxQueue.length > this.maxRetainedOutboxEntries &&
      idx < this.outboxQueue.length
    ) {
      const candidate = this.outboxQueue[idx];
      if (candidate && this.isSatisfiedByAllKnownGroups(candidate, false)) {
        this.outboxQueue.splice(idx, 1);
      } else {
        idx += 1;
      }
    }
    // Hard safety cap: drop oldest entries if queue is still above cap
    if (this.outboxQueue.length > this.maxRetainedOutboxEntries) {
      this.outboxQueue.splice(
        0,
        this.outboxQueue.length - this.maxRetainedOutboxEntries,
      );
    }
  }

  enqueueOutbox(envelope: EventEnvelope): void {
    const check = validateEventEnvelope(envelope);
    if (!check.valid) {
      throw new Error(
        `Invalid Outbox EventEnvelope: ${check.errors.join("; ")}`,
      );
    }
    this.outboxQueue.push({
      envelope,
      processedBy: new Set<string>(),
      duplicateConfirmedBy: new Set<string>(),
      failedAttemptsByGroup: new Map<string, number>(),
      deadLetteredBy: new Set<string>(),
    });
    this.enforceOutboxCapacity();
  }

  getPendingOutboxCount(): number {
    return this.outboxQueue.length;
  }

  getDeadLetterEvents(): readonly OutboxDeadLetterRecord[] {
    return Object.freeze([...this.deadLetterQueue]);
  }

  /**
   * Immediately prunes all outbox items already processed or dead-lettered by
   * every known consumer group (or the supplied `consumerGroups`).
   */
  pruneProcessedOutbox(consumerGroups?: readonly string[]): number {
    const targetGroups =
      consumerGroups && consumerGroups.length > 0
        ? consumerGroups
        : [...this.knownConsumerGroups];
    if (targetGroups.length === 0) {
      return 0;
    }
    let removed = 0;
    for (let i = this.outboxQueue.length - 1; i >= 0; i -= 1) {
      const item = this.outboxQueue[i];
      if (!item) {
        continue;
      }
      const satisfied = targetGroups.every(
        (group) =>
          item.processedBy.has(group) ||
          item.duplicateConfirmedBy.has(group) ||
          item.deadLetteredBy.has(group),
      );
      if (satisfied) {
        this.outboxQueue.splice(i, 1);
        removed += 1;
      }
    }
    return removed;
  }

  async drainForConsumerGroup(
    consumerGroup: string,
    handler: (envelope: EventEnvelope) => Promise<void>,
  ): Promise<OutboxDrainResult> {
    this.knownConsumerGroups.add(consumerGroup);
    let processedCount = 0;
    let skippedDuplicates = 0;
    const isolatedErrors: OutboxIsolatedError[] = [];

    const snapshot = [...this.outboxQueue];
    for (const item of snapshot) {
      if (item.deadLetteredBy.has(consumerGroup)) {
        continue;
      }
      const dedupKey = `${consumerGroup}::${item.envelope.event_id}`;
      if (this.inboxProcessed.has(dedupKey)) {
        skippedDuplicates += 1;
        item.duplicateConfirmedBy.add(consumerGroup);
        continue;
      }
      try {
        await handler(item.envelope);
        this.recordInboxProcessed(dedupKey);
        item.processedBy.add(consumerGroup);
        item.failedAttemptsByGroup.delete(consumerGroup);
        processedCount += 1;
      } catch (error) {
        const attempts =
          (item.failedAttemptsByGroup.get(consumerGroup) ?? 0) + 1;
        item.failedAttemptsByGroup.set(consumerGroup, attempts);
        const message =
          error instanceof Error ? error.message : String(error);
        const occurredAt = new Date().toISOString();
        const deadLettered = attempts >= this.maxHandlerRetries;
        if (deadLettered) {
          item.deadLetteredBy.add(consumerGroup);
          this.recordDeadLetter(
            Object.freeze({
              consumer_group: consumerGroup,
              envelope: item.envelope,
              attempt_count: attempts,
              last_error: message,
              dead_lettered_at: occurredAt,
            }),
          );
        }
        isolatedErrors.push(
          Object.freeze({
            consumer_group: consumerGroup,
            event_id: item.envelope.event_id,
            attempt_count: attempts,
            message,
            dead_lettered: deadLettered,
            occurred_at: occurredAt,
          }),
        );
      }
    }

    // Prune entries that are dead-lettered or duplicate-confirmed across all known groups
    for (let i = this.outboxQueue.length - 1; i >= 0; i -= 1) {
      const item = this.outboxQueue[i];
      if (item && this.isSatisfiedByAllKnownGroups(item, true)) {
        this.outboxQueue.splice(i, 1);
      }
    }
    this.enforceOutboxCapacity();

    if (isolatedErrors.length === 0) {
      return Object.freeze({ processedCount, skippedDuplicates });
    }
    return Object.freeze({
      processedCount,
      skippedDuplicates,
      failedCount: isolatedErrors.length,
      isolatedErrors: Object.freeze(isolatedErrors),
    });
  }
}

export interface StagingLifecycleEntry {
  readonly attempt_id: string;
  readonly expires_at: string;
  readonly terminal_or_revoked: boolean;
  readonly cleanupCallback: () => void | Promise<void>;
}

export interface StagingGcIsolatedError {
  readonly attempt_id: string;
  readonly message: string;
}

export interface StagingGcAbandonedEntry {
  readonly attempt_id: string;
  readonly failure_count: number;
  readonly last_error: string;
  readonly abandoned_at: string;
}

export interface StagingGcSweepResult {
  readonly swept_attempt_ids: readonly string[];
  readonly remaining_count: number;
  readonly error_count: number;
  readonly isolated_errors: readonly StagingGcIsolatedError[];
}

export interface StagingLifecycleGcWorkerOptions {
  readonly maxCleanupRetries?: number;
}

/**
 * TTL & Revocation Lifecycle Garbage Collector for temporary staging directories
 * and short-lived scoped grant records (`TASK-V07-STEP6`, PRD v0.7 Ch 9.7 & 15, `AT-20`, `AT-36`).
 * Isolates per-entry cleanup errors so GC failures NEVER roll back completed task states,
 * evicts entries with invalid/NaN `expires_at`, and bounds retries on failing cleanup callbacks.
 */
export class StagingLifecycleGcWorker {
  private readonly entries = new Map<string, StagingLifecycleEntry>();
  private readonly failureCounts = new Map<string, number>();
  private readonly abandonedEntries: StagingGcAbandonedEntry[] = [];
  private readonly maxCleanupRetries: number;

  constructor(options?: StagingLifecycleGcWorkerOptions) {
    this.maxCleanupRetries = Math.max(
      1,
      options?.maxCleanupRetries ?? DEFAULT_MAX_GC_CLEANUP_RETRIES,
    );
  }

  registerStagingEntry(entry: StagingLifecycleEntry): void {
    this.entries.set(entry.attempt_id, entry);
    this.failureCounts.delete(entry.attempt_id);
  }

  markTerminalOrRevoked(attemptId: string): void {
    const existing = this.entries.get(attemptId);
    if (!existing) {
      return;
    }
    this.entries.set(attemptId, {
      ...existing,
      terminal_or_revoked: true,
    });
  }

  getRegisteredCount(): number {
    return this.entries.size;
  }

  getAbandonedEntries(): readonly StagingGcAbandonedEntry[] {
    return Object.freeze([...this.abandonedEntries]);
  }

  async sweepExpiredOrRevoked(
    nowMs = Date.now(),
  ): Promise<StagingGcSweepResult> {
    const sweptAttemptIds: string[] = [];
    const isolatedErrors: StagingGcIsolatedError[] = [];

    for (const [attemptId, entry] of [...this.entries.entries()]) {
      const parsedExpiresMs = Date.parse(entry.expires_at);
      // Treat invalid/NaN timestamps as immediately expired so malformed entries never leak forever
      const expired =
        !Number.isFinite(parsedExpiresMs) || parsedExpiresMs <= nowMs;
      if (!entry.terminal_or_revoked && !expired) {
        continue;
      }
      try {
        await entry.cleanupCallback();
        this.entries.delete(attemptId);
        this.failureCounts.delete(attemptId);
        sweptAttemptIds.push(attemptId);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : String(error);
        const failures = (this.failureCounts.get(attemptId) ?? 0) + 1;
        this.failureCounts.set(attemptId, failures);
        isolatedErrors.push(
          Object.freeze({
            attempt_id: attemptId,
            message,
          }),
        );
        if (failures >= this.maxCleanupRetries) {
          this.entries.delete(attemptId);
          this.failureCounts.delete(attemptId);
          this.abandonedEntries.push(
            Object.freeze({
              attempt_id: attemptId,
              failure_count: failures,
              last_error: message,
              abandoned_at: new Date().toISOString(),
            }),
          );
          if (this.abandonedEntries.length > DEFAULT_MAX_DEAD_LETTER_ENTRIES) {
            this.abandonedEntries.splice(
              0,
              this.abandonedEntries.length - DEFAULT_MAX_DEAD_LETTER_ENTRIES,
            );
          }
        }
      }
    }

    return Object.freeze({
      swept_attempt_ids: Object.freeze(sweptAttemptIds),
      remaining_count: this.entries.size,
      error_count: isolatedErrors.length,
      isolated_errors: Object.freeze(isolatedErrors),
    });
  }
}
