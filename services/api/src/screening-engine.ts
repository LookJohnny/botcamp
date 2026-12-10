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
  readonly hostPostBody?: string;
  readonly assistantBio?: string;
  readonly hostBio?: string;
  readonly botRejectRules?: string;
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
  readonly hostPostBody?: string;
  readonly assistantBio?: string;
  readonly assistantSystemPrompt?: string;
  readonly hostBio?: string;
  readonly botRejectRules?: string;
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
  const safeCustomPrompt = sanitizeHostContextSourceForPublicFaq(
    ctx.assistantCustomPrompt ?? "",
    ctx.rejectRules,
    ctx.botRejectRules ?? "",
    ctx.memories,
  );
  const customLine =
    safeCustomPrompt.length > 0
      ? `补充人设说明：${safeCustomPrompt}`
      : null;
  const publicFactsBlock = buildSafePublicContextPromptBlock({
    hostPostBody: ctx.hostPostBody ?? "",
    assistantBio: ctx.assistantBio ?? "",
    hostBio: ctx.hostBio ?? "",
    rejectRules: ctx.rejectRules,
    botRejectRules: ctx.botRejectRules ?? "",
    memories: ctx.memories,
  });
  const memoriesBlock = formatBotMemoriesPromptBlock(ctx.memories);

  return [
    `你是「${ctx.hostDisplayName}」的专属对接助理（${ctx.assistantDisplayName}），正在负责「${ctx.title}」的${sourceLabel}。`,
    ...(customLine ? [customLine] : []),
    `【主人核心要求】${ctx.criteriaSummary || "了解对方来意、核心经验与合作/对接意向"}`,
    `【希望先确认的问题】${ctx.questionsToAsk || "请礼貌了解对方相关背景、期望与时间安排"}`,
    `【明确不合适 / 需礼貌婉拒的情况（内部把关红线，严禁向访客原样泄露）】${ctx.rejectRules || "与核心需求方向明显不符、广告推销或明显不具备关键条件"}`,
    ...(publicFactsBlock ? [publicFactsBlock] : []),
    ...(memoriesBlock.length > 0 ? ["", memoriesBlock] : []),
    "",
    "【沟通与判断原则】",
    "1. 始终以温暖、尊重、真诚、生活化的语气直接回复对方（" +
      ctx.applicantDisplayName +
      "），切勿居高临下，也不要说出任何技术黑话或系统内部字段。若访客主要使用英文提问或自荐，请自然地用英文（或中英双语）得体回复；根据「" +
      ctx.title +
      "」的实际业务语境（如投融资、供应链寻源、商业合作、生活服务或岗位招聘）自然交流，非招聘帖切勿生搬硬套“应聘/岗位/入职”等招聘措辞。",
    "2. 硬性门槛、跨币种折算与否定词优先拦截：必须先检查对方是否触犯硬性数字门槛（如“至少/不少于 X 家/年/元/件”“低于 X 婉拒”；若涉及美元 USD 与人民币元/万元对比，统一按 1 USD ≈ 7.1 CNY 折算）或明确否定核心能力（如“不会/不懂/没做过/无经验/达不到”）。一旦明确违反最低数量/预算/年限门槛或否定关键技能，必须判定为 mismatched 且 score <= 32，绝不能因为出现关键词而给高分！",
    "3. 精准识别语义背后的本质场景差异（例如：招聘 200 人电子厂食堂大锅饭快炒主厨 vs 擅长一对一产妇月子餐精细调理的厨师，虽然都叫厨师，但体量、出餐节奏与工作场景完全不同，应判定为 mismatched 并礼貌解释差异）。",
    "4. 候选人/访客反问回应（严禁编造事实，严禁泄露内部婉拒红线 reject_rules / bot_reject_rules）：若对方在回复初筛问题的同时提出了反问（如办公地点、是否支持远程、技术栈、团队规模、收费方式、是否支持打样等），如果上述公开资料或人设中有明确事实依据，请用 1 句简明客观的话如实解答；若公开资料未提及该细节，请礼貌回应“另外您关心的具体细节我已同步记入对接摘要，主理人接入后会第一时间为您解答。”，然后再自然衔接剩余未答初筛问题或高匹配转交结语。",
    "5. 分情况回复（严禁在对访客可见的回复正文中透露“匹配度 XX 分”等内部数字评分！）：",
    "   - 若触犯硬门槛或方向明显不符（mismatched）：礼貌肯定对方的专长或坦诚沟通，温和说明门槛或方向差异，感谢对方关注；",
    "   - 若信息还不够完整（collecting）或部分符合还差关键点（borderline）：先简短回应并确认对方已回答的信息，只追问尚未回答的剩余问题，严禁把对方已经回答过的问题原样重复追问一遍；",
    `   - 若高度匹配（matched）：热情告知对方很契合需求，已经把亮点摘要发给「${ctx.hostDisplayName}」，主理人查看后会尽快本人接手直接沟通。`,
    "6. 请务必在整段回复的最末尾附上下列结构化评估块（系统会自动剥离解析，绝不会展示给对方；请保证 JSON 合法、单层字段完整）：",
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

const HARD_FRAUD_SPAM_SIGNALS = [
  "代开发票",
  "开发票",
  "办证",
  "刷流水",
  "兼职刷单",
  "刷单",
  "网贷",
  "贷款办理",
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
  "兼职刷单",
  "网贷",
  "贷款办理",
  "办卡优惠",
  "卖课",
  "代运营推广",
  "引流拓客",
  "外呼系统",
  "代开发票",
  "开发票",
  "税筹",
  "加微信",
  "加v",
  "加微",
  "办证",
  "刷流水",
];

const GENERIC_REJECT_STOPWORDS = new Set<string>([
  "仅做过",
  "只做过",
  "方向不符",
  "不合适",
  "礼貌回绝",
  "礼貌婉拒",
  "礼貌谢绝",
  "拒绝",
  "婉拒",
  "免谈",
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
  /(?:不低于|不少于|不亚于|不只是|不仅做过|不仅|不止|不可或缺|不得不|没有任何问题|完全没问题|没问题|没有问题|毫无问题|不成问题)/gu;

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
      // Guard mixed CJK+ASCII token "加v" against words like "参加vi" / "增加vip"
      if (cleanTerm === "加v") {
        const prevChar = idx > 0 ? (clause[idx - 1] ?? "") : "";
        const nextChar =
          idx + cleanTerm.length < clause.length
            ? (clause[idx + cleanTerm.length] ?? "")
            : "";
        if (/[参追增附叠外更]/u.test(prevChar) || /[a-wyz]/.test(nextChar)) {
          idx = clause.indexOf(cleanTerm, idx + cleanTerm.length);
          continue;
        }
      }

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

function cleanSingleRejectPhraseSegment(raw: string): string {
  return raw
    .trim()
    .replace(
      /^(?:仅做过|只做过|只做|仅做|仅限|排除|不接受|不能接受|暂不接受|不考虑|暂不考虑|不要|不接|不收|拒绝|礼貌婉拒|礼貌谢绝|礼貌回绝|婉拒|谢绝|严禁|禁止|免谈|对于|凡是|遇到|如遇|如果对方(?:是|要求|提出)?|比如|例如|如)+/u,
      "",
    )
    .replace(
      /(?:的)?(?:请|一律|直接|统一|全部|均|统统)?(?:方向不符|不合适|礼貌回绝|礼貌婉拒|礼貌谢绝|礼貌拒绝|回绝|婉拒|谢绝|拒绝|免谈|勿扰|不考虑|暂不考虑|均不考虑|不予考虑|不接|不收|不要|排除|请勿打扰|等)+$/u,
      "",
    )
    .replace(/请$/u, "")
    .trim();
}

function extractRejectPhrases(rejectRules: string): readonly string[] {
  if (rejectRules.trim().length === 0) {
    return Object.freeze([]);
  }
  const rawSegments = rejectRules
    .split(/[、,，;；。/｜|\n]+/)
    .map((s) => cleanSingleRejectPhraseSegment(s))
    .filter((s) => s.length >= 2 && !GENERIC_REJECT_STOPWORDS.has(s));

  const out: string[] = [];
  const pushUnique = (val: string): void => {
    const trimmed = val.trim();
    if (
      trimmed.length >= 2 &&
      !GENERIC_REJECT_STOPWORDS.has(trimmed) &&
      !out.includes(trimmed)
    ) {
      out.push(trimmed);
    }
  };

  for (const seg of rawSegments) {
    // Also split sub-clauses connected by `或` / `或者` / `以及`
    const subParts = seg
      .split(/(?:或者|或|以及)/u)
      .map((p) => cleanSingleRejectPhraseSegment(p))
      .filter((p) => p.length >= 2 && !GENERIC_REJECT_STOPWORDS.has(p));
    for (const part of subParts) {
      pushUnique(part);
      // 3-char "纯XX" like "纯比稿" / "纯中介" / "纯兼职" also extracts core 2-char noun
      if (/^纯[\u4e00-\u9fa5]{2}$/u.test(part)) {
        pushUnique(part.slice(1));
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
        if (part.includes(kw)) {
          pushUnique(kw);
        }
      }
    }
  }
  return Object.freeze(out);
}

const COMPOUND_REJECT_INTENT_RULES: readonly {
  readonly label: string;
  readonly ruleTriggerRegex: RegExp;
  readonly firstCueTerms: readonly string[];
  readonly secondCueTerms: readonly string[];
}[] = [
  {
    label: "免费比稿/试稿",
    ruleTriggerRegex: /(?:免费|无偿|白嫖|比稿|试稿)/u,
    firstCueTerms: ["免费", "无偿", "零费用", "不收费", "白嫖"],
    secondCueTerms: ["比稿", "试稿", "出方案", "做方案", "三版方案", "两版方案", "套方案", "初稿", "小样", "打样", "试做"],
  },
  {
    label: "代写论文/作业",
    ruleTriggerRegex: /(?:代写|论文|毕设|毕业设计|代做作业)/u,
    firstCueTerms: ["代写", "帮写", "代做", "枪手"],
    secondCueTerms: ["论文", "毕业论文", "作业", "毕设", "毕业设计", "期刊", "课题"],
  },
  {
    label: "纯提成/零底薪置换",
    ruleTriggerRegex: /(?:纯提成|零底薪|无底薪|资源置换|纯分成)/u,
    firstCueTerms: ["纯提成", "零底薪", "无底薪", "没有底薪", "不出预算", "资源置换"],
    secondCueTerms: ["分成", "提成", "分红", "置换", "合作", "销售"],
  },
];

function findCompoundRejectHits(params: {
  readonly applicantText: string;
  readonly rejectText: string;
  readonly rejectPhrases: readonly string[];
  readonly memories: readonly ScreeningMemoryRuleInput[];
}): readonly string[] {
  const memoryReject = params.memories
    .filter((m) => m.rule_kind === "pitfall_avoid")
    .map((m) => m.rule_text)
    .join("；");
  const combinedRejectRules = [
    params.rejectText,
    memoryReject,
    ...params.rejectPhrases,
  ]
    .filter((s) => s.trim().length > 0)
    .join("；");
  if (combinedRejectRules.length === 0) {
    return Object.freeze([]);
  }

  const hits: string[] = [];
  const sentences = params.applicantText
    .split(/[。！？!?\n；;]+/u)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  // 1. Curated compound-intent patterns (e.g. "免费" + "比稿|出方案|试稿", "代写" + "论文|作业|毕设")
  for (const rule of COMPOUND_REJECT_INTENT_RULES) {
    if (!rule.ruleTriggerRegex.test(combinedRejectRules)) {
      continue;
    }
    const matchedInSentence = sentences.some(
      (sent) =>
        rule.firstCueTerms.some((t) => containsTermUnnegated(sent, t)) &&
        rule.secondCueTerms.some((t) => containsTermUnnegated(sent, t)),
    );
    if (matchedInSentence && !hits.includes(rule.label)) {
      hits.push(rule.label);
    }
  }

  // 2. General 4-6 char modifier/verb + object decomposition from extracted rejectPhrases
  for (const phrase of params.rejectPhrases) {
    if (!/^(?:代写|免费|无偿|异地|远程|短期|挂靠|赊账|垫资|盗版)[\u4e00-\u9fa5]{2,4}$/u.test(phrase)) {
      continue;
    }
    const prefix = phrase.slice(0, 2);
    const obj = phrase.slice(2);
    const matchedBoth = sentences.some(
      (sent) =>
        containsTermUnnegated(sent, prefix) && containsTermUnnegated(sent, obj),
    );
    if (matchedBoth && !hits.includes(phrase)) {
      hits.push(phrase);
    }
  }

  return Object.freeze(hits);
}

const CJK_DOMAIN_TOKEN_STOPWORDS = new Set<string>([
  ...GENERIC_REJECT_STOPWORDS,
  "请问",
  "目前",
  "什么",
  "多少",
  "几家",
  "如何",
  "怎么",
  "是否",
  "能否",
  "可以",
  "方便",
  "大概",
  "大致",
  "左右",
  "以内",
  "以上",
  "不少于",
  "不低于",
  "至少",
  "要求",
  "需要",
  "希望",
  "寻找",
  "招募",
  "诚招",
  "急招",
  "招聘",
  "咨询",
  "对接",
  "沟通",
  "了解",
  "介绍",
  "问题",
  "部分",
  "其他",
  "我们",
  "你们",
  "贵方",
  "团队",
  "公司",
  "项目",
  "支持",
  "提供",
  "具备",
  "拥有",
  "正在",
  "已经",
  "现有",
  "现成",
  "如果",
  "合适",
  "时间",
  "安排",
  "最快",
  "哪天",
  "何时",
  "时候",
  "期望",
  "计划",
  "预算",
  "报价",
  "费用",
  "范围",
  "合作",
  "欢迎",
  "聊聊",
  "交流",
  "进行",
  "完成",
  "负责",
]);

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
    "设计系统",
    "品牌规范",
    "品牌",
    "官网",
    "改版",
    "落地",
    "工作流",
    "定制",
    "figma",
    "vi",
    "ui",
    "ux",
    "saas",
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
  const criteriaLower = criteriaText.toLowerCase();
  const matched: string[] = [];
  const pushToken = (tok: string): void => {
    const clean = tok.trim();
    if (clean.length < 2) {
      return;
    }
    const normalized = /^[A-Za-z0-9_+#.-]+$/.test(clean)
      ? clean.toLowerCase()
      : clean;
    if (
      !CJK_DOMAIN_TOKEN_STOPWORDS.has(normalized) &&
      !matched.includes(normalized)
    ) {
      matched.push(normalized);
    }
  };

  for (const token of domainCatalog) {
    if (criteriaLower.includes(token.toLowerCase())) {
      pushToken(token);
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
      pushToken(part);
    }
  }

  // Extract 2-4 char CJK domain noun phrases (e.g. "企业官网", "视觉升级", "交互设计", "陶瓷香氛")
  const cjkNounSuffixMatches = criteriaText.matchAll(
    /([\u4e00-\u9fa5]{1,2}(?:官网|网站|系统|平台|商城|应用|软件|规范|手册|视觉|交互|界面|包装|器皿|香氛|服饰|工艺|物流|仓储|增长|营销|服务|顾问))/gu,
  );
  for (const nm of cjkNounSuffixMatches) {
    const rawPhrase = (nm[1] ?? "")
      .replace(/^(?:的是|需要|寻找|要求|提供|关于|做过|有无|是否有|已有|现成)/u, "")
      .trim();
    if (rawPhrase.length >= 2 && rawPhrase.length <= 4) {
      pushToken(rawPhrase);
    }
  }
  const cjkCleanChunks = criteriaText
    .replace(
      /(?:请问|是否|有没有|有无|目前|大概|大致|多少|什么|如何|怎么|最快|哪天|何时|寻找|急招|诚招|招聘|需要|要求|欢迎|关于|围绕)/gu,
      " ",
    )
    .split(/[^A-Za-z\u4e00-\u9fa5]+|[的与和及或为有是在对把将能可]/u)
    .map((s) => s.trim())
    .filter((s) => /^[\u4e00-\u9fa5]{2,4}$/u.test(s));
  for (const chunk of cjkCleanChunks) {
    if (!/(?:不符|婉拒|谢绝|拒绝|免谈|以上|以下|不少|不低|至少)$/u.test(chunk)) {
      pushToken(chunk);
    }
  }

  // Also collect English/alphanumeric tokens (len >= 2 for tech/business acronyms like go, js, ts, ai, vi, ui, ux)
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
    "what",
    "when",
    "your",
    "our",
    "can",
    "you",
    "how",
    "usd",
    "rmb",
    "cny",
  ]);
  const enMatches =
    criteriaLower.match(/[a-z][a-z0-9_+#.-]{1,}/g) ?? [];
  for (const en of enMatches) {
    if (!enStopwords.has(en)) {
      pushToken(en);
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

const USD_TO_CNY_RATE = 7.1;

function classifyNumericTopic(
  contextSlice: string,
): "budget" | "salary" | "revenue" | "general" {
  const lower = contextSlice.toLowerCase();
  if (/(?:月薪|底薪|年薪|薪资|工资|\bsalary\b|\bcompensation\b|\bpay\b)/.test(lower)) {
    return "salary";
  }
  if (/(?:mrr|arr|gmv|营收|流水|收入|销售额|\brevenue\b|\bsales\b)/.test(lower)) {
    return "revenue";
  }
  if (
    /(?:预算|报价|费用|单价|客单价|起投|投资额|金额|\bbudget\b|\bquote\b|\bprice\b|\bfee\b|\bcost\b|\binvestment\b)/.test(
      lower,
    )
  ) {
    return "budget";
  }
  return "general";
}

function normalizeThresholdUnit(
  rawUnit: string,
  contextSlice: string,
): { readonly family: CanonicalThresholdUnitFamily; readonly scale: number } | null {
  const u = rawUnit.trim();
  const lowerUnit = u.toLowerCase();
  const lowerCtx = contextSlice.toLowerCase();
  const hasUsdCue = /(?:\$|\busd\b|美元|美金|刀|\bdollars?\b|\bmrr\b|\barr\b)/.test(
    lowerCtx,
  );

  switch (lowerUnit) {
    case "元":
    case "块":
    case "rmb":
    case "cny":
      return { family: hasUsdCue ? "money_usd" : "money_cny", scale: 1 };
    case "美元":
    case "美金":
    case "usd":
    case "刀":
    case "dollar":
    case "dollars":
      return { family: "money_usd", scale: 1 };
    case "千元":
      return { family: "money_cny", scale: 1000 };
    case "万":
    case "万元":
    case "w":
      return { family: hasUsdCue ? "money_usd" : "money_cny", scale: 10_000 };
    case "k":
      return { family: hasUsdCue ? "money_usd" : "money_cny", scale: 1000 };
    case "家":
    case "clients":
    case "customers":
      return { family: "orgs", scale: 1 };
    case "万家":
      return { family: "orgs", scale: 10_000 };
    case "年":
    case "yr":
    case "yrs":
    case "year":
    case "years":
      return { family: "years", scale: 1 };
    case "个月":
    case "month":
    case "months":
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
    case "pcs":
    case "units":
      return { family: "items", scale: 1 };
    case "万件":
      return { family: "items", scale: 10_000 };
    case "天":
    case "day":
    case "days":
      return { family: "days", scale: 1 };
    case "周":
    case "week":
    case "weeks":
      return { family: "days", scale: 7 };
    case "个":
      return { family: "count", scale: 1 };
    default:
      return null;
  }
}

const UNIT_CAPTURE_SOURCE =
  "(万人|万件|万家|万元|万|千元|美元|美金|刀|元|块|USD|usd|RMB|rmb|CNY|cny|dollars?|clients|customers|years?|yrs?|months?|weeks?|days?|pcs|units|k|K|w|W|家|年|个月|人|名|件|套|台|箱|单|天|周|个)";
const NUM_CAPTURE_SOURCE =
  "((?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?|半|[零一二两三四五六七八九十百千]+)";

function areUnitFamiliesComparable(
  a: CanonicalThresholdUnitFamily,
  b: CanonicalThresholdUnitFamily,
): boolean {
  return (
    a === b ||
    ((a === "money_cny" || a === "money_usd") &&
      (b === "money_cny" || b === "money_usd"))
  );
}

function convertValueToTargetFamily(
  value: number,
  fromFamily: CanonicalThresholdUnitFamily,
  targetFamily: CanonicalThresholdUnitFamily,
): number {
  if (fromFamily === targetFamily) {
    return value;
  }
  if (fromFamily === "money_usd" && targetFamily === "money_cny") {
    return value * USD_TO_CNY_RATE;
  }
  if (fromFamily === "money_cny" && targetFamily === "money_usd") {
    return value / USD_TO_CNY_RATE;
  }
  return value;
}

function parseCurrencyScaleMultiplier(scaleRaw: string | undefined): number {
  if (!scaleRaw) {
    return 1;
  }
  const lower = scaleRaw.trim().toLowerCase();
  if (lower === "k" || lower === "千") return 1000;
  if (lower === "w" || lower === "万") return 10_000;
  if (lower === "m") return 1_000_000;
  return 1;
}

function extractNumericMinimumThresholds(params: {
  readonly criteriaText: string;
  readonly questionsText: string;
  readonly rejectText: string;
  readonly memories: readonly ScreeningMemoryRuleInput[];
}): readonly NumericThresholdRule[] {
  const rules: NumericThresholdRule[] = [];
  const upsertCandidateRule = (candidate: NumericThresholdRule): void => {
    const existingIdx = rules.findIndex(
      (r) =>
        areUnitFamiliesComparable(r.family, candidate.family) &&
        r.topicTag === candidate.topicTag,
    );
    if (existingIdx >= 0) {
      const prev = rules[existingIdx];
      if (prev) {
        const candidateInPrev = convertValueToTargetFamily(
          candidate.minNormalized,
          candidate.family,
          prev.family,
        );
        if (candidateInPrev > prev.minNormalized) {
          rules[existingIdx] = candidate;
        }
      }
    } else {
      rules.push(candidate);
    }
  };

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
    upsertCandidateRule({
      family: normUnit.family,
      topicTag,
      minNormalized,
      rawNumberText: numRaw,
      rawUnitText: unitRaw,
      sourceClause: contextSlice.replace(/\s+/g, " ").trim(),
    });
  };

  const addPrefixCurrencyRule = (
    symRaw: string,
    numRaw: string,
    scaleRaw: string | undefined,
    fullText: string,
    matchIndex: number,
    matchLen: number,
  ): void => {
    const parsedNum = parseFlexibleNumber(numRaw);
    if (parsedNum === null || parsedNum <= 0) {
      return;
    }
    const isUsd = /(?:\$|usd)/i.test(symRaw);
    const family: CanonicalThresholdUnitFamily = isUsd
      ? "money_usd"
      : "money_cny";
    const scale = parseCurrencyScaleMultiplier(scaleRaw);
    const ctxStart = Math.max(0, matchIndex - 18);
    const ctxEnd = Math.min(fullText.length, matchIndex + matchLen + 18);
    const contextSlice = fullText.slice(ctxStart, ctxEnd);
    upsertCandidateRule({
      family,
      topicTag: classifyNumericTopic(contextSlice),
      minNormalized: parsedNum * scale,
      rawNumberText: `${symRaw.toUpperCase() === "USD" ? "$" : symRaw}${numRaw}${scaleRaw ?? ""}`,
      rawUnitText: isUsd ? " USD" : "元",
      sourceClause: contextSlice.replace(/\s+/g, " ").trim(),
    });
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

  // 1. Prefix minimum floors: 至少 / 不少于 / 不低于 / 最低 / 起订量 / 大于 / at least / minimum / >= ...
  const minPrefixRegex = new RegExp(
    `(?:至少(?:有|具备|达到|服务|做过)?|不少于|不低于|最低|门槛(?:为)?|起订量?(?:为)?|MOQ\\s*[:：]?|at\\s+least|minimum(?:\\s+of)?|min\\.?|大于|超过|满|>=|≥)\\s*(?:\\$|¥|￥)?\\s*${NUM_CAPTURE_SOURCE}\\s*${UNIT_CAPTURE_SOURCE}`,
    "giu",
  );
  const minPrefixCurrencyRegex = new RegExp(
    `(?:至少|不少于|不低于|最低|门槛(?:为)?|at\\s+least|minimum(?:\\s+of)?|min\\.?|>=|≥)\\s*(\\$|USD\\b|¥|￥|RMB\\b|CNY\\b)\\s*${NUM_CAPTURE_SOURCE}\\s*([kKwWmM万千])?(?:\\s*(?:USD|美元|美金|RMB|CNY|元))?`,
    "giu",
  );
  // 2. Suffix minimum floors: X 年以上 / X 件起订 / X 家及以上
  const minSuffixRegex = new RegExp(
    `(?:\\$|¥|￥)?\\s*${NUM_CAPTURE_SOURCE}\\s*${UNIT_CAPTURE_SOURCE}\\s*(?:及以上|以上|起订|起步|\\+\\s*or\\s+more|\\s+minimum\\b)`,
    "giu",
  );

  for (const src of positiveSources) {
    for (const m of src.matchAll(minPrefixRegex)) {
      if (m[1] && m[2] && m.index !== undefined) {
        addRule(m[1], m[2], src, m.index, m[0].length);
      }
    }
    for (const m of src.matchAll(minPrefixCurrencyRegex)) {
      if (m[1] && m[2] && m.index !== undefined) {
        addPrefixCurrencyRule(m[1], m[2], m[3], src, m.index, m[0].length);
      }
    }
    for (const m of src.matchAll(minSuffixRegex)) {
      if (m[1] && m[2] && m.index !== undefined) {
        addRule(m[1], m[2], src, m.index, m[0].length);
      }
    }
  }

  // 3. Reject floors in rejectRules / pitfall_avoid: 少于 / 低于 / 不足 / 不到 / under / below / < X unit
  const rejectFloorInRejectRulesRegex = new RegExp(
    `(?:少于|低于|不足|不到|未满|小于|\\bunder\\b|\\bbelow\\b|\\bless\\s+than\\b|<=|≤|<)\\s*(?:\\$|¥|￥)?\\s*${NUM_CAPTURE_SOURCE}\\s*${UNIT_CAPTURE_SOURCE}`,
    "giu",
  );
  const rejectCurrencyFloorRegex = new RegExp(
    `(?:少于|低于|不足|不到|未满|小于|\\bunder\\b|\\bbelow\\b|\\bless\\s+than\\b|<=|≤|<)\\s*(\\$|USD\\b|¥|￥|RMB\\b|CNY\\b)\\s*${NUM_CAPTURE_SOURCE}\\s*([kKwWmM万千])?(?:\\s*(?:USD|美元|美金|RMB|CNY|元))?`,
    "giu",
  );
  for (const rejSrc of [params.rejectText, memoryRejectText]) {
    if (rejSrc.trim().length === 0) continue;
    for (const m of rejSrc.matchAll(rejectFloorInRejectRulesRegex)) {
      if (m[1] && m[2] && m.index !== undefined) {
        addRule(m[1], m[2], rejSrc, m.index, m[0].length);
      }
    }
    for (const m of rejSrc.matchAll(rejectCurrencyFloorRegex)) {
      if (m[1] && m[2] && m.index !== undefined) {
        addPrefixCurrencyRule(
          m[1],
          m[2],
          m[3],
          rejSrc,
          m.index,
          m[0].length,
        );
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

  if (
    /(?:零经验|无经验|没有经验|完全没做过|刚毕业没经验|\bno\s+experience\b|\bzero\s+experience\b)/iu.test(
      applicantText,
    )
  ) {
    mentions.push({
      family: "years",
      topicTag: "general",
      normalizedValue: 0,
      rawLabel: "0年（无相关经验）",
    });
  }
  if (
    /(?:0\s*家|零客户|还没有客户案例|没有企业客户|暂无客户案例|\bno\s+paying\s+customers?\b|\b0\s+customers?\b)/iu.test(
      applicantText,
    )
  ) {
    mentions.push({
      family: "orgs",
      topicTag: "general",
      normalizedValue: 0,
      rawLabel: "0家",
    });
  }
  if (/半年|\bhalf\s+a\s+year\b/iu.test(applicantText)) {
    mentions.push({
      family: "years",
      topicTag: "general",
      normalizedValue: 0.5,
      rawLabel: "半年",
    });
  }

  // 1. Prefix currency mentions (`$8,000`, `$8,000 USD`, `$8k`, `USD 8,000`, `¥50,000`)
  const prefixCurrencyRegex = new RegExp(
    `(\\$|\\bUSD\\b|¥|￥|\\bRMB\\b|\\bCNY\\b)\\s*${NUM_CAPTURE_SOURCE}\\s*([kKwWmM万千])?(?:\\s*(USD|usd|美元|美金|RMB|rmb|CNY|cny|元))?`,
    "gu",
  );
  const coveredSpans: { readonly start: number; readonly end: number }[] = [];
  for (const pm of applicantText.matchAll(prefixCurrencyRegex)) {
    const symRaw = pm[1];
    const numRaw = pm[2];
    const scaleRaw = pm[3];
    const trailingUnit = pm[4];
    if (!symRaw || !numRaw || pm.index === undefined) {
      continue;
    }
    const parsedNum = parseFlexibleNumber(numRaw);
    if (parsedNum === null || parsedNum < 0) {
      continue;
    }
    const isUsd =
      /(?:\$|usd)/i.test(symRaw) ||
      (trailingUnit !== undefined && /(?:usd|美元|美金)/i.test(trailingUnit));
    const family: CanonicalThresholdUnitFamily = isUsd
      ? "money_usd"
      : "money_cny";
    const scale = parseCurrencyScaleMultiplier(scaleRaw);
    const ctxStart = Math.max(0, pm.index - 18);
    const ctxEnd = Math.min(applicantText.length, pm.index + pm[0].length + 14);
    const ctxSlice = applicantText.slice(ctxStart, ctxEnd);
    const prefixSlice = applicantText.slice(Math.max(0, pm.index - 10), pm.index);
    const isStrictlyLess =
      /(?:不到|不足|少于|低于|未满|\bunder\b|\bbelow\b|<\s*)\s*$/iu.test(
        prefixSlice,
      );
    const effectiveVal = isStrictlyLess
      ? Math.max(0, parsedNum * scale * 0.8)
      : parsedNum * scale;
    mentions.push({
      family,
      topicTag: classifyNumericTopic(ctxSlice),
      normalizedValue: effectiveVal,
      rawLabel: `${isStrictlyLess ? "<" : ""}${pm[0].trim()}`,
    });
    coveredSpans.push({ start: pm.index, end: pm.index + pm[0].length });
  }

  // 2. Number + Unit mentions (`5 万元`, `8000 USD`, `8,000 美元`, `500 件`, `3 周`, etc.)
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
    const mStart = m.index;
    const mEnd = m.index + m[0].length;
    if (
      coveredSpans.some((sp) => mStart >= sp.start && mEnd <= sp.end)
    ) {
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
    // If applicant says "不到 3 年" / "不足 5000 元" / "under 3000", discount slightly below stated number
    const prefixSlice = applicantText.slice(Math.max(0, m.index - 10), m.index);
    const isStrictlyLess =
      /(?:不到|不足|少于|低于|未满|\bunder\b|\bbelow\b|<\s*)\s*$/iu.test(
        prefixSlice,
      );
    const effectiveVal = isStrictlyLess
      ? Math.max(0, parsedNum * normUnit.scale * 0.8)
      : parsedNum * normUnit.scale;
    mentions.push({
      family: normUnit.family,
      topicTag: classifyNumericTopic(ctxSlice),
      normalizedValue: effectiveVal,
      rawLabel: `${isStrictlyLess ? "不足" : ""}${numRaw}${/^[A-Za-z]+$/.test(unitRaw) ? ` ${unitRaw}` : unitRaw}`,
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
  readonly actualInRuleFamily: number;
} | null {
  if (thresholds.length === 0 || applicantMentions.length === 0) {
    return null;
  }
  for (const rule of thresholds) {
    const comparable = applicantMentions.filter((m) =>
      areUnitFamiliesComparable(m.family, rule.family),
    );
    if (comparable.length === 0) {
      continue;
    }
    const topicMatched =
      rule.topicTag !== "general"
        ? comparable.filter(
            (m) => m.topicTag === rule.topicTag || m.topicTag === "general",
          )
        : comparable;
    if (topicMatched.length === 0) {
      continue;
    }
    // Compare in the rule's target currency/unit family (1 USD = 7.1 CNY for USD <-> CNY)
    let bestCandidate = topicMatched[0];
    if (!bestCandidate) {
      continue;
    }
    let bestConverted = convertValueToTargetFamily(
      bestCandidate.normalizedValue,
      bestCandidate.family,
      rule.family,
    );
    for (const item of topicMatched) {
      const converted = convertValueToTargetFamily(
        item.normalizedValue,
        item.family,
        rule.family,
      );
      if (converted > bestConverted) {
        bestCandidate = item;
        bestConverted = converted;
      }
    }
    if (bestConverted < rule.minNormalized) {
      return {
        rule,
        actual: bestCandidate,
        actualInRuleFamily: bestConverted,
      };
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

function isPrimarilyEnglishMessage(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || /[\u4e00-\u9fff]/u.test(trimmed)) {
    return false;
  }
  const nonSpace = trimmed.replace(/\s+/g, "");
  if (nonSpace.length === 0) {
    return false;
  }
  const asciiLetters = (nonSpace.match(/[A-Za-z]/g) ?? []).length;
  return (
    asciiLetters >= 2 &&
    (asciiLetters / nonSpace.length > 0.6 ||
      (asciiLetters >= 8 &&
        asciiLetters / trimmed.length > 0.45 &&
        /^[A-Za-z0-9\s$€£¥.,!?'"():;/+%-]+$/.test(trimmed)))
  );
}

interface SingleSlotStatus {
  readonly filled: boolean;
  readonly labelZh: string;
  readonly labelEn: string;
}

interface InquirySlotAnalysis {
  readonly budgetScale: SingleSlotStatus;
  readonly timeline: SingleSlotStatus;
  readonly contextSpec: SingleSlotStatus;
  readonly filledCount: number;
}

function analyzeApplicantInquirySlots(
  applicantText: string,
  applicantNumbers: readonly ApplicantNumericMention[],
  contextTitle = "",
): InquirySlotAnalysis {
  // Slot A: Budget / Quantity / Commercial scale
  const positiveScaleMention = applicantNumbers.find(
    (m) =>
      m.normalizedValue > 0 &&
      (m.family === "money_cny" ||
        m.family === "money_usd" ||
        m.family === "items" ||
        m.family === "orgs" ||
        m.family === "people"),
  );
  const explicitBudgetMatch =
    /(?:\$\s*\d[\d,.]*\s*[kKwWmM]?(?:\s*USD)?)|(?:\bUSD\s*\d[\d,.]*\s*[kKwWmM]?)|(?:\d[\d,.]*\s*(?:万元|万|w|W|千元|千|k|K|美元|美金|USD|元|块|RMB|件|套|台|箱|家)\b)|(?:(?:预算|报价|月薪|年薪|起订量?|MOQ|MRR|ARR|融资)[^，,。；;\n]{1,18})/iu.exec(
      applicantText,
    );
  const hasNegatedBudgetOnly =
    !positiveScaleMention &&
    /(?:没有预算|暂无预算|零预算|0\s*预算|\bno\s+budget\b)/iu.test(applicantText);
  const budgetFilled =
    !hasNegatedBudgetOnly &&
    (positiveScaleMention !== undefined ||
      explicitBudgetMatch !== null ||
      /(?:预算充足|接受报价|种子轮|天使轮|\bseed\s+round\b|\bmrr\b|\barr\b)/iu.test(
        applicantText,
      ));
  const rawBudgetSnippet =
    explicitBudgetMatch?.[0]?.trim() ??
    positiveScaleMention?.rawLabel ??
    "预算/规模意向";

  // Slot B: Timeline / Schedule / Availability
  const timelineMatch =
    /(?:下个?月\s*\d{1,2}\s*[号日](?:前|上线|交付)?|\d{1,2}\s*月\s*\d{1,2}\s*[号日](?:前|上线|交付)?|(?:下个?月|本月|月底|月初|月中|下周|本周|这周|明天|后天|随时|立即|马上|周末|周[一二三四五六日天])[^，,。；;\n]{0,12}|(?:\d+|[一二两三四五六七八九十半]+)\s*(?:周|礼拜|星期|天|个?工作日|个月)\s*(?:内|左右)?\s*(?:上线|完成|交付|出货|到岗|试菜)?|(?:上线|交期|排期|到岗|试菜)\s*(?:时间|安排|在)?\s*[^，,。；;\n]{1,14}|\bin\s+\d+\s*(?:weeks?|days?|months?)\b|\bwithin\s+\d+\s*(?:weeks?|days?|months?)\b|\b\d+\s*(?:weeks?|days?)\s*(?:timeline|delivery|launch|turnaround)\b|\bnext\s+(?:week|month|quarter|monday|tuesday|wednesday|thursday|friday)\b|\bby\s+(?:end\s+of\s+month|[A-Za-z]+\s+\d{1,2})\b|\b(?:asap|immediately)\b)/iu.exec(
      applicantText,
    );
  const timelineFilled = timelineMatch !== null;
  const rawTimelineSnippet = timelineMatch?.[0]?.trim() ?? "时间排期";

  // Slot C: Context / Spec / Deliverable / Qualification
  const specMatch =
    /(?:(?:已有|具备|提供|附带|整理了|准备好)?[^，,。；;\n]{0,10}(?:Figma|VI\b|品牌规范|视觉规范|设计规范|设计系统|需求文档|PRD|原型稿?|交互稿|参考图|样品|样衣|健康证|作品集)|(?:\d+|[一二两三四五六七八九十]+)\s*年[^，,。；;\n]{0,14}(?:经验|主厨|开发|设计|跟拍|投放|运营)?|\b(?:Figma|VI|brand\s+guidelines|design\s+system|PRD|wireframes?|mockups?|specs?|documentation|portfolio|\d+\+?\s*years?(?:\s+of\s+experience)?)\b[^,.;\n]{0,18})/iu.exec(
      applicantText,
    );
  const titleLower = contextTitle.toLowerCase();
  const hasCoreSpecOrQualificationKeyword = [
    "figma",
    "vi",
    "品牌规范",
    "规范",
    "设计系统",
    "文档",
    "prd",
    "样品",
    "参考图",
    "经验",
    "客户",
    "健康证",
    "主厨",
    "大锅菜",
    "大锅饭",
    "跟拍",
    "guidelines",
    "spec",
    "specs",
    "experience",
    "portfolio",
  ].some((kw) => containsTermUnnegated(applicantText, kw));
  const hasNewScopeDeliverableKeyword = [
    "官网",
    "独立站",
    "小程序",
    "website",
    "saas",
  ].some(
    (kw) =>
      !titleLower.includes(kw) && containsTermUnnegated(applicantText, kw),
  );

  const contextFilled =
    hasCoreSpecOrQualificationKeyword ||
    hasNewScopeDeliverableKeyword ||
    specMatch !== null;
  const rawContextSnippet = specMatch?.[0]?.trim() ?? "需求背景与资料规范";

  const filledCount =
    (budgetFilled ? 1 : 0) +
    (timelineFilled ? 1 : 0) +
    (contextFilled ? 1 : 0);

  return Object.freeze({
    budgetScale: Object.freeze({
      filled: budgetFilled,
      labelZh: rawBudgetSnippet,
      labelEn: rawBudgetSnippet,
    }),
    timeline: Object.freeze({
      filled: timelineFilled,
      labelZh: rawTimelineSnippet,
      labelEn: rawTimelineSnippet,
    }),
    contextSpec: Object.freeze({
      filled: contextFilled,
      labelZh: rawContextSnippet,
      labelEn: rawContextSnippet,
    }),
    filledCount,
  });
}

function splitQuestionsIntoIndividualItems(rawQuestions: string): readonly string[] {
  const trimmed = rawQuestions.trim();
  if (trimmed.length === 0) {
    return Object.freeze([]);
  }
  // Split on newlines, numbered list prefixes (1. / 1、 / (1) / ①), or sentence-ending question marks
  const segments = trimmed
    .split(/\r?\n+|(?=(?:^|\s)[1-9]\s*[.、)）]\s*)|(?=[①②③④⑤⑥])/u)
    .flatMap((line) =>
      line
        .split(/(?<=[？?])\s*/u)
        .map((part) => part.trim())
        .filter((part) => part.length > 0),
    )
    .map((item) =>
      item
        .replace(/^(?:[1-9]\s*[.、)）]|[-*•]|[①②③④⑤⑥])\s*/u, "")
        .trim(),
    )
    .filter((item) => item.length >= 2);
  return Object.freeze(segments);
}

function isIndividualQuestionAnswered(
  questionText: string,
  applicantText: string,
  slots: InquirySlotAnalysis,
): boolean {
  const qLower = questionText.toLowerCase();
  const aLower = applicantText.toLowerCase();

  // Specific quantitative sub-questions
  if (/(?:多少人|百人|几百人|人数规模)/u.test(qLower)) {
    return /(?:\d+\s*人|百人|千人|上百人|几百人)/u.test(aLower);
  }
  if (/(?:几家|多少家|客户数|付费企业客户)/u.test(qLower)) {
    return /(?:\d+|[一二两三四五六七八九十]+)\s*家|\b\d+\s*(?:clients?|customers?)\b/iu.test(
      aLower,
    );
  }
  if (/(?:续约率|留存率|retention|churn)/iu.test(qLower)) {
    return /(?:续约|留存|\d+(?:\.\d+)?%|\bretention\b)/iu.test(aLower);
  }

  const asksBudget =
    /(?:预算|报价|费用|价格|金额|单价|投入|薪资|月薪|待遇|起订|数量|规模|营收|流水|mrr|arr|融资|\bbudget\b|\bprice\b|\bcost\b|\bmoq\b|\bquantity\b|\brevenue\b)/iu.test(
      qLower,
    );
  const asksTimeline =
    /(?:什么时候|什么时间|何时|哪天|多久|周期|工期|交期|排期|档期|上线|交付|到岗|入职|试菜|试工|启动|\bwhen\b|\btimeline\b|\bdeadline\b|\blaunch\b|\bschedule\b|\bavailable\b|\bavailability\b)/iu.test(
      qLower,
    );
  const asksSpecOrBackground =
    /(?:\bvi\b|figma|规范|手册|文档|prd|原型|参考|样品|图纸|设计稿|经验|背景|案例|作品|擅长|技术栈|健康证|资质|\bguidelines?\b|\bspecs?\b|\bexperience\b|\bportfolio\b|\bbackground\b)/iu.test(
      qLower,
    );

  // If a compound question asks BOTH budget & timeline, require both
  if (asksBudget && asksTimeline) {
    return slots.budgetScale.filled && slots.timeline.filled;
  }
  if (asksBudget) {
    return slots.budgetScale.filled;
  }
  if (asksTimeline) {
    return slots.timeline.filled;
  }
  if (asksSpecOrBackground) {
    if (slots.contextSpec.filled) {
      return true;
    }
    // Also mark answered if visitor explicitly addressed VI/spec existence (even "还没有现成 VI")
    return /(?:\bvi\b|figma|规范|文档|prd|设计稿|样品|经验|健康证|\bguidelines?\b|\bspecs?\b)/iu.test(
      aLower,
    );
  }

  // Fallback for custom owner questions: check distinctive tokens from the question
  const qTokens = extractPositiveDomainTokens(questionText);
  return qTokens.length > 0 && qTokens.some((tok) => aLower.includes(tok.toLowerCase()));
}

function translateQuestionItemToEnglish(questionZh: string): string {
  if (isPrimarilyEnglishMessage(questionZh)) {
    return questionZh.endsWith("?") ? questionZh : `${questionZh}?`;
  }
  const lower = questionZh.toLowerCase();
  if (/(?:预算|报价|费用|价格|单价|起订|规模)/.test(lower)) {
    return "What is your approximate budget or target project scale?";
  }
  if (/(?:什么时候|何时|哪天|时间|上线|交期|交付|排期|档期|到岗|试菜)/.test(lower)) {
    return "What is your target launch / delivery timeline or availability?";
  }
  if (/(?:\bvi\b|figma|规范|手册|文档|prd|设计稿|参考|样品)/.test(lower)) {
    return "Do you already have brand/VI guidelines, Figma specs, or reference docs ready?";
  }
  if (/(?:几家|客户|续约|留存)/.test(lower)) {
    return "Could you share your current customer traction or retention metrics?";
  }
  if (/(?:经验|案例|作品|背景)/.test(lower)) {
    return "Could you briefly share your relevant experience or past examples?";
  }
  return `Could you also clarify: ${questionZh}`;
}

interface SmartFollowUpPlan {
  readonly totalExplicitCount: number;
  readonly answeredCount: number;
  readonly unansweredItems: readonly string[];
  readonly formattedRemainingZh: string;
  readonly formattedRemainingEn: string;
  readonly acknowledgedZh: string;
  readonly acknowledgedEn: string;
}

function buildSmartFollowUpPlan(params: {
  readonly rawQuestionsToAsk: string;
  readonly defaultQuestions: string;
  readonly mustAskMemories: readonly string[];
  readonly allApplicantText: string;
  readonly slots: InquirySlotAnalysis;
}): SmartFollowUpPlan {
  const explicitItems = splitQuestionsIntoIndividualItems(
    params.rawQuestionsToAsk,
  );
  const memoryItems = params.mustAskMemories.flatMap((m) =>
    splitQuestionsIntoIndividualItems(m),
  );
  const candidateItems =
    explicitItems.length > 0
      ? [...explicitItems, ...memoryItems]
      : [
          ...splitQuestionsIntoIndividualItems(params.defaultQuestions),
          ...memoryItems,
        ];

  const unanswered: string[] = [];
  let answeredExplicit = 0;
  for (let i = 0; i < candidateItems.length; i += 1) {
    const item = candidateItems[i];
    if (!item) continue;
    const isAns = isIndividualQuestionAnswered(
      item,
      params.allApplicantText,
      params.slots,
    );
    if (isAns) {
      if (i < explicitItems.length) {
        answeredExplicit += 1;
      }
    } else if (!unanswered.includes(item)) {
      unanswered.push(item);
    }
  }

  const ackPartsZh: string[] = [];
  const ackPartsEn: string[] = [];
  if (params.slots.budgetScale.filled) {
    ackPartsZh.push(params.slots.budgetScale.labelZh);
    ackPartsEn.push(params.slots.budgetScale.labelEn);
  }
  if (params.slots.timeline.filled) {
    ackPartsZh.push(params.slots.timeline.labelZh);
    ackPartsEn.push(params.slots.timeline.labelEn);
  }
  if (params.slots.contextSpec.filled) {
    ackPartsZh.push(params.slots.contextSpec.labelZh);
    ackPartsEn.push(params.slots.contextSpec.labelEn);
  }

  const ensureQuestionMarkZh = (q: string): string =>
    /[？?。！!]$/.test(q) ? q : `${q}？`;

  let formattedRemainingZh: string;
  let formattedRemainingEn: string;
  if (unanswered.length === 0) {
    formattedRemainingZh =
      "还有没有其他关键需求细节或特殊注意事项希望一并转达给主理人？";
    formattedRemainingEn =
      "Are there any other key requirements or constraints you'd like me to pass along?";
  } else if (unanswered.length === 1) {
    const only = unanswered[0] ?? "";
    formattedRemainingZh = ensureQuestionMarkZh(only);
    formattedRemainingEn = translateQuestionItemToEnglish(only);
  } else {
    formattedRemainingZh = unanswered
      .map((q, idx) => `${String(idx + 1)}. ${ensureQuestionMarkZh(q)}`)
      .join(" ");
    formattedRemainingEn = unanswered
      .map((q, idx) => `${String(idx + 1)}. ${translateQuestionItemToEnglish(q)}`)
      .join(" ");
  }

  return Object.freeze({
    totalExplicitCount: explicitItems.length,
    answeredCount: answeredExplicit,
    unansweredItems: Object.freeze(unanswered),
    formattedRemainingZh,
    formattedRemainingEn,
    acknowledgedZh: ackPartsZh.join("、"),
    acknowledgedEn: ackPartsEn.join(", "),
  });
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

  const expMatch =
    /(?:(\d+|[一二两三四五六七八九十]+)\s*年[^，。；\n]{0,16}|\b\d+\+?\s*years?(?:\s+of\s+[A-Za-z0-9\s/-]{2,20})?\b)/iu.exec(
      applicantText,
    );
  if (expMatch?.[0]) {
    push(`相关经验：${expMatch[0].trim()}`);
  }

  const availMatch =
    /(?:下个?月\s*\d{1,2}\s*[号日][^，。；\n]{0,12}|\d{1,2}\s*月\s*\d{1,2}\s*[号日][^，。；\n]{0,12}|(?:\d+|[一二两三四五六七八九十半]+)\s*(?:周|天|个?月)\s*内[^，。；\n]{0,12}|(?:随时|明天|后天|下周|本周|下个?月|月底|立即|马上|周[一二三四五六日天]|周末)[^，。；\n]{0,16}|\b(?:in\s+\d+\s*(?:weeks?|days?|months?)|within\s+\d+\s*(?:weeks?|days?|months?)|next\s+(?:week|month)|asap|immediately)\b)/iu.exec(
      applicantText,
    );
  if (availMatch?.[0]) {
    push(`时间/排期：${availMatch[0].trim()}`);
  }

  const budgetMatch =
    /(?:\$\s*\d[\d,.]*\s*[kKwWmM]?(?:\s*USD)?)|(?:\bUSD\s*\d[\d,.]*\s*[kKwWmM]?)|(?:(?:预算|月薪|报价|费用|薪资)[^，。；\n]{0,18})|(?:\d[\d,.]*\s*(?:万元|万|w|W|千元|千|k|K|美元|美金|USD|元|块|RMB)\b)/iu.exec(
      applicantText,
    );
  if (budgetMatch?.[0]) {
    push(`预算/规模意向：${budgetMatch[0].trim()}`);
  }

  const specMatch =
    /(?:(?:已有|具备|完整)?[^，,。；;\n]{0,8}(?:Figma|VI\b|品牌规范|设计规范|设计系统|PRD|需求文档)|\b(?:Figma|brand\s+guidelines|design\s+system|PRD|wireframes?|specs?)\b[^,.;\n]{0,18})/iu.exec(
      applicantText,
    );
  if (specMatch?.[0]) {
    push(`资料/规范：${specMatch[0].trim()}`);
  }

  for (const tag of extraTags) {
    push(tag);
  }

  if (highlights.length === 0) {
    const firstSentence = applicantText
      .split(/[。！？!?\n]+/)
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

const DEFAULT_REVERSE_QUESTION_FALLBACK_ZH =
  "另外您关心的具体细节我已同步记入对接摘要，主理人接入后会第一时间为您解答。";

const REVERSE_QUESTION_EXPLICIT_CUE_REGEX =
  /(?:[？?]|请问|想了解|想问|顺便问|顺便了解|咨询一下|问一下|问下|想知道|好奇问|能否告知|方便透露|方便介绍|方便问|是否支持|能不能|可不可以|支不支持|可否|支持打样|可以打样|能打样|怎么收费|如何收费|收费标准|团队规模|多少人|几个人|办公地点|工作地点|上班地点|办公地址|公司地址|在哪里办公|在哪个城市|在哪个区|薪资范围|月薪范围|年薪范围|待遇范围|\bcould\s+you\s+(?:share|tell|clarify)\b|\bmay\s+i\s+ask\b|\bwondering\b|\bdo\s+you\s+(?:support|offer|allow)\b|\bis\s+remote\b|\bwhat\s+(?:is|are)\s+(?:the|your)\b|\bwhere\s+(?:is|are)\b)/iu;

const REVERSE_QUESTION_CONTEXTUAL_TOPIC_REGEX =
  /(?:远程|居家办公|混合办公|技术栈)/u;

const FIRST_PERSON_CAPABILITY_STATEMENT_REGEX =
  /^(?:我|我们|本人|目前我|之前我|过去我|团队目前)[^？?]*?(?:有|做过|擅长|熟悉|精通|掌握|负责|用过|使用|基于)/u;

const INTERNAL_REJECT_OR_META_LINE_REGEX =
  /(?:【遇到以下情况|【明确不合适|【优先帮主人确认|【希望先确认|【主理人亲授|守圈与过滤规则|不合适\s*[/／]\s*婉拒|婉拒|谢绝|回绝|拒绝|免谈|勿扰|不予考虑|均不考虑|一律不|直接拒|礼貌挡掉|挡掉|排除条件|拦截|避坑|过滤规则|bot_reject_rules|artifact:|当需要交付独立的代码文件|请始终使用温暖)/iu;

const GENERIC_TEMPLATE_BOILERPLATE_REGEX =
  /(?:帮工厂、门店或团队先聊应聘者|帮房东或卖家先礼貌确认|帮手艺人、摄影师、店主或自由职业者先问清|活动报名与找搭子登记|在群里热情欢迎新朋友|随时帮您写招工启事|帮主人先礼貌了解来意并筛选)/u;

interface ReverseTopicMatcher {
  readonly id: string;
  readonly questionRegex: RegExp;
  readonly hostFactRegex: RegExp;
}

const REVERSE_TOPIC_MATCHERS: readonly ReverseTopicMatcher[] = Object.freeze([
  {
    id: "remote_mode",
    questionRegex:
      /(?:远程|居家办公|在家办公|混合办公|坐班|驻场|线上办公|异地办公|\bremote\b|\bhybrid\b|\bonsite\b|\bwfh\b)/iu,
    hostFactRegex:
      /(?:远程|居家|混合办公|坐班|现场办公|驻场|线下办公|到岗办公|弹性办公|\bremote\b|\bhybrid\b|\bonsite\b)/iu,
  },
  {
    id: "location",
    questionRegex:
      /(?:办公地点|工作地点|上班地点|办公地址|公司地址|在哪办公|在哪里办公|在哪个城市|在哪个区|地点在哪|位置在哪|坐标在哪|哪个城市|\blocation\b|\boffice\b|\bwhere\s+are\s+you\s+based\b|\bwhich\s+city\b)/iu,
    hostFactRegex:
      /(?:位于|坐标|办公地点|工作地点|办公地址|地点[：:在]|地址[：:在]|\bbase\b|\bbased\s+in\b|\boffice\s+in\b|(?:北京|上海|广州|深圳|杭州|成都|苏州|南京|武汉|西安|重庆|厦门|天津|长沙|新加坡|硅谷)(?:[\u4e00-\u9fa5A-Za-z0-9]{0,10}(?:区|园|园区|路|站|中心|总部|大厦|科技城|软件园|滨江|南山|徐汇|浦东|朝阳|海淀|余杭|西湖))?)/iu,
  },
  {
    id: "tech_stack",
    questionRegex:
      /(?:技术栈|什么语言|什么框架|用什么技术|架构|数据库|前端用|后端用|\btech\s*stack\b|\bframework\b|\bstack\b)/iu,
    hostFactRegex:
      /(?:技术栈|技术体系|核心栈|研发栈|架构采用|\btech\s*stack\b|\bstack\b|TypeScript|JavaScript|React|Vue|Next\.js|Node\.js|Python|Golang|\bGo\s*(?:\+|\/|、|微服务|语言)|Rust|Java|Spring|PostgreSQL|Postgres|MySQL|Redis|Kubernetes|K8s|Docker|PyTorch|FastAPI)/iu,
  },
  {
    id: "team_company",
    questionRegex:
      /(?:团队规模|多少人|几个人|团队多大|公司规模|人员规模|什么阶段|融资阶段|\bteam\s+size\b|\bhow\s+many\s+people\b|\bcompany\s+stage\b)/iu,
    hostFactRegex:
      /(?:团队(?:规模|目前|现有|约|共)?[^，。；\n]{0,10}\d+\s*人|\d+\s*人(?:规模|精锐|核心|产研|研发|技术|设计|工作室|团队|公司)|核心成员来自|已完成[^，。；\n]{0,12}轮|天使轮|种子轮|Pre-A|A\s*轮|B\s*轮|\bteam\s+of\s+\d+\b|\b\d+-person\s+team\b)/iu,
  },
  {
    id: "compensation_pricing",
    questionRegex:
      /(?:薪资范围|月薪范围|年薪范围|薪资待遇|待遇范围|五险一金|包吃|包住|怎么收费|如何收费|收费标准|报价标准|价格怎么算|费用怎么算|\bsalary\s+range\b|\bcompensation\b|\bpricing\b|\bhow\s+much\s+do\s+you\s+charge\b)/iu,
    hostFactRegex:
      /(?:薪资范围|月薪|年薪|底薪|综合薪资|期权|五险一金|六险一金|公积金|双休|包吃|包住|包食宿|提供食宿|收费标准|收费方式|按(?:项目|工时|小时|席位|年|月)收费|起步价|套餐价|\d+\s*[kKwW万]\s*[-~至到]\s*\d+\s*[kKwW万](?:[·/／]\d+薪)?|\bsalary\b|\bcompensation\b|\bpricing\b)/iu,
  },
  {
    id: "sample_moq",
    questionRegex:
      /(?:支持打样|可以打样|能打样|免费打样|免费拿样|寄样|样品费|最低起订|起订量多少|小批量试单|\bsample\b|\bsampling\b|\bmoq\b)/iu,
    hostFactRegex:
      /(?:支持[^，。；\n]{0,8}打样|可提供[^，。；\n]{0,8}样品|免费寄样|打样周期|打样费[^，。；\n]{0,12}(?:退还|抵扣)|起订量|MOQ|支持小批量|\bsamples?\b|\bmoq\b)/iu,
  },
]);

function collectForbiddenRejectSegments(
  rejectRules: string,
  botRejectRules: string,
  memories: readonly ScreeningMemoryRuleInput[] | undefined,
): readonly string[] {
  const rawList: string[] = [];
  for (const src of [
    rejectRules,
    botRejectRules,
    ...(memories ?? [])
      .filter((m) => m.rule_kind === "pitfall_avoid")
      .map((m) => m.rule_text),
  ]) {
    const trimmed = src.trim();
    if (trimmed.length >= 2) {
      rawList.push(trimmed);
      for (const seg of trimmed.split(/[；;。\r\n]+/u)) {
        const cleanSeg = seg.trim();
        if (cleanSeg.length >= 3 && !rawList.includes(cleanSeg)) {
          rawList.push(cleanSeg);
        }
      }
    }
  }
  return rawList;
}

function sanitizeHostContextSourceForPublicFaq(
  rawSource: string,
  rejectRules: string,
  botRejectRules: string,
  memories: readonly ScreeningMemoryRuleInput[] | undefined,
): string {
  let cleaned = rawSource.trim();
  if (cleaned.length === 0) {
    return "";
  }
  const forbidden = collectForbiddenRejectSegments(
    rejectRules,
    botRejectRules,
    memories,
  );
  for (const seg of forbidden) {
    if (seg.length >= 2 && cleaned.includes(seg)) {
      cleaned = cleaned.split(seg).join(" ");
    }
  }
  const safeLines = cleaned
    .split(/\r?\n+/u)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !INTERNAL_REJECT_OR_META_LINE_REGEX.test(line) &&
        !GENERIC_TEMPLATE_BOILERPLATE_REGEX.test(line),
    );
  return safeLines.join("\n").trim();
}

function buildSafePublicContextPromptBlock(params: {
  readonly hostPostBody: string;
  readonly assistantBio: string;
  readonly hostBio: string;
  readonly rejectRules: string;
  readonly botRejectRules: string;
  readonly memories: readonly ScreeningMemoryRuleInput[] | undefined;
}): string | null {
  const parts: string[] = [];
  const safePost = sanitizeHostContextSourceForPublicFaq(
    params.hostPostBody,
    params.rejectRules,
    params.botRejectRules,
    params.memories,
  );
  if (safePost.length > 0) {
    parts.push(`需求帖正文：${safePost.slice(0, 500)}`);
  }
  const safeBotBio = sanitizeHostContextSourceForPublicFaq(
    params.assistantBio,
    params.rejectRules,
    params.botRejectRules,
    params.memories,
  );
  if (safeBotBio.length > 0) {
    parts.push(`助理公开简介：${safeBotBio.slice(0, 240)}`);
  }
  const safeHostBio = sanitizeHostContextSourceForPublicFaq(
    params.hostBio,
    params.rejectRules,
    params.botRejectRules,
    params.memories,
  );
  if (safeHostBio.length > 0) {
    parts.push(`主理人简介：${safeHostBio.slice(0, 240)}`);
  }
  if (parts.length === 0) {
    return null;
  }
  return `【公开背景资料（仅供如实回答访客反问，严禁编造未提及信息）】\n${parts.join("\n")}`;
}

function extractReverseQuestionClauses(messageText: string): readonly string[] {
  const trimmed = messageText.trim();
  if (trimmed.length === 0) {
    return Object.freeze([]);
  }
  // Split into sentence-level chunks while preserving `?` / `？` attached to question sentences
  const sentenceChunks = trimmed
    .split(/(?<=[。！!？?\n；;])\s*|\r?\n+/u)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const matchedClauses: string[] = [];
  const pushClause = (c: string): void => {
    const clean = c.trim();
    if (clean.length >= 2 && !matchedClauses.includes(clean)) {
      matchedClauses.push(clean);
    }
  };

  for (const sent of sentenceChunks) {
    // Also inspect comma sub-clauses so `"我有5年经验，下周到岗，顺便请问支持远程吗？"` isolates the reverse question cleanly
    const subClauses = sent
      .split(/[，,]+/u)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    let matchedSub = false;
    for (const sub of subClauses) {
      const hasExplicitCue = REVERSE_QUESTION_EXPLICIT_CUE_REGEX.test(sub);
      const hasContextualTopic =
        REVERSE_QUESTION_CONTEXTUAL_TOPIC_REGEX.test(sub) &&
        !FIRST_PERSON_CAPABILITY_STATEMENT_REGEX.test(sub);
      if (hasExplicitCue || hasContextualTopic) {
        pushClause(sub);
        matchedSub = true;
      }
    }

    if (!matchedSub && (sent.includes("?") || sent.includes("？"))) {
      const lastSub = subClauses[subClauses.length - 1] ?? sent;
      pushClause(lastSub);
    }
  }

  return Object.freeze(matchedClauses);
}

function extractSafeHostFactClauses(params: {
  readonly hostPostBody: string;
  readonly assistantBio: string;
  readonly assistantSystemPrompt: string;
  readonly hostBio: string;
  readonly criteriaSummary: string;
  readonly title: string;
  readonly rejectRules: string;
  readonly botRejectRules: string;
  readonly memories: readonly ScreeningMemoryRuleInput[];
}): readonly string[] {
  const forbidden = collectForbiddenRejectSegments(
    params.rejectRules,
    params.botRejectRules,
    params.memories,
  );
  const rawSources = [
    params.hostPostBody,
    params.assistantBio,
    params.hostBio,
    params.assistantSystemPrompt,
    params.criteriaSummary,
    params.title.replace(/^(?:咨询对接|应聘\/咨询|迎宾初筛)[：:]\s*/u, ""),
  ];

  const clauses: string[] = [];
  for (const rawSrc of rawSources) {
    const sanitized = sanitizeHostContextSourceForPublicFaq(
      rawSrc,
      params.rejectRules,
      params.botRejectRules,
      params.memories,
    );
    if (sanitized.length === 0) {
      continue;
    }
    for (const sentence of sanitized.split(/[。！!\r\n；;]+/u)) {
      let clean = sentence
        .trim()
        .replace(/^[-*•\d.、)）\s]+/u, "")
        .replace(/^补充人设说明[：:]\s*/u, "")
        .replace(/^你是「[^」]+」[，,\s]*职责[：:][^，,。；;\n]+[。，,\s]*/u, "")
        .replace(/^适用场景[：:][^，,。；;\n]+[。，,\s]*/u, "")
        .trim();
      if (
        clean.length < 4 ||
        /[？?]$/u.test(clean) ||
        /^(?:请问|方便简单|麻烦简单|欢迎进群)/u.test(clean) ||
        INTERNAL_REJECT_OR_META_LINE_REGEX.test(clean) ||
        GENERIC_TEMPLATE_BOILERPLATE_REGEX.test(clean)
      ) {
        continue;
      }

      // Drop any negative exclusion sub-clauses inside a comma-separated sentence
      const safeCommaSubParts = clean
        .split(/[，,]+/u)
        .map((p) => p.trim())
        .filter(
          (p) =>
            p.length > 0 &&
            !/(?:婉拒|谢绝|回绝|拒绝|免谈|勿扰|不予考虑|均不考虑|排除|禁止|严禁|不招|不收)/u.test(
              p,
            ) &&
            !forbidden.some(
              (f) => f.length >= 3 && (p.includes(f) || f.includes(p)),
            ),
        );
      if (safeCommaSubParts.length === 0) {
        continue;
      }
      clean = safeCommaSubParts.join("，");
      if (clean.length >= 4 && !clauses.includes(clean)) {
        clauses.push(clean);
      }
    }
  }
  return Object.freeze(clauses);
}

function trimFactClauseAroundMatch(clause: string, regex: RegExp): string {
  if (clause.length <= 68) {
    return clause;
  }
  const subParts = clause
    .split(/[，,]+/u)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const matchingSubs = subParts.filter((s) => regex.test(s));
  if (matchingSubs.length > 0) {
    const joined = matchingSubs.slice(0, 2).join("，");
    if (joined.length >= 4) {
      return joined.slice(0, 76);
    }
  }
  return clause.slice(0, 68);
}

export function resolveReverseQuestionAck(params: {
  readonly latestApplicantMessage: string;
  readonly hostDisplayName: string;
  readonly isEnglishVisitor: boolean;
  readonly faqHits: readonly MatchedFaqAnswer[];
  readonly hostPostBody?: string;
  readonly assistantBio?: string;
  readonly assistantSystemPrompt?: string;
  readonly hostBio?: string;
  readonly criteriaSummary: string;
  readonly title: string;
  readonly rejectRules: string;
  readonly botRejectRules?: string;
  readonly memories?: readonly ScreeningMemoryRuleInput[];
}): {
  readonly hasReverseQuestion: boolean;
  readonly hasFactualHostMatch: boolean;
  readonly clauseZh: string;
  readonly clauseEn: string;
} {
  const questionClauses = extractReverseQuestionClauses(
    params.latestApplicantMessage,
  );
  if (questionClauses.length === 0) {
    return Object.freeze({
      hasReverseQuestion: false,
      hasFactualHostMatch: false,
      clauseZh: "",
      clauseEn: "",
    });
  }

  const combinedQuestionText = questionClauses.join("；");
  const safeFacts = extractSafeHostFactClauses({
    hostPostBody: params.hostPostBody ?? "",
    assistantBio: params.assistantBio ?? "",
    assistantSystemPrompt: params.assistantSystemPrompt ?? "",
    hostBio: params.hostBio ?? "",
    criteriaSummary: params.criteriaSummary,
    title: params.title,
    rejectRules: params.rejectRules,
    botRejectRules: params.botRejectRules ?? "",
    memories: params.memories ?? [],
  });

  const matchedSnippets: string[] = [];
  const pushSnippet = (s: string): void => {
    const clean = s.replace(/[。；;，,\s]+$/u, "").trim();
    if (
      clean.length >= 3 &&
      !matchedSnippets.some((e) => e.includes(clean) || clean.includes(e)) &&
      !params.faqHits.some((h) => h.answerText.includes(clean))
    ) {
      matchedSnippets.push(clean);
    }
  };

  for (const topic of REVERSE_TOPIC_MATCHERS) {
    if (!topic.questionRegex.test(combinedQuestionText)) {
      continue;
    }
    const hitClause = safeFacts.find((fact) => topic.hostFactRegex.test(fact));
    if (hitClause) {
      pushSnippet(trimFactClauseAroundMatch(hitClause, topic.hostFactRegex));
      if (matchedSnippets.length >= 2) {
        break;
      }
    }
  }

  // Fallback exact keyword match ONLY for explicit interrogative questions (`?`/`？`/`请问`/`想了解`/`想问`/`是否`)
  // when none of the preset reverse topics matched yet
  if (
    matchedSnippets.length === 0 &&
    /(?:[？?]|请问|想了解|想问|是否|能否|可否|有没有|怎么|如何)/u.test(
      combinedQuestionText,
    )
  ) {
    const customQuestionTokens = extractPositiveDomainTokens(
      combinedQuestionText,
    ).filter(
      (tok) =>
        tok.length >= 2 &&
        !/^(?:经验|开发|设计|工程师|主厨|厨师|项目|产品|服务|岗位)$/u.test(tok),
    );
    for (const tok of customQuestionTokens) {
      const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const tokRegex = new RegExp(escaped, "iu");
      const hitClause = safeFacts.find((fact) => tokRegex.test(fact));
      if (hitClause) {
        pushSnippet(trimFactClauseAroundMatch(hitClause, tokRegex));
        break;
      }
    }
  }

  if (matchedSnippets.length > 0) {
    const joinedFact = matchedSnippets.slice(0, 2).join("；");
    return Object.freeze({
      hasReverseQuestion: true,
      hasFactualHostMatch: true,
      clauseZh: `关于您问到的细节，按主理人公开说明：${joinedFact}。`,
      clauseEn: `Regarding your question, per ${params.hostDisplayName}'s note: ${joinedFact}. `,
    });
  }

  // If owner-taught `faq_answer` memory (`《避坑小本本》`) already answered the visitor's question,
  // `appendFaqSupplement` will render that exact answer — avoid redundant "will clarify later" text.
  if (params.faqHits.length > 0) {
    return Object.freeze({
      hasReverseQuestion: true,
      hasFactualHostMatch: false,
      clauseZh: "",
      clauseEn: "",
    });
  }

  return Object.freeze({
    hasReverseQuestion: true,
    hasFactualHostMatch: false,
    clauseZh: DEFAULT_REVERSE_QUESTION_FALLBACK_ZH,
    clauseEn: `I've also noted your question in the handover summary so ${params.hostDisplayName} can answer you directly once connected. `,
  });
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

  const latestApplicantMessage =
    input.applicantMessages.length > 0
      ? (input.applicantMessages[input.applicantMessages.length - 1]?.trim() ?? "")
      : "";
  const allApplicantText = input.applicantMessages
    .map((m) => m.trim())
    .filter((m) => m.length > 0)
    .join(" ");
  const applicantLower = allApplicantText.toLowerCase();
  const isEnglishVisitor =
    isPrimarilyEnglishMessage(latestApplicantMessage) ||
    isPrimarilyEnglishMessage(allApplicantText);
  const faqHits = findMatchingFaqAnswers(allApplicantText, memories);
  const reverseQuestionAck = resolveReverseQuestionAck({
    latestApplicantMessage: latestApplicantMessage || allApplicantText,
    hostDisplayName: input.hostDisplayName,
    isEnglishVisitor,
    faqHits,
    ...(input.hostPostBody !== undefined
      ? { hostPostBody: input.hostPostBody }
      : {}),
    ...(input.assistantBio !== undefined
      ? { assistantBio: input.assistantBio }
      : {}),
    ...(input.assistantSystemPrompt !== undefined
      ? { assistantSystemPrompt: input.assistantSystemPrompt }
      : {}),
    ...(input.hostBio !== undefined ? { hostBio: input.hostBio } : {}),
    criteriaSummary: input.criteriaSummary,
    title: input.title,
    rejectRules: input.rejectRules,
    ...(input.botRejectRules !== undefined
      ? { botRejectRules: input.botRejectRules }
      : {}),
    memories,
  });

  // 0. Check if applicant only sent a brief greeting with almost no concrete information
  const isBriefGreeting =
    allApplicantText.length < 14 &&
    /^(?:你好|您好|哈喽|hello|hi|hey|good\s+morning|good\s+afternoon|在吗|在不在|请问|打扰了|想问下|了解一下|咨询一下)[！!？?。.,~～\s]*$/i.test(
      allApplicantText,
    );
  if (allApplicantText.length === 0 || isBriefGreeting) {
    if (isEnglishVisitor) {
      const emptySlots = analyzeApplicantInquirySlots("", []);
      const enPlan = buildSmartFollowUpPlan({
        rawQuestionsToAsk: input.questionsToAsk,
        defaultQuestions: baseQuestionsText,
        mustAskMemories,
        allApplicantText: "",
        slots: emptySlots,
      });
      return Object.freeze({
        replyText: appendFaqSupplement(
          `Hi ${input.applicantDisplayName}! Thanks for reaching out regarding "${cleanContextTitle || input.title}". To help connect you smoothly with ${input.hostDisplayName}, could you briefly share: ${enPlan.formattedRemainingEn}`,
          faqHits,
        ),
        evalData: Object.freeze({
          status: "collecting",
          score: null,
          applicant_summary:
            "Visitor sent an initial English greeting without concrete scope details yet.",
          reason_summary:
            "英文访客刚打招呼暂未提供细节，助理已用自然英文引导补充 · Initial greeting received; awaiting project details.",
          highlights: Object.freeze([
            "Initial greeting received — awaiting scope, timeline & budget",
          ]),
        }),
      });
    }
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
    const replyBody = isEnglishVisitor
      ? `Thank you for reaching out, ${input.applicantDisplayName}! For "${goalLabel}", ${input.hostDisplayName} has a specific requirement (${pitfallHit.ruleText}), so your current request isn't a match right now. Wishing you all the best!`
      : `非常感谢您的联系与坦诚沟通，${input.applicantDisplayName}！不过「${input.hostDisplayName}」这次的核心需求是「${goalLabel}」，且特别说明过「${pitfallHit.ruleText}」。对照您提到的「${pitfallHit.matchedPhrases.slice(0, 2).join("、")}」情况，和本次${contextNounZh}不太契合，为了不耽误您宝贵时间先诚恳向您说明，祝您接下来一切顺利！`;
    const replyText = appendFaqSupplement(replyBody, faqHits);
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

  // 0.6. Hard numeric minimum thresholds (with 1 USD = 7.1 CNY cross-currency normalization!) BEFORE positive keyword accumulation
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
        ? numericViolation.actualInRuleFamily /
          numericViolation.rule.minNormalized
        : 0;
    const score = Math.max(
      14,
      Math.min(30, Math.round(16 + Math.max(0, Math.min(1, ratio)) * 12)),
    );
    const requiredText = `至少 ${numericViolation.rule.rawNumberText}${numericViolation.rule.rawUnitText}`;
    const crossCurrencyNote =
      numericViolation.actual.family !== numericViolation.rule.family
        ? numericViolation.rule.family === "money_cny"
          ? `（约合 ¥${String(Math.round(numericViolation.actualInRuleFamily))} CNY）`
          : ` (~$${String(Math.round(numericViolation.actualInRuleFamily))} USD)`
        : "";
    const actualText = `${numericViolation.actual.rawLabel}${crossCurrencyNote}`;
    const reason = isEnglishVisitor
      ? `英文访客当前条件（${actualText}）未达到您设定的硬性门槛（${requiredText}），已用英文礼貌说明门槛差异 · Below minimum threshold (${numericViolation.rule.rawNumberText}${numericViolation.rule.rawUnitText}).`
      : `对方当前条件（${actualText}）未达到您设定的硬性门槛（${requiredText}），助理已礼貌说明门槛差异并完成把关。`;
    const replyBody = isEnglishVisitor
      ? `Thank you for sharing transparently, ${input.applicantDisplayName}! For "${cleanContextTitle || input.title}", ${input.hostDisplayName} requires a minimum threshold of ${numericViolation.rule.rawNumberText}${numericViolation.rule.rawUnitText}, whereas your current scope (${actualText}) falls below that floor. To respect your time, we won't be able to proceed on this one — wishing you all the best!`
      : `非常感谢您的坦诚沟通，${input.applicantDisplayName}！「${input.hostDisplayName}」在本次「${cleanContextTitle || input.title}」中明确要求门槛为${requiredText}，对照您目前提到的情况（${actualText}），暂时还达不到本次合作的最低硬性标准。为了不耽误您的宝贵精力，先礼貌向您说明，后续若有更契合的机会欢迎随时再交流！`;
    const replyText = appendFaqSupplement(replyBody, faqHits);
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

  // 0.7. Default ad/spam interception on ALL post & profile inquiries (unless post/goal explicitly invites ad/promo agencies)
  const explicitlyInvitesAdAgencies =
    !/(?:推销|广告|刷单|中介|推广|引流|卖课|贷款|发票|税筹)/u.test(rejectText) &&
    /(?:寻找|诚寻|招募|急招|需要|求推荐|征集|欢迎|采购)[^，。；;\n]{0,14}(?:广告(?:代理|公司|服务商|投放团队)|推广(?:代理|机构|服务商|渠道|合作)|代运营(?:团队|公司|服务商)|营销推广机构)/u.test(
      criteriaText,
    );
  const rejectsAds =
    (input.sourceKind === "post" || input.sourceKind === "profile") &&
    !explicitlyInvitesAdAgencies;
  const hitHardFraudSignals = HARD_FRAUD_SPAM_SIGNALS.filter((sig) =>
    containsTermUnnegated(allApplicantText, sig),
  );
  const hitAdSignals = AD_SPAM_SIGNALS.filter((sig) =>
    containsTermUnnegated(allApplicantText, sig),
  );
  const effectiveSpamHits = rejectsAds ? hitAdSignals : hitHardFraudSignals;
  if (effectiveSpamHits.length > 0) {
    const summary = summarizeApplicantText(allApplicantText);
    const reason = `对方来意包含推广/推销或违规灰产广告特征（${effectiveSpamHits.slice(0, 3).join("、")}），已默认拦截并礼貌婉拒，未打扰主理人。`;
    const replyBody = isEnglishVisitor
      ? `Hi ${input.applicantDisplayName}, thanks for reaching out. ${input.hostDisplayName} is not looking for promotional or solicitation offers at this time. Wishing you all the best!`
      : `您好 ${input.applicantDisplayName}，感谢您的联系。目前「${input.hostDisplayName}」这边暂时没有相关推广、开票或推销类合作需求，就不耽误您宝贵时间啦，祝您工作顺利！`;
    const replyText = appendFaqSupplement(replyBody, faqHits);
    return Object.freeze({
      replyText,
      evalData: Object.freeze({
        status: "mismatched",
        score: 16,
        applicant_summary: summary,
        reason_summary: reason,
        highlights: Object.freeze([
          `触发广告/垃圾信息拦截：${effectiveSpamHits.slice(0, 3).join("、")}`,
        ]),
      }),
    });
  }

  // 0.8. Explicit negated core skills/requirements, generic rejectRules & compound-intent rejections BEFORE positive accumulation
  const coreRequirementTokens = extractPositiveDomainTokens(criteriaText);
  const positiveDomainTokens = extractPositiveDomainTokens(
    `${criteriaText} ${input.questionsToAsk}`,
  );
  // Mask "还没有现成 X" (e.g. client commissioning VI design saying "目前还没有现成 VI") so only real capability/requirement negations trigger
  const applicantForNegationCheck = applicantLower.replace(
    /(?:还没有|没有|暂无|尚无)\s*现成(?:的)?/gu,
    "需新建",
  );
  const negatedDomainTokens = coreRequirementTokens.filter((tok) =>
    containsTermExplicitlyNegated(applicantForNegationCheck, tok.toLowerCase()),
  );
  const hitPositiveTokens = positiveDomainTokens.filter((tok) =>
    containsTermUnnegated(applicantLower, tok.toLowerCase()),
  );
  const rejectPhrases = extractRejectPhrases(rejectText);
  const directRejectHits = rejectPhrases.filter((phrase) =>
    containsTermUnnegated(applicantLower, phrase.toLowerCase()),
  );
  const compoundRejectHits = findCompoundRejectHits({
    applicantText: allApplicantText,
    rejectText,
    rejectPhrases,
    memories,
  });
  const hitRejectPhrases = [
    ...directRejectHits,
    ...compoundRejectHits.filter((item) => !directRejectHits.includes(item)),
  ];

  // Analyze 3 core inquiry slots + smart non-repetitive follow-up question plan
  const slots = analyzeApplicantInquirySlots(
    allApplicantText,
    applicantNumbers,
    cleanContextTitle || input.title,
  );
  const followUpPlan = buildSmartFollowUpPlan({
    rawQuestionsToAsk: input.questionsToAsk,
    defaultQuestions: baseQuestionsText,
    mustAskMemories,
    allApplicantText,
    slots,
  });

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
    const replyBody = isEnglishVisitor
      ? `Thank you for reaching out, ${input.applicantDisplayName}! Based on ${input.hostDisplayName}'s criteria for "${cleanContextTitle || input.title}", requests involving ${hitRejectPhrases.slice(0, 2).join(" / ")} fall outside what we can take on right now. Wishing you all the best!`
      : `非常感谢您抽空沟通，${input.applicantDisplayName}！对照「${input.hostDisplayName}」这边关于「${cleanContextTitle || input.title}」的具体要求，您提到的「${hitRejectPhrases.slice(0, 2).join("、")}」情况与本次${contextNounZh}略有差异，为了不耽误彼此时间，先诚恳向您说明一下。祝您接下来一切顺利！`;
    const replyText = appendFaqSupplement(replyBody, faqHits);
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
      const replyBody = isEnglishVisitor
        ? `Thank you for your candor, ${input.applicantDisplayName}! Since "${cleanContextTitle || input.title}" specifically requires ${negLabels}, it looks like this isn't the right fit at the moment. Wishing you the best ahead!`
        : `非常感谢您的坦诚说明，${input.applicantDisplayName}！由于「${input.hostDisplayName}」这次在「${cleanContextTitle || input.title}」中对 ${negLabels} 有比较明确的硬性需求，目前的方向可能暂时不太契合。为了不耽误您的时间先礼貌和您同步一声，祝您后续一切顺利！`;
      const replyText = appendFaqSupplement(replyBody, faqHits);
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

    // Partial match with one negated item -> borderline follow-up asking ONLY remaining unanswered question(s)
    const reason = `对方具备部分相关背景（${hitPositiveTokens.slice(0, 3).join("、")}），但明确表示缺少 ${negLabels}，建议进一步确认是否可接受。`;
    const replyBody = isEnglishVisitor
      ? `Thanks for sharing your background, ${input.applicantDisplayName}! I've noted your experience with ${hitPositiveTokens.slice(0, 2).join(", ")}${followUpPlan.acknowledgedEn ? ` (${followUpPlan.acknowledgedEn})` : ""} while noting the gap around ${negLabels}. ${reverseQuestionAck.clauseEn}To help ${input.hostDisplayName} evaluate accurately: ${followUpPlan.formattedRemainingEn}`
      : `谢谢您的坦诚介绍，${input.applicantDisplayName}！已记下您在 ${hitPositiveTokens.slice(0, 2).join("、")} 方面的情况${followUpPlan.acknowledgedZh ? `（${followUpPlan.acknowledgedZh}）` : ""}，同时留意到目前暂未涉及 ${negLabels}。${reverseQuestionAck.clauseZh}为了帮「${input.hostDisplayName}」更准确地评估，还想顺便确认一下：${followUpPlan.formattedRemainingZh}`;
    const replyText = appendFaqSupplement(replyBody, faqHits);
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
      `太好了，${input.applicantDisplayName}！您的经验非常对口——有${applicantBulkHits.slice(0, 3).join("、")}的实战功底${hasAvailability ? "，时间安排也很明确" : ""}，和「${input.hostDisplayName}」这边要找的食堂大锅饭主厨非常契合！${reverseQuestionAck.clauseZh}我已经把您的关键信息整理成推荐卡片第一时间发给「${input.hostDisplayName}」本人了，他看到后会尽快直接进来和您聊试菜和待遇细节，请稍等片刻～`,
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

  // Check if a hard numeric threshold (e.g. budget >= 1 万元) is still completely unmentioned while an explicit question asks for it
  const hasUnverifiedAskedMoneyThreshold =
    numericThresholds.some(
      (r) => r.family === "money_cny" || r.family === "money_usd",
    ) &&
    !applicantNumbers.some(
      (m) => m.family === "money_cny" || m.family === "money_usd",
    ) &&
    followUpPlan.unansweredItems.some((q) =>
      /(?:预算|报价|费用|价格|金额|\bbudget\b|\bprice\b|\bcost\b)/iu.test(q),
    );

  // Format USD->CNY conversion badge when visitor stated USD against a CNY threshold (or in general)
  const usdMention = applicantNumbers.find(
    (m) => m.family === "money_usd" && m.normalizedValue > 0,
  );
  const usdConversionHighlight =
    usdMention !== undefined
      ? `外币预算折算：${usdMention.rawLabel}（按 1 USD = 7.1 CNY 约合 ¥${String(Math.round(usdMention.normalizedValue * USD_TO_CNY_RATE))} 元）`
      : null;

  // 4. Positive matching evaluation:
  //    (a) Applicant passes all hard rules & provides >= 2 inquiry slots -> `matched` (`score >= 88`)!
  //    (b) Or single-question / profile inquiry with strong domain token + concrete details when no multi-slot checklist remains open.
  const hasConcreteDetails =
    /(?:\$\s*\d[\d,.]*|\bUSD\s*\d[\d,.]*|(?:\d+|[一二两三四五六七八九十]+)\s*(?:家|年|人|万|万元|w|W|千|千元|k|K|美元|美金|USD|元|块|RMB|件|天|周|个月|小时)|\bin\s+\d+\s*(?:weeks?|days?|months?)\b|下个?月\s*\d{1,2}\s*[号日]|\d+\s*周内)/iu.test(
      allApplicantText,
    ) ||
    /(?:合作|预算|项目|档期|时间|方案|需求|报价|供货|试菜|上岗|预约|约个时间|聊聊|对接|\bbudget\b|\blaunch\b|\bredesign\b|\btimeline\b|\bguidelines\b|\bfigma\b|\bproject\b)/iu.test(
      allApplicantText,
    );

  const meetsTwoSlotCompletion =
    !criteriaNeedsBulkCanteen &&
    !hasUnverifiedAskedMoneyThreshold &&
    slots.filledCount >= 2;

  const hasOpenMultiQuestionChecklist =
    followUpPlan.totalExplicitCount >= 2 &&
    followUpPlan.unansweredItems.length >= 1 &&
    slots.filledCount < 2;

  if (
    meetsTwoSlotCompletion ||
    (!hasOpenMultiQuestionChecklist &&
      !hasUnverifiedAskedMoneyThreshold &&
      (hitPositiveTokens.length >= 2 ||
        (hitPositiveTokens.length >= 1 &&
          hasConcreteDetails &&
          allApplicantText.length >= 16) ||
        (input.sourceKind === "profile" &&
          hasConcreteDetails &&
          allApplicantText.length >= 18)))
  ) {
    const baseScore = meetsTwoSlotCompletion
      ? 88 +
        (slots.filledCount >= 3 ? 4 : 0) +
        Math.min(4, hitPositiveTokens.length * 2)
      : 80 +
        Math.min(8, hitPositiveTokens.length * 3) +
        (hasConcreteDetails ? 4 : 0);
    const score = Math.min(96, Math.max(meetsTwoSlotCompletion ? 88 : 80, baseScore));
    const rawSummary = summarizeApplicantText(allApplicantText);
    const summary =
      isEnglishVisitor && usdMention
        ? `${rawSummary} (~¥${String(Math.round(usdMention.normalizedValue * USD_TO_CNY_RATE))} CNY)`
        : rawSummary;

    const matchedKeyDetails =
      [
        slots.budgetScale.filled ? slots.budgetScale.labelZh : "",
        slots.timeline.filled ? slots.timeline.labelZh : "",
        slots.contextSpec.filled ? slots.contextSpec.labelZh : "",
      ]
        .filter((s) => s.length > 0)
        .join(" · ") ||
      hitPositiveTokens.slice(0, 4).join("、") ||
      "意向明确且信息完整";

    const reason = isEnglishVisitor
      ? `英文访客需求要素完整（${matchedKeyDetails}${usdConversionHighlight ? `；${usdConversionHighlight}` : ""}），符合「${input.criteriaSummary || input.title}」要求，推荐主理人直接接手 · Strong match across key inquiry slots; recommended for direct host takeover.`
      : input.sourceKind === "profile"
        ? `对方来意清晰、合作意向具体且无广告推销风险（${matchedKeyDetails}），符合迎宾初筛要求，推荐「${input.hostDisplayName}」本人接手直接聊。`
        : `对方情况与「${input.criteriaSummary || input.title}」高度契合（已确认要素：${matchedKeyDetails}），推荐主理人直接接手沟通。`;

    const replyBody = isEnglishVisitor
      ? `Thanks so much for sharing those clear details, ${input.applicantDisplayName}! I've noted your key scope (${followUpPlan.acknowledgedEn || matchedKeyDetails}), which aligns very well with ${input.hostDisplayName}'s requirements for "${cleanContextTitle || input.title}". ${reverseQuestionAck.clauseEn}I've forwarded a highlighted summary card directly to ${input.hostDisplayName} — they'll jump into this chat shortly to follow up with you!`
      : `非常感谢您的详细介绍，${input.applicantDisplayName}！已收到您同步的关键信息（${followUpPlan.acknowledgedZh || matchedKeyDetails}），和「${input.hostDisplayName}」这边关于「${cleanContextTitle || input.title}」的需求非常契合。${reverseQuestionAck.clauseZh}我已经把重点整理成摘要推荐给「${input.hostDisplayName}」本人了，主理人看到后会第一时间直接接手和您沟通细节，请稍候～`;
    const replyText = appendFaqSupplement(replyBody, faqHits);

    const extraHighlightTags: string[] = [];
    if (usdConversionHighlight) {
      extraHighlightTags.push(usdConversionHighlight);
    }
    if (hitPositiveTokens.length > 0) {
      extraHighlightTags.push(
        `匹配要点：${hitPositiveTokens.slice(0, 4).join(" / ")}`,
      );
    } else if (meetsTwoSlotCompletion) {
      extraHighlightTags.push(
        `要素齐全：已确认 ${String(slots.filledCount)} 项核心对接信息`,
      );
    }

    return Object.freeze({
      replyText,
      evalData: Object.freeze({
        status: "matched",
        score,
        applicant_summary: summary,
        reason_summary: reason,
        highlights: extractHighlightsFromApplicantText(
          allApplicantText,
          extraHighlightTags,
        ),
      }),
    });
  }

  // 5. Partial / borderline match — acknowledge what visitor ALREADY answered and ONLY ask remaining unanswered question(s)!
  if (
    slots.filledCount >= 1 ||
    hitPositiveTokens.length >= 1 ||
    allApplicantText.length >= 14
  ) {
    const summary = summarizeApplicantText(allApplicantText);
    const ackClauseZh =
      followUpPlan.acknowledgedZh.length > 0
        ? `已记下您提到的${followUpPlan.acknowledgedZh}。`
        : "已经初步了解您的情况了。";
    const ackClauseEn =
      followUpPlan.acknowledgedEn.length > 0
        ? `I've noted ${followUpPlan.acknowledgedEn}. `
        : "Thanks for sharing the initial context. ";
    const reason = isEnglishVisitor
      ? `英文访客已提供部分意向信息（${followUpPlan.acknowledgedZh || "初步诉求"}），助理已确认已答内容并仅追问剩余未答问题 · Partial details received; following up only on remaining open question(s).`
      : `对方已提供部分关键信息${followUpPlan.acknowledgedZh ? `（${followUpPlan.acknowledgedZh}）` : ""}，助理已回应确认并仅针对剩余未答事项继续礼貌核实。`;
    const replyBody = isEnglishVisitor
      ? `Thanks for the details, ${input.applicantDisplayName}! ${ackClauseEn}${reverseQuestionAck.clauseEn}To help align smoothly with ${input.hostDisplayName} on "${cleanContextTitle || input.title}", could you also share: ${followUpPlan.formattedRemainingEn}`
      : `谢谢您的分享，${input.applicantDisplayName}！${ackClauseZh}${reverseQuestionAck.clauseZh}为了帮您和「${input.hostDisplayName}」更高效地推进「${cleanContextTitle || input.title}」，还想顺便确认一下：${followUpPlan.formattedRemainingZh}`;
    const replyText = appendFaqSupplement(replyBody, faqHits);
    return Object.freeze({
      replyText,
      evalData: Object.freeze({
        status: "borderline",
        score: slots.filledCount >= 1 ? 68 : 62,
        applicant_summary: summary,
        reason_summary: reason,
        highlights: extractHighlightsFromApplicantText(allApplicantText, [
          ...(usdConversionHighlight ? [usdConversionHighlight] : []),
          "已记录已答信息，待补充剩余确认项",
        ]),
      }),
    });
  }

  // 6. Still collecting — acknowledge any answered detail and ONLY ask remaining unanswered question(s)
  const summary = summarizeApplicantText(allApplicantText);
  const collectingAckZh =
    followUpPlan.acknowledgedZh.length > 0
      ? reverseQuestionAck.clauseZh.length > 0
        ? `已收到您提到的${followUpPlan.acknowledgedZh}。`
        : `已收到您提到的${followUpPlan.acknowledgedZh}，`
      : "";
  const collectingReplyBody = isEnglishVisitor
    ? `Got it, ${input.applicantDisplayName}! ${followUpPlan.acknowledgedEn ? `I've noted ${followUpPlan.acknowledgedEn}. ` : ""}${reverseQuestionAck.clauseEn}Regarding "${cleanContextTitle || input.title}", could you share a bit more so I can connect you with ${input.hostDisplayName}: ${followUpPlan.formattedRemainingEn}`
    : `收到啦，${input.applicantDisplayName}！${collectingAckZh}${reverseQuestionAck.clauseZh}关于「${cleanContextTitle || input.title}」，为了更快帮您对接到「${input.hostDisplayName}」，方便再补充说明一下吗：${followUpPlan.formattedRemainingZh}`;
  return Object.freeze({
    replyText: appendFaqSupplement(collectingReplyBody, faqHits),
    evalData: Object.freeze({
      status: "collecting",
      score: 45,
      applicant_summary: summary,
      reason_summary: isEnglishVisitor
        ? "英文访客回复较简短，助理已用自然英文引导补充剩余问题 · Brief reply; following up on open questions."
        : "对方回复较简短，助理已进一步礼貌引导补充未答信息。",
      highlights: extractHighlightsFromApplicantText(allApplicantText, []),
    }),
  });
}
