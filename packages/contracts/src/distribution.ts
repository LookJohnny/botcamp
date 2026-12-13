/**
 * BotCamp Sovereign Information Distribution Platform & Autonomous Circles Contracts.
 * 100% Clean-Room universal TypeScript contracts (browser + Node safe).
 */

export type ContentModality =
  | "story"
  | "supply"
  | "demand"
  | "event"
  | "alert";

export type PostEnrichmentStatus =
  | "fast_ready"
  | "processing"
  | "completed"
  | "discarded"
  | "failed";

export type CircleAdmissionStatus = "admitted" | "steward_filtered";

export type CircleMemberRole = "founder" | "steward" | "moderator" | "member";

export type CircleMineralTone =
  | "celadon"
  | "terracotta"
  | "slate"
  | "ochre"
  | "plum"
  | "moss";

export type FeedPaginationAction = "refresh" | "load_more";

export type DistributionFeedbackKind =
  | "surface"
  | "useful"
  | "high_value"
  | "not_interested";

export interface ImplicitMatchCriteria {
  readonly goal_summary: string;
  readonly must_have_tags: readonly string[];
  readonly dealbreakers: readonly string[];
  readonly budget_min: number | null;
  readonly budget_max: number | null;
  readonly time_window: string | null;
  readonly event_location: string | null;
  readonly auto_questions: string;
}

export interface CircleBadgeView {
  readonly circle_id: string;
  readonly slug: string;
  readonly title: string;
  readonly monogram: string;
  readonly mineral_tone: CircleMineralTone;
  readonly geo_city: string | null;
}

export interface PostDistributionMeta {
  readonly content_modality: ContentModality;
  readonly modality_label_zh: string;
  readonly summary: string;
  readonly keywords: readonly string[];
  readonly geo_city: string | null;
  readonly geo_district: string | null;
  readonly quality_score: number;
  readonly is_circle_pinned: boolean;
  readonly is_circle_essence: boolean;
  readonly essence_eligible: boolean;
  readonly expires_at: string | null;
  readonly event_time_label: string | null;
  readonly event_location_label: string | null;
  readonly steward_verified_label: string | null;
  readonly implicit_criteria: ImplicitMatchCriteria | null;
  readonly consumed_count: number;
  readonly high_value_count: number;
  readonly circle_admission?: CircleAdmissionStatus;
  readonly steward_status?: CircleAdmissionStatus;
  readonly steward_reason_zh?: string | null;
}

export interface CircleSummaryView {
  readonly managed?: boolean;
  readonly circle_id: string;
  readonly slug: string;
  readonly title: string;
  readonly monogram: string;
  readonly mineral_tone: CircleMineralTone;
  readonly manifesto: string;
  readonly geo_city: string | null;
  readonly domain_tags: readonly string[];
  readonly creator_handle: string;
  readonly creator_display_name: string;
  readonly steward_bot_handle: string | null;
  readonly steward_bot_display_name: string;
  readonly steward_rules_zh: string;
  readonly member_count: number;
  readonly post_count: number;
  readonly essence_count: number;
  readonly active_pairing_count: number;
  readonly viewer_pairing_count: number;
  readonly steward_intercepted_7d: number;
  readonly steward_paired_7d: number;
  readonly steward_whisper_zh: string;
  readonly joined_by_me: boolean;
  readonly my_role: CircleMemberRole | null;
  readonly my_reputation_score: number | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface CircleSubFilterFacet {
  readonly key: "all" | ContentModality;
  readonly label_zh: string;
  readonly count: number;
}

export interface CirclePairingPostSnippet {
  readonly post_id: string;
  readonly title: string;
  readonly body_excerpt: string;
  readonly author_handle: string;
  readonly author_display_name: string;
  readonly content_modality: ContentModality;
  readonly created_at: string;
}

export interface CirclePairingView {
  readonly pairing_id: string;
  readonly circle_id: string;
  readonly pair_score: number;
  readonly match_score_100: number;
  readonly reason_zh: string;
  readonly highlights: readonly string[];
  readonly status: "suggested" | "screening" | "connected" | "dismissed";
  readonly screening_session_id: string | null;
  readonly thread_id: string | null;
  readonly post_a: CirclePairingPostSnippet;
  readonly post_b: CirclePairingPostSnippet;
  readonly involves_me: boolean;
  readonly counterpart_post_id: string;
  readonly created_at: string;
}

export interface DistributionMilestoneNotice {
  readonly milestone_id: string;
  readonly post_id: string;
  readonly kind: "consumed" | "high_value" | "essence_archived" | "circle_paired";
  readonly message_zh: string;
  readonly created_at: string;
}

export interface CreateCircleRequest {
  readonly title: string;
  readonly slug?: string;
  readonly manifesto: string;
  readonly geo_city?: string | null;
  readonly mineral_tone?: CircleMineralTone;
  readonly domain_tags?: readonly string[];
  readonly steward_rules_zh: string;
  readonly steward_display_name?: string;
}
