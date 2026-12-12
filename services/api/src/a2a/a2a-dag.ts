import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  API_ERROR_CODES,
  BotCampApiError,
  type A2ADagJoinMode,
  type A2ADagNodeAttemptView,
  type A2ADagNodeState,
  type A2ADagNodeView,
  type A2ADagRunView,
  type A2AHandoffScope,
  type A2AMoney,
  type A2APermissionProfile,
  type A2ATraceSpanView,
  type CreateA2ADagRunInput,
} from "@botcamp/contracts";
import {
  computeScopeSha256,
  isValidPersistedHandoffScope,
  safeJsonParse,
  scrubOutboundA2AText,
  sha256Hex,
  type A2AActorRow,
  type A2AStoreHost,
} from "./a2a-schema.js";
import type { A2AWireAndCardsService } from "./a2a-wire-cards.js";

interface DagRunRow {
  readonly run_id: string;
  readonly root_task_id: string;
  readonly title: string;
  readonly trace_id: string;
  readonly owner_actor_id: string;
  readonly max_depth: number;
  readonly max_nodes: number;
  readonly max_parallel: number;
  readonly total_budget_tokens: number;
  readonly status:
    | "running"
    | "waiting_runner"
    | "completed"
    | "failed"
    | "canceled";
  readonly aggregated_summary: string | null;
  readonly deadline_at: string;
  readonly created_at: string;
  readonly updated_at: string;
}

interface DagNodeRow {
  readonly node_id: string;
  readonly run_id: string;
  readonly node_key: string;
  readonly seq_order: number;
  readonly label: string;
  readonly role_tag: string;
  readonly primary_bot_handle: string;
  readonly active_bot_handle: string;
  readonly fallback_bot_handles_json: string;
  readonly dependency_node_ids_json: string;
  readonly depth: number;
  readonly permission_profile: A2APermissionProfile;
  readonly allocated_tokens: number;
  readonly join_mode: A2ADagJoinMode;
  readonly min_success: number;
  readonly state: A2ADagNodeState;
  readonly prompt: string;
  readonly result_summary: string | null;
  readonly result_artifact_sha256: string | null;
  readonly failed_branches_disclosure_json: string;
  readonly active_runner_job_id: string | null;
  readonly granted_scope_json: string | null;
  readonly granted_scope_sha256?: string | null;
  readonly failure_origin:
    | "execution"
    | "join_unsatisfied"
    | "deadline_expired"
    | null;
  readonly updated_at: string;
}

interface DagAttemptRow {
  readonly attempt_id: string;
  readonly node_id: string;
  readonly run_id: string;
  readonly attempt_no: number;
  readonly assigned_bot_handle: string;
  readonly is_fallback: number;
  readonly runner_job_id: string | null;
  readonly lease_owner: string | null;
  readonly lease_epoch: number;
  readonly lease_expires_at: string | null;
  readonly heartbeat_at: string | null;
  readonly span_id: string;
  readonly parent_span_id: string | null;
  readonly linked_span_ids_json: string;
  readonly status:
    | "running"
    | "succeeded"
    | "failed"
    | "fenced_stale"
    | "canceled";
  readonly output_summary: string | null;
  readonly output_sha256: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface TraceSpanRow {
  readonly span_id: string;
  readonly trace_id: string;
  readonly owner_actor_id: string;
  readonly peer_owner_actor_id: string | null;
  readonly parent_span_id: string | null;
  readonly linked_span_ids_json: string;
  readonly kind:
    | "negotiation_turn"
    | "a2a_rpc"
    | "reverse_mcp_tool"
    | "dag_node_attempt"
    | "settlement_verify";
  readonly actor_handle: string;
  readonly operation: string;
  readonly status: "ok" | "running" | "error" | "fenced";
  readonly summary: string;
  readonly started_at: string;
  readonly ended_at: string | null;
}

function stripEchoedBranchDisclosures(rawText: string): string {
  if (
    !rawText.includes("- [未成功分支披露]:") &&
    !rawText.includes("（部分分支异常披露：")
  ) {
    return rawText;
  }
  let out = rawText.replace(/\r\n?/g, "\n");
  // 1. Inline pipe-delimited bullet: ` | - [未成功分支披露]: ...` or leading `- [未成功分支披露]: ... | - [`
  out = out.replace(
    /[ \t]*\|[ \t]*- \[未成功分支披露\]:(?:(?![ \t]*\|[ \t]*- \[)[^\n])*(?:\n[ \t]*— (?:(?![ \t]*\|[ \t]*- \[)[^\n])*)?/gu,
    "",
  );
  out = out.replace(
    /(?:^|\n)- \[未成功分支披露\]:(?:(?![ \t]*\|[ \t]*- \[)[^\n])*(?:\n[ \t]*— (?:(?![ \t]*\|[ \t]*- \[)[^\n])*)?[ \t]*\|[ \t]*(?=- \[)/gu,
    (m) => (m.startsWith("\n") ? "\n" : ""),
  );
  // 2. Line-start, newline-preceded, or space-preceded `- [未成功分支披露]: ...` (supports labels containing `|` like `Review | QA`)
  out = out.replace(
    /(?:[ \t]+|\n+|^)- \[未成功分支披露\]:(?:(?![ \t]*\|[ \t]*- \[)[^\n])*(?:\n[ \t]*— (?:(?![ \t]*\|[ \t]*- \[)[^\n])*)?/gu,
    "",
  );
  out = out.replace(/[ \t]*（部分分支异常披露：[^）\n]*）/gu, "");
  return out.replace(/\n{3,}/gu, "\n\n").trim();
}

export class A2ADagAndTraceService {
  private readonly db: DatabaseSync;
  private readonly runInTransaction: <T>(fn: () => T) => T;
  private readonly host: A2AStoreHost;
  private readonly wireService: A2AWireAndCardsService;

  constructor(params: {
    readonly db: DatabaseSync;
    readonly runInTransaction: <T>(fn: () => T) => T;
    readonly host: A2AStoreHost;
    readonly wireService: A2AWireAndCardsService;
  }) {
    this.db = params.db;
    this.runInTransaction = params.runInTransaction;
    this.host = params.host;
    this.wireService = params.wireService;
    this.db.function("__a2a_before_deadline", (deadlineIso) => {
      if (typeof deadlineIso !== "string") return 0;
      const deadlineMs = Date.parse(deadlineIso);
      return Number.isFinite(deadlineMs) && deadlineMs > Date.now() ? 1 : 0;
    });
  }

  private collectOwnerPrivateSecrets(ownerActorId: string): {
    readonly phrases: readonly string[];
    readonly reserves: readonly A2AMoney[];
  } {
    const phrases: string[] = [];
    const reserves: A2AMoney[] = [];
    const ownerRow = this.db
      .prepare(
        "SELECT gatekeeper_rules FROM platform_actors WHERE actor_id = ?",
      )
      .get(ownerActorId) as
      | { readonly gatekeeper_rules?: string | null }
      | undefined;
    if (ownerRow?.gatekeeper_rules?.trim()) {
      phrases.push(ownerRow.gatekeeper_rules.trim());
    }
    const intakeRows = this.db
      .prepare(
        "SELECT reject_rules FROM public_intake_links WHERE host_actor_id = ?",
      )
      .all(ownerActorId) as { readonly reject_rules: string }[];
    for (const ir of intakeRows) {
      if (ir.reject_rules?.trim()) {
        phrases.push(ir.reject_rules.trim());
      }
    }
    const mem = this.host.getCliMemoryPrivateText?.(ownerActorId);
    if (mem && mem.trim()) {
      phrases.push(mem.trim());
    }
    const botMems = this.db
      .prepare(
        "SELECT rule_text FROM platform_bot_memories WHERE owner_actor_id = ?",
      )
      .all(ownerActorId) as { readonly rule_text: string }[];
    for (const m of botMems) {
      if (m.rule_text?.trim()) phrases.push(m.rule_text.trim());
    }
    const pricingRows = this.db
      .prepare(
        `SELECT title, clause_text, effect_json FROM commercial_pricing_rules
         WHERE owner_actor_id = ?
           AND (visibility = 'internal_guardrail_only' OR category = 'min_price_floor')`,
      )
      .all(ownerActorId) as {
      readonly title: string;
      readonly clause_text: string;
      readonly effect_json?: string | null;
    }[];
    for (const pr of pricingRows) {
      if (pr.title?.trim()) phrases.push(pr.title.trim());
      if (pr.clause_text?.trim()) phrases.push(pr.clause_text.trim());
      if (pr.effect_json) {
        const eff = safeJsonParse<{
          readonly min_price_minor?: number;
          readonly currency?: string;
        } | null>(pr.effect_json, null);
        if (
          eff &&
          typeof eff.min_price_minor === "number" &&
          Number.isSafeInteger(eff.min_price_minor) &&
          eff.min_price_minor > 0
        ) {
          reserves.push({
            amount_minor: eff.min_price_minor,
            currency:
              typeof eff.currency === "string" && eff.currency.trim()
                ? eff.currency.trim().toUpperCase()
                : "CNY",
          });
        }
      }
    }
    return { phrases, reserves };
  }

  private hasNonTerminalTransitiveAncestor(node: DagNodeRow): boolean {
    const initialDeps = safeJsonParse<string[]>(
      node.dependency_node_ids_json,
      [],
    );
    if (initialDeps.length === 0) {
      return false;
    }
    const queue = [...initialDeps];
    const visited = new Set<string>(initialDeps);
    while (queue.length > 0) {
      const ancId = queue.shift();
      if (!ancId) continue;
      const anc = this.db
        .prepare(
          "SELECT state, dependency_node_ids_json FROM a2a_dag_nodes WHERE node_id = ?",
        )
        .get(ancId) as
        | {
            readonly state: A2ADagNodeState;
            readonly dependency_node_ids_json: string;
          }
        | undefined;
      if (!anc) continue;
      if (
        anc.state !== "succeeded" &&
        anc.state !== "failed" &&
        anc.state !== "canceled"
      ) {
        return true;
      }
      for (const parentId of safeJsonParse<string[]>(
        anc.dependency_node_ids_json,
        [],
      )) {
        if (!visited.has(parentId)) {
          visited.add(parentId);
          queue.push(parentId);
        }
      }
    }
    return false;
  }

  private computeLiveFailedDisclosuresForNode(
    node: DagNodeRow,
    visited: Set<string> = new Set<string>(),
  ): readonly string[] {
    if (visited.has(node.node_id)) {
      return [];
    }
    visited.add(node.node_id);
    const depIds = safeJsonParse<string[]>(node.dependency_node_ids_json, []);
    if (depIds.length === 0) {
      return [];
    }
    const disclosures: string[] = [];
    const seenDisc = new Set<string>();
    for (const depId of depIds) {
      const d = this.db
        .prepare("SELECT * FROM a2a_dag_nodes WHERE node_id = ?")
        .get(depId) as DagNodeRow | undefined;
      if (!d) continue;
      if (d.state === "failed" || d.state === "canceled") {
        const cleanSummary = d.result_summary
          ? d.result_summary.replace(/\s+/g, " ").trim().slice(0, 120)
          : "";
        const line = `${d.label} (@${d.active_bot_handle}): ${d.state}${cleanSummary ? ` — ${cleanSummary}` : ""}`;
        if (!seenDisc.has(line)) {
          seenDisc.add(line);
          disclosures.push(line);
        }
      } else if (d.state === "succeeded") {
        for (const upstreamLine of this.computeLiveFailedDisclosuresForNode(
          d,
          visited,
        )) {
          if (!seenDisc.has(upstreamLine)) {
            seenDisc.add(upstreamLine);
            disclosures.push(upstreamLine);
          }
        }
      }
    }
    return disclosures;
  }

  getDagNodeEffectiveGrant(dagNodeId: string): {
    readonly runId: string;
    readonly runOwnerId: string;
    readonly rootTaskId: string;
    readonly runStatus: DagRunRow["status"];
    readonly deadlineAt: string;
    readonly nodeId: string;
    readonly state: A2ADagNodeState;
    readonly activeRunnerJobId: string | null;
    readonly permissionProfile: A2APermissionProfile;
    readonly allocatedTokens: number;
    readonly grantedScope: A2AHandoffScope | null;
    readonly hasCorruptedGrant: boolean;
  } | null {
    const row = this.db
      .prepare(
      `SELECT n.node_id, n.run_id, n.state, n.active_runner_job_id, n.permission_profile, n.allocated_tokens,
              n.granted_scope_json, n.granted_scope_sha256, n.proposal_linked,
              r.owner_actor_id, r.root_task_id, r.status AS run_status, r.deadline_at
       FROM a2a_dag_nodes n
       JOIN a2a_dag_runs r ON r.run_id = n.run_id
       WHERE n.node_id = ?`,
    )
      .get(dagNodeId) as
      | {
          readonly node_id: string;
          readonly run_id: string;
          readonly state: A2ADagNodeState;
          readonly active_runner_job_id: string | null;
          readonly permission_profile: A2APermissionProfile;
          readonly allocated_tokens: number;
          readonly granted_scope_json: string | null;
          readonly granted_scope_sha256: string | null;
          readonly proposal_linked?: number;
          readonly owner_actor_id: string;
          readonly root_task_id: string;
          readonly run_status: DagRunRow["status"];
          readonly deadline_at: string;
        }
      | undefined;
    if (!row) {
      return null;
    }
    const linkedProp = this.db
      .prepare(
        `SELECT dispatched_dag_node_id, dispatched_handoff_id, status, requested_scope_json, policy_decision_json, initial_policy_decision_json
         FROM a2a_handoff_proposals
         WHERE dispatched_dag_node_id = ? OR dispatched_handoff_id = ?
         ORDER BY CASE WHEN dispatched_dag_node_id = ? AND dispatched_handoff_id = ? THEN 0 ELSE 1 END ASC
         LIMIT 1`,
      )
      .get(row.node_id, row.run_id, row.node_id, row.run_id) as
      | {
          readonly dispatched_dag_node_id: string | null;
          readonly dispatched_handoff_id: string | null;
          readonly status: string;
          readonly requested_scope_json: string;
          readonly policy_decision_json: string;
          readonly initial_policy_decision_json?: string | null;
        }
      | undefined;

    const parsedGrant = row.granted_scope_json
      ? safeJsonParse<unknown>(row.granted_scope_json, null)
      : null;

    let hasCorruptedGrant =
      (row.granted_scope_json !== null &&
        (!isValidPersistedHandoffScope(parsedGrant) ||
          !row.granted_scope_sha256)) ||
      (row.granted_scope_json === null && row.granted_scope_sha256 !== null) ||
      ((row.proposal_linked ?? 0) === 1 && !linkedProp);

    // Proposal-linked DAG nodes MUST ALWAYS carry intact dual dispatch links (`node_id` AND `run_id`), `granted_scope_json`, AND `granted_scope_sha256` matching an `allow` approved policy decision!
    if (linkedProp) {
      if (
        linkedProp.dispatched_dag_node_id !== row.node_id ||
        linkedProp.dispatched_handoff_id !== row.run_id ||
        row.granted_scope_json === null ||
        !row.granted_scope_sha256 ||
        !isValidPersistedHandoffScope(parsedGrant) ||
        (linkedProp.status !== "auto_dispatched" &&
          linkedProp.status !== "human_approved_dispatched")
      ) {
        hasCorruptedGrant = true;
      }
    }

    if (!hasCorruptedGrant && isValidPersistedHandoffScope(parsedGrant)) {
      const actualScopeSha = computeScopeSha256(parsedGrant);
      if (
        !row.granted_scope_sha256 ||
        row.granted_scope_sha256 !== actualScopeSha
      ) {
        hasCorruptedGrant = true;
      }
      if (linkedProp) {
        const reqScope = safeJsonParse<unknown>(
          linkedProp.requested_scope_json,
          null,
        );
        const approvedDecision = safeJsonParse<{
          readonly decision?: string;
          readonly scope_sha256?: string;
        } | null>(linkedProp.policy_decision_json, null);
        const initDecision = linkedProp.initial_policy_decision_json
          ? safeJsonParse<{
              readonly decision?: string;
              readonly scope_sha256?: string;
            } | null>(linkedProp.initial_policy_decision_json, null)
          : null;
        if (
          !isValidPersistedHandoffScope(reqScope) ||
          computeScopeSha256(reqScope) !== actualScopeSha ||
          approvedDecision?.decision !== "allow" ||
          !approvedDecision?.scope_sha256 ||
          approvedDecision.scope_sha256 !== actualScopeSha ||
          (initDecision !== null &&
            (initDecision.decision === "deny" ||
              !initDecision.scope_sha256 ||
              initDecision.scope_sha256 !== actualScopeSha))
        ) {
          hasCorruptedGrant = true;
        }
      }
    }
    const grantedScope =
      !hasCorruptedGrant && isValidPersistedHandoffScope(parsedGrant)
        ? parsedGrant
        : null;
    return Object.freeze({
      runId: row.run_id,
      runOwnerId: row.owner_actor_id,
      rootTaskId: row.root_task_id,
      runStatus: row.run_status,
      deadlineAt: row.deadline_at,
      nodeId: row.node_id,
      state: row.state,
      activeRunnerJobId: row.active_runner_job_id,
      permissionProfile: row.permission_profile,
      allocatedTokens: row.allocated_tokens,
      grantedScope: hasCorruptedGrant ? null : grantedScope,
      hasCorruptedGrant,
    });
  }

  isRunnerJobClaimableForNode(dagNodeId: string, jobId: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1
         FROM a2a_dag_nodes n
         JOIN a2a_dag_runs r ON r.run_id = n.run_id
         JOIN a2a_dag_attempts a
           ON a.node_id = n.node_id
          AND a.runner_job_id = ?
         WHERE n.node_id = ?
           AND n.state = 'running'
           AND n.active_runner_job_id = ?
           AND a.status = 'running'
           AND r.status IN ('running', 'waiting_runner')
           AND __a2a_before_deadline(r.deadline_at) = 1
         LIMIT 1`,
      )
      .get(jobId, dagNodeId, jobId);
    return row !== undefined;
  }

  private stopRunnerJobWithFallback(jobId: string): void {
    try {
      this.host.requestStopRunnerJob(jobId);
    } catch {
      try {
        const fbIso = new Date().toISOString();
        this.db
          .prepare(
            `UPDATE runner_bot_jobs
             SET status = CASE WHEN status = 'queued' THEN 'stopped' ELSE 'stop_requested' END,
                 terminal_action = CASE WHEN status = 'queued' THEN 'stopped' ELSE terminal_action END,
                 lease_epoch = COALESCE(lease_epoch, 0) + 1,
                 updated_at = ?
             WHERE job_id = ?
               AND status IN ('queued', 'claimed', 'running')`,
          )
          .run(fbIso, jobId);
        this.db
          .prepare(
            "UPDATE platform_task_scoped_grants SET revoked_at = COALESCE(revoked_at, ?) WHERE job_id = ?",
          )
          .run(fbIso, jobId);
      } catch {
        // Ignore if connection is closing
      }
    }
  }

  private resolveAuthorizedBot(
    ownerActorId: string,
    botHandleOrId: string,
  ): A2AActorRow {
    const clean = botHandleOrId.trim().replace(/^@/, "");
    if (!clean) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "DAG node bot handle cannot be empty.",
      );
    }
    const bot = this.db
      .prepare(
        "SELECT * FROM platform_actors WHERE kind = 'bot' AND (lower(handle) = lower(?) OR actor_id = ?)",
      )
      .get(clean, clean) as A2AActorRow | undefined;
    if (!bot) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `DAG Bot "${botHandleOrId}" not found.`,
      );
    }
    const allowed =
      bot.owner_actor_id === null ||
      bot.owner_actor_id === ownerActorId ||
      this.wireService.isBotPubliclyDiscoverable(bot);
    if (!allowed) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `DAG node cannot assign private third-party Bot "@${bot.handle}".`,
      );
    }
    return bot;
  }

  private hydrateAttemptRow(row: DagAttemptRow): A2ADagNodeAttemptView {
    return Object.freeze({
      attempt_id: row.attempt_id,
      node_id: row.node_id,
      attempt_no: row.attempt_no,
      assigned_bot_handle: row.assigned_bot_handle,
      is_fallback: row.is_fallback === 1,
      lease_owner: row.lease_owner,
      lease_epoch: row.lease_epoch,
      lease_expires_at: row.lease_expires_at,
      heartbeat_at: row.heartbeat_at,
      span_id: row.span_id,
      parent_span_id: row.parent_span_id,
      linked_span_ids: Object.freeze(
        safeJsonParse<string[]>(row.linked_span_ids_json, []),
      ),
      status: row.status,
      output_summary: row.output_summary,
      output_sha256: row.output_sha256,
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
  }

  private hydrateNodeRow(
    row: DagNodeRow,
    attemptsByNode: ReadonlyMap<string, readonly A2ADagNodeAttemptView[]>,
  ): A2ADagNodeView {
    return Object.freeze({
      node_id: row.node_id,
      run_id: row.run_id,
      label: row.label,
      role_tag: row.role_tag,
      primary_bot_handle: row.primary_bot_handle,
      active_bot_handle: row.active_bot_handle,
      fallback_bot_handles: Object.freeze(
        safeJsonParse<string[]>(row.fallback_bot_handles_json, []),
      ),
      dependency_node_ids: Object.freeze(
        safeJsonParse<string[]>(row.dependency_node_ids_json, []),
      ),
      depth: row.depth,
      permission_profile: row.permission_profile,
      allocated_tokens: row.allocated_tokens,
      join_mode: row.join_mode,
      min_success: row.min_success,
      state: row.state,
      prompt: row.prompt,
      result_summary: row.result_summary,
      result_artifact_sha256: row.result_artifact_sha256,
      failed_branches_disclosure: Object.freeze(
        safeJsonParse<string[]>(row.failed_branches_disclosure_json, []),
      ),
      attempts: attemptsByNode.get(row.node_id) ?? Object.freeze([]),
      updated_at: row.updated_at,
    });
  }

  private hydrateRunRow(runRow: DagRunRow): A2ADagRunView {
    const nodeRows = this.db
      .prepare(
        "SELECT * FROM a2a_dag_nodes WHERE run_id = ? ORDER BY seq_order ASC",
      )
      .all(runRow.run_id) as unknown as DagNodeRow[];
    const attemptRows = this.db
      .prepare(
        "SELECT * FROM a2a_dag_attempts WHERE run_id = ? ORDER BY attempt_no ASC",
      )
      .all(runRow.run_id) as unknown as DagAttemptRow[];

    const attemptsMap = new Map<string, A2ADagNodeAttemptView[]>();
    for (const a of attemptRows) {
      const list = attemptsMap.get(a.node_id) ?? [];
      list.push(this.hydrateAttemptRow(a));
      attemptsMap.set(a.node_id, list);
    }
    const frozenAttemptsMap = new Map<string, readonly A2ADagNodeAttemptView[]>();
    for (const [k, v] of attemptsMap) {
      frozenAttemptsMap.set(k, Object.freeze(v));
    }

    return Object.freeze({
      schema: "botcamp.a2a_dag_run.v1",
      run_id: runRow.run_id,
      root_task_id: runRow.root_task_id,
      title: runRow.title,
      trace_id: runRow.trace_id,
      owner_actor_id: runRow.owner_actor_id,
      max_depth: runRow.max_depth,
      max_nodes: runRow.max_nodes,
      max_parallel: runRow.max_parallel,
      total_budget_tokens: runRow.total_budget_tokens,
      status: runRow.status,
      nodes: Object.freeze(
        nodeRows.map((n) => this.hydrateNodeRow(n, frozenAttemptsMap)),
      ),
      aggregated_summary: runRow.aggregated_summary,
      deadline_at: runRow.deadline_at,
      created_at: runRow.created_at,
      updated_at: runRow.updated_at,
    });
  }

  private collectUpstreamSpanAndContext(node: DagNodeRow): {
    readonly parentSpanId: string | null;
    readonly linkedSpanIds: readonly string[];
    readonly contextBlock: string;
    readonly succeededContextBlock: string;
  } {
    const depIds = safeJsonParse<string[]>(node.dependency_node_ids_json, []);
    if (depIds.length === 0) {
      return {
        parentSpanId: null,
        linkedSpanIds: [],
        contextBlock: "",
        succeededContextBlock: "",
      };
    }

    const upstreamSpans: string[] = [];
    const summaries: string[] = [];
    for (const depId of depIds) {
      const depNode = this.db
        .prepare("SELECT * FROM a2a_dag_nodes WHERE node_id = ?")
        .get(depId) as DagNodeRow | undefined;
      if (!depNode) continue;
      const lastAttempt = this.db
        .prepare(
          "SELECT span_id FROM a2a_dag_attempts WHERE node_id = ? AND status = 'succeeded' ORDER BY attempt_no DESC LIMIT 1",
        )
        .get(depId) as { readonly span_id: string } | undefined;
      if (lastAttempt) {
        upstreamSpans.push(lastAttempt.span_id);
      }
      if (depNode.state === "succeeded" && depNode.result_summary) {
        const cleanedDepSummary = stripEchoedBranchDisclosures(
          depNode.result_summary,
        );
        summaries.push(
          `- [${depNode.label} (@${depNode.active_bot_handle})]: ${cleanedDepSummary}`,
        );
      }
    }

    const succeededContextBlock = summaries.join("\n");
    const disclosures = this.computeLiveFailedDisclosuresForNode(node);
    this.db
      .prepare(
        "UPDATE a2a_dag_nodes SET failed_branches_disclosure_json = ? WHERE node_id = ?",
      )
      .run(JSON.stringify(disclosures), node.node_id);
    const fullSummaries =
      disclosures.length > 0
        ? [
            ...summaries,
            `- [未成功分支披露]: ${disclosures.join("；")}`,
          ]
        : summaries;

    return {
      parentSpanId: upstreamSpans[0] ?? null,
      linkedSpanIds: upstreamSpans.slice(1),
      contextBlock: fullSummaries.join("\n"),
      succeededContextBlock,
    };
  }

  private buildInlineOutputSummary(params: {
    readonly run: DagRunRow;
    readonly node: DagNodeRow;
    readonly botHandle: string;
    readonly botOwnerActorId: string | null;
    readonly botRejectRules: string | null;
    readonly isFallback: boolean;
    readonly succeededContextBlock: string;
  }): string {
    const runOwnerSecrets = this.collectOwnerPrivateSecrets(
      params.run.owner_actor_id,
    );
    const botOwnerSecrets =
      params.botOwnerActorId &&
      params.botOwnerActorId !== params.run.owner_actor_id
        ? this.collectOwnerPrivateSecrets(params.botOwnerActorId)
        : { phrases: [], reserves: [] };
    const allPrivatePhrases = [
      ...runOwnerSecrets.phrases,
      ...botOwnerSecrets.phrases,
      ...(params.botRejectRules ? [params.botRejectRules] : []),
    ];
    const allForbiddenReserves = [
      ...runOwnerSecrets.reserves,
      ...botOwnerSecrets.reserves,
    ];
    const safePromptSnippet = scrubOutboundA2AText({
      rawText: params.node.prompt.slice(0, 320),
      privatePhrases: allPrivatePhrases,
      forbiddenReserves: allForbiddenReserves,
    }).text;
    const safeUpstreamContext = params.succeededContextBlock
      ? scrubOutboundA2AText({
          rawText: params.succeededContextBlock
            .replace(/\n/g, " | ")
            .slice(0, 260),
          privatePhrases: allPrivatePhrases,
          forbiddenReserves: allForbiddenReserves,
        }).text
      : "";
    const safeNodeLabel = scrubOutboundA2AText({
      rawText: params.node.label,
      privatePhrases: allPrivatePhrases,
      forbiddenReserves: allForbiddenReserves,
    }).text;
    return [
      `@${params.botHandle}${params.isFallback ? "（Fallback 接管）" : ""} 已完成节点「${safeNodeLabel}」（配额 ${String(params.node.allocated_tokens)} tokens）：${safePromptSnippet}`,
      safeUpstreamContext ? `已融合上游结论：${safeUpstreamContext}` : "",
    ]
      .filter(Boolean)
      .join(" — ");
  }

  private dispatchSingleNodeAttempt(params: {
    readonly run: DagRunRow;
    readonly node: DagNodeRow;
    readonly bot: A2AActorRow;
    readonly isFallback: boolean;
  }): boolean {
    const nowMs = Date.now();
    if (Date.parse(params.run.deadline_at) <= nowMs) {
      return false;
    }

    const prevStat = this.db
      .prepare(
        "SELECT COALESCE(MAX(attempt_no), 0) AS max_no, COALESCE(MAX(lease_epoch), 0) AS max_ep FROM a2a_dag_attempts WHERE node_id = ?",
      )
      .get(params.node.node_id) as {
      readonly max_no: number;
      readonly max_ep: number;
    };

    // If bot is `local_oar` and its owner's Runner is currently offline, park in `waiting_runner` without losing task!
    if (params.bot.bot_engine === "local_oar") {
      const targetRunnerOwner =
        params.bot.owner_actor_id ?? params.run.owner_actor_id;
      const runnerOnline = this.host.isRunnerOnlineForOwner(
        targetRunnerOwner,
        params.bot.oar_runtime_family,
      );
      if (Date.parse(params.run.deadline_at) <= Date.now()) {
        return false;
      }
      if (!runnerOnline) {
        const parkMs = Date.now();
        if (Date.parse(params.run.deadline_at) <= parkMs) {
          return false;
        }
        const parkIso = new Date(parkMs).toISOString();
        this.db.exec("SAVEPOINT sp_a2a_park");
        try {
          const parkRes = this.db
            .prepare(
              `UPDATE a2a_dag_nodes
               SET state = 'waiting_runner',
                   active_bot_handle = ?,
                   active_runner_job_id = NULL,
                   updated_at = ?
               WHERE node_id = ?
                 AND __a2a_before_deadline(?) = 1`,
            )
            .run(
              params.bot.handle,
              parkIso,
              params.node.node_id,
              params.run.deadline_at,
            );
          if (
            Number(parkRes.changes ?? 0) === 0 ||
            Date.parse(params.run.deadline_at) <= Date.now()
          ) {
            this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_park");
            this.db.exec("RELEASE SAVEPOINT sp_a2a_park");
            return false;
          }
          this.db.exec("RELEASE SAVEPOINT sp_a2a_park");
        } catch (err) {
          this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_park");
          this.db.exec("RELEASE SAVEPOINT sp_a2a_park");
          throw err;
        }
        return true;
      }

      const attemptNo = prevStat.max_no + 1;
      const nextEpoch = prevStat.max_ep + 1;
      const attemptId = `att_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const spanId = `spn_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const upstream = this.collectUpstreamSpanAndContext(params.node);

      const isSameOwner = targetRunnerOwner === params.run.owner_actor_id;
      const wsTask = isSameOwner
        ? (this.db
            .prepare(
              "SELECT task_id, source_project_dir FROM workspace_tasks WHERE task_id = ?",
            )
            .get(params.run.root_task_id) as
            | {
                readonly task_id: string;
                readonly source_project_dir: string | null;
              }
            | undefined)
        : undefined;

      const runnerPermProfile: "read_only_probe" | "managed_workspace" =
        isSameOwner &&
        (params.node.permission_profile === "managed_workspace" ||
          params.node.permission_profile === "external_side_effect")
          ? "managed_workspace"
          : "read_only_probe";

      const rawComposedPrompt = [
        `[A2A DAG Node: ${params.node.label} | Role: ${params.node.role_tag} | Token Budget: ${String(params.node.allocated_tokens)}]`,
        params.node.prompt,
        upstream.contextBlock
          ? `\n[Upstream Fan-In Context]\n${upstream.contextBlock}`
          : "",
      ]
        .filter(Boolean)
        .join("\n");
      const ownerSecrets = this.collectOwnerPrivateSecrets(
        params.run.owner_actor_id,
      );
      const safeLocalLabel = scrubOutboundA2AText({
        rawText: params.node.label,
        privatePhrases: ownerSecrets.phrases,
        forbiddenReserves: ownerSecrets.reserves,
      }).text;
      const composedPrompt = isSameOwner
        ? rawComposedPrompt
        : scrubOutboundA2AText({
            rawText: rawComposedPrompt,
            privatePhrases: ownerSecrets.phrases,
            forbiddenReserves: ownerSecrets.reserves,
          }).text;

      const enqueueMs = Date.now();
      if (Date.parse(params.run.deadline_at) <= enqueueMs) {
        return false;
      }
      const enqueueIso = new Date(enqueueMs).toISOString();

      const enqueued = this.host.enqueueA2ARunnerJob({
        ownerActorId: targetRunnerOwner,
        botActorId: params.bot.actor_id,
        botHandle: params.bot.handle,
        oarRuntimeFamily: params.bot.oar_runtime_family || "codex",
        taskId: isSameOwner ? (wsTask?.task_id ?? null) : null,
        permissionProfile: runnerPermProfile,
        prompt: composedPrompt,
        sourceProjectDir: isSameOwner
          ? (wsTask?.source_project_dir ?? null)
          : null,
        dagNodeId: params.node.node_id,
        traceId: params.run.trace_id,
        spanId,
      });

      const postEnqueueMs = Date.now();
      if (Date.parse(params.run.deadline_at) <= postEnqueueMs) {
        this.stopRunnerJobWithFallback(enqueued.jobId);
        return false;
      }

      const leaseExp = new Date(enqueueMs + 5 * 60 * 1000).toISOString();
      this.db.exec("SAVEPOINT sp_a2a_runner_disp");
      let committedRunnerDispatch = false;
      try {
        if (Date.parse(params.run.deadline_at) <= Date.now()) {
          this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_runner_disp");
          this.db.exec("RELEASE SAVEPOINT sp_a2a_runner_disp");
        } else {
          this.db
            .prepare(
              `INSERT INTO a2a_dag_attempts (
                 attempt_id, node_id, run_id, attempt_no, assigned_bot_handle, is_fallback,
                 runner_job_id, lease_owner, lease_epoch, lease_expires_at, heartbeat_at,
                 span_id, parent_span_id, linked_span_ids_json, status,
                 output_summary, output_sha256, created_at, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 'running', NULL, NULL, ?, ?)`,
            )
            .run(
              attemptId,
              params.node.node_id,
              params.run.run_id,
              attemptNo,
              params.bot.handle,
              params.isFallback ? 1 : 0,
              enqueued.jobId,
              nextEpoch,
              leaseExp,
              enqueueIso,
              spanId,
              upstream.parentSpanId,
              JSON.stringify(upstream.linkedSpanIds),
              enqueueIso,
              enqueueIso,
            );
          if (Date.parse(params.run.deadline_at) <= Date.now()) {
            this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_runner_disp");
            this.db.exec("RELEASE SAVEPOINT sp_a2a_runner_disp");
          } else {
            this.db
              .prepare(
                `INSERT INTO a2a_trace_spans (
                   span_id, trace_id, owner_actor_id, peer_owner_actor_id, parent_span_id,
                   linked_span_ids_json, kind, actor_handle, operation, status, summary,
                   started_at, ended_at
                 ) VALUES (?, ?, ?, ?, ?, ?, 'dag_node_attempt', ?, ?, 'running', ?, ?, NULL)`,
              )
              .run(
                spanId,
                params.run.trace_id,
                params.run.owner_actor_id,
                params.bot.owner_actor_id,
                upstream.parentSpanId,
                JSON.stringify(upstream.linkedSpanIds),
                params.bot.handle,
                `dag.node.${safeLocalLabel} (attempt #${String(attemptNo)})`,
                `Dispatched local_oar Runner job ${enqueued.jobId} for @${params.bot.handle}`,
                enqueueIso,
              );
            if (Date.parse(params.run.deadline_at) <= Date.now()) {
              this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_runner_disp");
              this.db.exec("RELEASE SAVEPOINT sp_a2a_runner_disp");
            } else {
              const runNodeUpd = this.db
                .prepare(
                  `UPDATE a2a_dag_nodes
                   SET state = 'running',
                       active_bot_handle = ?,
                       active_runner_job_id = ?,
                       failure_origin = NULL,
                       updated_at = ?
                   WHERE node_id = ?
                     AND __a2a_before_deadline(?) = 1`,
                )
                .run(
                  params.bot.handle,
                  enqueued.jobId,
                  enqueueIso,
                  params.node.node_id,
                  params.run.deadline_at,
                );
              if (
                Number(runNodeUpd.changes ?? 0) === 0 ||
                Date.parse(params.run.deadline_at) <= Date.now()
              ) {
                this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_runner_disp");
                this.db.exec("RELEASE SAVEPOINT sp_a2a_runner_disp");
              } else {
                this.db.exec("RELEASE SAVEPOINT sp_a2a_runner_disp");
                committedRunnerDispatch = true;
              }
            }
          }
        }
      } catch (err) {
        this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_runner_disp");
        this.db.exec("RELEASE SAVEPOINT sp_a2a_runner_disp");
        this.stopRunnerJobWithFallback(enqueued.jobId);
        throw err;
      }
      if (!committedRunnerDispatch) {
        this.stopRunnerJobWithFallback(enqueued.jobId);
        return false;
      }
      return true;
    }

    // Builtin / Cloud synchronous deterministic specialist execution
    const attemptNo = prevStat.max_no + 1;
    const nextEpoch = prevStat.max_ep + 1;
    const attemptId = `att_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const spanId = `spn_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const upstream = this.collectUpstreamSpanAndContext(params.node);

    // Allow deterministic test simulation of branch failure via `[SIMULATE_BRANCH_FAIL]` marker in prompt unless running on fallback!
    const shouldSimulateFail =
      !params.isFallback && /\[SIMULATE_BRANCH_FAIL\]/i.test(params.node.prompt);

    const runOwnerSecrets = this.collectOwnerPrivateSecrets(
      params.run.owner_actor_id,
    );
    const botOwnerSecrets =
      params.bot.owner_actor_id &&
      params.bot.owner_actor_id !== params.run.owner_actor_id
        ? this.collectOwnerPrivateSecrets(params.bot.owner_actor_id)
        : { phrases: [], reserves: [] };
    const allPrivatePhrases = [
      ...runOwnerSecrets.phrases,
      ...botOwnerSecrets.phrases,
      ...(params.bot.bot_reject_rules ? [params.bot.bot_reject_rules] : []),
    ];
    const allForbiddenReserves = [
      ...runOwnerSecrets.reserves,
      ...botOwnerSecrets.reserves,
    ];

    if (shouldSimulateFail) {
      const safeLabel = scrubOutboundA2AText({
        rawText: params.node.label,
        privatePhrases: allPrivatePhrases,
        forbiddenReserves: allForbiddenReserves,
      }).text;
      const errSummary = `@${params.bot.handle} 执行节点「${safeLabel}」遇到模拟分支故障，等待降级或容错汇聚。`;
      const failCommitMs = Date.now();
      if (Date.parse(params.run.deadline_at) <= failCommitMs) {
        return false;
      }
      const failCommitIso = new Date(failCommitMs).toISOString();
      this.db.exec("SAVEPOINT sp_a2a_inline_fail");
      try {
        this.db
          .prepare(
            `INSERT INTO a2a_dag_attempts (
               attempt_id, node_id, run_id, attempt_no, assigned_bot_handle, is_fallback,
               runner_job_id, lease_owner, lease_epoch, lease_expires_at, heartbeat_at,
               span_id, parent_span_id, linked_span_ids_json, status,
               output_summary, output_sha256, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, NULL, 'gateway-inline', ?, NULL, ?, ?, ?, ?, 'failed', ?, NULL, ?, ?)`,
          )
          .run(
            attemptId,
            params.node.node_id,
            params.run.run_id,
            attemptNo,
            params.bot.handle,
            params.isFallback ? 1 : 0,
            nextEpoch,
            failCommitIso,
            spanId,
            upstream.parentSpanId,
            JSON.stringify(upstream.linkedSpanIds),
            errSummary,
            failCommitIso,
            failCommitIso,
          );
        if (Date.parse(params.run.deadline_at) <= Date.now()) {
          this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_inline_fail");
          this.db.exec("RELEASE SAVEPOINT sp_a2a_inline_fail");
          return false;
        }

        this.db
          .prepare(
            `INSERT INTO a2a_trace_spans (
               span_id, trace_id, owner_actor_id, peer_owner_actor_id, parent_span_id,
               linked_span_ids_json, kind, actor_handle, operation, status, summary,
               started_at, ended_at
             ) VALUES (?, ?, ?, ?, ?, ?, 'dag_node_attempt', ?, ?, 'error', ?, ?, ?)`,
          )
          .run(
            spanId,
            params.run.trace_id,
            params.run.owner_actor_id,
            params.bot.owner_actor_id,
            upstream.parentSpanId,
            JSON.stringify(upstream.linkedSpanIds),
            params.bot.handle,
            `dag.node.${safeLabel} (attempt #${String(attemptNo)})`,
            errSummary,
            failCommitIso,
            failCommitIso,
          );
        if (Date.parse(params.run.deadline_at) <= Date.now()) {
          this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_inline_fail");
          this.db.exec("RELEASE SAVEPOINT sp_a2a_inline_fail");
          return false;
        }

        const failNodeUpd = this.db
          .prepare(
            `UPDATE a2a_dag_nodes
             SET state = 'failed',
                 active_bot_handle = ?,
                 result_summary = ?,
                 active_runner_job_id = NULL,
                 failure_origin = 'execution',
                 updated_at = ?
             WHERE node_id = ?
               AND __a2a_before_deadline(?) = 1`,
          )
          .run(
            params.bot.handle,
            errSummary,
            failCommitIso,
            params.node.node_id,
            params.run.deadline_at,
          );
        if (
          Number(failNodeUpd.changes ?? 0) === 0 ||
          Date.parse(params.run.deadline_at) <= Date.now()
        ) {
          this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_inline_fail");
          this.db.exec("RELEASE SAVEPOINT sp_a2a_inline_fail");
          return false;
        }
        this.db.exec("RELEASE SAVEPOINT sp_a2a_inline_fail");
      } catch (err) {
        this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_inline_fail");
        this.db.exec("RELEASE SAVEPOINT sp_a2a_inline_fail");
        throw err;
      }
      return true;
    }

    const safeNodeLabel = scrubOutboundA2AText({
      rawText: params.node.label,
      privatePhrases: allPrivatePhrases,
      forbiddenReserves: allForbiddenReserves,
    }).text;
    const outputSummary = this.buildInlineOutputSummary({
      run: params.run,
      node: params.node,
      botHandle: params.bot.handle,
      botOwnerActorId: params.bot.owner_actor_id,
      botRejectRules: params.bot.bot_reject_rules ?? null,
      isFallback: params.isFallback,
      succeededContextBlock: upstream.succeededContextBlock,
    });
    const outputSha = sha256Hex(
      `${params.node.node_id}:${String(attemptNo)}:${outputSummary}`,
    );

    const inlineCommitMs = Date.now();
    if (Date.parse(params.run.deadline_at) <= inlineCommitMs) {
      return false;
    }
    const inlineCommitIso = new Date(inlineCommitMs).toISOString();

    this.db.exec("SAVEPOINT sp_a2a_inline_ok");
    try {
      this.db
        .prepare(
          `INSERT INTO a2a_dag_attempts (
             attempt_id, node_id, run_id, attempt_no, assigned_bot_handle, is_fallback,
             runner_job_id, lease_owner, lease_epoch, lease_expires_at, heartbeat_at,
             span_id, parent_span_id, linked_span_ids_json, status,
             output_summary, output_sha256, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, NULL, 'gateway-inline', ?, NULL, ?, ?, ?, ?, 'succeeded', ?, ?, ?, ?)`,
        )
        .run(
          attemptId,
          params.node.node_id,
          params.run.run_id,
          attemptNo,
          params.bot.handle,
          params.isFallback ? 1 : 0,
          nextEpoch,
          inlineCommitIso,
          spanId,
          upstream.parentSpanId,
          JSON.stringify(upstream.linkedSpanIds),
          outputSummary,
          outputSha,
          inlineCommitIso,
          inlineCommitIso,
        );
      if (Date.parse(params.run.deadline_at) <= Date.now()) {
        this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_inline_ok");
        this.db.exec("RELEASE SAVEPOINT sp_a2a_inline_ok");
        return false;
      }

      this.db
        .prepare(
          `INSERT INTO a2a_trace_spans (
             span_id, trace_id, owner_actor_id, peer_owner_actor_id, parent_span_id,
             linked_span_ids_json, kind, actor_handle, operation, status, summary,
             started_at, ended_at
           ) VALUES (?, ?, ?, ?, ?, ?, 'dag_node_attempt', ?, ?, 'ok', ?, ?, ?)`,
        )
        .run(
          spanId,
          params.run.trace_id,
          params.run.owner_actor_id,
          params.bot.owner_actor_id,
          upstream.parentSpanId,
          JSON.stringify(upstream.linkedSpanIds),
          params.bot.handle,
          `dag.node.${safeNodeLabel} (attempt #${String(attemptNo)})`,
          outputSummary.slice(0, 240),
          inlineCommitIso,
          inlineCommitIso,
        );
      if (Date.parse(params.run.deadline_at) <= Date.now()) {
        this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_inline_ok");
        this.db.exec("RELEASE SAVEPOINT sp_a2a_inline_ok");
        return false;
      }

      const inlineNodeUpd = this.db
        .prepare(
          `UPDATE a2a_dag_nodes
           SET state = 'succeeded',
               active_bot_handle = ?,
               result_summary = ?,
               result_artifact_sha256 = ?,
               active_runner_job_id = NULL,
               failure_origin = NULL,
               updated_at = ?
           WHERE node_id = ?
             AND __a2a_before_deadline(?) = 1`,
        )
        .run(
          params.bot.handle,
          outputSummary,
          outputSha,
          inlineCommitIso,
          params.node.node_id,
          params.run.deadline_at,
        );
      if (
        Number(inlineNodeUpd.changes ?? 0) === 0 ||
        Date.parse(params.run.deadline_at) <= Date.now()
      ) {
        this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_inline_ok");
        this.db.exec("RELEASE SAVEPOINT sp_a2a_inline_ok");
        return false;
      }
      this.db.exec("RELEASE SAVEPOINT sp_a2a_inline_ok");
    } catch (err) {
      this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_inline_ok");
      this.db.exec("RELEASE SAVEPOINT sp_a2a_inline_ok");
      throw err;
    }
    return true;
  }

  /**
   * Evaluates fan-in readiness across blocked downstream nodes, dispatches ready waves
   * respecting `max_parallel`, and updates root `a2a_dag_runs.status` & `aggregated_summary`.
   */
  private advanceDagState(runId: string): void {
    const jobsToStopOnExpiry: string[] = [];
    let expiredInThisAdvance = false;
    for (let wave = 0; wave < 64; wave += 1) {
      const run = this.db
        .prepare("SELECT * FROM a2a_dag_runs WHERE run_id = ?")
        .get(runId) as DagRunRow | undefined;
      if (!run || run.status === "canceled") {
        break;
      }

      const nodes = this.db
        .prepare(
          "SELECT * FROM a2a_dag_nodes WHERE run_id = ? ORDER BY depth ASC, seq_order ASC",
        )
        .all(runId) as unknown as DagNodeRow[];
      const nodeById = new Map<string, DagNodeRow>(
        nodes.map((n) => [n.node_id, n]),
      );

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const nonTerminalNodes = nodes.filter(
        (n) =>
          n.state === "running" ||
          n.state === "waiting_runner" ||
          n.state === "ready" ||
          n.state === "blocked" ||
          n.state === "input_required",
      );
      if (Date.parse(run.deadline_at) <= nowMs && nonTerminalNodes.length > 0) {
        expiredInThisAdvance = true;
        for (const n of nonTerminalNodes) {
          if (n.active_runner_job_id) {
            jobsToStopOnExpiry.push(n.active_runner_job_id);
            this.db
              .prepare(
                "UPDATE runner_bot_jobs SET lease_epoch = lease_epoch + 1, updated_at = ? WHERE job_id = ?",
              )
              .run(nowIso, n.active_runner_job_id);
          }
          const runAtts = this.db
            .prepare(
              "SELECT attempt_id, span_id FROM a2a_dag_attempts WHERE node_id = ? AND status = 'running'",
            )
            .all(n.node_id) as {
            readonly attempt_id: string;
            readonly span_id: string;
          }[];
          for (const ra of runAtts) {
            this.db
              .prepare(
                "UPDATE a2a_dag_attempts SET status = 'failed', output_summary = 'DAG run deadline expired.', updated_at = ? WHERE attempt_id = ?",
              )
              .run(nowIso, ra.attempt_id);
            this.db
              .prepare(
                "UPDATE a2a_trace_spans SET status = 'error', summary = 'DAG run deadline expired.', ended_at = COALESCE(ended_at, ?) WHERE span_id = ?",
              )
              .run(nowIso, ra.span_id);
          }
          this.db
            .prepare(
              "UPDATE a2a_dag_nodes SET state = 'failed', failure_origin = 'deadline_expired', active_runner_job_id = NULL, result_artifact_sha256 = NULL, result_summary = 'DAG run deadline expired.', updated_at = ? WHERE node_id = ?",
            )
            .run(nowIso, n.node_id);
        }
        continue;
      }

      // Step A: Evaluate `blocked` nodes whose upstream fan-in conditions can now transition
      let anyUnblocked = false;

      // Keep live failure disclosures & completed inline external_side_effect join summaries synchronized top-down!
      for (const nCheck of nodes) {
        if (nCheck.dependency_node_ids_json !== "[]") {
          const liveDisc = this.computeLiveFailedDisclosuresForNode(nCheck);
          const nextDiscJson = JSON.stringify(liveDisc);
          if (nextDiscJson !== nCheck.failed_branches_disclosure_json) {
            this.db
              .prepare(
                "UPDATE a2a_dag_nodes SET failed_branches_disclosure_json = ? WHERE node_id = ?",
              )
              .run(nextDiscJson, nCheck.node_id);
          }
          if (
            nCheck.state === "succeeded" &&
            nCheck.permission_profile === "external_side_effect" &&
            !this.hasNonTerminalTransitiveAncestor(nCheck)
          ) {
            const latestInlineAtt = this.db
              .prepare(
                "SELECT attempt_id, attempt_no, assigned_bot_handle, is_fallback, lease_owner, span_id FROM a2a_dag_attempts WHERE node_id = ? AND status = 'succeeded' ORDER BY attempt_no DESC LIMIT 1",
              )
              .get(nCheck.node_id) as
              | {
                  readonly attempt_id: string;
                  readonly attempt_no: number;
                  readonly assigned_bot_handle: string;
                  readonly is_fallback: number;
                  readonly lease_owner: string | null;
                  readonly span_id: string;
                }
              | undefined;
            if (latestInlineAtt?.lease_owner === "gateway-inline") {
              const botMeta = this.db
                .prepare(
                  "SELECT owner_actor_id, bot_reject_rules FROM platform_actors WHERE kind = 'bot' AND lower(handle) = lower(?)",
                )
                .get(latestInlineAtt.assigned_bot_handle) as
                | {
                    readonly owner_actor_id: string | null;
                    readonly bot_reject_rules?: string | null;
                  }
                | undefined;
              const freshUpstream = this.collectUpstreamSpanAndContext(nCheck);
              const refreshedSummary = this.buildInlineOutputSummary({
                run,
                node: nCheck,
                botHandle: latestInlineAtt.assigned_bot_handle,
                botOwnerActorId: botMeta?.owner_actor_id ?? null,
                botRejectRules: botMeta?.bot_reject_rules ?? null,
                isFallback: latestInlineAtt.is_fallback === 1,
                succeededContextBlock: freshUpstream.succeededContextBlock,
              });
              if (refreshedSummary !== nCheck.result_summary) {
                const refreshedSha = sha256Hex(
                  `${nCheck.node_id}:${String(latestInlineAtt.attempt_no)}:${refreshedSummary}`,
                );
                this.db
                  .prepare(
                    "UPDATE a2a_dag_nodes SET result_summary = ?, result_artifact_sha256 = ? WHERE node_id = ?",
                  )
                  .run(refreshedSummary, refreshedSha, nCheck.node_id);
                this.db
                  .prepare(
                    "UPDATE a2a_dag_attempts SET output_summary = ?, output_sha256 = ? WHERE attempt_id = ?",
                  )
                  .run(
                    refreshedSummary,
                    refreshedSha,
                    latestInlineAtt.attempt_id,
                  );
                this.db
                  .prepare(
                    "UPDATE a2a_trace_spans SET summary = ? WHERE span_id = ?",
                  )
                  .run(refreshedSummary.slice(0, 240), latestInlineAtt.span_id);
              }
            }
          }
        }
      }

      for (const node of nodes) {
        if (node.state !== "blocked") continue;
        const depIds = safeJsonParse<string[]>(
          node.dependency_node_ids_json,
          [],
        );
        if (depIds.length === 0) {
          this.db
            .prepare(
              "UPDATE a2a_dag_nodes SET state = 'ready', updated_at = ? WHERE node_id = ?",
            )
            .run(nowIso, node.node_id);
          anyUnblocked = true;
          continue;
        }

        const deps = depIds
          .map((id) => nodeById.get(id))
          .filter((d): d is DagNodeRow => d !== undefined);
        const succeededDeps = deps.filter((d) => d.state === "succeeded");
        const failedDeps = deps.filter(
          (d) => d.state === "failed" || d.state === "canceled",
        );
        const allTerminal =
          deps.every(
            (d) =>
              d.state === "succeeded" ||
              d.state === "failed" ||
              d.state === "canceled",
          ) && !this.hasNonTerminalTransitiveAncestor(node);

        const buildDisclosures = (): string[] =>
          failedDeps.map(
            (d) =>
              `${d.label} (@${d.active_bot_handle}): ${d.state}${d.result_summary ? ` — ${d.result_summary.slice(0, 120)}` : ""}`,
          );

        if (node.join_mode === "all") {
          if (failedDeps.length > 0 && allTerminal) {
            this.db
              .prepare(
                `UPDATE a2a_dag_nodes
                 SET state = 'canceled',
                     failed_branches_disclosure_json = ?,
                     result_summary = ?,
                     failure_origin = 'join_unsatisfied',
                     updated_at = ?
                 WHERE node_id = ?`,
              )
              .run(
                JSON.stringify(buildDisclosures()),
                `因 join_mode="all" 上游依赖分支失败而终止汇聚。`,
                nowIso,
                node.node_id,
              );
            anyUnblocked = true;
          } else if (succeededDeps.length === deps.length && allTerminal) {
            this.db
              .prepare(
                "UPDATE a2a_dag_nodes SET state = 'ready', failed_branches_disclosure_json = '[]', failure_origin = NULL, updated_at = ? WHERE node_id = ?",
              )
              .run(nowIso, node.node_id);
            anyUnblocked = true;
          }
        } else if (node.join_mode === "quorum") {
          const threshold = Math.max(
            1,
            Math.min(deps.length, node.min_success),
          );
          const maxPossibleSuccess = deps.length - failedDeps.length;
          if (maxPossibleSuccess < threshold && allTerminal) {
            this.db
              .prepare(
                `UPDATE a2a_dag_nodes
                 SET state = 'failed',
                     failed_branches_disclosure_json = ?,
                     result_summary = ?,
                     failure_origin = 'join_unsatisfied',
                     updated_at = ?
                 WHERE node_id = ?`,
              )
              .run(
                JSON.stringify(buildDisclosures()),
                `未达到法定人数门槛（成功 ${String(succeededDeps.length)}/${String(threshold)}）。`,
                nowIso,
                node.node_id,
              );
            anyUnblocked = true;
          } else if (succeededDeps.length >= threshold && allTerminal) {
            this.db
              .prepare(
                `UPDATE a2a_dag_nodes
                 SET state = 'ready',
                     failed_branches_disclosure_json = ?,
                     failure_origin = NULL,
                     updated_at = ?
                 WHERE node_id = ?`,
              )
              .run(JSON.stringify(buildDisclosures()), nowIso, node.node_id);
            anyUnblocked = true;
          }
        } else {
          // join_mode === "best_effort"
          if (allTerminal) {
            const disclosures = buildDisclosures();
            if (succeededDeps.length >= 1) {
              this.db
                .prepare(
                  `UPDATE a2a_dag_nodes
                   SET state = 'ready',
                       failed_branches_disclosure_json = ?,
                       failure_origin = NULL,
                       updated_at = ?
                   WHERE node_id = ?`,
                )
                .run(JSON.stringify(disclosures), nowIso, node.node_id);
            } else {
              this.db
                .prepare(
                  `UPDATE a2a_dag_nodes
                   SET state = 'failed',
                       failed_branches_disclosure_json = ?,
                       result_summary = '所有上游分支均未成功，best_effort 无法汇聚。',
                       failure_origin = 'join_unsatisfied',
                       updated_at = ?
                   WHERE node_id = ?`,
                )
                .run(JSON.stringify(disclosures), nowIso, node.node_id);
            }
            anyUnblocked = true;
          }
        }
      }

      // Step B: Dispatch `ready` nodes up to `max_parallel`
      const refreshedNodes = this.db
        .prepare(
          "SELECT * FROM a2a_dag_nodes WHERE run_id = ? ORDER BY seq_order ASC",
        )
        .all(runId) as unknown as DagNodeRow[];
      const runningCount = refreshedNodes.filter(
        (n) => n.state === "running",
      ).length;
      const availableSlots = Math.max(0, run.max_parallel - runningCount);
      const readyNodes = refreshedNodes
        .filter((n) => n.state === "ready")
        .slice(0, availableSlots);

      if (readyNodes.length > 0) {
        this.db.exec("SAVEPOINT sp_a2a_wave");
        let waveSavepointOpen = true;
        try {
          for (const rn of readyNodes) {
            if (Date.parse(run.deadline_at) <= Date.now()) {
              break;
            }
            const bot = this.resolveAuthorizedBot(
              run.owner_actor_id,
              rn.active_bot_handle,
            );
            const dispatched = this.dispatchSingleNodeAttempt({
              run,
              node: rn,
              bot,
              isFallback:
                rn.active_bot_handle.toLowerCase() !==
                rn.primary_bot_handle.toLowerCase(),
            });
            if (!dispatched) {
              break;
            }
          }

          const postDispatchNodes = this.db
            .prepare(
              "SELECT * FROM a2a_dag_nodes WHERE run_id = ? ORDER BY depth ASC, seq_order ASC",
            )
            .all(runId) as unknown as DagNodeRow[];
          const allTerminalAfterWave = postDispatchNodes.every(
            (n) =>
              n.state === "succeeded" ||
              n.state === "failed" ||
              n.state === "canceled",
          );

          if (!allTerminalAfterWave) {
            this.db.exec("RELEASE SAVEPOINT sp_a2a_wave");
            waveSavepointOpen = false;
            continue;
          }

          // All nodes are now terminal (meaning only inline dispatches ran in this wave);
          // synchronize disclosures / inline external_side_effect summaries & finalize `a2a_dag_runs` atomically inside `sp_a2a_wave`!
          for (const nCheck of postDispatchNodes) {
            if (nCheck.dependency_node_ids_json !== "[]") {
              const liveDisc = this.computeLiveFailedDisclosuresForNode(nCheck);
              const nextDiscJson = JSON.stringify(liveDisc);
              if (nextDiscJson !== nCheck.failed_branches_disclosure_json) {
                this.db
                  .prepare(
                    "UPDATE a2a_dag_nodes SET failed_branches_disclosure_json = ? WHERE node_id = ?",
                  )
                  .run(nextDiscJson, nCheck.node_id);
              }
              if (
                nCheck.state === "succeeded" &&
                nCheck.permission_profile === "external_side_effect" &&
                !this.hasNonTerminalTransitiveAncestor(nCheck)
              ) {
                const latestInlineAtt = this.db
                  .prepare(
                    "SELECT attempt_id, attempt_no, assigned_bot_handle, is_fallback, lease_owner, span_id FROM a2a_dag_attempts WHERE node_id = ? AND status = 'succeeded' ORDER BY attempt_no DESC LIMIT 1",
                  )
                  .get(nCheck.node_id) as
                  | {
                      readonly attempt_id: string;
                      readonly attempt_no: number;
                      readonly assigned_bot_handle: string;
                      readonly is_fallback: number;
                      readonly lease_owner: string | null;
                      readonly span_id: string;
                    }
                  | undefined;
                if (latestInlineAtt?.lease_owner === "gateway-inline") {
                  const botMeta = this.db
                    .prepare(
                      "SELECT owner_actor_id, bot_reject_rules FROM platform_actors WHERE kind = 'bot' AND lower(handle) = lower(?)",
                    )
                    .get(latestInlineAtt.assigned_bot_handle) as
                    | {
                        readonly owner_actor_id: string | null;
                        readonly bot_reject_rules?: string | null;
                      }
                    | undefined;
                  const freshUpstream =
                    this.collectUpstreamSpanAndContext(nCheck);
                  const refreshedSummary = this.buildInlineOutputSummary({
                    run,
                    node: nCheck,
                    botHandle: latestInlineAtt.assigned_bot_handle,
                    botOwnerActorId: botMeta?.owner_actor_id ?? null,
                    botRejectRules: botMeta?.bot_reject_rules ?? null,
                    isFallback: latestInlineAtt.is_fallback === 1,
                    succeededContextBlock: freshUpstream.succeededContextBlock,
                  });
                  if (refreshedSummary !== nCheck.result_summary) {
                    const refreshedSha = sha256Hex(
                      `${nCheck.node_id}:${String(latestInlineAtt.attempt_no)}:${refreshedSummary}`,
                    );
                    this.db
                      .prepare(
                        "UPDATE a2a_dag_nodes SET result_summary = ?, result_artifact_sha256 = ? WHERE node_id = ?",
                      )
                      .run(refreshedSummary, refreshedSha, nCheck.node_id);
                    this.db
                      .prepare(
                        "UPDATE a2a_dag_attempts SET output_summary = ?, output_sha256 = ? WHERE attempt_id = ?",
                      )
                      .run(
                        refreshedSummary,
                        refreshedSha,
                        latestInlineAtt.attempt_id,
                      );
                    this.db
                      .prepare(
                        "UPDATE a2a_trace_spans SET summary = ? WHERE span_id = ?",
                      )
                      .run(
                        refreshedSummary.slice(0, 240),
                        latestInlineAtt.span_id,
                      );
                  }
                }
              }
            }
          }

          if (Date.parse(run.deadline_at) <= Date.now()) {
            this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_wave");
            this.db.exec("RELEASE SAVEPOINT sp_a2a_wave");
            waveSavepointOpen = false;
            continue;
          }

          const finalWaveNodes = this.db
            .prepare(
              "SELECT * FROM a2a_dag_nodes WHERE run_id = ? ORDER BY seq_order ASC",
            )
            .all(runId) as unknown as DagNodeRow[];
          const depUpon = new Set<string>();
          for (const fn of finalWaveNodes) {
            for (const d of safeJsonParse<string[]>(
              fn.dependency_node_ids_json,
              [],
            )) {
              depUpon.add(d);
            }
          }
          const waveSinks = finalWaveNodes.filter(
            (fn) => !depUpon.has(fn.node_id),
          );
          const waveAllSinksOk =
            waveSinks.length > 0 &&
            waveSinks.every((sn) => sn.state === "succeeded");
          const waveHasDeadlineExpiredNode = finalWaveNodes.some(
            (fn) =>
              fn.state === "failed" &&
              fn.failure_origin === "deadline_expired",
          );
          const waveNextStatus: DagRunRow["status"] =
            waveAllSinksOk &&
            !expiredInThisAdvance &&
            !waveHasDeadlineExpiredNode
              ? "completed"
              : "failed";
          const waveAggSummary = waveSinks
            .map((sn) => {
              const disc = safeJsonParse<string[]>(
                sn.failed_branches_disclosure_json,
                [],
              );
              const cleanSinkResult = sn.result_summary
                ? stripEchoedBranchDisclosures(sn.result_summary)
                : "";
              return [
                `【${sn.label} (@${sn.active_bot_handle}) · ${sn.state}】${cleanSinkResult}`,
                disc.length > 0
                  ? `（部分分支异常披露：${disc.join("；")}）`
                  : "",
              ]
                .filter(Boolean)
                .join(" ");
            })
            .join("\n");

          const waveStepMs = Date.now();
          if (Date.parse(run.deadline_at) <= waveStepMs) {
            this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_wave");
            this.db.exec("RELEASE SAVEPOINT sp_a2a_wave");
            waveSavepointOpen = false;
            continue;
          }
          const waveStepIso = new Date(waveStepMs).toISOString();
          const waveRunUpd = this.db
            .prepare(
              `UPDATE a2a_dag_runs
               SET status = ?, aggregated_summary = ?, updated_at = ?
               WHERE run_id = ?
                 AND (? != 'completed' OR __a2a_before_deadline(?) = 1)`,
            )
            .run(
              waveNextStatus,
              waveAggSummary,
              waveStepIso,
              runId,
              waveNextStatus,
              run.deadline_at,
            );
          if (
            Number(waveRunUpd.changes ?? 0) === 0 ||
            (waveNextStatus === "completed" &&
              Date.parse(run.deadline_at) <= Date.now())
          ) {
            this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_wave");
            this.db.exec("RELEASE SAVEPOINT sp_a2a_wave");
            waveSavepointOpen = false;
            continue;
          }
          this.db.exec("RELEASE SAVEPOINT sp_a2a_wave");
          waveSavepointOpen = false;
          break;
        } catch (err) {
          if (waveSavepointOpen) {
            this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_wave");
            this.db.exec("RELEASE SAVEPOINT sp_a2a_wave");
          }
          throw err;
        }
      }

      if (anyUnblocked) {
        continue;
      }

      // Step C: Update overall `a2a_dag_runs.status` & `aggregated_summary`
      const finalNodes = this.db
        .prepare(
          "SELECT * FROM a2a_dag_nodes WHERE run_id = ? ORDER BY seq_order ASC",
        )
        .all(runId) as unknown as DagNodeRow[];

      const hasWaitingRunner = finalNodes.some(
        (n) => n.state === "waiting_runner",
      );
      const hasActive = finalNodes.some(
        (n) =>
          n.state === "running" ||
          n.state === "ready" ||
          n.state === "input_required",
      );
      const hasBlockedWaitingUpstream =
        !hasActive &&
        !hasWaitingRunner &&
        finalNodes.some((n) => n.state === "blocked");

      if (
        Date.parse(run.deadline_at) <= Date.now() &&
        (hasWaitingRunner ||
          hasActive ||
          finalNodes.some((n) => n.state === "blocked"))
      ) {
        continue;
      }

      if (hasBlockedWaitingUpstream) {
        // Remaining blocked nodes have failed upstream dependencies under join_mode="all" while another branch was still finishing
        for (const bn of finalNodes) {
          if (bn.state === "blocked") {
            this.db
              .prepare(
                "UPDATE a2a_dag_nodes SET state = 'canceled', failure_origin = 'join_unsatisfied', result_summary = '上游分支未满足汇聚门槛，节点自动终止。', updated_at = ? WHERE node_id = ?",
              )
              .run(nowIso, bn.node_id);
          }
        }
        continue;
      }

      const stepCMs = Date.now();
      if (
        Date.parse(run.deadline_at) <= stepCMs &&
        (hasWaitingRunner ||
          hasActive ||
          finalNodes.some((n) => n.state === "blocked"))
      ) {
        continue;
      }

      let nextRunStatus: DagRunRow["status"];
      let aggregatedSummary: string | null = null;

      if (hasWaitingRunner) {
        nextRunStatus = "waiting_runner";
      } else if (hasActive) {
        nextRunStatus = "running";
      } else {
        // All nodes are terminal (`succeeded`, `failed`, `canceled`)
        const dependedUpon = new Set<string>();
        for (const fn of finalNodes) {
          for (const d of safeJsonParse<string[]>(
            fn.dependency_node_ids_json,
            [],
          )) {
            dependedUpon.add(d);
          }
        }
        const sinkNodes = finalNodes.filter((fn) => !dependedUpon.has(fn.node_id));
        const allSinksSucceeded =
          sinkNodes.length > 0 &&
          sinkNodes.every((sn) => sn.state === "succeeded");
        const hasDeadlineExpiredNode = finalNodes.some(
          (fn) =>
            fn.state === "failed" &&
            fn.failure_origin === "deadline_expired",
        );
        const canTransitionToCompleted =
          allSinksSucceeded &&
          !expiredInThisAdvance &&
          !hasDeadlineExpiredNode &&
          (run.status === "completed" || Date.parse(run.deadline_at) > stepCMs);

        nextRunStatus = canTransitionToCompleted ? "completed" : "failed";
        const sinkSummaries = sinkNodes.map((sn) => {
          const disc = safeJsonParse<string[]>(
            sn.failed_branches_disclosure_json,
            [],
          );
          const cleanSinkResult = sn.result_summary
            ? stripEchoedBranchDisclosures(sn.result_summary)
            : "";
          return [
            `【${sn.label} (@${sn.active_bot_handle}) · ${sn.state}】${cleanSinkResult}`,
            disc.length > 0 ? `（部分分支异常披露：${disc.join("；")}）` : "",
          ]
            .filter(Boolean)
            .join(" ");
        });
        aggregatedSummary = sinkSummaries.join("\n");
      }

      const stepCIso =
        run.status === nextRunStatus &&
        (run.status === "completed" || run.status === "failed")
          ? run.updated_at
          : new Date(stepCMs).toISOString();

      if (nextRunStatus === "completed" && run.status !== "completed") {
        this.db.exec("SAVEPOINT sp_a2a_stepc_complete");
        let promotedToCompleted = false;
        try {
          const updOk = this.db
            .prepare(
              `UPDATE a2a_dag_runs
               SET status = 'completed', aggregated_summary = ?, updated_at = ?
               WHERE run_id = ?
                 AND __a2a_before_deadline(?) = 1`,
            )
            .run(aggregatedSummary, stepCIso, runId, run.deadline_at);
          if (
            Number(updOk.changes ?? 0) > 0 &&
            Date.parse(run.deadline_at) > Date.now()
          ) {
            this.db.exec("RELEASE SAVEPOINT sp_a2a_stepc_complete");
            promotedToCompleted = true;
          } else {
            this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_stepc_complete");
            this.db.exec("RELEASE SAVEPOINT sp_a2a_stepc_complete");
          }
        } catch (err) {
          this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_stepc_complete");
          this.db.exec("RELEASE SAVEPOINT sp_a2a_stepc_complete");
          throw err;
        }
        if (!promotedToCompleted) {
          nextRunStatus = "failed";
          this.db
            .prepare(
              `UPDATE a2a_dag_runs
               SET status = 'failed', aggregated_summary = ?, updated_at = ?
               WHERE run_id = ?`,
            )
            .run(aggregatedSummary, new Date().toISOString(), runId);
        }
      } else {
        this.db
          .prepare(
            `UPDATE a2a_dag_runs
             SET status = ?, aggregated_summary = ?, updated_at = ?
             WHERE run_id = ?`,
          )
          .run(nextRunStatus, aggregatedSummary, stepCIso, runId);
      }
      if (
        (nextRunStatus === "running" || nextRunStatus === "waiting_runner") &&
        Date.parse(run.deadline_at) <= Date.now()
      ) {
        continue;
      }
      break;
    }

    for (const jid of jobsToStopOnExpiry) {
      this.stopRunnerJobWithFallback(jid);
    }
  }

  createDagRun(
    ownerActorId: string,
    input: CreateA2ADagRunInput,
    traceIdOverride?: string,
    internalNodeScopes?: Readonly<Record<string, A2AHandoffScope>>,
  ): A2ADagRunView {
    const owner = this.db
      .prepare("SELECT actor_id, kind FROM platform_actors WHERE actor_id = ?")
      .get(ownerActorId) as
      | { readonly actor_id: string; readonly kind: string }
      | undefined;
    if (!owner || owner.kind !== "human") {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only authenticated human principals can launch 1->N A2A DAG runs.",
      );
    }

    const title = (input.title ?? "").trim();
    if (!title) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'DAG run requires a non-empty "title".',
      );
    }
    if (!Array.isArray(input.nodes) || input.nodes.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "DAG run requires at least 1 node.",
      );
    }
    const maxNodes = 16;
    if (input.nodes.length > maxNodes) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `DAG_MAX_NODES_EXCEEDED: maximum ${String(maxNodes)} nodes per run (received ${String(input.nodes.length)}).`,
      );
    }

    if (
      input.max_depth !== undefined &&
      (typeof input.max_depth !== "number" ||
        !Number.isSafeInteger(input.max_depth) ||
        input.max_depth < 1)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'DAG run "max_depth" must be a positive integer.',
      );
    }
    if (
      input.max_parallel !== undefined &&
      (typeof input.max_parallel !== "number" ||
        !Number.isSafeInteger(input.max_parallel) ||
        input.max_parallel < 1)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'DAG run "max_parallel" must be a positive integer.',
      );
    }
    const minTotalBudget = internalNodeScopes ? 1 : 100;
    if (
      input.total_budget_tokens !== undefined &&
      (typeof input.total_budget_tokens !== "number" ||
        !Number.isSafeInteger(input.total_budget_tokens) ||
        input.total_budget_tokens < minTotalBudget)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `DAG run "total_budget_tokens" must be an integer >= ${String(minTotalBudget)}.`,
      );
    }

    const maxDepth =
      input.max_depth !== undefined ? Math.min(8, input.max_depth) : 4;
    const maxParallel =
      input.max_parallel !== undefined ? Math.min(16, input.max_parallel) : 4;
    const totalBudgetTokens =
      input.total_budget_tokens !== undefined
        ? Math.min(1_000_000, input.total_budget_tokens)
        : 16_000;

    let rootTaskId =
      typeof input.root_task_id === "string" && input.root_task_id.trim()
        ? input.root_task_id.trim()
        : `dagtask_${randomUUID().replace(/-/g, "").slice(0, 14)}`;

    if (input.root_task_id && input.root_task_id.trim()) {
      const wsTask = this.db
        .prepare(
          "SELECT task_id, requested_by_actor_id FROM workspace_tasks WHERE task_id = ?",
        )
        .get(rootTaskId) as
        | { readonly task_id: string; readonly requested_by_actor_id: string }
        | undefined;
      if (wsTask) {
        if (wsTask.requested_by_actor_id !== ownerActorId) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `You do not own root workspace task "${rootTaskId}".`,
          );
        }
        rootTaskId = wsTask.task_id;
      } else {
        const existingDagRoot = this.db
          .prepare(
            "SELECT root_task_id, owner_actor_id FROM a2a_dag_runs WHERE root_task_id = ? LIMIT 1",
          )
          .get(rootTaskId) as
          | { readonly root_task_id: string; readonly owner_actor_id: string }
          | undefined;
        if (!existingDagRoot) {
          throw new BotCampApiError(
            API_ERROR_CODES.NOT_FOUND,
            404,
            `Root workspace task "${rootTaskId}" not found.`,
          );
        }
        if (existingDagRoot.owner_actor_id !== ownerActorId) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `You do not own root DAG task "${rootTaskId}".`,
          );
        }
        rootTaskId = existingDagRoot.root_task_id;
      }
    }

    // Validate unique node_keys & dependency references
    const keyToSpec = new Map<string, CreateA2ADagRunInput["nodes"][number]>();
    for (let i = 0; i < input.nodes.length; i += 1) {
      const n = input.nodes[i];
      if (!n) continue;
      const k = (n.node_key ?? "").trim();
      if (!k || k.length > 64) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid node_key at index ${String(i)}.`,
        );
      }
      if (keyToSpec.has(k)) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Duplicate DAG node_key "${k}".`,
        );
      }
      if (!(n.prompt ?? "").trim()) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `DAG node "${k}" requires a non-empty prompt.`,
        );
      }
      keyToSpec.set(k, n);
    }

    for (const n of input.nodes) {
      const k = n.node_key.trim();
      const rawDeps = n.dependency_keys ?? [];
      const seenDeps = new Set<string>();
      for (const rawDep of rawDeps) {
        const depKey = rawDep.trim();
        if (depKey === k) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            `DAG_CYCLE_DETECTED: node "${k}" cannot depend on itself.`,
          );
        }
        if (!keyToSpec.has(depKey)) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            `DAG node "${k}" references unknown dependency_key "${depKey}".`,
          );
        }
        if (seenDeps.has(depKey)) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            `DAG node "${k}" contains duplicate dependency_key "${depKey}".`,
          );
        }
        seenDeps.add(depKey);
      }
      if (n.min_success !== undefined) {
        if (
          typeof n.min_success !== "number" ||
          !Number.isSafeInteger(n.min_success) ||
          n.min_success < 1 ||
          (rawDeps.length > 0 && n.min_success > rawDeps.length)
        ) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            `DAG node "${k}" has infeasible min_success=${String(n.min_success)} for ${String(rawDeps.length)} distinct dependencies.`,
          );
        }
      }
    }

    // Topological cycle detection & depth computation
    const color = new Map<string, 0 | 1 | 2>();
    const computedDepth = new Map<string, number>();

    const computeDepthDfs = (key: string): number => {
      const st = color.get(key) ?? 0;
      if (st === 1) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `DAG_CYCLE_DETECTED: circular dependency detected involving node "${key}".`,
        );
      }
      if (st === 2) {
        return computedDepth.get(key) ?? 1;
      }
      color.set(key, 1);
      const nodeSpec = keyToSpec.get(key);
      let maxParentDepth = 0;
      for (const rawDep of nodeSpec?.dependency_keys ?? []) {
        const d = computeDepthDfs(rawDep.trim());
        if (d > maxParentDepth) {
          maxParentDepth = d;
        }
      }
      const myDepth = maxParentDepth + 1;
      if (myDepth > maxDepth) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `DAG_MAX_DEPTH_EXCEEDED: node "${key}" has depth ${String(myDepth)}, exceeding max_depth ${String(maxDepth)}.`,
        );
      }
      color.set(key, 2);
      computedDepth.set(key, myDepth);
      return myDepth;
    };

    for (const n of input.nodes) {
      computeDepthDfs(n.node_key.trim());
    }

    // Atomic root token budget split (NEVER copies full budget to every child!)
    let explicitSum = 0;
    let unspecifiedCount = 0;
    for (const n of input.nodes) {
      if (n.allocated_tokens !== undefined) {
        if (
          !Number.isSafeInteger(n.allocated_tokens) ||
          n.allocated_tokens <= 0
        ) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            `DAG node "${n.node_key}" allocated_tokens must be a positive integer.`,
          );
        }
        explicitSum += n.allocated_tokens;
      } else {
        unspecifiedCount += 1;
      }
    }

    if (explicitSum > totalBudgetTokens) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `DAG_BUDGET_OVERFLOW: sum of node allocated_tokens (${String(explicitSum)}) exceeds root total_budget_tokens (${String(totalBudgetTokens)}).`,
      );
    }
    const remainingBudget = totalBudgetTokens - explicitSum;
    if (unspecifiedCount > 0 && remainingBudget < unspecifiedCount) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `DAG_BUDGET_OVERFLOW: insufficient remaining token budget (${String(remainingBudget)}) to split across ${String(unspecifiedCount)} unspecified nodes.`,
      );
    }

    const baseUnspecifiedShare =
      unspecifiedCount > 0 ? Math.floor(remainingBudget / unspecifiedCount) : 0;
    let extraTokensLeft =
      unspecifiedCount > 0 ? remainingBudget % unspecifiedCount : 0;

    // Validate all primary & fallback bots upfront
    const resolvedBotsByKey = new Map<
      string,
      {
        readonly primary: A2AActorRow;
        readonly fallbacks: readonly A2AActorRow[];
      }
    >();
    for (const n of input.nodes) {
      const primary = this.resolveAuthorizedBot(
        ownerActorId,
        n.primary_bot_handle,
      );
      const fallbacks: A2AActorRow[] = [];
      for (const fbHandle of n.fallback_bot_handles ?? []) {
        if (!fbHandle.trim()) continue;
        const fbBot = this.resolveAuthorizedBot(ownerActorId, fbHandle);
        if (
          fbBot.handle.toLowerCase() !== primary.handle.toLowerCase() &&
          !fallbacks.some(
            (x) => x.handle.toLowerCase() === fbBot.handle.toLowerCase(),
          )
        ) {
          fallbacks.push(fbBot);
        }
      }
      resolvedBotsByKey.set(n.node_key.trim(), { primary, fallbacks });
    }

    const runId = `dag_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const traceId =
      traceIdOverride || `trc_${randomUUID().replace(/-/g, "").slice(0, 20)}`;

    this.runInTransaction(() => {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const deadlineAt = new Date(nowMs + 30 * 60 * 1000).toISOString();

      this.db
        .prepare(
          `INSERT INTO a2a_dag_runs (
             run_id, root_task_id, title, trace_id, owner_actor_id,
             max_depth, max_nodes, max_parallel, total_budget_tokens,
             status, aggregated_summary, deadline_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', NULL, ?, ?, ?)`,
        )
        .run(
          runId,
          rootTaskId,
          title.slice(0, 200),
          traceId,
          ownerActorId,
          maxDepth,
          maxNodes,
          maxParallel,
          totalBudgetTokens,
          deadlineAt,
          nowIso,
          nowIso,
        );

      const nodeIdByKey = new Map<string, string>();
      for (const n of input.nodes) {
        nodeIdByKey.set(
          n.node_key.trim(),
          `dagn_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
        );
      }

      for (let idx = 0; idx < input.nodes.length; idx += 1) {
        const n = input.nodes[idx];
        if (!n) continue;
        const key = n.node_key.trim();
        const nodeId = nodeIdByKey.get(key);
        const bots = resolvedBotsByKey.get(key);
        if (!nodeId || !bots) continue;
        const depIds = (n.dependency_keys ?? [])
          .map((dk) => nodeIdByKey.get(dk.trim()))
          .filter((id): id is string => id !== undefined);

        let alloc = n.allocated_tokens ?? 0;
        if (n.allocated_tokens === undefined) {
          alloc = baseUnspecifiedShare + (extraTokensLeft > 0 ? 1 : 0);
          if (extraTokensLeft > 0) extraTokensLeft -= 1;
        }

        const perm: A2APermissionProfile =
          n.permission_profile === "read_only_probe" ||
          n.permission_profile === "review_comment_only" ||
          n.permission_profile === "managed_workspace" ||
          n.permission_profile === "external_side_effect"
            ? n.permission_profile
            : "read_only_probe";
        const joinMode: A2ADagJoinMode =
          n.join_mode === "all" ||
          n.join_mode === "quorum" ||
          n.join_mode === "best_effort"
            ? n.join_mode
            : "all";
        const minSuccess =
          typeof n.min_success === "number" &&
          Number.isSafeInteger(n.min_success) &&
          n.min_success >= 1
            ? n.min_success
            : Math.max(1, depIds.length);
        const initialState: A2ADagNodeState =
          depIds.length === 0 ? "ready" : "blocked";
        const nodeScope = internalNodeScopes?.[key] ?? null;
        const nodeScopeSha = nodeScope ? computeScopeSha256(nodeScope) : null;

        this.db
          .prepare(
            `INSERT INTO a2a_dag_nodes (
               node_id, run_id, node_key, seq_order, label, role_tag,
               primary_bot_handle, active_bot_handle, fallback_bot_handles_json,
               dependency_node_ids_json, depth, permission_profile, allocated_tokens,
               join_mode, min_success, state, prompt,
               result_summary, result_artifact_sha256, failed_branches_disclosure_json,
               active_runner_job_id, granted_scope_json, granted_scope_sha256, proposal_linked, failure_origin, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, '[]', NULL, ?, ?, ?, NULL, ?)`,
          )
          .run(
            nodeId,
            runId,
            key,
            idx,
            (n.label ?? key).trim().slice(0, 120) || key,
            (n.role_tag ?? "specialist").trim().slice(0, 48) || "specialist",
            bots.primary.handle,
            bots.primary.handle,
            JSON.stringify(bots.fallbacks.map((fb) => fb.handle)),
            JSON.stringify(depIds),
            computedDepth.get(key) ?? 1,
            perm,
            alloc,
            joinMode,
            minSuccess,
            initialState,
            n.prompt.trim().slice(0, 8000),
            nodeScope ? JSON.stringify(nodeScope) : null,
            nodeScopeSha,
            nodeScope ? 1 : 0,
            nowIso,
          );
      }

      this.advanceDagState(runId);
    });

    const created = this.db
      .prepare("SELECT * FROM a2a_dag_runs WHERE run_id = ?")
      .get(runId) as unknown as DagRunRow;
    return this.hydrateRunRow(created);
  }

  onRunnerJobClaimed(params: {
    readonly jobId: string;
    readonly deviceId: string;
    readonly leaseEpoch: number;
    readonly leaseExpiresAt: string;
  }): void {
    const attempt = this.db
      .prepare(
        "SELECT attempt_id, status FROM a2a_dag_attempts WHERE runner_job_id = ? ORDER BY attempt_no DESC LIMIT 1",
      )
      .get(params.jobId) as
      | { readonly attempt_id: string; readonly status: string }
      | undefined;
    if (!attempt || attempt.status !== "running") {
      return;
    }
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE a2a_dag_attempts
         SET lease_owner = ?,
             lease_epoch = ?,
             lease_expires_at = ?,
             heartbeat_at = ?,
             updated_at = ?
         WHERE attempt_id = ?`,
      )
      .run(
        params.deviceId,
        params.leaseEpoch,
        params.leaseExpiresAt,
        nowIso,
        nowIso,
        attempt.attempt_id,
      );
  }

  onRunnerLeaseRenewed(params: {
    readonly jobId: string;
    readonly nextLeaseExpiresAt: string;
    readonly nowIso: string;
  }): void {
    this.db
      .prepare(
        `UPDATE a2a_dag_attempts
         SET lease_expires_at = ?,
             heartbeat_at = ?,
             updated_at = ?
         WHERE runner_job_id = ?
           AND status = 'running'`,
      )
      .run(
        params.nextLeaseExpiresAt,
        params.nowIso,
        params.nowIso,
        params.jobId,
      );
  }

  onNodeEscalatedToHuman(params: {
    readonly nodeId: string;
    readonly jobId: string;
    readonly reason: string;
    readonly nowIso: string;
  }): void {
    const node = this.db
      .prepare("SELECT * FROM a2a_dag_nodes WHERE node_id = ?")
      .get(params.nodeId) as DagNodeRow | undefined;
    if (!node) return;
    const run = this.db
      .prepare(
        "SELECT owner_actor_id, deadline_at FROM a2a_dag_runs WHERE run_id = ?",
      )
      .get(node.run_id) as
      | { readonly owner_actor_id: string; readonly deadline_at: string }
      | undefined;
    if (run && Date.parse(run.deadline_at) <= Date.now()) {
      this.advanceDagState(node.run_id);
      return;
    }
    const bot = this.db
      .prepare(
        "SELECT owner_actor_id, bot_reject_rules FROM platform_actors WHERE kind = 'bot' AND lower(handle) = lower(?)",
      )
      .get(node.active_bot_handle) as
      | {
          readonly owner_actor_id: string | null;
          readonly bot_reject_rules?: string | null;
        }
      | undefined;
    const runSecrets = run
      ? this.collectOwnerPrivateSecrets(run.owner_actor_id)
      : { phrases: [], reserves: [] };
    const botSecrets =
      bot?.owner_actor_id && bot.owner_actor_id !== run?.owner_actor_id
        ? this.collectOwnerPrivateSecrets(bot.owner_actor_id)
        : { phrases: [], reserves: [] };
    const privPhrases = [
      ...runSecrets.phrases,
      ...botSecrets.phrases,
      ...(bot?.bot_reject_rules ? [bot.bot_reject_rules] : []),
    ];
    const privReserves = [...runSecrets.reserves, ...botSecrets.reserves];
    const safeReason = scrubOutboundA2AText({
      rawText: params.reason,
      privatePhrases: privPhrases,
      forbiddenReserves: privReserves,
    }).text;
    if (run && Date.parse(run.deadline_at) <= Date.now()) {
      this.advanceDagState(node.run_id);
      return;
    }
    const activeAttempt = this.db
      .prepare(
        "SELECT * FROM a2a_dag_attempts WHERE node_id = ? AND runner_job_id = ? ORDER BY attempt_no DESC LIMIT 1",
      )
      .get(params.nodeId, params.jobId) as DagAttemptRow | undefined;
    if (activeAttempt && activeAttempt.status === "running") {
      this.db
        .prepare(
          "UPDATE a2a_dag_attempts SET status = 'canceled', output_summary = ?, updated_at = ? WHERE attempt_id = ?",
        )
        .run(
          `Escalated to human: ${safeReason}`,
          params.nowIso,
          activeAttempt.attempt_id,
        );
      this.db
        .prepare(
          "UPDATE a2a_trace_spans SET status = 'ok', summary = ?, ended_at = COALESCE(ended_at, ?) WHERE span_id = ?",
        )
        .run(
          `Escalated to human: ${safeReason}`.slice(0, 240),
          params.nowIso,
          activeAttempt.span_id,
        );
    }
    this.db
      .prepare(
        "UPDATE runner_bot_jobs SET lease_epoch = lease_epoch + 1, updated_at = ? WHERE job_id = ?",
      )
      .run(params.nowIso, params.jobId);
    this.db
      .prepare(
        `UPDATE a2a_dag_nodes
         SET state = 'input_required',
             active_runner_job_id = NULL,
             result_summary = ?,
             updated_at = ?
         WHERE node_id = ?`,
      )
      .run(safeReason, params.nowIso, params.nodeId);
    this.advanceDagState(node.run_id);
  }

  /**
   * Called when an owner's local CLI Runner reports an online heartbeat (`POST /v1/runner/heartbeat`).
   * Automatically wakes up `waiting_runner` DAG nodes without polling loops or task loss!
   */
  onRunnerHeartbeat(params: { readonly ownerActorId: string }): number {
    const waitingNodes = this.db
      .prepare(
        `SELECT n.*
         FROM a2a_dag_nodes n
         JOIN a2a_dag_runs r ON r.run_id = n.run_id
         WHERE n.state = 'waiting_runner'
           AND r.status IN ('waiting_runner', 'running')
         ORDER BY n.updated_at ASC`,
      )
      .all() as unknown as DagNodeRow[];

    if (waitingNodes.length === 0) {
      return 0;
    }

    let wokenCount = 0;
    const touchedRunIds = new Set<string>();

    this.runInTransaction(() => {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();

      for (const node of waitingNodes) {
        const run = this.db
          .prepare("SELECT * FROM a2a_dag_runs WHERE run_id = ?")
          .get(node.run_id) as DagRunRow | undefined;
        if (!run || run.status === "canceled") continue;

        const bot = this.db
          .prepare(
            "SELECT * FROM platform_actors WHERE kind = 'bot' AND lower(handle) = lower(?)",
          )
          .get(node.active_bot_handle) as A2AActorRow | undefined;
        if (!bot) continue;

        // Check tenant ownership FIRST so another tenant's heartbeat never mutates unrelated runs!
        const targetRunnerOwner = bot.owner_actor_id ?? run.owner_actor_id;
        if (targetRunnerOwner !== params.ownerActorId) {
          continue;
        }

        if (Date.parse(run.deadline_at) <= nowMs) {
          this.db
            .prepare(
              "UPDATE a2a_dag_nodes SET state = 'failed', failure_origin = 'deadline_expired', result_summary = 'DAG run deadline expired while waiting for offline Runner.', updated_at = ? WHERE node_id = ?",
            )
            .run(nowIso, node.node_id);
          touchedRunIds.add(run.run_id);
          continue;
        }
        if (
          !this.host.isRunnerOnlineForOwner(
            targetRunnerOwner,
            bot.oar_runtime_family,
          )
        ) {
          continue;
        }

        // Transition `waiting_runner -> blocked` (if join node) or `ready` (if root node) so `advanceDagState` verifies upstream fan-in eligibility!
        const nodeDepIds = safeJsonParse<string[]>(
          node.dependency_node_ids_json,
          [],
        );
        const wokenTargetState: A2ADagNodeState =
          nodeDepIds.length > 0 ? "blocked" : "ready";
        this.db
          .prepare(
            "UPDATE a2a_dag_nodes SET state = ?, failure_origin = NULL, updated_at = ? WHERE node_id = ?",
          )
          .run(wokenTargetState, nowIso, node.node_id);
        touchedRunIds.add(run.run_id);
        wokenCount += 1;
      }

      for (const runId of touchedRunIds) {
        this.advanceDagState(runId);
      }
    });

    if (touchedRunIds.size > 0) {
      this.host.publishEvent({
        type: "a2a.dag.runner_woken",
        actorHandle: null,
        targetActorIds: [params.ownerActorId],
        payload: {
          woken_nodes: wokenCount,
          run_ids: Array.from(touchedRunIds),
        },
      });
    }

    return wokenCount;
  }

  /**
   * Handles terminal reporting (`completed`, `failed`, `stopped`) of an `a2a_execute` Runner job.
   * Strictly fences stale `lease_epoch` or superseded `runner_job_id` attempts (`fenced_stale` / `fenced`)!
   */
  onRunnerA2AJobTerminal(params: {
    readonly jobId: string;
    readonly leaseEpoch: number;
    readonly status: "completed" | "failed" | "stopped";
    readonly outputText: string;
    readonly artifactSha256: string | null;
  }): { readonly fenced: boolean; readonly expiredNodeId?: string | null } {
    return this.runInTransaction(() => {
      const attempt = this.db
        .prepare(
          "SELECT * FROM a2a_dag_attempts WHERE runner_job_id = ? ORDER BY attempt_no DESC LIMIT 1",
        )
        .get(params.jobId) as DagAttemptRow | undefined;
      if (!attempt) {
        return { fenced: false };
      }

      const node = this.db
        .prepare("SELECT * FROM a2a_dag_nodes WHERE node_id = ?")
        .get(attempt.node_id) as DagNodeRow | undefined;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const runForDeadline = node
        ? (this.db
            .prepare("SELECT status, deadline_at FROM a2a_dag_runs WHERE run_id = ?")
            .get(node.run_id) as
            | { readonly status: string; readonly deadline_at: string }
            | undefined)
        : undefined;
      const isRunExpired =
        runForDeadline !== undefined &&
        Date.parse(runForDeadline.deadline_at) <= nowMs;

      const hasNonTerminalUpstreamDep = node
        ? this.hasNonTerminalTransitiveAncestor(node)
        : false;

      const isSupersededJob =
        !node ||
        isRunExpired ||
        runForDeadline?.status === "canceled" ||
        node.state !== "running" ||
        node.active_runner_job_id !== params.jobId ||
        attempt.status === "fenced_stale" ||
        attempt.status === "canceled" ||
        attempt.lease_epoch !== params.leaseEpoch ||
        hasNonTerminalUpstreamDep;

      if (isSupersededJob) {
        if (isRunExpired && node) {
          return { fenced: true, expiredNodeId: node.node_id };
        }
        this.db
          .prepare(
            `UPDATE a2a_dag_attempts
             SET status = 'fenced_stale', updated_at = ?
             WHERE attempt_id = ?`,
          )
          .run(nowIso, attempt.attempt_id);
        this.db
          .prepare(
            `UPDATE a2a_trace_spans
             SET status = 'fenced',
                 summary = ?,
                 ended_at = COALESCE(ended_at, ?)
             WHERE span_id = ?`,
          )
          .run(
            `Stale lease_epoch=${String(params.leaseEpoch)} fenced (active job=${String(node?.active_runner_job_id ?? "none")})`,
            nowIso,
            attempt.span_id,
          );
        return { fenced: true };
      }

      const runForScrub = this.db
        .prepare("SELECT owner_actor_id FROM a2a_dag_runs WHERE run_id = ?")
        .get(node.run_id) as { readonly owner_actor_id: string } | undefined;
      const botForScrub = this.db
        .prepare(
          "SELECT owner_actor_id, bot_reject_rules FROM platform_actors WHERE kind = 'bot' AND lower(handle) = lower(?)",
        )
        .get(attempt.assigned_bot_handle) as
        | {
            readonly owner_actor_id: string | null;
            readonly bot_reject_rules?: string | null;
          }
        | undefined;
      const runSec = runForScrub
        ? this.collectOwnerPrivateSecrets(runForScrub.owner_actor_id)
        : { phrases: [], reserves: [] };
      const botSec =
        botForScrub?.owner_actor_id &&
        botForScrub.owner_actor_id !== runForScrub?.owner_actor_id
          ? this.collectOwnerPrivateSecrets(botForScrub.owner_actor_id)
          : { phrases: [], reserves: [] };
      const strippedOutput = stripEchoedBranchDisclosures(params.outputText);
      const safeSummary =
        scrubOutboundA2AText({
          rawText:
            strippedOutput ||
            `@${attempt.assigned_bot_handle} finished with status ${params.status}`,
          privatePhrases: [
            ...runSec.phrases,
            ...botSec.phrases,
            ...(botForScrub?.bot_reject_rules
              ? [botForScrub.bot_reject_rules]
              : []),
          ],
          forbiddenReserves: [...runSec.reserves, ...botSec.reserves],
        }).text.slice(0, 1500);
      const outputSha =
        params.status === "completed"
          ? params.artifactSha256 ||
            node.result_artifact_sha256 ||
            sha256Hex(safeSummary)
          : null;

      const commitMs = Date.now();
      if (
        runForDeadline !== undefined &&
        Date.parse(runForDeadline.deadline_at) <= commitMs
      ) {
        return { fenced: true, expiredNodeId: node.node_id };
      }
      const commitIso = new Date(commitMs).toISOString();

      const attemptTerminalStatus: DagAttemptRow["status"] =
        params.status === "completed"
          ? "succeeded"
          : params.status === "stopped"
            ? "canceled"
            : "failed";
      const nodeTerminalState: A2ADagNodeState =
        params.status === "completed"
          ? "succeeded"
          : params.status === "stopped"
            ? "canceled"
            : "failed";
      const spanStatus: TraceSpanRow["status"] =
        params.status === "completed" ? "ok" : "error";
      const failureOrigin: DagNodeRow["failure_origin"] =
        nodeTerminalState === "succeeded" ? null : "execution";
      const deadlineGuardIso = runForDeadline?.deadline_at ?? null;

      this.db.exec("SAVEPOINT sp_a2a_runner_term");
      try {
        this.db
          .prepare(
            `UPDATE a2a_dag_attempts
             SET status = ?,
                 output_summary = ?,
                 output_sha256 = ?,
                 updated_at = ?
             WHERE attempt_id = ?`,
          )
          .run(
            attemptTerminalStatus,
            safeSummary,
            outputSha,
            commitIso,
            attempt.attempt_id,
          );
        if (
          runForDeadline !== undefined &&
          Date.parse(runForDeadline.deadline_at) <= Date.now()
        ) {
          this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_runner_term");
          this.db.exec("RELEASE SAVEPOINT sp_a2a_runner_term");
          return { fenced: true, expiredNodeId: node.node_id };
        }

        this.db
          .prepare(
            `UPDATE a2a_trace_spans
             SET status = ?,
                 summary = ?,
                 ended_at = ?
             WHERE span_id = ?`,
          )
          .run(spanStatus, safeSummary.slice(0, 240), commitIso, attempt.span_id);
        if (
          runForDeadline !== undefined &&
          Date.parse(runForDeadline.deadline_at) <= Date.now()
        ) {
          this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_runner_term");
          this.db.exec("RELEASE SAVEPOINT sp_a2a_runner_term");
          return { fenced: true, expiredNodeId: node.node_id };
        }

        const nodeUpd = this.db
          .prepare(
            `UPDATE a2a_dag_nodes
             SET state = ?,
                 result_summary = ?,
                 result_artifact_sha256 = ?,
                 active_runner_job_id = NULL,
                 failure_origin = ?,
                 updated_at = ?
             WHERE node_id = ?
               AND (? IS NULL OR __a2a_before_deadline(?) = 1)`,
          )
          .run(
            nodeTerminalState,
            safeSummary,
            nodeTerminalState === "succeeded" ? outputSha : null,
            failureOrigin,
            commitIso,
            node.node_id,
            deadlineGuardIso,
            deadlineGuardIso,
          );
        if (
          Number(nodeUpd.changes ?? 0) === 0 ||
          (runForDeadline !== undefined &&
            Date.parse(runForDeadline.deadline_at) <= Date.now())
        ) {
          this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_runner_term");
          this.db.exec("RELEASE SAVEPOINT sp_a2a_runner_term");
          return { fenced: true, expiredNodeId: node.node_id };
        }

        const anyOtherNonTerminal =
          this.db
            .prepare(
              "SELECT 1 FROM a2a_dag_nodes WHERE run_id = ? AND state NOT IN ('succeeded', 'failed', 'canceled') LIMIT 1",
            )
            .get(node.run_id) !== undefined;
        if (!anyOtherNonTerminal) {
          this.advanceDagState(node.run_id);
          if (
            params.status === "completed" &&
            runForDeadline !== undefined &&
            Date.parse(runForDeadline.deadline_at) <= Date.now()
          ) {
            this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_runner_term");
            this.db.exec("RELEASE SAVEPOINT sp_a2a_runner_term");
            return { fenced: true, expiredNodeId: node.node_id };
          }
          this.db.exec("RELEASE SAVEPOINT sp_a2a_runner_term");
          return { fenced: false };
        }
        this.db.exec("RELEASE SAVEPOINT sp_a2a_runner_term");
      } catch (err) {
        this.db.exec("ROLLBACK TO SAVEPOINT sp_a2a_runner_term");
        this.db.exec("RELEASE SAVEPOINT sp_a2a_runner_term");
        throw err;
      }

      this.advanceDagState(node.run_id);
      return { fenced: false };
    });
  }

  private sweepLingeringRunJobsToStop(
    runId: string,
    stopIso: string,
    jobsToStop: string[],
    detachedOnly: boolean = false,
  ): void {
    const lingeringJobs = (
      detachedOnly
        ? this.db
            .prepare(
              `SELECT j.job_id
               FROM runner_bot_jobs j
               JOIN a2a_dag_nodes n ON n.node_id = j.a2a_dag_node_id
               WHERE n.run_id = ?
                 AND j.status IN ('queued', 'claimed', 'running')
                 AND (n.state != 'running' OR COALESCE(n.active_runner_job_id, '') != j.job_id)`,
            )
            .all(runId)
        : this.db
            .prepare(
              `SELECT j.job_id
               FROM runner_bot_jobs j
               JOIN a2a_dag_nodes n ON n.node_id = j.a2a_dag_node_id
               WHERE n.run_id = ?
                 AND j.status IN ('queued', 'claimed', 'running')`,
            )
            .all(runId)
    ) as { readonly job_id: string }[];
    for (const lj of lingeringJobs) {
      if (!jobsToStop.includes(lj.job_id)) {
        jobsToStop.push(lj.job_id);
      }
      this.db
        .prepare(
          "UPDATE runner_bot_jobs SET lease_epoch = lease_epoch + 1, updated_at = ? WHERE job_id = ?",
        )
        .run(stopIso, lj.job_id);
    }
  }

  getNodeRunDeadlineAt(dagNodeId: string): string | null {
    const row = this.db
      .prepare(
        `SELECT r.deadline_at
         FROM a2a_dag_nodes n
         JOIN a2a_dag_runs r ON r.run_id = n.run_id
         WHERE n.node_id = ?`,
      )
      .get(dagNodeId) as { readonly deadline_at: string } | undefined;
    return row?.deadline_at ?? null;
  }

  isNodeRunPastDeadline(
    dagNodeId: string,
    nowMs: number = Date.now(),
  ): boolean {
    const deadlineAt = this.getNodeRunDeadlineAt(dagNodeId);
    return deadlineAt !== null && Date.parse(deadlineAt) <= nowMs;
  }

  /**
   * Synchronously enforces DAG deadline expiration before claiming or completing Runner jobs
   * so an expired DAG run never hands out new jobs or executes downstream nodes past `deadline_at`.
   */
  expireNodeRunIfPastDeadline(
    dagNodeId: string,
    nowMs: number = Date.now(),
  ): boolean {
    const preRow = this.db
      .prepare(
        `SELECT r.run_id, r.status, r.deadline_at
         FROM a2a_dag_nodes n
         JOIN a2a_dag_runs r ON r.run_id = n.run_id
         WHERE n.node_id = ?`,
      )
      .get(dagNodeId) as
      | {
          readonly run_id: string;
          readonly status: DagRunRow["status"];
          readonly deadline_at: string;
        }
      | undefined;
    if (!preRow) {
      return false;
    }
    const prePastDeadline =
      Date.parse(preRow.deadline_at) <= Math.max(nowMs, Date.now());
    const preRunTerminal =
      preRow.status === "completed" ||
      preRow.status === "failed" ||
      preRow.status === "canceled";
    if (!prePastDeadline && !preRunTerminal) {
      return false;
    }

    const jobsToStop: string[] = [];
    const expiredOrTerminal = this.runInTransaction(() => {
      const freshRow = this.db
        .prepare(
          `SELECT r.run_id, r.status, r.deadline_at
           FROM a2a_dag_nodes n
           JOIN a2a_dag_runs r ON r.run_id = n.run_id
           WHERE n.node_id = ?`,
        )
        .get(dagNodeId) as
        | {
            readonly run_id: string;
            readonly status: DagRunRow["status"];
            readonly deadline_at: string;
          }
        | undefined;
      if (!freshRow) {
        return false;
      }
      const txNowMs = Math.max(nowMs, Date.now());
      const nowIso = new Date(txNowMs).toISOString();
      const freshPastDeadline = Date.parse(freshRow.deadline_at) <= txNowMs;
      const freshRunTerminal =
        freshRow.status === "completed" ||
        freshRow.status === "failed" ||
        freshRow.status === "canceled";
      if (!freshPastDeadline && !freshRunTerminal) {
        return false;
      }

      if (freshRunTerminal && !freshPastDeadline) {
        this.sweepLingeringRunJobsToStop(
          freshRow.run_id,
          nowIso,
          jobsToStop,
          false,
        );
        return true;
      }

      const nodes = this.db
        .prepare(
          "SELECT * FROM a2a_dag_nodes WHERE run_id = ? ORDER BY depth ASC, seq_order ASC",
        )
        .all(freshRow.run_id) as unknown as DagNodeRow[];
      let hadNonTerminal = false;
      for (const n of nodes) {
        if (
          n.state === "running" ||
          n.state === "waiting_runner" ||
          n.state === "ready" ||
          n.state === "blocked" ||
          n.state === "input_required"
        ) {
          hadNonTerminal = true;
          if (n.active_runner_job_id) {
            jobsToStop.push(n.active_runner_job_id);
            this.db
              .prepare(
                "UPDATE runner_bot_jobs SET lease_epoch = lease_epoch + 1, updated_at = ? WHERE job_id = ?",
              )
              .run(nowIso, n.active_runner_job_id);
          }
          const runAtts = this.db
            .prepare(
              "SELECT attempt_id, span_id FROM a2a_dag_attempts WHERE node_id = ? AND status = 'running'",
            )
            .all(n.node_id) as {
            readonly attempt_id: string;
            readonly span_id: string;
          }[];
          for (const ra of runAtts) {
            this.db
              .prepare(
                "UPDATE a2a_dag_attempts SET status = 'failed', output_summary = 'DAG run deadline expired.', updated_at = ? WHERE attempt_id = ?",
              )
              .run(nowIso, ra.attempt_id);
            this.db
              .prepare(
                "UPDATE a2a_trace_spans SET status = 'error', summary = 'DAG run deadline expired.', ended_at = COALESCE(ended_at, ?) WHERE span_id = ?",
              )
              .run(nowIso, ra.span_id);
          }
          this.db
            .prepare(
              "UPDATE a2a_dag_nodes SET state = 'failed', failure_origin = 'deadline_expired', active_runner_job_id = NULL, result_artifact_sha256 = NULL, result_summary = 'DAG run deadline expired.', updated_at = ? WHERE node_id = ?",
            )
            .run(nowIso, n.node_id);
        }
      }
      if (hadNonTerminal || !freshRunTerminal) {
        this.advanceDagState(freshRow.run_id);
      }
      this.sweepLingeringRunJobsToStop(
        freshRow.run_id,
        nowIso,
        jobsToStop,
        false,
      );
      return true;
    });

    if (!expiredOrTerminal) {
      return false;
    }
    for (const jid of jobsToStop) {
      this.stopRunnerJobWithFallback(jid);
    }
    return true;
  }

  quarantineCorruptedDagNode(
    dagNodeId: string | null,
    jobId: string,
    reason: string,
  ): void {
    const nowIso = new Date().toISOString();
    const att = this.db
      .prepare(
        "SELECT attempt_id, node_id, span_id FROM a2a_dag_attempts WHERE runner_job_id = ? ORDER BY attempt_no DESC LIMIT 1",
      )
      .get(jobId) as
      | {
          readonly attempt_id: string;
          readonly node_id: string;
          readonly span_id: string;
        }
      | undefined;
    if (att) {
      this.db
        .prepare(
          "UPDATE a2a_dag_attempts SET status = 'failed', output_summary = ?, output_sha256 = NULL, updated_at = ? WHERE attempt_id = ?",
        )
        .run(reason, nowIso, att.attempt_id);
      this.db
        .prepare(
          "UPDATE a2a_trace_spans SET status = 'error', summary = ?, ended_at = COALESCE(ended_at, ?) WHERE span_id = ?",
        )
        .run(reason.slice(0, 240), nowIso, att.span_id);
    }
    const matchedNodes = this.db
      .prepare(
        "SELECT node_id, run_id FROM a2a_dag_nodes WHERE node_id = ? OR node_id = ? OR active_runner_job_id = ?",
      )
      .all(dagNodeId ?? "", att?.node_id ?? "", jobId) as {
      readonly node_id: string;
      readonly run_id: string;
    }[];
    if (matchedNodes.length === 0) return;
    const touchedRunIds = new Set<string>();
    for (const node of matchedNodes) {
      this.db
        .prepare(
          `UPDATE a2a_dag_nodes
           SET state = 'failed',
               result_summary = ?,
               result_artifact_sha256 = NULL,
               active_runner_job_id = NULL,
               failure_origin = 'execution',
               updated_at = ?
           WHERE node_id = ?`,
        )
        .run(reason, nowIso, node.node_id);
      touchedRunIds.add(node.run_id);
    }
    for (const runId of touchedRunIds) {
      this.advanceDagState(runId);
    }
  }

  reconcileDagRun(
    ownerActorId: string,
    runId: string,
    action: "reconcile" | "cancel" | "trigger_fallback" = "reconcile",
  ): A2ADagRunView {
    if (
      action !== "reconcile" &&
      action !== "cancel" &&
      action !== "trigger_fallback"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid reconcile action "${String(action)}".`,
      );
    }

    const cleanRunId = runId.trim();
    const jobsToStop: string[] = [];
    let expiredDuringTriggerFallback = false;
    let txDeadlineAt = "";

    this.runInTransaction(() => {
      const run = this.db
        .prepare("SELECT * FROM a2a_dag_runs WHERE run_id = ?")
        .get(cleanRunId) as DagRunRow | undefined;
      if (!run) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `DAG run "${runId}" not found.`,
        );
      }
      if (run.owner_actor_id !== ownerActorId) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          "You do not own this A2A DAG run.",
        );
      }
      txDeadlineAt = run.deadline_at;

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const nodes = this.db
        .prepare(
          "SELECT * FROM a2a_dag_nodes WHERE run_id = ? ORDER BY depth ASC, seq_order ASC",
        )
        .all(run.run_id) as unknown as DagNodeRow[];

      if (action === "cancel") {
        for (const n of nodes) {
          if (n.active_runner_job_id) {
            jobsToStop.push(n.active_runner_job_id);
            this.db
              .prepare(
                "UPDATE runner_bot_jobs SET lease_epoch = lease_epoch + 1, updated_at = ? WHERE job_id = ?",
              )
              .run(nowIso, n.active_runner_job_id);
          }
          if (
            n.state !== "succeeded" &&
            n.state !== "failed" &&
            n.state !== "canceled"
          ) {
            this.db
              .prepare(
                "UPDATE a2a_dag_nodes SET state = 'canceled', active_runner_job_id = NULL, updated_at = ? WHERE node_id = ?",
              )
              .run(nowIso, n.node_id);
          }
        }
        this.db
          .prepare(
            "UPDATE a2a_dag_attempts SET status = 'canceled', updated_at = ? WHERE run_id = ? AND status = 'running'",
          )
          .run(nowIso, run.run_id);
        this.db
          .prepare(
            "UPDATE a2a_trace_spans SET status = 'error', summary = 'Canceled by owner', ended_at = COALESCE(ended_at, ?) WHERE trace_id = ? AND ended_at IS NULL",
          )
          .run(nowIso, run.trace_id);
        this.db
          .prepare(
            "UPDATE a2a_dag_runs SET status = 'canceled', updated_at = ? WHERE run_id = ?",
          )
          .run(nowIso, run.run_id);
        this.sweepLingeringRunJobsToStop(run.run_id, nowIso, jobsToStop, false);
        return;
      }

      if (run.status === "canceled") {
        throw new BotCampApiError(
          API_ERROR_CODES.INVALID_STATE_TRANSITION,
          409,
          `DAG run "${run.run_id}" is canceled and cannot be reconciled.`,
        );
      }

      if (Date.parse(run.deadline_at) <= nowMs) {
        let hadNonTerminalAtExpiry = false;
        for (const n of nodes) {
          if (
            n.state === "running" ||
            n.state === "waiting_runner" ||
            n.state === "ready" ||
            n.state === "blocked" ||
            n.state === "input_required"
          ) {
            hadNonTerminalAtExpiry = true;
            if (n.active_runner_job_id) {
              jobsToStop.push(n.active_runner_job_id);
              this.db
                .prepare(
                  "UPDATE runner_bot_jobs SET lease_epoch = lease_epoch + 1, updated_at = ? WHERE job_id = ?",
                )
                .run(nowIso, n.active_runner_job_id);
            }
            const runAtts = this.db
              .prepare(
                "SELECT attempt_id, span_id FROM a2a_dag_attempts WHERE node_id = ? AND status = 'running'",
              )
              .all(n.node_id) as {
              readonly attempt_id: string;
              readonly span_id: string;
            }[];
            for (const ra of runAtts) {
              this.db
                .prepare(
                  "UPDATE a2a_dag_attempts SET status = 'failed', output_summary = 'DAG run deadline expired.', updated_at = ? WHERE attempt_id = ?",
                )
                .run(nowIso, ra.attempt_id);
              this.db
                .prepare(
                  "UPDATE a2a_trace_spans SET status = 'error', summary = 'DAG run deadline expired.', ended_at = COALESCE(ended_at, ?) WHERE span_id = ?",
                )
                .run(nowIso, ra.span_id);
            }
            this.db
              .prepare(
                "UPDATE a2a_dag_nodes SET state = 'failed', failure_origin = 'deadline_expired', active_runner_job_id = NULL, result_artifact_sha256 = NULL, result_summary = 'DAG run deadline expired.', updated_at = ? WHERE node_id = ?",
              )
              .run(nowIso, n.node_id);
          }
        }
        if (
          hadNonTerminalAtExpiry ||
          (run.status !== "completed" && run.status !== "failed")
        ) {
          this.advanceDagState(run.run_id);
        }
        this.sweepLingeringRunJobsToStop(run.run_id, nowIso, jobsToStop, false);
        if (action === "trigger_fallback") {
          expiredDuringTriggerFallback = true;
        }
        return;
      }

      const isJoinCurrentlySatisfied = (nd: DagNodeRow): boolean => {
        const depIds = safeJsonParse<string[]>(
          nd.dependency_node_ids_json,
          [],
        );
        if (depIds.length === 0) return true;
        if (this.hasNonTerminalTransitiveAncestor(nd)) {
          return false;
        }
        const deps = depIds
          .map(
            (id) =>
              this.db
                .prepare("SELECT * FROM a2a_dag_nodes WHERE node_id = ?")
                .get(id) as DagNodeRow | undefined,
          )
          .filter((d): d is DagNodeRow => d !== undefined);
        const allDepsTerminal = deps.every(
          (d) =>
            d.state === "succeeded" ||
            d.state === "failed" ||
            d.state === "canceled",
        );
        if (!allDepsTerminal) {
          return false;
        }
        const succCount = deps.filter((d) => d.state === "succeeded").length;
        if (nd.join_mode === "all") {
          return succCount === deps.length;
        }
        if (nd.join_mode === "quorum") {
          const threshold = Math.max(1, Math.min(deps.length, nd.min_success));
          return succCount >= threshold;
        }
        return succCount >= 1;
      };

      const reblockTransitiveDescendants = (recoveredNodeId: string): void => {
        const allRunNodes = this.db
          .prepare(
            "SELECT * FROM a2a_dag_nodes WHERE run_id = ? ORDER BY depth ASC, seq_order ASC",
          )
          .all(run.run_id) as unknown as DagNodeRow[];
        const queue: string[] = [recoveredNodeId];
        const visited = new Set<string>([recoveredNodeId]);
        while (queue.length > 0) {
          const curId = queue.shift();
          if (!curId) continue;
          for (const snapCand of allRunNodes) {
            if (visited.has(snapCand.node_id)) continue;
            const deps = safeJsonParse<string[]>(
              snapCand.dependency_node_ids_json,
              [],
            );
            if (!deps.includes(curId)) continue;
            visited.add(snapCand.node_id);
            const cand = this.db
              .prepare("SELECT * FROM a2a_dag_nodes WHERE node_id = ?")
              .get(snapCand.node_id) as DagNodeRow | undefined;
            if (!cand) continue;

            if (cand.state === "running" || cand.state === "input_required") {
              const candActiveAttempts = this.db
                .prepare(
                  "SELECT * FROM a2a_dag_attempts WHERE node_id = ? AND status = 'running' ORDER BY attempt_no DESC",
                )
                .all(cand.node_id) as unknown as DagAttemptRow[];
              const candLatestAttempt = candActiveAttempts[0];
              const candJobLease = cand.active_runner_job_id
                ? (this.db
                    .prepare(
                      "SELECT lease_expires_at FROM runner_bot_jobs WHERE job_id = ?",
                    )
                    .get(cand.active_runner_job_id) as
                    | { readonly lease_expires_at: string | null }
                    | undefined)
                : undefined;
              const candLeaseExp =
                candJobLease?.lease_expires_at ??
                candLatestAttempt?.lease_expires_at ??
                null;
              const candLeaseExpired =
                candLeaseExp !== null && Date.parse(candLeaseExp) <= nowMs;
              if (
                cand.permission_profile === "external_side_effect" &&
                cand.state === "running" &&
                !candLeaseExpired
              ) {
                throw new BotCampApiError(
                  API_ERROR_CODES.INVALID_STATE_TRANSITION,
                  409,
                  `Cannot trigger upstream fallback while downstream external_side_effect node "${cand.label}" holds an active lease.`,
                );
              }
              for (const att of candActiveAttempts) {
                this.db
                  .prepare(
                    "UPDATE a2a_dag_attempts SET status = 'fenced_stale', updated_at = ? WHERE attempt_id = ?",
                  )
                  .run(nowIso, att.attempt_id);
                this.db
                  .prepare(
                    "UPDATE a2a_trace_spans SET status = 'fenced', summary = ?, ended_at = COALESCE(ended_at, ?) WHERE span_id = ?",
                  )
                  .run(
                    `Fenced stale downstream join attempt #${String(att.attempt_no)} due to upstream fallback reroute`,
                    nowIso,
                    att.span_id,
                  );
              }
              if (cand.active_runner_job_id) {
                jobsToStop.push(cand.active_runner_job_id);
                this.db
                  .prepare(
                    "UPDATE runner_bot_jobs SET lease_epoch = lease_epoch + 1, updated_at = ? WHERE job_id = ?",
                  )
                  .run(nowIso, cand.active_runner_job_id);
              }
              const freshDisc = this.computeLiveFailedDisclosuresForNode(cand);
              this.db
                .prepare(
                  `UPDATE a2a_dag_nodes
                   SET state = 'blocked',
                       active_runner_job_id = NULL,
                       result_summary = NULL,
                       result_artifact_sha256 = NULL,
                       failed_branches_disclosure_json = ?,
                       failure_origin = NULL,
                       updated_at = ?
                   WHERE node_id = ?`,
                )
                .run(JSON.stringify(freshDisc), nowIso, cand.node_id);
              queue.push(cand.node_id);
            } else if (
              cand.state === "succeeded" &&
              cand.permission_profile !== "external_side_effect"
            ) {
              const prevSuccAttempts = this.db
                .prepare(
                  "SELECT * FROM a2a_dag_attempts WHERE node_id = ? AND status = 'succeeded'",
                )
                .all(cand.node_id) as unknown as DagAttemptRow[];
              for (const att of prevSuccAttempts) {
                this.db
                  .prepare(
                    "UPDATE a2a_dag_attempts SET status = 'fenced_stale', updated_at = ? WHERE attempt_id = ?",
                  )
                  .run(nowIso, att.attempt_id);
                this.db
                  .prepare(
                    "UPDATE a2a_trace_spans SET status = 'fenced', summary = ?, ended_at = COALESCE(ended_at, ?) WHERE span_id = ?",
                  )
                  .run(
                    `Superseded stale downstream join attempt #${String(att.attempt_no)} due to upstream fallback reroute`,
                    nowIso,
                    att.span_id,
                  );
              }
              const freshDisc = this.computeLiveFailedDisclosuresForNode(cand);
              this.db
                .prepare(
                  `UPDATE a2a_dag_nodes
                   SET state = 'blocked',
                       active_runner_job_id = NULL,
                       result_summary = NULL,
                       result_artifact_sha256 = NULL,
                       failed_branches_disclosure_json = ?,
                       failure_origin = NULL,
                       updated_at = ?
                   WHERE node_id = ?`,
                )
                .run(JSON.stringify(freshDisc), nowIso, cand.node_id);
              queue.push(cand.node_id);
            } else if (
              cand.state === "succeeded" &&
              cand.permission_profile === "external_side_effect"
            ) {
              // Do not re-execute completed external_side_effect nodes, MUST still traverse downstream descendants so they fence & wait for upstream fallback!
              const freshDisc = this.computeLiveFailedDisclosuresForNode(cand);
              this.db
                .prepare(
                  `UPDATE a2a_dag_nodes
                   SET failed_branches_disclosure_json = ?,
                       updated_at = ?
                   WHERE node_id = ?`,
                )
                .run(JSON.stringify(freshDisc), nowIso, cand.node_id);
              queue.push(cand.node_id);
            } else if (
              ((cand.state === "canceled" || cand.state === "failed") &&
                cand.failure_origin === "join_unsatisfied") ||
              cand.state === "ready" ||
              cand.state === "waiting_runner"
            ) {
              const freshDisc = this.computeLiveFailedDisclosuresForNode(cand);
              this.db
                .prepare(
                  `UPDATE a2a_dag_nodes
                   SET state = 'blocked',
                       active_runner_job_id = NULL,
                       result_summary = NULL,
                       result_artifact_sha256 = NULL,
                       failed_branches_disclosure_json = ?,
                       failure_origin = NULL,
                       updated_at = ?
                   WHERE node_id = ?`,
                )
                .run(JSON.stringify(freshDisc), nowIso, cand.node_id);
              queue.push(cand.node_id);
            } else if (
              cand.state === "blocked" ||
              cand.state === "failed" ||
              cand.state === "canceled"
            ) {
              const freshDisc = this.computeLiveFailedDisclosuresForNode(cand);
              this.db
                .prepare(
                  `UPDATE a2a_dag_nodes
                   SET failed_branches_disclosure_json = ?,
                       updated_at = ?
                   WHERE node_id = ?`,
                )
                .run(JSON.stringify(freshDisc), nowIso, cand.node_id);
              queue.push(cand.node_id);
            }
          }
        }
      };

      // `reconcile` or `trigger_fallback`:
      // Fence stale/waiting/failed primary execution attempts and switch to the next untried fallback bot when available!
      let resumedAnyWork = false;
      for (const staleNode of nodes) {
        const n = this.db
          .prepare("SELECT * FROM a2a_dag_nodes WHERE node_id = ?")
          .get(staleNode.node_id) as DagNodeRow | undefined;
        if (!n) continue;
        const fallbacks = safeJsonParse<string[]>(
          n.fallback_bot_handles_json,
          [],
        );

        // Never trigger execution fallback on a join node that failed/canceled only because upstream dependencies did not satisfy fan-in!
        if (
          n.failure_origin === "join_unsatisfied" ||
          !isJoinCurrentlySatisfied(n)
        ) {
          continue;
        }

        const activeAttempt = this.db
          .prepare(
            "SELECT * FROM a2a_dag_attempts WHERE node_id = ? AND status = 'running' ORDER BY attempt_no DESC LIMIT 1",
          )
          .get(n.node_id) as DagAttemptRow | undefined;

        const runnerJobLease = n.active_runner_job_id
          ? (this.db
              .prepare(
                "SELECT status, lease_expires_at FROM runner_bot_jobs WHERE job_id = ?",
              )
              .get(n.active_runner_job_id) as
              | {
                  readonly status: string;
                  readonly lease_expires_at: string | null;
                }
              | undefined)
          : undefined;

        // Consult authoritative Runner job lease first (`H4` — renewed Runner leases prevent premature fallback!)
        const authoritativeLeaseExpiresAt =
          runnerJobLease?.lease_expires_at ??
          activeAttempt?.lease_expires_at ??
          null;
        const leaseExpired =
          authoritativeLeaseExpiresAt !== null &&
          Date.parse(authoritativeLeaseExpiresAt) <= nowMs;

        const eligibleForFallback =
          fallbacks.length > 0 &&
          (run.status !== "completed" || action === "trigger_fallback") &&
          (n.state === "waiting_runner" ||
            n.state === "failed" ||
            (n.state === "running" &&
              (leaseExpired || action === "trigger_fallback")));

        if (!eligibleForFallback) {
          continue;
        }

        // Guardrail: never blind-retry an `external_side_effect` node while its live lease is still valid and un-expired!
        if (
          n.permission_profile === "external_side_effect" &&
          n.state === "running" &&
          !leaseExpired
        ) {
          throw new BotCampApiError(
            API_ERROR_CODES.INVALID_STATE_TRANSITION,
            409,
            `Cannot blind-reroute external_side_effect node "${n.label}" while active lease_epoch=${String(activeAttempt?.lease_epoch ?? 1)} has not expired.`,
          );
        }

        // Find next untried fallback bot (strictly bounded — NEVER wraps around to fallbacks[0]!)
        const triedHandles = new Set<string>(
          (
            this.db
              .prepare(
                "SELECT assigned_bot_handle FROM a2a_dag_attempts WHERE node_id = ?",
              )
              .all(n.node_id) as { readonly assigned_bot_handle: string }[]
          ).map((r) => r.assigned_bot_handle.toLowerCase()),
        );
        triedHandles.add(n.active_bot_handle.toLowerCase());
        triedHandles.add(n.primary_bot_handle.toLowerCase());

        const nextFallbackHandle = fallbacks.find(
          (fb) => !triedHandles.has(fb.toLowerCase()),
        );
        if (!nextFallbackHandle) {
          continue;
        }

        // Fence any currently running attempt & invalidate its Runner job lease_epoch!
        if (activeAttempt) {
          this.db
            .prepare(
              "UPDATE a2a_dag_attempts SET status = 'fenced_stale', updated_at = ? WHERE attempt_id = ?",
            )
            .run(nowIso, activeAttempt.attempt_id);
          this.db
            .prepare(
              "UPDATE a2a_trace_spans SET status = 'fenced', summary = ?, ended_at = ? WHERE span_id = ?",
            )
            .run(
              `Fenced stale attempt #${String(activeAttempt.attempt_no)} on fallback reroute to @${nextFallbackHandle}`,
              nowIso,
              activeAttempt.span_id,
            );
        }
        if (n.active_runner_job_id) {
          jobsToStop.push(n.active_runner_job_id);
          // Bump runner_bot_jobs.lease_epoch immediately so any in-flight Reverse MCP token or /complete from old Runner gets 409!
          this.db
            .prepare(
              "UPDATE runner_bot_jobs SET lease_epoch = lease_epoch + 1, updated_at = ? WHERE job_id = ?",
            )
            .run(nowIso, n.active_runner_job_id);
        }

        this.db
          .prepare(
            `UPDATE a2a_dag_nodes
             SET active_bot_handle = ?,
                 state = 'ready',
                 result_summary = NULL,
                 result_artifact_sha256 = NULL,
                 active_runner_job_id = NULL,
                 failure_origin = NULL,
                 updated_at = ?
             WHERE node_id = ?`,
          )
          .run(nextFallbackHandle, nowIso, n.node_id);

        // Transitively re-block downstream join nodes (`H5` — multi-hop descendants!)
        reblockTransitiveDescendants(n.node_id);
        resumedAnyWork = true;
      }

      // Also wake any `waiting_runner` nodes whose primary Runner came online
      const postFallbackNodes = this.db
        .prepare(
          "SELECT * FROM a2a_dag_nodes WHERE run_id = ? ORDER BY seq_order ASC",
        )
        .all(run.run_id) as unknown as DagNodeRow[];
      for (const n of postFallbackNodes) {
        if (n.state === "waiting_runner") {
          const bot = this.db
            .prepare(
              "SELECT * FROM platform_actors WHERE kind = 'bot' AND lower(handle) = lower(?)",
            )
            .get(n.active_bot_handle) as A2AActorRow | undefined;
          if (
            bot &&
            (bot.bot_engine !== "local_oar" ||
              this.host.isRunnerOnlineForOwner(
                bot.owner_actor_id ?? run.owner_actor_id,
                bot.oar_runtime_family,
              ))
          ) {
            const nDepIds = safeJsonParse<string[]>(
              n.dependency_node_ids_json,
              [],
            );
            const wokenState: A2ADagNodeState =
              nDepIds.length > 0 ? "blocked" : "ready";
            this.db
              .prepare(
                "UPDATE a2a_dag_nodes SET state = ?, failure_origin = NULL, updated_at = ? WHERE node_id = ?",
              )
              .run(wokenState, nowIso, n.node_id);
            reblockTransitiveDescendants(n.node_id);
            resumedAnyWork = true;
          }
        }
      }

      const hasActiveOrBlockedNodes =
        this.db
          .prepare(
            "SELECT 1 FROM a2a_dag_nodes WHERE run_id = ? AND state IN ('running', 'waiting_runner', 'ready', 'blocked', 'input_required') LIMIT 1",
          )
          .get(run.run_id) !== undefined;
      const shouldReopenAndAdvance =
        resumedAnyWork ||
        hasActiveOrBlockedNodes ||
        (run.status !== "completed" && run.status !== "failed");

      if (shouldReopenAndAdvance) {
        if (Date.parse(run.deadline_at) > Date.now()) {
          this.db
            .prepare(
              "UPDATE a2a_dag_runs SET status = 'running', updated_at = ? WHERE run_id = ? AND status != 'canceled'",
            )
            .run(nowIso, run.run_id);
        }

        this.advanceDagState(run.run_id);
      }

      const finalizeExpiredReconcileInTx = (): void => {
        if (shouldReopenAndAdvance) {
          const midRun = this.db
            .prepare("SELECT status FROM a2a_dag_runs WHERE run_id = ?")
            .get(run.run_id) as
            | { readonly status: DagRunRow["status"] }
            | undefined;
          const hasRemainingNonTerminal =
            this.db
              .prepare(
                "SELECT 1 FROM a2a_dag_nodes WHERE run_id = ? AND state IN ('running', 'waiting_runner', 'ready', 'blocked', 'input_required') LIMIT 1",
              )
              .get(run.run_id) !== undefined;
          if (
            hasRemainingNonTerminal ||
            (midRun &&
              midRun.status !== "completed" &&
              midRun.status !== "failed" &&
              midRun.status !== "canceled")
          ) {
            this.advanceDagState(run.run_id);
          }
        }
        const stopIso = new Date().toISOString();
        this.sweepLingeringRunJobsToStop(
          run.run_id,
          stopIso,
          jobsToStop,
          false,
        );
        if (action === "trigger_fallback") {
          if (shouldReopenAndAdvance) {
            this.db
              .prepare(
                "UPDATE a2a_dag_runs SET status = 'failed', updated_at = ? WHERE run_id = ? AND status != 'canceled'",
              )
              .run(stopIso, run.run_id);
          }
          expiredDuringTriggerFallback = true;
        }
      };

      if (Date.parse(run.deadline_at) <= Date.now()) {
        finalizeExpiredReconcileInTx();
      } else {
        this.sweepLingeringRunJobsToStop(
          run.run_id,
          new Date().toISOString(),
          jobsToStop,
          true,
        );
        if (Date.parse(run.deadline_at) <= Date.now()) {
          finalizeExpiredReconcileInTx();
        }
      }
    });

    for (const jid of jobsToStop) {
      this.stopRunnerJobWithFallback(jid);
    }

    if (
      action !== "cancel" &&
      txDeadlineAt &&
      Date.parse(txDeadlineAt) <= Date.now()
    ) {
      const postStopRun = this.db
        .prepare("SELECT status FROM a2a_dag_runs WHERE run_id = ?")
        .get(cleanRunId) as
        | { readonly status: DagRunRow["status"] }
        | undefined;
      const postStopNonTerm = this.db
        .prepare(
          "SELECT node_id FROM a2a_dag_nodes WHERE run_id = ? AND state IN ('running', 'waiting_runner', 'ready', 'blocked', 'input_required') LIMIT 1",
        )
        .get(cleanRunId) as { readonly node_id: string } | undefined;
      const postStopActiveJobs = this.db
        .prepare(
          `SELECT n.node_id
           FROM runner_bot_jobs j
           JOIN a2a_dag_nodes n ON n.node_id = j.a2a_dag_node_id
           WHERE n.run_id = ?
             AND j.status IN ('queued', 'claimed', 'running')
           LIMIT 1`,
        )
        .get(cleanRunId) as { readonly node_id: string } | undefined;
      const cleanupNodeId =
        postStopNonTerm?.node_id ?? postStopActiveJobs?.node_id ?? null;
      if (
        cleanupNodeId ||
        (postStopRun &&
          postStopRun.status !== "completed" &&
          postStopRun.status !== "failed" &&
          postStopRun.status !== "canceled")
      ) {
        const anyNode =
          cleanupNodeId ??
          (
            this.db
              .prepare(
                "SELECT node_id FROM a2a_dag_nodes WHERE run_id = ? LIMIT 1",
              )
              .get(cleanRunId) as { readonly node_id: string } | undefined
          )?.node_id;
        if (anyNode) {
          this.expireNodeRunIfPastDeadline(anyNode);
        }
      }
      if (action === "trigger_fallback") {
        expiredDuringTriggerFallback = true;
      }
    }

    if (expiredDuringTriggerFallback) {
      throw new BotCampApiError(
        API_ERROR_CODES.INVALID_STATE_TRANSITION,
        409,
        `DAG run "${cleanRunId}" deadline has expired; cannot trigger fallback.`,
      );
    }

    const updated = this.db
      .prepare("SELECT * FROM a2a_dag_runs WHERE run_id = ?")
      .get(cleanRunId) as unknown as DagRunRow;
    return this.hydrateRunRow(updated);
  }

  listDagRuns(
    ownerActorId: string,
    rootTaskId?: string,
  ): readonly A2ADagRunView[] {
    const rows = (
      rootTaskId && rootTaskId.trim()
        ? this.db
            .prepare(
              "SELECT * FROM a2a_dag_runs WHERE owner_actor_id = ? AND root_task_id = ? ORDER BY created_at DESC LIMIT 50",
            )
            .all(ownerActorId, rootTaskId.trim())
        : this.db
            .prepare(
              "SELECT * FROM a2a_dag_runs WHERE owner_actor_id = ? ORDER BY created_at DESC LIMIT 50",
            )
            .all(ownerActorId)
    ) as unknown as DagRunRow[];
    return Object.freeze(rows.map((r) => this.hydrateRunRow(r)));
  }

  getDagRun(ownerActorId: string, runId: string): A2ADagRunView {
    const row = this.db
      .prepare("SELECT * FROM a2a_dag_runs WHERE run_id = ?")
      .get(runId.trim()) as DagRunRow | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `DAG run "${runId}" not found.`,
      );
    }
    if (row.owner_actor_id !== ownerActorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "You do not have permission to view this DAG run.",
      );
    }
    return this.hydrateRunRow(row);
  }

  getTraceGraph(
    viewerActorId: string,
    traceId: string,
  ): {
    readonly trace_id: string;
    readonly spans: readonly A2ATraceSpanView[];
  } {
    const cleanTraceId = traceId.trim();
    if (!cleanTraceId) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "trace_id cannot be empty.",
      );
    }
    const allRows = this.db
      .prepare(
        "SELECT * FROM a2a_trace_spans WHERE trace_id = ? ORDER BY started_at ASC",
      )
      .all(cleanTraceId) as unknown as TraceSpanRow[];

    if (allRows.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Trace "${cleanTraceId}" not found.`,
      );
    }

    // Strict tenant isolation: only return spans owned by or involving `viewerActorId`!
    const visible = allRows.filter(
      (r) =>
        r.owner_actor_id === viewerActorId ||
        r.peer_owner_actor_id === viewerActorId,
    );
    if (visible.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `You do not have access to trace "${cleanTraceId}".`,
      );
    }

    const spans: A2ATraceSpanView[] = visible.map((r) =>
      Object.freeze({
        span_id: r.span_id,
        trace_id: r.trace_id,
        parent_span_id: r.parent_span_id,
        linked_span_ids: Object.freeze(
          safeJsonParse<string[]>(r.linked_span_ids_json, []),
        ),
        kind: r.kind,
        actor_handle: r.actor_handle,
        operation: r.operation,
        status: r.status,
        summary: r.summary,
        started_at: r.started_at,
        ended_at: r.ended_at,
      }),
    );

    return Object.freeze({
      trace_id: cleanTraceId,
      spans: Object.freeze(spans),
    });
  }
}
