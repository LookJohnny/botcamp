import type { DatabaseSync } from "node:sqlite";
import type { RankEvidence, RankOutcome, RankReference } from "@botcamp/contracts";
import { canUsePlazaRecommendation, plazaMatchId } from "./plaza.js";
import { blocked, digest, learning } from "./store.js";

type Source = "screening" | "intake" | "a2a";
type BusinessEvent = "quoted" | "paid" | "confirmed" | "refunded" | "disputed" | "delivered";

const scope = "members";
function reference(source: Source, id: string, viewer: string) {
  const candidateId = source + ":" + id;
  const matchId = "brc_" + digest(viewer, candidateId);
  return { candidateId, matchId };
}

/** Check ownership again when a historical trace is requested. No session text,
 * contact data, owner-only rule, private amount or order total is copied. */
export function canUseCommerceRecommendation(db: DatabaseSync, viewer: string, candidateId: string): boolean {
  const [source, id, extra] = candidateId.split(":");
  if (!id || extra !== undefined) return false;
  if (source === "intake") return !!db.prepare(`SELECT 1 FROM public_intake_sessions
    WHERE intake_session_id=? AND host_actor_id=? AND is_sample=0`).get(id, viewer);
  const row = source === "screening"
    ? db.prepare("SELECT applicant_actor_id AS peer FROM screening_sessions WHERE session_id=? AND host_actor_id=?").get(id, viewer)
    : source === "a2a" ? db.prepare(`SELECT CASE WHEN delegate_owner_actor_id=? THEN gatekeeper_owner_actor_id
        ELSE delegate_owner_actor_id END AS peer FROM a2a_negotiation_sessions
        WHERE session_id=? AND ? IN (delegate_owner_actor_id,gatekeeper_owner_actor_id)`).get(viewer, id, viewer) : undefined;
  return !!row && !!row.peer && row.peer !== viewer && !blocked(db, viewer, String(row.peer), scope);
}

/** A recommendation is a concrete inbox item or a real bilateral conclusion
 * card. Re-fetching the same revision does not create another exposure. */
function expose(db: DatabaseSync, viewerId: string, peerId: string, source: Source, id: string,
  revision: string, position: number, matched: boolean, matchScore: number | null): RankReference {
  const { candidateId, matchId } = reference(source, id, viewerId);
  const recommendationId = learning(db).recordRecommendation({
    viewerId, peerId, scope, domain: "commerce", task: source, matchId, candidateId, position,
    intentId: "bri_" + digest(source, viewerId, id), requestId: digest(source, viewerId, id, revision),
    modelVersion: source === "a2a" ? "a2a-public-offers-2" : "inquiry-triage-1",
    features: { matched: Number(matched), ...(matchScore !== null ? { qualification: matchScore / 100 } : {}) },
    reason: source === "a2a" ? "双方助手已提交待核对的公开方案" :
      matched ? "询盘初筛通过，请本人核对后再决定是否报价" : "询盘还需核对关键条件",
    ...(source === "a2a" ? { negotiationId: id } : {}),
  });
  return { matchId, recommendationId };
}

interface InboxItem {
  status: string; match_score: number | null; updated_at: string;
  intake_session_id?: string; is_sample?: boolean; host_action_status?: string;
}
export function inquiryRecommendation(db: DatabaseSync, owner: string, item: InboxItem, position: number,
  screening?: { session_id: string; applicant_actor_id: string; host_actor_id: string }) {
  if (item.is_sample || item.host_action_status === "archived" ||
    !["matched", "borderline", "collecting"].includes(item.status)) return {};
  if (screening && (screening.host_actor_id !== owner || screening.applicant_actor_id === owner ||
    blocked(db, owner, screening.applicant_actor_id, scope))) return {};
  const id = screening?.session_id ?? item.intake_session_id;
  if (!id) return {};
  // A public-link guest is unique to this one inquiry. Never infer a stable
  // identity from a pasted name, address, bearer token, phone number or company.
  const peer = screening?.applicant_actor_id ?? "guest_" + digest(owner, id);
  return { botrank: expose(db, owner, peer, screening ? "screening" : "intake", id,
    item.updated_at, position, item.status === "matched", item.match_score) };
}

interface Link {
  source: Source;
  id: string;
  seller: string;
  buyer?: string;
  post?: string;
  created: string;
}

interface Receipt {
  kind: RankOutcome;
  evidenceId: string;
  source: RankEvidence;
  transactionId: string;
}

/** Associate only an existing, still-visible impression. Newer impressions
 * cannot retrospectively acquire a conversion from an older conversation. */
function attribute(db: DatabaseSync, link: Link, event: Receipt) {
  const { seller, buyer, source, post, id } = link;
  if (buyer && (buyer === seller || blocked(db, buyer, seller, scope))) return;
  const ledger = learning(db);
  const emit = (viewerId: string, matchId: string, peerId: string, before?: number) => {
    const row = db.prepare(`SELECT peer,exposed,expires FROM botrank_recommendations
      WHERE viewer=? AND scope=? AND match_id=? ORDER BY exposed DESC,rowid DESC LIMIT 1`)
      .get(viewerId, scope, matchId);
    if (!row || row.peer !== peerId || Number(row.expires) <= Date.now()) return;
    if (before !== undefined &&
      (Number(row.exposed) > before || before - Number(row.exposed) > 30 * 86400_000)) return;
    ledger.outcome({
      ...event, viewerId, scope, matchId,
      evidenceId: digest(matchId, event.evidenceId),
      ...(source === "a2a" ? { negotiationId: id } : {}),
    });
  };
  // A seller's delivery, refund or dispute must not change the buyer's
  // fulfillment reputation. Do not infer a guest's lifetime credit either.
  if (!["delivered", "refunded", "disputed"].includes(event.kind)) {
    emit(seller, reference(source, id, seller).matchId, buyer ?? "guest_" + digest(seller, id));
  }
  if (!buyer) return;
  if (source === "a2a") emit(buyer, reference(source, id, buyer).matchId, seller);
  if (post && canUsePlazaRecommendation(db, buyer, post)) {
    emit(buyer, plazaMatchId(buyer, post), seller, Date.parse(link.created));
  }
}

export interface CommerceSession {
  session_id: string; delegate_owner_actor_id: string; gatekeeper_owner_actor_id: string;
  created_at: string; source_post_id: string | null; terminal_outcome: string | null;
}
function fromSession(row: CommerceSession): Link {
  return { source: "a2a", id: row.session_id, buyer: row.delegate_owner_actor_id,
    seller: row.gatekeeper_owner_actor_id, created: row.created_at,
    ...(row.source_post_id ? { post: row.source_post_id } : {}) };
}

export function negotiationRecommendation(db: DatabaseSync, row: CommerceSession, viewer: string, position: number) {
  const seller = row.gatekeeper_owner_actor_id, buyer = row.delegate_owner_actor_id;
  if (row.terminal_outcome !== "matched" || seller === buyer ||
    (viewer !== seller && viewer !== buyer) || blocked(db, seller, buyer, scope)) return {};
  return { botrank: expose(db, viewer, viewer === buyer ? seller : buyer,
    "a2a", row.session_id, row.created_at, position, true, null) };
}

export function negotiationEvent(db: DatabaseSync, row: CommerceSession, kind: "negotiating" | "confirmed" | "cancelled") {
  attribute(db, fromSession(row), {
    kind, evidenceId: row.session_id, transactionId: row.session_id,
    source: kind === "confirmed" ? "bilateral" : "platform",
  });
}

function fromTask(db: DatabaseSync, task: string): Link | undefined {
  const quote = db.prepare(`SELECT host_actor_id,source_screening_session_id AS screening,source_intake_session_id AS intake
    FROM task_commercial_compilations WHERE task_id=? AND is_sample=0`).get(task);
  if (!quote) return;
  const seller = String(quote.host_actor_id);
  if (quote.screening) {
    const row = db.prepare(`SELECT applicant_actor_id,source_post_id,created_at FROM screening_sessions
      WHERE session_id=? AND host_actor_id=?`).get(quote.screening, seller);
    if (row) return { source: "screening", id: String(quote.screening), seller,
      buyer: String(row.applicant_actor_id), created: String(row.created_at),
      ...(row.source_post_id ? { post: String(row.source_post_id) } : {}) };
    return;
  }
  if (quote.intake) {
    const row = db.prepare(`SELECT created_at FROM public_intake_sessions
      WHERE intake_session_id=? AND host_actor_id=? AND is_sample=0`).get(quote.intake, seller);
    if (row) return { source: "intake", id: String(quote.intake), seller, created: String(row.created_at) };
    return;
  }
  const session = db.prepare(`SELECT n.* FROM a2a_owner_conclusion_cards c
    JOIN a2a_negotiation_sessions n ON n.session_id=c.session_id
    WHERE c.side='gatekeeper' AND c.linked_deal_task_id=? AND n.gatekeeper_owner_actor_id=?
      AND (SELECT COUNT(*) FROM a2a_owner_conclusion_cards o WHERE o.session_id=n.session_id AND o.decision='accepted')=2`)
    .get(task, seller) as unknown as CommerceSession | undefined;
  return session ? fromSession(session) : undefined;
}

/** A public signature is evidence that the bearer of the link agreed, not
 * verification of their legal identity. Signed settlement receipts, not a
 * manual 'paid' toggle or a guest-uploaded payment reference, establish payment. */
export function commercialEvent(db: DatabaseSync, taskId: string, kind: BusinessEvent, receipt: string) {
  const link = fromTask(db, taskId);
  if (!link) return;
  if (kind !== "delivered") {
    attribute(db, link, { kind, transactionId: taskId, evidenceId: digest(taskId, receipt),
      source: kind === "quoted" ? "platform" : "external" });
  }
  if ((kind === "delivered" || kind === "paid") && link.buyer) {
    const open = db.prepare(`SELECT COUNT(*) AS n,SUM(CASE WHEN
      m.delivery_status='client_accepted' AND m.client_acceptance_receipt_code IS NOT NULL AND
      (m.amount_minor=0 OR (m.payment_status='paid_verified' AND EXISTS(
        SELECT 1 FROM a2a_settlement_receipts r WHERE r.task_id=m.task_id AND r.milestone_id=m.milestone_id
        AND r.status='settled' AND r.amount_minor>=m.amount_minor AND r.currency=m.currency
      ))) THEN 1 ELSE 0 END) AS accepted
      FROM commercial_deal_milestones m WHERE m.task_id=?`).get(taskId);
    if (open && Number(open.n) > 0 && open.n === open.accepted) {
      attribute(db, link, { kind: "delivered", transactionId: taskId, evidenceId: digest(taskId, "accepted-all"),
        source: "external" });
    }
  }
}
