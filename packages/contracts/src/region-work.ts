/** Both parties bind decisions to the round shown in their own UI or CLI.
 * A host proposes against the previous round (0 when starting a project). */
export type RegionWorkAction = { projectId: string; round: number } & (
  | { kind: "propose"; goal: string }
  | { kind: "grant"; botId: string; deviceId: string }
  | { kind: "share" | "approve"; hash: string }
  | { kind: "stop" }
);

export interface RegionWorkView {
  round: number;
  goal: string;
  phase: "proposal" | "running" | "preview" | "waiting" | "review" | "delivered" | "stopped";
  myGranted: boolean;
  peerGranted: boolean;
  myShared: boolean;
  peerShared: boolean;
  myApproved: boolean;
  peerApproved: boolean;
  expiresAt: string | null;
  /** Local-only preview for the human owner. Never send this field to the peer or a delegated tool. */
  draft: { text: string; hash: string } | null;
  /** Deterministically rendered joint document, available after both owners explicitly share. */
  artifact: { text: string; hash: string } | null;
  reason: string | null;
}
