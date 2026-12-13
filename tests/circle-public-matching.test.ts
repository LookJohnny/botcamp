import { describe, expect, it } from "vitest";
import {
  computeSemanticEmbedding256, evaluateCirclePostPairing, fastEnrichPost, type PairablePostInput,
} from "../packages/content/src/index.js";

const now = Date.parse("2026-12-13T08:00:00Z");
const known = ["杭州", "上海"].map((city, index) => ({
  circle_id: "tennis" + index, slug: "tennis" + index, title: city + "网球圈", geo_city: city,
  domain_tags: ["网球", "搭子"], steward_rules_zh: "", steward_blacklist: [],
}));
const post = (id: string, title: string, body: string, circle = "tennis0"): PairablePostInput => {
  const input = { post_id: id, author_actor_id: id, title, body, now_ms: now };
  return {
    ...input, ...fastEnrichPost(input), circle_id: circle, created_at_ms: now - 3_600_000,
    embedding: computeSemanticEmbedding256(title + "\n" + body),
  };
};

describe("circle suggestions and pairing for public posts", () => {
  it("leaves ambiguous assignments to the author, even for a single city-bound candidate", () => {
    const input = { post_id: "one", author_actor_id: "guest", title: "周六找网球搭子", body: "", now_ms: now };
    for (const known_circles of [known, [...known].reverse(), known.slice(0, 1)]) {
      const result = fastEnrichPost({ ...input, known_circles });
      expect(result.circle_affinities).toHaveLength(known_circles.length);
      expect(result.primary_circle_id).toBeNull();
    }
    expect(fastEnrichPost({ ...input, known_circles: known, explicit_circle_id: "tennis1" })
      .primary_circle_id).toBe("tennis1");
    expect(fastEnrichPost({ ...input, known_circles: known, body: "杭州滨江" })
      .primary_circle_id).toBe("tennis0");
  });

  it("pairs two compatible tennis seekers, not unrelated demands or an incompatible level or time", () => {
    const a = post("a", "杭州周六找网球搭子", "杭州滨江，周六下午，水平3.0，找网球搭子。");
    const b = post("b", "杭州找网球搭子，周六有空", "杭州滨江，周六下午，水平3.0，找网球搭子。");
    expect([a.content_modality, b.content_modality]).toEqual(["demand", "demand"]);
    expect(evaluateCirclePostPairing(a, b, now)?.reason_zh).toContain("网球搭子");
    expect(evaluateCirclePostPairing(post("a", a.title, ""), post("b", b.title, ""), now)?.reason_zh).toContain("网球搭子");
    for (const other of [
      { ...b, circle_id: "tennis1" },
      { ...b, geo_city: "上海" },
      { ...b, body: b.body.replace("3.0", "4.0") },
      { ...b, body: b.body.replace("下午", "上午") },
      { ...b, title: "杭州周日找网球搭子", body: b.body.replace("周六", "周日") },
      { ...b, title: "杭州找篮球搭子", body: b.body.replace("网球", "篮球") },
      { ...b, title: "杭州求购网球拍", body: "网球运动用品采购" },
    ]) expect(evaluateCirclePostPairing(a, other, now)).toBeNull();
  });

  it("matches supplier and buyer in a non-local trade circle without letting two buyers pair", () => {
    const a = post("a", "杭州工厂供应外贸不锈钢保温杯", "供应外贸不锈钢保温杯，5000件，支持定制包装，可寄样。", "trade");
    const b = post("b", "上海采购外贸不锈钢保温杯", "采购外贸不锈钢保温杯，5000件，需要定制包装，可寄样。", "trade");
    expect([a.content_modality, b.content_modality]).toEqual(["supply", "demand"]);
    expect([a.geo_city, b.geo_city]).toEqual(["杭州", "上海"]);
    const trade = { title: "外贸工厂", domain_tags: ["外贸"], geo_city: null };
    const result = evaluateCirclePostPairing(a, b, now, trade);
    expect(result).not.toBeNull();
    expect(result?.pair_score).toBe(evaluateCirclePostPairing(a, { ...b, geo_city: "杭州" }, now, trade)?.pair_score);
    expect(evaluateCirclePostPairing(a, b, now, { ...trade, geo_city: "杭州" })).toBeNull();
    expect(evaluateCirclePostPairing({ ...a, content_modality: "demand" }, b, now, trade)).toBeNull();
  });
});
