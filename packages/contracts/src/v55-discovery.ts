import type { RankReference } from "./botrank.js";
/** Only explicitly published structured fields belong here. Local source notes stay on device. */
export type V55Mode = "workshop" | "diagnosis" | "cofound" | "project";
export type V55Term = "short" | "long" | "either";
export type V55Field = "goal" | "offers" | "needs" | "availability" | "proof";
export type V55Audience = "public" | "members" | "circle" | "person" | "matching";
export type V55Identity = "recommendation" | "invitation" | "accepted" | "alias";
export type V55Feedback = "direction" | "busy" | "block" | "check";

export interface V55Sharing {
  readonly audience: V55Audience;
  /** Exact circle ID or recipient handle, only for the corresponding scoped audiences. */
  readonly target?: string;
  readonly prechat: boolean;
  /** Optional narrower list of fields shared with a rule assistant. Defaults to relay. */
  readonly assistantFields?: readonly V55Field[];
  /** Fields the intended person may see, in addition to the public alias, mode and term. */
  readonly relay: readonly V55Field[];
  readonly identity: V55Identity;
  readonly expiresAt: string;
}

export interface V55IntentInput {
  /** Circle membership bounds discovery independently of any narrower sharing choice. */
  readonly circleId?: string;
  readonly intentId?: string;
  /** Required for edits. A conflicting revision is rejected. */
  readonly version?: number;
  readonly goal: string;
  readonly offers: readonly string[];
  readonly needs: readonly string[];
  readonly modes: readonly V55Mode[];
  readonly term: V55Term;
  readonly alias: string;
  readonly availability: string;
  readonly proof?: string;
  readonly sharing: V55Sharing;
  readonly confirmed: true;
}

export interface V55Intent extends V55IntentInput {
  readonly intentId: string;
  readonly version: number;
  readonly grantVersion: number;
  /** Owner-only. Does not reveal whether a hidden counterpart exists. */
  readonly sharingNotice?: string;
  readonly updatedAt: string;
}

/** Redacted text is always blank, redacted lists always empty. No other party's IDs. */
export interface V55DiscoveryParty {
  readonly alias: string;
  readonly displayName?: string;
  readonly goal: string;
  readonly offers: readonly string[];
  readonly needs: readonly string[];
  readonly availability: string;
  readonly proof: string;
  readonly modes: readonly V55Mode[];
  readonly term: V55Term;
}

export interface V55Opportunity {
  readonly botrank?: RankReference;
  readonly circleId?: string;
  readonly opportunityId: string;
  readonly intentId: string;
  /** Pair- and identity-scoped. Never an actor ID, email, handle, or network-wide ID. */
  readonly peerKey: string;
  readonly mode: V55Mode;
  readonly title: string;
  readonly deliverable: string;
  readonly mine: V55DiscoveryParty;
  readonly peer: V55DiscoveryParty;
  readonly status: "verified" | "unchecked" | "missing";
  readonly checks: readonly string[];
  readonly questions: readonly string[];
  readonly method: "rules";
  readonly rounds: number;
  readonly modelCalls: number;
  readonly costMinor: number;
  readonly updatedAt: string;
}

export interface V55PublicIntent extends V55DiscoveryParty {
  readonly circleId?: string;
  readonly publicId: string;
  readonly updatedAt: string;
}

export interface V55DiscoveryView {
  /** Present only on a response restricted to this circle. */
  readonly circleId?: string;
  readonly intents: readonly V55Intent[];
  readonly opportunities: readonly V55Opportunity[];
  readonly publicIntents: readonly V55PublicIntent[];
  readonly nextCursor: string | null;
  readonly checkedAt: string | null;
}
