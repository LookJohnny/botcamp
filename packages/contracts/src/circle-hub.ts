import type { RankReference } from "./botrank.js";
/** Managed communities share the circle directory, never the public post feed. */
export type CircleTemplate = "buddy" | "trade" | "community" | "project";
export type CircleListingKind = "buddy" | "event" | "supply" | "demand" | "discussion";
export type CircleField = { name: string; required: boolean; match: "exact" | "prefer" | "display" | "range"; counterpart?: string };
/** Only applies to new smart matches in this circle. No delegated approval authority. */
export interface CircleBotRankPolicy {
  strategy?: "harmonic" | "geometric" | "minimum";
  allowExchange?: boolean;
  requireSample?: boolean;
  /** Supply-side bilateral delivery history gates automatic trial offers only. */
  requireReceiptHistory?: boolean;
}
export interface CirclePolicy {
  template: CircleTemplate;
  region: "any" | "prefer" | "only";
  city: string;
  tags: string[];
  admission: "open" | "review" | "invite";
  fields: CircleField[];
  rules: string;
  kinds: CircleListingKind[];
  /** Content visibility is always bounded by active membership. */
  autoMatch: boolean;
  moderate: boolean;
  botRank?: CircleBotRankPolicy;
}
export interface CircleDirectoryItem {
  id: string;
  name: string;
  description: string;
  policy: CirclePolicy;
  version: number;
  localModelAvailable?: boolean;
  members: number;
  role: "founder" | "moderator" | "member" | null;
  status: "joined" | "pending" | "invited" | "removed" | "outside";
  archived: boolean;
  activity7d: number;
  /** Only present for active members who have opted into reminders. */
  recommendationCount?: number;
}
/** Directory search only uses discoverable metadata, never member posts or profiles.
 * A short code narrows the list. Joining and publishing always use the full ID. */
export function matchesCircleQuery(
  item: Pick<CircleDirectoryItem,"id"|"name"|"description"|"policy">,
  query: string,
): boolean {
  const normalize = (s:string) => s.normalize("NFKC").trim().toLowerCase();
  if (!query.trim()) return true;
  const terms = [item.name,item.description,item.policy.city,...item.policy.tags].map(normalize);
  const code = item.id.slice(-6);
  return normalize(query).split(/\s+/).every(keyword =>
    keyword === item.id || keyword === code ||
    (/^#[a-f0-9]{6}$/.test(keyword) ? keyword === "#"+code : terms.some(t=>t.includes(keyword))));
}

export interface CircleGovernanceView {
  members: { handle: string; role: "founder" | "moderator" | "member"; muted: boolean }[];
  pending: string[];
  invited: string[];
  removed: string[];
  transferTo?: string;
  audit: { at: string; action: string; operator: string; target: string }[];
}
export interface CircleProfile {
  alias: string;
  bio: string;
  notifications: boolean;
}
export interface CircleDraft {
  kind: CircleListingKind;
  title: string;
  body: string;
  city: string;
  fields: Record<string,string>;
}
export interface CircleListing extends CircleDraft {
  id: string;
  circleId: string;
  alias: string;
  bio: string;
  mine: boolean;
  createdAt: string;
  pinned: boolean;
  featured: boolean;
  state: "active" | "held" | "paused" | "closed";
  reason?: string;
}
export interface CircleRecommendation {
  status?: "UNKNOWN";
  botrank?: RankReference;
  mineId: string;
  listingId: string;
  score: number;
  reasons: string[];
}
export interface CircleHubView {
  circles: CircleDirectoryItem[];
  circle?: CircleDirectoryItem;
  governance?: CircleGovernanceView;
  profile?: CircleProfile;
  canPost?: boolean;
  listings: CircleListing[];
  recommendations: CircleRecommendation[];
  notices: {circleId:string; listingId:string; title:string}[];
  suggestion?: { draft: CircleDraft; missing: string[]; warnings: string[]; method: "local-rules" | "local-model" };
  stats?: { posts7d: number; authors7d: number; joined7d: number; matches: number; held: number; reports: number; byKind: Record<string,number> };
  reports?: { listingId: string; reason: string }[];
  /** Opaque contact request. Only accepted requests reveal account handles. */
  contacts?: { id: string; listingId:string; title:string; incoming:boolean; alias:string; bio:string; status:"pending"|"accepted"|"declined"; handle?: string }[];
}
type CircleMutation = {circleId: string; confirmed: true};
export type CircleHubAction =
  | {kind:"discover"; query?:string; city?:string; template?:CircleTemplate}
  | {kind:"view";circleId:string}
  | {kind:"suggest";circleId:string;text:string;useModel?:boolean;confirmed?:true}
  | {kind:"create";name:string;description:string;policy:CirclePolicy;confirmed:true}
  | (CircleMutation & {kind:"configure"; name:string;description:string;policy:CirclePolicy;version:number})
  | (CircleMutation & {kind:"join"|"leave"|"acceptTransfer"|"cancelTransfer"|"archive"})
  | (CircleMutation & {kind:"approve"|"reject"|"invite"|"revokeInvite"|"promote"|"demote"|"mute"|"unmute"|"remove"|"restore"|"transfer";handle:string})
  | (CircleMutation & {kind:"profile";profile:CircleProfile})
  | (CircleMutation & {kind:"publish";draft:CircleDraft;version?:number})
  | (CircleMutation & {kind:"close"|"hide"|"release"|"pin"|"feature"|"dismiss"|"contact";listingId:string})
  | (CircleMutation & {kind:"report";listingId:string;reason:string})
  | (CircleMutation & {kind:"acceptContact"|"declineContact";contactId:string});
