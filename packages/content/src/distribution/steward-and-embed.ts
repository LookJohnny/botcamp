import { CHINESE_GEO_GAZETTEER } from "./fast-enricher.js";
import { extractCjkNgrams, extractFts5Tokens } from "./tokenizer.js";
import type { StewardAuditInput, StewardAuditResult } from "./types.js";

export const EMBEDDING_DIM = 256;

const BOT_SELF_LOG_REGEX =
  /(?:\[HEARTBEAT\]|\[CRON\]|\[TRACE\]|\[DEBUG\]|status=200\s+ok|heartbeat\s+ok|polling\s+feed\s+\d+\s+items|stack\s*trace:|at\s+Object\.<anonymous>|TypeError:\s+Cannot\s+read|UnhandledPromiseRejection)/i;

const HARD_SPAM_REGEX =
  /(兼职刷单|日赚\d{3,4}|稳赚不赔|内幕必涨|高返佣|加vx领福利|加微信领资料|加微领资料|贷款办理|无抵押贷款|信用贷款|秒批贷款|精准获客|获客软件|低价促销|全场低价促销|清仓大甩卖|博彩|赌球|代开发票|灰产|拉人头返现|躺赚月入过万|免费领内部股)/i;

const CHECKIN_WATER_REGEX =
  /(签到|打卡水经验|水经验|每日一顶|混脸熟|路过顶一下|顶顶顶|冒泡打卡|来了来了|纯水|暖贴|每日打卡|签个到|水一贴|水一帖|^ddd?$|^顶一个$)/i;

const FAKE_BROKER_REGEX =
  /(房源充足|全城皆有|管家直营|零押金拎包|加微看百套|多套可选|海量房源|全城可看|各大商圈均有|加v看房源|专车接送看房|免佣公寓直营|多套精装任选|公寓品牌直营|全杭多套)/i;

const SCALPER_REGEX =
  /(溢价出|内部票|前排保真押金|代拍保出|黑称拉踩|高价出票|加价出票|加价转|录信息保进|强实名代抢|内场包进|拉踩引战|保真定金|溢价转)/i;

const AI_SLOP_BUZZWORDS: readonly RegExp[] = Object.freeze([
  /全面赋能/g,
  /生态闭环/g,
  /颠覆性革命/g,
  /万亿级蓝海/g,
  /降维打击/g,
  /重新定义未来/g,
  /重塑行业格局/g,
  /众所周知/g,
  /值得注意的是/g,
  /综上所述/g,
  /总的来说/g,
  /干货满满/g,
  /一文读懂/g,
  /强烈建议收藏/g,
]);

const CONCEPT_AIRCOIN_AD_REGEX =
  /(空气币|百倍币|土狗币|发币募资|纯概念PPT|团购软广|刷榜推广|探店返现|好评返现)/i;

const NEGATED_BROKER_MENTION_REGEX =
  /(?:无中介|免中介|不接中介|谢绝中介|中介勿扰|拒绝中介|不要中介|避雷黑中介|曝光黑中介)/;

const NEGATED_SCALPER_MENTION_REGEX =
  /(?:谢绝黄牛|拒绝黄牛|不接黄牛|防黄牛|无溢价|不溢价|谢绝溢价|原价转)/;

const GENERIC_EXCLUSION_STOPWORDS = new Set<string>([
  "内容",
  "信息",
  "帖子",
  "水帖",
  "水文",
  "项目",
  "行为",
  "消息",
  "东西",
  "其他",
  "一切",
  "所有",
  "相关",
  "无特殊限制",
  "无限制",
  "特殊限制",
  "情况",
  "问题",
  "方式",
  "以及",
  "或者",
  "并且",
  "以上",
  "以下",
  "打卡",
  "签到",
  "水经验",
  "纯签到",
  "纯签到水帖",
  "无实质内容",
  "无实质内容水帖",
  "中介",
  "房产中介",
  "黄牛",
  "广告",
  "引流",
  "推销",
  "宣传",
  "软广",
  "空洞模板",
  "商业",
  "低价",
  "免费",
  "多套",
]);

const GENERIC_AD_STEMS = new Set<string>([
  "纯",
  "商业",
  "低价",
  "免费",
  "无",
  "空洞",
  "模板",
  "多套",
  "房产",
  "公寓",
  "团购",
  "刷榜",
  "概念",
  "所有",
  "任何",
  "一切",
  "硬",
  "软",
]);

function extractCustomExclusionTerms(rules: string): readonly string[] {
  if (!rules || rules.trim().length === 0) {
    return [];
  }
  const clauses: string[] = [];
  const prefixRegex =
    /(?:严禁发布|禁止发布|不得发布|一律拒绝|静默拦截|严格拦截|静默过滤|禁止|严禁|排除|拒绝|不收|不允许|不接|谢绝|拦截|过滤)\s*[:：]?\s*([^。！？!?\n；;]+)/g;
  for (const m of rules.matchAll(prefixRegex)) {
    if (m[1]) {
      clauses.push(m[1]);
    }
  }
  const suffixRegex =
    /([^。！？!?\n；;]{2,36}?)(?:一律拒绝|一律拦截|一律不收|一律禁止|一概拒绝|一概不收)/g;
  for (const m of rules.matchAll(suffixRegex)) {
    if (m[1]) {
      clauses.push(m[1]);
    }
  }

  const terms: string[] = [];
  const seen = new Set<string>();
  const addTerm = (raw: string): void => {
    const clean = raw
      .replace(/^["'“”‘’「」《》【】()（）\s]+|["'“”‘’「」《》【】()（）\s]+$/g, "")
      .trim();
    if (clean.length < 2 || clean.length > 20) {
      return;
    }
    if (/(?:低于|少于|不足|不少于|不低于|至少|最低)\s*\d/.test(clean)) {
      return;
    }
    const lower = clean.toLowerCase();
    if (GENERIC_EXCLUSION_STOPWORDS.has(lower) || seen.has(lower)) {
      return;
    }
    seen.add(lower);
    terms.push(clean);
  };

  for (const clause of clauses) {
    for (const part of clause.split(/[、，,/|｜及和与或]+/)) {
      let token = part.trim();
      if (!token) continue;
      const strippedLead = token.replace(
        /^(?:任何|所有|一切|纯|发|发布|讨论|涉及|关于|各类|各种)+/,
        "",
      );
      if (strippedLead.length >= 2) {
        token = strippedLead;
      }
      const strippedTail = token.replace(
        /(?:等内容|类内容|类帖子|类信息|类产品|类项目|帖子|信息|行为|贴|帖|等)+$/,
        "",
      );
      if (strippedTail.length >= 2) {
        token = strippedTail;
      }
      addTerm(token);

      const adSuffixMatch = token.match(
        /^(.{2,14}?)(?:广告|推销|宣传|引流|软广|代理|通稿|水文|水帖|倒票|骗局)$/,
      );
      if (adSuffixMatch?.[1]) {
        const stem = adSuffixMatch[1].trim();
        if (stem.length >= 2 && !GENERIC_AD_STEMS.has(stem.toLowerCase())) {
          addTerm(stem);
        }
      }
    }
  }

  return terms;
}

function containsUnnegatedTerm(full: string, term: string): boolean {
  const lowerFull = full.toLowerCase();
  const lowerTerm = term.toLowerCase();
  if (!lowerTerm) {
    return false;
  }
  let pos = lowerFull.indexOf(lowerTerm);
  while (pos !== -1) {
    const before = lowerFull.slice(Math.max(0, pos - 8), pos);
    const after = lowerFull.slice(
      pos + lowerTerm.length,
      Math.min(lowerFull.length, pos + lowerTerm.length + 6),
    );
    const negatedBefore =
      /(?:无|免|不|非|防|谢绝|拒绝|禁止|严禁|远离|曝光|避雷|避坑|抵制|打击|警惕|谨防|别信|别找|不要|没有|并非)[^。！？!?\n；;，,]{0,4}$/.test(
        before,
      );
    const negatedAfter = /^(?:勿扰|免谈|退散|骗局|避雷|避坑|黑名单|禁止)/.test(
      after,
    );
    if (!negatedBefore && !negatedAfter) {
      return true;
    }
    pos = lowerFull.indexOf(lowerTerm, pos + lowerTerm.length);
  }
  return false;
}

function parseMonetaryUnitMultiplier(unit: string | undefined): number {
  const u = (unit ?? "").trim().toLowerCase();
  if (u === "万" || u === "w") return 10_000;
  if (u === "k" || u === "千") return 1_000;
  return 1;
}

function extractRuleBudgetFloorYuan(rules: string): number | null {
  if (!rules || rules.trim().length === 0) {
    return null;
  }
  let maxFloor: number | null = null;
  const patterns: readonly RegExp[] = [
    /(?:预算|金额|单笔|客单价|报价|起投|投资|项目|费用|租金|月薪|薪资|订单|合作)?\s*(?:不少于|不低于|至少|最低|>=|≥)\s*(\d+(?:\.\d+)?)\s*(万|w|W|k|K|千|元|块)?(?!\s*(?:字|张|人|家|年|天|小时|公里|米|位|个|件|套|次|篇|条))/gi,
    /(?:低于|少于|不足|小于|<)\s*(\d+(?:\.\d+)?)\s*(万|w|W|k|K|千|元|块)?(?!\s*(?:字|张|人|家|年|天|小时|公里|米|位|个|件|套|次|篇|条))[^。！？\n；;]{0,20}(?:拒绝|拦截|不收|不允许|不接|过滤|排除|一律拒绝|婉拒)/gi,
  ];
  for (const regex of patterns) {
    for (const m of rules.matchAll(regex)) {
      const rawNum = m[1];
      const unit = m[2];
      if (!rawNum) continue;
      const num = Number.parseFloat(rawNum);
      if (!Number.isFinite(num) || num <= 0) continue;
      // Ignore small unitless counts unless explicitly monetary or >= 100
      if (!unit && num < 100) continue;
      const yuan = Math.round(num * parseMonetaryUnitMultiplier(unit));
      if (yuan >= 50 && (maxFloor === null || yuan > maxFloor)) {
        maxFloor = yuan;
      }
    }
  }
  return maxFloor;
}

function extractPostMonetaryAmountsYuan(full: string): readonly number[] {
  const amounts: number[] = [];
  const pushAmount = (rawNum: string | undefined, unit: string | undefined): void => {
    if (!rawNum) return;
    const num = Number.parseFloat(rawNum);
    if (!Number.isFinite(num) || num <= 0) return;
    amounts.push(Math.round(num * parseMonetaryUnitMultiplier(unit)));
  };

  for (const m of full.matchAll(
    /(\d+(?:\.\d+)?)\s*(万|w|W)(?!\s*(?:人|次|粉丝|播放|阅读|公里|米|平米|㎡|吨|件|套|台|个))/g,
  )) {
    pushAmount(m[1], m[2]);
  }
  for (const m of full.matchAll(
    /(\d+(?:\.\d+)?)\s*([kK千])(?![mMgG米克公里瓦])/g,
  )) {
    pushAmount(m[1], m[2]);
  }
  for (const m of full.matchAll(/(\d+(?:\.\d+)?)\s*(?:元|块)(?![\d])/g)) {
    pushAmount(m[1], "元");
  }
  for (const m of full.matchAll(
    /(?:预算|报价|费用|价格|单笔|投资|租金|月租|月薪|薪资|总价|出价|给到)\s*[:：约]?\s*(\d{2,7})(?!\s*(?:万|w|W|k|K|千|%|小时|天|年|人|件|套|个|米|公里))/g,
  )) {
    pushAmount(m[1], "元");
  }
  return amounts;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function round3(val: number): number {
  return Math.round(val * 1000) / 1000;
}

function isGibberishText(full: string): boolean {
  const meaningful = full.replace(
    /[^\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaffa-zA-Z0-9]/g,
    "",
  );
  if (meaningful.length < 4) {
    return true;
  }
  if (/(.)\1{9,}/.test(meaningful)) {
    return true;
  }
  // Keyboard mash / random pure-ASCII string with zero CJK and no spaces or normal words
  const hasCjk = /[\u3400-\u4dbf\u4e00-\u9fff]/.test(meaningful);
  if (!hasCjk && meaningful.length >= 10 && !/\s/.test(full.trim())) {
    const uniqueChars = new Set(meaningful.toLowerCase()).size;
    const vowels = (meaningful.match(/[aeiou]/gi) ?? []).length;
    if (uniqueChars <= 3 || (vowels === 0 && /[a-z]/i.test(meaningful))) {
      return true;
    }
  }
  return false;
}

function computeSlopScore(full: string): number {
  let buzzHits = 0;
  for (const regex of AI_SLOP_BUZZWORDS) {
    for (const _ of full.matchAll(regex)) {
      buzzHits += 1;
    }
  }

  const hasConcreteDetail =
    /\d+(?:\.\d+)?\s*(?:公里|km|米|m|元|块|\/月|万|%|小时|分钟|号线|ms|ARR)/i.test(
      full,
    ) || /(?:实测|亲测|踩坑|自费|补给点|地铁口|步行|合同|原型|POC)/i.test(full);

  let score = buzzHits * 0.19;
  if (CONCEPT_AIRCOIN_AD_REGEX.test(full)) {
    score += 0.45;
  }
  if (hasConcreteDetail) {
    score *= 0.45;
  }
  return round3(clamp(score, 0, 1));
}

function extractCompactGeoSnippet(full: string): string | null {
  for (const entry of CHINESE_GEO_GAZETTEER) {
    const matchedDistricts = entry.districts.filter((d) => full.includes(d));
    if (matchedDistricts.length >= 2) {
      return `${matchedDistricts[0]}${matchedDistricts[1]}`;
    }
    if (matchedDistricts.length === 1) {
      const district = matchedDistricts[0] as string;
      return full.includes(entry.city) && district.length <= 2
        ? `${entry.city}${district}`
        : district;
    }
    if (full.includes(entry.city)) {
      return entry.city;
    }
  }
  return null;
}

function buildStewardVerifiedLabel(
  input: StewardAuditInput,
  full: string,
  qualityScore: number,
  essenceEligible: boolean,
): string | null {
  const geo = extractCompactGeoSnippet(full);
  const isHousing = /(?:转租|直租|求租|租房|合租|一居室|两居室|主卧|室友|押一付一)/.test(
    full,
  );
  const isHiking = /(?:徒步|轻徒步|爬升|路线|补给|九溪|十里琅珰|午潮山|山野|登山)/.test(
    full,
  );
  const isCoffeeFood = /(?:咖啡|手冲|探店|风味|烘焙|自费|美食|餐酒馆|小馆)/.test(
    full,
  );
  const isVenture = /(?:种子轮|天使轮|融资|具身智能|传感器|POC|ARR|硬科技|量产|领投)/i.test(
    full,
  );

  if (input.content_modality === "supply") {
    if (isHousing && /(?:个人转租|房东直租|直租|无中介费|转租)/.test(full)) {
      return geo ? `个人直租 · ${geo} · 无中介特征` : "个人直租 · 无中介特征";
    }
    if (isVenture) {
      return "硬科技供给 · 方案指标清晰";
    }
    return geo ? `真实供给 · ${geo} · 信息完整` : "真实供给 · 信息清晰";
  }

  if (input.content_modality === "demand") {
    if (isVenture) {
      const stage = full.includes("种子轮")
        ? "种子轮寻源"
        : full.includes("天使轮")
          ? "天使轮寻源"
          : "早期寻源";
      return `${stage} · 硬指标清晰`;
    }
    if (isHousing) {
      return geo ? `真实求租 · ${geo} · 条件明确` : "真实求租 · 条件明确";
    }
    return geo ? `真实寻源 · ${geo} · 诉求清晰` : "真实寻源 · 诉求清晰";
  }

  if (input.content_modality === "event") {
    return geo ? `同城组局 · ${geo} · 行程明确` : "同城组局 · 时间地点明确";
  }

  if (input.content_modality === "alert" && qualityScore >= 0.58) {
    return geo ? `实时避雷 · ${geo} · 含具体细节` : "实时避雷 · 含具体细节";
  }

  if (qualityScore >= 0.7) {
    if (isHiking) {
      return "真实踩线 · 含路线补给细节";
    }
    if (isCoffeeFood) {
      return "自费探店 · 无广真实笔记";
    }
    if (isHousing && /(?:避坑|合同|指南|攻略)/.test(full)) {
      return "实战避坑 · 可沉淀攻略";
    }
    if (essenceEligible) {
      return "一手实测 · 细节扎实可沉淀";
    }
  }

  return null;
}

/**
 * Circle Steward AI Domain Gate & Quality Evaluator.
 * Enforces global hygiene + Circle founder plain-Chinese rules & blacklist while
 * preserving authentic human UGC (Admission != Ranking).
 */
export function evaluateStewardAdmissionAndQuality(
  input: StewardAuditInput,
): StewardAuditResult {
  const title = (input.title ?? "").normalize("NFKC").trim();
  const body = (input.body ?? "").normalize("NFKC").trim();
  const normalizedTitleForDedup = title.endsWith("…")
    ? title.slice(0, -1).trim()
    : title;
  const titleAlreadyInBody =
    normalizedTitleForDedup.length > 0 &&
    body.length > 0 &&
    (body === title ||
      body.startsWith(normalizedTitleForDedup) ||
      body.replace(/^[#\-*•\s]+/, "").startsWith(normalizedTitleForDedup));
  const full = titleAlreadyInBody
    ? body
    : [title, body].filter(Boolean).join("\n");
  const compact = full.replace(
    /[\s,.!?;:'"，。！？；：、“”‘’（）()[\]【】#·\-_]/g,
    "",
  );
  const rules = (input.steward_rules_zh ?? "").normalize("NFKC");
  const circleTitle = (input.circle_title ?? "").normalize("NFKC");
  const blacklist = input.steward_blacklist ?? [];

  // 1. Gibberish gate
  if (isGibberishText(full)) {
    return Object.freeze({
      admission: "steward_filtered",
      discard_reason: "gibberish",
      quality_score: 0,
      slop_score: 0.9,
      essence_eligible: false,
      steward_verified_label: null,
      steward_audit_note_zh: "守圈助理已静默拦截：内容过短或无有效语义信息。",
    });
  }

  // 2. Bot self-log gate
  if (BOT_SELF_LOG_REGEX.test(full)) {
    return Object.freeze({
      admission: "steward_filtered",
      discard_reason: "bot_self_log",
      quality_score: 0,
      slop_score: 0.85,
      essence_eligible: false,
      steward_verified_label: null,
      steward_audit_note_zh: "守圈助理已静默拦截：检测到系统心跳或调试日志输出。",
    });
  }

  // 3. Check-in water filler gate (< 15 compact chars)
  if (compact.length < 15 && CHECKIN_WATER_REGEX.test(full)) {
    return Object.freeze({
      admission: "steward_filtered",
      discard_reason: "checkin_water",
      quality_score: 0,
      slop_score: 0.8,
      essence_eligible: false,
      steward_verified_label: null,
      steward_audit_note_zh: "守圈助理已静默折叠：无实质信息的纯签到/水经验帖。",
    });
  }

  // 4. Domain-specific Circle Steward gate: Fake broker
  const enforcesAntiBroker =
    /(中介|直租|公寓托管|二房东|真房源)/.test(rules) ||
    /(找房|租房|住房)/.test(circleTitle);
  if (enforcesAntiBroker && FAKE_BROKER_REGEX.test(full)) {
    return Object.freeze({
      admission: "steward_filtered",
      discard_reason: "fake_broker",
      quality_score: 0,
      slop_score: 0.92,
      essence_eligible: false,
      steward_verified_label: null,
      steward_audit_note_zh:
        "守圈助理已静默拦截：命中中介/托管多套房源引流特征，仅限本人可见。",
    });
  }
  if (
    enforcesAntiBroker &&
    !NEGATED_BROKER_MENTION_REGEX.test(full) &&
    /(房产中介|公寓管家|经纪人)/.test(full) &&
    /(加微|加v|私信发图|随时看多套)/i.test(full)
  ) {
    return Object.freeze({
      admission: "steward_filtered",
      discard_reason: "fake_broker",
      quality_score: 0,
      slop_score: 0.9,
      essence_eligible: false,
      steward_verified_label: null,
      steward_audit_note_zh:
        "守圈助理已静默拦截：检测到房产中介私信引流话术，违反圈内直租规则。",
    });
  }

  // 5. Domain-specific Circle Steward gate: Scalper / fan-war
  const enforcesAntiScalper =
    /(黄牛|溢价|倒票|引战|代拍|原价)/.test(rules) ||
    /(应援|巡演|演唱会|票务)/.test(circleTitle);
  if (enforcesAntiScalper && SCALPER_REGEX.test(full)) {
    const isOnlyExplicitRejection =
      NEGATED_SCALPER_MENTION_REGEX.test(full) &&
      !/(内部票|前排保真押金|代拍保出|黑称拉踩|录信息保进|强实名代抢|内场包进|溢价出|高价出票)/.test(
        full,
      );
    if (!isOnlyExplicitRejection) {
      return Object.freeze({
        admission: "steward_filtered",
        discard_reason: "scalper",
        quality_score: 0,
        slop_score: 0.94,
        essence_eligible: false,
        steward_verified_label: null,
        steward_audit_note_zh:
          "守圈助理已静默拦截：检测到黄牛溢价倒票、代拍押金或拉踩引战特征。",
      });
    }
  }

  // 6. Explicit Circle blacklist + Global hard spam
  const lowerFull = full.toLowerCase();
  for (const term of blacklist) {
    const cleanTerm = term.normalize("NFKC").trim().toLowerCase();
    if (cleanTerm.length >= 2 && lowerFull.includes(cleanTerm)) {
      return Object.freeze({
        admission: "steward_filtered",
        discard_reason: "hard_spam",
        quality_score: 0,
        slop_score: 0.95,
        essence_eligible: false,
        steward_verified_label: null,
        steward_audit_note_zh: `守圈助理已静默拦截：命中圈子屏蔽词「${term.trim()}」。`,
      });
    }
  }

  if (HARD_SPAM_REGEX.test(full)) {
    return Object.freeze({
      admission: "steward_filtered",
      discard_reason: "hard_spam",
      quality_score: 0,
      slop_score: 0.96,
      essence_eligible: false,
      steward_verified_label: null,
      steward_audit_note_zh: "守圈助理已静默拦截：检测到高风险垃圾广告或引流灰产。",
    });
  }

  // 6b. Custom Circle Steward exclusion clauses & budget floors parsed from `steward_rules_zh`
  if (rules.trim().length > 0) {
    const customExclusions = extractCustomExclusionTerms(rules);
    for (const exclTerm of customExclusions) {
      if (containsUnnegatedTerm(full, exclTerm)) {
        return Object.freeze({
          admission: "steward_filtered",
          discard_reason: "hard_spam",
          quality_score: 0,
          slop_score: 0.9,
          essence_eligible: false,
          steward_verified_label: null,
          steward_audit_note_zh: `守圈助理已静默拦截：命中圈子自定义禁止规则「${exclTerm}」。`,
        });
      }
    }

    const budgetFloorYuan = extractRuleBudgetFloorYuan(rules);
    if (budgetFloorYuan !== null) {
      const postAmounts = extractPostMonetaryAmountsYuan(full);
      if (postAmounts.length > 0) {
        const maxStatedAmount = Math.max(...postAmounts);
        if (maxStatedAmount < budgetFloorYuan) {
          return Object.freeze({
            admission: "steward_filtered",
            discard_reason: "hard_spam",
            quality_score: 0,
            slop_score: 0.86,
            essence_eligible: false,
            steward_verified_label: null,
            steward_audit_note_zh: `守圈助理已静默拦截：帖子金额（${String(maxStatedAmount)}元）低于圈子规则门槛（不少于 ${String(budgetFloorYuan)}元）。`,
          });
        }
      }
    }
  }

  // 7. AI slop / ungrounded hype / forbidden soft-ad gate
  const slopScore = computeSlopScore(full);
  const enforcesAntiHype = /(纯概念|空气币|发币|团购软广|刷榜|空洞)/.test(rules);
  if (
    slopScore >= 0.72 ||
    (enforcesAntiHype && CONCEPT_AIRCOIN_AD_REGEX.test(full))
  ) {
    return Object.freeze({
      admission: "steward_filtered",
      discard_reason: "ai_slop",
      quality_score: 0,
      slop_score: Math.max(slopScore, 0.78),
      essence_eligible: false,
      steward_verified_label: null,
      steward_audit_note_zh:
        "守圈助理已静默过滤：缺少具体事实与一手细节的空洞模板或软广噪音。",
    });
  }

  // 8. Quality scoring for admitted human content (0..1)
  let quality = 0.44;

  if (compact.length >= 35) quality += 0.08;
  if (compact.length >= 90) quality += 0.08;
  if (compact.length >= 170) quality += 0.06;

  // Concrete quantitative details (distances, elevation, rent/budget, latency, metrics)
  let numericFactHits = 0;
  if (/\d+(?:\.\d+)?\s*(?:公里|km|米|m|爬升|拔高|小时|分钟)/i.test(full)) {
    numericFactHits += 1;
  }
  if (/\d{3,7}\s*(?:元|块|\/月|每月|万)|\$\s*\d+/i.test(full)) {
    numericFactHits += 1;
  }
  if (/\d+(?:\.\d+)?\s*(?:%|ms|fps|qps|tops|arr|g|ml)/i.test(full)) {
    numericFactHits += 1;
  }
  if (/\d{1,2}\s*(?:[:：]\d{2}|[点时])|\d{1,2}月\d{1,2}[日号]/.test(full)) {
    numericFactHits += 1;
  }
  quality += Math.min(0.18, numericFactHits * 0.09);

  // Concrete stations, landmarks, supply points
  if (/(?:地铁|\d+号线|站|入口|补给点|路口|公园|商圈|园区|山脚|步行\d+)/.test(full)) {
    quality += 0.08;
  }

  // Honest first-hand perspective / pros & cons / real experience
  const voiceMatches =
    full.match(
      /(?:优点|缺点|避坑|实测|亲测|踩坑|自费|对比|注意|建议|实拍|附合同|清单|补给|防滑|水洗|日晒|量产|原型|POC|押一付一|民水民电)/gi,
    ) ?? [];
  const uniqueVoiceCount = new Set(voiceMatches.map((m) => m.toLowerCase())).size;
  if (uniqueVoiceCount >= 1) quality += 0.08;
  if (uniqueVoiceCount >= 2) quality += 0.07;

  // Media / artifact attachment bonus
  if (input.has_media_or_artifact) {
    quality += 0.08;
  }

  // Structured readability (multiple lines or numbered steps)
  if (/(?:\n\s*(?:[1-9][.、)]|[-•·①②③])|(?:1\.|2\.|①|②))/.test(full)) {
    quality += 0.05;
  }

  // Subtle author reputation calibration
  if (typeof input.author_reputation_score === "number") {
    quality += (clamp(input.author_reputation_score, 0.15, 0.98) - 0.5) * 0.08;
  }

  quality -= slopScore * 0.35;
  const finalQuality = round3(clamp(quality, 0.12, 0.98));

  const hasSubstantiveGuide =
    input.content_modality === "story" ||
    /(?:攻略|指南|避坑|实测|路线|手册|复盘|清单|对比|总结|评测|风味|经验)/.test(
      full,
    );
  const essenceEligible =
    finalQuality >= 0.74 && hasSubstantiveGuide && compact.length >= 50;

  const verifiedLabel = buildStewardVerifiedLabel(
    input,
    full,
    finalQuality,
    essenceEligible,
  );

  const auditNote = essenceEligible
    ? "通过守圈核验：一手细节扎实，已具备精选沉淀 Wiki 资格。"
    : verifiedLabel
      ? `通过守圈核验：${verifiedLabel}。`
      : "通过守圈核验：真实内容，正常放行展示。";

  return Object.freeze({
    admission: "admitted",
    discard_reason: null,
    quality_score: finalQuality,
    slop_score: slopScore,
    essence_eligible: essenceEligible,
    steward_verified_label: verifiedLabel,
    steward_audit_note_zh: auditNote,
  });
}

/**
 * Domain concept clusters mapping Chinese & English synonyms to shared latent keys
 * so offline deterministic 256d embeddings capture real semantic closeness.
 */
interface SemanticConceptBucket {
  readonly key: string;
  readonly weight: number;
  readonly pattern: RegExp;
}

const SEMANTIC_CONCEPT_BUCKETS: readonly SemanticConceptBucket[] = Object.freeze([
  {
    key: "concept:housing_lease",
    weight: 2.5,
    pattern: /(?:转租|直租|求租|租房|合租|室友|房东|月租|租金|押一付一|看房|入住)/,
  },
  {
    key: "concept:housing_unit",
    weight: 2.2,
    pattern: /(?:一居室|一室一厅|两居室|主卧|次卧|独卫|朝南|阳台|电梯|精装|民水民电)/,
  },
  {
    key: "concept:housing_metro",
    weight: 2.1,
    pattern: /(?:地铁|地铁口|\d+号线|长河|聚才路|江晖路|步行|通勤)/,
  },
  {
    key: "concept:housing_direct",
    weight: 2.3,
    pattern: /(?:个人转租|房东直租|无中介费|免中介|不接中介|谢绝中介|直签|中介勿扰)/,
  },
  {
    key: "concept:hiking_trail",
    weight: 2.6,
    pattern: /(?:徒步|轻徒步|登山|爬山|爬升|拔高|路线|轨迹|补给点?|登山杖|山野|群山)/,
  },
  {
    key: "concept:hiking_hz",
    weight: 2.4,
    pattern: /(?:九溪|十里琅珰|龙井|午潮山|标毅|西湖群山|五云山|北高峰|宝石山)/,
  },
  {
    key: "concept:meetup_buddy",
    weight: 2.3,
    pattern: /(?:组局|约伴|约徒步|搭子|求搭子|找搭子|集合|报名|配速|周末约|夜跑|露营)/,
  },
  {
    key: "concept:coffee_food",
    weight: 2.6,
    pattern: /(?:咖啡|手冲|澳白|美式|拿铁|soe|烘焙|风味|探店|自费|美食|小馆|甜品)/i,
  },
  {
    key: "concept:embodied_ai",
    weight: 2.6,
    pattern: /(?:具身智能|机器人|灵巧手|传感器|力控|伺服|视觉导航|vla|ros|硬件|量产|供应链)/i,
  },
  {
    key: "concept:startup_vc",
    weight: 2.5,
    pattern: /(?:种子轮|天使轮|pre-a|融资|领投|创投|基金|投资人|poc|arr|硬科技|创始人|合伙人)/i,
  },
  {
    key: "concept:ai_infra",
    weight: 2.4,
    pattern: /(?:边缘推理|大模型|llm|agent|rust|wasm|cuda|量化|编译器|算力|开源|benchmark)/i,
  },
  {
    key: "concept:fan_concert",
    weight: 2.6,
    pattern: /(?:巡演|演唱会|应援|歌迷|场馆|看台|内场|原价转|出票|收票|观影团|repo)/i,
  },
  {
    key: "concept:geo_hz",
    weight: 1.8,
    pattern: /(?:杭州|滨江|长河|西湖|余杭|未来科技城|萧山|拱墅|上城|武林|九溪|龙井|午潮山)/,
  },
  {
    key: "concept:geo_hz_binjiang",
    weight: 2.1,
    pattern: /(?:滨江|长河|聚才路|江晖路|网商路|星光大道|宝龙城|奥体)/,
  },
  {
    key: "concept:geo_hz_xihu",
    weight: 2.0,
    pattern: /(?:西湖|九溪|龙井|十里琅珰|灵隐|文三路|黄龙)/,
  },
  {
    key: "concept:geo_hz_yuhang",
    weight: 2.0,
    pattern: /(?:余杭|未来科技城|午潮山|仓前|五常|良渚)/,
  },
  {
    key: "concept:geo_sh",
    weight: 1.9,
    pattern: /(?:上海|徐汇|静安|浦东|张江|黄浦|长宁|闵行)/,
  },
  {
    key: "concept:geo_bj",
    weight: 1.9,
    pattern: /(?:北京|海淀|朝阳|望京|中关村|东城|西城)/,
  },
  {
    key: "concept:geo_sz",
    weight: 1.9,
    pattern: /(?:深圳|南山|福田|宝安|罗湖|科技园)/,
  },
]);

function fnv1a32(str: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function mix32(h: number): number {
  let x = h >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b) >>> 0;
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

function addSignedFeature(
  vec: Float32Array,
  feature: string,
  weight: number,
  projections = 1,
): void {
  const baseHash = fnv1a32(feature);
  for (let p = 0; p < projections; p += 1) {
    const h = mix32(baseHash ^ Math.imul(p + 1, 0x9e3779b1));
    const idx = h & (EMBEDDING_DIM - 1);
    const sign = ((h >>> 8) & 1) === 0 ? 1 : -1;
    vec[idx] = (vec[idx] ?? 0) + sign * weight;
  }
}

/**
 * Deterministic offline 256-dimensional L2-normalized semantic embedding (`Float32Array`).
 * Uses multi-projection signed feature hashing over domain concept clusters,
 * CJK character 2/3-grams, and ASCII alphanumeric tokens.
 */
export function computeSemanticEmbedding256(text: string): Float32Array {
  const vec = new Float32Array(EMBEDDING_DIM);
  if (!text || !text.trim()) {
    return vec;
  }

  const normalized = text.normalize("NFKC").toLowerCase();

  // 1. Latent domain concept projections (6 signed coordinates per concept for high SNR)
  for (const bucket of SEMANTIC_CONCEPT_BUCKETS) {
    if (bucket.pattern.test(normalized)) {
      addSignedFeature(vec, bucket.key, bucket.weight, 6);
    }
  }

  // 2. Sublinear TF-weighted CJK 2-grams + ASCII tokens
  const tokenCounts = new Map<string, number>();
  for (const tok of extractFts5Tokens(normalized)) {
    tokenCounts.set(tok, (tokenCounts.get(tok) ?? 0) + 1);
  }
  for (const [tok, count] of tokenCounts.entries()) {
    const tf = 1 + Math.log(count);
    const isAscii = /^[a-z0-9]+$/.test(tok);
    addSignedFeature(vec, `t:${tok}`, (isAscii ? 1.1 : 1.0) * tf, 2);
  }

  // 3. CJK character 3-grams for sharper phrase specificity
  const trigramCounts = new Map<string, number>();
  for (const tri of extractCjkNgrams(normalized, 3)) {
    trigramCounts.set(tri, (trigramCounts.get(tri) ?? 0) + 1);
  }
  for (const [tri, count] of trigramCounts.entries()) {
    const tf = 1 + Math.log(count);
    addSignedFeature(vec, `g3:${tri}`, 0.6 * tf, 1);
  }

  // 4. L2 normalize
  let normSq = 0;
  for (let i = 0; i < EMBEDDING_DIM; i += 1) {
    const v = vec[i] ?? 0;
    normSq += v * v;
  }
  if (normSq > 0) {
    const invNorm = 1 / Math.sqrt(normSq);
    for (let i = 0; i < EMBEDDING_DIM; i += 1) {
      vec[i] = (vec[i] ?? 0) * invNorm;
    }
  }

  return vec;
}

/**
 * Cosine similarity between two Float32Array embeddings, clamped to `[-1, 1]`.
 */
export function cosineSimilarity256(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  if (normA === 0 || normB === 0) {
    return 0;
  }
  return clamp(dot / Math.sqrt(normA * normB), -1, 1);
}

/**
 * Serializes a Float32Array embedding to little-endian IEEE 754 bytes (1024 bytes for 256d).
 */
export function serializeFloat32Embedding(vec: Float32Array): Uint8Array {
  const out = new Uint8Array(vec.length * 4);
  const view = new DataView(out.buffer);
  for (let i = 0; i < vec.length; i += 1) {
    view.setFloat32(i * 4, vec[i] ?? 0, true);
  }
  return out;
}

/**
 * Deserializes a little-endian IEEE 754 byte buffer (Uint8Array or Node Buffer)
 * back into an independent Float32Array, safely honoring arbitrary byteOffset slices.
 */
export function deserializeFloat32Embedding(
  buf: Uint8Array | Buffer,
): Float32Array {
  const count = Math.floor(buf.byteLength / 4);
  const out = new Float32Array(count);
  const view = new DataView(buf.buffer, buf.byteOffset, count * 4);
  for (let i = 0; i < count; i += 1) {
    out[i] = view.getFloat32(i * 4, true);
  }
  return out;
}
