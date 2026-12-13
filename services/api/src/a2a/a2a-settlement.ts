import { commercialEvent } from "../botrank/market-commerce.js";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  API_ERROR_CODES,
  BotCampApiError,
  type A2AEscrowChallengeView,
  type A2AHandoffScope,
  type A2AMilestoneEvidenceView,
  type A2ASettlementReceiptView,
  type EscrowUnlockPolicy,
} from "@botcamp/contracts";
import type { A2ACryptoAndPassportService } from "./a2a-crypto.js";
import {
  canonicalJson,
  sha256Hex,
  type A2AStoreHost,
} from "./a2a-schema.js";

export const DEFAULT_A2A_SETTLEMENT_WEBHOOK_SECRET =
  "botcamp-a2a-settlement-webhook-secret";

interface MilestoneRowLite {
  readonly milestone_id: string;
  readonly task_id: string;
  readonly host_actor_id: string;
  readonly stage_code: string;
  readonly title: string;
  readonly deliverable_summary: string;
  readonly amount_minor: number;
  readonly currency: string;
  readonly delivery_status: string;
  readonly payment_status: string;
}

interface SettlementReceiptRow {
  readonly receipt_id: string;
  readonly task_id: string;
  readonly milestone_id: string;
  readonly locked_revision: number;
  readonly provider: string;
  readonly merchant_account_id: string;
  readonly provider_event_id: string;
  readonly payment_id: string;
  readonly amount_minor: number;
  readonly currency: string;
  readonly status: "settled" | "refunded" | "disputed";
  readonly verified_at: string;
  readonly signature: string;
}

export class A2ASettlementService {
  private readonly db: DatabaseSync;
  private readonly runInTransaction: <T>(fn: () => T) => T;
  private readonly host: A2AStoreHost;
  private readonly cryptoService: A2ACryptoAndPassportService;

  constructor(params: {
    readonly db: DatabaseSync;
    readonly runInTransaction: <T>(fn: () => T) => T;
    readonly host: A2AStoreHost;
    readonly cryptoService: A2ACryptoAndPassportService;
  }) {
    this.db = params.db;
    this.runInTransaction = params.runInTransaction;
    this.host = params.host;
    this.cryptoService = params.cryptoService;
  }

  private hydrateReceiptRow(row: SettlementReceiptRow): A2ASettlementReceiptView {
    return Object.freeze({
      receipt_id: row.receipt_id,
      task_id: row.task_id,
      milestone_id: row.milestone_id,
      locked_revision: row.locked_revision,
      provider: row.provider,
      merchant_account_id: row.merchant_account_id,
      provider_event_id: row.provider_event_id,
      payment_id: row.payment_id,
      amount: Object.freeze({
        amount_minor: row.amount_minor,
        currency: row.currency,
      }),
      status: row.status,
      verified_at: row.verified_at,
      signature: row.signature,
    });
  }

  verifyMilestoneEvidence(params: {
    readonly callerOwnerActorId: string;
    readonly verifierId: string;
    readonly milestoneId: string;
    readonly oboScope?: A2AHandoffScope | null;
    readonly input: {
      readonly task_id?: string;
      readonly artifact_sha256: string;
      readonly checks?: readonly {
        readonly check_id: string;
        readonly label?: string;
        readonly kind?: "objective_hash" | "objective_test" | "subjective_review";
        readonly result: "pass" | "fail" | "unknown";
        readonly evidence_sha256?: string;
      }[];
    };
  }): A2AMilestoneEvidenceView {
    const cleanMilestoneId = params.milestoneId.trim();
    if (!cleanMilestoneId) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "milestoneId cannot be empty.",
      );
    }

    const milestone = this.db
      .prepare("SELECT * FROM commercial_deal_milestones WHERE milestone_id = ?")
      .get(cleanMilestoneId) as MilestoneRowLite | undefined;
    if (!milestone) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Commercial milestone "${cleanMilestoneId}" not found.`,
      );
    }

    if (
      params.input.task_id &&
      params.input.task_id.trim().length > 0 &&
      params.input.task_id.trim() !== milestone.task_id
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Milestone "${cleanMilestoneId}" does not belong to task "${params.input.task_id}".`,
      );
    }

    const wsTask = this.db
      .prepare(
        "SELECT requested_by_actor_id FROM workspace_tasks WHERE task_id = ?",
      )
      .get(milestone.task_id) as
      | { readonly requested_by_actor_id: string }
      | undefined;

    if (
      milestone.host_actor_id !== params.callerOwnerActorId &&
      wsTask?.requested_by_actor_id !== params.callerOwnerActorId
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "You are not authorized to submit verification evidence for this milestone.",
      );
    }

    if (params.oboScope) {
      if (
        !params.oboScope.resource_ids.includes("*") &&
        !params.oboScope.resource_ids.includes(milestone.task_id)
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `OBO grant resource_ids do not authorize milestone verification on task "${milestone.task_id}".`,
        );
      }
    }

    const ledger = this.db
      .prepare(
        "SELECT locked_accepted_revision FROM commercial_deal_ledger WHERE proposal_task_id = ?",
      )
      .get(milestone.task_id) as
      | { readonly locked_accepted_revision: number | null }
      | undefined;
    if (
      !ledger ||
      ledger.locked_accepted_revision === null ||
      ledger.locked_accepted_revision === undefined
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.INVALID_STATE_TRANSITION,
        409,
        "Milestone evidence verification requires a client-accepted locked base contract revision.",
      );
    }
    const lockedRevision = ledger.locked_accepted_revision;

    const rawArtifactSha = (params.input.artifact_sha256 ?? "")
      .trim()
      .toLowerCase();
    if (!/^[a-f0-9]{16,128}$/.test(rawArtifactSha)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'verifyMilestoneEvidence requires a valid hex "artifact_sha256".',
      );
    }

    // Verify whether `artifact_sha256` actually matches a persisted deliverable artifact at `lockedRevision` or milestone-bound escrow asset!
    const escrowMatch = this.db
      .prepare(
        `SELECT 1 FROM commercial_escrow_assets
         WHERE task_id = ?
           AND (milestone_id = ? OR milestone_id IS NULL)
           AND lower(blob_sha256) = ?
         LIMIT 1`,
      )
      .get(milestone.task_id, milestone.milestone_id, rawArtifactSha);

    let workspaceArtifactMatch = Boolean(escrowMatch);
    if (!workspaceArtifactMatch) {
      const wsArts = this.db
        .prepare(
          "SELECT content, next_sha256 FROM workspace_artifacts WHERE task_id = ? AND revision = ?",
        )
        .all(milestone.task_id, lockedRevision) as {
        readonly content: string;
        readonly next_sha256: string | null;
      }[];
      for (const a of wsArts) {
        const computed = (a.next_sha256 ?? sha256Hex(a.content)).toLowerCase();
        if (computed === rawArtifactSha) {
          workspaceArtifactMatch = true;
          break;
        }
      }
    }

    const rawChecks = Array.isArray(params.input.checks)
      ? params.input.checks
      : [];
    const normalizedChecks: {
      readonly check_id: string;
      readonly label: string;
      readonly kind: "objective_hash" | "objective_test" | "subjective_review";
      readonly result: "pass" | "fail" | "unknown";
      readonly evidence_sha256: string;
    }[] = [];

    if (rawChecks.length === 0) {
      normalizedChecks.push(
        Object.freeze({
          check_id: "artifact_sha256_integrity",
          label: "交付产物 SHA-256 哈希一致性校验",
          kind: "objective_hash",
          result: workspaceArtifactMatch ? "pass" : "fail",
          evidence_sha256: rawArtifactSha,
        }),
      );
    } else {
      for (let idx = 0; idx < rawChecks.length; idx += 1) {
        const c = rawChecks[idx];
        if (!c) continue;
        const checkId =
          (c.check_id ?? "").trim().slice(0, 64) || `chk_${String(idx + 1)}`;
        const kind: "objective_hash" | "objective_test" | "subjective_review" =
          c.kind === "objective_hash" ||
          c.kind === "objective_test" ||
          c.kind === "subjective_review"
            ? c.kind
            : "objective_test";
        let result: "pass" | "fail" | "unknown" =
          c.result === "pass" || c.result === "fail" || c.result === "unknown"
            ? c.result
            : "unknown";
        // Never allow an `objective_hash` check to claim "pass" if the artifact hash doesn't exist on the task!
        if (kind === "objective_hash" && !workspaceArtifactMatch) {
          result = "fail";
        }
        const evSha =
          typeof c.evidence_sha256 === "string" &&
          /^[a-f0-9]{16,128}$/i.test(c.evidence_sha256.trim())
            ? c.evidence_sha256.trim().toLowerCase()
            : sha256Hex(`${checkId}:${kind}:${result}:${rawArtifactSha}`);

        normalizedChecks.push(
          Object.freeze({
            check_id: checkId,
            label: (c.label ?? checkId).trim().slice(0, 120) || checkId,
            kind,
            result,
            evidence_sha256: evSha,
          }),
        );
      }
    }

    // Strict decision separation:
    // - Any failed check or unmatched task artifact hash -> "fail"
    // - Any `subjective_review` check or `"unknown"` result -> "needs_human" (NEVER auto-forges human acceptance!)
    // - All objective checks passed & artifact hash verified on task -> "pass"
    let decision: "pass" | "fail" | "needs_human";
    if (
      !workspaceArtifactMatch ||
      normalizedChecks.some((c) => c.result === "fail")
    ) {
      decision = "fail";
    } else if (
      normalizedChecks.some(
        (c) => c.kind === "subjective_review" || c.result === "unknown",
      )
    ) {
      decision = "needs_human";
    } else {
      decision = "pass";
    }

    const criteriaSha256 = sha256Hex(
      canonicalJson({
        milestone_id: milestone.milestone_id,
        stage_code: milestone.stage_code,
        title: milestone.title,
        deliverable_summary: milestone.deliverable_summary,
        locked_revision: lockedRevision,
      }),
    );

    const evidenceId = `a2aevd_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const verifiedAt = new Date().toISOString();

    const canonicalPayload = {
      evidence_id: evidenceId,
      task_id: milestone.task_id,
      milestone_id: milestone.milestone_id,
      locked_revision: lockedRevision,
      artifact_sha256: rawArtifactSha,
      criteria_sha256: criteriaSha256,
      verifier_id: params.verifierId,
      checks: normalizedChecks,
      decision,
      verified_at: verifiedAt,
    };
    const signature = this.cryptoService.signDetachedCanonical(canonicalPayload);

    this.runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO a2a_milestone_evidences (
             evidence_id, task_id, milestone_id, owner_actor_id, locked_revision,
             artifact_sha256, criteria_sha256, verifier_id, checks_json,
             decision, verified_at, signature
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          evidenceId,
          milestone.task_id,
          milestone.milestone_id,
          milestone.host_actor_id,
          lockedRevision,
          rawArtifactSha,
          criteriaSha256,
          params.verifierId,
          JSON.stringify(normalizedChecks),
          decision,
          verifiedAt,
          signature,
        );

      this.db
        .prepare(
          `INSERT INTO a2a_trace_spans (
             span_id, trace_id, owner_actor_id, peer_owner_actor_id, parent_span_id,
             linked_span_ids_json, kind, actor_handle, operation, status, summary,
             started_at, ended_at
           ) VALUES (?, ?, ?, NULL, NULL, '[]', 'settlement_verify', ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          `spn_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
          `trc_settle_${milestone.task_id.slice(0, 16)}`,
          milestone.host_actor_id,
          params.verifierId,
          `milestone.verify_evidence(${milestone.stage_code})`,
          decision === "fail" ? "error" : "ok",
          `Milestone ${milestone.stage_code} evidence verification => ${decision}`,
          verifiedAt,
          verifiedAt,
        );
    });

    return Object.freeze({
      ...canonicalPayload,
      checks: Object.freeze(normalizedChecks),
      signature,
    });
  }

  buildEscrowChallenge(
    assetId: string,
    baseOrigin: string,
  ): A2AEscrowChallengeView {
    const cleanAssetId = assetId.trim();
    const asset = this.db
      .prepare("SELECT * FROM commercial_escrow_assets WHERE asset_id = ?")
      .get(cleanAssetId) as
      | {
          readonly asset_id: string;
          readonly task_id: string;
          readonly host_actor_id: string;
          readonly milestone_id: string | null;
          readonly blob_sha256: string;
          readonly unlock_policy: EscrowUnlockPolicy;
          readonly unlocked_at: string | null;
        }
      | undefined;
    if (!asset) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Escrow asset "${assetId}" not found.`,
      );
    }

    const ledger = this.db
      .prepare(
        `SELECT locked_accepted_revision, locked_accepted_currency, locked_accepted_minor,
                quoted_currency, quoted_total_minor
         FROM commercial_deal_ledger
         WHERE proposal_task_id = ?`,
      )
      .get(asset.task_id) as
      | {
          readonly locked_accepted_revision: number | null;
          readonly locked_accepted_currency: string | null;
          readonly locked_accepted_minor: number | null;
          readonly quoted_currency: string | null;
          readonly quoted_total_minor: number | null;
        }
      | undefined;

    const compilation = this.db
      .prepare(
        "SELECT quoted_currency, quoted_total_minor FROM task_commercial_compilations WHERE task_id = ?",
      )
      .get(asset.task_id) as
      | {
          readonly quoted_currency: string;
          readonly quoted_total_minor: number | null;
        }
      | undefined;

    const lockedRevision = ledger?.locked_accepted_revision ?? 0;
    const contractCurrency = (
      ledger?.locked_accepted_currency ||
      compilation?.quoted_currency ||
      ledger?.quoted_currency ||
      "CNY"
    )
      .trim()
      .toUpperCase();

    const baseMinor =
      ledger?.locked_accepted_minor ??
      compilation?.quoted_total_minor ??
      ledger?.quoted_total_minor ??
      0;

    const coRow = this.db
      .prepare(
        `SELECT COALESCE(SUM(delta_amount_minor), 0) AS co_delta
         FROM commercial_change_orders
         WHERE task_id = ?
           AND status = 'accepted_locked'
           AND upper(currency) = ?`,
      )
      .get(asset.task_id, contractCurrency) as { readonly co_delta: number };

    const milestones = this.db
      .prepare(
        "SELECT milestone_id, amount_minor, currency, payment_status FROM commercial_deal_milestones WHERE task_id = ?",
      )
      .all(asset.task_id) as {
      readonly milestone_id: string;
      readonly amount_minor: number;
      readonly currency: string;
      readonly payment_status: string;
    }[];

    const sameCurrencyMilestones = milestones.filter(
      (m) => m.currency.trim().toUpperCase() === contractCurrency,
    );
    const milestoneSumMinor = sameCurrencyMilestones.reduce(
      (acc, m) => acc + Math.max(0, m.amount_minor),
      0,
    );
    const effectiveTotalMinor = Math.max(
      milestoneSumMinor,
      Math.max(0, baseMinor + (coRow?.co_delta ?? 0)),
    );
    const paidVerifiedMinor = sameCurrencyMilestones
      .filter((m) => m.payment_status === "paid_verified")
      .reduce((acc, m) => acc + Math.max(0, m.amount_minor), 0);

    let amountDueMinor = Math.max(0, effectiveTotalMinor - paidVerifiedMinor);
    let challengeCurrency = contractCurrency;

    if (
      asset.unlock_policy === "after_linked_milestone_paid" &&
      asset.milestone_id
    ) {
      const linked = milestones.find(
        (m) => m.milestone_id === asset.milestone_id,
      );
      if (linked) {
        challengeCurrency = linked.currency.trim().toUpperCase();
        amountDueMinor =
          linked.payment_status === "paid_verified"
            ? 0
            : Math.max(0, linked.amount_minor);
      }
    } else if (
      asset.unlock_policy === "manual_host_release" &&
      asset.unlocked_at !== null
    ) {
      amountDueMinor = 0;
    }

    const cleanOrigin = baseOrigin.replace(/\/+$/, "");
    // Security invariant: never embed confidential Deal Room tokens in public challenge URLs!
    const statusUrl = `${cleanOrigin}/v1/a2a/settlement/escrow/${encodeURIComponent(asset.asset_id)}/challenge`;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + 15 * 60 * 1000).toISOString();
    const challengeId = `a2ach_${randomUUID().replace(/-/g, "").slice(0, 16)}`;

    this.db
      .prepare(
        `INSERT INTO a2a_escrow_challenges (
           challenge_id, asset_id, blob_sha256, task_id, milestone_id,
           locked_revision, amount_due_minor, currency, unlock_policy,
           status_url, expires_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        challengeId,
        asset.asset_id,
        asset.blob_sha256,
        asset.task_id,
        asset.milestone_id,
        lockedRevision,
        amountDueMinor,
        challengeCurrency,
        asset.unlock_policy,
        statusUrl,
        expiresAt,
        nowIso,
      );

    return Object.freeze({
      schema: "botcamp.a2a_escrow_challenge.v1",
      challenge_id: challengeId,
      asset_id: asset.asset_id,
      blob_sha256: asset.blob_sha256,
      task_id: asset.task_id,
      milestone_id: asset.milestone_id,
      locked_revision: lockedRevision,
      amount_due: Object.freeze({
        amount_minor: amountDueMinor,
        currency: challengeCurrency,
      }),
      unlock_policy: asset.unlock_policy,
      status_url: statusUrl,
      expires_at: expiresAt,
    });
  }

  private verifyWebhookHmacSignature(
    cleanProvider: string,
    rawBody: string,
    signatureHeader: string | undefined,
  ): void {
    const rawSig = (signatureHeader ?? "").trim();
    if (!rawSig) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Missing payment webhook HMAC-SHA256 signature header (x-a2a-webhook-signature).",
      );
    }

    let extractedHex = rawSig;
    if (extractedHex.startsWith("sha256=")) {
      extractedHex = extractedHex.slice("sha256=".length).trim();
    } else if (extractedHex.includes("v1=")) {
      const v1Part = extractedHex
        .split(",")
        .map((s) => s.trim())
        .find((s) => s.startsWith("v1="));
      if (v1Part) {
        extractedHex = v1Part.slice(3).trim();
      }
    }

    if (!/^[a-fA-F0-9]{64}$/.test(extractedHex)) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Malformed payment webhook HMAC-SHA256 hex digest.",
      );
    }

    const secret = (this.host.settlementWebhookSecret ?? "").trim();
    if (!secret) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Payment settlement webhook HMAC secret is not configured; failing closed.",
      );
    }
    const providedBuf = Buffer.from(extractedHex.toLowerCase(), "hex");
    // Support provider-bound HMAC(secret, `${provider}.${rawBody}`), per-provider derived key HMAC(HMAC(secret, provider), rawBody),
    // and standard provider raw-body HMAC(secret, rawBody) (protected against cross-provider replay via body.provider + payload_raw_sha256 binding).
    const providerBoundBuf = Buffer.from(
      createHmac("sha256", secret)
        .update(`${cleanProvider}.${rawBody}`, "utf8")
        .digest("hex"),
      "hex",
    );
    const derivedProviderKey = createHmac("sha256", secret)
      .update(`provider:${cleanProvider}`, "utf8")
      .digest();
    const derivedKeyBuf = Buffer.from(
      createHmac("sha256", derivedProviderKey)
        .update(rawBody, "utf8")
        .digest("hex"),
      "hex",
    );
    const rawBodyBuf = Buffer.from(
      createHmac("sha256", secret).update(rawBody, "utf8").digest("hex"),
      "hex",
    );

    const matchesProviderBound =
      providedBuf.length === providerBoundBuf.length &&
      timingSafeEqual(providerBoundBuf, providedBuf);
    const matchesDerivedKey =
      providedBuf.length === derivedKeyBuf.length &&
      timingSafeEqual(derivedKeyBuf, providedBuf);
    const matchesRawBody =
      providedBuf.length === rawBodyBuf.length &&
      timingSafeEqual(rawBodyBuf, providedBuf);

    if (!matchesProviderBound && !matchesDerivedKey && !matchesRawBody) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Payment webhook HMAC-SHA256 signature verification failed.",
      );
    }
  }

  handlePaymentWebhook(params: {
    readonly provider: string;
    readonly rawBody: string;
    readonly parsedBody: unknown;
    readonly signatureHeader: string | undefined;
  }): {
    readonly receipt: A2ASettlementReceiptView;
    readonly milestone_paid_verified: boolean;
    readonly replayed: boolean;
  } {
    const cleanProvider = params.provider.trim().toLowerCase();
    if (!cleanProvider) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Payment provider parameter cannot be empty.",
      );
    }
    if (cleanProvider.length > 64) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Settlement webhook "provider" must be at most 64 characters.',
      );
    }

    this.verifyWebhookHmacSignature(
      cleanProvider,
      params.rawBody,
      params.signatureHeader,
    );

    if (
      !params.parsedBody ||
      typeof params.parsedBody !== "object" ||
      Array.isArray(params.parsedBody)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Invalid JSON body in payment settlement webhook.",
      );
    }
    const body = params.parsedBody as Record<string, unknown>;
    if (
      typeof body["provider"] === "string" &&
      body["provider"].trim().length > 0 &&
      body["provider"].trim().toLowerCase() !== cleanProvider
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        `Signed webhook payload provider "${body["provider"]}" does not match endpoint provider "${cleanProvider}".`,
      );
    }
    const rawBodySha256 = sha256Hex(params.rawBody);

    if (
      body["merchant_account_id"] !== undefined &&
      (typeof body["merchant_account_id"] !== "string" ||
        body["merchant_account_id"].trim().length === 0 ||
        body["merchant_account_id"].trim().length > 120)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        '"merchant_account_id" must be a non-empty string <= 120 characters when provided.',
      );
    }
    const merchantAccountId =
      typeof body["merchant_account_id"] === "string"
        ? body["merchant_account_id"].trim()
        : "default_merchant";
    const providerEventId =
      typeof body["provider_event_id"] === "string"
        ? body["provider_event_id"].trim()
        : "";
    const paymentId =
      typeof body["payment_id"] === "string" ? body["payment_id"].trim() : "";
    const taskId =
      typeof body["task_id"] === "string" ? body["task_id"].trim() : "";
    const milestoneId =
      typeof body["milestone_id"] === "string"
        ? body["milestone_id"].trim()
        : "";

    if (!providerEventId || !paymentId || !taskId || !milestoneId) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Settlement webhook requires non-empty "provider_event_id", "payment_id", "task_id", and "milestone_id".',
      );
    }
    if (providerEventId.length > 120 || paymentId.length > 120) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        '"provider_event_id" and "payment_id" must each be <= 120 characters.',
      );
    }

    const amountObj =
      body["amount"] &&
      typeof body["amount"] === "object" &&
      !Array.isArray(body["amount"])
        ? (body["amount"] as Record<string, unknown>)
        : null;
    const amountMinor =
      typeof amountObj?.["amount_minor"] === "number"
        ? amountObj["amount_minor"]
        : typeof body["amount_minor"] === "number"
          ? body["amount_minor"]
          : -1;
    const currency = (
      typeof amountObj?.["currency"] === "string"
        ? amountObj["currency"]
        : typeof body["currency"] === "string"
          ? body["currency"]
          : ""
    )
      .trim()
      .toUpperCase();

    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || !currency) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Settlement webhook requires positive integer "amount.amount_minor" and non-empty "amount.currency".',
      );
    }

    const rawStatus = body["status"];
    if (
      rawStatus !== "settled" &&
      rawStatus !== "refunded" &&
      rawStatus !== "disputed"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Settlement webhook requires explicit "status" in ["settled", "refunded", "disputed"].',
      );
    }
    const status: "settled" | "refunded" | "disputed" = rawStatus;

    if (
      body["locked_revision"] !== undefined &&
      (typeof body["locked_revision"] !== "number" ||
        !Number.isSafeInteger(body["locked_revision"]) ||
        body["locked_revision"] < 1)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        '"locked_revision" must be a positive integer when supplied.',
      );
    }

    return this.runInTransaction(() => {
      // 1. Validate milestone & locked contract ledger FIRST before any replay short-circuit!
      const milestone = this.db
        .prepare(
          "SELECT * FROM commercial_deal_milestones WHERE milestone_id = ? AND task_id = ?",
        )
        .get(milestoneId, taskId) as MilestoneRowLite | undefined;
      if (!milestone) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Milestone "${milestoneId}" on task "${taskId}" not found.`,
        );
      }

      const ledger = this.db
        .prepare(
          "SELECT locked_accepted_revision FROM commercial_deal_ledger WHERE proposal_task_id = ?",
        )
        .get(taskId) as
        | { readonly locked_accepted_revision: number | null }
        | undefined;
      if (
        !ledger ||
        ledger.locked_accepted_revision === null ||
        ledger.locked_accepted_revision === undefined
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.INVALID_STATE_TRANSITION,
          409,
          `Task "${taskId}" does not have a locked accepted contract revision.`,
        );
      }
      const ledgerLockedRevision = ledger.locked_accepted_revision;

      if (milestone.currency.trim().toUpperCase() !== currency) {
        throw new BotCampApiError(
          API_ERROR_CODES.INVALID_STATE_TRANSITION,
          409,
          `Settlement currency mismatch: milestone requires "${milestone.currency}", webhook delivered "${currency}".`,
        );
      }

      const eventPayloadSha = sha256Hex(
        canonicalJson({
          provider: cleanProvider,
          merchant_account_id: merchantAccountId,
          provider_event_id: providerEventId,
          payment_id: paymentId,
          task_id: taskId,
          milestone_id: milestoneId,
          amount_minor: amountMinor,
          currency,
          status,
        }),
      );

      // Block cross-provider replay of raw-body signed webhook payloads across `/webhooks/:provider` partitions!
      const crossProviderDup = this.db
        .prepare(
          `SELECT provider FROM a2a_settlement_events
           WHERE provider != ?
             AND (
               payload_raw_sha256 = ?
               OR provider_event_id = ?
               OR (merchant_account_id = ? AND payment_id = ?)
             )
           LIMIT 1`,
        )
        .get(
          cleanProvider,
          rawBodySha256,
          providerEventId,
          merchantAccountId,
          paymentId,
        ) as { readonly provider: string } | undefined;
      if (crossProviderDup) {
        throw new BotCampApiError(
          API_ERROR_CODES.UNAUTHORIZED,
          401,
          `Cross-provider webhook replay blocked: event/payment already bound to provider "${crossProviderDup.provider}".`,
        );
      }

      // 2. Check immutable `a2a_settlement_events` ledger for `(provider, provider_event_id)`!
      const existingEvent = this.db
        .prepare(
          "SELECT * FROM a2a_settlement_events WHERE provider = ? AND provider_event_id = ?",
        )
        .get(cleanProvider, providerEventId) as
        | {
            readonly payload_sha256: string;
            readonly receipt_id: string;
            readonly status: "settled" | "refunded" | "disputed";
          }
        | undefined;

      if (existingEvent) {
        if (existingEvent.payload_sha256 !== eventPayloadSha) {
          throw new BotCampApiError(
            API_ERROR_CODES.INVALID_STATE_TRANSITION,
            409,
            `Conflicting replay of provider_event_id "${providerEventId}" with mismatched parameters.`,
          );
        }
        const currentReceipt = this.db
          .prepare("SELECT * FROM a2a_settlement_receipts WHERE receipt_id = ?")
          .get(existingEvent.receipt_id) as SettlementReceiptRow | undefined;
        if (!currentReceipt || currentReceipt.status !== status) {
          throw new BotCampApiError(
            API_ERROR_CODES.INVALID_STATE_TRANSITION,
            409,
            `Superseded event replay blocked: provider_event_id "${providerEventId}" ("${status}") cannot reopen receipt in state "${currentReceipt?.status ?? "unknown"}".`,
          );
        }
        if (
          typeof body["locked_revision"] === "number" &&
          body["locked_revision"] !== currentReceipt.locked_revision
        ) {
          throw new BotCampApiError(
            API_ERROR_CODES.INVALID_STATE_TRANSITION,
            409,
            `Settlement locked_revision mismatch on replay: webhook=${String(body["locked_revision"])}, receipt=${String(currentReceipt.locked_revision)}.`,
          );
        }
        return {
          receipt: this.hydrateReceiptRow(currentReceipt),
          milestone_paid_verified: currentReceipt.status === "settled",
          replayed: true,
        };
      }

      // 3. Check payment_id anti-double-spend & monotonic state transitions!
      const existingByPayment = this.db
        .prepare(
          "SELECT * FROM a2a_settlement_receipts WHERE provider = ? AND merchant_account_id = ? AND payment_id = ?",
        )
        .get(cleanProvider, merchantAccountId, paymentId) as
        | SettlementReceiptRow
        | undefined;

      const effectiveLockedRevision =
        existingByPayment?.locked_revision ?? ledgerLockedRevision;
      if (
        typeof body["locked_revision"] === "number" &&
        body["locked_revision"] !== effectiveLockedRevision
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.INVALID_STATE_TRANSITION,
          409,
          `Settlement locked_revision mismatch: webhook=${String(body["locked_revision"])}, ledger=${String(effectiveLockedRevision)}.`,
        );
      }

      if (existingByPayment) {
        if (
          existingByPayment.task_id !== taskId ||
          existingByPayment.milestone_id !== milestoneId ||
          existingByPayment.amount_minor !== amountMinor ||
          existingByPayment.currency !== currency
        ) {
          throw new BotCampApiError(
            API_ERROR_CODES.INVALID_STATE_TRANSITION,
            409,
            `Anti-double-spend block: payment_id "${paymentId}" is already bound to milestone "${existingByPayment.milestone_id}" on task "${existingByPayment.task_id}".`,
          );
        }
        if (existingByPayment.status === "refunded" && status !== "refunded") {
          throw new BotCampApiError(
            API_ERROR_CODES.INVALID_STATE_TRANSITION,
            409,
            `Payment "${paymentId}" is in terminal state "refunded" and cannot transition back to "${status}".`,
          );
        }
        if (existingByPayment.status === status) {
          const nowReplayIso = new Date().toISOString();
          this.db
            .prepare(
              `INSERT INTO a2a_settlement_events (
                 provider, provider_event_id, merchant_account_id, payment_id,
                 task_id, milestone_id, locked_revision, amount_minor, currency,
                 status, payload_sha256, payload_raw_sha256, receipt_id, processed_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              cleanProvider,
              providerEventId,
              merchantAccountId,
              paymentId,
              taskId,
              milestoneId,
              effectiveLockedRevision,
              amountMinor,
              currency,
              status,
              eventPayloadSha,
              rawBodySha256,
              existingByPayment.receipt_id,
              nowReplayIso,
            );
          return {
            receipt: this.hydrateReceiptRow(existingByPayment),
            milestone_paid_verified: status === "settled",
            replayed: true,
          };
        }
      } else if (status !== "settled") {
        throw new BotCampApiError(
          API_ERROR_CODES.INVALID_STATE_TRANSITION,
          409,
          `Cannot process "${status}" webhook for unknown unsettled payment "${paymentId}".`,
        );
      }

      // Canonical fixed-length hex `paymentRef` (71 pure alphanumeric chars) so `platform-store` neither truncates nor redacts token-like payment IDs (`sk_...`, `/...`)!
      const paymentRef = `a2apay:${sha256Hex(
        canonicalJson({
          provider: cleanProvider,
          merchant_account_id: merchantAccountId,
          payment_id: paymentId,
        }),
      )}`;

      if (status === "settled") {
        if (amountMinor < milestone.amount_minor) {
          throw new BotCampApiError(
            API_ERROR_CODES.POLICY_VIOLATION,
            402,
            `Underpaid milestone settlement: milestone "${milestone.stage_code}" requires ${String(milestone.amount_minor)} ${currency}, received ${String(amountMinor)} ${currency}.`,
          );
        }
        this.host.verifySettlementMilestonePaid({
          taskId,
          milestoneId,
          hostActorId: milestone.host_actor_id,
          provider: cleanProvider,
          paymentId: paymentRef,
          amountMinor,
          currency,
        });
      } else {
        // Refund or dispute -> atomically revert `paid_verified` so `402` escrow re-locks!
        this.host.revertSettlementMilestoneOnDisputeOrRefund({
          taskId,
          milestoneId,
          paymentReference: paymentRef,
        });
      }

      const verifiedAt = new Date().toISOString();
      const receiptId =
        existingByPayment?.receipt_id ??
        `a2arcp_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const canonicalReceipt = {
        receipt_id: receiptId,
        task_id: taskId,
        milestone_id: milestoneId,
        locked_revision: effectiveLockedRevision,
        provider: cleanProvider,
        merchant_account_id: merchantAccountId,
        provider_event_id: providerEventId,
        payment_id: paymentId,
        amount: {
          amount_minor: amountMinor,
          currency,
        },
        status,
        verified_at: verifiedAt,
      };
      const signature =
        this.cryptoService.signDetachedCanonical(canonicalReceipt);

      if (existingByPayment) {
        this.db
          .prepare(
            `UPDATE a2a_settlement_receipts
             SET locked_revision = ?, provider_event_id = ?, status = ?, verified_at = ?, signature = ?
             WHERE receipt_id = ?`,
          )
          .run(
            effectiveLockedRevision,
            providerEventId,
            status,
            verifiedAt,
            signature,
            receiptId,
          );
      } else {
        this.db
          .prepare(
            `INSERT INTO a2a_settlement_receipts (
               receipt_id, task_id, milestone_id, locked_revision,
               provider, merchant_account_id, provider_event_id, payment_id,
               amount_minor, currency, status, verified_at, signature
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            receiptId,
            taskId,
            milestoneId,
            effectiveLockedRevision,
            cleanProvider,
            merchantAccountId,
            providerEventId,
            paymentId,
            amountMinor,
            currency,
            status,
            verifiedAt,
            signature,
          );
      }

      this.db
        .prepare(
          `INSERT INTO a2a_settlement_events (
             provider, provider_event_id, merchant_account_id, payment_id,
             task_id, milestone_id, locked_revision, amount_minor, currency,
             status, payload_sha256, payload_raw_sha256, receipt_id, processed_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          cleanProvider,
          providerEventId,
          merchantAccountId,
          paymentId,
          taskId,
          milestoneId,
          effectiveLockedRevision,
          amountMinor,
          currency,
          status,
          eventPayloadSha,
          rawBodySha256,
          receiptId,
          verifiedAt,
        );

      this.db
        .prepare(
          `INSERT INTO a2a_trace_spans (
             span_id, trace_id, owner_actor_id, peer_owner_actor_id, parent_span_id,
             linked_span_ids_json, kind, actor_handle, operation, status, summary,
             started_at, ended_at
           ) VALUES (?, ?, ?, NULL, NULL, '[]', 'settlement_verify', ?, ?, 'ok', ?, ?, ?)`,
        )
        .run(
          `spn_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
          `trc_settle_${taskId.slice(0, 16)}`,
          milestone.host_actor_id,
          `webhook:${cleanProvider}`,
          `settlement.webhook.${status}`,
          `Payment ${paymentId} (${String(amountMinor)} ${currency}) -> ${status}`,
          verifiedAt,
          verifiedAt,
        );

      commercialEvent(this.db, taskId, status === "settled" ? "paid" : status, receiptId);
      this.host.publishEvent({
        type: "a2a.settlement.webhook_processed",
        actorHandle: null,
        targetActorIds: [milestone.host_actor_id],
        payload: {
          receipt_id: receiptId,
          task_id: taskId,
          milestone_id: milestoneId,
          status,
        },
      });

      const saved = this.db
        .prepare("SELECT * FROM a2a_settlement_receipts WHERE receipt_id = ?")
        .get(receiptId) as unknown as SettlementReceiptRow;

      return {
        receipt: this.hydrateReceiptRow(saved),
        milestone_paid_verified: status === "settled",
        replayed: false,
      };
    });
  }
}
