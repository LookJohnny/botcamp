import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  API_ERROR_CODES,
  BotCampApiError,
  type A2AHandoffProposalView,
  type A2AHandoffScope,
  type A2APermissionProfile,
  type A2APolicyDecisionKind,
  type A2APolicyDecisionView,
  type DecideHandoffProposalInput,
  type ReverseMcpToolCallInput,
  type ReverseMcpToolCallResult,
  type ReverseMcpToolName,
  type SubmitHandoffProposalInput,
} from "@botcamp/contracts";
import type { A2ACryptoAndPassportService } from "./a2a-crypto.js";
import type { A2ADagAndTraceService } from "./a2a-dag.js";
import {
  PERMISSION_PROFILE_RANK,
  canonicalJson,
  computeScopeSha256,
  isPathCoveredByParentScope,
  isProtectedSensitivePath,
  isValidPersistedHandoffScope,
  normalizeAllowedPathEntry,
  safeJsonParse,
  scrubOutboundA2AText,
  sha256Hex,
  type A2AActorRow,
  type A2AStoreHost,
} from "./a2a-schema.js";
import type { A2AWireAndCardsService } from "./a2a-wire-cards.js";

export interface ReverseMcpToolDescriptor {
  readonly name: ReverseMcpToolName;
  readonly description: string;
  readonly requiredPermissionProfile: A2APermissionProfile;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

interface HandoffProposalRow {
  readonly proposal_id: string;
  readonly trace_id: string;
  readonly task_id: string;
  readonly source_bot_id: string;
  readonly source_bot_handle: string;
  readonly source_bot_display_name: string;
  readonly target_bot_id: string;
  readonly target_bot_handle: string;
  readonly target_bot_display_name: string;
  readonly owner_actor_id: string;
  readonly pinned_version_id: string | null;
  readonly pinned_sha256: string | null;
  readonly goal_summary: string;
  readonly requested_scope_json: string;
  readonly proposal_sha256: string;
  readonly idempotency_key: string;
  readonly status:
    | "auto_dispatched"
    | "awaiting_human_approval"
    | "human_approved_dispatched"
    | "rejected"
    | "denied_by_policy";
  readonly policy_decision_json: string;
  readonly initial_policy_decision_json?: string | null;
  readonly dispatched_handoff_id: string | null;
  readonly dispatched_dag_node_id: string | null;
  readonly decision_note: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface PreauthRow {
  readonly preauthorization_id: string;
  readonly owner_actor_id: string;
  readonly source_bot_handle: string | null;
  readonly target_bot_handle: string;
  readonly allowed_paths_json: string;
  readonly max_tokens: number;
  readonly enabled: number;
}

const REVERSE_MCP_TOOL_CATALOG: readonly ReverseMcpToolDescriptor[] = Object.freeze([
  Object.freeze({
    name: "context.read" as const,
    description:
      "Read task-scoped sanitized goal, summary, and upstream DAG predecessor outputs for the bound task.",
    requiredPermissionProfile: "read_only_probe" as const,
    inputSchema: Object.freeze({
      type: "object",
      properties: {
        task_id: { type: "string" },
      },
    }),
  }),
  Object.freeze({
    name: "artifact.read" as const,
    description:
      "Read workspace deliverable artifacts within the allowed_paths scope of the bound task.",
    requiredPermissionProfile: "read_only_probe" as const,
    inputSchema: Object.freeze({
      type: "object",
      properties: {
        task_id: { type: "string" },
        filename: { type: "string" },
        revision: { type: "integer" },
      },
    }),
  }),
  Object.freeze({
    name: "agent.discover" as const,
    description:
      "Search the semantic A2A Agent Card directory by keyword, skill_id, tag, online SLA, or permission_profile.",
    requiredPermissionProfile: "read_only_probe" as const,
    inputSchema: Object.freeze({
      type: "object",
      properties: {
        q: { type: "string" },
        skill_id: { type: "string" },
        tag: { type: "string" },
        online_only: { type: "boolean" },
        permission_profile: {
          type: "string",
          enum: [
            "read_only_probe",
            "review_comment_only",
            "managed_workspace",
            "external_side_effect",
          ],
        },
      },
    }),
  }),
  Object.freeze({
    name: "handoff.propose" as const,
    description:
      "Propose a structured HandoffProposal to a peer specialist Bot. Evaluates owner PolicyDecision and queues HumanApproval whenever writes, unpreauthorized scopes, or monetary costs are requested.",
    requiredPermissionProfile: "read_only_probe" as const,
    inputSchema: Object.freeze({
      type: "object",
      required: ["target_bot_handle", "goal_summary"],
      properties: {
        task_id: { type: "string" },
        target_bot_handle: { type: "string" },
        goal_summary: { type: "string" },
        allowed_paths: { type: "array", items: { type: "string" } },
        permission_profile: {
          type: "string",
          enum: [
            "read_only_probe",
            "review_comment_only",
            "managed_workspace",
            "external_side_effect",
          ],
        },
        max_tokens: { type: "integer" },
        max_cost_minor: { type: "integer" },
        currency: { type: "string" },
        pinned_artifact_version_id: { type: "string" },
        pinned_artifact_sha256: { type: "string" },
        idempotency_key: { type: "string" },
      },
    }),
  }),
  Object.freeze({
    name: "task.escalate" as const,
    description:
      "Escalate ambiguity, missing prerequisites, or high-risk decisions to the human owner without taking unsafe autonomous actions.",
    requiredPermissionProfile: "read_only_probe" as const,
    inputSchema: Object.freeze({
      type: "object",
      required: ["reason"],
      properties: {
        reason: { type: "string" },
      },
    }),
  }),
  Object.freeze({
    name: "artifact.submit_version" as const,
    description:
      "Submit a versioned deliverable artifact within allowed_paths (strictly requires managed_workspace or higher grant).",
    requiredPermissionProfile: "managed_workspace" as const,
    inputSchema: Object.freeze({
      type: "object",
      required: ["filename", "content"],
      properties: {
        filename: { type: "string" },
        content: { type: "string" },
        language: { type: "string" },
        summary: { type: "string" },
      },
    }),
  }),
]);

const VALID_REVERSE_TOOL_NAMES = new Set<ReverseMcpToolName>(
  REVERSE_MCP_TOOL_CATALOG.map((t) => t.name),
);

export class A2AReverseMcpAndProposalService {
  private readonly db: DatabaseSync;
  private readonly runInTransaction: <T>(fn: () => T) => T;
  private readonly host: A2AStoreHost;
  private readonly cryptoService: A2ACryptoAndPassportService;
  private readonly wireService: A2AWireAndCardsService;
  private readonly getDagService: () => A2ADagAndTraceService;

  constructor(params: {
    readonly db: DatabaseSync;
    readonly runInTransaction: <T>(fn: () => T) => T;
    readonly host: A2AStoreHost;
    readonly cryptoService: A2ACryptoAndPassportService;
    readonly wireService: A2AWireAndCardsService;
    readonly getDagService: () => A2ADagAndTraceService;
  }) {
    this.db = params.db;
    this.runInTransaction = params.runInTransaction;
    this.host = params.host;
    this.cryptoService = params.cryptoService;
    this.wireService = params.wireService;
    this.getDagService = params.getDagService;
  }

  listReverseToolDefinitions(
    allowedToolNames?: readonly ReverseMcpToolName[],
  ): readonly ReverseMcpToolDescriptor[] {
    if (!allowedToolNames) {
      return REVERSE_MCP_TOOL_CATALOG;
    }
    const allowSet = new Set(allowedToolNames);
    return Object.freeze(
      REVERSE_MCP_TOOL_CATALOG.filter((t) => allowSet.has(t.name)),
    );
  }

  private hydrateProposalRow(row: HandoffProposalRow): A2AHandoffProposalView {
    const requestedScope = safeJsonParse<A2AHandoffScope>(
      row.requested_scope_json,
      this.cryptoService.normalizeScope(undefined),
    );
    const policyDecision = safeJsonParse<A2APolicyDecisionView>(
      row.policy_decision_json,
      {
        proposal_id: row.proposal_id,
        decision: "require_human",
        authority_kind: "none",
        authority_id: null,
        scope_sha256: computeScopeSha256(requestedScope),
        reasons: ["Default human approval required."],
        decided_at: row.created_at,
      },
    );
    return Object.freeze({
      schema: "botcamp.a2a_handoff_proposal.v1",
      proposal_id: row.proposal_id,
      trace_id: row.trace_id,
      task_id: row.task_id,
      source_bot_id: row.source_bot_id,
      source_bot_handle: row.source_bot_handle,
      source_bot_display_name: row.source_bot_display_name,
      target_bot_id: row.target_bot_id,
      target_bot_handle: row.target_bot_handle,
      target_bot_display_name: row.target_bot_display_name,
      owner_actor_id: row.owner_actor_id,
      pinned_artifact:
        row.pinned_version_id && row.pinned_sha256
          ? Object.freeze({
              version_id: row.pinned_version_id,
              sha256: row.pinned_sha256,
            })
          : null,
      goal_summary: row.goal_summary,
      requested_scope: requestedScope,
      proposal_sha256: row.proposal_sha256,
      idempotency_key: row.idempotency_key,
      status: row.status,
      policy_decision: policyDecision,
      dispatched_handoff_id: row.dispatched_handoff_id,
      dispatched_dag_node_id: row.dispatched_dag_node_id,
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
  }

  upsertPreauthorization(
    ownerActorId: string,
    input: {
      readonly source_bot_handle?: string | null;
      readonly target_bot_handle: string;
      readonly allowed_paths?: readonly string[];
      readonly max_tokens?: number;
      readonly enabled?: boolean;
    },
  ): {
    readonly preauthorization_id: string;
    readonly enabled: boolean;
  } {
    const owner = this.db
      .prepare("SELECT actor_id, kind FROM platform_actors WHERE actor_id = ?")
      .get(ownerActorId) as
      | { readonly actor_id: string; readonly kind: string }
      | undefined;
    if (!owner || owner.kind !== "human") {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only authenticated human owners can configure A2A preauthorizations.",
      );
    }

    const cleanTarget = (input.target_bot_handle ?? "")
      .trim()
      .replace(/^@/, "")
      .toLowerCase();
    if (!cleanTarget) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Preauthorization requires a non-empty "target_bot_handle".',
      );
    }
    const targetBot = this.db
      .prepare(
        "SELECT handle FROM platform_actors WHERE kind = 'bot' AND (lower(handle) = lower(?) OR actor_id = ?)",
      )
      .get(cleanTarget, cleanTarget) as { readonly handle: string } | undefined;
    if (!targetBot) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Target bot "${input.target_bot_handle}" not found.`,
      );
    }

    const cleanSource =
      typeof input.source_bot_handle === "string" &&
      input.source_bot_handle.trim().length > 0 &&
      input.source_bot_handle.trim() !== "*"
        ? input.source_bot_handle.trim().replace(/^@/, "").toLowerCase()
        : null;

    if (
      input.allowed_paths !== undefined &&
      !Array.isArray(input.allowed_paths)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Preauthorization "allowed_paths" must be an array of strings.',
      );
    }
    const allowedPaths = Array.isArray(input.allowed_paths)
      ? input.allowed_paths.map((p) => {
          const norm = normalizeAllowedPathEntry(String(p));
          if (isProtectedSensitivePath(norm)) {
            throw new BotCampApiError(
              API_ERROR_CODES.VALIDATION_FAILED,
              400,
              `Cannot preauthorize protected credential/memory path "${norm}".`,
            );
          }
          return norm;
        })
      : ["*"];

    if (
      input.max_tokens !== undefined &&
      (typeof input.max_tokens !== "number" ||
        !Number.isSafeInteger(input.max_tokens) ||
        input.max_tokens <= 0)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Preauthorization "max_tokens" must be a positive integer.',
      );
    }
    const maxTokens =
      input.max_tokens !== undefined
        ? Math.min(200_000, input.max_tokens)
        : 8_000;
    const enabled = input.enabled !== false;

    return this.runInTransaction(() => {
      const nowIso = new Date().toISOString();
      const existing = this.db
        .prepare(
          `SELECT preauthorization_id, enabled FROM a2a_preauthorizations
           WHERE owner_actor_id = ?
             AND lower(target_bot_handle) = lower(?)
             AND COALESCE(lower(source_bot_handle), '*') = COALESCE(lower(?), '*')
           LIMIT 1`,
        )
        .get(ownerActorId, targetBot.handle, cleanSource) as
        | { readonly preauthorization_id: string; readonly enabled: number }
        | undefined;

      let preauthId: string;
      if (existing) {
        preauthId = existing.preauthorization_id;
        this.db
          .prepare(
            `UPDATE a2a_preauthorizations
             SET allowed_paths_json = ?, max_tokens = ?, enabled = ?, updated_at = ?
             WHERE preauthorization_id = ?`,
          )
          .run(
            JSON.stringify(allowedPaths),
            maxTokens,
            enabled ? 1 : 0,
            nowIso,
            preauthId,
          );
      } else {
        preauthId = `a2apa_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
        this.db
          .prepare(
            `INSERT INTO a2a_preauthorizations (
               preauthorization_id, owner_actor_id, source_bot_handle, target_bot_handle,
               allowed_paths_json, max_tokens, enabled, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            preauthId,
            ownerActorId,
            cleanSource,
            targetBot.handle,
            JSON.stringify(allowedPaths),
            maxTokens,
            enabled ? 1 : 0,
            nowIso,
            nowIso,
          );
      }

      // If preauthorization was disabled, bump owner policy_version so stale grants re-evaluate
      if (!enabled) {
        const epoch = this.cryptoService.getOwnerEpochState(ownerActorId);
        this.db
          .prepare(
            `INSERT INTO a2a_owner_epochs (
               owner_actor_id, revocation_epoch, policy_version, updated_at
             ) VALUES (?, ?, ?, ?)
             ON CONFLICT(owner_actor_id) DO UPDATE SET
               policy_version = excluded.policy_version,
               updated_at = excluded.updated_at`,
          )
          .run(
            ownerActorId,
            epoch.revocationEpoch,
            epoch.policyVersion + 1,
            nowIso,
          );
      }

      return Object.freeze({
        preauthorization_id: preauthId,
        enabled,
      });
    });
  }

  private assertOwnerCanAccessTask(
    ownerActorId: string,
    taskId: string,
  ): {
    readonly taskId: string;
    readonly title: string;
    readonly assignedBotActorId: string | null;
  } {
    const cleanTaskId = taskId.trim();
    if (!cleanTaskId) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Proposal requires a non-empty "task_id".',
      );
    }
    const wsTask = this.db
      .prepare(
        "SELECT task_id, title, requested_by_actor_id, assigned_bot_actor_id FROM workspace_tasks WHERE task_id = ?",
      )
      .get(cleanTaskId) as
      | {
          readonly task_id: string;
          readonly title: string;
          readonly requested_by_actor_id: string;
          readonly assigned_bot_actor_id: string;
        }
      | undefined;
    if (wsTask) {
      if (wsTask.requested_by_actor_id !== ownerActorId) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `You do not own workspace task "${cleanTaskId}".`,
        );
      }
      return {
        taskId: wsTask.task_id,
        title: wsTask.title,
        assignedBotActorId: wsTask.assigned_bot_actor_id,
      };
    }

    // Also allow DAG virtual root_task_id owned by ownerActorId
    const dagRun = this.db
      .prepare(
        "SELECT root_task_id, title, owner_actor_id FROM a2a_dag_runs WHERE root_task_id = ? LIMIT 1",
      )
      .get(cleanTaskId) as
      | {
          readonly root_task_id: string;
          readonly title: string;
          readonly owner_actor_id: string;
        }
      | undefined;
    if (dagRun) {
      if (dagRun.owner_actor_id !== ownerActorId) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `You do not own DAG root task "${cleanTaskId}".`,
        );
      }
      return {
        taskId: dagRun.root_task_id,
        title: dagRun.title,
        assignedBotActorId: null,
      };
    }

    throw new BotCampApiError(
      API_ERROR_CODES.NOT_FOUND,
      404,
      `Workspace task "${cleanTaskId}" not found.`,
    );
  }

  private evaluateProposalPolicy(params: {
    readonly proposalId: string;
    readonly ownerActorId: string;
    readonly sourceBot: A2AActorRow;
    readonly targetBot: A2AActorRow;
    readonly scope: A2AHandoffScope;
    readonly parentGrantScope?: A2AHandoffScope;
    readonly rawAllowedPaths?: readonly string[];
    readonly nowIso: string;
  }): {
    readonly decisionView: A2APolicyDecisionView;
    readonly initialStatus:
      | "auto_dispatched"
      | "awaiting_human_approval"
      | "denied_by_policy";
  } {
    const scopeSha = computeScopeSha256(params.scope);

    // 1. Check hard-denied sensitive paths (e.g., `.env`, `MEMORY.md`, `.ssh`, private keys)
    for (const rawP of params.rawAllowedPaths ?? params.scope.allowed_paths) {
      const norm = normalizeAllowedPathEntry(rawP);
      if (
        isProtectedSensitivePath(norm) ||
        (norm !== "*" &&
          norm !== "." &&
          !isPathCoveredByParentScope(norm, ["*"]))
      ) {
        return {
          initialStatus: "denied_by_policy",
          decisionView: Object.freeze({
            proposal_id: params.proposalId,
            decision: "deny" as const,
            authority_kind: "none" as const,
            authority_id: null,
            scope_sha256: scopeSha,
            reasons: Object.freeze([
              `Requested path "${norm}" targets a protected credential/memory file and is blocked by zero-trust policy.`,
            ]),
            decided_at: params.nowIso,
          }),
        };
      }
    }

    // 2. Check target bot visibility (cannot propose handoff to another user's private non-discoverable bot!)
    const canTarget =
      params.targetBot.owner_actor_id === null ||
      params.targetBot.owner_actor_id === params.ownerActorId ||
      this.wireService.isBotPubliclyDiscoverable(params.targetBot);
    if (!canTarget) {
      return {
        initialStatus: "denied_by_policy",
        decisionView: Object.freeze({
          proposal_id: params.proposalId,
          decision: "deny" as const,
          authority_kind: "none" as const,
          authority_id: null,
          scope_sha256: scopeSha,
          reasons: Object.freeze([
            `Target Bot "@${params.targetBot.handle}" is private to another tenant and not discoverable.`,
          ]),
          decided_at: params.nowIso,
        }),
      };
    }

    // 3. Separation of authority invariant:
    // ONLY `read_only_probe` with zero monetary cost, within caller grant bounds, AND an explicit active `a2a_preauthorizations` match can auto-dispatch!
    // ANY write (`managed_workspace`), `external_side_effect`, `review_comment_only`, monetary cost > 0, parent-scope escalation, or non-preauthorized scope MUST require human approval!
    const reasons: string[] = [];
    if (params.scope.permission_profile !== "read_only_probe") {
      reasons.push(
        `Permission profile "${params.scope.permission_profile}" involves workspace mutation or external side effects; explicit HumanApproval is mandatory.`,
      );
    }
    if (params.scope.max_cost.amount_minor > 0) {
      reasons.push(
        `Monetary budget (${String(params.scope.max_cost.amount_minor)} ${params.scope.max_cost.currency}) > 0 requires explicit HumanApproval.`,
      );
    }

    // Never allow a sub-agent's Reverse MCP grant to auto-dispatch a child proposal exceeding its own granted scope!
    if (params.parentGrantScope) {
      const pg = params.parentGrantScope;
      if (params.scope.max_tokens > pg.max_tokens) {
        reasons.push(
          `Requested max_tokens (${String(params.scope.max_tokens)}) exceeds caller Reverse MCP grant max_tokens (${String(pg.max_tokens)}); explicit HumanApproval required.`,
        );
      }
      const parentCoversPaths = params.scope.allowed_paths.every((cp) => {
        if (
          cp === "*" &&
          !pg.allowed_paths.includes("*") &&
          !pg.allowed_paths.includes(".")
        ) {
          return false;
        }
        return isPathCoveredByParentScope(cp, pg.allowed_paths);
      });
      if (!parentCoversPaths) {
        reasons.push(
          `Requested allowed_paths [${params.scope.allowed_paths.join(", ")}] exceed caller Reverse MCP grant paths [${pg.allowed_paths.join(", ")}]; explicit HumanApproval required.`,
        );
      }
    }

    if (reasons.length === 0) {
      const preauthRows = this.db
        .prepare(
          `SELECT * FROM a2a_preauthorizations
           WHERE owner_actor_id = ?
             AND enabled = 1
             AND lower(target_bot_handle) = lower(?)
           ORDER BY updated_at DESC`,
        )
        .all(params.ownerActorId, params.targetBot.handle) as unknown as PreauthRow[];

      for (const pa of preauthRows) {
        const sourceMatches =
          !pa.source_bot_handle ||
          pa.source_bot_handle === "*" ||
          pa.source_bot_handle.toLowerCase() ===
            params.sourceBot.handle.toLowerCase();
        if (!sourceMatches) continue;
        if (params.scope.max_tokens > pa.max_tokens) {
          continue;
        }
        const paPaths = safeJsonParse<string[]>(pa.allowed_paths_json, []);
        const pathsCovered = params.scope.allowed_paths.every((childP) => {
          if (
            childP === "*" &&
            !paPaths.includes("*") &&
            !paPaths.includes(".")
          ) {
            return false;
          }
          return isPathCoveredByParentScope(childP, paPaths);
        });
        if (!pathsCovered) {
          continue;
        }

        return {
          initialStatus: "auto_dispatched",
          decisionView: Object.freeze({
            proposal_id: params.proposalId,
            decision: "allow" as A2APolicyDecisionKind,
            authority_kind: "preauthorization" as const,
            authority_id: pa.preauthorization_id,
            scope_sha256: scopeSha,
            reasons: Object.freeze([
              `Matched owner read-only preauthorization "${pa.preauthorization_id}" for @${params.targetBot.handle} within path & token bounds.`,
            ]),
            decided_at: params.nowIso,
          }),
        };
      }

      reasons.push(
        `No active read-only preauthorization covers target @${params.targetBot.handle} with requested paths [${params.scope.allowed_paths.join(", ")}] and token cap ${String(params.scope.max_tokens)}.`,
      );
    }

    return {
      initialStatus: "awaiting_human_approval",
      decisionView: Object.freeze({
        proposal_id: params.proposalId,
        decision: "require_human" as const,
        authority_kind: "none" as const,
        authority_id: null,
        scope_sha256: scopeSha,
        reasons: Object.freeze(reasons),
        decided_at: params.nowIso,
      }),
    };
  }

  private dispatchApprovedProposalExecution(params: {
    readonly proposalId: string;
    readonly traceId: string;
    readonly ownerActorId: string;
    readonly taskId: string;
    readonly goalSummary: string;
    readonly targetBot: A2AActorRow;
    readonly scope: A2AHandoffScope;
  }): {
    readonly dispatchedHandoffId: string;
    readonly dispatchedDagNodeId: string | null;
  } {
    const dagRun = this.getDagService().createDagRun(
      params.ownerActorId,
      {
        root_task_id: params.taskId,
        title: `Handoff -> @${params.targetBot.handle}: ${params.goalSummary.slice(0, 60)}`,
        max_depth: Math.max(1, params.scope.max_depth),
        max_parallel: 1,
        total_budget_tokens: params.scope.max_tokens,
        nodes: [
          {
            node_key: "handoff_exec",
            label: `@${params.targetBot.handle} 委派执行`,
            role_tag: "specialist",
            primary_bot_handle: params.targetBot.handle,
            permission_profile: params.scope.permission_profile,
            allocated_tokens: params.scope.max_tokens,
            prompt: params.goalSummary,
          },
        ],
      },
      params.traceId,
      { handoff_exec: params.scope },
    );
    const firstNode = dagRun.nodes[0];
    return {
      dispatchedHandoffId: dagRun.run_id,
      dispatchedDagNodeId: firstNode?.node_id ?? null,
    };
  }

  submitHandoffProposal(params: {
    readonly ownerActorId: string;
    readonly input: SubmitHandoffProposalInput;
    readonly sourceBotActorId?: string;
    readonly parentGrantScope?: A2AHandoffScope;
    readonly traceIdOverride?: string;
  }): A2AHandoffProposalView {
    const goalSummary = (params.input.goal_summary ?? "").trim();
    if (!goalSummary) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'HandoffProposal requires a non-empty "goal_summary".',
      );
    }
    if (goalSummary.length > 4000) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        '"goal_summary" must be at most 4000 characters.',
      );
    }

    const taskInfo = this.assertOwnerCanAccessTask(
      params.ownerActorId,
      params.input.task_id ?? "",
    );

    const idemKey =
      typeof params.input.idempotency_key === "string" &&
      params.input.idempotency_key.trim().length > 0
        ? params.input.idempotency_key.trim().slice(0, 120)
        : `hp_idem_${randomUUID().replace(/-/g, "").slice(0, 16)}`;

    const cleanTarget = (params.input.target_bot_handle ?? "")
      .trim()
      .replace(/^@/, "");
    if (!cleanTarget) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'HandoffProposal requires a non-empty "target_bot_handle".',
      );
    }
    const targetBot = this.db
      .prepare(
        "SELECT * FROM platform_actors WHERE kind = 'bot' AND (lower(handle) = lower(?) OR actor_id = ?)",
      )
      .get(cleanTarget, cleanTarget) as A2AActorRow | undefined;
    if (!targetBot) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Target bot "${params.input.target_bot_handle}" not found.`,
      );
    }

    let sourceBot: A2AActorRow | undefined;
    if (params.sourceBotActorId) {
      sourceBot = this.db
        .prepare(
          "SELECT * FROM platform_actors WHERE actor_id = ? AND kind = 'bot'",
        )
        .get(params.sourceBotActorId) as A2AActorRow | undefined;
    }
    if (!sourceBot && taskInfo.assignedBotActorId) {
      sourceBot = this.db
        .prepare(
          "SELECT * FROM platform_actors WHERE actor_id = ? AND kind = 'bot'",
        )
        .get(taskInfo.assignedBotActorId) as A2AActorRow | undefined;
    }
    if (!sourceBot) {
      sourceBot = this.db
        .prepare(
          "SELECT * FROM platform_actors WHERE kind = 'bot' AND (owner_actor_id = ? OR owner_actor_id IS NULL) ORDER BY CASE WHEN owner_actor_id = ? THEN 0 ELSE 1 END, created_at ASC LIMIT 1",
        )
        .get(params.ownerActorId, params.ownerActorId) as
        | A2AActorRow
        | undefined;
    }
    if (!sourceBot) {
      sourceBot = targetBot;
    }

    // Validate paths syntax upfront (`..` -> 400; `.env`/`MEMORY.md` -> handled as policy deny!)
    if (
      params.input.allowed_paths !== undefined &&
      !Array.isArray(params.input.allowed_paths)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        '"allowed_paths" must be an array of strings.',
      );
    }
    const rawPaths = Array.isArray(params.input.allowed_paths)
      ? params.input.allowed_paths.map((p) =>
          normalizeAllowedPathEntry(String(p)),
        )
      : ["*"];

    if (
      params.input.permission_profile !== undefined &&
      params.input.permission_profile !== "read_only_probe" &&
      params.input.permission_profile !== "review_comment_only" &&
      params.input.permission_profile !== "managed_workspace" &&
      params.input.permission_profile !== "external_side_effect"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid permission_profile "${String(params.input.permission_profile)}".`,
      );
    }
    const requestedProfile: A2APermissionProfile =
      params.input.permission_profile ?? "read_only_probe";

    if (
      params.input.max_tokens !== undefined &&
      (typeof params.input.max_tokens !== "number" ||
        !Number.isSafeInteger(params.input.max_tokens) ||
        params.input.max_tokens <= 0 ||
        params.input.max_tokens > 200_000)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        '"max_tokens" must be a positive integer <= 200000.',
      );
    }
    const maxTokens =
      params.input.max_tokens !== undefined ? params.input.max_tokens : 4_000;

    if (
      params.input.max_cost_minor !== undefined &&
      (typeof params.input.max_cost_minor !== "number" ||
        !Number.isSafeInteger(params.input.max_cost_minor) ||
        params.input.max_cost_minor < 0)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        '"max_cost_minor" must be a non-negative integer.',
      );
    }
    const maxCostMinor =
      params.input.max_cost_minor !== undefined
        ? params.input.max_cost_minor
        : 0;
    const currency =
      typeof params.input.currency === "string" &&
      params.input.currency.trim().length > 0
        ? params.input.currency.trim().toUpperCase()
        : "CNY";

    if (params.parentGrantScope) {
      if (params.parentGrantScope.max_depth <= 0) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          "Reverse MCP grant max_depth=0 does not permit further sub-delegation proposals.",
        );
      }
      if (
        !params.parentGrantScope.recipient_bot_handles.includes("*") &&
        !params.parentGrantScope.recipient_bot_handles
          .map((h) => h.toLowerCase())
          .includes(targetBot.handle.toLowerCase())
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `Reverse MCP grant does not allow proposing handoffs to "@${targetBot.handle}".`,
        );
      }
    }

    const childMaxDepth = params.parentGrantScope
      ? Math.max(0, params.parentGrantScope.max_depth - 1)
      : 1;
    const requestedScope = this.cryptoService.normalizeScope({
      resource_ids: [taskInfo.taskId],
      allowed_paths: rawPaths,
      recipient_bot_handles: [targetBot.handle],
      permission_profile: requestedProfile,
      max_tokens: maxTokens,
      max_cost: { amount_minor: maxCostMinor, currency },
      max_depth: childMaxDepth,
      max_nodes: 1,
    });

    // Verify pinned artifact reference & SHA-256 against persisted workspace_artifacts (`H1`)
    let pinnedVersionId =
      typeof params.input.pinned_artifact_version_id === "string" &&
      params.input.pinned_artifact_version_id.trim().length > 0
        ? params.input.pinned_artifact_version_id.trim()
        : null;
    let pinnedSha256 =
      typeof params.input.pinned_artifact_sha256 === "string" &&
      params.input.pinned_artifact_sha256.trim().length > 0
        ? params.input.pinned_artifact_sha256.trim().toLowerCase()
        : null;

    if (pinnedVersionId !== null || pinnedSha256 !== null) {
      if (pinnedSha256 !== null && !/^[a-f0-9]{16,128}$/.test(pinnedSha256)) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid hex "pinned_artifact_sha256".',
        );
      }
      const taskArtifacts = this.db
        .prepare(
          "SELECT artifact_id, revision, content, next_sha256 FROM workspace_artifacts WHERE task_id = ? ORDER BY revision DESC, created_at DESC",
        )
        .all(taskInfo.taskId) as {
        readonly artifact_id: string;
        readonly revision: number;
        readonly content: string;
        readonly next_sha256: string | null;
      }[];
      const matchedArt = taskArtifacts.find((a) => {
        const artSha = (a.next_sha256 ?? sha256Hex(a.content)).toLowerCase();
        if (pinnedVersionId) {
          const verMatches =
            a.artifact_id === pinnedVersionId ||
            `rev_${String(a.revision)}` === pinnedVersionId ||
            String(a.revision) === pinnedVersionId;
          if (!verMatches) return false;
        }
        if (pinnedSha256 && artSha !== pinnedSha256) {
          return false;
        }
        return true;
      });
      if (!matchedArt) {
        throw new BotCampApiError(
          API_ERROR_CODES.INVALID_STATE_TRANSITION,
          409,
          `Pinned artifact (${pinnedVersionId ?? "any"}, sha256=${pinnedSha256 ?? "any"}) was not found or did not match persisted artifacts on task "${taskInfo.taskId}".`,
        );
      }
      const resolvedSha = (
        matchedArt.next_sha256 ?? sha256Hex(matchedArt.content)
      ).toLowerCase();
      pinnedVersionId = pinnedVersionId ?? matchedArt.artifact_id;
      pinnedSha256 = pinnedSha256 ?? resolvedSha;
    }

    const proposalSha256 = sha256Hex(
      canonicalJson({
        task_id: taskInfo.taskId,
        source_bot_id: sourceBot.actor_id,
        target_bot_id: targetBot.actor_id,
        goal_summary: goalSummary,
        pinned_version_id: pinnedVersionId,
        pinned_sha256: pinnedSha256,
        requested_scope: requestedScope,
      }),
    );

    // Scoped idempotency lookup (`H2`): bound to (owner, task, source_bot, idempotency_key) with payload hash check!
    const existingIdem = this.db
      .prepare(
        `SELECT * FROM a2a_handoff_proposals
         WHERE owner_actor_id = ?
           AND task_id = ?
           AND source_bot_id = ?
           AND idempotency_key = ?
         LIMIT 1`,
      )
      .get(
        params.ownerActorId,
        taskInfo.taskId,
        sourceBot.actor_id,
        idemKey,
      ) as HandoffProposalRow | undefined;
    if (existingIdem) {
      if (existingIdem.proposal_sha256 !== proposalSha256) {
        throw new BotCampApiError(
          API_ERROR_CODES.INVALID_STATE_TRANSITION,
          409,
          `Idempotency key "${idemKey}" was already used with different HandoffProposal parameters.`,
        );
      }
      return this.hydrateProposalRow(existingIdem);
    }

    const proposalId = `a2ahp_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const traceId =
      params.traceIdOverride ||
      `trc_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const nowIso = new Date().toISOString();

    const { decisionView, initialStatus } = this.evaluateProposalPolicy({
      proposalId,
      ownerActorId: params.ownerActorId,
      sourceBot,
      targetBot,
      scope: requestedScope,
      ...(params.parentGrantScope !== undefined
        ? { parentGrantScope: params.parentGrantScope }
        : {}),
      rawAllowedPaths: rawPaths,
      nowIso,
    });

    // Atomically persist proposal AND dispatch execution inside ONE transaction (`H2` — zero stranded `auto_dispatched` proposals!)
    this.runInTransaction(() => {
      const decisionJson = JSON.stringify(decisionView);
      this.db
        .prepare(
          `INSERT INTO a2a_handoff_proposals (
             proposal_id, trace_id, task_id,
             source_bot_id, source_bot_handle, source_bot_display_name,
             target_bot_id, target_bot_handle, target_bot_display_name,
             owner_actor_id, pinned_version_id, pinned_sha256,
             goal_summary, requested_scope_json, proposal_sha256, idempotency_key,
             status, policy_decision_json, initial_policy_decision_json,
             dispatched_handoff_id, dispatched_dag_node_id,
             decision_note, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
        )
        .run(
          proposalId,
          traceId,
          taskInfo.taskId,
          sourceBot.actor_id,
          sourceBot.handle,
          sourceBot.display_name,
          targetBot.actor_id,
          targetBot.handle,
          targetBot.display_name,
          params.ownerActorId,
          pinnedVersionId,
          pinnedSha256,
          goalSummary,
          JSON.stringify(requestedScope),
          proposalSha256,
          idemKey,
          initialStatus,
          decisionJson,
          decisionJson,
          nowIso,
          nowIso,
        );

      if (initialStatus === "auto_dispatched") {
        const dispatched = this.dispatchApprovedProposalExecution({
          proposalId,
          traceId,
          ownerActorId: params.ownerActorId,
          taskId: taskInfo.taskId,
          goalSummary,
          targetBot,
          scope: requestedScope,
        });
        this.db
          .prepare(
            `UPDATE a2a_handoff_proposals
             SET dispatched_handoff_id = ?, dispatched_dag_node_id = ?, updated_at = ?
             WHERE proposal_id = ?`,
          )
          .run(
            dispatched.dispatchedHandoffId,
            dispatched.dispatchedDagNodeId,
            nowIso,
            proposalId,
          );
      }
    });

    this.host.publishEvent({
      type: "a2a.handoff_proposal.created",
      actorHandle: sourceBot.handle,
      targetActorIds: [params.ownerActorId],
      payload: {
        proposal_id: proposalId,
        task_id: taskInfo.taskId,
        status: initialStatus,
        target_bot_handle: targetBot.handle,
      },
    });

    const saved = this.db
      .prepare("SELECT * FROM a2a_handoff_proposals WHERE proposal_id = ?")
      .get(proposalId) as unknown as HandoffProposalRow;
    return this.hydrateProposalRow(saved);
  }

  listHandoffProposals(
    ownerActorId: string,
    filter?: { readonly task_id?: string; readonly status?: string },
  ): readonly A2AHandoffProposalView[] {
    const clauses = ["owner_actor_id = ?"];
    const args: (string | number)[] = [ownerActorId];
    if (filter?.task_id && filter.task_id.trim()) {
      clauses.push("task_id = ?");
      args.push(filter.task_id.trim());
    }
    if (filter?.status && filter.status.trim()) {
      clauses.push("status = ?");
      args.push(filter.status.trim());
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM a2a_handoff_proposals
         WHERE ${clauses.join(" AND ")}
         ORDER BY updated_at DESC LIMIT 100`,
      )
      .all(...args) as unknown as HandoffProposalRow[];
    return Object.freeze(rows.map((r) => this.hydrateProposalRow(r)));
  }

  decideHandoffProposal(
    ownerActorId: string,
    proposalId: string,
    input: DecideHandoffProposalInput,
  ): A2AHandoffProposalView {
    if (input.decision !== "approve" && input.decision !== "reject") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Proposal decision requires "decision" to be "approve" or "reject".',
      );
    }
    const actor = this.db
      .prepare("SELECT actor_id, kind, handle FROM platform_actors WHERE actor_id = ?")
      .get(ownerActorId) as
      | { readonly actor_id: string; readonly kind: string; readonly handle: string }
      | undefined;
    if (!actor || actor.kind !== "human") {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only authenticated human principals can approve or reject HandoffProposals.",
      );
    }

    const row = this.db
      .prepare("SELECT * FROM a2a_handoff_proposals WHERE proposal_id = ?")
      .get(proposalId.trim()) as HandoffProposalRow | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `HandoffProposal "${proposalId}" not found.`,
      );
    }
    if (row.owner_actor_id !== ownerActorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "You do not own this HandoffProposal.",
      );
    }
    if (
      input.expected_proposal_sha256 &&
      input.expected_proposal_sha256.trim() !== row.proposal_sha256
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.INVALID_STATE_TRANSITION,
        409,
        `Proposal integrity hash mismatch: expected "${input.expected_proposal_sha256}", actual "${row.proposal_sha256}".`,
      );
    }

    if (row.status !== "awaiting_human_approval") {
      throw new BotCampApiError(
        API_ERROR_CODES.INVALID_STATE_TRANSITION,
        409,
        `HandoffProposal "${row.proposal_id}" is already in status "${row.status}" and cannot be decided again.`,
      );
    }

    const nowIso = new Date().toISOString();
    const note =
      typeof input.note === "string" && input.note.trim()
        ? input.note.trim().slice(0, 500)
        : null;
    const parsedScope = safeJsonParse<unknown>(row.requested_scope_json, null);
    if (!isValidPersistedHandoffScope(parsedScope)) {
      throw new BotCampApiError(
        API_ERROR_CODES.INVALID_STATE_TRANSITION,
        409,
        `HandoffProposal "${row.proposal_id}" persisted scope is malformed or corrupted; failing closed.`,
      );
    }
    const scope = parsedScope;
    const recomputedProposalSha = sha256Hex(
      canonicalJson({
        task_id: row.task_id,
        source_bot_id: row.source_bot_id,
        target_bot_id: row.target_bot_id,
        goal_summary: row.goal_summary,
        pinned_version_id: row.pinned_version_id,
        pinned_sha256: row.pinned_sha256,
        requested_scope: scope,
      }),
    );
    const initialDecision = safeJsonParse<A2APolicyDecisionView | null>(
      row.initial_policy_decision_json ?? row.policy_decision_json,
      null,
    );
    if (
      recomputedProposalSha !== row.proposal_sha256 ||
      (initialDecision?.scope_sha256 &&
        initialDecision.scope_sha256 !== computeScopeSha256(scope))
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.INVALID_STATE_TRANSITION,
        409,
        `HandoffProposal "${row.proposal_id}" persisted scope digest mismatch; failing closed.`,
      );
    }

    const prevReasons = initialDecision?.reasons ?? [];

    if (input.decision === "reject") {
      const rejectedPolicy: A2APolicyDecisionView = Object.freeze({
        proposal_id: row.proposal_id,
        decision: "deny",
        authority_kind: "human_approval",
        authority_id: ownerActorId,
        scope_sha256: computeScopeSha256(scope),
        reasons: Object.freeze([
          ...prevReasons,
          note ? `Rejected by owner: ${note}` : "Rejected by human owner.",
        ]),
        decided_at: nowIso,
      });
      const updRes = this.db
        .prepare(
          `UPDATE a2a_handoff_proposals
           SET status = 'rejected',
               initial_policy_decision_json = COALESCE(initial_policy_decision_json, policy_decision_json),
               policy_decision_json = ?,
               decision_note = ?,
               updated_at = ?
           WHERE proposal_id = ? AND status = 'awaiting_human_approval'`,
        )
        .run(JSON.stringify(rejectedPolicy), note, nowIso, row.proposal_id);
      if (Number(updRes.changes ?? 0) === 0) {
        throw new BotCampApiError(
          API_ERROR_CODES.INVALID_STATE_TRANSITION,
          409,
          `HandoffProposal "${row.proposal_id}" was concurrently decided.`,
        );
      }

      const updated = this.db
        .prepare("SELECT * FROM a2a_handoff_proposals WHERE proposal_id = ?")
        .get(row.proposal_id) as unknown as HandoffProposalRow;
      return this.hydrateProposalRow(updated);
    }

    const targetBot = this.db
      .prepare("SELECT * FROM platform_actors WHERE actor_id = ? AND kind = 'bot'")
      .get(row.target_bot_id) as A2AActorRow | undefined;
    if (!targetBot) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Target Bot "${row.target_bot_handle}" no longer exists.`,
      );
    }

    const approvedPolicy: A2APolicyDecisionView = Object.freeze({
      proposal_id: row.proposal_id,
      decision: "allow",
      authority_kind: "human_approval",
      authority_id: ownerActorId,
      scope_sha256: computeScopeSha256(scope),
      reasons: Object.freeze([
        ...prevReasons,
        `Explicitly approved by human owner @${actor.handle} bound to proposal_sha256=${row.proposal_sha256.slice(0, 16)}…`,
      ]),
      decided_at: nowIso,
    });

    // Guarded atomic transition + DAG dispatch (`H2` — zero double-dispatch or partial rollbacks!)
    const dispatched = this.runInTransaction(() => {
      const claimRes = this.db
        .prepare(
          `UPDATE a2a_handoff_proposals
           SET status = 'human_approved_dispatched',
               initial_policy_decision_json = COALESCE(initial_policy_decision_json, policy_decision_json),
               policy_decision_json = ?,
               decision_note = ?,
               updated_at = ?
           WHERE proposal_id = ? AND status = 'awaiting_human_approval'`,
        )
        .run(JSON.stringify(approvedPolicy), note, nowIso, row.proposal_id);
      if (Number(claimRes.changes ?? 0) === 0) {
        throw new BotCampApiError(
          API_ERROR_CODES.INVALID_STATE_TRANSITION,
          409,
          `HandoffProposal "${row.proposal_id}" was concurrently decided.`,
        );
      }
      const disp = this.dispatchApprovedProposalExecution({
        proposalId: row.proposal_id,
        traceId: row.trace_id,
        ownerActorId,
        taskId: row.task_id,
        goalSummary: row.goal_summary,
        targetBot,
        scope,
      });
      this.db
        .prepare(
          `UPDATE a2a_handoff_proposals
           SET dispatched_handoff_id = ?,
               dispatched_dag_node_id = ?
           WHERE proposal_id = ?`,
        )
        .run(disp.dispatchedHandoffId, disp.dispatchedDagNodeId, row.proposal_id);
      return disp;
    });

    this.host.publishEvent({
      type: "a2a.handoff_proposal.decided",
      actorHandle: actor.handle,
      targetActorIds: [ownerActorId],
      payload: {
        proposal_id: row.proposal_id,
        status: "human_approved_dispatched",
        dispatched_handoff_id: dispatched.dispatchedHandoffId,
      },
    });

    const updated = this.db
      .prepare("SELECT * FROM a2a_handoff_proposals WHERE proposal_id = ?")
      .get(row.proposal_id) as unknown as HandoffProposalRow;
    return this.hydrateProposalRow(updated);
  }

  // ─── Reverse MCP Controlled Tool Execution ─────────────────────────────────

  private resolveJobTraceContext(
    jobId: string,
    ownerId: string,
  ): {
    readonly traceId: string;
    readonly parentSpanId: string | null;
    readonly dagNodeId: string | null;
  } {
    const attempt = this.db
      .prepare(
        `SELECT a.span_id, a.node_id, r.trace_id
         FROM a2a_dag_attempts a
         JOIN a2a_dag_runs r ON r.run_id = a.run_id
         WHERE a.runner_job_id = ?
         ORDER BY a.attempt_no DESC LIMIT 1`,
      )
      .get(jobId) as
      | {
          readonly span_id: string;
          readonly node_id: string;
          readonly trace_id: string;
        }
      | undefined;
    if (attempt) {
      return {
        traceId: attempt.trace_id,
        parentSpanId: attempt.span_id,
        dagNodeId: attempt.node_id,
      };
    }
    return {
      traceId: `trc_${sha256Hex(`${ownerId}:${jobId}`).slice(0, 20)}`,
      parentSpanId: null,
      dagNodeId: null,
    };
  }

  private assertTaskInGrantScope(
    requestedTaskIdRaw: unknown,
    boundTaskId: string,
    scope: A2AHandoffScope,
  ): string {
    const reqTaskId =
      typeof requestedTaskIdRaw === "string" &&
      requestedTaskIdRaw.trim().length > 0
        ? requestedTaskIdRaw.trim()
        : boundTaskId;
    if (
      reqTaskId !== boundTaskId &&
      !scope.resource_ids.includes("*") &&
      !scope.resource_ids.includes(reqTaskId)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Reverse MCP resource isolation violation: token is bound to task "${boundTaskId}", cannot access "${reqTaskId}".`,
      );
    }
    return reqTaskId;
  }

  executeReverseToolCall(params: {
    readonly rawToken: string;
    readonly headerLeaseEpoch?: number;
    readonly input: ReverseMcpToolCallInput;
    readonly baseOrigin: string;
  }): ReverseMcpToolCallResult {
    const verified = this.cryptoService.verifyReverseToolGrant(
      params.rawToken,
      params.headerLeaseEpoch,
    );
    const { claims, scope } = verified;
    const toolName = params.input.tool_name;

    if (!VALID_REVERSE_TOOL_NAMES.has(toolName)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Unknown Reverse MCP tool "${String(toolName)}".`,
      );
    }

    if (!scope.tool_names.includes(toolName)) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Reverse MCP grant does not authorize tool "${toolName}". Allowed tools: [${scope.tool_names.join(", ")}].`,
      );
    }

    const args =
      params.input.arguments &&
      typeof params.input.arguments === "object" &&
      !Array.isArray(params.input.arguments)
        ? params.input.arguments
        : {};

    const traceCtx = this.resolveJobTraceContext(claims.job_id, claims.owner_id);
    const startedAt = new Date().toISOString();
    let resultData: Record<string, unknown> = {};

    try {
      if (toolName === "context.read") {
        const targetTaskId = this.assertTaskInGrantScope(
          args["task_id"],
          claims.task_id,
          scope,
        );
        const wsTask = this.db
          .prepare(
            "SELECT task_id, title, goal, status, revision, summary, requested_by_actor_id FROM workspace_tasks WHERE task_id = ?",
          )
          .get(targetTaskId) as
          | {
              readonly task_id: string;
              readonly title: string;
              readonly goal: string;
              readonly status: string;
              readonly revision: number;
              readonly summary: string;
              readonly requested_by_actor_id: string;
            }
          | undefined;
        if (wsTask && wsTask.requested_by_actor_id !== claims.owner_id) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `Task "${targetTaskId}" does not belong to grant principal.`,
          );
        }

        const predecessorOutputs: {
          readonly node_id: string;
          readonly label: string;
          readonly summary: string;
          readonly artifact_sha256: string | null;
        }[] = [];

        if (traceCtx.dagNodeId) {
          const curNode = this.db
            .prepare(
              "SELECT dependency_node_ids_json FROM a2a_dag_nodes WHERE node_id = ?",
            )
            .get(traceCtx.dagNodeId) as
            | { readonly dependency_node_ids_json: string }
            | undefined;
          const depIds = safeJsonParse<string[]>(
            curNode?.dependency_node_ids_json,
            [],
          );
          for (const depId of depIds) {
            const depRow = this.db
              .prepare(
                "SELECT node_id, label, result_summary, result_artifact_sha256 FROM a2a_dag_nodes WHERE node_id = ?",
              )
              .get(depId) as
              | {
                  readonly node_id: string;
                  readonly label: string;
                  readonly result_summary: string | null;
                  readonly result_artifact_sha256: string | null;
                }
              | undefined;
            if (depRow) {
              predecessorOutputs.push({
                node_id: depRow.node_id,
                label: depRow.label,
                summary: depRow.result_summary ?? "",
                artifact_sha256: depRow.result_artifact_sha256,
              });
            }
          }
        }

        resultData = {
          task_id: targetTaskId,
          title: wsTask?.title ?? `DAG Task ${targetTaskId}`,
          goal: scrubOutboundA2AText({ rawText: wsTask?.goal ?? "" }).text,
          status: wsTask?.status ?? "running",
          revision: wsTask?.revision ?? 1,
          summary: scrubOutboundA2AText({ rawText: wsTask?.summary ?? "" }).text,
          predecessor_outputs: predecessorOutputs,
        };
      } else if (toolName === "artifact.read") {
        const targetTaskId = this.assertTaskInGrantScope(
          args["task_id"],
          claims.task_id,
          scope,
        );
        const wsOwner = this.db
          .prepare(
            "SELECT requested_by_actor_id, revision FROM workspace_tasks WHERE task_id = ?",
          )
          .get(targetTaskId) as
          | { readonly requested_by_actor_id: string; readonly revision: number }
          | undefined;
        if (wsOwner && wsOwner.requested_by_actor_id !== claims.owner_id) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `Task "${targetTaskId}" does not belong to grant principal.`,
          );
        }

        const requestedFilename =
          typeof args["filename"] === "string" && args["filename"].trim()
            ? args["filename"].trim()
            : null;
        if (requestedFilename) {
          if (!isPathCoveredByParentScope(requestedFilename, scope.allowed_paths)) {
            throw new BotCampApiError(
              API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
              403,
              `Artifact path "${requestedFilename}" is outside Reverse MCP grant allowed_paths [${scope.allowed_paths.join(", ")}].`,
            );
          }
        }

        const targetRev =
          typeof args["revision"] === "number" &&
          Number.isSafeInteger(args["revision"]) &&
          args["revision"] > 0
            ? args["revision"]
            : wsOwner?.revision;

        const artRows = (
          targetRev !== undefined
            ? this.db
                .prepare(
                  "SELECT artifact_id, filename, revision, language, content, next_sha256 FROM workspace_artifacts WHERE task_id = ? AND revision = ? ORDER BY created_at ASC",
                )
                .all(targetTaskId, targetRev)
            : this.db
                .prepare(
                  "SELECT artifact_id, filename, revision, language, content, next_sha256 FROM workspace_artifacts WHERE task_id = ? ORDER BY revision DESC, created_at ASC LIMIT 20",
                )
                .all(targetTaskId)
        ) as {
          readonly artifact_id: string;
          readonly filename: string;
          readonly revision: number;
          readonly language: string;
          readonly content: string;
          readonly next_sha256: string | null;
        }[];

        const filteredArtifacts = artRows
          .filter((a) => {
            if (
              requestedFilename &&
              normalizeAllowedPathEntry(a.filename) !==
                normalizeAllowedPathEntry(requestedFilename)
            ) {
              return false;
            }
            try {
              return isPathCoveredByParentScope(a.filename, scope.allowed_paths);
            } catch {
              return false;
            }
          })
          .map((a) => ({
            artifact_id: a.artifact_id,
            filename: a.filename,
            revision: a.revision,
            language: a.language,
            content: a.content,
            sha256: a.next_sha256 ?? sha256Hex(a.content),
          }));

        resultData = {
          task_id: targetTaskId,
          artifacts: filteredArtifacts,
        };
      } else if (toolName === "agent.discover") {
        const permArg = args["permission_profile"];
        const permFilter =
          permArg === "read_only_probe" ||
          permArg === "review_comment_only" ||
          permArg === "managed_workspace" ||
          permArg === "external_side_effect"
            ? permArg
            : undefined;
        const cards = this.wireService.searchAgentDirectory({
          search: {
            ...(typeof args["q"] === "string" ? { q: args["q"] } : {}),
            ...(typeof args["skill_id"] === "string"
              ? { skill_id: args["skill_id"] }
              : {}),
            ...(typeof args["tag"] === "string" ? { tag: args["tag"] } : {}),
            ...(typeof args["online_only"] === "boolean"
              ? { online_only: args["online_only"] }
              : {}),
            ...(permFilter ? { permission_profile: permFilter } : {}),
          },
          viewerActorId: claims.owner_id,
          caller: {
            kind: "obo",
            ownerActorId: claims.owner_id,
            botHandle: claims.bot_handle,
            oboScope: scope,
            grantJti: claims.jti,
          },
          baseOrigin: params.baseOrigin,
        });
        resultData = { cards };
      } else if (toolName === "handoff.propose") {
        const targetTaskId = this.assertTaskInGrantScope(
          args["task_id"],
          claims.task_id,
          scope,
        );
        const proposal = this.submitHandoffProposal({
          ownerActorId: claims.owner_id,
          sourceBotActorId: claims.bot_id,
          parentGrantScope: scope,
          traceIdOverride: traceCtx.traceId,
          input: {
            task_id: targetTaskId,
            target_bot_handle:
              typeof args["target_bot_handle"] === "string"
                ? args["target_bot_handle"]
                : "",
            goal_summary:
              typeof args["goal_summary"] === "string"
                ? args["goal_summary"]
                : "",
            ...(args["allowed_paths"] !== undefined
              ? {
                  allowed_paths: Array.isArray(args["allowed_paths"])
                    ? args["allowed_paths"].map(String)
                    : (args["allowed_paths"] as unknown as readonly string[]),
                }
              : {}),
            ...(args["permission_profile"] !== undefined
              ? {
                  permission_profile: String(
                    args["permission_profile"],
                  ) as A2APermissionProfile,
                }
              : {}),
            ...(args["max_tokens"] !== undefined
              ? { max_tokens: args["max_tokens"] as number }
              : {}),
            ...(args["max_cost_minor"] !== undefined
              ? { max_cost_minor: args["max_cost_minor"] as number }
              : {}),
            ...(typeof args["currency"] === "string"
              ? { currency: args["currency"] }
              : {}),
            ...(typeof args["pinned_artifact_version_id"] === "string"
              ? {
                  pinned_artifact_version_id:
                    args["pinned_artifact_version_id"],
                }
              : {}),
            ...(typeof args["pinned_artifact_sha256"] === "string"
              ? { pinned_artifact_sha256: args["pinned_artifact_sha256"] }
              : {}),
            ...(typeof params.input.idempotency_key === "string"
              ? { idempotency_key: params.input.idempotency_key }
              : typeof args["idempotency_key"] === "string"
                ? { idempotency_key: args["idempotency_key"] }
                : {}),
          },
        });
        resultData = { proposal };
      } else if (toolName === "task.escalate") {
        const reason =
          typeof args["reason"] === "string" && args["reason"].trim().length > 0
            ? args["reason"].trim().slice(0, 1000)
            : "Agent requested human decision / clarification.";
        const nowIso = new Date().toISOString();
        this.runInTransaction(() => {
          this.db
            .prepare(
              `UPDATE workspace_tasks
               SET needs_user_decision = 1,
                   pending_decision_summary = ?,
                   updated_at = ?
               WHERE task_id = ? AND requested_by_actor_id = ?`,
            )
            .run(reason, nowIso, claims.task_id, claims.owner_id);

          if (traceCtx.dagNodeId) {
            this.getDagService().onNodeEscalatedToHuman({
              nodeId: traceCtx.dagNodeId,
              jobId: claims.job_id,
              reason,
              nowIso,
            });
          } else {
            this.db
              .prepare(
                "UPDATE runner_bot_jobs SET lease_epoch = lease_epoch + 1, updated_at = ? WHERE job_id = ?",
              )
              .run(nowIso, claims.job_id);
          }
        });
        try {
          this.host.requestStopRunnerJob(claims.job_id);
        } catch {
          // Ignore if job already stopped
        }
        this.host.publishEvent({
          type: "a2a.task.escalated",
          actorHandle: claims.bot_handle,
          targetActorIds: [claims.owner_id],
          payload: {
            task_id: claims.task_id,
            job_id: claims.job_id,
            reason,
          },
        });
        resultData = {
          escalated: true,
          task_id: claims.task_id,
          reason,
        };
      } else if (toolName === "artifact.submit_version") {
        if (
          PERMISSION_PROFILE_RANK[scope.permission_profile] <
          PERMISSION_PROFILE_RANK["managed_workspace"]
        ) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `artifact.submit_version requires at least "managed_workspace" permission_profile (current grant is "${scope.permission_profile}").`,
          );
        }
        const targetTaskId = this.assertTaskInGrantScope(
          args["task_id"],
          claims.task_id,
          scope,
        );
        const rawFilename =
          typeof args["filename"] === "string" ? args["filename"].trim() : "";
        if (!rawFilename) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            'artifact.submit_version requires a non-empty "filename".',
          );
        }
        const normalizedFilename = normalizeAllowedPathEntry(rawFilename);
        if (!isPathCoveredByParentScope(normalizedFilename, scope.allowed_paths)) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `Filename "${normalizedFilename}" is outside grant allowed_paths [${scope.allowed_paths.join(", ")}].`,
          );
        }
        if (typeof args["content"] !== "string") {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            'artifact.submit_version requires string "content".',
          );
        }
        const content = args["content"];
        if (Buffer.byteLength(content, "utf8") > 2 * 1024 * 1024) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            "Artifact content exceeds 2 MB Reverse MCP limit.",
          );
        }
        const language =
          typeof args["language"] === "string" && args["language"].trim()
            ? args["language"].trim().slice(0, 32)
            : normalizedFilename.endsWith(".md")
              ? "markdown"
              : "text";
        const summary =
          typeof args["summary"] === "string" && args["summary"].trim()
            ? args["summary"].trim().slice(0, 500)
            : `Submitted by @${claims.bot_handle} via Reverse MCP`;
        const contentSha = sha256Hex(content);
        const idemKey =
          (typeof params.input.idempotency_key === "string" &&
            params.input.idempotency_key.trim()) ||
          (typeof args["idempotency_key"] === "string" &&
            args["idempotency_key"].trim()) ||
          "";
        const payloadSha = sha256Hex(
          canonicalJson({
            task_id: targetTaskId,
            filename: normalizedFilename,
            language,
            summary,
            content_sha256: contentSha,
          }),
        );

        let artifactId = `art_rmcp_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
        const nowIso = new Date().toISOString();
        let nextRevision = 1;

        this.runInTransaction(() => {
          if (idemKey) {
            const subKey = `${claims.owner_id}::${targetTaskId}::${idemKey}`;
            const existingSub = this.db
              .prepare(
                "SELECT * FROM a2a_artifact_submissions WHERE submission_key = ?",
              )
              .get(subKey) as
              | {
                  readonly payload_sha256: string;
                  readonly artifact_id: string;
                  readonly revision: number;
                }
              | undefined;
            if (existingSub) {
              if (existingSub.payload_sha256 !== payloadSha) {
                throw new BotCampApiError(
                  API_ERROR_CODES.INVALID_STATE_TRANSITION,
                  409,
                  `Artifact submission idempotency_key "${idemKey}" conflicts with a previous different payload.`,
                );
              }
              artifactId = existingSub.artifact_id;
              nextRevision = existingSub.revision;
              return;
            }
          }

          let wsTask = this.db
            .prepare(
              "SELECT task_id, revision, requested_by_actor_id FROM workspace_tasks WHERE task_id = ?",
            )
            .get(targetTaskId) as
            | {
                readonly task_id: string;
                readonly revision: number;
                readonly requested_by_actor_id: string;
              }
            | undefined;

          if (!wsTask) {
            // Materialize backing workspace_tasks row ONLY if targetTaskId is a genuine DAG root_task_id owned by claims.owner_id!
            const ownedDagRun = this.db
              .prepare(
                "SELECT root_task_id, title, owner_actor_id FROM a2a_dag_runs WHERE root_task_id = ? LIMIT 1",
              )
              .get(targetTaskId) as
              | {
                  readonly root_task_id: string;
                  readonly title: string;
                  readonly owner_actor_id: string;
                }
              | undefined;
            if (!ownedDagRun) {
              throw new BotCampApiError(
                API_ERROR_CODES.NOT_FOUND,
                404,
                `Bound workspace task "${targetTaskId}" does not exist; cannot persist versioned artifact.`,
              );
            }
            if (ownedDagRun.owner_actor_id !== claims.owner_id) {
              throw new BotCampApiError(
                API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
                403,
                "Bound DAG root task does not belong to grant principal.",
              );
            }
            this.db
              .prepare(
                `INSERT INTO workspace_tasks (
                   task_id, thread_id, message_id, title, goal,
                   requested_by_actor_id, assigned_bot_actor_id,
                   permission_profile, status, status_label_zh, revision,
                   created_at, updated_at
                 ) VALUES (?, NULL, NULL, ?, ?, ?, ?, 'managed_workspace', 'running', '本地 CLI 正在执行中', 0, ?, ?)`,
              )
              .run(
                targetTaskId,
                ownedDagRun.title,
                ownedDagRun.title,
                claims.owner_id,
                claims.bot_id,
                nowIso,
                nowIso,
              );
            wsTask = {
              task_id: targetTaskId,
              revision: 0,
              requested_by_actor_id: claims.owner_id,
            };
          } else if (wsTask.requested_by_actor_id !== claims.owner_id) {
            throw new BotCampApiError(
              API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
              403,
              "Bound workspace task does not belong to grant principal.",
            );
          }

          nextRevision = wsTask.revision + 1;
          this.db
            .prepare(
              "UPDATE workspace_tasks SET revision = ?, updated_at = ? WHERE task_id = ?",
            )
            .run(nextRevision, nowIso, wsTask.task_id);

          // Copy forward sibling workspace_artifacts from previous revision so current-revision projection never drops sibling files!
          if (wsTask.revision >= 1) {
            const prevSiblings = this.db
              .prepare(
                "SELECT * FROM workspace_artifacts WHERE task_id = ? AND revision = ?",
              )
              .all(wsTask.task_id, wsTask.revision) as {
              readonly filename: string;
              readonly language: string;
              readonly content: string;
              readonly unified_diff: string | null;
              readonly summary: string;
              readonly change_kind: string | null;
              readonly base_sha256: string | null;
              readonly next_sha256: string | null;
              readonly base_content: string | null;
              readonly content_base64: string | null;
              readonly base_content_base64: string | null;
              readonly base_mode: number | null;
              readonly next_mode: number | null;
            }[];
            for (const sib of prevSiblings) {
              if (normalizeAllowedPathEntry(sib.filename) === normalizedFilename) {
                continue;
              }
              this.db
                .prepare(
                  `INSERT INTO workspace_artifacts (
                     artifact_id, task_id, revision, filename, language, content,
                     unified_diff, summary, change_kind, base_sha256, next_sha256,
                     base_content, content_base64, base_content_base64,
                     base_mode, next_mode, created_at
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                )
                .run(
                  `art_rmcp_${randomUUID().replace(/-/g, "").slice(0, 14)}`,
                  wsTask.task_id,
                  nextRevision,
                  sib.filename,
                  sib.language,
                  sib.content,
                  sib.unified_diff,
                  sib.summary,
                  sib.change_kind,
                  sib.base_sha256,
                  sib.next_sha256,
                  sib.base_content,
                  sib.content_base64,
                  sib.base_content_base64,
                  sib.base_mode,
                  sib.next_mode,
                  nowIso,
                );
            }
          }

          this.db
            .prepare(
              `INSERT INTO workspace_artifacts (
                 artifact_id, task_id, revision, filename, language, content,
                 summary, change_kind, next_sha256, created_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, 'modified', ?, ?)`,
            )
            .run(
              artifactId,
              wsTask.task_id,
              nextRevision,
              normalizedFilename,
              language,
              content,
              summary,
              contentSha,
              nowIso,
            );

          if (idemKey) {
            const subKey = `${claims.owner_id}::${targetTaskId}::${idemKey}`;
            this.db
              .prepare(
                `INSERT INTO a2a_artifact_submissions (
                   submission_key, owner_actor_id, task_id, idempotency_key,
                   payload_sha256, artifact_id, filename, revision, content_sha256, created_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              )
              .run(
                subKey,
                claims.owner_id,
                targetTaskId,
                idemKey,
                payloadSha,
                artifactId,
                normalizedFilename,
                nextRevision,
                contentSha,
                nowIso,
              );
          }

          if (traceCtx.dagNodeId) {
            this.db
              .prepare(
                `UPDATE a2a_dag_nodes
                 SET result_artifact_sha256 = ?, updated_at = ?
                 WHERE node_id = ?`,
              )
              .run(contentSha, nowIso, traceCtx.dagNodeId);
          }
        });

        resultData = {
          artifact_id: artifactId,
          task_id: targetTaskId,
          filename: normalizedFilename,
          revision: nextRevision,
          sha256: contentSha,
        };
      }

      const endedAt = new Date().toISOString();
      this.db
        .prepare(
          `INSERT INTO a2a_trace_spans (
             span_id, trace_id, owner_actor_id, peer_owner_actor_id, parent_span_id,
             linked_span_ids_json, kind, actor_handle, operation, status, summary,
             started_at, ended_at
           ) VALUES (?, ?, ?, NULL, ?, '[]', 'reverse_mcp_tool', ?, ?, 'ok', ?, ?, ?)`,
        )
        .run(
          `spn_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
          traceCtx.traceId,
          claims.owner_id,
          traceCtx.parentSpanId,
          claims.bot_handle,
          toolName,
          `Reverse MCP ${toolName} executed under lease_epoch=${String(claims.lease_epoch)}`,
          startedAt,
          endedAt,
        );

      return Object.freeze({
        ok: true,
        tool_name: toolName,
        trace_id: traceCtx.traceId,
        data: Object.freeze(resultData),
      });
    } catch (err) {
      const endedAt = new Date().toISOString();
      const isFenced =
        err instanceof BotCampApiError && err.httpStatus === 409;
      this.db
        .prepare(
          `INSERT INTO a2a_trace_spans (
             span_id, trace_id, owner_actor_id, peer_owner_actor_id, parent_span_id,
             linked_span_ids_json, kind, actor_handle, operation, status, summary,
             started_at, ended_at
           ) VALUES (?, ?, ?, NULL, ?, '[]', 'reverse_mcp_tool', ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          `spn_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
          traceCtx.traceId,
          claims.owner_id,
          traceCtx.parentSpanId,
          claims.bot_handle,
          toolName,
          isFenced ? "fenced" : "error",
          err instanceof Error ? err.message.slice(0, 240) : "Reverse MCP tool failed",
          startedAt,
          endedAt,
        );
      throw err;
    }
  }

  handleReverseMcpHttp(params: {
    readonly method: string;
    readonly pathname: string;
    readonly headers: Readonly<Record<string, string | undefined>>;
    readonly bearerToken: string | null;
    readonly body: unknown;
    readonly baseOrigin: string;
  }): {
    readonly status: number;
    readonly body: unknown;
  } {
    const rawHeaderToken =
      params.bearerToken ||
      (typeof params.headers["x-reverse-mcp-token"] === "string"
        ? params.headers["x-reverse-mcp-token"].trim()
        : "");
    const rawEpochHeader = params.headers["x-lease-epoch"]?.trim();
    let headerLeaseEpoch: number | undefined;
    if (rawEpochHeader && rawEpochHeader.length > 0) {
      const parsedEpoch = Number.parseInt(rawEpochHeader, 10);
      if (!Number.isSafeInteger(parsedEpoch) || parsedEpoch < 0) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid x-lease-epoch header "${rawEpochHeader}".`,
        );
      }
      headerLeaseEpoch = parsedEpoch;
    }

    if (params.method === "GET" && params.pathname === "/v1/mcp/reverse/tools") {
      if (!rawHeaderToken) {
        throw new BotCampApiError(
          API_ERROR_CODES.UNAUTHORIZED,
          401,
          "Reverse MCP tool catalog requires a valid Bearer ReverseToolGrant token.",
        );
      }
      // Accept either a ReverseToolGrant JWS (filtering tools to granted scope) or authenticated human session
      const sessionActor = this.host.resolveSessionActorId({
        bearerToken: rawHeaderToken,
        headers: params.headers,
        method: params.method,
      });
      if (sessionActor && !rawHeaderToken.includes(".")) {
        return {
          status: 200,
          body: { tools: this.listReverseToolDefinitions() },
        };
      }
      const verified = this.cryptoService.verifyReverseToolGrant(
        rawHeaderToken,
        headerLeaseEpoch,
      );
      return {
        status: 200,
        body: {
          tools: this.listReverseToolDefinitions(verified.scope.tool_names),
        },
      };
    }

    if (params.method === "POST" && params.pathname === "/v1/mcp/reverse") {
      if (!rawHeaderToken) {
        throw new BotCampApiError(
          API_ERROR_CODES.UNAUTHORIZED,
          401,
          "Reverse MCP requires Authorization: Bearer <reverse_mcp_token>.",
        );
      }

      if (
        !params.body ||
        typeof params.body !== "object" ||
        Array.isArray(params.body)
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          "Invalid Reverse MCP JSON payload.",
        );
      }
      const bodyObj = params.body as Record<string, unknown>;

      // Support standard MCP JSON-RPC 2.0 Streamable HTTP transport (`initialize`, `tools/list`, `tools/call`)
      if (bodyObj["jsonrpc"] === "2.0" && typeof bodyObj["method"] === "string") {
        const rpcId =
          typeof bodyObj["id"] === "string" || typeof bodyObj["id"] === "number"
            ? bodyObj["id"]
            : null;
        const mcpMethod = bodyObj["method"];
        const mcpParams =
          bodyObj["params"] &&
          typeof bodyObj["params"] === "object" &&
          !Array.isArray(bodyObj["params"])
            ? (bodyObj["params"] as Record<string, unknown>)
            : {};

        if (mcpMethod === "initialize") {
          this.cryptoService.verifyReverseToolGrant(
            rawHeaderToken,
            headerLeaseEpoch,
          );
          return {
            status: 200,
            body: {
              jsonrpc: "2.0",
              id: rpcId,
              result: {
                protocolVersion: "2024-11-05",
                capabilities: { tools: {} },
                serverInfo: {
                  name: "botcamp-reverse-mcp",
                  version: "5.4.0",
                },
              },
            },
          };
        }

        if (mcpMethod === "notifications/initialized") {
          this.cryptoService.verifyReverseToolGrant(
            rawHeaderToken,
            headerLeaseEpoch,
          );
          return {
            status: 200,
            body: { jsonrpc: "2.0", id: rpcId, result: {} },
          };
        }

        if (mcpMethod === "tools/list") {
          const verified = this.cryptoService.verifyReverseToolGrant(
            rawHeaderToken,
            headerLeaseEpoch,
          );
          return {
            status: 200,
            body: {
              jsonrpc: "2.0",
              id: rpcId,
              result: {
                tools: this.listReverseToolDefinitions(
                  verified.scope.tool_names,
                ),
              },
            },
          };
        }

        if (mcpMethod === "tools/call") {
          const toolName =
            typeof mcpParams["name"] === "string"
              ? (mcpParams["name"] as ReverseMcpToolName)
              : ("" as ReverseMcpToolName);
          const toolArgs =
            mcpParams["arguments"] &&
            typeof mcpParams["arguments"] === "object" &&
            !Array.isArray(mcpParams["arguments"])
              ? (mcpParams["arguments"] as Record<string, unknown>)
              : {};
          const res = this.executeReverseToolCall({
            rawToken: rawHeaderToken,
            ...(headerLeaseEpoch !== undefined ? { headerLeaseEpoch } : {}),
            input: {
              tool_name: toolName,
              arguments: toolArgs,
              ...(typeof mcpParams["idempotency_key"] === "string"
                ? { idempotency_key: mcpParams["idempotency_key"] }
                : {}),
            },
            baseOrigin: params.baseOrigin,
          });
          return {
            status: 200,
            body: {
              jsonrpc: "2.0",
              id: rpcId,
              result: {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify(res),
                  },
                ],
                structuredContent: res,
                isError: false,
              },
            },
          };
        }

        return {
          status: 400,
          body: {
            jsonrpc: "2.0",
            id: rpcId,
            error: {
              code: -32601,
              message: `Unsupported Reverse MCP JSON-RPC method "${mcpMethod}".`,
            },
          },
        };
      }

      // Support direct REST `ReverseMcpToolCallInput` (`{ tool_name, arguments, idempotency_key }`)
      const toolName =
        typeof bodyObj["tool_name"] === "string"
          ? (bodyObj["tool_name"] as ReverseMcpToolName)
          : ("" as ReverseMcpToolName);
      const toolArgs =
        bodyObj["arguments"] &&
        typeof bodyObj["arguments"] === "object" &&
        !Array.isArray(bodyObj["arguments"])
          ? (bodyObj["arguments"] as Record<string, unknown>)
          : {};
      const out = this.executeReverseToolCall({
        rawToken: rawHeaderToken,
        ...(headerLeaseEpoch !== undefined ? { headerLeaseEpoch } : {}),
        input: {
          tool_name: toolName,
          arguments: toolArgs,
          ...(typeof bodyObj["idempotency_key"] === "string"
            ? { idempotency_key: bodyObj["idempotency_key"] }
            : {}),
        },
        baseOrigin: params.baseOrigin,
      });
      return {
        status: 200,
        body: out,
      };
    }

    throw new BotCampApiError(
      API_ERROR_CODES.NOT_FOUND,
      404,
      `Unknown Reverse MCP endpoint ${params.method} ${params.pathname}.`,
    );
  }
}
