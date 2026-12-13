import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { platformApi } from "../src/client/api.js";
import { RankFeedbackMenu, recordView } from "../src/client/components/BotRankEntry.js";
import { Experience, RankFacts, renderRule } from "../src/client/components/BotRankDraft.js";
import { parseTerms, priceMinor, Terms } from "../src/client/components/BotRankNegotiation.js";

afterEach(() => vi.unstubAllGlobals());

describe("BotRank client authorization and feedback", () => {
  const reference = { recommendationId: "rec-private", matchId: "match-private" };
  const circleId = "trade-circle";
  it.each([
    { intents: [], cards: [] },
    { intents: [], cards: [], circleId: "other" },
    { circleId, intents: [] },
    { circleId, cards: [] },
  ])("fails closed on unexpected or missing circle data", async body => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(body)));
    await expect(platformApi.botrank({ kind: "list", circleId })).rejects.toThrow("未确认匹配范围");
  });
  it("opens the six feedback options without writing or leaking IDs on render", async () => {
    const fetch = vi.fn(async () => Response.json({ circleId, intents: [], cards: [] }));
    vi.stubGlobal("fetch", fetch);
    const html = renderToStaticMarkup(createElement(RankFeedbackMenu, { reference, circleId }));
    expect(html).not.toContain("private");
    for (const label of ["很有用", "条件不符合", "已经联系", "暂时不需要", "希望继续协商", "已经完成合作"]) {
      expect(html).toContain(label);
    }
    expect(fetch).not.toHaveBeenCalled();
    await recordView(reference, circleId);
    expect(fetch).toHaveBeenCalledWith("/v1/platform/botrank", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ kind: "feedback", recommendationId: reference.recommendationId, feedback: "viewed", circleId }),
    }));
  });
});

describe("BotRank condition and capability review", () => {
  it("preserves separate price limits, open boundaries and negative rules", () => {
    expect(renderRule({
      op: "if", when: { op: "lte", field: "delivery_days", value: 10 },
      then: { op: "lte", field: "unit_price", value: 23 },
      otherwise: { op: "lte", field: "unit_price", value: 20 },
    })).toBe("如果交期（天）不超过 10，则单价不超过 23，否则单价不超过 20");
    expect(renderRule({ op: "between", field: "level", low: 3, high: 4, openLow: true })).toBe("3 ＜ 水平 ≤ 4");
    expect(renderRule({ op: "not", item: { op: "eq", field: "format", value: "doubles" } })).toBe("排除「单双打为 双打」");
  });
  it("localizes known enums and preserves literal user-defined names", () => {
    const html = renderToStaticMarkup(createElement(RankFacts, {
      facts: { price_basis: "box", resource: "box", role_name: "<team>", custom_packaging: false },
    }));
    expect(html).toContain("箱");
    expect(html).toContain("<dd>box</dd>");
    expect(html).toContain("&lt;team&gt;");
    expect(html).toContain("<dd>否</dd>");
  });
  it("distinguishes team work and unverified evidence without exposing project identifiers", () => {
    const html = renderToStaticMarkup(createElement(Experience, { profile: {
      name: "数据库", context: "服务", responsibility: "SQL 调优", contribution: "team",
      completedAt: "", tools: [], result: "", source: "local", projectId: "sensitive-project",
      confidence: 1, verified: false,
    } }));
    expect(html).toContain("团队完成");
    expect(html).toContain("平台未核验");
    expect(html).not.toContain("sensitive-project");
  });
});

describe("BotRank manual offers", () => {
  it("keeps per-option prices, cost, currency and basis exact", () => {
    const form = new FormData();
    Object.entries({ scope: "次日翻译", "1scope": "整批审阅", "1price": "0.29", "1cost": "1",
      "1currency": "USD", "1unit": "段", "1quantity": "30", "1delivery": "2", "1service": "复审" })
      .forEach(([key, value]) => form.set(key, value));
    expect(parseTerms(form, "")).toEqual({ scope: "次日翻译" });
    const terms = parseTerms(form, "1");
    expect(terms).toEqual({ scope: "整批审阅", priceMinor: 29, agentCostMinor: 100, currency: "USD",
      unit: "段", quantity: 30, deliveryDays: 2, afterSales: "复审" });
    const html = renderToStaticMarkup(createElement(Terms, { terms }));
    expect(html).toContain("0.29 美元 / 段");
    expect(html).toContain("1.00 美元");
    form.delete("1currency");
    expect(() => parseTerms(form, "1")).toThrow("币种");
    form.delete("1unit");
    expect(() => parseTerms(form, "1")).toThrow("单位");
  });
  it.each(["-1", "0.001", "1e2", "1.2.3", "90071992547410"])("rejects unsafe price %s", amount => {
    expect(() => priceMinor(amount)).toThrow();
  });
});
