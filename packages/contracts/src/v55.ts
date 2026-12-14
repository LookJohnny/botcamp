import type { V55DiscoveryView, V55IntentInput } from "./v55-discovery.js";

export type V55Provider = "codex" | "claude" | "local";
export type V55Phase = "invited" | "chat" | "proposal" | "planning" | "writing" | "merging" | "reviewing" | "review" | "delivered" | "stopped";
export type V55Side = "host" | "guest";
/** A gateway can opt in to one on-host model. Each owner confirms these ceilings. */
export interface V55ManagedBudget {
  model: string;
  configId: string;
  maxCalls: number;
  maxOutputTokens: number;
  maxInputChars: number;
}
export type V55ProjectTarget =
  | { botId: string; deviceId: string; provider: V55Provider }
  | { provider: "manual"; botId?: never; deviceId?: never }
  | { provider: "managed"; budget: V55ManagedBudget; botId?: never; deviceId?: never };

export interface V55ManualStep {
  id: string;
  step: "plan" | "draftA" | "draftB" | "merge" | "review";
  prompt: string;
  maxChars: number;
}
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
  /** Advisory checks only. The owners decide whether the final version can be accepted. */
  cautions?: string[];
  contributions: { from: "青禾" | "海星"; text: string; hash: string; receipt: string; method?: "manual" | "managed" }[];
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
  myGrant: (V55ProjectTarget & { expiresAt: string }) | null;
  /** Only the owner of this exact step may view its inputs or return text. */
  manualStep?: V55ManualStep;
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
  managedBudget?: Record<V55Side, V55ManagedBudget>;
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
  | { kind: "grant"; projectId: string; round: number; provider: "manual"; confirmed: true }
  | { kind: "grant"; projectId: string; round: number; provider: "managed"; budget: V55ManagedBudget; confirmed: true }
  | { kind: "submit-step"; projectId: string; round: number; stepId: string; text: string; confirmed: true }
  | { kind: "stop"; projectId: string; round: number }
  | { kind: "approve" | "revise"; projectId: string; round: number; hash: string };

export type V55RoomLink = Pick<V55Project, "id" | "circleId" | "phase" | "updatedAt" | "title" | "peerName"> & {
  needsAction: boolean;
  round?: number;
};

/** Compare literal public-facing details against the agreed goal, never a model's draft.
 * The same local check runs before a mobile return and on the final stored revision. */
export function projectCautions(goal: string, output: string): string[] {
  const warnings: string[] = [];
  const references = (s: string) => s.normalize("NFKC").match(
    /(?:https?:\/\/|www\.)[^\s，、。！？；<>「」"'),!;\]]+|\b[\w.+-]{1,64}@[\w.-]{1,253}\.[a-z]{2,}\b|\b[\w-]{1,63}\.(?:com|cn|org|net|io)\b|\b1[3-9]\d{9}\b/giu,
  )?.map(value => value.replace(/[,;.!?]+$/gu, "")) ?? [];
  const provided = new Set(references(goal));
  const found = references(output);
  if (found.some(value => !provided.has(value))) {
    warnings.push("正文出现共同目标未列出的网址或联系方式。请向对方核实，勿直接使用。");
  }
  if (found.some(value => !value.includes("@") && value.includes(".")) &&
      /(?:禁止|不许|不得|不要|不含|不加|严禁|不能|无需)[^。；，\n]{0,10}(?:网址|链接|URL)|\bno (?:links|urls)\b/iu.test(goal)) {
    warnings.push("共同目标要求避免链接，正文可能仍含网址，请检查后再决定。");
  }
  return warnings;
}
