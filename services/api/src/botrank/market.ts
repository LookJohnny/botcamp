import type {
  BotRankAllocation, BotRankEdge, BotRankMarketInput, BotRankVertex,
} from "@botcamp/contracts";
import { cmp, finite, integer, invalid, label, record } from "./market-validation.js";
export { comparePlans, dominates, weightedNash, publicCompromise } from "./market-objectives.js";

interface Arc {
  left: string;
  right: string;
  capacity: number;
  weight: number;
  leftUtility: number;
  rightUtility: number;
  units: number;
}

function vertices(rows: readonly BotRankVertex[]): Map<string, number> {
  if (!Array.isArray(rows) || rows.length > 100_000) invalid("请分批提交市场成员。");
  const caps = new Map<string, number>();
  for (const row of rows) {
    record(row);
    const id = label(row.id);
    if (caps.has(id)) invalid("同一侧成员编号不能重复。");
    caps.set(id, row.capacity === undefined ? 1 : integer(row.capacity, 0, 1_000_000, "容量"));
  }
  return new Map([...caps].sort(([a], [b]) => cmp(a, b)));
}

type Capacities = Map<string, number>;

function eligible(input: BotRankMarketInput, left: Capacities, right: Capacities): Arc[] {
  if (!Array.isArray(input.edges) || input.edges.length > 500_000) invalid("请分批提交候选边。");
  const seen = new Set<string>();
  const arcs: Arc[] = [];
  for (const edge of input.edges as readonly BotRankEdge[]) {
    record(edge);
    const a = label(edge.left), b = label(edge.right);
    if (!left.has(a) || !right.has(b)) invalid("供需方编号不在本次匹配内。");
    const id = a + "\0" + b;
    if (seen.has(id)) invalid("同一对供需方只能有一条匹配边。");
    seen.add(id);
    if (edge.status !== "SATISFIED") continue;
    const capacity = edge.capacity === undefined ? 1 : integer(edge.capacity, 0, 1_000_000, "可分配量");
    if (!left.get(a) || !right.get(b) || !capacity) continue;
    // Unranked partners are unacceptable in deferred acceptance. Other modes can
    // instead use a supplied edge weight even when neither side submitted a ranking.
    if (input.mode === "stable" && (edge.leftUtility == null || edge.rightUtility == null)) continue;
    if (input.mode === "stable" && capacity !== 1) invalid("稳定匹配每对成员只能分配一次。");
    const la = edge.leftUtility === undefined ? 1 : finite(edge.leftUtility, 0, 1, "偏好");
    const rb = edge.rightUtility === undefined ? 1 : finite(edge.rightUtility, 0, 1, "偏好");
    const w = edge.weight === undefined ? Math.sqrt(la * rb) : finite(edge.weight, -1e6, 1e6, "权重");
    arcs.push({ left: a, right: b, capacity, weight: w, leftUtility: la, rightUtility: rb, units: 0 });
  }
  return arcs.sort((a, b) => cmp(a.left, b.left) || cmp(a.right, b.right));
}

class Heap<T> {
  items: T[] = [];
  before: (a: T, b: T) => boolean;
  constructor(before: (a: T, b: T) => boolean) { this.before = before; }
  push(item: T) {
    let i = this.items.length;
    this.items.push(item);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const p = this.items[parent] as T;
      if (!this.before(item, p)) break;
      this.items[i] = p;
      i = parent;
    }
    this.items[i] = item;
  }
  pop(): T | undefined {
    const root = this.items[0], last = this.items.pop();
    if (last !== undefined && this.items.length) {
      let i = 0;
      while (2 * i + 1 < this.items.length) {
        let child = 2 * i + 1;
        if (child + 1 < this.items.length && this.before(this.items[child+1] as T, this.items[child] as T)) child++;
        const next = this.items[child] as T;
        if (!this.before(next, last)) break;
        this.items[i] = next;
        i = child;
      }
      this.items[i] = last;
    }
    return root;
  }
}

/** Responsive many-to-many deferred acceptance. Each arc is proposed at most once. */
function stable(arcs: Arc[], left: Capacities, right: Capacities): void {
  const preferences = new Map<string, Arc[]>();
  const held = new Map<string, Heap<Arc>>();
  for (const arc of arcs) {
    if (!preferences.has(arc.left)) preferences.set(arc.left, []);
    preferences.get(arc.left)?.push(arc);
  }
  for (const list of preferences.values()) list.sort((a, b) => a.leftUtility - b.leftUtility || cmp(b.right, a.right));
  const queue = [...preferences.keys()];
  const available = new Map(left);
  for (let i = 0; i < queue.length; i++) {
    const applicant = queue[i] as string;
    const list = preferences.get(applicant) as Arc[];
    while (available.get(applicant) && list.length) {
      const proposal = list.pop() as Arc;
      let chosen = held.get(proposal.right);
      if (!chosen) {
        chosen = new Heap<Arc>((a, b) => a.rightUtility < b.rightUtility ||
          (a.rightUtility === b.rightUtility && cmp(a.left, b.left) > 0));
        held.set(proposal.right, chosen);
      }
      chosen.push(proposal);
      proposal.units = 1;
      available.set(applicant, (available.get(applicant) as number) - 1);
      if (chosen.items.length > (right.get(proposal.right) as number)) {
        const rejected = chosen.pop() as Arc;
        rejected.units = 0;
        available.set(rejected.left, (available.get(rejected.left) as number) + 1);
        if (rejected.left !== applicant) queue.push(rejected.left);
      }
    }
  }
}

interface Residual {
  from: number;
  to: number;
  capacity: number;
  cost: number;
  reverse: number;
  arc: Arc | undefined;
}

/** Sparse residual network. Forward/reverse adjacency indices avoid an O(L*R) matrix. */
function flow(arcs: Arc[], left: Capacities, right: Capacities, mode: BotRankMarketInput["mode"],
  budget: { remaining: number }) {
  const source = 0;
  const sink = left.size + right.size + 1;
  const n = sink + 1;
  const adjacency: Residual[][] = Array.from({ length: n }, () => []);
  const outgoing = (i: number) => adjacency[i] as Residual[];
  const potential = new Float64Array(n);
  const a = new Map<string, number>(), b = new Map<string, number>();
  function add(from: number, to: number, capacity: number, cost: number, arc?: Arc) {
    const reverse = outgoing(to).length;
    outgoing(to).push({ from: to, to: from, capacity: 0, cost: -cost, reverse: outgoing(from).length, arc });
    outgoing(from).push({ from, to, capacity, cost, reverse, arc });
  }
  for (const [id, cap] of left) {
    a.set(id, a.size + 1);
    add(source, a.size, cap, 0);
  }
  for (const [id, cap] of right) {
    b.set(id, left.size + b.size + 1);
    add(left.size + b.size, sink, cap, 0);
  }
  for (const arc of arcs) {
    const v = b.get(arc.right) as number;
    add(a.get(arc.left) as number, v, arc.capacity, -arc.weight, arc);
    // The initial DAG allows a single pass to initialize feasible potentials.
    potential[v] = Math.min(potential[v] as number, -arc.weight);
    potential[sink] = Math.min(potential[sink] as number, -arc.weight);
  }
  const augment = (path: Residual[]) => {
    let units = Infinity;
    for (const edge of path) units = Math.min(units, edge.capacity);
    for (const edge of path) {
      edge.capacity -= units;
      (outgoing(edge.to)[edge.reverse] as Residual).capacity += units;
      if (edge.arc) edge.arc.units += edge.from < edge.to ? units : -units;
    }
  };
  if (mode === "cardinality") {
    // Iterative Dinic, including very long augmenting paths that would overflow
    // a recursive DFS on sparse graphs. Unit networks run in O(E sqrt(V)).
    const level = new Int32Array(n);
    const cursor = new Int32Array(n);
    for (;;) {
      level.fill(-1);
      level[source] = 0;
      const queue = [source];
      for (let i = 0; i < queue.length; i++) {
        const u = queue[i] as number;
        for (const edge of outgoing(u)) {
          if (edge.capacity > 0 && level[edge.to] === -1) {
            level[edge.to] = (level[u] as number) + 1;
            queue.push(edge.to);
          }
        }
      }
      if (level[sink] === -1) break;
      cursor.fill(0);
      const path: Residual[] = [];
      let u = source;
      for (;;) {
        if (u === sink) {
          augment(path);
          path.length = 0;
          u = source;
          continue;
        }
        const index = cursor[u] as number;
        const edge = outgoing(u)[index];
        if (!edge) {
          const back = path.pop();
          if (!back) break;
          u = back.from;
          cursor[u] = (cursor[u] as number) + 1;
        } else if (edge.capacity && level[edge.to] === (level[u] as number) + 1) {
          path.push(edge);
          u = edge.to;
        } else cursor[u] = index + 1;
      }
    }
    return;
  }

  // Successive shortest residual paths with reduced costs. In 'capacity'
  // mode order volume takes precedence; 'weight' can leave a slot empty.
  const distance = new Float64Array(n);
  const parent = new Array<Residual | undefined>(n);
  for (;;) {
    distance.fill(Infinity);
    parent.fill(undefined);
    distance[source] = 0;
    const queue = new Heap<[number, number]>(([d, u], [other, v]) => d < other || (d === other && u < v));
    queue.push([0, source]);
    while (queue.items.length) {
      const [dist, u] = queue.pop() as [number, number];
      if (dist !== distance[u]) continue;
      for (const edge of outgoing(u)) {
        if (--budget.remaining < 0) invalid("加权分配计算量过大，请缩小候选集或按独立市场分批。");
        if (!edge.capacity) continue;
        const v = edge.to;
        // Reduced costs are nonnegative up to floating point cancellation.
        const next = dist + Math.max(0, edge.cost + (potential[u] as number) - (potential[v] as number));
        if (next < (distance[v] as number)) {
          distance[v] = next;
          parent[v] = edge;
          queue.push([next, v]);
        }
      }
    }
    if (!parent[sink]) break;
    const path: Residual[] = [];
    for (let u = sink; u !== source;) {
      const edge = parent[u] as Residual;
      path.push(edge);
      u = edge.from;
    }
    if (mode === "weight" && path.reduce((s, e) => s + e.cost, 0) >= 0) break;
    for (let i = 0; i < n; i++) {
      const d = distance[i] as number;
      if (Number.isFinite(d)) potential[i] = (potential[i] as number) + d;
    }
    augment(path);
  }
}

/** Independent components share no capacity and can be optimized exactly in
 * isolation. In particular a thousand regional leagues need no global scans. */
function weighted(arcs: Arc[], left: Capacities, right: Capacities, mode: "weight" | "capacity") {
  const budget = { remaining: 20_000_000 };
  // Union edge indices that touch a common vertex; IDs may appear on both sides.
  const firstLeft = new Map<string, number>(), firstRight = new Map<string, number>();
  const parent = new Int32Array(arcs.length).fill(-1);
  const root = (i: number) => {
    while ((parent[i] as number) >= 0) {
      const next = parent[i] as number;
      if ((parent[next] as number) >= 0) parent[i] = parent[next] as number;
      i = next;
    }
    return i;
  };
  const join = (first: Map<string, number>, id: string, index: number) => {
    const seen = first.get(id);
    if (seen === undefined) {
      first.set(id, index);
      return;
    }
    let i = root(index), j = root(seen);
    if (i === j) return;
    if ((parent[i] as number) > (parent[j] as number)) [i, j] = [j, i];
    parent[i] = (parent[i] as number) + (parent[j] as number);
    parent[j] = i;
  };
  arcs.forEach((arc, i) => {
    join(firstLeft, arc.left, i);
    join(firstRight, arc.right, i);
  });
  const groups = new Map<number, Arc[]>();
  arcs.forEach((arc, i) => {
    const id = root(i);
    if (parent[id] === -1) {
      if (mode === "capacity" || arc.weight > 0) {
        arc.units = Math.min(left.get(arc.left) as number, right.get(arc.right) as number, arc.capacity);
      }
    } else {
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id)?.push(arc);
    }
  });
  for (const group of groups.values()) {
    const a = new Map<string, number>(), b = new Map<string, number>();
    for (const arc of group) {
      a.set(arc.left, left.get(arc.left) as number);
      b.set(arc.right, right.get(arc.right) as number);
    }
    if (a.size === 1 || b.size === 1) {
      // Each leaf competes only at the center. Highest marginal value first
      // is exact for these integer, divisible units, including a negative tail.
      group.sort((x, y) => y.weight - x.weight);
      for (const arc of group) {
        if (mode === "weight" && arc.weight <= 0) break;
        const l = a.get(arc.left) as number, r = b.get(arc.right) as number;
        arc.units = Math.min(l, r, arc.capacity);
        a.set(arc.left, l - arc.units);
        b.set(arc.right, r - arc.units);
      }
      continue;
    }
    const w = (group[0] as Arc).weight;
    if (group.every(arc => arc.weight === w)) {
      if (mode === "capacity" || w > 0) flow(group, a, b, "cardinality", budget);
    } else flow(group, a, b, mode, budget);
  }
}

export function solveMarket(input: BotRankMarketInput): BotRankAllocation {
  record(input);
  if (!["cardinality", "weight", "capacity", "stable"].includes(input.mode)) invalid("未知的分配方式。");
  const left = vertices(input.left), right = vertices(input.right);
  const arcs = eligible(input, left, right);
  if (input.mode === "stable") stable(arcs, left, right);
  else if (input.mode === "cardinality") {
    if (arcs.length) flow(arcs, left, right, input.mode, { remaining: 0 });
  }
  else if (arcs.length) weighted(arcs, left, right, input.mode);
  let totalWeight = 0, units = 0;
  const assignments: BotRankAllocation["assignments"][number][] = [];
  for (const arc of arcs) {
    if (arc.units <= 0) continue;
    assignments.push({ left: arc.left, right: arc.right, units: arc.units });
    units += arc.units;
    totalWeight += arc.units * arc.weight;
  }
  return { assignments, units, totalWeight };
}
