import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  API_ERROR_CODES,
  BotCampApiError,
  definePackageBoundary,
} from "@botcamp/contracts";

export {
  DEFAULT_MAX_LOCAL_BODY_BYTES,
  RunnerLocalControlPlane,
  SubprocessGroupSupervisor,
  buildStandaloneRunnerBundleSpec,
  isValidLoopbackHostHeader,
  validateStandaloneRunnerBundleSpec,
  type ActiveLocalExecutionSnapshot,
  type DisconnectDeviceResult,
  type EmergencyStopOptions,
  type EmergencyStopResult,
  type LocalControlDispatchRequest,
  type LocalControlDispatchResponse,
  type RunnerControlHealthState,
  type RunnerDisconnectHook,
  type RunnerEmergencyStopHook,
  type RunnerLocalControlPlaneOptions,
  type RunnerLocalStatusSnapshot,
  type RunningLoopbackControlServer,
  type SpawnManagedSubprocessParams,
  type StandaloneRunnerBundleSpec,
  type StandaloneRunnerPlatform,
  type StartLoopbackServerOptions,
  type TriggerEmergencyStopResult,
} from "./local-control-plane.js";

export {
  DEFAULT_MAX_FILE_COUNT,
  DEFAULT_MAX_SINGLE_FILE_BYTES,
  DEFAULT_MAX_TOTAL_BYTES,
  RunnerDataPlaneTransfer,
  classifySensitiveSecretFile,
  isSensitiveSecretFile,
  type CitationStageItem,
  type CollectAndUploadOutputsParams,
  type CollectAndUploadOutputsResult,
  type CollectedArtifactUploadItem,
  type FetchedCitationPayload,
  type SensitiveFileClassification,
  type SensitiveFileFilterWarning,
  type SensitiveFilterReasonCode,
  type StageAuthorizedInputsParams,
  type UploadArtifactsRequest,
} from "./data-plane-transfer.js";

export {
  LocalBotJobWorker,
  buildSanitizedOarEnvOverlay,
  buildSanitizedSubprocessEnv,
  connectorIdForRuntimeFamily,
  mergeRuntimeInspectionsWithConfirmedAuth,
  promoteRuntimeInspectionAvailable,
  type BotJobPollOutcome,
  type ClaimedRunnerBotJob,
  type LocalBotJobWorkerOptions,
  type RunnerArtifactPayload,
  type RunnerControlDirective,
  type RunnerInputFileManifestItem,
} from "./bot-job-worker.js";

export {
  ManagedWorkspaceEngine,
  WorkspaceWriteBackConflictError,
  buildUnifiedTextDiff,
  validateSafeSourceProjectDir,
  type ApplyApprovedChangesInput,
  type ApplyPatchManifestInput,
  type ManagedOutputFileEntry,
  type ManagedWorkspaceEngineOptions,
  type PrepareWorkspaceInput,
  type PreparedAttemptWorkspace,
  type RollbackPatchManifestInput,
  type SourceIntegrityAudit,
  type StagedInputFile,
  type ValidateSourceProjectDirOptions,
  type WorkspaceChangeKind,
  type WorkspaceChangesetReport,
  type WorkspaceDiffReport,
  type WorkspaceFileChange,
  type WorkspacePatchManifestEntry,
  type WorkspaceRollbackResult,
  type WorkspaceSessionLayout,
  type WorkspaceWriteBackConflict,
  type WorkspaceWriteBackResult,
} from "./managed-workspace.js";

export const RUNNER_APP = definePackageBoundary({
  name: "@botcamp/runner",
  layer: "app",
  runtimeTarget: "node",
  contractLifecycle: "frozen",
  responsibility:
    "Local persistent execution daemon: one-time device pairing, SQLite write-before-ACK dispatch ledger, session_epoch_id isolation, and generation fencing.",
});

export interface PairingTicket {
  readonly ticket_id: string;
  readonly code_sha256: string;
  readonly device_label: string;
  readonly expires_at_ms: number;
  used: boolean;
}

export interface LocalDispatchRecord {
  readonly task_id: string;
  readonly attempt_id: string;
  readonly execution_generation: number;
  readonly native_session_id: string;
  readonly session_epoch_id: string;
  readonly status: "accepted" | "running" | "stopped" | "completed";
  readonly acked_at: string;
}

export interface OutboundRunnerEvent {
  readonly global_event_id: string;
  readonly attempt_id: string;
  readonly execution_generation: number;
  readonly native_session_id: string;
  readonly session_epoch_id: string;
  readonly epoch_seq: number;
  readonly event_kind: string;
  readonly summary: string;
  readonly uploaded: boolean;
  readonly created_at: string;
}

/**
 * SQLite-backed Local Execution Runner Ledger (`apps/runner`, Step G2-01, AT-03, AT-09, AT-19).
 * Uses Node.js >=24 built-in `node:sqlite` (`DatabaseSync`) so dispatches and outbound
 * runtime events survive `kill -9` crashes and machine sleep/restarts without data loss.
 */
export class RunnerPersistentLedger {
  private readonly db: DatabaseSync;
  private readonly pairingTickets = new Map<string, PairingTicket>();

  constructor(sqliteFilePath = ":memory:") {
    this.db = new DatabaseSync(sqliteFilePath);
    this.initializeSchema();
  }

  private initializeSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS local_dispatches (
        attempt_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        execution_generation INTEGER NOT NULL,
        native_session_id TEXT NOT NULL,
        session_epoch_id TEXT NOT NULL,
        status TEXT NOT NULL,
        acked_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS session_epochs (
        session_epoch_id TEXT PRIMARY KEY,
        attempt_id TEXT NOT NULL,
        execution_generation INTEGER NOT NULL,
        native_session_id TEXT NOT NULL,
        opened_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS outbound_events (
        queue_row_id INTEGER PRIMARY KEY AUTOINCREMENT,
        global_event_id TEXT UNIQUE NOT NULL,
        attempt_id TEXT NOT NULL,
        execution_generation INTEGER NOT NULL,
        native_session_id TEXT NOT NULL,
        session_epoch_id TEXT NOT NULL,
        epoch_seq INTEGER NOT NULL,
        event_kind TEXT NOT NULL,
        summary TEXT NOT NULL,
        uploaded INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        UNIQUE (session_epoch_id, epoch_seq)
      );

      CREATE TABLE IF NOT EXISTS task_generations (
        task_id TEXT PRIMARY KEY,
        latest_generation INTEGER NOT NULL
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  issueOneTimePairingCode(params: {
    readonly deviceLabel: string;
    readonly ttlMs?: number;
    readonly nowMs?: number;
  }): { readonly ticketId: string; readonly rawPairingCode: string } {
    const ticketId = `pair_${randomUUID()}`;
    const rawPairingCode = `BC-${randomUUID().slice(0, 8).toUpperCase()}`;
    const codeSha256 = createHash("sha256")
      .update(rawPairingCode, "utf8")
      .digest("hex");
    const now = params.nowMs ?? Date.now();

    this.pairingTickets.set(ticketId, {
      ticket_id: ticketId,
      code_sha256: codeSha256,
      device_label: params.deviceLabel,
      expires_at_ms: now + (params.ttlMs ?? 5 * 60 * 1000),
      used: false,
    });

    return { ticketId, rawPairingCode };
  }

  redeemPairingCode(params: {
    readonly ticketId: string;
    readonly rawPairingCode: string;
    readonly nowMs?: number;
  }): { readonly deviceId: string; readonly credentialVaultRef: string } {
    const ticket = this.pairingTickets.get(params.ticketId);
    const now = params.nowMs ?? Date.now();
    if (!ticket || ticket.used || now > ticket.expires_at_ms) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Pairing code expired, invalid, or already redeemed.",
      );
    }

    const candidateHash = createHash("sha256")
      .update(params.rawPairingCode, "utf8")
      .digest("hex");
    if (candidateHash !== ticket.code_sha256) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Invalid pairing code.",
      );
    }

    ticket.used = true;
    const deviceId = `dev_${randomUUID().slice(0, 12)}`;
    // Stores only OS keychain reference, never plaintext token in logs (AT-03)
    return Object.freeze({
      deviceId,
      credentialVaultRef: `keychain://botcamp.runner/${deviceId}`,
    });
  }

  /**
   * Write-before-ACK dispatch persistence (`G2-01`):
   * Enforces `execution_generation` fencing so stale generations are rejected,
   * generates a brand-new `session_epoch_id`, and commits to SQLite BEFORE returning ACK.
   */
  acceptDispatch(params: {
    readonly task_id: string;
    readonly attempt_id: string;
    readonly execution_generation: number;
    readonly native_session_id: string;
  }): LocalDispatchRecord {
    const genRow = this.db
      .prepare("SELECT latest_generation FROM task_generations WHERE task_id = ?")
      .get(params.task_id) as { latest_generation: number } | undefined;

    if (genRow && params.execution_generation < genRow.latest_generation) {
      throw new BotCampApiError(
        API_ERROR_CODES.STALE_EXECUTION_GENERATION,
        409,
        `Rejected stale execution_generation ${String(params.execution_generation)} < ${String(genRow.latest_generation)} for task "${params.task_id}".`,
      );
    }

    this.db
      .prepare(
        `INSERT INTO task_generations (task_id, latest_generation)
         VALUES (?, ?)
         ON CONFLICT(task_id) DO UPDATE SET latest_generation = excluded.latest_generation`,
      )
      .run(params.task_id, params.execution_generation);

    const sessionEpochId = `epoch_${randomUUID()}`;
    const nowIso = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO local_dispatches
         (attempt_id, task_id, execution_generation, native_session_id, session_epoch_id, status, acked_at)
         VALUES (?, ?, ?, ?, ?, 'running', ?)
         ON CONFLICT(attempt_id) DO UPDATE SET
           execution_generation = excluded.execution_generation,
           session_epoch_id = excluded.session_epoch_id,
           status = 'running'`,
      )
      .run(
        params.attempt_id,
        params.task_id,
        params.execution_generation,
        params.native_session_id,
        sessionEpochId,
        nowIso,
      );

    this.db
      .prepare(
        `INSERT INTO session_epochs
         (session_epoch_id, attempt_id, execution_generation, native_session_id, opened_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        sessionEpochId,
        params.attempt_id,
        params.execution_generation,
        params.native_session_id,
        nowIso,
      );

    return Object.freeze({
      task_id: params.task_id,
      attempt_id: params.attempt_id,
      execution_generation: params.execution_generation,
      native_session_id: params.native_session_id,
      session_epoch_id: sessionEpochId,
      status: "running",
      acked_at: nowIso,
    });
  }

  /**
   * Re-opens an existing `native_session_id` after Runner restart/crash (`AT-19`):
   * Always allocates a NEW `session_epoch_id` so local seq resetting to 1 never collides
   * with events from the previous process epoch!
   */
  reopenNativeSessionAfterRestart(attemptId: string): LocalDispatchRecord {
    const row = this.db
      .prepare("SELECT * FROM local_dispatches WHERE attempt_id = ?")
      .get(attemptId) as
      | {
          attempt_id: string;
          task_id: string;
          execution_generation: number;
          native_session_id: string;
          status: LocalDispatchRecord["status"];
          acked_at: string;
        }
      | undefined;

    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Attempt "${attemptId}" not found in local SQLite ledger.`,
      );
    }

    const newEpochId = `epoch_${randomUUID()}`;
    const nowIso = new Date().toISOString();

    this.db
      .prepare(
        "UPDATE local_dispatches SET session_epoch_id = ? WHERE attempt_id = ?",
      )
      .run(newEpochId, attemptId);

    this.db
      .prepare(
        `INSERT INTO session_epochs
         (session_epoch_id, attempt_id, execution_generation, native_session_id, opened_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        newEpochId,
        row.attempt_id,
        row.execution_generation,
        row.native_session_id,
        nowIso,
      );

    return Object.freeze({
      task_id: row.task_id,
      attempt_id: row.attempt_id,
      execution_generation: row.execution_generation,
      native_session_id: row.native_session_id,
      session_epoch_id: newEpochId,
      status: row.status,
      acked_at: row.acked_at,
    });
  }

  /**
   * Persists a runtime observation event to the local SQLite outbound queue before upload.
   * Rejects stale `execution_generation` writes (`AT-19`).
   */
  enqueueOutboundEvent(params: {
    readonly task_id: string;
    readonly attempt_id: string;
    readonly execution_generation: number;
    readonly native_session_id: string;
    readonly session_epoch_id: string;
    readonly epoch_seq: number;
    readonly event_kind: string;
    readonly summary: string;
  }): OutboundRunnerEvent {
    const genRow = this.db
      .prepare("SELECT latest_generation FROM task_generations WHERE task_id = ?")
      .get(params.task_id) as { latest_generation: number } | undefined;

    if (genRow && params.execution_generation < genRow.latest_generation) {
      throw new BotCampApiError(
        API_ERROR_CODES.STALE_EXECUTION_GENERATION,
        409,
        `Dropped stale generation ${String(params.execution_generation)} event from epoch "${params.session_epoch_id}".`,
      );
    }

    // Global event ID binds session_epoch_id + epoch_seq (NEVER native_session_id + seq!)
    const globalEventId = `${params.session_epoch_id}:${String(params.epoch_seq)}`;
    const nowIso = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO outbound_events
         (global_event_id, attempt_id, execution_generation, native_session_id, session_epoch_id, epoch_seq, event_kind, summary, uploaded, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .run(
        globalEventId,
        params.attempt_id,
        params.execution_generation,
        params.native_session_id,
        params.session_epoch_id,
        params.epoch_seq,
        params.event_kind,
        params.summary,
        nowIso,
      );

    return Object.freeze({
      global_event_id: globalEventId,
      attempt_id: params.attempt_id,
      execution_generation: params.execution_generation,
      native_session_id: params.native_session_id,
      session_epoch_id: params.session_epoch_id,
      epoch_seq: params.epoch_seq,
      event_kind: params.event_kind,
      summary: params.summary,
      uploaded: false,
      created_at: nowIso,
    });
  }

  listPendingOutboundEvents(): readonly OutboundRunnerEvent[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM outbound_events WHERE uploaded = 0 ORDER BY queue_row_id ASC",
      )
      .all() as {
      global_event_id: string;
      attempt_id: string;
      execution_generation: number;
      native_session_id: string;
      session_epoch_id: string;
      epoch_seq: number;
      event_kind: string;
      summary: string;
      uploaded: number;
      created_at: string;
    }[];

    return Object.freeze(
      rows.map((r) =>
        Object.freeze({
          global_event_id: r.global_event_id,
          attempt_id: r.attempt_id,
          execution_generation: r.execution_generation,
          native_session_id: r.native_session_id,
          session_epoch_id: r.session_epoch_id,
          epoch_seq: r.epoch_seq,
          event_kind: r.event_kind,
          summary: r.summary,
          uploaded: r.uploaded === 1,
          created_at: r.created_at,
        }),
      ),
    );
  }

  acknowledgeUploadedEvents(globalEventIds: readonly string[]): void {
    const stmt = this.db.prepare(
      "UPDATE outbound_events SET uploaded = 1 WHERE global_event_id = ?",
    );
    for (const id of globalEventIds) {
      stmt.run(id);
    }
  }

  getNextEpochSeq(sessionEpochId: string): number {
    const row = this.db
      .prepare(
        "SELECT COALESCE(MAX(epoch_seq), 0) + 1 AS next_seq FROM outbound_events WHERE session_epoch_id = ?",
      )
      .get(sessionEpochId) as { next_seq: number } | undefined;
    return row?.next_seq ?? 1;
  }

  markAttemptStopped(attemptId: string): void {
    this.db
      .prepare(
        "UPDATE local_dispatches SET status = 'stopped' WHERE attempt_id = ?",
      )
      .run(attemptId);
  }
}
