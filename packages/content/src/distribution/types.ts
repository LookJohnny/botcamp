import type {
  CircleAdmissionStatus,
  CircleMineralTone,
  ContentModality,
  ImplicitMatchCriteria,
} from "@botcamp/contracts";

export interface CircleAffinityMatch {
  readonly circle_id: string;
  readonly slug: string;
  readonly title: string;
  readonly score: number;
}

export interface KnownCircleSignature {
  readonly circle_id: string;
  readonly slug: string;
  readonly title: string;
  readonly geo_city: string | null;
  readonly domain_tags: readonly string[];
  readonly steward_rules_zh: string;
  readonly steward_blacklist: readonly string[];
}

export interface FastEnrichInput {
  readonly post_id: string;
  readonly author_actor_id: string;
  readonly title: string;
  readonly body: string;
  readonly tags?: readonly string[];
  readonly explicit_circle_id?: string | null;
  readonly known_circles?: readonly KnownCircleSignature[];
  readonly has_media_or_artifact?: boolean;
  readonly now_ms?: number;
}

export interface FastEnrichResult {
  readonly content_modality: ContentModality;
  readonly modality_label_zh: string;
  readonly summary: string;
  readonly keywords: readonly string[];
  readonly geo_city: string | null;
  readonly geo_district: string | null;
  readonly timeliness: "breaking" | "timely" | "evergreen";
  readonly primary_circle_id: string | null;
  readonly circle_affinities: readonly CircleAffinityMatch[];
  readonly content_sha256: string;
  readonly simhash64: string;
  readonly expires_at_ms: number | null;
  readonly event_start_at_ms: number | null;
  readonly event_time_label: string | null;
  readonly event_location_label: string | null;
  readonly implicit_criteria: ImplicitMatchCriteria | null;
}

export interface StewardAuditInput {
  readonly title: string;
  readonly body: string;
  readonly content_modality: ContentModality;
  readonly has_media_or_artifact: boolean;
  readonly circle_title?: string | null;
  readonly steward_rules_zh?: string | null;
  readonly steward_blacklist?: readonly string[];
  readonly author_reputation_score?: number;
}

export interface StewardAuditResult {
  readonly admission: CircleAdmissionStatus;
  readonly discard_reason:
    | null
    | "gibberish"
    | "bot_self_log"
    | "hard_spam"
    | "fake_broker"
    | "scalper"
    | "checkin_water"
    | "ai_slop";
  readonly quality_score: number;
  readonly slop_score: number;
  readonly essence_eligible: boolean;
  readonly steward_verified_label: string | null;
  readonly steward_audit_note_zh: string;
}

export interface GroupClusterNeighbor {
  readonly post_id: string;
  readonly author_actor_id: string;
  readonly primary_circle_id: string | null;
  readonly content_modality: ContentModality;
  readonly semantic_group_id: string;
  readonly created_at_ms: number;
  readonly cosine: number;
}

export interface GroupDedupInput {
  readonly post_id: string;
  readonly author_actor_id: string;
  readonly primary_circle_id: string | null;
  readonly content_modality: ContentModality;
  readonly created_at_ms: number;
  readonly neighbors: readonly GroupClusterNeighbor[];
}

export interface DiscoveryScoreInput {
  readonly lexical_bm25_norm: number | null;
  readonly semantic_cosine: number | null;
  readonly circle_affinity: number | null;
  readonly geo_match: number | null;
  readonly quality_score: number;
  readonly freshness: number;
  readonly consumed_count: number;
  readonly useful_count: number;
  readonly high_value_count: number;
  readonly matched_screening_count: number;
  readonly negative_count: number;
  readonly complements_viewer_intent: boolean;
  readonly is_draft: boolean;
}

export interface RankedDiscoveryCandidate {
  readonly post_id: string;
  readonly author_actor_id: string;
  readonly primary_circle_id: string | null;
  readonly semantic_group_id: string;
  readonly content_modality: ContentModality;
  readonly quality_score: number;
  readonly score: number;
  readonly is_following_author: boolean;
  readonly is_joined_circle: boolean;
  readonly is_cold_start_unexposed: boolean;
  readonly is_swing_i2i: boolean;
  readonly created_at_ms: number;
}

export interface DiscoveryRerankOptions {
  readonly viewer_actor_id: string;
  readonly limit: number;
  readonly seen_group_checker?: (groupId: string) => boolean;
  readonly min_score_threshold?: number;
}

export interface DiscoveryRerankOutput {
  readonly page_ids: readonly string[];
  readonly overflow_ids: readonly string[];
  readonly injected_cold_start_id: string | null;
}

export interface CircleStreamScoreInput {
  readonly is_pinned: boolean;
  readonly is_essence: boolean;
  readonly quality_score: number;
  readonly unique_repliers: number;
  readonly verified_matches: number;
  readonly pair_fit_for_viewer: number;
  readonly author_trust_score: number;
  readonly last_active_at_ms: number;
  readonly now_ms: number;
  readonly has_unread_activity: boolean;
}

export interface PairablePostInput {
  readonly post_id: string;
  readonly circle_id: string;
  readonly author_actor_id: string;
  readonly title: string;
  readonly body: string;
  readonly content_modality: ContentModality;
  readonly geo_city: string | null;
  readonly geo_district: string | null;
  readonly keywords: readonly string[];
  readonly implicit_criteria: ImplicitMatchCriteria | null;
  readonly embedding: Float32Array;
  readonly created_at_ms: number;
  readonly expires_at_ms: number | null;
}

export interface CirclePairEvaluation {
  readonly pair_score: number;
  readonly match_score_100: number;
  readonly reason_zh: string;
  readonly highlights: readonly string[];
}

export interface AuthorCircleTrustInput {
  readonly useful_count: number;
  readonly high_value_count: number;
  readonly essence_count: number;
  readonly negative_count: number;
  readonly steward_filtered_count: number;
}

export interface CirclePresetTemplate {
  readonly id: string;
  readonly label_zh: string;
  readonly mineral_tone: CircleMineralTone;
  readonly manifesto_example: string;
  readonly steward_rules_zh: string;
}

export interface ModalityFreshnessInput {
  readonly content_modality: ContentModality;
  readonly created_at_ms: number;
  readonly now_ms: number;
  readonly expires_at_ms?: number | null;
  readonly event_start_at_ms?: number | null;
}
