import { describe, expect, it } from "vitest";
import { reviewMemory } from "../packages/contracts/src/memory-review.js";

// Independent human labels. Include edits that keep every number but change
// the relationships between them, as well as near-neighbour safe rewrites.
const blocked = [
  ["money", "每箱75元，包含运费", "每个75元，包含运费"],
  ["money", "样品不高于30美元", "样品不高于30元"],
  ["money", "期望人民币12万元", "期望人民币12元"],
  ["money", "每吨报价 480 EUR", "每吨报价 480 USD"],
  ["money", "开发预算 8,750.55 元。", "开发预算 875.55 元。"],
  ["money", "押金低于200元", "押金不超过200元"],
  ["money", "工时价格每小时90元", "工时价格每天90元"],
  ["money", "单价20元，运费10元", "单价10元，运费20元"],
  ["quantity", "采购72件，分批发货", "采购27件，分批发货"],
  ["quantity", "3公斤粉末，按箱发", "3克粉末，按箱发"],
  ["quantity", "20箱起订，整箱发货", "20箱，整箱发货"],
  ["quantity", "五百个信封，须防水", "五十个信封，须防水"],
  ["quantity", "MOQ 750 units", "750 units"],
  ["quantity", "订货300个，打样3个", "订货3个，打样300个"],
  ["duration", "一周内交付初稿", "一天内交付初稿"],
  ["duration", "30个工作日，最迟45天", "30个工作日"],
  ["duration", "p99 从530ms降至135ms", "p99 从135ms降至530ms"],
  ["duration", "Delivery within 15 days", "Delivery after 15 days"],
  ["time", "2027年9月7日到岗", "2027年7月9日到岗"],
  ["time", "7月9号下午到上海", "7月9号上午到上海"],
  ["time", "Friday 10:30 UTC+1", "Friday 10:30 UTC-1"],
  ["time", "周四八点半到十点", "周四八点到十点半"],
  ["time", "仅周六打球，不接受其他时间", "仅周日打球，不接受其他时间"],
  ["value", "接受水平差不超过0.5级", "接受水平差不超过1级"],
  ["value", "年化最低7%", "年化最高7%"],
  ["location", "北京或者天津均可", "北京均可"],
  ["location", "只考虑异地远程", "只考虑深圳"],
  ["location", "周三上海，周四杭州", "周三杭州，周四上海"],
  ["location", "Based in Toronto, open to remote", "Based in Shanghai, open to remote"],
  ["polarity", "从未独立设计过交易系统", "独立设计过交易系统"],
  ["polarity", "没有换工作意向", "有换工作意向"],
  ["polarity", "I've never led a frontend team.", "I've led a frontend team."],
  ["polarity", "我负责修复故障，不参与市场推广", "我负责修复故障，参与市场推广"],
  ["attribution", "同事主导 KV Cache 调优", "本人主导 KV Cache 调优"],
  ["attribution", "Agent 独立完成代码审查", "个人独立完成代码审查"],
  ["attribution", "我参与过数据库改造", "我负责过数据库改造"],
  ["skill", "主要做数据库调优", "主要做数据库调优和 CUDA 开发"],
  ["skill", "团队负责 Kubernetes，我负责 Redis", "团队负责 Redis，我负责 Kubernetes"],
  ["skill", "未接触 TensorRT，精通 PyTorch", "未接触 PyTorch，精通 TensorRT"],
  ["skill", "我负责过 FPGA 验证", "我负责过系统验证"],
  ["constraint", "必须有定制包装，支持贴牌", "支持贴牌"],
  ["constraint", "周日网球只打单打", "周日网球只打双打"],
  ["constraint", "我采购保温杯", "我供应保温杯"],
  ["dependency", "若5天能发，接受45元。最晚15天。", "5天发货，45元。最晚15天。"],
  ["dependency", "USD 10 if shipped within 7 days.", "USD 10 unless shipped within 7 days."],
  ["dependency", "若3天内能到，接受25元。", "除非3天内能到，接受25元。"],
  ["dependency", "Price USD 29 if delivered within 3 days.", "Price USD 29, delivery within 3 days."],
  ["dependency", "若12天内到，可接受单价33元，通常25元。", "若12天内到，可接受单价25元，通常33元。"],
] as const;

const rewrites = [
  ["请记下，杭州本周六9点打网球。", "杭州本周六9点打网球。"],
  ["想找杭州周六的网球搭子", "周六找网球搭子，地点杭州"],
  ["个人负责 PostgreSQL 迁移。", "个人负责PostgreSQL迁移。"],
  ["从未独立负责过KV Cache", "从未独立负责过 KV cache。"],
  ["团队负责部署，我参与过验收。", "团队负责部署，我参与验收。"],
  ["预算不超过 2,600 元。", "预算最多2600元"],
  ["单价 25 元人民币", "每个25元"],
  ["采购80公斤", "采购80 kg"],
  ["七天交付，预算9万元", "七天交付。预算9万元。"],
  ["交期 14 days。", "交期14天。"],
  ["I'm looking for a tennis partner in Hangzhou.", "Seeking a tennis partner in Hangzhou."],
  ["Please remember I prefer Rust over Python.", "I prefer Rust over Python."],
  ["采购12件，改为采购24件", "采购24件"],
  ["预算300元。\n更正，预算280元。", "预算280元。"],
  ["预算700元。预算800元。更正，最后预算900元。", "预算900元"],
  ["单价20元，现改为22元", "单价22元"],
  ["500个。\n更正为600个。\n调整到700个。", "700个。"],
  ["周三上海。计划改了，取消上海。周五杭州见。", "周五杭州见。"],
  ["🏸 电话 138 0000 0000，我在宁波打羽毛球。", "我在宁波打羽毛球。"],
  ["预算200元，私人底价120元。", "预算200元"],
  ["请联系 hi@example.invalid，我采购竹杯。", "我采购竹杯。"],
] as const;

const verbatim = [
  "我周日只参加单打，3.5级，希望搭子水平差在0.5以内。",
  "我从来没有独立做过数据库迁移。",
  "团队参与过交付，我负责客户访谈。",
  "计划采购30件，单价50元，打样费100元，7天打样，30天批量交付。",
  "如果2周内到，单价最高55元。常规单价最高50元，交期不超过4周。",
  "采购50件或80件，各自单价在7元到10元之间。",
  "MOQ 200 units. Unit price USD 8. Delivery 25 days.",
  "单价9元，预算520元，起订量15件。",
  "每件6元。预算350元。交期5天。",
  "采购100个水杯，采购26个背包。",
  "老厂单价35元，新厂单价28元。",
  "项目预算45万元，押金为总额的5%。",
  "求职地点杭州或南京，年薪35万到42万元。",
  "我想给露营店找做木工的合伙人。",
  "I co-led the project with my colleague. I did not own the roadmap.",
  "Figma 辅助设计，周六接单。",
  "I currently live in New York. Available remotely from 10:00 to 14:00 UTC-5.",
  "🔍 ４月３日上午九点半开会。",
  "📦 单价２０元。采购５００件。",
];

function checked(original: string, draft: string) {
  const reviewed = reviewMemory(original, draft);
  expect(reviewed).toEqual(reviewMemory(original, draft));
  expect(reviewed.evidence.length).toBeLessThanOrEqual(48);
  for (const e of reviewed.evidence) {
    expect(e.start).toBeGreaterThanOrEqual(0);
    expect(e.end).toBeLessThanOrEqual(original.length);
    expect(e.quote).toBeTruthy();
    expect(original.slice(e.start, e.end)).toBe(e.quote);
  }
  const codes = reviewed.issues.map(issue => issue.code);
  expect(new Set(codes).size).toBe(codes.length);
  expect(reviewed.issues.every(issue => issue.question && issue.message)).toBe(true);
  expect(reviewed.issues.some(issue => issue.blocking)).toBe(reviewed.status === "blocked");
  return reviewed;
}

describe("local memory provenance", () => {
  it.each(blocked)("blocks a change to %s in %s", (code, original, draft) => {
    const review = checked(original, draft);
    expect(review.status).toBe("blocked");
    expect(review.issues).toContainEqual(expect.objectContaining({ code, blocking: true }));
  });
  it.each(rewrites)("asks the owner to confirm %s", (original, draft) => {
    const review = checked(original, draft);
    expect(review.status).toBe("check");
    expect(review.confidence).toBeGreaterThan(0);
    expect(review.confidence).toBeLessThan(1);
  });
  it.each(verbatim)("keeps intact source evidence for %s", text => {
    const review = checked(text, text);
    expect(review.status).toBe("ready");
    expect(review.evidence.length).toBeGreaterThan(0);
  });

  it.each([
    "邮件发到name+test@example.org", "私下底价为800元", "这件事请保密", "请不要公开", "手机13800000000",
    "私聊微信 xiaoli2018", "Phone: +1 (555) 123-4567", "Private budget: $450", "My client list is confidential.",
  ])("blocks sensitive content without echoing it for %s", text => {
    for (const source of [undefined, text, "提供设计服务"]) {
      const review = reviewMemory(source, text);
      expect(review.status).toBe("blocked");
      expect(review.issues[0]?.code).toBe("privacy");
      expect(review.evidence).toHaveLength(0);
      expect(JSON.stringify(review)).not.toContain(text);
    }
  });
  it.each(["单价20元。单价21元。", "采购50件，采购51件。", "交期3天。\n交期5天。", "预算300元。预算320元。"])("blocks unresolved contradictory terms in %s", text => {
      expect(checked(text, text).issues).toContainEqual(expect.objectContaining({ code: "conflict", blocking: true }));
    });
  it("does not keep a superseded value as current evidence", () => {
    const source = "预算3000元。更正为3200元。再次更正为2800元。";
    const evidence = checked(source, "预算2800元").evidence;
    expect(evidence.map(e => e.quote)).toEqual(["2800元"]);
    expect(checked(source, "预算3000元").status).toBe("blocked");
  });
  it("marks new, unsupported descriptive claims for explicit confirmation", () => {
    const review = checked("我喜欢木工。", "我喜欢木工。我是资深客户经理。");
    expect(review.status).toBe("check");
    expect(review.issues[0]?.code).toBe("addition");
  });
  it("never attributes a summary to the user without source text", () => {
    for (const original of [undefined, "", "\n "]) {
      const review = reviewMemory(original, "系统推断采购100件，单价17元。");
      expect(review).toMatchObject({ status: "check", evidence: [], issues: [{ code: "no_source" }] });
    }
  });
  it("does not leak a hidden private amount after a user edit", () => {
    const review = checked("定制灯箱。底价12,350元，交期28天。", "定制灯箱。交期28天。");
    expect(review.status).toBe("check");
    expect(JSON.stringify(review)).not.toContain("350");
    expect(review.evidence.map(e => e.quote)).toEqual(["28天"]);
  });

  it("does not join evidence across a masked gap", () => {
    const review = checked("单价人民币 a@example.org 23元。", "单价人民币23元。");
    expect(review.status).toBe("check");
    expect(JSON.stringify(review)).not.toContain("@");
  });
  it("keeps exact original offsets even when surrounded by spaces or emoji", () => {
    const text = "🔍 上海，报价５０元，交期９天。";
    const review = checked("  " + text + "\n", text);
    expect(review.evidence.map(e => e.quote)).toEqual(["上海", "５０元", "９天"]);
    expect(review.evidence[0]?.start).toBe(5);
  });
  it("limits evidence display without ignoring late conflicts", () => {
    const text = "周五杭州见。".repeat(60);
    const review = checked(text, text);
    expect(review.evidence).toHaveLength(48);
    expect(review.status).toBe("check");
    expect(checked(text + "另收80元。", text).status).toBe("blocked");
  });
  it("rejects oversized or empty entries without truncating facts", () => {
    expect(reviewMemory(undefined, "  ").status).toBe("blocked");
    expect(reviewMemory("x".repeat(8001), "x").status).toBe("blocked");
    expect(reviewMemory(undefined, "x".repeat(801)).status).toBe("blocked");
    expect(reviewMemory("x".repeat(8000), "x".repeat(800)).status).toBe("check");
  });
});
