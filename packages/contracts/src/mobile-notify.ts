/** The browser endpoint is a private capability. Never echo it to a client or tool. */
export type MobileNotifyAction =
  | { kind: "status" }
  | { kind: "subscribe"; actorId: string; endpoint: string; applicationKey: string; confirmed: true }
  | { kind: "unsubscribe" | "unsubscribe-all"; actorId: string; confirmed: true };

export interface MobileNotifyView {
  actorId: string;
  /** null unless the site operator has explicitly enabled Web Push. */
  publicKey: string | null;
  /** SHA-256 of this browser session's endpoint, used to detect browser-side resets. */
  subscriptionId: string | null;
  subscriptions: number;
  pendingCount: number;
}
