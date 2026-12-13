import type { DatabaseSync } from "node:sqlite";
import type { RankEvent } from "@botcamp/contracts";
import {
  evaluateRanker, FEATURE_VERSION, pointwise, snapshot, temporalSplit, type Features, type RankSample,
} from "./learning-ranker.js";

interface Label { value: 0 | 1; weight: number; priority: number }

/** No implicit negative for an ignored result, delay, paid-but-open order or cancellation of unclear cause. */
function label(event: RankEvent, weak: boolean): Label | undefined {
  if (event.by === "human" || event.by === "agent") {
    if (!weak || !["mismatch", "useful", "completed"].includes(event.kind)) return;
    return { value: event.kind === "mismatch" ? 0 : 1, weight: event.by === "human" ? 0.35 : 0.1,
      priority: event.by === "human" ? 2 : 1 };
  }
  const weight = event.by === "platform" ? 1 : event.by === "bilateral" ? 0.8 : 0.6;
  switch (event.kind) {
    case "refunded": return { value: 0, priority: 6, weight };
    case "disputed": return { value: 0, priority: 5, weight: weight * 0.5 };
    case "delivered": case "repeated": return { value: 1, priority: 4, weight };
  }
}

export interface TrainingOptions {
  scope: string;
  version: string;
  trainEnd: number;
  validationEnd: number;
  testEnd: number;
  horizon: number;
  allowWeak?: boolean;
}

/** Operates on a read-only, operator-authorized local snapshot. Unconsented and revoked sessions
 * are excluded by construction. No identifier from the query survives in a model artifact. */
export function collectSamples(db: DatabaseSync, options: TrainingOptions): RankSample[] {
  const rows = db.prepare(`SELECT r.id,r.request_id,r.viewer,r.intent,r.features,r.position,r.propensity,r.exposed,
      e.id AS event_id,e.kind,e.source,e.at
    FROM botrank_recommendations r
    JOIN botrank_consent c ON c.scope=r.scope AND c.viewer=r.viewer AND c.session=r.session
    JOIN botrank_events e ON e.recommendation=r.id
    WHERE r.scope=? AND r.feature_schema=? AND r.exposed<=? AND e.at>=r.exposed AND e.at<r.exposed+?
    ORDER BY r.exposed,r.id,e.at,e.rowid`).iterate(options.scope, FEATURE_VERSION,
    options.testEnd - options.horizon, options.horizon);
  const result: RankSample[] = [];
  let id = "";
  let priority = 0;
  for (const row of rows) {
    const event: RankEvent = {
      eventId: String(row.event_id), at: Number(row.at), by: row.source as RankEvent["by"], kind: row.kind as RankEvent["kind"],
    };
    const target = label(event, options.allowWeak === true);
    if (!target) continue;
    if (row.id === id && target.priority < priority) continue;
    if (row.id === id) result.pop();
    id = String(row.id);
    priority = target.priority;
    result.push({
      query: JSON.stringify([row.viewer, row.intent, row.request_id]), scope: options.scope,
      features: snapshot(JSON.parse(String(row.features)) as Features),
      position: Number(row.position), propensity: Number(row.propensity), exposedAt: Number(row.exposed),
      labelAt: event.at, weight: target.weight, label: target.value,
    });
  }
  return result;
}

export function trainFromSnapshot(db: DatabaseSync, options: TrainingOptions) {
  const { scope, version, trainEnd, validationEnd, testEnd, horizon } = options;
  if (testEnd > Date.now()) throw new RangeError("Do not train on immature future windows");
  const samples = collectSamples(db, options);
  const { train, validation, test, excluded } = temporalSplit(samples, trainEnd, validationEnd, testEnd, horizon);
  for (const holdout of [validation, test]) {
    if (holdout.length < 4 || !holdout.some(row => row.label === 1) || !holdout.some(row => row.label === 0)) {
      throw new RangeError("Both temporal holdouts need 4+ labels with both classes. Stay on the rules baseline.");
    }
  }
  const model = pointwise.train(train, version);
  const measure = (rows: RankSample[]) => ({
    rules: evaluateRanker(rows, f => f.base ?? 0.5),
    learned: evaluateRanker(rows, f => pointwise.predict(model, f)),
    servingBlend: evaluateRanker(rows, f => 0.8 * (f.base ?? 0.5) + 0.2 * pointwise.predict(model, f)),
  });
  return { model, report: {
    scope, version, trainEnd, validationEnd, testEnd, horizon, allowWeak: options.allowWeak === true,
    excluded, training: measure(train), validation: measure(validation), test: measure(test),
  } };
}
