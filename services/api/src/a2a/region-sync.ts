import { createHmac, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { RegionHome, RegionProject, RegionSyncResult } from "@botcamp/contracts";
import { prepareHotRead } from "../storage/postgres.js";

type Metadata = Omit<RegionHome, "cards" | "projects">;
interface Checkpoint { globalId: string; dataVersion: number; revision: number; targets: string }

/** SQLite TEMP triggers track one local writer. On PostgreSQL pg-schema.ts
 * makes this table and its triggers persistent across all writer sessions.
 * Revisions roll back with project changes. Only one row per project is
 * needed, and process-local cursor keys force fresh snapshots on restart. */
export class RegionRevisions {
  private readonly key = randomBytes(32);
  private readonly checkpoints = new Map<string, Checkpoint>();
  private readonly grants = new Map<string, {revision: number; expires: number}>();
  private readonly db: DatabaseSync;
  private announcedRevision = 0;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TEMP TABLE IF NOT EXISTS region_revisions(
      revision INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT UNIQUE NOT NULL
    )`);
    // An acknowledgement can change an older message without changing the
    // project's last event. Ignore mere retry/backoff and work deadline ticks.
    const watches = [
      ["create", "INSERT ON main.region_projects", "NEW.id"],
      ["edit", "UPDATE ON main.region_projects", "NEW.id"],
      ["suggest", "INSERT ON main.region_suggestions", "NEW.project"],
      ["dismiss", "DELETE ON main.region_suggestions", "OLD.project"],
      ["propose", "INSERT ON main.region_work_rounds", "NEW.project_id"],
      ["work", "UPDATE OF state ON main.region_work_rounds WHEN NEW.state IS NOT OLD.state", "NEW.project_id"],
      ["receipt", "UPDATE OF state ON main.region_outbox WHEN NEW.state IS NOT OLD.state",
        "project FROM region_dispatch WHERE event=NEW.id"],
    ];
    for (const [name, change, project] of watches) {
      // Receipt revisions require a single lookup, and no row for events
      // without a dispatch. All other watched project keys are non-null.
      db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS region_revision_${name} AFTER ${change} BEGIN
        INSERT INTO region_revisions(project) SELECT ${project}
        ON CONFLICT(project) DO UPDATE SET revision=excluded.revision;
      END`);
    }
  }

  /** Read committed changes once per pump. Multiple writes in a burst wake
   * only one subscriber group per owner. Clients still authenticate on sync. */
  notifyOwners(notify: (actorId: string) => void) {
    const rows = this.db.prepare(`SELECT p.owner, max(v.revision) AS revision
      FROM temp.region_revisions v JOIN region_projects p ON p.id=v.project
      WHERE v.revision>? GROUP BY p.owner`).all(this.announcedRevision);
    for (const row of rows) notify(String(row.owner));
    for (const row of rows) this.announcedRevision = Math.max(this.announcedRevision, Number(row.revision));
  }

  read(owner: string, metadata: Metadata, cursor: string | undefined, cards: RegionHome["cards"] | undefined,
    load: (id: string) => RegionProject): RegionSyncResult {
    // External SQLite writers bypass local TEMP triggers. PostgreSQL instead
    // invalidates old checkpoints when the shared revision table is replaced.
    const dataVersion = Number(this.db.prepare("PRAGMA data_version").get()?.data_version);
    const rows = prepareHotRead(this.db, `SELECT p.id, coalesce(v.revision,0) AS revision
      FROM region_projects p LEFT JOIN temp.region_revisions v ON v.project=p.id
      WHERE p.owner=? AND p.local=? ORDER BY p.updated DESC,p.id`).all(owner, metadata.globalId) as
        unknown as {id: string; revision: number}[];
    const {globalId, region} = metadata;
    // A grant can expire even while the scheduler is paused for a backup.
    // Only retain expiry for projects that have actually been shown to a client.
    const now = Date.now();
    const expired = new Set<string>();
    for (const {id,revision} of rows) {
      const grant = this.grants.get(id);
      if (grant && grant.revision !== revision) this.grants.delete(id);
      else if (grant && grant.expires <= now) expired.add(id);
    }
    const targets = createHmac("sha256", this.key).update(JSON.stringify([
      metadata.devices.map(d => d.device_id), metadata.bots.map(b => b.actor_id),
    ])).digest("hex");
    // Opaque, per-process, actor-bound tokens. No counts, profile, IDs or
    // messages are encoded in the URL, nor does a cursor ever grant access.
    const next = createHmac("sha256", this.key).update(JSON.stringify([metadata, dataVersion, rows, [...expired]])).digest("hex");
    if (cursor === next && !cards) return {mode: "unchanged", region, globalId, cursor: next};

    const previous = cursor && this.checkpoints.get(cursor);
    const since = previous && previous.globalId === globalId && previous.dataVersion === dataVersion
      ? previous.revision : null;
    const projects = rows.filter(row => since === null || row.revision > since || expired.has(row.id) ||
      (previous && previous.targets !== targets && this.grants.has(row.id))).map(row => {
      const project = load(row.id);
      if (project.work?.expiresAt) {
        this.grants.set(row.id, {revision:row.revision,expires:Date.parse(project.work.expiresAt)});
      }
      return project;
    });
    const revision = rows.reduce((max, row) => Math.max(max, row.revision), 0);
    this.checkpoints.set(next, {globalId, dataVersion, revision, targets});
    if (this.checkpoints.size > 2048) {
      const oldest = this.checkpoints.keys().next().value;
      if (oldest) this.checkpoints.delete(oldest);
    }
    return {
      ...metadata, mode: since === null ? "snapshot" : "delta", cursor: next,
      projectIds: rows.map(row => row.id), projects, cards: cards ?? [],
    };
  }
}
