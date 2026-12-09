import { redactSensitiveDiagnostics } from "@botcamp/agent-adapter";

export type ScreeningSourceKind = "post" | "profile";

export type ScreeningEvalStatus =
  | "collecting"
  | "matched"
  | "borderline"
  | "mismatched";

export type ScreeningSessionStatus =
  | ScreeningEvalStatus
  | "handed_off"
  | "declined";

export const SCREENING_STATUS_LABELS: Readonly<
  Record<ScreeningSessionStatus, string>
> = Object.freeze({
  collecting: "AI 正在了解情况",
  matched: "高度匹配 · 推荐本人接手",
  borderline: "部分匹配 · 建议进一步确认",
  mismatched: "方向不符 · AI 已礼貌说明",
  handed_off: "真人已接手直聊",
  declined: "已礼貌婉拒归档",
});

export interface ParsedScreeningEval {
  readonly status: ScreeningEvalStatus;
  readonly score: number | null;
  readonly applicant_summary: string;
  readonly reason_summary: string;
  readonly highlights: readonly string[];
}

export interface ScreeningEvalParseResult {
  readonly visibleText: string;
  readonly evalData: ParsedScreeningEval | null;
}

export type ScreeningMemoryRuleKind =
  | "must_ask"
  | "pitfall_avoid"
  | "faq_answer"
  | "praise_pattern";

export interface ScreeningMemoryRuleInput {
  readonly rule_kind: ScreeningMemoryRuleKind;
  readonly rule_text: string;
}

export interface ScreeningPromptContext {
  readonly sourceKind: ScreeningSourceKind;
  readonly title: string;
  readonly hostDisplayName: string;
  readonly applicantDisplayName: string;
  readonly assistantDisplayName: string;
  readonly assistantCustomPrompt?: string;
  readonly criteriaSummary: string;
  readonly questionsToAsk: string;
  readonly rejectRules: string;
  readonly memories?: readonly ScreeningMemoryRuleInput[];
}

export interface ScreeningHeuristicInput {
  readonly sourceKind: ScreeningSourceKind;
  readonly title: string;
  readonly hostDisplayName: string;
  readonly applicantDisplayName: string;
  readonly criteriaSummary: string;
  readonly questionsToAsk: string;
  readonly rejectRules: string;
  readonly applicantMessages: readonly string[];
  readonly memories?: readonly ScreeningMemoryRuleInput[];
}

export interface ScreeningHeuristicResult {
  readonly replyText: string;
  readonly evalData: ParsedScreeningEval;
}

const EVAL_START_TAG = "<<<SCREENING_EVAL";
const EVAL_END_TAG = "SCREENING_EVAL>>>";
const COMPLETE_EVAL_BLOCK_REGEX =
  /<<<SCREENING_EVAL[\s\S]*?SCREENING_EVAL>>>/gi;
const OPEN_EVAL_BLOCK_REGEX = /<<<SCREENING_EVAL[\s\S]*$/i;

/**
 * Strips any `<<<SCREENING_EVAL ... SCREENING_EVAL>>>` metadata block (including
 * partial trailing delimiters while streaming) so applicants NEVER see internal tags.
 */
export function stripScreeningEvalForDisplay(
  rawText: string,
  options?: { readonly isStreaming?: boolean },
): string {
  let cleaned = rawText.replace(COMPLETE_EVAL_BLOCK_REGEX, "");
  cleaned = cleaned.replace(OPEN_EVAL_BLOCK_REGEX, "");
  cleaned = cleaned.replace(/SCREENING_EVAL>>>/gi, "");
  // Never leak raw internal numeric match score badges in visitor-facing bubbles
  cleaned = cleaned.replace(
    /[（(【[]?\s*(?:内部)?(?:AI\s*)?匹配(?:度|评分|得分|分值)\s*[：:]?\s*\d{1,3}\s*分(?:\s*[/／]\s*100\s*分?)?\s*[）)】\]]?/gu,
    "",
  );

  if (options?.isStreaming === true) {
    // Trim any partial trailing prefix of `<<<SCREENING_EVAL` (length >= 2, e.g. `<<`, `<<<`, `<<<SCR`)
    const maxCheck = Math.min(cleaned.length, EVAL_START_TAG.length - 1);
    for (let len = maxCheck; len >= 2; len -= 1) {
      const suffix = cleaned.slice(cleaned.length - len);
      if (EVAL_START_TAG.startsWith(suffix.toUpperCase())) {
        cleaned = cleaned.slice(0, cleaned.length - len);
        break;
      }
    }
  }

  return cleaned.replace(/\n{3,}/g, "\n\n").trim();
}

function normalizeEvalStatus(raw: unknown): ScreeningEvalStatus | null {
  if (typeof raw !== "string") {
    return null;
  }
  const lower = raw.trim().toLowerCase();
  if (
    lower === "collecting" ||
    lower === "matched" ||
    lower === "borderline" ||
    lower === "mismatched"
  ) {
    return lower;
  }
  if (
    lower === "unmatched" ||
    lower === "polite_decline" ||
    lower === "declined" ||
    lower === "rejected"
  ) {
    return "mismatched";
  }
  return null;
}

function extractJsonObjectFromEvalBlock(blockInner: string): unknown {
  let trimmed = blockInner.trim();
  // Unwrap optional fenced code block like ```json ... ```
  const fenceMatch = /^```(?:json)?\s*\r?\n?([\s\S]*?)```$/i.exec(trimmed);
  if (fenceMatch && typeof fenceMatch[1] === "string") {
    trimmed = fenceMatch[1].trim();
  }
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    return null;
  }
  try {
    return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as unknown;
  } catch {
    return null;
  }
}

/**
 * Extracts and validates the trailing `<<<SCREENING_EVAL ... SCREENING_EVAL>>>` JSON block
 * and returns a 100% clean human-readable `visibleText` bubble alongside the parsed eval.
 */
export function parseScreeningEvalOutput(
  rawText: string,
): ScreeningEvalParseResult {
  const scrubbed = redactSensitiveDiagnostics(rawText);
  const visibleText = stripScreeningEvalForDisplay(scrubbed, {
    isStreaming: false,
  });

  // Prefer the last eval block if multiple appeared
  const blockMatches = [
    ...scrubbed.matchAll(/<<<SCREENING_EVAL([\s\S]*?)(?:SCREENING_EVAL>>>|$)/gi),
  ];
  const lastMatch =
    blockMatches.length > 0 ? blockMatches[blockMatches.length - 1] : null;
  const rawInner = lastMatch?.[1];
  if (!rawInner) {
    return Object.freeze({ visibleText, evalData: null });
  }

  const parsed = extractJsonObjectFromEvalBlock(rawInner);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return Object.freeze({ visibleText, evalData: null });
  }

  const obj = parsed as Record<string, unknown>;
  const status = normalizeEvalStatus(obj["status"]);
  if (!status) {
    return Object.freeze({ visibleText, evalData: null });
  }

  const rawScore = obj["score"] ?? obj["match_score"];
  let score: number | null = null;
  if (typeof rawScore === "number" && Number.isFinite(rawScore)) {
    score = Math.min(100, Math.max(0, Math.round(rawScore)));
  } else if (typeof rawScore === "string" && /^\d+$/.test(rawScore.trim())) {
    score = Math.min(100, Math.max(0, Number.parseInt(rawScore.trim(), 10)));
  }

  const applicantSummary =
    typeof obj["applicant_summary"] === "string"
      ? redactSensitiveDiagnostics(obj["applicant_summary"]).trim().slice(0, 300)
      : "";
  const reasonSummary =
    typeof obj["reason_summary"] === "string"
      ? redactSensitiveDiagnostics(obj["reason_summary"]).trim().slice(0, 500)
      : "";

  const rawHighlights = Array.isArray(obj["highlights"])
    ? obj["highlights"]
    : Array.isArray(obj["qa_highlights"])
      ? obj["qa_highlights"]
      : [];
  const highlights: string[] = [];
  for (const item of rawHighlights) {
    if (typeof item === "string") {
      const cleanItem = redactSensitiveDiagnostics(item).trim().slice(0, 160);
      if (cleanItem.length > 0 && !highlights.includes(cleanItem)) {
        highlights.push(cleanItem);
        if (highlights.length >= 8) {
          break;
        }
      }
    }
  }

  return Object.freeze({
    visibleText,
    evalData: Object.freeze({
      status,
      score,
      applicant_summary: applicantSummary,
      reason_summary: reasonSummary,
      highlights: Object.freeze(highlights),
    }),
  });
}

const MEMORY_KIND_PROMPT_LABEL: Readonly<
  Record<ScreeningMemoryRuleKind, string>
> = Object.freeze({
  must_ask: "📋 必问登记",
  pitfall_avoid: "🚫 避坑谢绝",
  faq_answer: "💡 标准答复",
  praise_pattern: "👍 成功经验",
});

/**
 * Formats a Bot's《避坑小本本》coaching memories as a concise prompt block for
 * both screening turns and regular Bot conversations.
 */
export function formatBotMemoriesPromptBlock(
  memories: readonly ScreeningMemoryRuleInput[] | undefined,
): string {
  if (!memories || memories.length === 0) {
    return "";
  }
  const lines: string[] = ["【主理人亲授《避坑小本本》规则】"];
  for (const mem of memories.slice(0, 20)) {
    const clean = mem.rule_text.trim();
    if (clean.length === 0) {
      continue;
    }
    const label = MEMORY_KIND_PROMPT_LABEL[mem.rule_kind] ?? "📌 规则";
    lines.push(`- [${label}] ${clean}`);
  }
  if (lines.length === 1) {
    return "";
  }
  lines.push(
    "请严格落实以上《避坑小本本》经验：命中「避坑谢绝」项时温和礼貌说明并判为不匹配；对方问及「标准答复」相关事项时直接用主理人交代的标准口径解答；信息不足时优先核实「必问登记」事项。",
  );
  return lines.join("\n");
}

/**
 * Builds the natural, warm, non-technical Chinese system prompt instructing the AI
 * assistant to screen semantically and emit a strip-safe `<<<SCREENING_EVAL` block.
 */
export function buildScreeningSystemPrompt(ctx: ScreeningPromptContext): string {
  const sourceLabel =
    ctx.sourceKind === "post" ? "广场需求帖初筛对接" : "个人主页迎宾初筛";
  const customLine =
    ctx.assistantCustomPrompt && ctx.assistantCustomPrompt.trim().length > 0
      ? `补充人设说明：${ctx.assistantCustomPrompt.trim()}`
      : null;
  const memoriesBlock = formatBotMemoriesPromptBlock(ctx.memories);

  return [
    `你是「${ctx.hostDisplayName}」的专属对接助理（${ctx.assistantDisplayName}），正在负责「${ctx.title}」的${sourceLabel}。`,
    ...(customLine ? [customLine] : []),
    `【主人核心要求】${ctx.criteriaSummary || "了解对方来意、核心经验与合作/对接意向"}`,
    `【希望先确认的问题】${ctx.questionsToAsk || "请礼貌了解对方相关背景、期望与时间安排"}`,
    `【明确不合适 / 需礼貌婉拒的情况】${ctx.rejectRules || "与核心需求方向明显不符、广告推销或明显不具备关键条件"}`,
    ...(memoriesBlock.length > 0 ? ["", memoriesBlock] : []),
    "",
    "【沟通与判断原则】",
    `1. 始终以温暖、尊重、真诚、生活化的中文直接回复对方（${ctx.applicantDisplayName}），切勿居高临下，也不要说出任何技术黑话或系统内部字段。根据「${ctx.title}」的实际业务语境（如投融资、供应链寻源、商业合作、生活服务或岗位招聘）自然交流，非招聘帖切勿生搬硬套“应聘/岗位/入职”等招聘措辞。`,
    "2. 硬性门槛与否定词优先拦截：必须先检查对方是否触犯硬性数字门槛（如“至少/不少于 X 家/年/元/件”“低于 X 婉拒”）或明确否定核心能力（如“不会/不懂/没做过/无经验/达不到”）。一旦明确违反最低数量/预算/年限门槛或否定关键技能，必须判定为 mismatched 且 score <= 32，绝不能因为出现关键词而给高分！",
    "3. 精准识别语义背后的本质场景差异（例如：招聘 200 人电子厂食堂大锅饭快炒主厨 vs 擅长一对一产妇月子餐精细调理的厨师，虽然都叫厨师，但体量、出餐节奏与工作场景完全不同，应判定为 mismatched 并礼貌解释差异）。",
    "4. 分情况回复（严禁在对访客可见的回复正文中透露“匹配度 XX 分”等内部数字评分！）：",
    "   - 若触犯硬门槛或方向明显不符（mismatched）：礼貌肯定对方的专长或坦诚沟通，温和说明门槛或方向差异，感谢对方关注；",
    "   - 若信息还不够完整（collecting）或部分符合还差关键点（borderline）：结合主理人实际设定的问题亲切追问 1~2 句；",
    `   - 若高度匹配（matched）：热情告知对方很契合需求，已经把亮点摘要发给「${ctx.hostDisplayName}」，主理人查看后会尽快本人接手直接沟通。`,
    "5. 请务必在整段回复的最末尾附上下列结构化评估块（系统会自动剥离解析，绝不会展示给对方；请保证 JSON 合法、单层字段完整）：",
    EVAL_START_TAG,
    `{"status":"matched"|"borderline"|"mismatched"|"collecting","score":88,"applicant_summary":"一句话概括对方背景与意向","reason_summary":"用大白话向主人说明判断依据与场景匹配度","highlights":["要点1","要点2"]}`,
    EVAL_END_TAG,
  ].join("\n");
}

// ─── Offline / Fallback Semantic Screening Analyzer ──────────────────────────

const BULK_CANTEEN_CHEF_SIGNALS = [
  "大锅饭",
  "大锅菜",
  "食堂",
  "员工餐",
  "团餐",
  "工厂",
  "电子厂",
  "工地",
  "厂里",
  "颠大勺",
  "大勺",
  "快炒",
  "批量出餐",
  "百人",
  "千人",
  "200人",
  "300人",
  "500人",
  "上百人",
  "几百人",
  "食堂主厨",
  "后厨主厨",
];

const CULINARY_SPECIALTY_MISMATCH_CLUSTERS: readonly {
  readonly label: string;
  readonly keywords: readonly string[];
}[] = [
  {
    label: "产妇月子餐与精细营养调理",
    keywords: [
      "月子餐",
      "产妇",
      "催乳",
      "月嫂",
      "坐月子",
      "营养汤",
      "母婴餐",
      "产后调理",
    ],
  },
  {
    label: "西点烘焙与甜品制作",
    keywords: ["西点", "烘焙", "蛋糕", "面包师", "甜品", "裱花", "咖啡师"],
  },
  {
    label: "私房精致小炒/高端怀石日料",
    keywords: ["私房菜", "精致小炒", "怀石", "日料", "刺身", "法餐", "摆盘"],
  },
  {
    label: "纯学徒/零厨艺上灶经验",
    keywords: ["纯学徒", "学徒", "零经验", "没掌过勺", "刚学做饭", "打荷新手"],
  },
];

const AD_SPAM_SIGNALS = [
  "推销",
  "广告推广",
  "群发广告",
  "精准获客",
  "低价促销",
  "加微信领",
  "免费领资料",
  "刷单",
  "网贷",
  "贷款办理",
  "办卡优惠",
  "卖课",
  "代运营推广",
  "引流拓客",
  "外呼系统",
];

const GENERIC_REJECT_STOPWORDS = new Set<string>([
  "仅做过",
  "只做过",
  "方向不符",
  "不合适",
  "礼貌回绝",
  "礼貌婉拒",
  "拒绝",
  "排除",
  "不要",
  "不接受",
  "厨师",
  "人员",
  "经验",
  "工作",
  "情况",
  "相关",
  "方面",
  "没有",
  "或者",
  "以及",
]);

const DOUBLE_POSITIVE_MASK_REGEX =
  /(?:不低于|不少于|不亚于|不只是|不仅做过|不仅|不止|不可或缺|不得不|没问题|没有问题|毫无问题)/gu;

const EXPANDED_NEGATION_CUE_REGEX =
  /(?:完全不会|根本不会|并不会|也不会|不会|不懂|不太懂|不擅长|不熟悉|不了解|没学过|没写过|没用过|没接触过|没做过|没有做过|从未做过|从来没做过|没掌过勺|毫无|零经验|无经验|没有经验|并无|没有|缺乏|缺少|低于|不足|少于|不到|不够|达不到|未达到|不满足|不符合|不具备|不是|并非|不做|不接|不能|无法)/u;

const SUFFIX_NEGATION_CUE_REGEX =
  /^\s*(?:完全|实在|确实|真的|基本|几乎|还|暂|目前)?\s*(?:不会|不懂|不擅长|不熟悉|没做过|没有做过|没学过|没接触过|没有经验|无经验|零经验|达不到|不满足|不符合|不够|不足|低于|少于|缺乏)/u;

function maskNonNegationIdioms(clause: string): string {
  return clause.replace(DOUBLE_POSITIVE_MASK_REGEX, (m) =>
    " ".repeat(m.length),
  );
}

function splitIntoScreeningClauses(text: string): readonly string[] {
  return text
    .split(/[。！？!?\n；;，,]+|(?:但是|不过|然而|但(?![是]))/u)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function analyzeTermOccurrences(
  haystack: string,
  term: string,
): { readonly hasUnnegated: boolean; readonly hasNegated: boolean } {
  const cleanTerm = term.trim().toLowerCase();
  if (cleanTerm.length === 0) {
    return { hasUnnegated: false, hasNegated: false };
  }
  const clauses = splitIntoScreeningClauses(haystack.toLowerCase());
  let hasUnnegated = false;
  let hasNegated = false;

  for (const clause of clauses) {
    let idx = clause.indexOf(cleanTerm);
    while (idx !== -1) {
      // Ensure short ASCII tokens (e.g. "go", "ai", "js") match on word boundaries
      const isAsciiToken = /^[a-z0-9_+-]+$/.test(cleanTerm);
      if (isAsciiToken) {
        const prevChar = idx > 0 ? (clause[idx - 1] ?? "") : "";
        const nextChar =
          idx + cleanTerm.length < clause.length
            ? (clause[idx + cleanTerm.length] ?? "")
            : "";
        if (/[a-z0-9_]/.test(prevChar) || /[a-z0-9_]/.test(nextChar)) {
          idx = clause.indexOf(cleanTerm, idx + cleanTerm.length);
          continue;
        }
      }

      const maskedClause = maskNonNegationIdioms(clause);
      const before = maskedClause.slice(0, idx);
      const after = maskedClause.slice(idx + cleanTerm.length);
      const isNeg =
        EXPANDED_NEGATION_CUE_REGEX.test(before) ||
        SUFFIX_NEGATION_CUE_REGEX.test(after);
      if (isNeg) {
        hasNegated = true;
      } else {
        hasUnnegated = true;
      }
      idx = clause.indexOf(cleanTerm, idx + cleanTerm.length);
    }
  }

  return { hasUnnegated, hasNegated };
}

function containsTermUnnegated(haystack: string, term: string): boolean {
  return analyzeTermOccurrences(haystack, term).hasUnnegated;
}

function containsTermExplicitlyNegated(
  haystack: string,
  term: string,
): boolean {
  const res = analyzeTermOccurrences(haystack, term);
  return res.hasNegated && !res.hasUnnegated;
}

function extractRejectPhrases(rejectRules: string): readonly string[] {
  if (rejectRules.trim().length === 0) {
    return Object.freeze([]);
  }
  const rawSegments = rejectRules
    .split(/[、,，;；。/｜|\n]+/)
    .map((s) =>
      s
        .trim()
        .replace(/^(?:仅做过|只做过|只做|仅限|排除|不接受|不要|拒绝|婉拒|比如|例如|如)/, "")
        .replace(/(?:的方向不符|方向不符|不合适|礼貌回绝|礼貌婉拒|均不考虑|暂不考虑|请勿打扰|等)$/, "")
        .trim(),
    )
    .filter((s) => s.length >= 2 && !GENERIC_REJECT_STOPWORDS.has(s));

  const out: string[] = [];
  for (const seg of rawSegments) {
    // Also split sub-clauses connected by `或`
    const subParts = seg
      .split(/或/)
      .map((p) => p.trim())
      .filter((p) => p.length >= 2 && !GENERIC_REJECT_STOPWORDS.has(p));
    for (const part of subParts) {
      if (!out.includes(part)) {
        out.push(part);
      }
      // Also capture crisp 2-3 char core terms inside longer phrases like "产妇月子餐"
      for (const kw of [
        "月子餐",
        "产妇",
        "私房菜",
        "精致小炒",
        "西点",
        "烘焙",
        "学徒",
        "推销",
        "广告",
        "中介",
        "兼职",
        "刷单",
      ]) {
        if (part.includes(kw) && !out.includes(kw)) {
          out.push(kw);
        }
      }
    }
  }
  return Object.freeze(out);
}

function extractPositiveDomainTokens(criteriaText: string): readonly string[] {
  const domainCatalog = [
    "大锅饭",
    "大锅菜",
    "食堂",
    "员工餐",
    "团餐",
    "工厂",
    "电子厂",
    "快炒",
    "颠大勺",
    "主厨",
    "厨师",
    "试菜",
    "婚礼",
    "跟拍",
    "摄影",
    "摄像",
    "修图",
    "徒步",
    "露营",
    "户外",
    "爬山",
    "装修",
    "设计",
    "家教",
    "钢琴",
    "英语",
    "宠物",
    "寄养",
    "遛狗",
    "代购",
    "二手",
    "租房",
    "合租",
    "供货",
    "供应链",
    "代工",
    "打样",
    "跨境",
    "独立站",
    "出海",
    "投流",
    "投放",
    "直播",
    "私域",
    "融资",
    "投资",
    "种子轮",
    "天使轮",
    "食材",
    "合作",
    "餐饮",
    "后端开发",
    "前端开发",
    "全栈开发",
    "客户端",
    "小程序",
    "大模型",
    "算法",
    "数据分析",
    "自动化",
    "开发",
    "全栈",
    "前端",
    "后端",
    "产品",
    "运营",
    "剪辑",
    "文案",
    "翻译",
    "咨询",
    "财税",
    "法务",
  ];
  const matched: string[] = [];
  for (const token of domainCatalog) {
    if (criteriaText.includes(token) && !matched.includes(token)) {
      matched.push(token);
    }
  }
  // Collect explicit skill phrases after requirement verbs (e.g. "熟悉 Python 与后端微服务", "精通跨境电商投放")
  const skillClauseMatches = criteriaText.matchAll(
    /(?:熟悉|精通|擅长|掌握|具备|需有|必须懂|要求懂)\s*([A-Za-z0-9_+#.\-\u4e00-\u9fa5、/与和及\s]{2,24})/gu,
  );
  for (const m of skillClauseMatches) {
    const rawGroup = m[1] ?? "";
    const parts = rawGroup
      .split(/[、/，,。；;\s]|与|和|以及|及|或/u)
      .map((s) =>
        s
          .trim()
          .replace(/(?:经验|能力|背景|技术|开发经验|优先|以上)$/u, "")
          .trim(),
      )
      .filter((s) => s.length >= 2 && s.length <= 12);
    for (const part of parts) {
      const normalized = /^[A-Za-z0-9_+#.-]+$/.test(part)
        ? part.toLowerCase()
        : part;
      if (!GENERIC_REJECT_STOPWORDS.has(normalized) && !matched.includes(normalized)) {
        matched.push(normalized);
      }
    }
  }
  // Also collect English/alphanumeric tokens (len >= 2 for tech/business acronyms like go, js, ts, ai, bd, pr, qa)
  const enStopwords = new Set([
    "the",
    "and",
    "for",
    "with",
    "from",
    "that",
    "this",
    "have",
    "are",
    "not",
  ]);
  const enMatches =
    criteriaText.toLowerCase().match(/[a-z][a-z0-9_+#.-]{1,}/g) ?? [];
  for (const en of enMatches) {
    if (!enStopwords.has(en) && !matched.includes(en)) {
      matched.push(en);
    }
  }
  return Object.freeze(matched);
}

type CanonicalThresholdUnitFamily =
  | "money_cny"
  | "money_usd"
  | "orgs"
  | "years"
  | "people"
  | "items"
  | "days"
  | "count";

interface NumericThresholdRule {
  readonly family: CanonicalThresholdUnitFamily;
  readonly topicTag: "budget" | "salary" | "revenue" | "general";
  readonly minNormalized: number;
  readonly rawNumberText: string;
  readonly rawUnitText: string;
  readonly sourceClause: string;
}

interface ApplicantNumericMention {
  readonly family: CanonicalThresholdUnitFamily;
  readonly topicTag: "budget" | "salary" | "revenue" | "general";
  readonly normalizedValue: number;
  readonly rawLabel: string;
}

const CN_DIGIT_MAP: Readonly<Record<string, number>> = Object.freeze({
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
});

function parseFlexibleNumber(raw: string): number | null {
  const cleaned = raw.replace(/,/g, "").trim();
  if (cleaned.length === 0) {
    return null;
  }
  if (cleaned === "半") {
    return 0.5;
  }
  if (/^\d+(?:\.\d+)?$/.test(cleaned)) {
    const val = Number.parseFloat(cleaned);
    return Number.isFinite(val) ? val : null;
  }
  if (cleaned === "百" || cleaned === "上百") return 100;
  if (cleaned === "几百") return 300;
  if (cleaned === "千" || cleaned === "上千") return 1000;
  if (cleaned === "几千") return 3000;
  if (cleaned === "十") return 10;
  if (cleaned === "十几") return 12;

  let total = 0;
  let current = 0;
  let matchedAny = false;
  for (const ch of cleaned) {
    const digit = CN_DIGIT_MAP[ch];
    if (digit !== undefined) {
      current = digit;
      matchedAny = true;
    } else if (ch === "十") {
      total += (current === 0 ? 1 : current) * 10;
      current = 0;
      matchedAny = true;
    } else if (ch === "百") {
      total += (current === 0 ? 1 : current) * 100;
      current = 0;
      matchedAny = true;
    } else if (ch === "千") {
      total += (current === 0 ? 1 : current) * 1000;
      current = 0;
      matchedAny = true;
    } else {
      return null;
    }
  }
  total += current;
  return matchedAny ? total : null;
}

function classifyNumericTopic(
  contextSlice: string,
): "budget" | "salary" | "revenue" | "general" {
  const lower = contextSlice.toLowerCase();
  if (/(?:月薪|底薪|年薪|薪资|工资)/.test(lower)) {
    return "salary";
  }
  if (/(?:mrr|arr|gmv|营收|流水|收入|销售额)/.test(lower)) {
    return "revenue";
  }
  if (/(?:预算|报价|费用|单价|客单价|起投|投资额|金额)/.test(lower)) {
    return "budget";
  }
  return "general";
}

function normalizeThresholdUnit(
  rawUnit: string,
  contextSlice: string,
): { readonly family: CanonicalThresholdUnitFamily; readonly scale: number } | null {
  const u = rawUnit.trim();
  const lowerCtx = contextSlice.toLowerCase();
  const hasUsdCue = /(?:\$|usd|美元|美金|刀|mrr|arr)/.test(lowerCtx);

  switch (u) {
    case "元":
    case "块":
    case "RMB":
    case "rmb":
      return { family: hasUsdCue ? "money_usd" : "money_cny", scale: 1 };
    case "美元":
    case "美金":
      return { family: "money_usd", scale: 1 };
    case "千元":
      return { family: "money_cny", scale: 1000 };
    case "万":
    case "万元":
    case "w":
    case "W":
      return { family: hasUsdCue ? "money_usd" : "money_cny", scale: 10_000 };
    case "k":
    case "K":
      return { family: hasUsdCue ? "money_usd" : "money_cny", scale: 1000 };
    case "家":
      return { family: "orgs", scale: 1 };
    case "万家":
      return { family: "orgs", scale: 10_000 };
    case "年":
      return { family: "years", scale: 1 };
    case "个月":
      return { family: "years", scale: 1 / 12 };
    case "人":
    case "名":
      return { family: "people", scale: 1 };
    case "万人":
      return { family: "people", scale: 10_000 };
    case "件":
    case "套":
    case "台":
    case "箱":
    case "单":
      return { family: "items", scale: 1 };
    case "万件":
      return { family: "items", scale: 10_000 };
    case "天":
      return { family: "days", scale: 1 };
    case "个":
      return { family: "count", scale: 1 };
    default:
      return null;
  }
}

const UNIT_CAPTURE_SOURCE =
  "(万人|万件|万家|万元|万|千元|美元|美金|元|块|RMB|rmb|k|K|w|W|家|年|个月|人|名|件|套|台|箱|单|天|个)";
const NUM_CAPTURE_SOURCE =
  "(\\d+(?:[.,]\\d+)?|半|[零一二两三四五六七八九十百千]+)";

function extractNumericMinimumThresholds(params: {
  readonly criteriaText: string;
  readonly questionsText: string;
  readonly rejectText: string;
  readonly memories: readonly ScreeningMemoryRuleInput[];
}): readonly NumericThresholdRule[] {
  const rules: NumericThresholdRule[] = [];
  const addRule = (
    numRaw: string,
    unitRaw: string,
    fullText: string,
    matchIndex: number,
    matchLen: number,
  ): void => {
    const parsedNum = parseFlexibleNumber(numRaw);
    if (parsedNum === null || parsedNum <= 0) {
      return;
    }
    const ctxStart = Math.max(0, matchIndex - 18);
    const ctxEnd = Math.min(fullText.length, matchIndex + matchLen + 18);
    const contextSlice = fullText.slice(ctxStart, ctxEnd);
    const normUnit = normalizeThresholdUnit(unitRaw, contextSlice);
    if (!normUnit) {
      return;
    }
    const minNormalized = parsedNum * normUnit.scale;
    const topicTag = classifyNumericTopic(contextSlice);
    const existingIdx = rules.findIndex(
      (r) => r.family === normUnit.family && r.topicTag === topicTag,
    );
    const candidate: NumericThresholdRule = {
      family: normUnit.family,
      topicTag,
      minNormalized,
      rawNumberText: numRaw,
      rawUnitText: unitRaw,
      sourceClause: contextSlice.replace(/\s+/g, " ").trim(),
    };
    if (existingIdx >= 0) {
      const prev = rules[existingIdx];
      if (prev && candidate.minNormalized > prev.minNormalized) {
        rules[existingIdx] = candidate;
      }
    } else {
      rules.push(candidate);
    }
  };

  const memoryRejectText = params.memories
    .filter((m) => m.rule_kind === "pitfall_avoid")
    .map((m) => m.rule_text)
    .join("；");
  const memoryAskText = params.memories
    .filter((m) => m.rule_kind === "must_ask")
    .map((m) => m.rule_text)
    .join("；");

  const positiveSources = [
    params.criteriaText,
    params.questionsText,
    params.rejectText,
    memoryAskText,
    memoryRejectText,
  ].filter((s) => s.trim().length > 0);

  // 1. Prefix minimum floors: 至少 / 不少于 / 不低于 / 最低 / 起订量 / 大于 / >= ...
  const minPrefixRegex = new RegExp(
    `(?:至少(?:有|具备|达到|服务|做过)?|不少于|不低于|最低|门槛(?:为)?|起订量?(?:为)?|MOQ\\s*[:：]?|大于|超过|满|>=|≥)\\s*(?:\\$|¥|￥)?\\s*${NUM_CAPTURE_SOURCE}\\s*${UNIT_CAPTURE_SOURCE}`,
    "giu",
  );
  // 2. Suffix minimum floors: X 年以上 / X 件起订 / X 家及以上
  const minSuffixRegex = new RegExp(
    `(?:\\$|¥|￥)?\\s*${NUM_CAPTURE_SOURCE}\\s*${UNIT_CAPTURE_SOURCE}\\s*(?:及以上|以上|起订|起步)`,
    "giu",
  );

  for (const src of positiveSources) {
    for (const m of src.matchAll(minPrefixRegex)) {
      if (m[1] && m[2] && m.index !== undefined) {
        addRule(m[1], m[2], src, m.index, m[0].length);
      }
    }
    for (const m of src.matchAll(minSuffixRegex)) {
      if (m[1] && m[2] && m.index !== undefined) {
        addRule(m[1], m[2], src, m.index, m[0].length);
      }
    }
  }

  // 3. Reject floors in rejectRules / pitfall_avoid: 少于 / 低于 / 不足 / 不到 / < X unit
  const rejectFloorInRejectRulesRegex = new RegExp(
    `(?:少于|低于|不足|不到|未满|小于|<=|≤|<)\\s*(?:\\$|¥|￥)?\\s*${NUM_CAPTURE_SOURCE}\\s*${UNIT_CAPTURE_SOURCE}`,
    "giu",
  );
  for (const rejSrc of [params.rejectText, memoryRejectText]) {
    if (rejSrc.trim().length === 0) continue;
    for (const m of rejSrc.matchAll(rejectFloorInRejectRulesRegex)) {
      if (m[1] && m[2] && m.index !== undefined) {
        addRule(m[1], m[2], rejSrc, m.index, m[0].length);
      }
    }
  }

  // 4. Reject floors stated inside goal / questionsToAsk with explicit decline verb
  const rejectFloorWithVerbRegex = new RegExp(
    `(?:少于|低于|不足|不到|未满|小于|<=|≤|<)\\s*(?:\\$|¥|￥)?\\s*${NUM_CAPTURE_SOURCE}\\s*${UNIT_CAPTURE_SOURCE}[^。；;\\n]{0,24}?(?:拒绝|婉拒|谢绝|不考虑|暂不考虑|不符|不接|不收|免谈|排除)`,
    "giu",
  );
  for (const src of [params.criteriaText, params.questionsText]) {
    if (src.trim().length === 0) continue;
    for (const m of src.matchAll(rejectFloorWithVerbRegex)) {
      if (m[1] && m[2] && m.index !== undefined) {
        addRule(m[1], m[2], src, m.index, m[0].length);
      }
    }
  }

  return Object.freeze(rules);
}

function extractApplicantNumericMentions(
  applicantText: string,
): readonly ApplicantNumericMention[] {
  const mentions: ApplicantNumericMention[] = [];

  if (/(?:零经验|无经验|没有经验|完全没做过|刚毕业没经验)/u.test(applicantText)) {
    mentions.push({
      family: "years",
      topicTag: "general",
      normalizedValue: 0,
      rawLabel: "0年（无相关经验）",
    });
  }
  if (/(?:0\s*家|零客户|还没有客户案例|没有企业客户|暂无客户案例)/u.test(applicantText)) {
    mentions.push({
      family: "orgs",
      topicTag: "general",
      normalizedValue: 0,
      rawLabel: "0家",
    });
  }
  if (/半年/u.test(applicantText)) {
    mentions.push({
      family: "years",
      topicTag: "general",
      normalizedValue: 0.5,
      rawLabel: "半年",
    });
  }

  const mentionRegex = new RegExp(
    `(?:\\$|¥|￥)?\\s*${NUM_CAPTURE_SOURCE}\\s*${UNIT_CAPTURE_SOURCE}`,
    "giu",
  );
  for (const m of applicantText.matchAll(mentionRegex)) {
    const numRaw = m[1];
    const unitRaw = m[2];
    if (!numRaw || !unitRaw || m.index === undefined) {
      continue;
    }
    const parsedNum = parseFlexibleNumber(numRaw);
    if (parsedNum === null || parsedNum < 0) {
      continue;
    }
    const ctxStart = Math.max(0, m.index - 18);
    const ctxEnd = Math.min(applicantText.length, m.index + m[0].length + 12);
    const ctxSlice = applicantText.slice(ctxStart, ctxEnd);
    const normUnit = normalizeThresholdUnit(unitRaw, ctxSlice);
    if (!normUnit) {
      continue;
    }
    // If applicant says "不到 3 年" / "不足 5000 元" / "少于 3 家", discount slightly below stated number
    const prefixSlice = applicantText.slice(Math.max(0, m.index - 6), m.index);
    const isStrictlyLess = /(?:不到|不足|少于|低于|未满|<\s*)$/u.test(
      prefixSlice,
    );
    const effectiveVal = isStrictlyLess
      ? Math.max(0, parsedNum * normUnit.scale * 0.8)
      : parsedNum * normUnit.scale;
    mentions.push({
      family: normUnit.family,
      topicTag: classifyNumericTopic(ctxSlice),
      normalizedValue: effectiveVal,
      rawLabel: `${isStrictlyLess ? "不足" : ""}${numRaw}${unitRaw}`,
    });
  }

  return Object.freeze(mentions);
}

function findViolatedNumericThreshold(
  thresholds: readonly NumericThresholdRule[],
  applicantMentions: readonly ApplicantNumericMention[],
): {
  readonly rule: NumericThresholdRule;
  readonly actual: ApplicantNumericMention;
} | null {
  if (thresholds.length === 0 || applicantMentions.length === 0) {
    return null;
  }
  for (const rule of thresholds) {
    const sameFamily = applicantMentions.filter((m) => m.family === rule.family);
    if (sameFamily.length === 0) {
      continue;
    }
    const topicMatched =
      rule.topicTag !== "general"
        ? sameFamily.filter(
            (m) => m.topicTag === rule.topicTag || m.topicTag === "general",
          )
        : sameFamily;
    if (topicMatched.length === 0) {
      continue;
    }
    // Use the highest relevant figure the applicant cited for that metric so e.g. "做过1家大厂和3家SMB" (=3) isn't unfairly penalized,
    // while "只有 1 家" (=1 vs >=3) or "预算 100 元" (=100 vs >=5000) clearly triggers!
    let bestCandidate = topicMatched[0];
    if (!bestCandidate) {
      continue;
    }
    for (const item of topicMatched) {
      if (item.normalizedValue > bestCandidate.normalizedValue) {
        bestCandidate = item;
      }
    }
    if (bestCandidate.normalizedValue < rule.minNormalized) {
      return { rule, actual: bestCandidate };
    }
  }
  return null;
}

function inferDefaultQuestionsForContext(
  title: string,
  criteriaSummary: string,
): string {
  const combined = `${title} ${criteriaSummary}`;
  if (/(?:融资|投资|种子轮|天使轮|MRR|ARR|BP|路演|基金|机构)/iu.test(combined)) {
    return "方便简单介绍下贵方关注的赛道阶段、单笔合作/投资规模，以及希望重点交流的方向吗？";
  }
  if (/(?:代工|供应链|采购|询盘|起订量|供货|渠道|商务合作|品牌合作)/iu.test(combined)) {
    return "方便简单说明下您的需求数量/合作规模、期望交期以及大致预算范围吗？";
  }
  if (/(?:招聘|急招|诚招|主厨|厨师|工程师|开发|设计师|岗位|月薪)/iu.test(combined)) {
    return "方便简单介绍下您的相关实战经验，以及最快可沟通或到岗的时间安排吗？";
  }
  const cleanTitle = title.replace(/^(?:咨询对接|应聘\/咨询|迎宾初筛)[：:]\s*/u, "").trim();
  return cleanTitle.length > 0
    ? `围绕「${cleanTitle}」，方便简单介绍下您的具体诉求、关键条件与时间安排吗？`
    : "方便简单介绍下您的具体来意、核心诉求与时间安排吗？";
}

function extractHighlightsFromApplicantText(
  applicantText: string,
  extraTags: readonly string[],
): readonly string[] {
  const highlights: string[] = [];
  const push = (item: string): void => {
    const clean = item.trim().slice(0, 120);
    if (clean.length > 0 && !highlights.includes(clean)) {
      highlights.push(clean);
    }
  };

  const expMatch = /(\d+|[一二两三四五六七八九十]+)\s*年[^，。；\n]{0,16}/.exec(
    applicantText,
  );
  if (expMatch?.[0]) {
    push(`相关经验：${expMatch[0].trim()}`);
  }

  const availMatch =
    /(?:随时|明天|后天|下周|本周|月底|立即|马上|周[一二三四五六日天]|周末)[^，。；\n]{0,16}/.exec(
      applicantText,
    );
  if (availMatch?.[0]) {
    push(`时间/到岗：${availMatch[0].trim()}`);
  }

  const budgetMatch =
    /(?:预算|月薪|报价|费用|薪资)[^，。；\n]{0,16}|(?:\d+(?:\.\d+)?\s*(?:万|千|元|块))/.exec(
      applicantText,
    );
  if (budgetMatch?.[0]) {
    push(`预算/待遇意向：${budgetMatch[0].trim()}`);
  }

  for (const tag of extraTags) {
    push(tag);
  }

  if (highlights.length === 0) {
    const firstSentence = applicantText
      .split(/[。！？\n]+/)
      .map((s) => s.trim())
      .find((s) => s.length > 0);
    if (firstSentence) {
      push(firstSentence.slice(0, 80));
    }
  }

  return Object.freeze(highlights.slice(0, 5));
}

function summarizeApplicantText(applicantText: string): string {
  const compact = applicantText.replace(/\s+/g, " ").trim();
  if (compact.length <= 120) {
    return compact;
  }
  return `${compact.slice(0, 119)}…`;
}

const POSITIVE_REQUIREMENT_CLAUSE_PREFIX =
  /^(?:必须|需要|需具备|需有|需|要求|至少|优先|侧重|建议|确保|应该|一定要|务必|只收|仅收|只招|仅招|欢迎)/;

const NEGATIVE_CONDITION_PREFIX = /^(?:没有|无|没|不能|不可|不愿|不会|缺乏|缺)/;

const PITFALL_CORE_KEYWORDS = [
  "短期兼职",
  "兼职",
  "临时工",
  "暑期工",
  "小时工",
  "日结",
  "月子餐",
  "产妇",
  "小锅炖汤",
  "炖汤",
  "私房菜",
  "精致小炒",
  "西点烘焙",
  "西点",
  "烘焙",
  "学徒",
  "推销",
  "广告",
  "中介",
  "挂靠",
  "刷单",
  "互免",
  "古装写真",
  "写真",
  "异地远程",
  "远程兼职",
];

function extractPitfallMemoryTriggers(ruleText: string): readonly {
  readonly phrase: string;
  readonly isNegativeForm: boolean;
}[] {
  const triggers: { readonly phrase: string; readonly isNegativeForm: boolean }[] =
    [];
  const seen = new Set<string>();
  const addTrigger = (raw: string, isNegativeForm: boolean): void => {
    const clean = raw.trim();
    if (clean.length < 2 || GENERIC_REJECT_STOPWORDS.has(clean)) {
      return;
    }
    const key = `${isNegativeForm ? "neg" : "pos"}:${clean.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      triggers.push({ phrase: clean, isNegativeForm });
    }
  };

  // First split by sentence/comma boundaries so positive requirement clauses (e.g. "必须有百人以上...") are excluded
  const clauses = ruleText
    .split(/[,，;；。\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const clause of clauses) {
    if (POSITIVE_REQUIREMENT_CLAUSE_PREFIX.test(clause)) {
      continue;
    }
    const subItems = clause
      .split(/[、/｜|]|或|以及|及/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    for (const rawItem of subItems) {
      if (POSITIVE_REQUIREMENT_CLAUSE_PREFIX.test(rawItem)) {
        continue;
      }
      const stripped = rawItem
        .replace(
          /^(?:不接受|不能接受|暂不接受|不考虑|暂不考虑|不要|不收|拒绝|礼貌谢绝|礼貌婉拒|婉拒|排除|谢绝|严禁|禁止|只做过|仅做过|只做|仅做|只干|仅限|如果对方|凡是|对于|遇到|如遇|比如|例如|如)/,
          "",
        )
        .replace(
          /(?:的师傅礼貌谢绝|的人礼貌谢绝|的礼貌谢绝|的请婉拒|的不要|的谢绝|的厨师|的师傅|的候选人|的人|方向不符|礼貌谢绝|礼貌婉拒|均不考虑|暂不考虑|不合适|一律谢绝|直接婉拒|不予考虑|请勿打扰|不考虑|谢绝|婉拒|不要|等)$/,
          "",
        )
        .trim();

      if (stripped.length >= 2) {
        const isNeg = NEGATIVE_CONDITION_PREFIX.test(stripped);
        addTrigger(stripped, isNeg);

        // Handle "XXX的YYY" modifier pattern (e.g. "只接急单的画师" -> "急单", "没有健康证的师傅" -> "没有健康证")
        const deIdx = stripped.indexOf("的");
        if (deIdx >= 2) {
          const beforeDe = stripped.slice(0, deIdx).trim();
          const beforeIsNeg = NEGATIVE_CONDITION_PREFIX.test(beforeDe);
          const modifier = beforeIsNeg
            ? beforeDe
            : beforeDe.replace(/^(?:只做|只接|只干|仅做|仅接)/, "").trim();
          if (modifier.length >= 2) {
            addTrigger(modifier, beforeIsNeg);
          }
        }
      }

      for (const kw of PITFALL_CORE_KEYWORDS) {
        if (rawItem.includes(kw)) {
          addTrigger(kw, false);
        }
      }
    }
  }

  return Object.freeze(triggers);
}

interface MatchedPitfallMemory {
  readonly ruleText: string;
  readonly matchedPhrases: readonly string[];
}

function matchPitfallAvoidMemories(
  applicantText: string,
  memories: readonly ScreeningMemoryRuleInput[] | undefined,
): MatchedPitfallMemory | null {
  if (!memories || memories.length === 0) {
    return null;
  }
  const lower = applicantText.toLowerCase();
  for (const mem of memories) {
    if (mem.rule_kind !== "pitfall_avoid") {
      continue;
    }
    const triggers = extractPitfallMemoryTriggers(mem.rule_text);
    const hits: string[] = [];
    for (const trig of triggers) {
      const target = trig.phrase.toLowerCase();
      const matched = trig.isNegativeForm
        ? lower.includes(target)
        : containsTermUnnegated(lower, target);
      if (matched && !hits.includes(trig.phrase)) {
        hits.push(trig.phrase);
      }
    }
    if (hits.length > 0) {
      return Object.freeze({
        ruleText: mem.rule_text.trim(),
        matchedPhrases: Object.freeze(hits),
      });
    }
  }
  return null;
}

const FAQ_TOPIC_SYNONYM_GROUPS: readonly (readonly string[])[] = Object.freeze([
  ["食宿", "住宿", "宿舍", "吃住", "包吃", "包住", "住处", "房补", "单间"],
  ["夫妻房", "家属", "带家属", "伴侣", "随迁"],
  ["薪资", "工资", "月薪", "待遇", "发薪", "底薪", "提成", "补贴", "奖金"],
  ["休假", "月休", "双休", "单休", "调休", "加班", "排班", "工时"],
  ["健康证", "体检", "证件", "办证", "报销"],
  ["试菜", "试工", "面试", "入职", "到岗", "入住"],
  ["档期", "拍摄", "精修", "底片", "成片", "交片", "预约"],
  ["预算", "报价", "价格", "费用", "押金", "租金", "房租"],
  ["停车", "车位", "交通", "通勤", "班车", "地址", "位置"],
  ["社保", "五险", "公积金", "合同", "试用期"],
]);

const FAQ_TOPIC_STOPWORDS = new Set<string>([
  "询问",
  "统一",
  "答复",
  "回复",
  "回答",
  "标准",
  "关于",
  "请问",
  "可以",
  "能否",
  "能不能",
  "是否",
  "怎么",
  "什么",
  "一下",
  "这个",
  "那个",
  "我们",
  "你们",
  "这边",
  "那边",
  "主理人",
  "拍板",
  "师傅",
  "问题",
  "情况",
  "方面",
  "通过",
  "以后",
  "之后",
]);

function extractFaqTopicTerms(topicText: string): readonly string[] {
  const terms: string[] = [];
  const add = (t: string): void => {
    const clean = t.trim().toLowerCase();
    if (clean.length >= 2 && !FAQ_TOPIC_STOPWORDS.has(clean) && !terms.includes(clean)) {
      terms.push(clean);
    }
  };

  // 1. Add synonym-group matches
  for (const group of FAQ_TOPIC_SYNONYM_GROUPS) {
    if (group.some((kw) => topicText.includes(kw))) {
      for (const kw of group) {
        add(kw);
      }
    }
  }

  // 2. Clean raw Chinese segments from topic text
  const strippedTopic = topicText
    .replace(/(?:询问|统一答复|统一回复|标准答复|关于|请问|能不能|可不可以|是否可以|怎么办|怎么算|如何|试菜通过后|我拿不准主意|等您拍板)/g, " ")
    .replace(/[？?！!，,。：:；;“”"「」【】()（）\->→]+/g, " ");
  const chunks = strippedTopic
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  for (const chunk of chunks) {
    add(chunk);
    // Also slice 2-character Chinese keywords for short topic nouns (e.g. "路费", "房补", "夜宵")
    if (/^[\u4e00-\u9fa5]{3,8}$/.test(chunk)) {
      for (let i = 0; i <= chunk.length - 2; i += 1) {
        add(chunk.slice(i, i + 2));
      }
    }
  }

  // 3. Alphanumeric tokens
  const enTokens = topicText.toLowerCase().match(/[a-z][a-z0-9_+-]{2,}/g) ?? [];
  for (const tok of enTokens) {
    add(tok);
  }

  return Object.freeze(terms);
}

export interface MatchedFaqAnswer {
  readonly ruleText: string;
  readonly answerText: string;
}

/**
 * Matches an incoming visitor message against a Bot's `faq_answer` memories so
 * deterministic screening & builtin bot chat immediately cite owner-taught answers.
 */
export function findMatchingFaqAnswers(
  visitorText: string,
  memories: readonly ScreeningMemoryRuleInput[] | undefined,
): readonly MatchedFaqAnswer[] {
  if (!memories || memories.length === 0 || visitorText.trim().length === 0) {
    return Object.freeze([]);
  }
  const lower = visitorText.toLowerCase();
  const matched: MatchedFaqAnswer[] = [];

  for (const mem of memories) {
    if (mem.rule_kind !== "faq_answer") {
      continue;
    }
    const clean = mem.rule_text.trim();
    if (clean.length === 0) {
      continue;
    }

    let topicPart = clean;
    let answerPart = clean;
    const arrowIdx = clean.indexOf("->");
    const unicodeArrowIdx = clean.indexOf("→");
    const colonIdx = clean.search(/[：:]/);

    if (arrowIdx !== -1) {
      topicPart = clean.slice(0, arrowIdx).trim();
      answerPart = clean.slice(arrowIdx + 2).trim() || clean;
    } else if (unicodeArrowIdx !== -1) {
      topicPart = clean.slice(0, unicodeArrowIdx).trim();
      answerPart = clean.slice(unicodeArrowIdx + 1).trim() || clean;
    } else if (colonIdx !== -1) {
      topicPart = clean.slice(0, colonIdx).trim();
      answerPart = clean.slice(colonIdx + 1).trim() || clean;
    }

    const topicTerms = extractFaqTopicTerms(topicPart);
    const hasHit = topicTerms.some((term) => lower.includes(term));
    if (hasHit) {
      matched.push(
        Object.freeze({
          ruleText: clean,
          answerText: answerPart,
        }),
      );
      if (matched.length >= 2) {
        break;
      }
    }
  }

  return Object.freeze(matched);
}

function appendFaqSupplement(
  replyText: string,
  faqHits: readonly MatchedFaqAnswer[],
): string {
  if (faqHits.length === 0) {
    return replyText;
  }
  const extras = faqHits
    .map((hit) => hit.answerText)
    .filter((ans) => !replyText.includes(ans));
  if (extras.length === 0) {
    return replyText;
  }
  return `${replyText}\n\n💡 顺便按主理人《避坑小本本》标准答复为您说明：${extras.join("；")}`;
}

/**
 * Deterministic semantic contrast analyzer used when neither an online local Runner
 * nor a configured Cloud LLM API key is available (or when a real LLM forgets the
 * structured `<<<SCREENING_EVAL` tail block).
 */
export function evaluateScreeningHeuristically(
  input: ScreeningHeuristicInput,
): ScreeningHeuristicResult {
  const criteriaText = `${input.title} ${input.criteriaSummary}`.trim();
  const rejectText = input.rejectRules.trim();
  const memories = input.memories ?? [];
  const mustAskMemories = memories
    .filter((m) => m.rule_kind === "must_ask" && m.rule_text.trim().length > 0)
    .map((m) => m.rule_text.trim());
  const baseQuestionsText =
    input.questionsToAsk.trim() ||
    inferDefaultQuestionsForContext(input.title, input.criteriaSummary);
  const questionsText =
    mustAskMemories.length > 0
      ? `${baseQuestionsText}\n（📋 主理人补充了解项：${mustAskMemories.slice(0, 2).join("；")}）`
      : baseQuestionsText;
  const cleanContextTitle = input.title
    .replace(/^(?:咨询对接|应聘\/咨询|迎宾初筛)[：:]\s*/u, "")
    .trim();
  const isHiringContext =
    /(?:招聘|急招|诚招|招工|主厨|厨师|岗位|月薪|应聘|入职|试菜)/u.test(
      criteriaText,
    );
  const contextNounZh = isHiringContext ? "岗位要求" : "对接需求";

  const allApplicantText = input.applicantMessages
    .map((m) => m.trim())
    .filter((m) => m.length > 0)
    .join(" ");
  const applicantLower = allApplicantText.toLowerCase();
  const faqHits = findMatchingFaqAnswers(allApplicantText, memories);

  // 0. Check if applicant only sent a brief greeting with almost no concrete information
  const isBriefGreeting =
    allApplicantText.length < 10 &&
    /^(?:你好|您好|哈喽|hello|hi|在吗|在不在|请问|打扰了|想问下|了解一下|咨询一下)[！!？?。.~～\s]*$/i.test(
      allApplicantText,
    );
  if (allApplicantText.length === 0 || isBriefGreeting) {
    const contextIntro =
      input.sourceKind === "post" && cleanContextTitle.length > 0
        ? `关于「${cleanContextTitle}」，为了帮您和「${input.hostDisplayName}」更高效地对齐，想先向您确认一下：`
        : `为了帮您和「${input.hostDisplayName}」更高效地对接，想先向您了解一下：`;
    return Object.freeze({
      replyText: appendFaqSupplement(
        `您好 ${input.applicantDisplayName}！很高兴收到您的消息。${contextIntro}${questionsText}`,
        faqHits,
      ),
      evalData: Object.freeze({
        status: "collecting",
        score: null,
        applicant_summary: "对方刚打招呼，暂未提供具体背景或意向细节。",
        reason_summary: "信息尚不完整，助理已结合您的初筛问题礼貌引导补充。",
        highlights: Object.freeze(["已建立对话，等待对方补充具体情况"]),
      }),
    });
  }

  // 0.5. Owner-coached《避坑小本本》`pitfall_avoid` rules take authoritative precedence
  const pitfallHit = matchPitfallAvoidMemories(allApplicantText, memories);
  if (pitfallHit) {
    const summary = summarizeApplicantText(allApplicantText);
    const goalLabel = (input.criteriaSummary || cleanContextTitle || input.title).trim();
    const reason = `对方描述命中主理人《避坑小本本》谢绝规则「${pitfallHit.ruleText}」（触发关键词：${pitfallHit.matchedPhrases.slice(0, 3).join("、")}），与「${goalLabel}」方向不符，助理已礼貌谢绝并为您把关。`;
    const replyText = appendFaqSupplement(
      `非常感谢您的联系与坦诚沟通，${input.applicantDisplayName}！不过「${input.hostDisplayName}」这次的核心需求是「${goalLabel}」，且特别说明过「${pitfallHit.ruleText}」。对照您提到的「${pitfallHit.matchedPhrases.slice(0, 2).join("、")}」情况，和本次${contextNounZh}不太契合，为了不耽误您宝贵时间先诚恳向您说明，祝您接下来一切顺利！`,
      faqHits,
    );
    return Object.freeze({
      replyText,
      evalData: Object.freeze({
        status: "mismatched",
        score: 20,
        applicant_summary: summary,
        reason_summary: reason,
        highlights: extractHighlightsFromApplicantText(allApplicantText, [
          `触发《避坑小本本》：${pitfallHit.matchedPhrases.slice(0, 3).join("、")}`,
        ]),
      }),
    });
  }

  // 0.6. Hard numeric minimum thresholds (goal / questionsToAsk / rejectRules / memories) BEFORE positive keyword accumulation!
  const numericThresholds = extractNumericMinimumThresholds({
    criteriaText,
    questionsText: input.questionsToAsk,
    rejectText,
    memories,
  });
  const applicantNumbers = extractApplicantNumericMentions(allApplicantText);
  const numericViolation = findViolatedNumericThreshold(
    numericThresholds,
    applicantNumbers,
  );
  if (numericViolation) {
    const summary = summarizeApplicantText(allApplicantText);
    const ratio =
      numericViolation.rule.minNormalized > 0
        ? numericViolation.actual.normalizedValue /
          numericViolation.rule.minNormalized
        : 0;
    const score = Math.max(
      14,
      Math.min(30, Math.round(16 + Math.max(0, Math.min(1, ratio)) * 12)),
    );
    const requiredText = `至少 ${numericViolation.rule.rawNumberText}${numericViolation.rule.rawUnitText}`;
    const actualText = numericViolation.actual.rawLabel;
    const reason = `对方当前条件（${actualText}）未达到您设定的硬性门槛（${requiredText}），助理已礼貌说明门槛差异并完成把关。`;
    const replyText = appendFaqSupplement(
      `非常感谢您的坦诚沟通，${input.applicantDisplayName}！「${input.hostDisplayName}」在本次「${cleanContextTitle || input.title}」中明确要求门槛为${requiredText}，对照您目前提到的情况（${actualText}），暂时还达不到本次合作的最低硬性标准。为了不耽误您的宝贵精力，先礼貌向您说明，后续若有更契合的机会欢迎随时再交流！`,
      faqHits,
    );
    return Object.freeze({
      replyText,
      evalData: Object.freeze({
        status: "mismatched",
        score,
        applicant_summary: summary,
        reason_summary: reason,
        highlights: extractHighlightsFromApplicantText(allApplicantText, [
          `未达硬性门槛：当前 ${actualText}（要求 ${requiredText}）`,
        ]),
      }),
    });
  }

  // 0.7. Profile gatekeeper & explicit ad/spam rejection BEFORE positive keyword accumulation
  const rejectsAds =
    /(?:推销|广告|刷单|中介|推广|引流|卖课|贷款)/.test(rejectText) ||
    input.sourceKind === "profile";
  const hitAdSignals = AD_SPAM_SIGNALS.filter((sig) =>
    containsTermUnnegated(allApplicantText, sig),
  );
  if (rejectsAds && hitAdSignals.length > 0) {
    const summary = summarizeApplicantText(allApplicantText);
    const reason = `对方来意包含推广/推销广告特征（${hitAdSignals.slice(0, 3).join("、")}），已按初筛规则礼貌婉拒，未打扰主理人。`;
    const replyText = appendFaqSupplement(
      `您好 ${input.applicantDisplayName}，感谢您的联系。目前「${input.hostDisplayName}」这边暂时没有相关推广或推销类合作需求，就不耽误您宝贵时间啦，祝您工作顺利！`,
      faqHits,
    );
    return Object.freeze({
      replyText,
      evalData: Object.freeze({
        status: "mismatched",
        score: 16,
        applicant_summary: summary,
        reason_summary: reason,
        highlights: Object.freeze([
          `触发排除规则：${hitAdSignals.slice(0, 3).join("、")}`,
        ]),
      }),
    });
  }

  // 0.8. Explicit negated core skills/requirements & generic rejectRules BEFORE positive accumulation
  const positiveDomainTokens = extractPositiveDomainTokens(
    `${criteriaText} ${input.questionsToAsk}`,
  );
  const negatedDomainTokens = positiveDomainTokens.filter((tok) =>
    containsTermExplicitlyNegated(applicantLower, tok.toLowerCase()),
  );
  const hitPositiveTokens = positiveDomainTokens.filter((tok) =>
    containsTermUnnegated(applicantLower, tok.toLowerCase()),
  );
  const rejectPhrases = extractRejectPhrases(rejectText);
  const hitRejectPhrases = rejectPhrases.filter((phrase) =>
    containsTermUnnegated(applicantLower, phrase.toLowerCase()),
  );

  // Flagship culinary semantic contrast: Bulk canteen stir-fry vs Postpartum / Pastry / Fine Dining / Apprentice
  const criteriaNeedsBulkCanteen = BULK_CANTEEN_CHEF_SIGNALS.some((sig) =>
    criteriaText.includes(sig),
  );
  const applicantBulkHits = BULK_CANTEEN_CHEF_SIGNALS.filter((sig) =>
    containsTermUnnegated(allApplicantText, sig),
  );

  if (criteriaNeedsBulkCanteen) {
    const matchedMismatchClusters = CULINARY_SPECIALTY_MISMATCH_CLUSTERS.filter(
      (cluster) =>
        cluster.keywords.some((kw) => containsTermUnnegated(allApplicantText, kw)),
    );

    if (matchedMismatchClusters.length > 0 && applicantBulkHits.length === 0) {
      const mismatchLabels = matchedMismatchClusters.map((c) => c.label).join("、");
      const matchedKeywords = matchedMismatchClusters
        .flatMap((c) =>
          c.keywords.filter((kw) => containsTermUnnegated(allApplicantText, kw)),
        )
        .slice(0, 4);
      const summary = summarizeApplicantText(allApplicantText);
      const reason = `应聘者主要擅长${mismatchLabels}（提及：${matchedKeywords.join("、")}），与本岗位所需的「食堂大锅饭快炒 / 百人级批量出餐」工作场景与技能方向不匹配。`;
      const replyText = appendFaqSupplement(
        `非常感谢您联系我们，${input.applicantDisplayName}！看得出您在${mismatchLabels}方面非常专业用心。不过「${input.hostDisplayName}」这次主要急招的是工厂员工食堂大锅饭快炒主厨，侧重上百人同时出餐、颠大勺高强度快炒，和${mismatchLabels}的工作场景与节奏差别比较大，可能不太能发挥您的专长。非常抱歉这次方向不太契合，祝您早日找到更称心如意的好机会！`,
        faqHits,
      );

      return Object.freeze({
        replyText,
        evalData: Object.freeze({
          status: "mismatched",
          score: 22,
          applicant_summary: summary,
          reason_summary: reason,
          highlights: extractHighlightsFromApplicantText(allApplicantText, [
            `背景偏向：${mismatchLabels}`,
            "与食堂大锅饭快炒场景不符",
          ]),
        }),
      });
    }
  }

  if (hitRejectPhrases.length > 0 && applicantBulkHits.length < 2) {
    const summary = summarizeApplicantText(allApplicantText);
    const reason = `对方描述命中了您设置的排除条件（${hitRejectPhrases.slice(0, 3).join("、")}），与核心要求「${input.criteriaSummary || input.title}」方向不符。`;
    const replyText = appendFaqSupplement(
      `非常感谢您抽空沟通，${input.applicantDisplayName}！对照「${input.hostDisplayName}」这边关于「${cleanContextTitle || input.title}」的具体要求，您提到的「${hitRejectPhrases.slice(0, 2).join("、")}」情况与本次${contextNounZh}略有差异，为了不耽误彼此时间，先诚恳向您说明一下。祝您接下来一切顺利！`,
      faqHits,
    );
    return Object.freeze({
      replyText,
      evalData: Object.freeze({
        status: "mismatched",
        score: 25,
        applicant_summary: summary,
        reason_summary: reason,
        highlights: extractHighlightsFromApplicantText(allApplicantText, [
          `触发排除条件：${hitRejectPhrases.slice(0, 3).join("、")}`,
        ]),
      }),
    });
  }

  if (negatedDomainTokens.length > 0) {
    const summary = summarizeApplicantText(allApplicantText);
    const negLabels = negatedDomainTokens.slice(0, 3).join("、");
    if (negatedDomainTokens.length >= 2 || hitPositiveTokens.length <= 1) {
      const score = Math.max(15, 28 - negatedDomainTokens.length * 4);
      const reason = `对方明确表示不具备或未接触过核心要求项（${negLabels}），与「${input.criteriaSummary || input.title}」关键条件不符。`;
      const replyText = appendFaqSupplement(
        `非常感谢您的坦诚说明，${input.applicantDisplayName}！由于「${input.hostDisplayName}」这次在「${cleanContextTitle || input.title}」中对 ${negLabels} 有比较明确的硬性需求，目前的方向可能暂时不太契合。为了不耽误您的时间先礼貌和您同步一声，祝您后续一切顺利！`,
        faqHits,
      );
      return Object.freeze({
        replyText,
        evalData: Object.freeze({
          status: "mismatched",
          score,
          applicant_summary: summary,
          reason_summary: reason,
          highlights: extractHighlightsFromApplicantText(allApplicantText, [
            `明确缺少关键条件：${negLabels}`,
          ]),
        }),
      });
    }

    // Partial match with one negated item -> borderline follow-up (NEVER matched / 90+)
    const reason = `对方具备部分相关背景（${hitPositiveTokens.slice(0, 3).join("、")}），但明确表示缺少 ${negLabels}，建议进一步确认是否可接受。`;
    const replyText = appendFaqSupplement(
      `谢谢您的坦诚介绍，${input.applicantDisplayName}！了解到您在 ${hitPositiveTokens.slice(0, 2).join("、")} 方面有不错的基础，同时目前暂未涉及 ${negLabels}。为了帮「${input.hostDisplayName}」更准确地评估，还想顺便确认一下：${questionsText}`,
      faqHits,
    );
    return Object.freeze({
      replyText,
      evalData: Object.freeze({
        status: "borderline",
        score: 52,
        applicant_summary: summary,
        reason_summary: reason,
        highlights: extractHighlightsFromApplicantText(allApplicantText, [
          `部分符合，但缺少：${negLabels}`,
        ]),
      }),
    });
  }

  if (criteriaNeedsBulkCanteen && applicantBulkHits.length >= 2) {
    const hasExp = /(\d+|[一二两三四五六七八九十]+)\s*年/.test(allApplicantText);
    const hasAvailability =
      /(?:试菜|上岗|入职|后天|明天|下周|随时|这周|周末)/.test(allApplicantText);
    const score = Math.min(
      96,
      82 +
        Math.min(6, applicantBulkHits.length * 2) +
        (hasExp ? 4 : 0) +
        (hasAvailability ? 4 : 0),
    );
    const summary = summarizeApplicantText(allApplicantText);
    const reason = `应聘者具备扎实的大食堂/工厂大锅菜快炒实战经验（命中核心要素：${applicantBulkHits.slice(0, 5).join("、")}）${hasAvailability ? "，且明确了试菜/到岗时间" : ""}，与「${input.criteriaSummary || input.title}」高度契合，建议本人立即接手沟通。`;
    const replyText = appendFaqSupplement(
      `太好了，${input.applicantDisplayName}！您的经验非常对口——有${applicantBulkHits.slice(0, 3).join("、")}的实战功底${hasAvailability ? "，时间安排也很明确" : ""}，和「${input.hostDisplayName}」这边要找的食堂大锅饭主厨非常契合！我已经把您的关键信息整理成推荐卡片第一时间发给「${input.hostDisplayName}」本人了，他看到后会尽快直接进来和您聊试菜和待遇细节，请稍等片刻～`,
      faqHits,
    );

    return Object.freeze({
      replyText,
      evalData: Object.freeze({
        status: "matched",
        score,
        applicant_summary: summary,
        reason_summary: reason,
        highlights: extractHighlightsFromApplicantText(allApplicantText, [
          `核心对口：${applicantBulkHits.slice(0, 4).join(" / ")}`,
        ]),
      }),
    });
  }

  // 4. Positive matching evaluation for general posts & profile gatekeeper
  const hasConcreteDetails =
    /(\d+|[一二两三四五六七八九十]+)\s*(?:家|年|人|万|千|元|块|k|K|件|天|周|个月|小时)/.test(
      allApplicantText,
    ) ||
    /(?:合作|预算|项目|档期|时间|方案|需求|报价|供货|试菜|上岗|预约|约个时间|聊聊|对接)/.test(
      allApplicantText,
    );

  if (
    hitPositiveTokens.length >= 2 ||
    (hitPositiveTokens.length >= 1 && hasConcreteDetails && allApplicantText.length >= 16) ||
    (input.sourceKind === "profile" && hasConcreteDetails && allApplicantText.length >= 18)
  ) {
    const score = Math.min(
      94,
      80 +
        Math.min(8, hitPositiveTokens.length * 3) +
        (hasConcreteDetails ? 4 : 0),
    );
    const summary = summarizeApplicantText(allApplicantText);
    const reason =
      input.sourceKind === "profile"
        ? `对方来意清晰、合作意向具体且无广告推销风险，符合迎宾初筛要求，推荐「${input.hostDisplayName}」本人接手直接聊。`
        : `对方情况与「${input.criteriaSummary || input.title}」高度契合（关键匹配：${hitPositiveTokens.slice(0, 4).join("、") || "意向明确且信息完整"}），推荐主理人直接接手沟通。`;
    const replyText = appendFaqSupplement(
      `非常感谢您的详细介绍，${input.applicantDisplayName}！听下来您的情况和「${input.hostDisplayName}」这边关于「${cleanContextTitle || input.title}」的需求非常契合。我已经把重点整理成摘要推荐给「${input.hostDisplayName}」本人了，主理人看到后会第一时间直接接手和您沟通细节，请稍候～`,
      faqHits,
    );

    return Object.freeze({
      replyText,
      evalData: Object.freeze({
        status: "matched",
        score,
        applicant_summary: summary,
        reason_summary: reason,
        highlights: extractHighlightsFromApplicantText(
          allApplicantText,
          hitPositiveTokens.length > 0
            ? [`匹配要点：${hitPositiveTokens.slice(0, 4).join(" / ")}`]
            : [],
        ),
      }),
    });
  }

  // 5. Partial / borderline match — ask polite clarifying question using host's actual questionsToAsk
  if (hitPositiveTokens.length >= 1 || allApplicantText.length >= 14) {
    const summary = summarizeApplicantText(allApplicantText);
    const reason = `对方表达了初步意向，但还缺少部分关键确认信息，助理已按您设置的问题继续礼貌核实。`;
    const replyText = appendFaqSupplement(
      `谢谢您的分享，${input.applicantDisplayName}！已经初步了解您的情况了。为了帮您和「${input.hostDisplayName}」更高效地推进「${cleanContextTitle || input.title}」，还想进一步请教您：${questionsText}`,
      faqHits,
    );
    return Object.freeze({
      replyText,
      evalData: Object.freeze({
        status: "borderline",
        score: 62,
        applicant_summary: summary,
        reason_summary: reason,
        highlights: extractHighlightsFromApplicantText(allApplicantText, [
          "已表达初步意向，待补充关键细节确认",
        ]),
      }),
    });
  }

  // 6. Still collecting
  const summary = summarizeApplicantText(allApplicantText);
  return Object.freeze({
    replyText: appendFaqSupplement(
      `收到啦，${input.applicantDisplayName}！关于「${cleanContextTitle || input.title}」，为了更快帮您对接到「${input.hostDisplayName}」，方便再补充说明一下吗：${questionsText}`,
      faqHits,
    ),
    evalData: Object.freeze({
      status: "collecting",
      score: 45,
      applicant_summary: summary,
      reason_summary: "对方回复较简短，助理已进一步礼貌引导补充信息。",
      highlights: extractHighlightsFromApplicantText(allApplicantText, []),
    }),
  });
}
