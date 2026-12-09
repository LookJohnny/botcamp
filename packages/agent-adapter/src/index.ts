import {
  API_ERROR_CODES,
  BUILTIN_DEFAULT_AVATARS,
  BotCampApiError,
  definePackageBoundary,
  isCapabilityActionable,
  validatePermissionProfileForConnector,
  type AgentDutyVersionRecord,
  type AgentProfile,
  type AuthoritativeTaskState,
  type CapabilityKey,
  type ConnectorCapabilityManifest,
  type ExecutionPermissionProfile,
} from "@botcamp/contracts";

export const AGENT_ADAPTER_PACKAGE = definePackageBoundary({
  name: "@botcamp/agent-adapter",
  layer: "package",
  runtimeTarget: "node",
  contractLifecycle: "frozen",
  responsibility:
    "Platform 11-method AgentAdapter contract, four-level capability evidence enforcement, SetupSession two-stage onboarding wizard, and diagnostic redaction.",
});

export type ConnectionHealthState =
  | "disconnected"
  | "checking"
  | "available"
  | "needs_login"
  | "reauth_required"
  | "device_offline"
  | "paused_locally"
  | "qualification_unsupported";

export interface ConnectionInspection {
  readonly connector_id: string;
  readonly state: ConnectionHealthState;
  readonly runtime_installed: boolean;
  readonly authenticated: boolean;
  readonly model_ready: boolean;
  readonly device_online: boolean;
  readonly os_sandbox_enforced: boolean;
  readonly permission_boundary_note: string;
  readonly adapter_version: string;
  readonly runtime_version: string;
  readonly observed_at: string;
}

export interface PrepareConnectionPlan {
  readonly connector_id: string;
  readonly steps: readonly string[];
  readonly requires_user_action_in_vendor_app: boolean;
  readonly oauth_authorize_url: string | null;
}

export interface OpenExecutionRequest {
  readonly task_id: string;
  readonly attempt_id: string;
  readonly execution_generation: number;
  readonly session_mode: "new" | "resume" | "fork";
  readonly resume_native_session_id?: string;
  readonly cwd?: string;
  readonly permission_profile?: ExecutionPermissionProfile;
  readonly managed_workspace_root?: string;
  readonly source_project_dir?: string;
  readonly idempotency_key: string;
  readonly allow_simulation?: boolean;
}

export interface ExecutionHandle {
  readonly execution_id: string;
  readonly task_id: string;
  readonly attempt_id: string;
  readonly execution_generation: number;
  readonly native_session_id: string;
  readonly session_epoch_id: string;
  readonly permission_profile?: ExecutionPermissionProfile;
  readonly effective_cwd?: string;
  readonly state: AuthoritativeTaskState;
}

export interface ExecutionObservationEvent {
  readonly session_epoch_id: string;
  readonly local_seq: number;
  readonly kind:
    | "started"
    | "progress"
    | "checkpoint_passed"
    | "user_question"
    | "native_approval_requested"
    | "artifact_emitted"
    | "completed"
    | "failed";
  readonly summary: string;
  readonly is_coarse_snapshot: boolean;
  readonly occurred_at: string;
}

export interface ArtifactObservation {
  readonly native_ref: string;
  readonly suggested_filename: string;
  readonly content_sha256: string;
  readonly byte_length: number;
  readonly requires_authenticated_import: true;
}

export interface UsageObservation {
  readonly accuracy: "measured" | "estimated" | "unknown";
  readonly input_tokens: number | null;
  readonly output_tokens: number | null;
  readonly billing_bearer: "user_subscription" | "org_account" | "platform_quota" | "unknown";
}

export interface ReconciliationOutcome {
  readonly state:
    | "running"
    | "delivered"
    | "failed"
    | "stopped"
    | "outcome_unknown";
  readonly remote_task_id: string | null;
  readonly reason: string;
  readonly verified_at: string;
}

export interface StopRequestOutcome {
  readonly accepted_by_adapter: boolean;
  readonly confirmed_stopped_remotely: boolean;
  readonly resulting_state: "stop_requested" | "stopped";
  readonly limitation_note: string | null;
}

/**
 * Unified 11-method BotCamp AgentAdapter Contract (Chapter 9 & G0-05).
 */
export interface AgentAdapter {
  describe(): ConnectorCapabilityManifest;
  inspectConnection(): Promise<ConnectionInspection>;
  prepareConnection(): Promise<PrepareConnectionPlan>;
  openExecution(req: OpenExecutionRequest): Promise<ExecutionHandle>;
  deliverInput(executionId: string, inputText: string): Promise<void>;
  observeEvents(
    executionId: string,
  ): Promise<readonly ExecutionObservationEvent[]>;
  reconcileExecution(
    executionId: string,
    idempotencyKey?: string,
  ): Promise<ReconciliationOutcome>;
  requestStop(executionId: string): Promise<StopRequestOutcome>;
  resume(executionId: string): Promise<ExecutionHandle>;
  answerUserQuestion(
    executionId: string,
    questionId: string,
    answer: string,
  ): Promise<void>;
  answerNativeApproval(
    executionId: string,
    approvalId: string,
    decision: "approve" | "deny",
  ): Promise<void>;
}

/**
 * Enforces capability support + qualification state before executing any adapter operation.
 * Forbids empty no-op implementations pretending unsupported features succeeded.
 */
export function assertAdapterCapability(
  manifest: ConnectorCapabilityManifest,
  capability: CapabilityKey,
  options?: { readonly allowSimulation?: boolean },
): void {
  if (manifest.qualification_state === "pending_qualification") {
    throw new BotCampApiError(
      API_ERROR_CODES.CONNECTOR_NOT_VERIFIED,
      403,
      `Connector "${manifest.connector_id}" is pending vendor qualification and cannot open live executions.`,
    );
  }
  if (manifest.qualification_state === "revoked") {
    throw new BotCampApiError(
      API_ERROR_CODES.CONNECTOR_NOT_VERIFIED,
      403,
      `Connector "${manifest.connector_id}" authorization has been revoked.`,
    );
  }
  if (!isCapabilityActionable(manifest, capability, options)) {
    throw new BotCampApiError(
      API_ERROR_CODES.CAPABILITY_NOT_SUPPORTED,
      400,
      `Connector "${manifest.connector_id}" does not support actionable capability "${capability}".`,
    );
  }
}

/**
 * Scrubs API keys, Bearer tokens, OAuth refresh tokens, cookies, and PEM blocks
 * from logs and user-copyable diagnostic reports (`AT-03`, `AT-20`).
 */
export function redactSensitiveDiagnostics(rawText: string): string {
  return rawText
    .replace(
      /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
      "$1[REDACTED_TOKEN]",
    )
    .replace(
      /\b(sk-[A-Za-z0-9_-]{8,}|rk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|xox[baprs]-[A-Za-z0-9-]{8,})\b/g,
      "[REDACTED_API_KEY]",
    )
    .replace(
      /((?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|cookie)\s*[:=]\s*["']?)([^"'\s,&;}]+)/gi,
      "$1[REDACTED_SECRET]",
    )
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
      "[REDACTED_PRIVATE_KEY]",
    );
}

export type SetupCheckKey =
  | "runtime_location"
  | "native_identity"
  | "model_and_billing"
  | "resource_scope"
  | "minimal_task";

export interface SetupCheckRecord {
  readonly key: SetupCheckKey;
  readonly passed: boolean;
  readonly summary: string;
  readonly adapter_version: string;
  readonly runtime_version: string;
  readonly observed_at: string;
  readonly last_verified_at: string | null;
}

export interface SetupSessionSnapshot {
  readonly setup_session_id: string;
  readonly owner_principal_id: string;
  readonly active_device_id: string | null;
  readonly mode_Choice: "connect_agent" | "browse_content_first" | "setup_later";
  readonly header_badge: "设置向导" | "Agent 助手可用";
  readonly assistant_stage: "deterministic_wizard" | "conversational_agent_ready";
  readonly registered_bot_id: string | null;
  readonly checks: Readonly<Record<SetupCheckKey, SetupCheckRecord>>;
}

/**
 * Two-Stage Lantern Guide SetupSession State Machine (Chapter 4, G2-03, AT-01, AT-03):
 * - Stage 1 (`deterministic_wizard` / "设置向导"): never fabricates AI chat replies.
 * - "I logged in" (`reprobeCheck`) only runs the real probe function — never marks passed on click alone.
 * - Changing `deviceId` invalidates device-bound checks (`runtime_location`, `native_identity`, `minimal_task`).
 * - Transitions to `conversational_agent_ready` ("Agent 助手可用") ONLY after all 5 checks pass and a Bot is created.
 */
export class SetupSessionMachine {
  private readonly setupSessionId: string;
  private readonly ownerPrincipalId: string;
  private activeDeviceId: string | null;
  private modeChoice: SetupSessionSnapshot["mode_Choice"] = "connect_agent";
  private registeredBotId: string | null = null;
  private readonly checks = new Map<SetupCheckKey, SetupCheckRecord>();

  constructor(params: {
    readonly setup_session_id: string;
    readonly owner_principal_id: string;
    readonly initial_device_id: string | null;
  }) {
    this.setupSessionId = params.setup_session_id;
    this.ownerPrincipalId = params.owner_principal_id;
    this.activeDeviceId = params.initial_device_id;

    const initialKeys: readonly SetupCheckKey[] = [
      "runtime_location",
      "native_identity",
      "model_and_billing",
      "resource_scope",
      "minimal_task",
    ];
    for (const key of initialKeys) {
      this.checks.set(key, {
        key,
        passed: false,
        summary: "尚未检查",
        adapter_version: "0.1.0",
        runtime_version: "unknown",
        observed_at: new Date().toISOString(),
        last_verified_at: null,
      });
    }
  }

  chooseEntryPath(
    choice: "connect_agent" | "browse_content_first" | "setup_later",
  ): SetupSessionSnapshot {
    this.modeChoice = choice;
    return this.snapshot();
  }

  handleUserPromptInWizard(promptText: string): {
    readonly is_ai_generated: false;
    readonly badge: "设置向导" | "Agent 助手可用";
    readonly deterministic_guidance: string;
  } {
    // Rejects any attempt to paste credentials into chat
    if (/sk-[A-Za-z0-9_-]{8,}|password\s*[:=]/i.test(promptText)) {
      return Object.freeze({
        is_ai_generated: false,
        badge: this.snapshot().header_badge,
        deterministic_guidance:
          "安全提示：设置向导不接收聊天框内的密码或密钥，请回到原产品官方客户端登录。",
      });
    }

    const missing = [...this.checks.values()]
      .filter((c) => !c.passed)
      .map((c) => c.key);

    return Object.freeze({
      is_ai_generated: false,
      badge: this.snapshot().header_badge,
      deterministic_guidance:
        missing.length > 0
          ? `当前为确定性设置向导（未调用大模型）。待完成检查项：${missing.join(", ")}。`
          : "全部前置检查已通过，可继续使用。",
    });
  }

  async reprobeCheck(
    key: SetupCheckKey,
    probe: () => Promise<{
      readonly passed: boolean;
      readonly summary: string;
      readonly adapter_version: string;
      readonly runtime_version: string;
    }>,
  ): Promise<SetupCheckRecord> {
    const res = await probe();
    const now = new Date().toISOString();
    const updated: SetupCheckRecord = Object.freeze({
      key,
      passed: res.passed,
      summary: redactSensitiveDiagnostics(res.summary),
      adapter_version: res.adapter_version,
      runtime_version: res.runtime_version,
      observed_at: now,
      last_verified_at: res.passed ? now : null,
    });
    this.checks.set(key, updated);
    return updated;
  }

  switchDevice(newDeviceId: string): SetupSessionSnapshot {
    if (this.activeDeviceId !== newDeviceId) {
      this.activeDeviceId = newDeviceId;
      this.registeredBotId = null;
      const invalidatedKeys: readonly SetupCheckKey[] = [
        "runtime_location",
        "native_identity",
        "minimal_task",
      ];
      const now = new Date().toISOString();
      for (const key of invalidatedKeys) {
        const prev = this.checks.get(key);
        if (prev) {
          this.checks.set(key, {
            ...prev,
            passed: false,
            summary: "已更换设备，需在当前设备重新验证",
            observed_at: now,
            last_verified_at: null,
          });
        }
      }
    }
    return this.snapshot();
  }

  completeFirstBotRegistration(botId: string): SetupSessionSnapshot {
    for (const check of this.checks.values()) {
      if (!check.passed) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          400,
          `Cannot mark Agent Assistant Ready before check "${check.key}" passes.`,
        );
      }
    }
    this.registeredBotId = botId;
    return this.snapshot();
  }

  exportDiagnosticReport(extraLogs = ""): string {
    const snap = this.snapshot();
    const lines = [
      `setup_session_id=${snap.setup_session_id}`,
      `badge=${snap.header_badge}`,
      `device_id=${snap.active_device_id ?? "none"}`,
      ...Object.values(snap.checks).map(
        (c) => `${c.key}: passed=${String(c.passed)} (${c.summary})`,
      ),
    ];
    if (extraLogs.length > 0) {
      lines.push(`logs: ${redactSensitiveDiagnostics(extraLogs)}`);
    }
    return redactSensitiveDiagnostics(lines.join("\n"));
  }

  snapshot(): SetupSessionSnapshot {
    const allPassed = [...this.checks.values()].every((c) => c.passed);
    const ready = allPassed && this.registeredBotId !== null;

    const recordMap = {} as Record<SetupCheckKey, SetupCheckRecord>;
    for (const [k, v] of this.checks.entries()) {
      recordMap[k] = v;
    }

    return Object.freeze({
      setup_session_id: this.setupSessionId,
      owner_principal_id: this.ownerPrincipalId,
      active_device_id: this.activeDeviceId,
      mode_Choice: this.modeChoice,
      header_badge: ready ? "Agent 助手可用" : "设置向导",
      assistant_stage: ready
        ? "conversational_agent_ready"
        : "deterministic_wizard",
      registered_bot_id: this.registeredBotId,
      checks: Object.freeze(recordMap),
    });
  }
}

/**
 * Lean v0.7 AgentProfile & Versioned Duty Registry (PRD v0.7 Chapters 5, 9.5, 17.1; AT-26, AT-31, AT-32):
 * - Replaces heavy gamified character/class/ceremony creation on the core P0 path.
 * - Uses static built-in avatar defaults when unspecified (zero external image-generation dependency).
 * - Renaming or changing avatar does NOT increment `duty_version`, alter grants, or disturb active tasks.
 * - Updating duty summary increments `duty_version` and records an immutable version snapshot for future tasks.
 * - Switching underlying connector validates requested permission profile and resets `connection_verified = false`.
 */
export class AgentProfileRegistry {
  private readonly profiles = new Map<string, AgentProfile>();
  private readonly dutyVersions = new Map<string, AgentDutyVersionRecord[]>();

  registerAgentProfile(params: {
    readonly agent_id: string;
    readonly owner_principal_id: string;
    readonly resource_domain_id: string;
    readonly display_name: string;
    readonly avatar_ref?: string;
    readonly duty_summary: string;
    readonly connector_id: string;
    readonly connector_manifest?: ConnectorCapabilityManifest;
    readonly default_permission_profile?: ExecutionPermissionProfile;
    readonly connection_verified?: boolean;
    readonly allow_simulation?: boolean;
    readonly now_iso?: string;
  }): AgentProfile {
    const existing = this.profiles.get(params.agent_id);
    if (existing) {
      return existing;
    }

    const displayName = params.display_name.trim();
    const dutySummary = params.duty_summary.trim();
    if (displayName.length === 0 || dutySummary.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Agent display_name and duty_summary must be non-empty.",
      );
    }

    const profileChoice: ExecutionPermissionProfile =
      params.default_permission_profile ?? "managed_workspace";

    if (params.connector_manifest) {
      validatePermissionProfileForConnector(
        params.connector_manifest,
        profileChoice,
        params.allow_simulation !== undefined
          ? { allowSimulation: params.allow_simulation }
          : undefined,
      );
    }

    const now = params.now_iso ?? new Date().toISOString();
    const avatarRef =
      params.avatar_ref && params.avatar_ref.trim().length > 0
        ? params.avatar_ref.trim()
        : BUILTIN_DEFAULT_AVATARS[0];

    const profile: AgentProfile = Object.freeze({
      agent_id: params.agent_id,
      owner_principal_id: params.owner_principal_id,
      resource_domain_id: params.resource_domain_id,
      display_name: displayName,
      avatar_ref: avatarRef,
      duty_version: 1,
      duty_summary: dutySummary,
      connector_id: params.connector_id,
      default_permission_profile: profileChoice,
      connection_verified: params.connection_verified ?? false,
      updated_at: now,
    });

    const v1: AgentDutyVersionRecord = Object.freeze({
      agent_id: params.agent_id,
      duty_version: 1,
      duty_summary: dutySummary,
      created_by_principal_id: params.owner_principal_id,
      created_at: now,
    });

    this.profiles.set(params.agent_id, profile);
    this.dutyVersions.set(params.agent_id, [v1]);
    return profile;
  }

  getProfile(agentId: string): AgentProfile {
    const found = this.profiles.get(agentId);
    if (!found) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `AgentProfile "${agentId}" not found.`,
      );
    }
    return found;
  }

  getDutyVersion(agentId: string, dutyVersion: number): AgentDutyVersionRecord {
    const list = this.dutyVersions.get(agentId) ?? [];
    const found = list.find((item) => item.duty_version === dutyVersion);
    if (!found) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Duty version ${String(dutyVersion)} for agent "${agentId}" not found.`,
      );
    }
    return found;
  }

  updateAppearance(params: {
    readonly agent_id: string;
    readonly display_name?: string;
    readonly avatar_ref?: string;
    readonly now_iso?: string;
  }): AgentProfile {
    const current = this.getProfile(params.agent_id);
    const nextName =
      params.display_name !== undefined
        ? params.display_name.trim()
        : current.display_name;
    const nextAvatar =
      params.avatar_ref !== undefined
        ? params.avatar_ref.trim()
        : current.avatar_ref;

    if (nextName.length === 0 || nextAvatar.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Updated display_name and avatar_ref cannot be empty.",
      );
    }

    const updated: AgentProfile = Object.freeze({
      ...current,
      display_name: nextName,
      avatar_ref: nextAvatar,
      updated_at: params.now_iso ?? new Date().toISOString(),
    });
    this.profiles.set(params.agent_id, updated);
    return updated;
  }

  updateDuty(params: {
    readonly agent_id: string;
    readonly actor_principal_id: string;
    readonly duty_summary: string;
    readonly now_iso?: string;
  }): AgentProfile {
    const current = this.getProfile(params.agent_id);
    const trimmed = params.duty_summary.trim();
    if (trimmed.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Updated duty_summary cannot be empty.",
      );
    }
    if (trimmed === current.duty_summary) {
      return current;
    }

    const now = params.now_iso ?? new Date().toISOString();
    const nextVersion = current.duty_version + 1;
    const versionRecord: AgentDutyVersionRecord = Object.freeze({
      agent_id: current.agent_id,
      duty_version: nextVersion,
      duty_summary: trimmed,
      created_by_principal_id: params.actor_principal_id,
      created_at: now,
    });

    const history = this.dutyVersions.get(current.agent_id) ?? [];
    history.push(versionRecord);
    this.dutyVersions.set(current.agent_id, history);

    const updated: AgentProfile = Object.freeze({
      ...current,
      duty_version: nextVersion,
      duty_summary: trimmed,
      updated_at: now,
    });
    this.profiles.set(current.agent_id, updated);
    return updated;
  }

  switchConnector(params: {
    readonly agent_id: string;
    readonly new_connector_id: string;
    readonly connector_manifest: ConnectorCapabilityManifest;
    readonly default_permission_profile?: ExecutionPermissionProfile;
    readonly allow_simulation?: boolean;
    readonly now_iso?: string;
  }): AgentProfile {
    const current = this.getProfile(params.agent_id);
    const nextProfile =
      params.default_permission_profile ?? current.default_permission_profile;

    validatePermissionProfileForConnector(
      params.connector_manifest,
      nextProfile,
      params.allow_simulation !== undefined
        ? { allowSimulation: params.allow_simulation }
        : undefined,
    );

    const updated: AgentProfile = Object.freeze({
      ...current,
      connector_id: params.new_connector_id,
      default_permission_profile: nextProfile,
      // Switching execution connector always invalidates prior verification until re-checked (AT-32)
      connection_verified: false,
      updated_at: params.now_iso ?? new Date().toISOString(),
    });
    this.profiles.set(current.agent_id, updated);
    return updated;
  }

  markConnectionVerified(agentId: string, verified: boolean): AgentProfile {
    const current = this.getProfile(agentId);
    const updated: AgentProfile = Object.freeze({
      ...current,
      connection_verified: verified,
      updated_at: new Date().toISOString(),
    });
    this.profiles.set(agentId, updated);
    return updated;
  }

  listProfiles(): readonly AgentProfile[] {
    return Object.freeze([...this.profiles.values()]);
  }
}
