import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  CIRCLE_STEWARD_PRESETS,
  RollingImpressionBloom,
  applyDiscoveryRerankAndDiversity,
  buildFts5MatchQuery,
  computeBayesianCircleTrust,
  computeModalityFreshness,
  computeSemanticEmbedding256,
  cosineSimilarity256,
  deriveCircleMonogram,
  deserializeFloat32Embedding,
  evaluateCirclePostPairing,
  evaluateStewardAdmissionAndQuality,
  fastEnrichPost,
  resolveModalitySemanticGroupId,
  scoreCircleStreamCandidate,
  scoreDiscoveryCandidate,
  serializeFloat32Embedding,
  tokenizeForFts5,
  type KnownCircleSignature,
  type PairablePostInput,
  type RankedDiscoveryCandidate,
} from "../src/index.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
// Fixed reference timestamp: Wednesday, 2026-05-13 10:00:00 CST (UTC+8)
const FIXED_NOW_MS = Date.UTC(2026, 4, 13, 2, 0, 0);

const SAMPLE_CIRCLES: readonly KnownCircleSignature[] = [
  {
    circle_id: "cir_hz_housing",
    slug: "hz-housing",
    title: "杭州当地找房圈",
    geo_city: "杭州",
    domain_tags: ["租房", "转租", "直租", "一居室", "室友", "地铁"],
    steward_rules_zh:
      "仅限杭州个人转租与房东直租；静默拦截中介与公寓托管引流。",
    steward_blacklist: ["刷单兼职", "公寓管家直营"],
  },
  {
    circle_id: "cir_hz_hiking",
    slug: "hz-hiking",
    title: "杭州山野徒步圈",
    geo_city: "杭州",
    domain_tags: ["徒步", "九溪", "十里琅珰", "午潮山", "爬升", "补给点", "搭子"],
    steward_rules_zh: "分享真实路线攻略与周末徒步搭子，拦截软广水帖。",
    steward_blacklist: [],
  },
  {
    circle_id: "cir_hardtech_vc",
    slug: "hardtech-vc",
    title: "具身智能与早期创投圈",
    geo_city: null,
    domain_tags: ["具身智能", "传感器", "种子轮", "POC", "融资", "硬科技"],
    steward_rules_zh: "只聊真实原型与早期创投，过滤纯概念空气币与外包推销。",
    steward_blacklist: ["百倍币"],
  },
];

function hammingDistanceHex64(a: string, b: string): number {
  let xor = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let bits = 0;
  while (xor > 0n) {
    bits += Number(xor & 1n);
    xor >>= 1n;
  }
  return bits;
}

describe("@botcamp/content distribution — tokenizer & SQLite FTS5 recall", () => {
  it("normalizes NFKC, emits CJK bigrams, 1-char CJK fallbacks, and >=2-char ASCII tokens", () => {
    const tokenized = tokenizeForFts5("杭州滨江 1室 个人转租 茶 ＡＩ POC a 5");
    expect(tokenized.split(" ")).toEqual(
      expect.arrayContaining([
        "杭州",
        "州滨",
        "滨江",
        "室",
        "茶",
        "转租",
        "ai",
        "poc",
      ]),
    );
    expect(tokenized.split(" ")).not.toContain("a");
    expect(tokenized.split(" ")).not.toContain("5");
  });

  it("builds safe FTS5 MATCH queries and recalls 2-char Chinese words in real node:sqlite FTS5", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(`
        CREATE VIRTUAL TABLE docs_fts USING fts5(
          post_id UNINDEXED,
          content_tok,
          tokenize = 'unicode61'
        );
      `);
      const insert = db.prepare(
        "INSERT INTO docs_fts(post_id, content_tok) VALUES (?, ?)",
      );
      insert.run("p_rent", tokenizeForFts5("杭州滨江长河站个人转租一居室2650/月"));
      insert.run("p_hike", tokenizeForFts5("九溪到十里琅珰周末轻徒步攻略"));
      insert.run("p_fan", tokenizeForFts5("演唱会线下应援打卡与原价转票"));

      const queryStmt = db.prepare(
        "SELECT post_id FROM docs_fts WHERE docs_fts MATCH ?",
      );

      for (const [term, expectedId] of [
        ["杭州 滨江 转租", "p_rent"],
        ["徒步", "p_hike"],
        ["应援", "p_fan"],
      ] as const) {
        const matchExpr = buildFts5MatchQuery(term);
        expect(matchExpr.length).toBeGreaterThan(0);
        const rows = queryStmt.all(matchExpr) as { post_id: string }[];
        expect(rows.map((r) => r.post_id)).toContain(expectedId);
      }

      // Adversarial FTS5 syntax injection must NEVER throw
      const hostileQuery = buildFts5MatchQuery(
        'NOT (滨江*:^"OR AND NEAR) -- + [转租] ; DROP TABLE',
        8,
      );
      expect(hostileQuery).toContain('"滨江"');
      expect(hostileQuery).toContain('"转租"');
      const hostileRows = queryStmt.all(hostileQuery) as { post_id: string }[];
      expect(hostileRows.map((r) => r.post_id)).toContain("p_rent");

      // Pure punctuation returns empty query safely
      expect(buildFts5MatchQuery('*** ::: () ""')).toBe("");
    } finally {
      db.close();
    }
  });
});

describe("@botcamp/content distribution — monogram & fast-enricher", () => {
  it("derives crisp editorial monograms for CJK and English circle titles", () => {
    expect(deriveCircleMonogram("杭州当地找房圈")).toBe("房");
    expect(deriveCircleMonogram("杭州山野徒步圈")).toBe("山");
    expect(deriveCircleMonogram("独立咖啡与风味美食圈")).toBe("咖");
    expect(deriveCircleMonogram("陈奕迅巡演应援圈")).toBe("陈");
    expect(deriveCircleMonogram("AI Infra Builders")).toBe("AI");
    expect(deriveCircleMonogram("")).toBe("圈");
  });

  it("classifies all 5 modalities accurately and extracts geo, temporal bounds, budgets, and dealbreakers", () => {
    const sublet = fastEnrichPost({
      post_id: "p_sublet",
      author_actor_id: "act_alice",
      title: "滨江长河1号线个人转租一居室",
      body: "工作调动个人转租，无中介费，押一付一，2650/月，月底前可入住，中介勿扰。#杭州当地找房圈",
      known_circles: SAMPLE_CIRCLES,
      now_ms: FIXED_NOW_MS,
    });
    expect(sublet.content_modality).toBe("supply");
    expect(sublet.modality_label_zh).toBe("真实供给");
    expect(sublet.geo_city).toBe("杭州");
    expect(sublet.geo_district).toBe("滨江");
    expect(sublet.primary_circle_id).toBe("cir_hz_housing");
    expect(sublet.expires_at_ms).toBeGreaterThan(FIXED_NOW_MS);
    expect(sublet.implicit_criteria).not.toBeNull();
    expect(sublet.implicit_criteria?.budget_min).toBe(2650);
    expect(sublet.implicit_criteria?.budget_max).toBe(2650);
    expect(sublet.implicit_criteria?.dealbreakers).toContain("不接中介");
    expect(sublet.implicit_criteria?.auto_questions).toContain("入住");
    expect(sublet.content_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(sublet.simhash64).toMatch(/^[a-f0-9]{16}$/);

    const seeking = fastEnrichPost({
      post_id: "p_seek",
      author_actor_id: "act_bob",
      title: "求租杭州滨江地铁口一居室",
      body: "只看个人转租或房东直租，预算2500-3000，7天内入住，不接中介。",
      known_circles: SAMPLE_CIRCLES,
      now_ms: FIXED_NOW_MS,
    });
    expect(seeking.content_modality).toBe("demand");
    expect(seeking.modality_label_zh).toBe("需求寻源");
    expect(seeking.implicit_criteria?.budget_min).toBe(2500);
    expect(seeking.implicit_criteria?.budget_max).toBe(3000);
    expect(seeking.implicit_criteria?.time_window).toBe("7天内");
    expect(seeking.expires_at_ms).toBe(FIXED_NOW_MS + 7 * DAY_MS);

    const vcDemand = fastEnrichPost({
      post_id: "p_vc",
      author_actor_id: "act_vc",
      title: "寻找具身智能传感器种子轮项目融资对接",
      body: "单笔投资300万-1000万，72小时内安排合伙人初筛，谢绝外包，不看纯概念，无原型不聊。",
      known_circles: SAMPLE_CIRCLES,
      now_ms: FIXED_NOW_MS,
    });
    expect(vcDemand.content_modality).toBe("demand");
    expect(vcDemand.primary_circle_id).toBe("cir_hardtech_vc");
    expect(vcDemand.implicit_criteria?.budget_min).toBe(3_000_000);
    expect(vcDemand.implicit_criteria?.budget_max).toBe(10_000_000);
    expect(vcDemand.implicit_criteria?.dealbreakers).toEqual(
      expect.arrayContaining(["谢绝外包", "不看纯概念", "无原型"]),
    );
    expect(vcDemand.expires_at_ms).toBe(FIXED_NOW_MS + 72 * HOUR_MS);

    const hikeEvent = fastEnrichPost({
      post_id: "p_event",
      author_actor_id: "act_carol",
      title: "本周六早8点午潮山轻徒步组局",
      body: "九溪牌坊集合，预计爬升380米，轻松休闲配速，目前余3位报名。",
      known_circles: SAMPLE_CIRCLES,
      now_ms: FIXED_NOW_MS,
    });
    expect(hikeEvent.content_modality).toBe("event");
    expect(hikeEvent.modality_label_zh).toBe("同城组局");
    expect(hikeEvent.geo_city).toBe("杭州");
    expect(hikeEvent.primary_circle_id).toBe("cir_hz_hiking");
    expect(hikeEvent.event_start_at_ms).toBeGreaterThan(FIXED_NOW_MS);
    expect(hikeEvent.event_time_label).toContain("本周六");
    expect(hikeEvent.event_location_label).toContain("九溪牌坊");

    const alertPost = fastEnrichPost({
      post_id: "p_alert",
      author_actor_id: "act_dave",
      title: "曝光黑中介！滨江某公寓退租恶意扣押金",
      body: "紧急预警防骗：签合同前一定核对房产证原件，切勿转给个人二房东。",
      known_circles: SAMPLE_CIRCLES,
      now_ms: FIXED_NOW_MS,
    });
    expect(alertPost.content_modality).toBe("alert");
    expect(alertPost.modality_label_zh).toBe("实时预警");
    expect(alertPost.timeliness).toBe("breaking");
    expect(alertPost.expires_at_ms).toBe(FIXED_NOW_MS + 12 * HOUR_MS);

    const guideStory = fastEnrichPost({
      post_id: "p_guide",
      author_actor_id: "act_erin",
      title: "杭州租房合同避坑指南（2026实测版）",
      body: "整理了在杭州租房三年总结的避坑攻略与押金条款核对清单，涵盖民水民电核验与交割拍照步骤。",
      known_circles: SAMPLE_CIRCLES,
      now_ms: FIXED_NOW_MS,
    });
    expect(guideStory.content_modality).toBe("story");
    expect(guideStory.modality_label_zh).toBe("生活与攻略");
    expect(guideStory.timeliness).toBe("evergreen");
    expect(guideStory.implicit_criteria).toBeNull();
  });

  it("honors explicit_circle_id and produces consistent SHA-256 and low-Hamming SimHash for near-duplicates", () => {
    const a = fastEnrichPost({
      post_id: "p1",
      author_actor_id: "u1",
      title: "九溪到十里琅珰徒步实测",
      body: "全程5.2公里爬升380米，半山补给点有豆花和冰镇酸梅汤，下坡穿防滑鞋。",
      explicit_circle_id: "cir_custom_override",
      known_circles: SAMPLE_CIRCLES,
      now_ms: FIXED_NOW_MS,
    });
    const b = fastEnrichPost({
      post_id: "p2",
      author_actor_id: "u2",
      title: "九溪到十里琅珰徒步实测",
      body: "全程5.2公里爬升380米，半山补给点有豆花和冰镇酸梅汤，下坡建议穿防滑鞋。",
      known_circles: SAMPLE_CIRCLES,
      now_ms: FIXED_NOW_MS,
    });
    const c = fastEnrichPost({
      post_id: "p3",
      author_actor_id: "u3",
      title: "上海张江独立咖啡手冲测评",
      body: "自费探店两家浅烘水洗埃塞豆子，柑橘调性清晰，甜感干净。",
      now_ms: FIXED_NOW_MS,
    });

    expect(a.primary_circle_id).toBe("cir_custom_override");
    expect(c.geo_city).toBe("上海");
    expect(c.geo_district).toBe("张江");
    expect(hammingDistanceHex64(a.simhash64, b.simhash64)).toBeLessThan(12);
    expect(hammingDistanceHex64(a.simhash64, c.simhash64)).toBeGreaterThan(12);

    // Performance budget: fastEnrichPost must average well below 2ms per post
    const t0 = performance.now();
    for (let i = 0; i < 100; i += 1) {
      fastEnrichPost({
        post_id: `perf_${i}`,
        author_actor_id: "u_perf",
        title: "滨江长河1号线个人转租一居室",
        body: "个人转租无中介费2650/月，月底前可入住，本周末随时看房。",
        known_circles: SAMPLE_CIRCLES,
        now_ms: FIXED_NOW_MS,
      });
    }
    const avgMs = (performance.now() - t0) / 100;
    expect(avgMs).toBeLessThan(2);
  });

  it("preserves stored SimHash vectors across ties, repeated terms and both 32-bit sign bits", () => {
    // Fingerprints produced by the original per-occurrence BigInt implementation.
    const vectors = [
      ["a B!", "😃", "ffffffffffffffff"],
      ["杭州", "上海 上海", "7d35f9089f7df5fe"],
      ["杭州", "上海 上海 上海", "043551088b5d71de"],
      ["杭州 杭州", "上海 上海 上海", "7924a808152984b2"],
      ["先导项目", "先导项目 先导项目 先导项目 上海", "0d4ecc08ad108da6"],
      [" ＡＩ ５Ｇ ", "杭州\nAI\t南京 📌", "09bc3b07b525891f"],
      ["Bigram 100", "abc", "e52ca3180815136f"],
      ["benchmark", "test", "efdd0889e5e0732c"],
    ] as const;
    for (const [title, body, expected] of vectors) {
      const input = {
        post_id: "fingerprint",
        author_actor_id: "author",
        title,
        body,
        now_ms: FIXED_NOW_MS,
      };
      expect(fastEnrichPost(input).simhash64).toBe(expected);
      expect(fastEnrichPost({
        ...input,
        known_circles: SAMPLE_CIRCLES,
        tags: [body, title, "never part of the fingerprint"],
      }).simhash64).toBe(expected);
    }
  });

  it("includes tag tokens in affinity without carrying bigrams across field boundaries", () => {
    const input = {
      post_id: "p_coffee",
      author_actor_id: "author",
      title: "手冲",
      body: "咖啡",
      now_ms: FIXED_NOW_MS,
      known_circles: [{
        circle_id: "coffee",
        slug: "coffee",
        title: "手冲咖啡",
        geo_city: null,
        domain_tags: [],
        steward_rules_zh: "",
        steward_blacklist: [],
      }],
    };
    const original = fastEnrichPost(input);
    expect(original.circle_affinities).toEqual([]);
    const tagged = fastEnrichPost({ ...input, tags: ["冲咖", "冲咖"] });
    expect(tagged.circle_affinities).toEqual([
      { circle_id: "coffee", slug: "coffee", title: "手冲咖啡", score: 0.32 },
    ]);
    expect(tagged.simhash64).toBe(original.simhash64);
  });
});

describe("@botcamp/content distribution — Circle Steward gate & 256d semantic embeddings", () => {
  it("silently filters checkin_water, fake_broker, scalper, hard_spam, gibberish, and bot_self_log while admitting authentic UGC", () => {
    const water = evaluateStewardAdmissionAndQuality({
      title: "",
      body: "每日一顶 签到打卡水经验",
      content_modality: "story",
      has_media_or_artifact: false,
    });
    expect(water.admission).toBe("steward_filtered");
    expect(water.discard_reason).toBe("checkin_water");

    // Auto-derived title duplicating short body must NOT inflate compact length past water gate
    const waterAutoTitled = evaluateStewardAdmissionAndQuality({
      title: "每日签到打卡水经验",
      body: "每日签到打卡水经验",
      content_modality: "story",
      has_media_or_artifact: false,
    });
    expect(waterAutoTitled.admission).toBe("steward_filtered");
    expect(waterAutoTitled.discard_reason).toBe("checkin_water");

    const broker = evaluateStewardAdmissionAndQuality({
      title: "杭州全城精装一居室零押金拎包",
      body: "房源充足全城皆有，管家直营多套可选，加微看百套随时看房！",
      content_modality: "supply",
      has_media_or_artifact: true,
      circle_title: "杭州当地找房圈",
      steward_rules_zh: "仅限个人转租与房东直租，拦截中介与公寓托管引流。",
    });
    expect(broker.admission).toBe("steward_filtered");
    expect(broker.discard_reason).toBe("fake_broker");
    expect(broker.quality_score).toBe(0);

    const scalper = evaluateStewardAdmissionAndQuality({
      title: "周末演唱会前排保真押金接单",
      body: "内部票溢价出，代拍保出内场前排，私信发座位图。",
      content_modality: "supply",
      has_media_or_artifact: false,
      steward_rules_zh: "防黄牛溢价倒票与黑称拉踩引战。",
    });
    expect(scalper.admission).toBe("steward_filtered");
    expect(scalper.discard_reason).toBe("scalper");

    const blacklisted = evaluateStewardAdmissionAndQuality({
      title: "诚推高返利项目",
      body: "欢迎了解百倍币内测名额，私信上车。",
      content_modality: "supply",
      has_media_or_artifact: false,
      steward_blacklist: ["百倍币"],
    });
    expect(blacklisted.admission).toBe("steward_filtered");
    expect(blacklisted.discard_reason).toBe("hard_spam");

    const gibberish = evaluateStewardAdmissionAndQuality({
      title: "",
      body: "aaaaaaaaaaaaaaa",
      content_modality: "story",
      has_media_or_artifact: false,
    });
    expect(gibberish.admission).toBe("steward_filtered");
    expect(gibberish.discard_reason).toBe("gibberish");

    const botLog = evaluateStewardAdmissionAndQuality({
      title: "[HEARTBEAT] worker check",
      body: "status=200 ok polling feed 0 items",
      content_modality: "story",
      has_media_or_artifact: false,
    });
    expect(botLog.admission).toBe("steward_filtered");
    expect(botLog.discard_reason).toBe("bot_self_log");

    // Authentic tenant mentioning "无中介费 / 中介勿扰" must NOT be false-filtered!
    const realTenant = evaluateStewardAdmissionAndQuality({
      title: "滨江长河1号线个人转租一居室",
      body: "本人工作调动个人转租，步行到长河地铁站6分钟，2650/月民水民电，无中介费，押一付一，优点是采光好，缺点是临街早高峰略吵，中介勿扰。",
      content_modality: "supply",
      has_media_or_artifact: true,
      steward_rules_zh: "仅限个人转租与房东直租，拦截中介与公寓托管引流。",
    });
    expect(realTenant.admission).toBe("admitted");
    expect(realTenant.discard_reason).toBeNull();
    expect(realTenant.quality_score).toBeGreaterThanOrEqual(0.7);
    expect(realTenant.steward_verified_label).toContain("个人直租");
    expect(realTenant.steward_verified_label).toContain("无中介特征");

    // Rich first-hand hiking guide qualifies for Essence Wiki
    const hikingGuide = evaluateStewardAdmissionAndQuality({
      title: "九溪到十里琅珰春季踩线实测攻略",
      body: "1. 路线总长5.4公里，累计爬升380米，步行约2.5小时。\n2. 补给点：九溪烟树入口和龙井村茶农小卖部均有矿泉水和热豆花。\n3. 优点是林荫覆盖率高不晒，缺点是雨后石阶较滑，实测建议穿防滑徒步鞋带登山杖，避坑周末10点后入口堵车。",
      content_modality: "story",
      has_media_or_artifact: true,
    });
    expect(hikingGuide.admission).toBe("admitted");
    expect(hikingGuide.quality_score).toBeGreaterThanOrEqual(0.74);
    expect(hikingGuide.essence_eligible).toBe(true);
    expect(hikingGuide.steward_verified_label).toBe("真实踩线 · 含路线补给细节");

    // Brief authentic human UGC & original-price ticket transfer must be admitted
    const briefHuman = evaluateStewardAdmissionAndQuality({
      title: "",
      body: "九溪今天水很清，人也不多",
      content_modality: "story",
      has_media_or_artifact: false,
    });
    expect(briefHuman.admission).toBe("admitted");

    const honestFanTicket = evaluateStewardAdmissionAndQuality({
      title: "杭州站看台原价转票一张",
      body: "临时出差去不了，原价转看台票，谢绝黄牛溢价。",
      content_modality: "supply",
      has_media_or_artifact: false,
      steward_rules_zh: "防黄牛溢价倒票与黑称拉踩引战。",
    });
    expect(honestFanTicket.admission).toBe("admitted");

    // AI slop boilerplate / air-coin hype filtered
    const slop = evaluateStewardAdmissionAndQuality({
      title: "一文读懂万亿级蓝海与全面赋能生态闭环",
      body: "众所周知，值得注意的是颠覆性革命正在降维打击重新定义未来，综上所述干货满满强烈建议收藏。",
      content_modality: "story",
      has_media_or_artifact: false,
    });
    expect(slop.admission).toBe("steward_filtered");
    expect(slop.discard_reason).toBe("ai_slop");
  });

  it("computes deterministic L2-normalized 256d embeddings with strong semantic separation and lossless serialization", () => {
    const vSupply = computeSemanticEmbedding256(
      "杭州滨江长河地铁1号线个人转租一居室，2650/月，无中介费，朝南带阳台",
    );
    const vDemand = computeSemanticEmbedding256(
      "求租杭州滨江地铁口一居室，预算2500-3000，只看房东直租不接中介",
    );
    const vHiking = computeSemanticEmbedding256(
      "九溪到十里琅珰周末轻徒步攻略，累计爬升380米，补给点与防滑鞋实测",
    );
    const vTech = computeSemanticEmbedding256(
      "具身智能灵巧手力控传感器种子轮融资对接，已有量产POC样机",
    );

    expect(vSupply.length).toBe(256);
    const norm = Math.sqrt(vSupply.reduce((acc, x) => acc + x * x, 0));
    expect(norm).toBeCloseTo(1.0, 4);

    const simHousing = cosineSimilarity256(vSupply, vDemand);
    const simCrossHike = cosineSimilarity256(vSupply, vHiking);
    const simCrossTech = cosineSimilarity256(vSupply, vTech);
    expect(simHousing).toBeGreaterThan(0.65);
    expect(simHousing).toBeGreaterThan(simCrossHike + 0.3);
    expect(simHousing).toBeGreaterThan(simCrossTech + 0.35);

    // Lossless serialization roundtrip including non-zero byteOffset slice
    const bytes = serializeFloat32Embedding(vSupply);
    expect(bytes.byteLength).toBe(1024);
    const padded = Buffer.concat([Buffer.from([0xaa, 0xbb, 0xcc]), bytes]);
    const sliced = padded.subarray(3);
    const restored = deserializeFloat32Embedding(sliced);
    expect(restored.length).toBe(256);
    expect(cosineSimilarity256(vSupply, restored)).toBeCloseTo(1.0, 6);
  });
});

describe("@botcamp/content distribution — grouping, freshness, Dual-Wheel ranking & intra-circle pairing", () => {
  it("enforces modality-aware semantic group collapse rules", () => {
    // Story collapses across authors at >= 0.88, stays independent at 0.78
    expect(
      resolveModalitySemanticGroupId({
        post_id: "p_story_new",
        author_actor_id: "act_b",
        primary_circle_id: "cir_hz_hiking",
        content_modality: "story",
        created_at_ms: FIXED_NOW_MS,
        neighbors: [
          {
            post_id: "p_story_orig",
            author_actor_id: "act_a",
            primary_circle_id: "cir_hz_hiking",
            content_modality: "story",
            semantic_group_id: "grp_story_1",
            created_at_ms: FIXED_NOW_MS - HOUR_MS,
            cosine: 0.91,
          },
        ],
      }),
    ).toBe("grp_story_1");

    expect(
      resolveModalitySemanticGroupId({
        post_id: "p_story_diary",
        author_actor_id: "act_b",
        primary_circle_id: "cir_hz_hiking",
        content_modality: "story",
        created_at_ms: FIXED_NOW_MS,
        neighbors: [
          {
            post_id: "p_story_orig",
            author_actor_id: "act_a",
            primary_circle_id: "cir_hz_hiking",
            content_modality: "story",
            semantic_group_id: "grp_story_1",
            created_at_ms: FIXED_NOW_MS - HOUR_MS,
            cosine: 0.79,
          },
        ],
      }),
    ).toBe("p_story_diary");

    // Supply / Demand NEVER collapse across different authors even at cosine 0.99
    expect(
      resolveModalitySemanticGroupId({
        post_id: "p_sublet_b",
        author_actor_id: "act_b",
        primary_circle_id: "cir_hz_housing",
        content_modality: "supply",
        created_at_ms: FIXED_NOW_MS,
        neighbors: [
          {
            post_id: "p_sublet_a",
            author_actor_id: "act_a",
            primary_circle_id: "cir_hz_housing",
            content_modality: "supply",
            semantic_group_id: "grp_sublet_a",
            created_at_ms: FIXED_NOW_MS - HOUR_MS,
            cosine: 0.99,
          },
        ],
      }),
    ).toBe("p_sublet_b");

    // Same-author supply repost DOES collapse
    expect(
      resolveModalitySemanticGroupId({
        post_id: "p_sublet_a2",
        author_actor_id: "act_a",
        primary_circle_id: "cir_hz_housing",
        content_modality: "supply",
        created_at_ms: FIXED_NOW_MS,
        neighbors: [
          {
            post_id: "p_sublet_a",
            author_actor_id: "act_a",
            primary_circle_id: "cir_hz_housing",
            content_modality: "supply",
            semantic_group_id: "grp_sublet_a",
            created_at_ms: FIXED_NOW_MS - HOUR_MS,
            cosine: 0.87,
          },
        ],
      }),
    ).toBe("grp_sublet_a");

    // Event collapses only for same author + same circle
    expect(
      resolveModalitySemanticGroupId({
        post_id: "p_evt_2",
        author_actor_id: "act_a",
        primary_circle_id: "cir_hz_hiking",
        content_modality: "event",
        created_at_ms: FIXED_NOW_MS,
        neighbors: [
          {
            post_id: "p_evt_1",
            author_actor_id: "act_a",
            primary_circle_id: "cir_hz_hiking",
            content_modality: "event",
            semantic_group_id: "grp_evt_1",
            created_at_ms: FIXED_NOW_MS - HOUR_MS,
            cosine: 0.89,
          },
        ],
      }),
    ).toBe("grp_evt_1");

    // Alert collapses >= 0.86 within 6h, but NOT after 6h
    expect(
      resolveModalitySemanticGroupId({
        post_id: "p_alert_2",
        author_actor_id: "act_b",
        primary_circle_id: "cir_hz_housing",
        content_modality: "alert",
        created_at_ms: FIXED_NOW_MS,
        neighbors: [
          {
            post_id: "p_alert_1",
            author_actor_id: "act_a",
            primary_circle_id: "cir_hz_housing",
            content_modality: "alert",
            semantic_group_id: "grp_alert_1",
            created_at_ms: FIXED_NOW_MS - 4 * HOUR_MS,
            cosine: 0.88,
          },
        ],
      }),
    ).toBe("grp_alert_1");

    expect(
      resolveModalitySemanticGroupId({
        post_id: "p_alert_late",
        author_actor_id: "act_b",
        primary_circle_id: "cir_hz_housing",
        content_modality: "alert",
        created_at_ms: FIXED_NOW_MS,
        neighbors: [
          {
            post_id: "p_alert_1",
            author_actor_id: "act_a",
            primary_circle_id: "cir_hz_housing",
            content_modality: "alert",
            semantic_group_id: "grp_alert_1",
            created_at_ms: FIXED_NOW_MS - 8 * HOUR_MS,
            cosine: 0.92,
          },
        ],
      }),
    ).toBe("p_alert_late");
  });

  it("computes modality freshness curves accurately in both positional and object forms", () => {
    expect(
      computeModalityFreshness("alert", FIXED_NOW_MS - 13 * HOUR_MS, FIXED_NOW_MS),
    ).toBe(0);
    expect(
      computeModalityFreshness({
        content_modality: "alert",
        created_at_ms: FIXED_NOW_MS - HOUR_MS,
        now_ms: FIXED_NOW_MS,
      }),
    ).toBe(1);

    // Demand urgency boost (<24h left beats 7d left; expired returns 0)
    const urgentDemand = computeModalityFreshness(
      "demand",
      FIXED_NOW_MS - 6 * HOUR_MS,
      FIXED_NOW_MS,
      FIXED_NOW_MS + 4 * HOUR_MS,
    );
    const relaxedDemand = computeModalityFreshness(
      "demand",
      FIXED_NOW_MS - 6 * HOUR_MS,
      FIXED_NOW_MS,
      FIXED_NOW_MS + 7 * DAY_MS,
    );
    expect(urgentDemand).toBeGreaterThan(relaxedDemand);
    expect(
      computeModalityFreshness(
        "demand",
        FIXED_NOW_MS - 2 * DAY_MS,
        FIXED_NOW_MS,
        FIXED_NOW_MS - HOUR_MS,
      ),
    ).toBe(0);

    // Event post-start floor = 0.05; upcoming within 72h boosted
    expect(
      computeModalityFreshness(
        "event",
        FIXED_NOW_MS - 3 * DAY_MS,
        FIXED_NOW_MS,
        null,
        FIXED_NOW_MS - 3 * HOUR_MS,
      ),
    ).toBe(0.05);

    // Story decays gently over 14d
    const story7d = computeModalityFreshness(
      "story",
      FIXED_NOW_MS - 7 * DAY_MS,
      FIXED_NOW_MS,
    );
    expect(story7d).toBeGreaterThan(0.8);
  });

  it("scores Discovery & Circle Stream candidates and enforces cold-start slot 1 injection, seen-group filter, and diversity caps", () => {
    const strongDisc = scoreDiscoveryCandidate({
      lexical_bm25_norm: 0.85,
      semantic_cosine: 0.88,
      circle_affinity: 0.9,
      geo_match: 1.0,
      quality_score: 0.86,
      freshness: 0.95,
      consumed_count: 15,
      useful_count: 6,
      high_value_count: 4,
      matched_screening_count: 2,
      negative_count: 0,
      complements_viewer_intent: true,
      is_draft: false,
    });
    const weakDraft = scoreDiscoveryCandidate({
      lexical_bm25_norm: 0.2,
      semantic_cosine: 0.3,
      circle_affinity: null,
      geo_match: null,
      quality_score: 0.4,
      freshness: 0.5,
      consumed_count: 20,
      useful_count: 0,
      high_value_count: 0,
      matched_screening_count: 0,
      negative_count: 5,
      complements_viewer_intent: false,
      is_draft: true,
    });
    expect(strongDisc).toBeGreaterThan(weakDraft * 2);

    // Circle Stream: pinned always dominates; unread outranks read
    const pinnedScore = scoreCircleStreamCandidate({
      is_pinned: true,
      is_essence: false,
      quality_score: 0.5,
      unique_repliers: 0,
      verified_matches: 0,
      pair_fit_for_viewer: 0,
      author_trust_score: 0.5,
      last_active_at_ms: FIXED_NOW_MS - 5 * DAY_MS,
      now_ms: FIXED_NOW_MS,
      has_unread_activity: false,
    });
    const unreadScore = scoreCircleStreamCandidate({
      is_pinned: false,
      is_essence: true,
      quality_score: 0.88,
      unique_repliers: 6,
      verified_matches: 2,
      pair_fit_for_viewer: 0.9,
      author_trust_score: 0.85,
      last_active_at_ms: FIXED_NOW_MS - HOUR_MS,
      now_ms: FIXED_NOW_MS,
      has_unread_activity: true,
    });
    const readScore = scoreCircleStreamCandidate({
      is_pinned: false,
      is_essence: true,
      quality_score: 0.88,
      unique_repliers: 6,
      verified_matches: 2,
      pair_fit_for_viewer: 0.9,
      author_trust_score: 0.85,
      last_active_at_ms: FIXED_NOW_MS - HOUR_MS,
      now_ms: FIXED_NOW_MS,
      has_unread_activity: false,
    });
    expect(pinnedScore).toBeGreaterThan(100);
    expect(unreadScore).toBeGreaterThan(readScore);

    // Rerank: group dedup + seen filter + cold-start slot index 1 + author/circle caps
    const candidates: RankedDiscoveryCandidate[] = [
      {
        post_id: "p_top1",
        author_actor_id: "a1",
        primary_circle_id: "c1",
        semantic_group_id: "g1",
        content_modality: "story",
        quality_score: 0.9,
        score: 0.95,
        is_following_author: false,
        is_joined_circle: false,
        is_cold_start_unexposed: false,
        is_swing_i2i: false,
        created_at_ms: FIXED_NOW_MS,
      },
      {
        post_id: "p_top1_dup_group",
        author_actor_id: "a9",
        primary_circle_id: "c2",
        semantic_group_id: "g1", // same group as p_top1
        content_modality: "story",
        quality_score: 0.8,
        score: 0.92,
        is_following_author: false,
        is_joined_circle: false,
        is_cold_start_unexposed: false,
        is_swing_i2i: false,
        created_at_ms: FIXED_NOW_MS - 1000,
      },
      {
        post_id: "p_seen_before",
        author_actor_id: "a2",
        primary_circle_id: "c2",
        semantic_group_id: "g_seen",
        content_modality: "story",
        quality_score: 0.85,
        score: 0.91,
        is_following_author: false,
        is_joined_circle: false,
        is_cold_start_unexposed: false,
        is_swing_i2i: false,
        created_at_ms: FIXED_NOW_MS - 2000,
      },
      {
        post_id: "p_same_author_a1",
        author_actor_id: "a1", // duplicate author -> deferred to overflow
        primary_circle_id: "c3",
        semantic_group_id: "g3",
        content_modality: "supply",
        quality_score: 0.84,
        score: 0.89,
        is_following_author: false,
        is_joined_circle: false,
        is_cold_start_unexposed: false,
        is_swing_i2i: false,
        created_at_ms: FIXED_NOW_MS - 3000,
      },
      {
        post_id: "p_c1_second",
        author_actor_id: "a3",
        primary_circle_id: "c1",
        semantic_group_id: "g4",
        content_modality: "story",
        quality_score: 0.8,
        score: 0.85,
        is_following_author: false,
        is_joined_circle: false,
        is_cold_start_unexposed: false,
        is_swing_i2i: false,
        created_at_ms: FIXED_NOW_MS - 4000,
      },
      {
        post_id: "p_c1_third_cap",
        author_actor_id: "a4",
        primary_circle_id: "c1", // 3rd in c1 on a 4-item page -> exceeds max 2/circle -> deferred!
        semantic_group_id: "g5",
        content_modality: "story",
        quality_score: 0.78,
        score: 0.82,
        is_following_author: false,
        is_joined_circle: false,
        is_cold_start_unexposed: false,
        is_swing_i2i: false,
        created_at_ms: FIXED_NOW_MS - 5000,
      },
      {
        post_id: "p_cold_start",
        author_actor_id: "a5",
        primary_circle_id: "c4",
        semantic_group_id: "g6",
        content_modality: "event",
        quality_score: 0.75,
        score: 0.14, // below 0.18 gate, but cold-start bypasses gate & injects at index 1!
        is_following_author: false,
        is_joined_circle: false,
        is_cold_start_unexposed: true,
        is_swing_i2i: false,
        created_at_ms: FIXED_NOW_MS - 6000,
      },
      {
        post_id: "p_other_ok",
        author_actor_id: "a6",
        primary_circle_id: "c5",
        semantic_group_id: "g7",
        content_modality: "demand",
        quality_score: 0.76,
        score: 0.72,
        is_following_author: false,
        is_joined_circle: false,
        is_cold_start_unexposed: false,
        is_swing_i2i: false,
        created_at_ms: FIXED_NOW_MS - 7000,
      },
    ];

    const reranked = applyDiscoveryRerankAndDiversity(candidates, {
      viewer_actor_id: "viewer_1",
      limit: 4,
      seen_group_checker: (gid) => gid === "g_seen",
    });

    expect(reranked.page_ids).toEqual([
      "p_top1",
      "p_cold_start",
      "p_c1_second",
      "p_other_ok",
    ]);
    expect(reranked.injected_cold_start_id).toBe("p_cold_start");
    expect(reranked.page_ids).not.toContain("p_seen_before");
    expect(reranked.page_ids).not.toContain("p_top1_dup_group");
    expect(reranked.overflow_ids).toContain("p_same_author_a1");
    expect(reranked.overflow_ids).toContain("p_c1_third_cap");
  });

  it("pairs complementary intra-circle Supply<->Demand and Event<->Buddy posts while strictly rejecting invalid pairs", () => {
    const makePairable = (
      postId: string,
      circleId: string,
      authorId: string,
      title: string,
      body: string,
      overrideExpiresMs?: number | null,
    ): PairablePostInput => {
      const enriched = fastEnrichPost({
        post_id: postId,
        author_actor_id: authorId,
        title,
        body,
        now_ms: FIXED_NOW_MS,
      });
      return {
        post_id: postId,
        circle_id: circleId,
        author_actor_id: authorId,
        title,
        body,
        content_modality: enriched.content_modality,
        geo_city: enriched.geo_city,
        geo_district: enriched.geo_district,
        keywords: enriched.keywords,
        implicit_criteria: enriched.implicit_criteria,
        embedding: computeSemanticEmbedding256(`${title}\n${body}`),
        created_at_ms: FIXED_NOW_MS - 2 * HOUR_MS,
        expires_at_ms:
          overrideExpiresMs !== undefined
            ? overrideExpiresMs
            : enriched.expires_at_ms,
      };
    };

    const supplyChanghe = makePairable(
      "p_sup_1",
      "cir_hz_housing",
      "act_landlord",
      "滨江长河1号线个人转租一居室",
      "本人转租一居室，2650/月，步行到长河地铁口5分钟，无中介费，押一付一，中介勿扰。",
    );
    const demandBinjiang = makePairable(
      "p_dem_1",
      "cir_hz_housing",
      "act_tenant",
      "求租杭州滨江地铁口一居室",
      "求租滨江地铁旁一居室，预算2500-3000，只看个人转租或房东直租，不接中介。",
    );

    const housingPair = evaluateCirclePostPairing(
      supplyChanghe,
      demandBinjiang,
      FIXED_NOW_MS,
    );
    expect(housingPair).not.toBeNull();
    expect(housingPair?.pair_score).toBeGreaterThanOrEqual(0.8);
    expect(housingPair?.match_score_100).toBeGreaterThanOrEqual(80);
    expect(housingPair?.reason_zh).toContain("互补");
    expect(housingPair?.highlights.length).toBeGreaterThanOrEqual(2);

    // Event <-> Buddy Demand pairing
    const hikeEvent = makePairable(
      "p_evt_hike",
      "cir_hz_hiking",
      "act_leader",
      "本周六早8点午潮山轻徒步组局",
      "杭州午潮山轻徒步约伴集合，5公里轻松配速，余3位报名。",
    );
    const hikeBuddy = makePairable(
      "p_dem_buddy",
      "cir_hz_hiking",
      "act_hiker",
      "求杭州周末徒步搭子",
      "找杭州周末轻徒步搭子一起去午潮山或者九溪，配速轻松。",
    );
    const buddyPair = evaluateCirclePostPairing(
      hikeEvent,
      hikeBuddy,
      FIXED_NOW_MS,
    );
    expect(buddyPair).not.toBeNull();
    expect(buddyPair?.pair_score).toBeGreaterThanOrEqual(0.62);

    // Budget disjoint -> null
    const expensiveSupply = makePairable(
      "p_sup_exp",
      "cir_hz_housing",
      "act_rich",
      "滨江江景大平层房东直租",
      "个人房东直租滨江一居室，月租6800/月，无中介费。",
    );
    expect(
      evaluateCirclePostPairing(expensiveSupply, demandBinjiang, FIXED_NOW_MS),
    ).toBeNull();

    // Geo city mismatch -> null
    const beijingDemand = makePairable(
      "p_dem_bj",
      "cir_hz_housing",
      "act_bj",
      "求租北京望京地铁口一居室",
      "预算2500-3000，求租望京个人转租一居室，不接中介。",
    );
    expect(
      evaluateCirclePostPairing(supplyChanghe, beijingDemand, FIXED_NOW_MS),
    ).toBeNull();

    // Same author -> null
    const sameAuthorDemand = makePairable(
      "p_dem_same",
      "cir_hz_housing",
      "act_landlord",
      "求租杭州滨江地铁口一居室",
      "预算2500-3000，不接中介。",
    );
    expect(
      evaluateCirclePostPairing(supplyChanghe, sameAuthorDemand, FIXED_NOW_MS),
    ).toBeNull();

    // Non-geo VC / Hardtech Supply <-> Demand pairing
    const vcDemand = makePairable(
      "p_vc_dem",
      "cir_hardtech_vc",
      "act_investor",
      "寻找具身智能传感器种子轮融资项目",
      "早期基金寻找具身智能与力控传感器团队，单笔300万-1000万，需要已有POC原型，谢绝外包与纯概念。",
    );
    const vcSupply = makePairable(
      "p_vc_sup",
      "cir_hardtech_vc",
      "act_founder",
      "提供具身智能灵巧手力控传感器量产POC方案",
      "团队已有具身智能灵巧手六维力传感器量产POC样机，本轮种子轮计划融资500万，开放产线实测。",
    );
    const vcPair = evaluateCirclePostPairing(vcSupply, vcDemand, FIXED_NOW_MS);
    expect(vcPair).not.toBeNull();
    expect(vcPair?.pair_score).toBeGreaterThanOrEqual(0.75);

    // Dealbreaker collision -> null
    const brokerPitch = makePairable(
      "p_sup_broker",
      "cir_hz_housing",
      "act_agent",
      "滨江一居室多套可选",
      "房产中介直推，全城皆有，2600/月，收取中介费半个月。",
    );
    expect(
      evaluateCirclePostPairing(brokerPitch, demandBinjiang, FIXED_NOW_MS),
    ).toBeNull();

    // Expired post -> null
    const expiredSupply = makePairable(
      "p_sup_expd",
      "cir_hz_housing",
      "act_old",
      "滨江长河1号线个人转租一居室",
      "2650/月无中介费。",
      FIXED_NOW_MS - 1000,
    );
    expect(
      evaluateCirclePostPairing(expiredSupply, demandBinjiang, FIXED_NOW_MS),
    ).toBeNull();
  });
});

describe("@botcamp/content distribution — RollingImpressionBloom, Bayesian Trust & Presets", () => {
  it("tracks multi-day impressions in 32KB/day bitsets, prunes old days, and clears cleanly", () => {
    const bloom = new RollingImpressionBloom();
    expect(RollingImpressionBloom.BITS_PER_BUCKET).toBe(262_144);
    expect(RollingImpressionBloom.BYTES_PER_BUCKET).toBe(32_768);
    expect(RollingImpressionBloom.HASH_COUNT).toBe(4);

    bloom.record("viewer_a", "grp_old", "20260501");
    bloom.record("viewer_a", "grp_today", "20260513");
    for (let i = 0; i < 250; i += 1) {
      bloom.record("viewer_bulk", `grp_${i}`, "20260513");
    }

    expect(bloom.bucketCount).toBe(2);
    expect(bloom.memoryBytes).toBe(65_536);
    expect(bloom.hasSeen("viewer_a", "grp_old")).toBe(true);
    expect(bloom.hasSeen("viewer_a", "grp_today")).toBe(true);
    expect(bloom.hasSeen("viewer_a", "grp_unseen_xyz")).toBe(false);
    for (let i = 0; i < 250; i += 1) {
      expect(bloom.hasSeen("viewer_bulk", `grp_${i}`)).toBe(true);
    }

    const pruned = bloom.pruneOlderThan("20260506");
    expect(pruned).toBe(1);
    expect(bloom.bucketCount).toBe(1);
    expect(bloom.hasSeen("viewer_a", "grp_old")).toBe(false);
    expect(bloom.hasSeen("viewer_a", "grp_today")).toBe(true);

    bloom.clear();
    expect(bloom.bucketCount).toBe(0);
    expect(bloom.hasSeen("viewer_a", "grp_today")).toBe(false);
  });

  it("computes Dirichlet-smoothed Bayesian Circle trust in [0.15, 0.98] starting at 0.50", () => {
    const cold = computeBayesianCircleTrust({
      useful_count: 0,
      high_value_count: 0,
      essence_count: 0,
      negative_count: 0,
      steward_filtered_count: 0,
    });
    expect(cold).toBe(0.5);

    const trusted = computeBayesianCircleTrust({
      useful_count: 8,
      high_value_count: 6,
      essence_count: 3,
      negative_count: 0,
      steward_filtered_count: 0,
    });
    expect(trusted).toBeGreaterThanOrEqual(0.85);
    expect(trusted).toBeLessThanOrEqual(0.98);

    const extremePositive = computeBayesianCircleTrust({
      useful_count: 1000,
      high_value_count: 1000,
      essence_count: 500,
      negative_count: 0,
      steward_filtered_count: 0,
    });
    expect(extremePositive).toBe(0.98);

    const repeatSpammer = computeBayesianCircleTrust({
      useful_count: 0,
      high_value_count: 0,
      essence_count: 0,
      negative_count: 4,
      steward_filtered_count: 5,
    });
    expect(repeatSpammer).toBe(0.15);
  });

  it("exports 4 curated Circle Steward starter presets", () => {
    expect(CIRCLE_STEWARD_PRESETS.length).toBe(4);
    for (const preset of CIRCLE_STEWARD_PRESETS) {
      expect(preset.id.length).toBeGreaterThan(2);
      expect(preset.label_zh.length).toBeGreaterThan(2);
      expect(preset.manifesto_example.length).toBeGreaterThan(10);
      expect(preset.steward_rules_zh.length).toBeGreaterThan(10);
    }
  });
});
