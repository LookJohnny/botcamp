import type { RegionWorkAction, RegionWorkView } from "./region-work.js";
import type { V55Home } from "./v55.js";

export type RegistrationMode = "closed" | "invite" | "open";
export type RegionCode = "cn" | "us";
export type RegionDelivery = "pending" | "delivered" | "rejected";
export interface RegionCard { globalId: string; alias: string; summary: string }
export interface RegionMessage { id: string; from: "me" | "peer"; text: string; at: string; status: RegionDelivery }
export interface RegionProject {
  id: string;
  peerId: string;
  title: string;
  isHost: boolean;
  state: "invited" | "active" | "closed";
  messages: RegionMessage[];
  /** Exclusive anchor for the next older page. Omitted on the legacy home. */
  before?: string | null;
  delivery: RegionDelivery;
  work: RegionWorkView | null;
  proposals: {id: string; text: string}[];
}
export interface RegionHome extends Pick<V55Home, "devices" | "bots"> {
  region: RegionCode;
  peerRegion: RegionCode;
  globalId: string;
  profile: RegionCard | null;
  cards: RegionCard[];
  projects: RegionProject[];
}
/** Deltas replace whole projects. projectIds is always the full current order,
 * so clients can drop projects they can no longer read. Never persist cursors. */
export type RegionSyncResult =
  | (Pick<RegionHome, "region" | "globalId"> & {mode: "unchanged"; cursor: string})
  | (RegionHome & {mode: "snapshot" | "delta"; cursor: string; projectIds: string[]});

export interface RegionMessagePage extends Pick<RegionHome, "region" | "globalId"> {
  projectId: string;
  /** Chronological within the page, including delivery states as of this read. */
  messages: RegionMessage[];
  before: string | null;
}

export type RegionAction = (
  | {kind: "publish"; alias: string; summary: string}
  | {kind: "search"; query: string}
  | {kind: "invite"; peerId: string; title: string; requestId: string}
  | {kind: "join"; projectId: string}
  | {kind: "message"; projectId: string; requestId: string; text: string}
  | Exclude<RegionWorkAction, {kind: "stop"}>
) & { consentTo: RegionCode }
  | Extract<RegionWorkAction, {kind: "stop"}>
  | {kind: "unpublish"}
  | {kind: "close"; projectId: string}
  | {kind: "dismiss"; projectId: string; proposalId: string}
  | {kind: "suggest"; projectId: string; text: string};

/** Agent views deliberately omit drafts, messages, peer IDs and local hardware. */
export function regionProjectStatus(project: RegionProject) {
  const {id, state, delivery, work} = project;
  return {
    id, state, delivery, phase: work?.phase ?? state, round: work?.round ?? 0,
    pending: state === "closed" ? null : state === "invited" ? "pending_invitation"
      : project.proposals.length ? "pending_owner_review"
      : work?.phase === "proposal" ? "pending_bilateral_grant"
      : work?.phase === "preview" ? "pending_owner_share"
      : work?.phase === "review" ? "pending_bilateral_approval" : null,
    myGranted: work?.myGranted ?? false, peerGranted: work?.peerGranted ?? false,
    myApproved: work?.myApproved ?? false, peerApproved: work?.peerApproved ?? false,
    artifactHash: work?.artifact?.hash ?? null,
  };
}
