import { randomUUID } from "node:crypto";
import {
  API_ERROR_CODES,
  BotCampApiError,
  definePackageBoundary,
  type AuthoritativeTaskState,
  type CapabilityDeclaration,
  type CapabilityKey,
  type ConnectorCapabilityManifest,
  type ConnectorQualificationState,
} from "@botcamp/contracts";
import {
  assertAdapterCapability,
  type AgentAdapter,
  type ConnectionInspection,
  type ExecutionHandle,
  type ExecutionObservationEvent,
  type OpenExecutionRequest,
  type PrepareConnectionPlan,
  type ReconciliationOutcome,
  type StopRequestOutcome,
} from "@botcamp/agent-adapter";

export const RUNTIME_EXTENSIONS_PACKAGE = definePackageBoundary({
  name: "@botcamp/runtime-extensions",
  layer: "package",
  runtimeTarget: "node",
  contractLifecycle: "frozen",
  responsibility:
    "First-party domestic office Agent extensions (qwen-office cloud/desktop, workbuddy, doubao-work) with timeout reconciliation and token lifecycle guards.",
});

export type DomesticExtensionId =
  | "qwen-office-cloud"
  | "qwen-office-desktop"
  | "workbuddy-cloud"
  | "doubao-work-cloud";

export const DEFAULT_MAX_RETAINED_TERMINAL_EXECUTIONS = 1_000;
export const DEFAULT_TERMINAL_EXECUTION_TTL_MS = 15 * 60 * 1_000;

export interface UpstreamVendorTaskRecord {
  readonly remote_task_id: string;
  readonly idempotency_key: string;
  readonly status: "running" | "completed" | "failed" | "cancelled" | "stopped";
  readonly summary: string;
}

export interface UpstreamVendorCancelOutcome {
  readonly accepted?: boolean;
  readonly confirmed_stopped?: boolean;
  readonly status?: UpstreamVendorTaskRecord["status"];
  readonly summary?: string;
}

export interface VendorTransportSimulator {
  createTask(params: {
    readonly idempotencyKey: string;
    readonly accessToken: string;
  }): Promise<UpstreamVendorTaskRecord>;
  queryTaskByIdempotencyKey(params: {
    readonly idempotencyKey: string;
    readonly accessToken: string;
  }): Promise<UpstreamVendorTaskRecord | null>;
  cancelTask?(params: {
    readonly remoteTaskId: string | null;
    readonly idempotencyKey: string;
    readonly accessToken: string;
  }): Promise<unknown>;
  stopTask?(params: {
    readonly remoteTaskId: string | null;
    readonly idempotencyKey: string;
    readonly accessToken: string;
  }): Promise<unknown>;
  refreshAccessToken?(): Promise<string | null>;
}

interface StoredDomesticExecution {
  handle: ExecutionHandle;
  idempotencyKey: string;
  remoteTaskId: string | null;
  timedOutDuringCreate: boolean;
  stopRequested: boolean;
  localSeq: number;
  lastAccessedAtMs: number;
  terminalAtMs: number | null;
}

function isTerminalAuthoritativeState(state: AuthoritativeTaskState): boolean {
  return state === "delivered" || state === "failed" || state === "stopped";
}

/**
 * Domestic Office Agent Adapter (`qwen-office-cloud`, `qwen-office-desktop`,
 * `workbuddy-cloud`, `doubao-work-cloud`) — G0-06, G2-09, AT-16, AT-22, AT-23.
 *
 * Key invariants:
 * 1. Cloud mode NEVER requires or fakes a local CLI installation (`requires_local_runner: false`).
 * 2. Desktop remote mode independently verifies `desktopDeviceOnline` and does NOT inherit
 *    cloud mode's cancel or artifact support (`AT-22`).
 * 3. `pending_qualification` connectors reject `openExecution` with `403 CONNECTOR_NOT_VERIFIED`.
 * 4. Creation HTTP timeout enters `outcome_unknown`; `reconcileExecution` queries upstream by
 *    `idempotencyKey` and attaches to the existing remote task instead of duplicating (`AT-23`).
 * 5. `401` token expiry triggers a single safe refresh or marks `reauth_required`.
 */
export class DomesticOfficeAgentAdapter implements AgentAdapter {
  readonly extensionId: DomesticExtensionId;
  private qualificationState: ConnectorQualificationState;
  private accessToken: string;
  private desktopDeviceOnline: boolean;
  private reauthRequired = false;
  private authorizationGeneration = 0;
  private disposed = false;
  private readonly upstream: VendorTransportSimulator;
  private readonly maxRetainedTerminalExecutions: number;
  private readonly terminalExecutionTtlMs: number;
  private readonly nowFn: () => number;
  private readonly executions = new Map<string, StoredDomesticExecution>();

  constructor(options: {
    readonly extensionId: DomesticExtensionId;
    readonly qualificationState?: ConnectorQualificationState;
    readonly accessToken?: string;
    readonly desktopDeviceOnline?: boolean;
    readonly upstream: VendorTransportSimulator;
    readonly maxRetainedTerminalExecutions?: number;
    readonly terminalExecutionTtlMs?: number;
    readonly now?: () => number;
  }) {
    this.extensionId = options.extensionId;
    // Defaults strictly to pending_qualification until official credentials are verified!
    this.qualificationState =
      options.qualificationState ?? "pending_qualification";
    this.accessToken = options.accessToken ?? "";
    this.desktopDeviceOnline = options.desktopDeviceOnline ?? false;
    this.upstream = options.upstream;
    this.maxRetainedTerminalExecutions = Math.max(
      0,
      Math.trunc(
        options.maxRetainedTerminalExecutions ??
          DEFAULT_MAX_RETAINED_TERMINAL_EXECUTIONS,
      ),
    );
    this.terminalExecutionTtlMs = Math.max(
      0,
      Math.trunc(
        options.terminalExecutionTtlMs ?? DEFAULT_TERMINAL_EXECUTION_TTL_MS,
      ),
    );
    this.nowFn = options.now ?? Date.now;
  }

  revokeAuthorization(): void {
    this.authorizationGeneration += 1;
    this.qualificationState = "revoked";
    this.accessToken = "";
    this.reauthRequired = true;
  }

  dispose(): void {
    this.disposed = true;
    this.authorizationGeneration += 1;
    this.accessToken = "";
    this.executions.clear();
  }

  releaseExecution(executionId: string): boolean {
    return this.executions.delete(executionId);
  }

  pruneExpiredExecutions(nowMs = this.nowFn()): number {
    return this.pruneTerminalExecutions(nowMs);
  }

  getExecution(executionId: string): ExecutionHandle | null {
    this.pruneTerminalExecutions();
    const found = this.executions.get(executionId);
    if (!found) {
      return null;
    }
    this.touchExecution(executionId, found);
    return found.handle;
  }

  getTrackedExecutionCount(): number {
    this.pruneTerminalExecutions();
    return this.executions.size;
  }

  private assertOperationalAndNotRevoked(): void {
    if (this.disposed) {
      throw new BotCampApiError(
        API_ERROR_CODES.CONNECTOR_NOT_VERIFIED,
        409,
        `Connector "${this.extensionId}" adapter instance has been disposed.`,
      );
    }
    if (this.qualificationState === "revoked") {
      throw new BotCampApiError(
        API_ERROR_CODES.CONNECTOR_NOT_VERIFIED,
        403,
        `Connector "${this.extensionId}" authorization has been revoked.`,
      );
    }
  }

  private touchExecution(
    executionId: string,
    record: StoredDomesticExecution,
    nowMs = this.nowFn(),
  ): void {
    record.lastAccessedAtMs = nowMs;
    this.executions.delete(executionId);
    this.executions.set(executionId, record);
  }

  private updateExecutionState(
    executionId: string,
    record: StoredDomesticExecution,
    nextState: AuthoritativeTaskState,
    remoteTaskId?: string | null,
  ): void {
    const nowMs = this.nowFn();
    const resolvedRemoteId =
      remoteTaskId !== undefined ? remoteTaskId : record.remoteTaskId;
    if (resolvedRemoteId !== null) {
      record.remoteTaskId = resolvedRemoteId;
    }
    record.handle = Object.freeze({
      ...record.handle,
      ...(resolvedRemoteId !== null
        ? { native_session_id: resolvedRemoteId }
        : {}),
      state: nextState,
    });
    if (isTerminalAuthoritativeState(nextState)) {
      record.terminalAtMs ??= nowMs;
    }
    this.touchExecution(executionId, record, nowMs);
    this.pruneTerminalExecutions(nowMs);
  }

  private pruneTerminalExecutions(nowMs = this.nowFn()): number {
    let evicted = 0;
    let terminalCount = 0;

    for (const [execId, rec] of [...this.executions.entries()]) {
      if (rec.terminalAtMs === null) {
        continue;
      }
      if (nowMs - rec.terminalAtMs >= this.terminalExecutionTtlMs) {
        this.executions.delete(execId);
        evicted += 1;
      } else {
        terminalCount += 1;
      }
    }

    if (terminalCount > this.maxRetainedTerminalExecutions) {
      for (const [execId, rec] of [...this.executions.entries()]) {
        if (terminalCount <= this.maxRetainedTerminalExecutions) {
          break;
        }
        if (rec.terminalAtMs !== null) {
          this.executions.delete(execId);
          terminalCount -= 1;
          evicted += 1;
        }
      }
    }

    return evicted;
  }

  describe(): ConnectorCapabilityManifest {
    const isDesktop = this.extensionId === "qwen-office-desktop";
    const isVerified = this.qualificationState === "authorized_verified";
    const evidence = isVerified
      ? "verified_live"
      : this.qualificationState === "mock_only"
        ? "mock_passed"
        : "declared";

    const decl = (
      capability: CapabilityKey,
      support: CapabilityDeclaration["support"],
      limitations: readonly string[] = [],
    ): CapabilityDeclaration =>
      Object.freeze({
        capability,
        support,
        evidence_level: evidence,
        adapter_version: "0.1.0",
        runtime_version: "vendor-openapi-v1",
        platform: isDesktop ? "desktop_remote" : "cloud_worker",
        verified_at: isVerified ? "2026-12-04T08:00:00.000Z" : null,
        limitations,
      });

    const displayNames: Record<DomesticExtensionId, string> = {
      "qwen-office-cloud": "千问办公（云端模式）",
      "qwen-office-desktop": "千问办公（桌面远控模式）",
      "workbuddy-cloud": "WorkBuddy（云端合作通道）",
      "doubao-work-cloud": "豆包工作（应用执行通道）",
    };

    const vendors: Record<DomesticExtensionId, string> = {
      "qwen-office-cloud": "Alibaba",
      "qwen-office-desktop": "Alibaba",
      "workbuddy-cloud": "Tencent",
      "doubao-work-cloud": "ByteDance",
    };

    return Object.freeze({
      connector_id: this.extensionId,
      display_name: displayNames[this.extensionId],
      vendor: vendors[this.extensionId],
      mode: isDesktop ? "desktop_remote" : "cloud_worker",
      qualification_state: this.qualificationState,
      display_tier: isVerified
        ? "platform_verified"
        : this.qualificationState === "pending_qualification"
          ? "unavailable"
          : "connector_declared",
      requires_local_runner: false,
      requires_desktop_online: isDesktop,
      os_sandbox_enforced: false,
      capabilities: Object.freeze({
        auth: decl("auth", "supported"),
        new_session: decl("new_session", "supported"),
        resume_session: decl("resume_session", "unsupported"),
        fork_session: decl("fork_session", "unsupported"),
        events: decl("events", "partial", [
          "Polling snapshots represent coarse task state only; never fabricated as granular tool calls.",
        ]),
        user_question: decl("user_question", "unsupported"),
        native_approval: decl("native_approval", "unsupported"),
        platform_approval_coop: decl("platform_approval_coop", "supported"),
        // Desktop mode deliberately does NOT inherit cloud cancel/artifact flags unverified (AT-22)
        stop: decl("stop", isDesktop ? "unsupported" : "partial", [
          isDesktop
            ? "Desktop remote mode stop contract not yet verified."
            : "Stop request acceptance does not guarantee immediate remote termination.",
        ]),
        artifacts: decl(
          "artifacts",
          isDesktop ? "partial" : "supported",
          isDesktop
            ? ["Desktop artifact export requires target device online."]
            : ["Temporary vendor URLs must be imported within TTL under platform ACL."],
        ),
        reconcile_status: decl("reconcile_status", "supported"),
        reverse_platform_tools: decl("reverse_platform_tools", "unsupported"),
        idempotent_create: decl("idempotent_create", "supported"),
      }),
    });
  }

  async inspectConnection(): Promise<ConnectionInspection> {
    await Promise.resolve();
    const manifest = this.describe();
    if (this.disposed) {
      return Object.freeze({
        connector_id: this.extensionId,
        state: "disconnected",
        runtime_installed: false,
        authenticated: false,
        model_ready: false,
        device_online: false,
        os_sandbox_enforced: false,
        permission_boundary_note: "连接器实例已销毁，不可继续发起调用",
        adapter_version: "0.1.0",
        runtime_version: "vendor-openapi-v1",
        observed_at: new Date().toISOString(),
      });
    }

    if (this.qualificationState === "pending_qualification") {
      return Object.freeze({
        connector_id: this.extensionId,
        state: "qualification_unsupported",
        runtime_installed: false,
        authenticated: false,
        model_ready: false,
        device_online: !manifest.requires_desktop_online || this.desktopDeviceOnline,
        os_sandbox_enforced: false,
        permission_boundary_note: "待取得厂商官方合作应用资格与有效 OAuth Scopes",
        adapter_version: "0.1.0",
        runtime_version: "vendor-openapi-v1",
        observed_at: new Date().toISOString(),
      });
    }

    if (
      this.qualificationState === "revoked" ||
      this.reauthRequired ||
      this.accessToken.length === 0
    ) {
      return Object.freeze({
        connector_id: this.extensionId,
        state: "reauth_required",
        runtime_installed: false,
        authenticated: false,
        model_ready: false,
        device_online: !manifest.requires_desktop_online || this.desktopDeviceOnline,
        os_sandbox_enforced: false,
        permission_boundary_note: "云端令牌已过期或已撤销，需重新完成官方 OAuth 授权",
        adapter_version: "0.1.0",
        runtime_version: "vendor-openapi-v1",
        observed_at: new Date().toISOString(),
      });
    }

    if (manifest.requires_desktop_online && !this.desktopDeviceOnline) {
      return Object.freeze({
        connector_id: this.extensionId,
        state: "device_offline",
        runtime_installed: false,
        authenticated: true,
        model_ready: true,
        device_online: false,
        os_sandbox_enforced: false,
        permission_boundary_note: "桌面远控目标设备当前离线",
        adapter_version: "0.1.0",
        runtime_version: "vendor-openapi-v1",
        observed_at: new Date().toISOString(),
      });
    }

    return Object.freeze({
      connector_id: this.extensionId,
      state: "available",
      // Cloud connectors never fake a local CLI installation (AT-22)
      runtime_installed: false,
      authenticated: true,
      model_ready: true,
      device_online: true,
      os_sandbox_enforced: false,
      permission_boundary_note: "纯云端受控 Worker 执行，无需安装本地 Runner；不向外部公开私有令牌",
      adapter_version: "0.1.0",
      runtime_version: "vendor-openapi-v1",
      observed_at: new Date().toISOString(),
    });
  }

  async prepareConnection(): Promise<PrepareConnectionPlan> {
    await Promise.resolve();
    return Object.freeze({
      connector_id: this.extensionId,
      steps: Object.freeze([
        "1. 校验部署实例厂商应用资格与 OAuth Scopes",
        "2. 完成厂商官方 OAuth 授权（无需安装本机 Runner）",
        "3. 执行最小无副作用云端验证任务",
      ]),
      requires_user_action_in_vendor_app: true,
      oauth_authorize_url: `https://auth.vendor.example/oauth2/authorize?connector=${this.extensionId}`,
    });
  }

  private async callWithTokenRefresh<T>(
    op: (token: string) => Promise<T>,
  ): Promise<T> {
    this.assertOperationalAndNotRevoked();
    const initialGeneration = this.authorizationGeneration;

    try {
      const result = await op(this.accessToken);
      this.assertOperationalAndNotRevoked();
      return result;
    } catch (err) {
      this.assertOperationalAndNotRevoked();
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("401") || msg.includes("TOKEN_EXPIRED")) {
        if (this.upstream.refreshAccessToken) {
          this.assertOperationalAndNotRevoked();
          const refreshed = await this.upstream.refreshAccessToken();
          // Re-check revocation and authorization generation AFTER async token refresh
          // so an in-flight refresh NEVER restores credentials after revokeAuthorization()!
          this.assertOperationalAndNotRevoked();
          if (this.authorizationGeneration !== initialGeneration) {
            throw new BotCampApiError(
              API_ERROR_CODES.CONNECTOR_NOT_VERIFIED,
              403,
              `Connector "${this.extensionId}" authorization changed during token refresh.`,
            );
          }
          if (refreshed && refreshed.length > 0) {
            this.accessToken = refreshed;
            this.reauthRequired = false;
            const retried = await op(this.accessToken);
            this.assertOperationalAndNotRevoked();
            return retried;
          }
        }
        this.reauthRequired = true;
        throw new BotCampApiError(
          API_ERROR_CODES.UNAUTHORIZED,
          401,
          `Connector "${this.extensionId}" token expired and requires re-authorization.`,
        );
      }
      throw err;
    }
  }

  async openExecution(req: OpenExecutionRequest): Promise<ExecutionHandle> {
    this.assertOperationalAndNotRevoked();
    this.pruneTerminalExecutions();
    const manifest = this.describe();
    assertAdapterCapability(manifest, "new_session", {
      allowSimulation: req.allow_simulation ?? false,
    });

    if (manifest.requires_desktop_online && !this.desktopDeviceOnline) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        `Desktop target device for "${this.extensionId}" is offline.`,
      );
    }

    const executionId = `dom_exec_${randomUUID()}`;
    const epochId = `dom_epoch_${randomUUID()}`;
    const nowMs = this.nowFn();

    try {
      const created = await this.callWithTokenRefresh((token) =>
        this.upstream.createTask({
          idempotencyKey: req.idempotency_key,
          accessToken: token,
        }),
      );

      const initialState: AuthoritativeTaskState =
        created.status === "completed"
          ? "delivered"
          : created.status === "failed"
            ? "failed"
            : created.status === "cancelled" || created.status === "stopped"
              ? "stopped"
              : "running";

      const handle: ExecutionHandle = Object.freeze({
        execution_id: executionId,
        task_id: req.task_id,
        attempt_id: req.attempt_id,
        execution_generation: req.execution_generation,
        native_session_id: created.remote_task_id,
        session_epoch_id: epochId,
        state: initialState,
      });

      this.executions.set(executionId, {
        handle,
        idempotencyKey: req.idempotency_key,
        remoteTaskId: created.remote_task_id,
        timedOutDuringCreate: false,
        stopRequested: false,
        localSeq: 0,
        lastAccessedAtMs: nowMs,
        terminalAtMs: isTerminalAuthoritativeState(initialState) ? nowMs : null,
      });
      this.pruneTerminalExecutions(nowMs);
      return handle;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("TIMEOUT") || msg.includes("504")) {
        // Enter reconciling / outcome_unknown instead of blindly retrying create! (AT-23)
        const pendingHandle: ExecutionHandle = Object.freeze({
          execution_id: executionId,
          task_id: req.task_id,
          attempt_id: req.attempt_id,
          execution_generation: req.execution_generation,
          native_session_id: `unknown_pending_${req.idempotency_key}`,
          session_epoch_id: epochId,
          state: "outcome_unknown",
        });
        this.executions.set(executionId, {
          handle: pendingHandle,
          idempotencyKey: req.idempotency_key,
          remoteTaskId: null,
          timedOutDuringCreate: true,
          stopRequested: false,
          localSeq: 0,
          lastAccessedAtMs: nowMs,
          terminalAtMs: null,
        });
        return pendingHandle;
      }
      throw err;
    }
  }

  async deliverInput(executionId: string, _inputText: string): Promise<void> {
    this.assertOperationalAndNotRevoked();
    this.pruneTerminalExecutions();
    const record = this.executions.get(executionId);
    if (!record) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Execution "${executionId}" not found.`,
      );
    }
    this.touchExecution(executionId, record);
    await Promise.resolve();
  }

  async invoke(executionId: string, inputText: string): Promise<void> {
    await this.deliverInput(executionId, inputText);
  }

  async observeEvents(
    executionId: string,
  ): Promise<readonly ExecutionObservationEvent[]> {
    this.assertOperationalAndNotRevoked();
    this.pruneTerminalExecutions();
    const record = this.executions.get(executionId);
    if (!record) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Execution "${executionId}" not found.`,
      );
    }

    const queried = await this.callWithTokenRefresh((token) =>
      this.upstream.queryTaskByIdempotencyKey({
        idempotencyKey: record.idempotencyKey,
        accessToken: token,
      }),
    );

    if (!queried) {
      this.touchExecution(executionId, record);
      return [];
    }

    record.timedOutDuringCreate = false;
    record.localSeq += 1;

    let eventKind: ExecutionObservationEvent["kind"];
    let nextState: AuthoritativeTaskState;
    if (queried.status === "completed") {
      eventKind = "completed";
      nextState = "delivered";
    } else if (queried.status === "failed") {
      eventKind = "failed";
      nextState = "failed";
    } else if (queried.status === "cancelled" || queried.status === "stopped") {
      eventKind = "stopped";
      nextState = "stopped";
    } else {
      eventKind = "progress";
      nextState = record.stopRequested ? "stop_requested" : "running";
    }

    this.updateExecutionState(
      executionId,
      record,
      nextState,
      queried.remote_task_id,
    );

    // Coarse polling snapshot: explicitly marked `is_coarse_snapshot: true` so UI never fakes granular tool logs (AT-28)
    return Object.freeze([
      Object.freeze({
        session_epoch_id: record.handle.session_epoch_id,
        local_seq: record.localSeq,
        kind: eventKind,
        summary: queried.summary,
        is_coarse_snapshot: true,
        occurred_at: new Date().toISOString(),
      }),
    ]);
  }

  async reconcileExecution(
    executionId: string,
    explicitIdempotencyKey?: string,
  ): Promise<ReconciliationOutcome> {
    this.assertOperationalAndNotRevoked();
    this.pruneTerminalExecutions();
    const record = this.executions.get(executionId);
    const keyToLookup = explicitIdempotencyKey ?? record?.idempotencyKey ?? "";
    const now = new Date().toISOString();

    if (!keyToLookup) {
      return Object.freeze({
        state: "outcome_unknown",
        remote_task_id: null,
        reason: "Missing idempotency key for upstream task reconciliation.",
        verified_at: now,
      });
    }

    const found = await this.callWithTokenRefresh((token) =>
      this.upstream.queryTaskByIdempotencyKey({
        idempotencyKey: keyToLookup,
        accessToken: token,
      }),
    );

    if (!found) {
      if (record) {
        this.touchExecution(executionId, record);
      }
      return Object.freeze({
        state: "outcome_unknown",
        remote_task_id: null,
        reason: "Upstream returned no matching record yet; blind retry remains blocked until confirmed uncreated.",
        verified_at: now,
      });
    }

    const mappedState: ReconciliationOutcome["state"] =
      found.status === "completed"
        ? "delivered"
        : found.status === "failed"
          ? "failed"
          : found.status === "cancelled" || found.status === "stopped"
            ? "stopped"
            : "running";

    if (record) {
      record.timedOutDuringCreate = false;
      const nextHandleState: AuthoritativeTaskState =
        mappedState === "running" && record.stopRequested
          ? "stop_requested"
          : mappedState;
      this.updateExecutionState(
        executionId,
        record,
        nextHandleState,
        found.remote_task_id,
      );
    }

    return Object.freeze({
      state: mappedState,
      remote_task_id: found.remote_task_id,
      reason:
        "Attached to existing upstream task via idempotency query without creating duplicate execution.",
      verified_at: now,
    });
  }

  async requestStop(executionId: string): Promise<StopRequestOutcome> {
    this.assertOperationalAndNotRevoked();
    this.pruneTerminalExecutions();
    assertAdapterCapability(this.describe(), "stop", { allowSimulation: true });
    const record = this.executions.get(executionId);
    if (!record) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Execution "${executionId}" not found.`,
      );
    }

    if (record.handle.state === "stopped") {
      this.touchExecution(executionId, record);
      return Object.freeze({
        accepted_by_adapter: true,
        confirmed_stopped_remotely: true,
        resulting_state: "stopped",
        limitation_note: null,
      });
    }

    const cancelFn = this.upstream.cancelTask ?? this.upstream.stopTask;
    if (!cancelFn) {
      this.touchExecution(executionId, record);
      return Object.freeze({
        accepted_by_adapter: false,
        confirmed_stopped_remotely: false,
        resulting_state: "stop_requested",
        limitation_note:
          "当前上游厂商传输通道未实现远端取消接口（cancelTask），未向远端提交取消请求。",
      });
    }

    const cancelRes = await this.callWithTokenRefresh((token) =>
      cancelFn.call(this.upstream, {
        remoteTaskId: record.remoteTaskId,
        idempotencyKey: record.idempotencyKey,
        accessToken: token,
      }),
    );

    if (
      cancelRes === false ||
      (typeof cancelRes === "object" &&
        cancelRes !== null &&
        "accepted" in cancelRes &&
        cancelRes.accepted === false)
    ) {
      this.touchExecution(executionId, record);
      return Object.freeze({
        accepted_by_adapter: false,
        confirmed_stopped_remotely: false,
        resulting_state: "stop_requested",
        limitation_note: "上游厂商未受理本次取消请求。",
      });
    }

    const confirmedStopped =
      typeof cancelRes === "object" &&
      cancelRes !== null &&
      (("confirmed_stopped" in cancelRes &&
        cancelRes.confirmed_stopped === true) ||
        ("status" in cancelRes &&
          (cancelRes.status === "cancelled" || cancelRes.status === "stopped")));

    record.stopRequested = true;
    if (confirmedStopped) {
      this.updateExecutionState(executionId, record, "stopped");
      return Object.freeze({
        accepted_by_adapter: true,
        confirmed_stopped_remotely: true,
        resulting_state: "stopped",
        limitation_note: null,
      });
    }

    this.updateExecutionState(executionId, record, "stop_requested");
    return Object.freeze({
      accepted_by_adapter: true,
      confirmed_stopped_remotely: false,
      resulting_state: "stop_requested",
      limitation_note:
        "已向云端厂商提交取消请求，平台已阻断新受控动作，等待远端终态确认。",
    });
  }

  async resume(_executionId: string): Promise<ExecutionHandle> {
    this.assertOperationalAndNotRevoked();
    await Promise.resolve();
    assertAdapterCapability(this.describe(), "resume_session", {
      allowSimulation: true,
    });
    throw new BotCampApiError(
      API_ERROR_CODES.CAPABILITY_NOT_SUPPORTED,
      400,
      "Resume session unsupported.",
    );
  }

  async answerUserQuestion(): Promise<void> {
    this.assertOperationalAndNotRevoked();
    await Promise.resolve();
    assertAdapterCapability(this.describe(), "user_question", {
      allowSimulation: true,
    });
  }

  async answerNativeApproval(): Promise<void> {
    this.assertOperationalAndNotRevoked();
    await Promise.resolve();
    assertAdapterCapability(this.describe(), "native_approval", {
      allowSimulation: true,
    });
  }
}
