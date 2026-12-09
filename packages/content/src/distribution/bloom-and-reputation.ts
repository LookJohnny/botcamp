import type { AuthorCircleTrustInput, CirclePresetTemplate } from "./types.js";

/**
 * Legacy compact bucket size: 262,144 bits = 8,192 Uint32 words = 32 KB per daily bucket.
 */
const LEGACY_BITS_PER_DAY_BUCKET = 262_144;
const LEGACY_WORDS_PER_DAY_BUCKET = LEGACY_BITS_PER_DAY_BUCKET >>> 5;

/**
 * Production high-scale bucket size: 2,097,152 bits = 65,536 Uint32 words = 256 KB per daily bucket,
 * sized for 10k-50k DAU impression volume without daily filter saturation.
 */
export const DEFAULT_BLOOM_BITS = 2_097_152;
const HASH_PROBES_K = 4;

function normalizePowerOfTwoBits(requestedBits: number): number {
  const minBits = 1_024;
  const maxBits = 1 << 26; // 67,108,864 bits (8 MB cap)
  if (!Number.isFinite(requestedBits) || requestedBits <= minBits) {
    return minBits;
  }
  const clamped = Math.min(Math.floor(requestedBits), maxBits);
  let pow = minBits;
  while (pow < clamped && pow < maxBits) {
    pow <<= 1;
  }
  return pow;
}

/**
 * Formats a Unix epoch timestamp (ms) into a sortable UTC `YYYYMMDD` day key.
 */
export function formatUtcDayKey(timestampMs: number): string {
  const date = new Date(timestampMs);
  const yyyy = String(date.getUTCFullYear()).padStart(4, "0");
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  return `${yyyy}${mm}${dd}`;
}

function hashPair32(key: string): readonly [number, number] {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < key.length; i += 1) {
    const code = key.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;

    h2 ^= code + ((i + 1) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    h2 ^= h2 >>> 13;
  }
  h1 ^= h1 >>> 16;
  h1 = Math.imul(h1, 0x85ebca6b) >>> 0;
  h1 ^= h1 >>> 13;

  h2 ^= h2 >>> 16;
  h2 = Math.imul(h2, 0xc2b2ae35) >>> 0;
  h2 ^= h2 >>> 15;
  // Keep h2 odd so linear probing step is coprime to 2^18
  return [h1 >>> 0, (h2 | 1) >>> 0];
}

/**
 * Per-day rolling Bloom filter for 7-day zero-repeat Discovery impression dedup.
 * Supports configurable power-of-two bucket sizes (defaulting to legacy 262,144 bits / 32 KB
 * for unit-test compatibility, and `DEFAULT_BLOOM_BITS = 2,097,152` bits / 256 KB in production
 * for 10k-50k DAU impression volume without saturation).
 */
export class RollingImpressionBloom {
  private readonly buckets = new Map<string, Uint32Array>();
  private readonly bitsPerBucket: number;
  private readonly bitIndexMask: number;
  private readonly wordsPerBucket: number;

  static readonly BITS_PER_BUCKET = LEGACY_BITS_PER_DAY_BUCKET;
  static readonly BYTES_PER_BUCKET = LEGACY_WORDS_PER_DAY_BUCKET * 4;
  static readonly PRODUCTION_BITS_PER_BUCKET = DEFAULT_BLOOM_BITS;
  static readonly PRODUCTION_BYTES_PER_BUCKET = DEFAULT_BLOOM_BITS >>> 3;
  static readonly HASH_COUNT = HASH_PROBES_K;

  constructor(bitsPerBucket: number = LEGACY_BITS_PER_DAY_BUCKET) {
    this.bitsPerBucket = normalizePowerOfTwoBits(bitsPerBucket);
    this.bitIndexMask = this.bitsPerBucket - 1;
    this.wordsPerBucket = this.bitsPerBucket >>> 5;
  }

  static dayKeyFromTimestamp(timestampMs: number): string {
    return formatUtcDayKey(timestampMs);
  }

  get bucketBits(): number {
    return this.bitsPerBucket;
  }

  get bytesPerBucket(): number {
    return this.wordsPerBucket * 4;
  }

  get bucketCount(): number {
    return this.buckets.size;
  }

  get memoryBytes(): number {
    return this.buckets.size * this.wordsPerBucket * 4;
  }

  /**
   * Marks `(viewerActorId, groupId)` as seen in the given `YYYYMMDD` day bucket
   * (defaults to current UTC day when `dayKey` is omitted).
   */
  record(
    viewerActorId: string,
    groupId: string,
    dayKey: string = formatUtcDayKey(Date.now()),
  ): void {
    let bucket = this.buckets.get(dayKey);
    if (!bucket) {
      bucket = new Uint32Array(this.wordsPerBucket);
      this.buckets.set(dayKey, bucket);
    }

    const [h1, h2] = hashPair32(`${viewerActorId}:${groupId}`);
    for (let i = 0; i < HASH_PROBES_K; i += 1) {
      const bitIndex = ((h1 + Math.imul(i, h2)) >>> 0) & this.bitIndexMask;
      const wordIndex = bitIndex >>> 5;
      const mask = 1 << (bitIndex & 31);
      bucket[wordIndex] = (bucket[wordIndex] ?? 0) | mask;
    }
  }

  /**
   * Checks whether `(viewerActorId, groupId)` was seen in any active daily bucket
   * (or within the specified `dayKeys` subset if provided).
   */
  hasSeen(
    viewerActorId: string,
    groupId: string,
    dayKeys?: readonly string[],
  ): boolean {
    if (this.buckets.size === 0) {
      return false;
    }
    const [h1, h2] = hashPair32(`${viewerActorId}:${groupId}`);
    const probeWords = new Uint32Array(HASH_PROBES_K);
    const probeMasks = new Uint32Array(HASH_PROBES_K);
    for (let i = 0; i < HASH_PROBES_K; i += 1) {
      const bitIndex = ((h1 + Math.imul(i, h2)) >>> 0) & this.bitIndexMask;
      probeWords[i] = bitIndex >>> 5;
      probeMasks[i] = 1 << (bitIndex & 31);
    }

    const targets: Iterable<Uint32Array | undefined> = dayKeys
      ? dayKeys.map((k) => this.buckets.get(k))
      : this.buckets.values();

    for (const bucket of targets) {
      if (!bucket) {
        continue;
      }
      let allSet = true;
      for (let i = 0; i < HASH_PROBES_K; i += 1) {
        const word = bucket[probeWords[i] ?? 0] ?? 0;
        const mask = probeMasks[i] ?? 0;
        if ((word & mask) === 0) {
          allSet = false;
          break;
        }
      }
      if (allSet) {
        return true;
      }
    }

    return false;
  }

  /**
   * Drops all daily buckets strictly older than `minDayKeyOrMs` (`YYYYMMDD` string or epoch ms).
   * Returns the number of pruned day buckets.
   */
  pruneOlderThan(minDayKeyOrMs: string | number): number {
    const minDayKey =
      typeof minDayKeyOrMs === "number"
        ? formatUtcDayKey(minDayKeyOrMs)
        : minDayKeyOrMs;
    let pruned = 0;
    for (const key of [...this.buckets.keys()]) {
      if (key < minDayKey) {
        this.buckets.delete(key);
        pruned += 1;
      }
    }
    return pruned;
  }

  /**
   * Removes all in-memory buckets.
   */
  clear(): void {
    this.buckets.clear();
  }
}

/**
 * Dirichlet-smoothed Bayesian per-Circle author trust score in `[0.15, 0.98]`,
 * starting cleanly at `0.50` for new members with zero history.
 */
export function computeBayesianCircleTrust(
  stats: AuthorCircleTrustInput,
): number {
  const useful = Math.max(0, stats.useful_count);
  const highValue = Math.max(0, stats.high_value_count);
  const essence = Math.max(0, stats.essence_count);
  const negative = Math.max(0, stats.negative_count);
  const stewardFiltered = Math.max(0, stats.steward_filtered_count);

  const positiveMass = useful + 2.5 * highValue + 4.0 * essence;
  const penaltyMass = 3.0 * negative + 4.0 * stewardFiltered;

  const numerator = 3.0 + positiveMass;
  const denominator = 6.0 + positiveMass + penaltyMass;
  const raw = denominator > 0 ? numerator / denominator : 0.5;
  const clamped = Math.max(0.15, Math.min(0.98, raw));
  return Math.round(clamped * 10_000) / 10_000;
}

/**
 * Curated Circle Steward AI starter presets for 10-second Circle creation.
 */
export const CIRCLE_STEWARD_PRESETS: readonly CirclePresetTemplate[] =
  Object.freeze([
    Object.freeze({
      id: "local-direct-housing",
      label_zh: "同城直租 / 避中介",
      mineral_tone: "celadon",
      manifesto_example:
        "仅限个人转租、房东直租与真实租住避坑；守圈助理自动静默拦截中介与托管引流。",
      steward_rules_zh:
        "仅放行真实个人转租、房东直租、真实求租与避坑指南；静默拦截房产中介多套引流、公寓托管伪直租与纯签到水帖。",
    }),
    Object.freeze({
      id: "hiking-food-guides",
      label_zh: "徒步美食 / 攒攻略",
      mineral_tone: "moss",
      manifesto_example:
        "记录真实山野路况、自费探店笔记与配速相投的周末搭子，把好经验沉淀为圈子 Wiki。",
      steward_rules_zh:
        "优先鼓励含具体路线、爬升补给或自费风味实测的内容；静默过滤商业团购软广、刷榜通稿与无实质内容水帖。",
    }),
    Object.freeze({
      id: "concert-fan-support",
      label_zh: "巡演应援 / 防黄牛",
      mineral_tone: "plum",
      manifesto_example:
        "共享场馆视角、线下应援打卡与原价互助转票，守住纯粹友善的同好氛围。",
      steward_rules_zh:
        "欢迎真实观演 repo、线下应援组局与原价互助转票；严格拦截黄牛溢价倒票、代拍押金骗局、黑称拉踩引战与打卡水经验。",
    }),
    Object.freeze({
      id: "hardtech-early-vc",
      label_zh: "行业创投 / 筛项目",
      mineral_tone: "slate",
      manifesto_example:
        "连接一线硬科技创业者与早期投资人，只聊真实 POC、量产壁垒与高信号项目对接。",
      steward_rules_zh:
        "聚焦有原型、技术指标或明确融资/合作需求的真实内容；静默过滤纯概念 PPT、空气币发币宣传、外包推销与空洞模板水文。",
    }),
  ]);
