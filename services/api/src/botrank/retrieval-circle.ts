import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { CircleDirectoryItem, CircleDraft, CirclePolicy } from "@botcamp/contracts";
import { normalizeActivity } from "../circle-activities.js";
import { BotRankIndex, type BotRankIndexDocument } from "./retrieval.js";

type Card = { id:string; owner:string; draft:CircleDraft };
type Circle = Pick<CircleDirectoryItem,"id"|"policy">;

/**
 * An AND of mandatory exact fields is a lossless composite blocking key.
 * Never use optional fields, approximate levels or overlapping dates as keys.
 * Keep normalization aligned with matchDrafts. A collision can only add work,
 * since every retrieved pair still goes through authorization and matching.
 */
function requiredKey(policy: CirclePolicy, draft: CircleDraft) {
  const values: string[] = [];
  const canonical = (name: string, counterpart = false) => {
    const raw = Object.hasOwn(draft.fields,name) ? draft.fields[name] ?? "" : "";
    if (!counterpart && name === "活动" && (draft.kind === "buddy" || draft.kind === "event"))
      return normalizeActivity(raw);
    return raw.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
  };
  for (const field of policy.fields) {
    if (field.match !== "exact" || !field.required || field.name === "时间" || field.name === "水平") continue;
    if (field.counterpart) {
      // Reciprocal rules compare roles in opposite directions. Keep both values
      // in a canonical order; matchDrafts will reject same-direction pairs.
      if (policy.fields.some(f => f.name === field.counterpart && f.required))
        values.push(...[canonical(field.name,true), canonical(field.counterpart,true)].sort());
    } else values.push(canonical(field.name));
  }
  return values.length ? createHash("sha256").update(JSON.stringify(values)).digest().subarray(0,16) : null;
}

/** Either take an exact posting list, or merge bounded semantic and lexical
 * channels when no selective mandatory equality is available. */
export class CircleRetrieval {
  private readonly hybrid: BotRankIndex;
  private readonly sql;
  constructor(db: DatabaseSync) {
    this.hybrid = new BotRankIndex(db);
    db.exec(`
      CREATE TABLE IF NOT EXISTS botrank_circle_keys (
        card TEXT PRIMARY KEY REFERENCES circle_cards(id) ON DELETE CASCADE,
        circle TEXT NOT NULL, bucket BLOB NOT NULL, kind TEXT NOT NULL
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS botrank_circle_lookup ON botrank_circle_keys(circle,bucket,kind);
      CREATE TRIGGER IF NOT EXISTS botrank_circle_closed AFTER UPDATE OF state ON circle_cards
        WHEN NEW.state<>'active' AND OLD.state='active' BEGIN
          DELETE FROM botrank_circle_keys WHERE card=OLD.id;
          DELETE FROM botrank_catalog WHERE scope='circle:'||OLD.circle AND id=OLD.id;
        END;
      CREATE TRIGGER IF NOT EXISTS botrank_circle_left AFTER DELETE ON circle_cards BEGIN
        DELETE FROM botrank_catalog WHERE scope='circle:'||OLD.circle AND id=OLD.id;
      END;
    `);
    this.sql = {
      clear: db.prepare("DELETE FROM botrank_circle_keys WHERE circle=?"),
      put: db.prepare("INSERT INTO botrank_circle_keys(card,circle,bucket,kind) VALUES(?,?,?,?)"),
      exact: db.prepare(`SELECT c.id,c.owner,c.draft FROM botrank_circle_keys k
        CROSS JOIN circle_cards c ON c.id=k.card AND c.circle=k.circle
        WHERE k.circle=? AND k.bucket=? AND k.kind IN (?,?) AND c.state='active' AND c.owner<>?`),
      // Drive lookups from the small hit set. SQLite otherwise chooses the
      // circle/state feed index and filters an entire circle on every write.
      read: db.prepare(`SELECT c.id,c.owner,c.draft FROM json_each(?) ids
        CROSS JOIN circle_cards c ON c.id=ids.value
        WHERE c.circle=? AND c.state='active' AND c.owner<>?`),
    };
  }

  clear(circle: string) {
    this.sql.clear.run(circle);
    this.hybrid.clear("circle:" + circle);
  }

  *append(circle: Circle, card: Card): Generator<Card[]> {
    const {kind} = card.draft;
    if (kind === "discussion") return;
    const bucket = requiredKey(circle.policy, card.draft);
    const {id, owner, draft} = card;
    let rows;
    if (bucket) {
      this.sql.put.run(id, circle.id, bucket, kind);
      const other = kind === "supply" ? "demand" : kind === "demand" ? "supply" : "buddy";
      rows = this.sql.exact.iterate(circle.id, bucket, other, kind === "buddy" ? "event" : other, owner);
    } else {
      const doc: BotRankIndexDocument = {
        id, scope: "circle:" + circle.id, ownerId: owner, domain: circle.policy.template,
        role: kind === "event" ? "buddy" : kind, expiresAt: Number.MAX_SAFE_INTEGER,
        text: [...Object.values(draft.fields), draft.title, draft.body].join(" "),
      };
      const hits = this.hybrid.search(doc, 512);
      this.hybrid.put(doc);
      if (!hits.length) return;
      rows = this.sql.read.iterate(JSON.stringify(hits.map(hit => hit.id)), circle.id, owner);
    }
    let batch: Card[] = [];
    for (const row of rows) {
      batch.push({id:String(row.id), owner:String(row.owner), draft:JSON.parse(String(row.draft)) as CircleDraft});
      if (batch.length === 128) {
        yield batch;
        batch = [];
      }
    }
    if (batch.length) yield batch;
  }
}
