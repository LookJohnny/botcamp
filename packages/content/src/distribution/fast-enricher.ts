import { createHash } from "node:crypto";
import type { ContentModality, ImplicitMatchCriteria } from "@botcamp/contracts";
import { extractFts5Tokens } from "./tokenizer.js";
import type {
  CircleAffinityMatch,
  FastEnrichInput,
  FastEnrichResult,
  KnownCircleSignature,
} from "./types.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const CHINA_TZ_OFFSET_MS = 8 * HOUR_MS;

export const MODALITY_LABELS_ZH: Readonly<Record<ContentModality, string>> =
  Object.freeze({
    story: "生活与攻略",
    supply: "真实供给",
    demand: "需求寻源",
    event: "同城组局",
    alert: "实时预警",
  });

export interface CityGazetteerEntry {
  readonly city: string;
  readonly districts: readonly string[];
}

export const CHINESE_GEO_GAZETTEER: readonly CityGazetteerEntry[] = Object.freeze([
  {
    city: "杭州",
    districts: [
      "滨江",
      "长河",
      "西湖",
      "余杭",
      "未来科技城",
      "萧山",
      "拱墅",
      "上城",
      "九溪",
      "龙井",
      "午潮山",
      "武林",
      "十里琅珰",
      "钱塘",
      "临平",
    ],
  },
  {
    city: "上海",
    districts: ["徐汇", "静安", "浦东", "张江", "黄浦", "长宁", "闵行", "杨浦"],
  },
  {
    city: "北京",
    districts: ["海淀", "朝阳", "望京", "中关村", "东城", "西城", "通州"],
  },
  {
    city: "深圳",
    districts: ["南山", "福田", "宝安", "罗湖", "龙华", "科技园"],
  },
  {
    city: "广州",
    districts: ["天河", "越秀", "海珠", "番禺"],
  },
  {
    city: "成都",
    districts: ["高新", "武侯", "锦江", "天府新区"],
  },
  {
    city: "苏州",
    districts: ["园区", "姑苏", "高新区"],
  },
  {
    city: "南京",
    districts: ["鼓楼", "玄武", "建邺", "江宁"],
  },
]);

/**
 * Maps sub-areas / landmarks to their parent administrative district for geo proximity matching.
 */
export const DISTRICT_PARENT_MAP: Readonly<Record<string, string>> = Object.freeze({
  长河: "滨江",
  九溪: "西湖",
  龙井: "西湖",
  十里琅珰: "西湖",
  未来科技城: "余杭",
  午潮山: "余杭",
  武林: "拱墅",
  张江: "浦东",
  望京: "朝阳",
  中关村: "海淀",
  科技园: "南山",
});

const MONOGRAM_CITY_PREFIXES = [
  "杭州",
  "上海",
  "北京",
  "深圳",
  "广州",
  "成都",
  "苏州",
  "南京",
  "武汉",
  "西安",
  "重庆",
  "厦门",
  "青岛",
  "长沙",
  "宁波",
  "天津",
] as const;

const MONOGRAM_FILLER_PREFIXES = [
  "当地",
  "同城",
  "本地",
  "周边",
  "独立",
  "自由",
  "真实",
  "线下",
  "早期",
  "深度",
  "精品",
  "优质",
] as const;

const MONOGRAM_SUFFIX_REGEX =
  /(?:圈子|圈|社群|社区|小组|俱乐部|联盟|部落|协会|社|群|组|吧)$/;

/**
 * Derives a crisp 1-character Chinese (or 1-2 char uppercase ASCII) editorial monogram
 * for Circle seal badges, skipping redundant city/filler prefixes so local circles stay distinct.
 */
export function deriveCircleMonogram(title: string): string {
  const cleaned = (title ?? "")
    .normalize("NFKC")
    .replace(/[#◎•·[\]【】「」《》()（）\s]+/g, " ")
    .trim();

  if (!cleaned) {
    return "圈";
  }

  const cjkOnly = cleaned.replace(/[^\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g, "");
  if (cjkOnly.length > 0) {
    let core = cjkOnly;
    const withoutSuffix = core.replace(MONOGRAM_SUFFIX_REGEX, "");
    if (withoutSuffix.length > 0) {
      core = withoutSuffix;
    }

    for (const city of MONOGRAM_CITY_PREFIXES) {
      if (core.startsWith(city) && core.length > city.length + 1) {
        core = core.slice(city.length);
        break;
      }
    }

    let strippedFiller = true;
    while (strippedFiller) {
      strippedFiller = false;
      for (const filler of MONOGRAM_FILLER_PREFIXES) {
        if (core.startsWith(filler) && core.length > filler.length) {
          core = core.slice(filler.length);
          strippedFiller = true;
          break;
        }
      }
    }

    if (core.length >= 2 && /^[找求约聊看逛买]/.test(core)) {
      core = core.slice(1);
    }

    return core.charAt(0) || cjkOnly.charAt(0) || "圈";
  }

  const words = cleaned
    .split(/[^a-zA-Z0-9]+/)
    .filter((w) => w.length > 0);
  if (words.length >= 2) {
    const first = words[0]?.charAt(0) ?? "";
    const second = words[1]?.charAt(0) ?? "";
    return `${first}${second}`.toUpperCase() || "C";
  }
  const single = words[0] ?? "";
  return single.slice(0, 2).toUpperCase() || "C";
}

const ALERT_STRONG_REGEX =
  /(曝光黑中介|防骗|紧急预警|路况预警|临时取消|诈骗预警|封路预警|停水停电预警|紧急避雷|避雷预警)/g;
const ALERT_SOFT_REGEX = /(避雷|曝光|谨防上当|千万别去|坑人|骗局|封路|临时停运)/g;

const EVENT_STRONG_REGEX =
  /(组局|约徒步|集合|线下应援|观影团|夜跑|露营局|报名|余\s*\d+\s*[席位人名额]|拼团出发|桌游局|读书会|线下聚会|周末约徒步|约爬山)/g;

const DEMAND_STRONG_REGEX =
  /(求租|寻室友|求合租|诚聘|招工|招募|寻找[^\n。！？]{0,20}融资|寻找[^\n。！？]{0,20}合伙|寻[^\n。！？]{0,16}(?:种子轮|天使轮|领投|融资|合伙人|联创)|求推荐|求搭子|找搭子|寻搭子|收票|求购|急求|诚寻|急需|采购|寻源|寻找|(?:采购|合作|定制|外包|对接|研发|打样|生产|项目|业务|供应链|包装|找人|求购)需求|(?<!满足[^\n。！？]{0,6})需求(?!分析|文档|评审|清单|总结)|需要(?:寻找|采购|对接|合作|定制|找|一家|一位|专业|具备|支持|有[^\n。！？]{0,10}(?:经验|能力|资质|产能)))/g;

const DEMAND_SOFT_NEED_REGEX =
  /(?<!不)需要(?!注意|穿|带|提前|核对|确认|拍照|准备|预约|留意|防滑|警惕|小心|区分|了解)/g;

const SUPPLY_STRONG_REGEX =
  /(个人转租|房东直租|直租|无中介费|转手|闲置出|可接单|可提供|(?<!求|找|需|不|无)供应(?!商|链|量|端|方|不足|紧张)|本人提供|团队提供|我们提供|对外提供|(?<!(?:需要|希望|要求|必须|能否|可否))提供[^\n。！？]{0,24}(?:服务|方案|开发|设计|拍摄|咨询|辅导|租住|房源|样机|POC|合作|产品|设备|场地|技术|打样|代工|包装|产能|供应链)|出票|急转|转租|整租出租|主卧出租|次卧出租|原价出|低价出|转让|可承接|开源发布|开放合作)/gi;

const SUPPLY_TITLE_PROVIDE_REGEX = /(?<!(?:需要|希望|要求|必须|能否|可否))提供/g;

const STORY_GUIDE_REGEX =
  /(攻略|指南|避坑指南|避雷指南|探店|实测|笔记|日记|复盘|repo|合集|手冲|风味|路线图|补给点|测评|心得|经验分享|踩坑总结)/gi;

function countRegexMatches(text: string, regex: RegExp): number {
  let count = 0;
  for (const _ of text.matchAll(regex)) {
    count += 1;
  }
  return count;
}

function detectContentModality(title: string, body: string): ContentModality {
  const combined = `${title}\n${body}`;
  const head = `${title}\n${body.slice(0, 90)}`;

  let alertScore =
    countRegexMatches(title, ALERT_STRONG_REGEX) * 4 +
    countRegexMatches(body, ALERT_STRONG_REGEX) * 3 +
    countRegexMatches(title, ALERT_SOFT_REGEX) * 2.5 +
    countRegexMatches(body, ALERT_SOFT_REGEX) * 1.0;

  let eventScore =
    countRegexMatches(title, EVENT_STRONG_REGEX) * 3.5 +
    countRegexMatches(body, EVENT_STRONG_REGEX) * 2.4;

  let demandScore =
    countRegexMatches(title, DEMAND_STRONG_REGEX) * 4.0 +
    countRegexMatches(body, DEMAND_STRONG_REGEX) * 2.8 +
    countRegexMatches(title, DEMAND_SOFT_NEED_REGEX) * 2.6 +
    countRegexMatches(body, DEMAND_SOFT_NEED_REGEX) * 1.5;

  let supplyScore =
    countRegexMatches(title, SUPPLY_STRONG_REGEX) * 3.5 +
    countRegexMatches(title, SUPPLY_TITLE_PROVIDE_REGEX) * 2.5 +
    countRegexMatches(body, SUPPLY_STRONG_REGEX) * 2.4;

  const storyHits =
    countRegexMatches(title, STORY_GUIDE_REGEX) * 2.4 +
    countRegexMatches(body, STORY_GUIDE_REGEX) * 1.2;

  // Evergreen pitfall guides ("租房合同避坑指南") are stories, not 12h breaking alerts
  if (/(避坑指南|避雷指南|防坑攻略|避坑手册|避坑合集)/.test(combined)) {
    alertScore = Math.max(0, alertScore - 4);
  }
  if (storyHits >= 3.5 && alertScore < 4 && countRegexMatches(title, ALERT_STRONG_REGEX) === 0) {
    alertScore = 0;
  }

  // If the post clearly opens with a seeking intent ("求租...只看个人转租/无中介费", "采购/寻源/寻找/求推荐/需求"), demand must win over supply
  const opensWithSelfSupply =
    /(?:转租本人|我的房子|本人转租|房东本人|本人提供|我们提供|团队提供|对外提供|可提供|可承接)/.test(
      head,
    ) ||
    (/(?:个人转租|房东直租)/.test(title) && !/(?:求租|寻室友|求合租)/.test(title));
  if (
    !opensWithSelfSupply &&
    /(求租|寻室友|求合租|收票|求购|诚聘|招工|求搭子|找搭子|寻搭子|采购|寻源|求推荐|急需|寻找|需求)/.test(
      head,
    )
  ) {
    demandScore += 3.5;
    if (/(只看|优先|希望|接受|想要|需要|要求)[^\n。！？]{0,12}(?:个人转租|房东直租|直租|无中介费|提供|承接|支持)/.test(combined)) {
      supplyScore *= 0.35;
    }
    if (/(求租|寻室友|求合租|采购|寻源|求推荐|寻找)/.test(head)) {
      supplyScore *= 0.4;
    }
  }

  // Distinguish buddy-seeking demand ("求搭子/找徒步搭子") from organizer-led meetup ("组局/集合/余3位/报名")
  if (/(求搭子|找[^\n。！？]{0,8}搭子|寻[^\n。！？]{0,8}搭子)/.test(head) && !/(组局|集合|报名|余\s*\d+\s*[席位人名额])/.test(combined)) {
    demandScore += 2.5;
  }
  if (/(组局|集合|报名|余\s*\d+\s*[席位人名额]|观影团|夜跑|露营局|线下应援)/.test(combined)) {
    if (/(周六|周日|本周末|早\d{1,2}点|下午\d{1,2}点|晚\d{1,2}点|\d+月\d+[日号])/.test(combined)) {
      eventScore += 2.0;
    }
  }

  const ranked: readonly { readonly modality: ContentModality; readonly score: number }[] = [
    { modality: "alert", score: alertScore },
    { modality: "event", score: eventScore },
    { modality: "demand", score: demandScore },
    { modality: "supply", score: supplyScore },
  ];

  let bestModality: ContentModality = "story";
  let bestScore = 0;
  for (const entry of ranked) {
    if (entry.score > bestScore) {
      bestScore = entry.score;
      bestModality = entry.modality;
    }
  }

  if (bestScore < 2.2) {
    return "story";
  }
  // Long detailed narrative guide with weak accidental actionable mention stays story
  if (storyHits >= 4.5 && bestScore < 3.5 && bestModality !== "alert") {
    return "story";
  }

  return bestModality;
}

function detectGeo(text: string): {
  readonly geo_city: string | null;
  readonly geo_district: string | null;
} {
  let matchedCity: string | null = null;
  let matchedDistrict: string | null = null;
  let bestCityIdx = Number.POSITIVE_INFINITY;
  let bestDistrictIdx = Number.POSITIVE_INFINITY;

  for (const entry of CHINESE_GEO_GAZETTEER) {
    const cityIdx = text.indexOf(entry.city);
    if (cityIdx !== -1 && cityIdx < bestCityIdx) {
      bestCityIdx = cityIdx;
      matchedCity = entry.city;
    }

    for (const district of entry.districts) {
      const distIdx = text.indexOf(district);
      if (distIdx !== -1 && distIdx < bestDistrictIdx) {
        bestDistrictIdx = distIdx;
        matchedDistrict = district;
        if (matchedCity === null) {
          matchedCity = entry.city;
        }
      }
    }
  }

  // If a district matched in a city different from an earlier incidental city mention,
  // verify whether the matched city actually owns that district; if not, prefer the district's city when city wasn't explicit.
  if (matchedDistrict !== null && matchedCity !== null) {
    const cityEntry = CHINESE_GEO_GAZETTEER.find((c) => c.city === matchedCity);
    if (cityEntry && !cityEntry.districts.includes(matchedDistrict)) {
      const districtOwner = CHINESE_GEO_GAZETTEER.find((c) =>
        c.districts.includes(matchedDistrict as string),
      );
      if (districtOwner && bestDistrictIdx < bestCityIdx) {
        matchedCity = districtOwner.city;
      } else {
        // Find a district inside matchedCity if any
        matchedDistrict =
          cityEntry.districts.find((d) => text.includes(d)) ?? null;
      }
    }
  }

  return { geo_city: matchedCity, geo_district: matchedDistrict };
}

const DOMAIN_KEYWORD_LEXICON: readonly string[] = Object.freeze([
  "个人转租",
  "房东直租",
  "无中介费",
  "直租",
  "转租",
  "求租",
  "寻室友",
  "合租",
  "一居室",
  "两居室",
  "主卧",
  "次卧",
  "地铁",
  "地铁口",
  "民水民电",
  "押一付一",
  "朝南",
  "徒步",
  "轻徒步",
  "爬升",
  "补给点",
  "路线",
  "攻略",
  "避坑",
  "组局",
  "搭子",
  "网球",
  "羽毛球",
  "乒乓球",
  "露营",
  "夜跑",
  "独立咖啡",
  "手冲",
  "自费探店",
  "探店",
  "风味",
  "美食",
  "具身智能",
  "机器人",
  "传感器",
  "种子轮",
  "天使轮",
  "融资",
  "领投",
  "硬科技",
  "量产",
  "巡演",
  "应援",
  "演唱会",
  "观影团",
  "原价转",
  "闲置",
  "采购",
  "寻源",
  "供应商",
  "打样",
  "起订量",
  "供应链",
  "代工",
  "环保包装",
  "包装",
  "质检",
  "出海",
  "外贸",
  "定制",
  "合作",
]);

function extractKeywords(
  normalizedText: string,
  tags: readonly string[],
  geoCity: string | null,
  geoDistrict: string | null,
): readonly string[] {
  const result: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (raw: string): void => {
    const clean = raw.trim();
    if (!clean || clean.length > 24) {
      return;
    }
    const key = clean.toLowerCase();
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    result.push(clean);
  };

  // Hashtags from text (#话题 or #话题#)
  for (const m of normalizedText.matchAll(/#([\u3400-\u4dbf\u4e00-\u9fffa-zA-Z0-9_-]{2,20})#?/g)) {
    if (m[1]) {
      pushUnique(m[1]);
    }
  }

  for (const tag of tags) {
    pushUnique(tag.replace(/^#+/, ""));
  }

  if (geoCity) {
    pushUnique(geoCity);
  }
  if (geoDistrict) {
    pushUnique(geoDistrict);
  }

  for (const term of DOMAIN_KEYWORD_LEXICON) {
    if (normalizedText.includes(term)) {
      pushUnique(term);
    }
    if (result.length >= 12) {
      break;
    }
  }

  if (result.length < 12) {
    for (const m of normalizedText.matchAll(/\b([a-zA-Z][a-zA-Z0-9+_-]{1,16})\b/g)) {
      const word = m[1];
      if (!word) continue;
      if (/^(http|https|www|com|cn|the|and|for|with|from|this|that)$/i.test(word)) {
        continue;
      }
      pushUnique(word);
      if (result.length >= 12) {
        break;
      }
    }
  }

  return Object.freeze(result.slice(0, 12));
}

function buildSummary(title: string, body: string): string {
  const cleanTitle = title.replace(/\s+/g, " ").trim();
  const cleanBody = body.replace(/\s+/g, " ").trim();
  const source = cleanTitle
    ? cleanBody && !cleanBody.startsWith(cleanTitle)
      ? `${cleanTitle}：${cleanBody}`
      : cleanTitle
    : cleanBody;
  if (source.length <= 120) {
    return source;
  }
  return `${source.slice(0, 117).trimEnd()}...`;
}

function computeCircleAffinities(
  normalizedText: string,
  textTokens: ReadonlyMap<string, number>,
  keywords: readonly string[],
  geoCity: string | null,
  explicitCircleId: string | null | undefined,
  knownCircles: readonly KnownCircleSignature[],
): {
  readonly affinities: readonly CircleAffinityMatch[];
  readonly primary_circle_id: string | null;
} {
  if (knownCircles.length === 0) {
    return {
      affinities: Object.freeze([]),
      primary_circle_id: explicitCircleId || null,
    };
  }

  const lowerText = normalizedText.toLowerCase();
  const keywordSet = new Set(keywords.map((k) => k.toLowerCase()));
  const matches: CircleAffinityMatch[] = [];

  for (const circle of knownCircles) {
    if (explicitCircleId && circle.circle_id === explicitCircleId) {
      matches.push({
        circle_id: circle.circle_id,
        slug: circle.slug,
        title: circle.title,
        score: 1.0,
      });
      continue;
    }

    let score = 0;
    const lowerTitle = circle.title.normalize("NFKC").toLowerCase();
    const lowerSlug = circle.slug.toLowerCase();

    if (
      lowerText.includes(`#${lowerTitle}`) ||
      lowerText.includes(lowerTitle) ||
      lowerText.includes(`#${lowerSlug}`)
    ) {
      score += 0.58;
    }

    let tagHits = 0;
    for (const tag of circle.domain_tags) {
      const lt = tag.normalize("NFKC").toLowerCase().trim();
      if (!lt) continue;
      if (keywordSet.has(lt) || lowerText.includes(lt)) {
        tagHits += 1;
      }
    }
    score += Math.min(0.54, tagHits * 0.22);

    const titleTokens = extractFts5Tokens(
      circle.title.replace(/(?:当地|同城|本地|圈子|圈|社群|社区)/g, ""),
    );
    if (titleTokens.length > 0) {
      let titleOverlap = 0;
      for (const tok of titleTokens) {
        if (textTokens.has(tok)) {
          titleOverlap += 1;
        }
      }
      score += Math.min(0.32, (titleOverlap / titleTokens.length) * 0.36);
    }

    if (circle.geo_city) {
      if (geoCity === circle.geo_city) {
        score += 0.2;
      } else if (geoCity !== null && geoCity !== circle.geo_city) {
        score -= 0.35;
      }
    }

    const clamped = Math.round(Math.max(0, Math.min(1, score)) * 1000) / 1000;
    if (clamped >= 0.25) {
      matches.push({
        circle_id: circle.circle_id,
        slug: circle.slug,
        title: circle.title,
        score: clamped,
      });
    }
  }

  matches.sort((a, b) => b.score - a.score || a.circle_id.localeCompare(b.circle_id));

  // Keep ambiguous or location-incompatible suggestions available to the
  // composer. Neither alphabetic ID order nor a guessed city grants ownership.
  const first = matches[0];
  const city = first && knownCircles.find(c => c.circle_id === first.circle_id)?.geo_city;
  const inferred = first && first.score >= 0.35 && first.score !== matches[1]?.score &&
    (!city || city === geoCity) ? first.circle_id : null;
  const primaryCircleId = explicitCircleId?.trim() || inferred;

  return {
    affinities: Object.freeze(matches),
    primary_circle_id: primaryCircleId,
  };
}

interface ParsedTemporal {
  readonly expires_at_ms: number | null;
  readonly event_start_at_ms: number | null;
  readonly event_time_label: string | null;
  readonly time_window: string | null;
  readonly timeliness: "breaking" | "timely" | "evergreen";
}

function nextWeekdayChinaMs(
  nowMs: number,
  targetDow: number,
  hour: number,
  minute: number,
): number {
  const localNow = new Date(nowMs + CHINA_TZ_OFFSET_MS);
  const currentDow = localNow.getUTCDay();
  let daysAhead = (targetDow - currentDow + 7) % 7;

  const candidateUtc =
    Date.UTC(
      localNow.getUTCFullYear(),
      localNow.getUTCMonth(),
      localNow.getUTCDate() + daysAhead,
      hour,
      minute,
      0,
      0,
    ) - CHINA_TZ_OFFSET_MS;

  if (candidateUtc <= nowMs) {
    daysAhead += 7;
    return (
      Date.UTC(
        localNow.getUTCFullYear(),
        localNow.getUTCMonth(),
        localNow.getUTCDate() + daysAhead,
        hour,
        minute,
        0,
        0,
      ) - CHINA_TZ_OFFSET_MS
    );
  }
  return candidateUtc;
}

function parseTimeOfDay(text: string): {
  readonly hour: number;
  readonly minute: number;
  readonly suffixLabel: string;
} {
  const timeMatch = text.match(
    /(早上?|清晨|上午|中午|下午|傍晚|晚上?)?\s*(\d{1,2})\s*(?:[:：](\d{2})|[点时](半|\d{1,2}分?)?)/,
  );
  if (!timeMatch) {
    return { hour: 9, minute: 0, suffixLabel: "" };
  }
  const period = timeMatch[1] ?? "";
  let hour = Number.parseInt(timeMatch[2] ?? "9", 10);
  let minute = 0;
  if (timeMatch[3]) {
    minute = Number.parseInt(timeMatch[3], 10);
  } else if (timeMatch[4] === "半") {
    minute = 30;
  } else if (timeMatch[4]) {
    minute = Number.parseInt(timeMatch[4].replace("分", ""), 10) || 0;
  }

  if ((period.startsWith("下午") || period.startsWith("傍晚") || period.startsWith("晚")) && hour < 12) {
    hour += 12;
  }
  hour = Math.max(0, Math.min(23, hour));
  minute = Math.max(0, Math.min(59, minute));

  const minStr = String(minute).padStart(2, "0");
  return {
    hour,
    minute,
    suffixLabel: `${period || ""}${hour}:${minStr}`,
  };
}

function parseTemporalInfo(
  normalizedText: string,
  modality: ContentModality,
  nowMs: number,
): ParsedTemporal {
  let expiresAtMs: number | null = null;
  let eventStartAtMs: number | null = null;
  let eventTimeLabel: string | null = null;
  let timeWindow: string | null = null;

  // 1. Explicit hour window ("72小时", "48小时内", "24h")
  const hourMatch = normalizedText.match(/(\d{1,3})\s*(?:小时|h)(?:内|窗口期?|有效)?/i);
  if (hourMatch?.[1]) {
    const hours = Number.parseInt(hourMatch[1], 10);
    if (hours > 0 && hours <= 720) {
      expiresAtMs = nowMs + hours * HOUR_MS;
      timeWindow = `${hours}小时内`;
    }
  }

  // 2. Explicit day window ("3天内", "7天内", "15天有效")
  const dayMatch = normalizedText.match(/(\d{1,3})\s*天(?:内|有效|之内)?/);
  if (dayMatch?.[1] && expiresAtMs === null) {
    const days = Number.parseInt(dayMatch[1], 10);
    if (days > 0 && days <= 180) {
      expiresAtMs = nowMs + days * DAY_MS;
      timeWindow = `${days}天内`;
    }
  }

  // 3. End of month ("月底前", "本月底")
  if (/(?:本?月底前|本月底|月底入住)/.test(normalizedText)) {
    const localNow = new Date(nowMs + CHINA_TZ_OFFSET_MS);
    const endOfMonthMs =
      Date.UTC(
        localNow.getUTCFullYear(),
        localNow.getUTCMonth() + 1,
        0,
        23,
        59,
        59,
        999,
      ) - CHINA_TZ_OFFSET_MS;
    const resolvedEnd = endOfMonthMs > nowMs + 6 * HOUR_MS ? endOfMonthMs : nowMs + 14 * DAY_MS;
    if (expiresAtMs === null) {
      expiresAtMs = resolvedEnd;
    }
    timeWindow = timeWindow ?? "月底前";
  }

  // 4. Weekend / Saturday / Sunday ("本周末", "本周六", "周六早8点", "周日下午2点")
  const weekendMatch = normalizedText.match(
    /(?:本|这)?(周六|星期六|周日|星期日|星期天|周末)/,
  );
  if (weekendMatch?.[1]) {
    const token = weekendMatch[1];
    const targetDow =
      token === "周日" || token === "星期日" || token === "星期天" ? 0 : 6;
    const tod = parseTimeOfDay(normalizedText);
    eventStartAtMs = nextWeekdayChinaMs(nowMs, targetDow, tod.hour, tod.minute);
    const dayLabel =
      token === "周末"
        ? "本周末"
        : token.includes("日") || token.includes("天")
          ? "本周日"
          : "本周六";
    eventTimeLabel = tod.suffixLabel ? `${dayLabel} ${tod.suffixLabel}` : dayLabel;
    timeWindow = timeWindow ?? eventTimeLabel;
    if (expiresAtMs === null && (modality === "event" || modality === "demand")) {
      expiresAtMs = eventStartAtMs + (modality === "event" ? 2 * HOUR_MS : 24 * HOUR_MS);
    }
  }

  // 5. Explicit calendar date ("5月18日", "12月20号")
  if (eventStartAtMs === null) {
    const dateMatch = normalizedText.match(/(\d{1,2})月(\d{1,2})[日号](前)?/);
    if (dateMatch?.[1] && dateMatch?.[2]) {
      const month = Number.parseInt(dateMatch[1], 10);
      const day = Number.parseInt(dateMatch[2], 10);
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        const localNow = new Date(nowMs + CHINA_TZ_OFFSET_MS);
        const tod = parseTimeOfDay(normalizedText);
        let year = localNow.getUTCFullYear();
        let targetMs =
          Date.UTC(year, month - 1, day, tod.hour, tod.minute, 0, 0) -
          CHINA_TZ_OFFSET_MS;
        if (targetMs < nowMs - DAY_MS) {
          year += 1;
          targetMs =
            Date.UTC(year, month - 1, day, tod.hour, tod.minute, 0, 0) -
            CHINA_TZ_OFFSET_MS;
        }
        const label = `${month}月${day}日${tod.suffixLabel ? ` ${tod.suffixLabel}` : ""}`;
        if (dateMatch[3] === "前") {
          expiresAtMs = expiresAtMs ?? targetMs;
          timeWindow = timeWindow ?? `${month}月${day}日前`;
        } else if (modality === "event") {
          eventStartAtMs = targetMs;
          eventTimeLabel = label;
          timeWindow = timeWindow ?? label;
          expiresAtMs = expiresAtMs ?? targetMs + 2 * HOUR_MS;
        } else {
          timeWindow = timeWindow ?? label;
        }
      }
    }
  }

  // Default modality TTLs & timeliness
  let timeliness: "breaking" | "timely" | "evergreen";
  if (modality === "alert") {
    expiresAtMs = expiresAtMs ?? nowMs + 12 * HOUR_MS;
    timeliness = "breaking";
  } else if (modality === "demand") {
    expiresAtMs = expiresAtMs ?? nowMs + 14 * DAY_MS;
    timeliness = "timely";
  } else if (modality === "supply") {
    expiresAtMs = expiresAtMs ?? nowMs + 30 * DAY_MS;
    timeliness = "timely";
  } else if (modality === "event") {
    expiresAtMs =
      expiresAtMs ??
      (eventStartAtMs !== null ? eventStartAtMs + 2 * HOUR_MS : nowMs + 7 * DAY_MS);
    timeliness = "timely";
  } else {
    timeliness = /(?:刚刚|今天实测|突发|实时路况)/.test(normalizedText)
      ? "timely"
      : "evergreen";
  }

  return {
    expires_at_ms: expiresAtMs,
    event_start_at_ms: eventStartAtMs,
    event_time_label: eventTimeLabel,
    time_window: timeWindow,
    timeliness,
  };
}

function extractLocationLabel(
  normalizedText: string,
  geoCity: string | null,
  geoDistrict: string | null,
  modality: ContentModality,
): string | null {
  const gatherMatch = normalizedText.match(
    /(?:集合点?|地点|坐标|位置)[：:]\s*([^\n，。,；;!！]{2,20})/,
  );
  if (gatherMatch?.[1]) {
    return gatherMatch[1].trim();
  }

  const landmarkMatch = normalizedText.match(
    /([\u4e00-\u9fffa-zA-Z0-9]{2,10}(?:地铁站|地铁口|号线[^\s，。,；;]{1,6}站|站|牌坊|公园|山脚|入口|园区|广场|体育馆|中心))/,
  );
  if (landmarkMatch?.[1]) {
    const landmark = landmarkMatch[1].replace(/^(?:在|到|从|近|距|位于)/, "");
    if (landmark.length >= 2) {
      return geoCity && !landmark.includes(geoCity)
        ? `${geoCity} · ${landmark}`
        : landmark;
    }
  }

  if (modality === "event" || modality === "supply" || modality === "demand") {
    if (geoCity && geoDistrict) {
      return `${geoCity} · ${geoDistrict}`;
    }
    return geoCity ?? geoDistrict;
  }

  return null;
}

function parseBudgetRange(normalizedText: string): {
  readonly budget_min: number | null;
  readonly budget_max: number | null;
} {
  // 1. Wan range: "300万-1000万", "300-1000万", "50万~120万"
  const wanRange = normalizedText.match(
    /(\d+(?:\.\d+)?)\s*万?\s*[-~～至到]\s*(\d+(?:\.\d+)?)\s*万/,
  );
  if (wanRange?.[1] && wanRange?.[2]) {
    const a = Math.round(Number.parseFloat(wanRange[1]) * 10_000);
    const b = Math.round(Number.parseFloat(wanRange[2]) * 10_000);
    return { budget_min: Math.min(a, b), budget_max: Math.max(a, b) };
  }

  // 2. K / 千 range: "2.5k-3.5k", "25k-35k"
  const kRange = normalizedText.match(
    /(\d+(?:\.\d+)?)\s*[kK千]?\s*[-~～至到]\s*(\d+(?:\.\d+)?)\s*[kK千]/,
  );
  if (kRange?.[1] && kRange?.[2]) {
    const a = Math.round(Number.parseFloat(kRange[1]) * 1_000);
    const b = Math.round(Number.parseFloat(kRange[2]) * 1_000);
    return { budget_min: Math.min(a, b), budget_max: Math.max(a, b) };
  }

  // 3. Plain numeric range: "2500-3000", "2500~3200元/月"
  const plainRange = normalizedText.match(
    /(?:预算|租金|月租|薪资|价格|报价|费用|票价|约)?\s*(\d{3,7})\s*[-~～至到]\s*(\d{3,7})\s*(?:元|块|\/月|每月|左右|以内)?/,
  );
  if (plainRange?.[1] && plainRange?.[2]) {
    const a = Number.parseInt(plainRange[1], 10);
    const b = Number.parseInt(plainRange[2], 10);
    if (a >= 100 && b >= 100) {
      return { budget_min: Math.min(a, b), budget_max: Math.max(a, b) };
    }
  }

  // 4. Single monthly amount: "2650/月", "2650元/月", "每月2650"
  const monthlySingle = normalizedText.match(
    /(?:每月\s*(\d{3,6})|(\d{3,6})\s*(?:元|块)?\s*(?:\/|每)\s*月)/,
  );
  const monthlyVal = monthlySingle?.[1] ?? monthlySingle?.[2];
  if (monthlyVal) {
    const val = Number.parseInt(monthlyVal, 10);
    return { budget_min: val, budget_max: val };
  }

  // 5. Upper-bounded budget: "预算3000以内", "不超过500万", "3000以下"
  const upperBound = normalizedText.match(
    /(?:预算|上限|不超过|最多)[^\d]{0,4}(\d+(?:\.\d+)?)\s*(万|[kK千])?\s*(?:以内|以下)?|(\d+(?:\.\d+)?)\s*(万|[kK千])?\s*(?:以内|以下)/,
  );
  if (upperBound) {
    const rawNum = upperBound[1] ?? upperBound[3];
    const unit = upperBound[2] ?? upperBound[4] ?? "";
    if (rawNum) {
      const mult =
        unit === "万" ? 10_000 : unit === "k" || unit === "K" || unit === "千" ? 1_000 : 1;
      const val = Math.round(Number.parseFloat(rawNum) * mult);
      if (val >= 100) {
        return { budget_min: null, budget_max: val };
      }
    }
  }

  // 6. Single Wan amount: "500万种子轮", "融资300万"
  const singleWan = normalizedText.match(/(\d+(?:\.\d+)?)\s*万/);
  if (singleWan?.[1]) {
    const val = Math.round(Number.parseFloat(singleWan[1]) * 10_000);
    return { budget_min: val, budget_max: val };
  }

  // 7. Single USD M amount: "$2M"
  const usdM = normalizedText.match(/\$\s*(\d+(?:\.\d+)?)\s*[mM]\b/);
  if (usdM?.[1]) {
    const val = Math.round(Number.parseFloat(usdM[1]) * 1_000_000);
    return { budget_min: val, budget_max: val };
  }

  // 8. Single yuan amount with rent/price label: "租金2800", "2800元"
  const singleYuan = normalizedText.match(
    /(?:租金|月租|预算|转租价|原价|票价|均价|收费)\s*(\d{2,6})|(\d{3,6})\s*(?:元|块)(?![\d])/,
  );
  const yuanRaw = singleYuan?.[1] ?? singleYuan?.[2];
  if (yuanRaw) {
    const val = Number.parseInt(yuanRaw, 10);
    return { budget_min: val, budget_max: val };
  }

  return { budget_min: null, budget_max: null };
}

const KNOWN_DEALBREAKER_PATTERNS: readonly {
  readonly regex: RegExp;
  readonly label: string;
}[] = Object.freeze([
  { regex: /(?:不接中介|谢绝中介|中介勿扰|拒绝中介|不要中介|无中介费|免中介)/, label: "不接中介" },
  { regex: /(?:拒绝二房东|不接二房东|谢绝托管|不要托管)/, label: "拒绝二房东与托管" },
  { regex: /(?:谢绝外包|不接外包|拒绝外包|不要外包)/, label: "谢绝外包" },
  { regex: /(?:不看纯概念|拒绝纯概念|不聊纯概念|纯概念勿扰)/, label: "不看纯概念" },
  { regex: /(?:无原型(?:不[聊看接])?|必须有原型|需有原型|拒绝纯PPT)/i, label: "无原型" },
  { regex: /(?:谢绝黄牛|不接黄牛|拒绝黄牛|不接溢价|拒绝溢价)/, label: "谢绝黄牛溢价" },
  { regex: /(?:不接受宠物|不可养宠|禁养宠物)/, label: "不接受宠物" },
  { regex: /(?:禁烟|不抽烟|谢绝抽烟)/, label: "不抽烟" },
  { regex: /(?:鸽子勿扰|拒绝放鸽子|勿放鸽子)/, label: "拒绝放鸽子" },
  { regex: /(?:谢绝软广|谢绝推销|谢绝团购)/, label: "谢绝商业软广" },
]);

function extractDealbreakers(normalizedText: string): readonly string[] {
  const found: string[] = [];
  const seen = new Set<string>();

  for (const item of KNOWN_DEALBREAKER_PATTERNS) {
    if (item.regex.test(normalizedText) && !seen.has(item.label)) {
      seen.add(item.label);
      found.push(item.label);
    }
  }

  for (const m of normalizedText.matchAll(
    /(?:不接|谢绝|拒绝|不看)([\u4e00-\u9fffa-zA-Z0-9]{2,8})/g,
  )) {
    const phrase = m[0];
    if (phrase && !seen.has(phrase) && found.length < 6) {
      const covered = found.some(
        (existing) => existing.includes(phrase) || phrase.includes(existing),
      );
      if (!covered) {
        seen.add(phrase);
        found.push(phrase);
      }
    }
  }

  return Object.freeze(found.slice(0, 6));
}

function buildAutoQuestions(
  modality: ContentModality,
  normalizedText: string,
): string {
  const isHousing = /(?:转租|直租|求租|租房|合租|一居室|两居室|主卧|次卧|室友|押一付一)/.test(
    normalizedText,
  );
  const isVenture = /(?:融资|种子轮|天使轮|创投|领投|POC|具身智能|硬科技|传感器|合伙人)/i.test(
    normalizedText,
  );

  if (isHousing && modality === "supply") {
    return "1. 预计何时入住、计划租期大概多久？\n2. 是否本人自住，当前租金与看房时间是否合适？";
  }
  if (isHousing && modality === "demand") {
    return "1. 房源具体位置与步行到地铁站的距离？\n2. 是否为个人转租或房东直租（无中介费），何时方便看房？";
  }
  if (isVenture) {
    return "1. 请简述目前的产品原型/POC 进展与关键验证指标？\n2. 当前轮次、核心诉求及预期沟通安排？";
  }
  if (modality === "event") {
    return "1. 活动当天时间与集合地点是否确认能准时参与？\n2. 是否有相关经验/配速偏好或需要提前沟通的事项？";
  }
  if (modality === "supply") {
    return "1. 请简述您的具体需求场景与时间安排？\n2. 预期预算范围与偏好的对接方式？";
  }
  return "1. 请简述您可提供的核心方案/资源与匹配点？\n2. 预期报价或合作条件及方便沟通的时间？";
}

function extractImplicitCriteria(
  modality: ContentModality,
  title: string,
  normalizedText: string,
  keywords: readonly string[],
  temporal: ParsedTemporal,
  locationLabel: string | null,
): ImplicitMatchCriteria | null {
  if (modality !== "supply" && modality !== "demand" && modality !== "event") {
    return null;
  }

  const { budget_min, budget_max } = parseBudgetRange(normalizedText);
  const dealbreakers = extractDealbreakers(normalizedText);
  const mustHaveTags = Object.freeze(keywords.slice(0, 8));

  const baseGoal = (title || normalizedText.split(/[\n。！？]/)[0] || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);

  return Object.freeze({
    goal_summary: baseGoal || `${MODALITY_LABELS_ZH[modality]}对接`,
    must_have_tags: mustHaveTags,
    dealbreakers,
    budget_min,
    budget_max,
    time_window: temporal.time_window,
    event_location: locationLabel,
    auto_questions: buildAutoQuestions(modality, normalizedText),
  });
}

function fnv1a64(input: string): bigint {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash;
}

// Newlines in normalizedCombined separate fields, so each can be tokenized once.
// Tags participate in circle overlap but have zero weight in the stored SimHash.
function postTokenWeights(
  title: string,
  body: string,
  tags: readonly string[],
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  const add = (text: string, weight: number): void => {
    for (const token of extractFts5Tokens(text)) {
      counts.set(token, (counts.get(token) ?? 0) + weight);
    }
  };
  add(title, 2);
  add(body, 1);
  for (const tag of tags) add(tag, 0);
  return counts;
}

/** Preserve the on-disk 64-bit fingerprint, including its set-on-tie rule. */
function computeSimhash64(tokens: ReadonlyMap<string, number>): string {
  const weights = new Int32Array(64);
  for (const [token, weight] of tokens) {
    if (weight === 0) continue;
    const h = fnv1a64(token);
    // Both halves are exact JS integers. Avoid a BigInt shift for every bit.
    const low = Number(h & 0xffffffffn);
    const high = Number(h >> 32n);
    for (let bit = 0; bit < 32; bit += 1) {
      const mask = 1 << bit;
      weights[bit] = (weights[bit] ?? 0) + ((low & mask) ? weight : -weight);
      weights[bit + 32] = (weights[bit + 32] ?? 0) + ((high & mask) ? weight : -weight);
    }
  }

  const hexHalf = (offset: number): string => {
    let bits = 0;
    for (let bit = 0; bit < 32; bit += 1) {
      if ((weights[offset + bit] ?? 0) >= 0) bits |= 1 << bit;
    }
    return (bits >>> 0).toString(16).padStart(8, "0");
  };
  return hexHalf(32) + hexHalf(0);
}

/**
 * Deterministic Tier-1 Fast Enricher (`<2ms`, zero network/LLM dependencies).
 * Extracts modality, Chinese geo hierarchy, circle affinities, temporal bounds,
 * implicit screening/pairing criteria, SHA-256 content digest, and 64-bit SimHash.
 */
export function fastEnrichPost(input: FastEnrichInput): FastEnrichResult {
  const nowMs = input.now_ms ?? Date.now();
  const title = (input.title ?? "").normalize("NFKC").trim();
  const body = (input.body ?? "").normalize("NFKC").trim();
  const tags = input.tags ?? [];
  const normalizedCombined = [title, body, ...tags].filter(Boolean).join("\n");

  const contentModality = detectContentModality(title, body);
  const modalityLabelZh = MODALITY_LABELS_ZH[contentModality];
  const { geo_city, geo_district } = detectGeo(normalizedCombined);
  const keywords = extractKeywords(normalizedCombined, tags, geo_city, geo_district);
  const summary = buildSummary(title, body);
  const tokens = postTokenWeights(title, body, input.known_circles?.length ? tags : []);

  const { affinities, primary_circle_id } = computeCircleAffinities(
    normalizedCombined,
    tokens,
    keywords,
    geo_city,
    input.explicit_circle_id,
    input.known_circles ?? [],
  );

  const temporal = parseTemporalInfo(normalizedCombined, contentModality, nowMs);
  const locationLabel = extractLocationLabel(
    normalizedCombined,
    geo_city,
    geo_district,
    contentModality,
  );
  const implicitCriteria = extractImplicitCriteria(
    contentModality,
    title,
    normalizedCombined,
    keywords,
    temporal,
    locationLabel,
  );

  const canonicalHashInput = `${title}\n${body}`.replace(/\s+/g, " ").trim();
  const contentSha256 = createHash("sha256")
    .update(canonicalHashInput, "utf8")
    .digest("hex");
  const simhash64 = computeSimhash64(tokens);

  return Object.freeze({
    content_modality: contentModality,
    modality_label_zh: modalityLabelZh,
    summary,
    keywords,
    geo_city,
    geo_district,
    timeliness: temporal.timeliness,
    primary_circle_id,
    circle_affinities: affinities,
    content_sha256: contentSha256,
    simhash64,
    expires_at_ms: temporal.expires_at_ms,
    event_start_at_ms: temporal.event_start_at_ms,
    event_time_label: temporal.event_time_label,
    event_location_label: locationLabel,
    implicit_criteria: implicitCriteria,
  });
}
