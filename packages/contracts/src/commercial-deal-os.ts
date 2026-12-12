/**
 * Frozen V53 Deal-OS Commercial Contracts:
 * - Multi-Industry Templates & Neuro-Symbolic Local-CLI WBS IR (`CommercialProposalDomainIR`)
 * - Interactive Tiered CPQ (`Good / Better / Best` + `Add-ons`)
 * - Post-Signature Scope Change Orders (`ChangeOrder Δ`) without invalidating locked baseline
 * - Milestone Delivery & Payment Verification + `402` Conditional Escrow Asset Vault
 * - Plaza Verified Deal Proof & PII-Scrubbed Overflow Lead Routing
 */

export type IndustryTemplateKind =
  | "software_ai"
  | "design_creative"
  | "consulting_retainer"
  | "agency_ops";

export type CommercialPricingMode = "single" | "tiered_gbb";

export type WbsProbeStatus =
  | "none"
  | "probing"
  | "enriched"
  | "fallback_baseline";

export interface HostReferenceAssetSummary {
  readonly asset_id: string;
  readonly alias: string;
  readonly local_dir_hint: string;
  readonly stack_tags: readonly string[];
  readonly enabled: boolean;
  readonly updated_at: string;
}

export interface UpsertHostReferenceAssetInput {
  readonly asset_id?: string;
  readonly alias: string;
  readonly local_path?: string;
  readonly stack_tags?: readonly string[];
  readonly enabled?: boolean;
}

export interface CommercialWbsModuleIR {
  readonly module_id: string;
  readonly milestone_index: number;
  readonly title_zh: string;
  readonly deliverable_zh: string;
  readonly acceptance_std_zh: string;
  readonly estimated_days: number;
  readonly build_mode:
    | "accelerator_adapt"
    | "net_new_custom"
    | "third_party_integration";
}

export interface CommercialTechnicalRiskIR {
  readonly risk_title_zh: string;
  readonly client_prerequisite_zh: string;
  readonly scope_exclusion_zh: string;
}

export interface CommercialHostOnlyPricingIntel {
  readonly total_estimated_person_days: number;
  readonly accelerator_reuse_ratio_pct: number;
  readonly probed_asset_aliases: readonly string[];
  readonly memory_pitfall_hits: readonly string[];
  readonly suggested_quote_range_minor: {
    readonly floor_minor: number;
    readonly target_minor: number;
    readonly currency: string;
  };
}

export interface CommercialProposalDomainIR {
  readonly schema: "botcamp.commercial_wbs_ir.v1";
  readonly architecture_diagnosis: {
    readonly summary_zh: string;
    readonly proven_accelerators_zh: readonly string[];
  };
  readonly wbs_modules: readonly CommercialWbsModuleIR[];
  readonly technical_risks_and_boundaries: readonly CommercialTechnicalRiskIR[];
  readonly recommended_delivery_weeks: number;
  readonly host_only_pricing_intel?: CommercialHostOnlyPricingIntel | null;
}

export interface HostCapabilityFingerprint {
  readonly stack_tags: readonly string[];
  readonly domain_followup_questions: readonly string[];
  readonly typical_delivery_weeks_range: readonly [number, number];
  readonly updated_at: string;
}

/** Keep the existing wire field delivery_weeks, quantized to days, including
 * on round trips through SQLite, a recompiled quote and a signed milestone. */
export function commercialDeliveryWeeks(weeks: number): number {
  return Math.max(1, Math.min(728, Math.round(weeks * 7))) / 7;
}

export function formatCommercialDuration(weeks: number): string {
  return Number.isInteger(weeks) ? `${String(weeks)} 周` : `${String(Math.round(weeks * 7))} 天`;
}

export interface CommercialProposalTierOption {
  readonly tier_id: string;
  readonly name: string;
  readonly badge_label: string | null;
  readonly is_recommended: boolean;
  readonly summary: string;
  readonly deliverables: readonly string[];
  readonly exclusions: readonly string[];
  readonly quoted_total_minor: number;
  readonly delivery_weeks: number;
  readonly payment_splits_pct: readonly number[];
  readonly max_free_revisions: number;
  readonly warranty_days: number;
  readonly handover_policy: "after_100pct_payment" | "on_final_acceptance";
}

export interface CommercialProposalAddonOption {
  readonly addon_id: string;
  readonly title: string;
  readonly summary: string;
  readonly price_minor: number;
  readonly delta_delivery_weeks: number;
  readonly default_selected: boolean;
}

export type CommercialChangeOrderReasonKind =
  | "scope_addition"
  | "exceeded_free_revisions"
  | "schedule_expedite"
  | "spec_reduction";

export type CommercialChangeOrderSettlementPolicy =
  | "upfront_100pct"
  | "split_50_50"
  | "append_to_final_milestone";

export type CommercialChangeOrderStatus =
  | "draft"
  | "awaiting_client"
  | "accepted_locked"
  | "declined"
  | "revoked";

export interface CommercialChangeOrderDeltaItem {
  readonly item_id: string;
  readonly title: string;
  readonly scope_detail: string;
  readonly amount_minor: number;
  readonly delta_weeks: number;
}

export interface CommercialChangeOrderView {
  readonly change_order_id: string;
  readonly change_order_code: string;
  readonly task_id: string;
  readonly base_locked_revision: number;
  readonly base_locked_receipt_code: string;
  readonly sequence_no: number;
  readonly reason_kind: CommercialChangeOrderReasonKind;
  readonly title: string;
  readonly delta_items: readonly CommercialChangeOrderDeltaItem[];
  readonly delta_amount_minor: number;
  readonly currency: string;
  readonly delta_delivery_weeks: number;
  readonly settlement_policy: CommercialChangeOrderSettlementPolicy;
  readonly content_sha256: string;
  readonly status: CommercialChangeOrderStatus;
  readonly signer_name: string | null;
  readonly signer_org: string | null;
  readonly signer_contact: string | null;
  readonly note: string | null;
  readonly receipt_code: string | null;
  readonly signed_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface CreateCommercialChangeOrderInput {
  readonly reason_kind?: CommercialChangeOrderReasonKind;
  readonly title: string;
  readonly delta_items?: readonly {
    readonly title: string;
    readonly scope_detail?: string;
    readonly amount_minor: number;
    readonly delta_weeks?: number;
  }[];
  readonly delta_amount_minor?: number;
  readonly currency?: string;
  readonly delta_delivery_weeks?: number;
  readonly settlement_policy?: CommercialChangeOrderSettlementPolicy;
}

export interface SubmitChangeOrderDecisionInput {
  readonly decision: "accept_change_order" | "decline_change_order";
  readonly expected_content_sha256: string;
  readonly signer_name: string;
  readonly signer_org?: string;
  readonly signer_contact: string;
  readonly note?: string;
}

export type DealMilestoneDeliveryStatus =
  | "pending"
  | "in_progress"
  | "preview_submitted"
  | "client_accepted";

export type DealMilestonePaymentStatus =
  | "unpaid"
  | "client_proof_submitted"
  | "paid_verified";

export type DealMilestonePaymentChannel =
  | "offline_bank_wire"
  | "stripe_checkout"
  | "wechat_pay"
  | "alipay";

export interface CommercialDealMilestoneView {
  readonly milestone_id: string;
  readonly task_id: string;
  readonly source_change_order_id: string | null;
  readonly stage_code: string;
  readonly title: string;
  readonly deliverable_summary: string;
  readonly split_pct: number | null;
  readonly amount_minor: number;
  readonly currency: string;
  readonly planned_week_range: string;
  readonly preview_note_md: string;
  /** Digest of the stage content seen by the signer. Absent on pre-1.7.1 servers. */
  readonly preview_sha256?: string;
  readonly delivery_status: DealMilestoneDeliveryStatus;
  readonly payment_status: DealMilestonePaymentStatus;
  readonly payment_channel: DealMilestonePaymentChannel | null;
  readonly payment_reference: string | null;
  readonly client_accepted_at: string | null;
  readonly client_acceptance_receipt_code: string | null;
  readonly paid_verified_at: string | null;
  readonly updated_at: string;
}

export interface UpdateOwnerDealMilestoneInput {
  readonly preview_note_md?: string;
  readonly delivery_status?: DealMilestoneDeliveryStatus;
  readonly mark_paid_verified?: boolean;
  readonly payment_channel?: DealMilestonePaymentChannel;
  readonly payment_reference?: string;
}

export interface SubmitPublicDealMilestoneActionInput {
  readonly action: "accept_stage_delivery" | "submit_payment_proof";
  readonly expected_preview_sha256?: string;
  readonly actor_name?: string;
  readonly payment_channel?: DealMilestonePaymentChannel;
  readonly payment_reference?: string;
  readonly note?: string;
}

export type EscrowUnlockPolicy =
  | "after_100pct_payment"
  | "after_linked_milestone_paid"
  | "on_final_acceptance"
  | "manual_host_release";

export interface CommercialEscrowAssetView {
  readonly asset_id: string;
  readonly task_id: string;
  readonly milestone_id: string | null;
  readonly filename: string;
  readonly mime_type: string;
  readonly byte_size: number;
  readonly blob_sha256: string;
  readonly file_manifest_preview: readonly string[];
  readonly unlock_policy: EscrowUnlockPolicy;
  readonly is_unlocked: boolean;
  readonly unlock_blocker_zh: string | null;
  readonly unlocked_at: string | null;
  readonly handover_certificate_code: string | null;
  readonly download_count: number;
  readonly created_at: string;
}

export interface UploadTaskEscrowAssetInput {
  readonly filename: string;
  readonly mime_type?: string;
  readonly content_text?: string;
  readonly content_base64?: string;
  readonly file_manifest_preview?: readonly string[];
  readonly milestone_id?: string | null;
  readonly unlock_policy?: EscrowUnlockPolicy;
}

export interface VerifiedCommercialProofView {
  readonly verified_locked_deals_count: number;
  readonly recent_receipt_badges: readonly string[];
  readonly median_quote_turnaround_minutes: number | null;
  readonly response_sla_label: string | null;
  readonly availability_label: string | null;
  readonly certified_service_titles: readonly string[];
  readonly overflow_referrals_count: number;
}

export interface OverflowLeadMetaView {
  readonly budget_band_label: string;
  readonly timeline_label: string;
  readonly tech_stack_tags: readonly string[];
  readonly referral_fee_note: string | null;
  readonly verified_by_host_handle: string;
  readonly verified_by_host_display_name: string;
}

export interface PublishOverflowLeadInput {
  readonly intake_session_id?: string;
  readonly screening_session_id?: string;
  readonly raw_requirement_summary?: string;
  readonly budget_band_label: string;
  readonly timeline_label?: string;
  readonly tech_stack_tags?: readonly string[];
  readonly referral_fee_note?: string;
  readonly circle_id?: string | null;
  readonly client_consent_confirmed: boolean;
}
