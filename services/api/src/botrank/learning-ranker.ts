import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { objectStore, sha256 } from "../storage/s3-objects.js";

export const FEATURE_VERSION = "botrank-v2.1";
export const RULES = "botrank-rules-2";
export type Features = Readonly<Record<string, number>>;

export interface RankSample {
  /** Ranking request or query id, used to calculate per-query ranking metrics. */
  query: string;
  scope: string;
  exposedAt: number;
  labelAt: number;
  features: Features;
  label: 0 | 1;
  /** Logged assignment probability, distinct from position examination. */
  propensity: number;
  position: number;
  weight: number;
}

export interface RankerAdapter<Artifact> {
  train(samples: readonly RankSample[], version: string): Artifact;
  predict(model: Artifact, features: Features): number;
}

export interface PointwiseModel {
  kind: "logistic";
  featureVersion: typeof FEATURE_VERSION;
  version: string;
  scope: string;
  fields: string[];
  weights: number[];
  intercept: number;
  trainedThrough: number;
  examples: number;
}

export type ModelMode = "rules" | "shadow" | "ab" | "live";
export interface ModelConfig {
  model?: PointwiseModel;
  mode: ModelMode;
  percent?: number;
  exploration?: number;
}

export function hashFraction(parts: string[]): number {
  return createHash("sha256").update(JSON.stringify(parts)).digest().readUInt32BE() / 0x100000000;
}

const validKey = (key: string) => /^[a-zA-Z][\w.-]{0,47}$/.test(key)
  && key !== "constructor" && key !== "prototype";
const bounded = (n: number) => Math.min(1, Math.max(0, n));
export function snapshot(features: Features): Record<string, number> {
  const values = Object.entries(features);
  if (values.length > 64 || values.some(([k, v]) => !validKey(k) || !Number.isFinite(v))) {
    throw new TypeError("Invalid numeric ranking features");
  }
  return Object.fromEntries(values.map(([key, value]) => [key, bounded(value)]));
}

function vector(fields: readonly string[], features: Features): number[] {
  return fields.map(key => Object.hasOwn(features, key) ? bounded(features[key] ?? 0) : 0);
}

function sigmoid(weights: readonly number[], x: number[], intercept: number): number {
  let s = intercept;
  for (let i = 0; i < weights.length; i++) s += (weights[i] ?? 0) * (x[i] ?? 0);
  return 1 / (1 + Math.exp(-Math.max(-35, Math.min(35, s))));
}

function sampleWeight(sample: RankSample): number {
  if (!(sample.propensity > 0 && sample.propensity <= 1 && sample.position >= 1
    && sample.weight > 0 && sample.weight <= 1)) throw new RangeError("Invalid sample weight");
  // Clipped IPS for logged exploration. The logarithmic examination prior is a heuristic,
  // not a claim to have recovered unobserved relevance.
  return sample.weight * Math.min(8, Math.log2(1 + sample.position) / sample.propensity);
}

export const pointwise: RankerAdapter<PointwiseModel> = {
  train(samples, version) {
    const first = samples[0];
    if (!first || samples.length < 20 || !samples.some(x => x.label === 1) || !samples.some(x => x.label === 0)
      || samples.some(x => x.scope !== first.scope)) throw new RangeError("Need both classes and 20+ labeled events in one scope");
    const keys = new Set<string>();
    let trainedThrough = 0;
    for (const row of samples) {
      for (const key of Object.keys(snapshot(row.features))) keys.add(key);
      trainedThrough = Math.max(trainedThrough, row.labelAt);
    }
    const fields = [...keys].sort();
    const weights = fields.map(() => 0);
    let intercept = 0;
    const data = samples.map(sample => ({
      x: vector(fields, sample.features), y: sample.label, weight: sampleWeight(sample),
    }));
    const mass = data.reduce((sum, row) => sum + row.weight, 0);
    for (let epoch = 0; epoch < 160; epoch++) {
      const gradient = fields.map(() => 0);
      let bias = 0;
      for (const row of data) {
        const error = row.weight * (sigmoid(weights, row.x, intercept) - row.y);
        bias += error;
        row.x.forEach((value, index) => { gradient[index] = (gradient[index] ?? 0) + value * error; });
      }
      const rate = 0.8 / Math.sqrt(1 + epoch / 32);
      intercept -= rate * bias / mass;
      weights.forEach((w, i) => { weights[i] = w - rate * ((gradient[i] ?? 0) / mass + 0.015 * w); });
    }
    return validateModel({
      kind: "logistic", featureVersion: FEATURE_VERSION, scope: first.scope,
      version, fields, weights, intercept, trainedThrough, examples: data.length,
    });
  },
  predict(model, features) {
    return sigmoid(model.weights, vector(model.fields, features), model.intercept);
  },
};

export function validateModel(raw: unknown): PointwiseModel {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new TypeError("Invalid model object");
  const m = raw as PointwiseModel;
  if (m.kind !== "logistic" || m.featureVersion !== FEATURE_VERSION ||
    !Array.isArray(m.fields) || m.fields.length < 1 || m.fields.length > 64 ||
    !m.fields.every(key => typeof key === "string" && validKey(key)) ||
    new Set(m.fields).size !== m.fields.length || !Array.isArray(m.weights) || m.fields.length !== m.weights.length ||
    ![...m.weights, m.intercept].every(n => Number.isFinite(n) && Math.abs(n) <= 100) ||
    typeof m.scope !== "string" || m.scope.length > 512 ||
    !Number.isSafeInteger(m.trainedThrough) || m.trainedThrough < 0 ||
    !Number.isSafeInteger(m.examples) || m.examples < 20 ||
    typeof m.version !== "string" || !/^[A-Za-z0-9_.-]{1,80}$/.test(m.version) || m.version === RULES) {
    throw new TypeError("Invalid model or incompatible ranking feature schema");
  }
  return m;
}

/** Only the local operator can select an artifact. Parsing a model never loads executable code. */
export function readModelConfig(env = process.env): ModelConfig {
  const mode = env["BOTRANK_MODEL_MODE"];
  const exploration = Number(env["BOTRANK_EXPLORE_PROBABILITY"] ?? 0);
  const rules: ModelConfig = { mode: "rules", exploration: mode === "shadow" ? 0 : exploration };
  if (mode !== "shadow" && mode !== "ab" && mode !== "live") return rules;
  const file = env["BOTRANK_MODEL_FILE"];
  const pin = env["BOTRANK_MODEL_SHA256"];
  if ((!file && !pin) || (pin !== undefined && !/^[a-f0-9]{64}$/.test(pin))) return rules;
  try {
    let bytes: Buffer | undefined;
    if (file) {
      try {
        const info = statSync(file);
        if (info.isFile() && info.size <= 65_536) {
          const local = readFileSync(file);
          if (local.length <= 65_536 && (!pin || sha256(local) === pin)) bytes = local;
        }
      } catch { /* A pinned object may still be available to this replica. */ }
    }
    if (!bytes && pin) bytes = objectStore(env)?.getSync({ kind: "model", sha256: pin });
    if (!bytes) return rules;
    const model = validateModel(JSON.parse(bytes.toString("utf8")));
    const percent = Number(env["BOTRANK_MODEL_PERCENT"] ?? 10);
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) return rules;
    return { mode, model, percent, exploration };
  } catch {
    return rules;
  }
}

export interface RankDecision {
  score: number;
  /** Unblended rule score if the source adjusted the base feature before model inference. */
  ruleScore?: number;
  modelVersion: string;
  shadowScore?: number;
  shadowVersion?: string;
  cohort?: "control" | "treatment" | "shadow";
}

export function decide(config: ModelConfig, viewerId: string, scope: string, base: number, features: Features): RankDecision {
  const rules = { score: bounded(base), modelVersion: RULES };
  const model = config.model;
  if (!model || config.mode === "rules" || model.scope !== scope) return rules;
  const score = 0.8 * rules.score + 0.2 * pointwise.predict(model, { ...features, base: rules.score });
  if (!Number.isFinite(score)) return rules;
  if (config.mode === "shadow") return { ...rules, cohort: "shadow", shadowScore: score, shadowVersion: model.version };
  if (config.mode === "ab" && hashFraction([viewerId, scope, model.version]) * 100 >= (config.percent ?? 10)) {
    return { ...rules, cohort: "control", shadowVersion: model.version };
  }
  return { score, modelVersion: model.version, cohort: "treatment" };
}

/** A complete maturity window must fit inside the same temporal partition as the impression.
 * Rows crossing a boundary are embargoed, even when the user clicked immediately. */
export function temporalSplit(rows: readonly RankSample[], trainEnd: number, validationEnd: number, testEnd: number,
  horizon: number) {
  if (!(trainEnd < validationEnd && validationEnd < testEnd && horizon > 0 && Number.isFinite(testEnd))) {
    throw new RangeError("Expected ordered cutoffs and a positive outcome window");
  }
  const train: RankSample[] = [], validation: RankSample[] = [], test: RankSample[] = [];
  for (const row of rows) {
    if (row.labelAt < row.exposedAt || row.labelAt >= row.exposedAt + horizon) continue;
    const [limit, target] = row.exposedAt < trainEnd ? [trainEnd, train] as const :
      row.exposedAt < validationEnd ? [validationEnd, validation] as const : [testEnd, test] as const;
    if (row.exposedAt + horizon <= limit) target.push(row);
  }
  return { train, validation, test, excluded: rows.length - train.length - validation.length - test.length };
}

export function evaluateRanker(rows: readonly RankSample[], score: (features: Features) => number, k = 5) {
  if (!Number.isInteger(k) || k < 1) throw new RangeError("Invalid cutoff");
  const queries = new Map<string, RankSample[]>();
  let loss = 0;
  let mass = 0;
  for (const row of rows) {
    const group = queries.get(row.query) ?? [];
    group.push(row);
    queries.set(row.query, group);
    const p = Math.max(1e-9, Math.min(1 - 1e-9, score(row.features)));
    const w = sampleWeight(row);
    loss -= w * Math.log(row.label ? p : 1 - p);
    mass += w;
  }
  let count = 0, precision = 0, recall = 0, ndcg = 0, mrr = 0;
  for (const group of queries.values()) {
    const positive = group.filter(row => row.label === 1).length;
    if (!positive || positive === group.length) continue;
    const ranked = group.sort((a, b) => score(b.features) - score(a.features) || a.position - b.position);
    const top = ranked.slice(0, k);
    const hits = top.filter(row => row.label === 1).length;
    const dcg = top.reduce((s, row, i) => s + row.label / Math.log2(i + 2), 0);
    const best = top.reduce((s, _, i) => s + (i < positive ? 1 / Math.log2(i + 2) : 0), 0);
    precision += hits / top.length;
    recall += hits / positive;
    ndcg += dcg / best;
    mrr += 1 / (1 + ranked.findIndex(row => row.label === 1));
    count++;
  }
  return { labels: rows.length, queries: count, k, logLoss: mass ? loss / mass : null,
    precision: count ? precision / count : null, recall: count ? recall / count : null,
    ndcg: count ? ndcg / count : null, mrr: count ? mrr / count : null };
}
