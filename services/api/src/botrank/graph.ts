import { DAY } from "./reputation.js";

export type RankNodeKind = "human" | "agent" | "organization" | "skill" | "capability" |
  "intent" | "product" | "service" | "project" | "order" | "community";

/**
 * These coefficients affect reachability only, never the verified reputation posterior.
 * A recommendation alone carries no positive evidence and cannot reinforce its own rank.
 */
const edgeWeight = {
  OWNER_OF: 0.25, MEMBER_OF: 0.15, CAN_PROVIDE: 0.7, LOOKING_FOR: 0.7,
  COLLABORATED_WITH: 0.9, COMPLETED: 1, VERIFIED_BY: 0.8, RECOMMENDED: 0,
  ACCEPTED: 0.4, REPEAT_PURCHASE: 1, DISPUTED: 0,
} as const;

export type Relation = keyof typeof edgeWeight;
export interface RankNode { kind: RankNodeKind; id: string }
export interface RankEdge {
  viewerId: string;
  scope: string;
  from: RankNode;
  to: RankNode;
  relation: Relation;
  at: number;
  expiresAt: number;
  weight: number;
  confidence: number;
  evidence: string;
}

export function nodeKey(node: RankNode): string {
  return JSON.stringify([node.kind, node.id]);
}

type Links = Map<string, number>;
export type WalkSeed = { node: RankNode; mass: number };
export type WalkResult = { values: ReadonlyMap<string, number>; iterations: number; residual: number };
export interface LinkScore {
  commonNeighbors: number;
  collaborative: number;
  pageRank: number;
  probabilityScore: number;
}

/** Learned models must receive a filtered subgraph. A learned score can only rerank eligible pairs. */
export interface GraphLearningAdapter<Model> {
  readonly family: "Node2Vec" | "GraphSAGE" | "LightGCN" | "GAT";
  readonly version: string;
  train(graph: Readonly<ScopedGraph>, seed: number): Promise<Model>;
  predict(model: Model, graph: Readonly<ScopedGraph>, actor: RankNode, candidate: RankNode): number;
}

function add(map: Links, key: string, amount: number): void {
  map.set(key, (map.get(key) ?? 0) + amount);
}

function norm(links: Links): number {
  let sum = 0;
  for (const value of links.values()) sum += value * value;
  return Math.sqrt(sum);
}

/** Build one graph per authorized viewer/scope, then reuse its walk for an entire candidate batch. */
export class ScopedGraph {
  private readonly edges = new Map<string, Links>();
  private readonly incoming = new Map<string, Links>();
  private readonly totals = new Map<string, number>();
  private readonly disputes = new Set<string>();

  constructor(viewerId: string, scope: string, input: readonly RankEdge[], now: number, halfLifeDays = 180) {
    if (!(halfLifeDays > 0) || !Number.isFinite(now)) throw new RangeError("Invalid graph clock");
    const seen = new Set<string>();
    for (const edge of input) {
      if (edge.viewerId !== viewerId || edge.scope !== scope || !(edge.at <= now && now < edge.expiresAt)
        || !(edge.confidence > 0 && edge.confidence <= 1 && edge.weight > 0 && edge.weight <= 1)) continue;
      const from = nodeKey(edge.from);
      const to = nodeKey(edge.to);
      const id = JSON.stringify([from, to, edge.relation, edge.evidence]);
      if (seen.has(id) || !edge.evidence || from === to) continue;
      seen.add(id);
      if (edge.relation === "DISPUTED") this.disputes.add(JSON.stringify([from, to]));
      const value = edgeWeight[edge.relation] * edge.confidence * edge.weight
        * 2 ** (-(now - edge.at) / (DAY * halfLifeDays));
      if (!(value > 0)) continue;
      const edges = this.edges.get(from) ?? new Map<string, number>();
      const incoming = this.incoming.get(to) ?? new Map<string, number>();
      // Avoid unbounded influence from repeatedly recording one relationship.
      const increase = Math.min(value, 2 - (edges.get(to) ?? 0));
      add(edges, to, increase);
      add(incoming, from, increase);
      add(this.totals, from, increase);
      this.edges.set(from, edges);
      this.incoming.set(to, incoming);
    }
  }

  /** Sparse Pᵀ multiplication. Dangling mass goes back to the caller's seed distribution. */
  private step(mass: ReadonlyMap<string, number>, seed: Links, damping: number): Links {
    const next: Links = new Map();
    let restart = 1 - damping;
    for (const [key, value] of mass) {
      const row = this.edges.get(key);
      const total = this.totals.get(key) ?? 0;
      if (!row || !total) restart += damping * value;
      else for (const [to, weight] of row) add(next, to, damping * value * weight / total);
    }
    for (const [key, value] of seed) add(next, key, restart * value);
    return next;
  }

  /** Also implements bounded weighted traversal with damping = 1 and a fixed step budget. */
  walk(seeds: readonly WalkSeed[], damping = 0.85, maxSteps = 80, tolerance = 1e-8): WalkResult {
    if (!(damping >= 0 && damping <= 1 && tolerance >= 0) || !Number.isInteger(maxSteps)
      || maxSteps < 1 || maxSteps > 1_000) throw new RangeError("Invalid walk parameters");
    const seed: Links = new Map();
    let total = 0;
    for (const item of seeds) {
      if (!(item.mass > 0 && Number.isFinite(item.mass))) continue;
      add(seed, nodeKey(item.node), item.mass);
      total += item.mass;
    }
    if (!total || !Number.isFinite(total)) throw new RangeError("Empty graph seed");
    for (const [key, value] of seed) seed.set(key, value / total);
    let values = seed;
    let residual = 0;
    for (let i = 1; i <= maxSteps; i++) {
      const next = this.step(values, seed, damping);
      residual = 0;
      for (const [key, value] of next) residual += Math.abs(value - (values.get(key) ?? 0));
      for (const [key, value] of values) if (!next.has(key)) residual += value;
      values = next;
      if (residual <= tolerance) return { values, iterations: i, residual };
    }
    return { values, iterations: maxSteps, residual };
  }

  /** Weighted common-neighbor cosine and user-based collaborative filtering for an unseen target.
   * All neighbors and their ratings come from the same explicitly authorized projection. */
  score(actor: RankNode, candidate: RankNode, walk: WalkResult): LinkScore {
    const a = nodeKey(actor);
    const b = nodeKey(candidate);
    const first = this.edges.get(a) ?? new Map<string, number>();
    const second = this.edges.get(b) ?? new Map<string, number>();
    const normA = norm(first);
    const shared = (other: Links) => {
      if (!normA || !other.size) return 0;
      let dot = 0;
      for (const [item, weight] of other) dot += (first.get(item) ?? 0) * weight;
      return dot / (normA * norm(other));
    };
    let support = 0;
    let similarity = 0;
    for (const [neighbor, rating] of this.incoming.get(b) ?? []) {
      if (neighbor === a) continue;
      const row = this.edges.get(neighbor);
      if (!row) continue;
      const sim = shared(row);
      similarity += sim;
      support += sim * Math.min(1, rating);
    }
    const commonNeighbors = shared(second);
    const collaborative = support / (1 + similarity);
    const pageRank = walk.values.get(b) ?? 0;
    const probabilityScore = this.disputes.has(JSON.stringify([a, b])) ? 0 :
      0.5 * Math.min(1, 4 * pageRank) + 0.25 * commonNeighbors + 0.25 * collaborative;
    return { commonNeighbors, collaborative, pageRank, probabilityScore };
  }
}
