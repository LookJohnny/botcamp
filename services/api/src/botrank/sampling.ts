import type { DatabaseSync } from "node:sqlite";
import { invalid } from "../circle-rules.js";
import { resolveMatch } from "./recommend.js";
import { access, atomic, decode, denied, digest, learning, stale, table, unavailable } from "./store.js";

type Progress = { sent: boolean; received: boolean; role: "supply" | "demand" };

/** Only authenticated principals may attest to their own side of one sample shipment.
 * The service validates human confirmation. Re-resolve both live intents, circle grants
 * and the parties to the actual negotiation before reading or changing the receipt. */
export function sampleProgress(
  db: DatabaseSync, owner: string, matchId: string, op: "sent" | "received" | "view", expectedScope?: string,
): Progress {
  if (!["sent", "received", "view"].includes(op)) invalid("请核对寄样操作。");
  return atomic(db, (): Progress => {
    const match = db.prepare(`SELECT m.scope,m.negotiation FROM br_matches m
      JOIN br_intents i ON i.id IN (m.a,m.b) AND i.scope=m.scope WHERE m.id=? AND i.owner=?`)
      .get(matchId, owner);
    if (!match || (expectedScope !== undefined && match.scope !== expectedScope)) unavailable();
    const scope = String(match.scope);
    const circle = scope.startsWith("circle:") ? scope.slice(7) : undefined;
    const grant = access(db, owner, circle, op !== "view");
    if (grant.scope !== scope) unavailable();
    const { mine, peer, decision } = resolveMatch(db, owner, grant, matchId);
    const me = decode(mine), other = decode(peer);
    const role = me.role;
    if (me.domain !== "trade" || other.domain !== "trade" ||
      !((role === "supply" && other.role === "demand") || (role === "demand" && other.role === "supply"))) {
      denied("仅限贸易供需双方核对寄样。");
    }
    if ((op === "sent" && role !== "supply") || (op === "received" && role !== "demand")) denied();
    if (!match.negotiation || !table(db, "botrank_negotiations")) stale("请先开始协商。");

    const negotiationId = String(match.negotiation);
    const session = db.prepare(`SELECT json_extract(session_json,'$.state') AS state,
        json_extract(session_json,'$.expiresAt') AS expires
      FROM botrank_negotiations WHERE match_id=? AND negotiation_id=?
        AND first_owner IN (?,?) AND second_owner IN (?,?)`)
      .get(matchId, negotiationId, owner, peer.owner, owner, peer.owner);
    if (!session) unavailable();

    const sender = role === "supply" ? owner : peer.owner;
    const receiver = role === "demand" ? owner : peer.owner;
    const prior = table(db, "br_samples") ? db.prepare(`SELECT * FROM br_samples WHERE match_id=?`).get(matchId) : undefined;
    if (prior && (prior.negotiation_id !== negotiationId || prior.sender !== sender ||
      (prior.receiver !== null && prior.receiver !== receiver))) unavailable();
    const progress = { sent: !!prior, received: !!prior?.receiver, role } satisfies Progress;
    if (op === "view" || progress[op]) return progress;

    const now = Date.now();
    if (decision.status !== "SATISFIED" || !(session.state === "confirmed" ||
      (session.state === "open" && Date.parse(String(session.expires)) > now))) {
      stale("仅在有效协商或已确认的合作中可以寄样。");
    }
    if (op === "sent") {
      db.exec(`CREATE TABLE IF NOT EXISTS br_samples(
        match_id TEXT PRIMARY KEY REFERENCES br_matches(id) ON DELETE CASCADE,
        negotiation_id TEXT NOT NULL UNIQUE REFERENCES botrank_negotiations(negotiation_id) ON DELETE CASCADE,
        sender TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE, sent_at INTEGER NOT NULL,
        receiver TEXT REFERENCES platform_actors(actor_id) ON DELETE CASCADE, received_at INTEGER, receipt TEXT UNIQUE,
        CHECK(sender<>receiver),
        CHECK((receiver IS NULL AND received_at IS NULL AND receipt IS NULL) OR
          (receiver IS NOT NULL AND received_at IS NOT NULL AND received_at>=sent_at AND receipt IS NOT NULL))
      )`);
      db.prepare("INSERT INTO br_samples(match_id,negotiation_id,sender,sent_at) VALUES(?,?,?,?)")
        .run(matchId, negotiationId, sender, now);
      return { sent: true, received: false, role };
    }

    if (!prior) stale("请等待供方确认已寄出样品。");
    if (Number(prior.sent_at) > now) stale("系统时间异常，请稍后重试。");
    const evidenceId = digest("sample-v1", scope, matchId, negotiationId, sender, String(prior.sent_at), receiver, String(now));
    const updated = db.prepare(`UPDATE br_samples SET receiver=?,received_at=?,receipt=?
      WHERE match_id=? AND negotiation_id=? AND sender=? AND receiver IS NULL`)
      .run(receiver, now, evidenceId, matchId, negotiationId, sender);
    if (updated.changes !== 1) stale();

    // This is a bilateral report. It neither proves delivery of the order nor qualifies
    // for a reputation update. Never invent an exposure for an unseen recommendation.
    const ledger = learning(db);
    for (const viewerId of [sender, receiver]) {
      ledger.outcome({ viewerId, scope, matchId, kind: "sampled", evidenceId, negotiationId,
        transactionId: negotiationId, source: "bilateral" });
    }
    return { sent: true, received: true, role };
  });
}
