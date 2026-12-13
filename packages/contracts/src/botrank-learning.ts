/** User and authorized assistant reports. None of these prove a transaction occurred. */
export const RANK_FEEDBACK = [
  "viewed", "useful", "mismatch", "contacted", "later", "negotiate", "completed",
] as const;
export type RankFeedback = typeof RANK_FEEDBACK[number];

/** Events from verified application handlers, never accepted directly from clients. */
export const RANK_OUTCOMES = [
  "accepted", "negotiating", "quoted", "confirmed", "sampled", "paid",
  "delivered", "cancelled", "disputed", "refunded", "repeated",
] as const;
export type RankOutcome = typeof RANK_OUTCOMES[number];
export type RankSubject = "human" | "agent" | "organization";
export type RankEvidence = "platform" | "bilateral" | "external";
export type RankSource = RankEvidence | "human" | "agent";
export type RankDimension = "reliability" | "punctuality" | "accuracy" | "quality"
  | "response" | "dispute" | "refund" | "repeat";

export interface RankPosterior {
  alpha: number;
  beta: number;
  samples: number;
  effectiveSamples: number;
  mean: number;
  variance: number;
  /** Equal-tailed 95% posterior interval. */
  interval: [number, number];
}

export interface RankEvent {
  eventId: string;
  kind: RankFeedback | RankOutcome;
  by: RankSource;
  at: number;
  negotiationId?: string;
}

/** Viewer projection. Internal actor ids, feature values and proof ids are never returned. */
export interface RankTrace {
  recommendationId: string;
  intentId: string;
  matchId: string;
  candidateId: string;
  scope: string;
  domain: string;
  modelVersion: string;
  position: number;
  reason: string;
  exposedAt: number;
  events: RankEvent[];
}
