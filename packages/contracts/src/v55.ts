import type { V55DiscoveryView, V55IntentInput } from "./v55-discovery.js";

export type V55Provider = "codex" | "claude" | "local";
export type V55Phase = "invited" | "chat" | "proposal" | "planning" | "writing" | "merging" | "reviewing" | "review" | "delivered" | "stopped";
export type V55Side = "host" | "guest";
export interface V55Message {
  id: string;
  from: "me" | "peer" | "青禾" | "海星" | "system";
  text: string;
  at: string;
}
export interface V55Artifact {
  version: number;
  hash: string;
  text: string;
  review: string;
  contributions: { from: "青禾" | "海星"; text: string; hash: string; receipt: string }[];
  mineAccepted: boolean;
  peerAccepted: boolean;
  createdAt: string;
}
export interface V55Project {
  id: string;
  circleId?: string;
  opportunityId: string;
  /** Current access to the source opportunity, independent of discovery pagination. */
  sourceAvailable?: boolean;
  side: V55Side;
  peerKey: string;
  peerName: string;
  title: string;
  invitation: string;
  phase: V55Phase;
  round: number;
  goal: string;
  plan: string;
  myGrant: { botId: string; deviceId: string; provider: V55Provider; expiresAt: string } | null;
  peerGranted: boolean;
  messages: V55Message[];
  artifact: V55Artifact | null;
  previous: V55Artifact[];
  updatedAt: string;
  inviteExpiresAt: string;
  deliveredAt: string | null;
}
export interface V55Home {
  discovery: V55DiscoveryView;
  projects: V55Project[];
  devices: readonly {device_id:string; device_label:string; online?: boolean}[];
  bots: readonly {actor_id:string; handle:string; display_name:string; oar_runtime_family:string}[];
}
export type V55Action =
  | { kind: "save"; intent: V55IntentInput }
  | { kind: "remove"; intentId: string }
  | { kind: "feedback"; opportunityId: string; feedback: "direction"|"busy"|"block"|"check" }
  | { kind: "invite"; opportunityId: string; text: string }
  | { kind: "accept" | "decline" | "withdraw"; projectId: string }
  | { kind: "message"; projectId: string; text: string }
  | { kind: "grant"; projectId: string; round: number; botId: string; deviceId: string; provider: V55Provider }
  | { kind: "stop"; projectId: string; round: number }
  | { kind: "approve" | "revise"; projectId: string; round: number; hash: string };

export type V55RoomLink = Pick<V55Project, "id" | "circleId" | "phase" | "updatedAt" | "title" | "peerName"> & {
  needsAction: boolean;
};
