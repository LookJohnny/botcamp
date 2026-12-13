import type { RankPosterior, RankSource } from "@botcamp/contracts";

export const DAY = 86_400_000;
export const evidenceWeight: Record<RankSource, number> = {
  human: 0, agent: 0, bilateral: 0.8, external: 0.6, platform: 1,
};

// Lanczos approximation for positive parameters >= 1.
function logGamma(z: number): number {
  const c = [676.5203681218851, -1259.1392167224028, 771.3234287776531,
    -176.6150291621406, 12.507343278686905, -0.13857109526572012,
    9.984369578019572e-6, 1.5056327351493116e-7];
  let sum = 0.99999999999980993;
  for (const [i, coefficient] of c.entries()) sum += coefficient / (z + i);
  const t = z + 6.5;
  return 0.9189385332046727 + (z - 0.5) * Math.log(t) - t + Math.log(sum);
}

// Continued fraction of the incomplete beta, evaluated with modified Lentz.
function fraction(x: number, a: number, b: number): number {
  const nonzero = (n: number) => Math.abs(n) < 1e-300 ? 1e-300 : n;
  let c = 1;
  let d = 1 / nonzero(1 - (a + b) * x / (a + 1));
  let value = d;
  for (let m = 1; m <= 256; m++) {
    const h = a + 2 * m;
    const even = m * (b - m) * x / ((h - 1) * h);
    const odd = -(a + m) * (a + b + m) * x / (h * (h + 1));
    c = nonzero(1 + even / c);
    d = 1 / nonzero(1 + even * d);
    value *= c * d;
    c = nonzero(1 + odd / c);
    d = 1 / nonzero(1 + odd * d);
    value *= c * d;
    if (Math.abs(c * d - 1) < 1e-13) break;
  }
  return value;
}

function quantile(a: number, b: number, p: number, logScale: number): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 46; i++) {
    const x = (lo + hi) / 2;
    const scale = Math.exp(logScale + a * Math.log(x) + b * Math.log1p(-x));
    const cdf = x < (a + 1) / (a + b + 2)
      ? scale * fraction(x, a, b) / a
      : 1 - scale * fraction(1 - x, b, a) / b;
    if (cdf < p) lo = x;
    else hi = x;
  }
  return (lo + hi) / 2;
}

/** Fractional evidence mass is allowed. Unweighted observations give ordinary Beta-Binomial updating. */
export function betaPosterior(
  successes: number, failures: number, samples = successes + failures,
  prior: readonly [number, number] = [2, 2],
): RankPosterior {
  if (![successes, failures, samples, ...prior].every(x => Number.isFinite(x) && x >= 0)
      || prior[0] < 1 || prior[1] < 1) throw new RangeError("Invalid reputation parameters");
  const alpha = prior[0] + successes;
  const beta = prior[1] + failures;
  const total = alpha + beta;
  const logScale = logGamma(total) - logGamma(alpha) - logGamma(beta);
  return {
    alpha, beta, samples, effectiveSamples: successes + failures,
    mean: alpha / total, variance: alpha * beta / (total * total * (total + 1)),
    interval: [quantile(alpha, beta, 0.025, logScale), quantile(alpha, beta, 0.975, logScale)],
  };
}

export interface ReputationEvidence {
  counterparty: string;
  transaction: string;
  source: RankSource;
  success: boolean;
  at: number;
  confidence?: number;
}

/** The store supplies rows for exactly one (scope, subject type, subject, domain, task, dimension).
 * A transaction is counted once. Newest independent evidence gets full weight. A coordinated pair
 * cannot contribute more than four effective observations, even with unlimited repeats. */
export function reputationPosterior(
  inputs: readonly ReputationEvidence[], now: number, halfLifeDays = 180,
): RankPosterior {
  if (!(halfLifeDays > 0)) throw new RangeError("Invalid half-life");
  const transactions = new Map<string, ReputationEvidence>();
  for (const row of inputs) {
    if (!Number.isFinite(row.at) || row.at > now || !evidenceWeight[row.source]) continue;
    const old = transactions.get(row.transaction);
    if (!old || evidenceWeight[row.source] > evidenceWeight[old.source] ||
      (row.source === old.source && (row.at > old.at || (row.at === old.at && !row.success)))) {
      transactions.set(row.transaction, row);
    }
  }
  const observations = [...transactions.values()].sort((a, b) =>
    b.at - a.at || Number(a.success) - Number(b.success) || a.transaction.localeCompare(b.transaction));
  const repeats = new Map<string, number>();
  let successes = 0;
  let failures = 0;
  let samples = 0;
  for (const row of observations) {
    const confidence = row.confidence ?? 1;
    if (!Number.isFinite(confidence) || confidence <= 0 || confidence > 1) continue;
    const count = repeats.get(row.counterparty) ?? 0;
    const value = evidenceWeight[row.source] * confidence * 0.75 ** count
      * 2 ** (-(now - row.at) / (halfLifeDays * DAY));
    repeats.set(row.counterparty, count + 1);
    samples++;
    if (row.success) successes += value;
    else failures += value;
  }
  return betaPosterior(successes, failures, samples);
}
