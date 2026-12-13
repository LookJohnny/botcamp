import {
  API_ERROR_CODES,
  BotCampApiError,
  type V55Field,
  type V55Intent,
  type V55IntentInput,
  type V55Mode,
} from "@botcamp/contracts";

export const methods: Record<V55Mode, { title: string; deliverable: string }> = {
  workshop: { title: "合办一场试用工作坊", deliverable: "试用工作坊执行手册" },
  diagnosis: { title: "一起诊断首次使用体验", deliverable: "体验停顿点与验证方案" },
  cofound: { title: "共同规划长期增长实验", deliverable: "含分工、投入与复盘日期的六周实验计划" },
  project: { title: "合作完成一个小项目", deliverable: "项目试做方案与验收清单" },
};

export function invalid(message: string): never {
  throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, message);
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("请提供完整的合作意向。");
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string, max: number, optional = false): string {
  if (value === undefined && optional) return "";
  if (typeof value !== "string" || (!optional && !value.trim()) || value.trim().length > max) {
    invalid(`请检查${label}，最多 ${max} 个字符。`);
  }
  return value.trim();
}

function items(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || !value.length || value.length > 8) invalid(`${label}需填写 1 到 8 项。`);
  return [...new Set(value.map(item => text(item, label, 80)))];
}

function choice<const T extends string>(value: unknown, options: readonly T[]): T {
  if (typeof value !== "string" || !options.includes(value as T)) invalid("请检查合作方式与授权选项。");
  return value as T;
}

function fields(value: unknown): V55Field[] {
  if (!Array.isArray(value) || value.length > 5) invalid("请逐项选择可以分享的内容。");
  return [...new Set(value.map(field => choice(field, ["goal", "offers", "needs", "availability", "proof"])))].sort();
}

// Construct a fresh allow-list projection. Unrecognized source fields never enter storage or indexes.
export function parseIntent(raw: unknown, now: number): V55IntentInput {
  const input = object(raw);
  const share = object(input.sharing);
  if (input.confirmed !== true || typeof share.prechat !== "boolean") invalid("请先预览并确认本次分享。");
  const audience = choice(share.audience, ["public", "members", "circle", "person", "matching"]);
  const identity = choice(share.identity, ["recommendation", "invitation", "accepted", "alias"]);
  const explicit = input.circleId === undefined ? undefined : text(input.circleId, "圈子标识", 120);
  const target = audience === "circle" ? text(share.target ?? explicit, "圈子标识", 120)
    : audience === "person" ? text(share.target, "指定接收者", 120).replace(/^@/, "") : undefined;
  const circleId = explicit ?? (audience === "circle" ? target : undefined);
  if (circleId?.includes("\0")) invalid("请检查圈子标识。");
  if (audience === "circle" && target !== circleId) invalid("分享圈子与当前圈子不一致。");
  const relay = fields(share.relay);
  const assistantFields = share.prechat
    ? fields(share.assistantFields ?? relay) : [];
  if (audience === "matching" && (relay.length || share.prechat)) {
    invalid("仅匹配的内容不能预聊或展示给他人。");
  }
  const expiry = Date.parse(text(share.expiresAt, "有效期", 50));
  if (!Number.isFinite(expiry) || expiry <= now || expiry - now > 366 * 86400000) {
    invalid("请选择未来一年内的授权截止时间。");
  }
  if (!Array.isArray(input.modes) || input.modes.length === 0 || input.modes.length > 4) {
    invalid("至少选择一种合作方式。");
  }
  const modes = [...new Set(input.modes.map(mode =>
    choice(mode, ["workshop", "diagnosis", "cofound", "project"]),
  ))];
  const term = choice(input.term, ["short", "long", "either"]);
  if (term === "short" && modes.every(mode => mode === "cofound")) invalid("短期合作不适用长期共建。");
  const intentId = input.intentId === undefined ? undefined : text(input.intentId, "目标标识", 100);
  if (intentId && (typeof input.version !== "number" || !Number.isSafeInteger(input.version))) {
    invalid("修改时需要当前目标的版本号。");
  }
  return {
    ...(intentId ? { intentId, version: Number(input.version) } : {}),
    ...(circleId ? { circleId } : {}),
    goal: text(input.goal, "目标", 240),
    offers: items(input.offers, "能提供的资源"),
    needs: items(input.needs, "希望得到的支持"),
    alias: text(input.alias, "项目化名", 40),
    proof: text(input.proof, "证明", 240, true),
    availability: text(input.availability, "时间", 80, true),
    modes, term, confirmed: true,
    sharing: {
      audience, ...(target ? { target: audience === "person" ? target.toLowerCase() : target } : {}), identity,
      prechat: share.prechat, assistantFields, relay, expiresAt: new Date(expiry).toISOString(),
    },
  };
}

// Explicit resource vocabulary, never inferred from a job title or from the private goal.
const resources: readonly [string, RegExp][] = [
  ["trial", /试用(?:产品|环境|空间|账号|权限|席位|版本|软件)|(?:产品|工具|软件).{0,6}(?:试用|原型|体验)|(?:真实|实际|实操|实战|练习|实践|验证).{0,3}(?:案例|课题|项目|场景|样本|产品)|诊断(?:对象|样本)|测试产品|可用原型|demo product|pilot project/i],
  ["teams", /(?:社群|社区)(?:成员|资源|招募|运营|渠道|组织|用户|团队|活动)|试用.{0,4}(?:团队|用户|人群|客户)|招募.{0,5}(?:团队|用户|体验|试用)|首批.{0,3}(?:团队|用户|客户)|种子用户|拉新|内测用户|冷启动渠道|user recruitment|trial teams/i],
  ["diagnosis", /产品分析|(?:体验|激活|留存|流程|产品|上手|新手).{0,4}(?:分析|诊断|研究|观察|测试|改进|优化|验证)|用户(?:研究|访谈|观察)|可用性测试|激活障碍|诊断方法|上手卡点|ux research|activation audit/i],
  ["growth", /长期.{0,4}(?:共建|增长|运营)|增长(?:实验|规划|方案|策略|渠道|共建|运营)|(?:共同|持续|负责).{0,4}增长|growth experiments/i],
  ["design", /(?:界面|视觉|交互|网站|ui|品牌)设计|设计稿|wireframes/i],
  ["build", /(?:产品|软件|网页|前端|网站|原型|全栈)开发|技术实现|搭建原型|engineering prototype/i],
];

const negation = /没有|没法|尚无|并无|暂无|无法|无需|无意|无(?=试用)|不(?:提供|愿意?|能|需要|要|招|接受|接|做|包含|含|支持|参与|负责|考虑|承诺|长期)|暂不|拒绝|非(?!常|营利)/;
const shortOnly = /(?:无法|拒绝|不(?:能|接受|接|愿意?|支持|考虑|承诺)?)(?:参与|提供|做)?长期|(?:只|仅)(?:能|愿意)?(?:做|提供|限|接受|接)?(?:一次|单次|短期)/;
const profession = /(?:经理|总监|负责人|主理人|分析师|设计师|工程师|顾问|主管|ceo|cmo|cto|cfo|coo)$/;

export function hasRestriction(label: string): boolean {
  return negation.test(label) || shortOnly.test(label);
}

function normalizeResource(label: string): string {
  return label.normalize("NFKC").toLowerCase().replace(/【|\[/g, "(").replace(/】|\]/g, ")");
}

// A refusal can narrow a broad topic even when it is in a separate label.
// Compare the subject of the refusal, e.g. 留存分析 and 留存诊断 share 留存.
function exclusions(labels: readonly string[]): string[] {
  const denied: string[] = [];
  for (const label of labels) {
    if (!negation.test(label)) continue;
    for (const part of normalizeResource(label).split(/[(),;。!?\n]/)) {
      const match = negation.exec(part);
      if (!match) continue;
      const subject = part.slice(match.index + match[0].length).trim()
        .replace(/^(?:再)?(?:提供|需要|接受|做|接|含|招)/, "");
      for (const item of subject.split(/[、或和]/)) {
        const stem = item.trim().replace(/^(.{2,}?)(?:设计|分析|诊断|开发|研究|优化)$/, "$1");
        if (stem.length >= 2) denied.push(stem);
      }
    }
  }
  return denied;
}

export function resourceTokens(
  values: readonly string[], direction: "needs" | "offers", opposite: readonly string[] = [], indexed?: string[],
): string[] {
  const denied = exclusions(opposite);
  if (!denied.length && indexed) return indexed;
  const tokens = new Set<string>();
  for (const raw of values) {
    const main = normalizeResource(raw)
      .replace(/\([^()]*\)/g, note => negation.test(note) ? "" : note);
    for (const clause of main.split(/[,;。!?\n]|但是|但|不过/)) {
      if (negation.test(clause) || denied.some(subject => clause.includes(subject))) continue;
      let value = clause.trim()
        .replace(/^(?:我方|我)?(?:可以|可|能|愿意|只)?(?:提供|寻找|希望得到|需要|想找|想要|具备|拥有|做)/, "").trim();
      if (value.length < 2 || /^(?:首席营销官|合作|资源|项目|增长|团队|不限)$/.test(value)) continue;
      if (profession.test(value)) {
        // Only concrete work before the role qualifies, never the role itself.
        const work = value.substring(0, value.lastIndexOf("的"));
        if (!resources.some(([, re]) => re.test(work)) || profession.test(work)) {
          if (direction === "needs" && /长期.{0,4}增长/.test(value)) tokens.add("topic:growth");
          continue;
        }
        value = work;
      }
      tokens.add("exact:" + value);
      for (const [token, re] of resources) if (re.test(value)) tokens.add("topic:" + token);
    }
  }
  return [...tokens];
}

export interface V55Terms {
  needs: string[];
  offers: string[];
}

export function sharedResources(a: V55Intent, b: V55Intent, left?: V55Terms, right?: V55Terms): V55Terms {
  const common = (side: keyof V55Terms, other: keyof V55Terms) => {
    const own = resourceTokens(a[side], side, b[other], left?.[side]);
    const peer = resourceTokens(b[other], other, a[side], right?.[other]);
    return own.filter(token => peer.includes(token));
  };
  return { needs: common("needs", "offers"), offers: common("offers", "needs") };
}

function declinesLongTerm(intent: V55Intent): boolean {
  return shortOnly.test(intent.goal) || shortOnly.test(intent.availability) ||
    intent.offers.some(label => shortOnly.test(label)) || intent.needs.some(label => shortOnly.test(label));
}

export function compatibleModes(
  a: V55Intent, b: V55Intent, sharedResources: readonly string[],
): V55Mode[] {
  if (a.term !== "either" && b.term !== "either" && a.term !== b.term) return [];
  // A checked box permits a route. The matching resources must also support it.
  return a.modes.filter(mode => {
    if (!b.modes.includes(mode)) return false;
    if ((mode === "cofound" || a.term === "long" || b.term === "long") &&
        (declinesLongTerm(a) || declinesLongTerm(b))) return false;
    if (mode === "workshop") return sharedResources.some(value =>
      value === "topic:teams" || /工作坊|实操活动|组织活动|招募|学员|社群|体验团队/.test(value));
    if (mode === "diagnosis") return sharedResources.some(value =>
      value === "topic:diagnosis" || /诊断|用户调研|体验走查|可用性/.test(value));
    if (mode === "cofound") return a.term !== "short" && b.term !== "short" &&
      sharedResources.some(value => value === "topic:growth" || /长期共建|增长实验/.test(value));
    return true;
  });
}

export function canRecommend(intent: V55Intent): boolean {
  const { audience, relay } = intent.sharing;
  return audience !== "matching" && relay.includes("needs") && relay.includes("offers");
}

interface TimeWindow {
  periods: string[];
  days: string[];
  slots: string[];
}

function timeWindows(value: string): TimeWindow[] {
  const normalized = value.replace(/个?(?:星期|礼拜)/g, "周")
    .replace(/早上/g, "上午").replace(/夜间/g, "晚上");
  const windows: TimeWindow[] = [];
  let current: TimeWindow = { periods: [], days: [], slots: [] };
  const tokens = /([这本下])?周(六[日天]|[一二三四五六日天末])?|下个?月|工作日|(上午|下午|晚上)/g;
  for (const [token, week, day, slot] of normalized.matchAll(tokens)) {
    if (slot) {
      current.slots.push(slot);
      continue;
    }
    if (token === "周") continue;
    const period = token.endsWith("月") ? "month" : week === "下" ? "next" : week ? "this" : "";
    // Keep each date paired with its own slots. A following bare weekday inherits the week.
    if (current.days.length || current.slots.length || (period && current.periods.length)) {
      windows.push(current);
      current = { periods: current.periods, days: [], slots: [] };
    }
    if (period) current.periods = [period];
    if (token === "工作日") current.days = [..."一二三四五"];
    else if (day) current.days = day === "末" ? ["六", "日"] : [...day.replace("天", "日")];
  }
  windows.push(current);
  if (/近期|最近/.test(value)) {
    for (const window of windows) if (!window.periods.length) window.periods = ["this", "next"];
  }
  return windows;
}

function timesOverlap(left: string, right: string): boolean {
  // Unspecified dimensions place no restriction on the other party.
  const overlaps = (a: string[], b: string[]) => !a.length || !b.length || a.some(item => b.includes(item));
  const candidates = timeWindows(right);
  return timeWindows(left).some(a => candidates.some(b =>
    overlaps(a.periods, b.periods) && overlaps(a.days, b.days) && overlaps(a.slots, b.slots)));
}

export function runRuleCheck(a: V55Intent, b: V55Intent, mode?: V55Mode): "verified" | "missing" {
  // Each side independently checks only the structured fields authorized for this purpose.
  // There is no external model invocation, generated transcript or claim of human agreement.
  for (const side of [a, b]) {
    const allowed = side.sharing.assistantFields ?? [];
    if (!allowed.includes("needs") || !allowed.includes("offers") ||
        !allowed.includes("availability") || !side.availability ||
        /待定|未定|不确定|没空|无空|暂停|暂不/.test(side.availability)) return "missing";
  }
  const { needs, offers } = sharedResources(a, b);
  if (!needs.length || !offers.length) return "missing";
  const modes = compatibleModes(a, b, [...needs, ...offers]);
  if (!modes.length || (mode && !modes.includes(mode))) return "missing";
  return timesOverlap(a.availability, b.availability) ? "verified" : "missing";
}
