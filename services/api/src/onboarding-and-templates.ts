import type {
  PlatformMessageAttachment,
  PublicActorView,
  SlashCommandSpec,
  SocialPostCategory,
} from "./platform-store.js";

export type BotScenarioTemplateId =
  | "tpl_hiring_screen"
  | "tpl_rental_idle"
  | "tpl_biz_gatekeeper"
  | "tpl_event_buddy"
  | "tpl_group_secretary"
  | "tpl_daily_helper";

export type OnboardingActionKind =
  | "try_mismatch_demo"
  | "try_match_demo"
  | "reset_progress";

export interface BotScenarioTemplateView {
  readonly template_id: BotScenarioTemplateId;
  readonly title: string;
  readonly subtitle: string;
  readonly category: SocialPostCategory;
  readonly avatar_emoji: string;
  readonly avatar_hue: number;
  readonly default_name_suffix: string;
  readonly default_role_title: string;
  readonly sample_ask_questions: string;
  readonly sample_reject_rules: string;
  readonly sample_welcome: string;
}

export const BOT_SCENARIO_TEMPLATES: readonly BotScenarioTemplateView[] =
  Object.freeze([
    Object.freeze({
      template_id: "tpl_hiring_screen",
      title: "🍲 招聘找人初筛官",
      subtitle:
        "帮工厂、门店或团队先聊应聘者，听懂工种与场景差异（例如精准区分食堂大锅菜主厨与产妇月子餐厨师），把真正对口的人选推荐给您本人直接聊。",
      category: "hiring",
      avatar_emoji: "🍲",
      avatar_hue: 24,
      default_name_suffix: "招工初筛助理",
      default_role_title: "招聘找人智能初筛助理",
      sample_ask_questions:
        "请问您之前主要做过什么类型和规模的岗位？最快哪天方便来试工或面谈？",
      sample_reject_rules:
        "工种方向明显不对口（例如仅做过产妇月子餐/西点烘焙应聘食堂大锅菜，或纯学徒零经验）",
      sample_welcome:
        "👋 您好！我是招工初筛小助理，先和您简单了解几句工作经历和时间安排，对口就马上请老板本人直接和您聊细节～",
    }),
    Object.freeze({
      template_id: "tpl_rental_idle",
      title: "🏠 租房与闲置接待员",
      subtitle:
        "帮房东或卖家先礼貌确认起租时间、入住人数、养宠情况或诚意预算，自动礼貌挡掉二房东、中介和恶意压价。",
      category: "marketplace",
      avatar_emoji: "🏠",
      avatar_hue: 162,
      default_name_suffix: "租房闲置小管家",
      default_role_title: "租房与闲置转手接待助理",
      sample_ask_questions:
        "请问您计划几号起租、几位入住、是否养宠物？或者您看中哪件闲置、方便自提吗？",
      sample_reject_rules:
        "中介、二房东转租、职业二手贩子恶意砍价或群发广告",
      sample_welcome:
        "👋 您好！欢迎来看房/看物，先简单告诉我您的时间与基本需求，合适我马上转给房东/物主本人约看～",
    }),
    Object.freeze({
      template_id: "tpl_biz_gatekeeper",
      title: "🤝 商务与客户把关人",
      subtitle:
        "帮手艺人、摄影师、店主或自由职业者先问清合作事项、档期与大致预算，礼貌回绝推销广告，不打扰您专注干活。",
      category: "service",
      avatar_emoji: "🤝",
      avatar_hue: 215,
      default_name_suffix: "商务把关助理",
      default_role_title: "商务咨询与客户接待助理",
      sample_ask_questions:
        "您好！麻烦简单说下您的合作事项、期望时间/档期以及大致预算范围？",
      sample_reject_rules:
        "群发广告、推销推广、卖课引流、贷款办卡等与合作无关的打扰信息",
      sample_welcome:
        "👋 您好！我是主人的商务把关小助理，先帮您登记一下需求、档期和预算，确认合适后主人会马上亲自回复您～",
    }),
    Object.freeze({
      template_id: "tpl_event_buddy",
      title: "⛺ 组局找搭子管家",
      subtitle:
        "徒步、打球、露营、拼车或周末聚会报名登记，提前确认时间、体能装备与集合地点，把靠谱搭子拉到一起。",
      category: "event",
      avatar_emoji: "⛺",
      avatar_hue: 138,
      default_name_suffix: "组局找搭子管家",
      default_role_title: "活动报名与找搭子登记助理",
      sample_ask_questions:
        "请问您这周六日时间确定能来吗？之前有过类似徒步/运动经验吗？需要拼车吗？",
      sample_reject_rules:
        "时间完全冲突、临时鸽子、纯广告拉群或明显不符合活动安全要求",
      sample_welcome:
        "👋 嗨！欢迎来组局，先简单登记下您的时间和基本情况，确认合适马上拉您和发起人直接聊集合细节～",
    }),
    Object.freeze({
      template_id: "tpl_group_secretary",
      title: "📣 社群迎新小秘书",
      subtitle:
        "在群里热情欢迎新朋友、解答大家常问的群规与活动安排，还能帮大家把长聊天整理成简明要点。",
      category: "general",
      avatar_emoji: "📣",
      avatar_hue: 282,
      default_name_suffix: "社群迎新小秘书",
      default_role_title: "社群接待与讨论整理助理",
      sample_ask_questions:
        "欢迎进群！方便简单介绍下您的称呼和最近最关心的话题吗？",
      sample_reject_rules: "违规刷屏广告、恶意拉人或与本群主题无关的垃圾信息",
      sample_welcome:
        "👋 欢迎来到大家庭！我是社群迎新小秘书，有什么问题或想找人帮忙随时喊我，大家一起聊得更开心～",
    }),
    Object.freeze({
      template_id: "tpl_daily_helper",
      title: "💡 贴心日常百事通",
      subtitle:
        "随时帮您写招工启事、润色出租/二手文案、列采购和出行清单、出点子想办法，像身边靠谱的老朋友一样省心。",
      category: "general",
      avatar_emoji: "💡",
      avatar_hue: 42,
      default_name_suffix: "贴心日常小助手",
      default_role_title: "日常文案与生活策划助理",
      sample_ask_questions:
        "您今天想让我帮您写点什么、整理清单还是出出主意？直接用大白话告诉我就行～",
      sample_reject_rules: "违法违规或伤害他人的不当内容",
      sample_welcome:
        "👋 您好呀！我是您的贴心日常百事通，写招工帖、润色文案、列清单、想点子都可以直接交给我～",
    }),
  ]);

export function getBotScenarioTemplateById(
  templateId: string | null | undefined,
): BotScenarioTemplateView | null {
  const cleaned = templateId?.trim() ?? "";
  if (cleaned.length === 0) {
    return null;
  }
  return (
    BOT_SCENARIO_TEMPLATES.find((tpl) => tpl.template_id === cleaned) ?? null
  );
}

export interface SynthesizedBotProfile {
  readonly bio: string;
  readonly roleTitle: string;
  readonly avatarEmoji: string;
  readonly avatarHue: number;
  readonly systemPrompt: string;
  readonly askQuestions: string;
  readonly rejectRules: string;
  readonly slashCommands: readonly SlashCommandSpec[];
}

export function synthesizePlainLanguageBotProfile(params: {
  readonly displayName: string;
  readonly templateId?: string | null;
  readonly askQuestions?: string;
  readonly rejectRules?: string;
  readonly bio?: string;
  readonly roleTitle?: string;
  readonly systemPrompt?: string;
  readonly avatarEmoji?: string;
  readonly avatarHue?: number;
  readonly slashCommands?: readonly SlashCommandSpec[];
}): SynthesizedBotProfile {
  const tpl = getBotScenarioTemplateById(params.templateId);
  const askQuestions = (
    params.askQuestions?.trim() ||
    tpl?.sample_ask_questions ||
    ""
  ).slice(0, 600);
  const rejectRules = (
    params.rejectRules?.trim() ||
    tpl?.sample_reject_rules ||
    ""
  ).slice(0, 600);

  const roleTitle = (
    params.roleTitle?.trim() ||
    tpl?.default_role_title ||
    "个人专属智能初筛助理"
  ).slice(0, 80);

  const bioParts: string[] = [];
  if (params.bio && params.bio.trim().length > 0) {
    bioParts.push(params.bio.trim());
  } else if (tpl) {
    bioParts.push(tpl.subtitle);
  } else {
    bioParts.push(
      `我是「${params.displayName}」，帮主人先礼貌了解来意并筛选真正对口的沟通对象。`,
    );
  }
  const bio = bioParts.join(" ").slice(0, 280);

  const avatarEmoji =
    params.avatarEmoji && params.avatarEmoji.trim().length > 0
      ? params.avatarEmoji.trim().slice(0, 8)
      : (tpl?.avatar_emoji ?? "🤝");

  const avatarHue =
    typeof params.avatarHue === "number" && Number.isFinite(params.avatarHue)
      ? Math.abs(Math.round(params.avatarHue)) % 360
      : (tpl?.avatar_hue ?? 195);

  const customSystemPrompt = params.systemPrompt?.trim() ?? "";
  const systemPrompt =
    customSystemPrompt.length > 0
      ? customSystemPrompt.slice(0, 2000)
      : [
          `你是「${params.displayName}」，职责：${roleTitle}。`,
          tpl ? `适用场景：${tpl.title}——${tpl.subtitle}` : "",
          askQuestions.length > 0
            ? `【优先帮主人确认的问题】${askQuestions}`
            : "",
          rejectRules.length > 0
            ? `【遇到以下情况请礼貌婉拒、避免耽误双方时间】${rejectRules}`
            : "",
          "请始终使用温暖、礼貌、接地气的大白话中文沟通，尊重每一位来访者，避免生硬的专业黑话；确认高度合适后及时整理重点推荐给主人本人直接接手。",
        ]
          .filter((line) => line.length > 0)
          .join("\n")
          .slice(0, 2000);

  const slashCommands: readonly SlashCommandSpec[] =
    params.slashCommands && params.slashCommands.length > 0
      ? params.slashCommands
      : tpl
        ? Object.freeze([
            { cmd: "/help", desc: "看看这位助理能帮您做什么" },
            { cmd: "/status", desc: "查看当前助理是否在线就绪" },
          ])
        : Object.freeze([
            { cmd: "/task", desc: "执行受控分析或生成代码/文档产物" },
            { cmd: "/summarize", desc: "提炼核心结论与行动项" },
            { cmd: "/review", desc: "审查方案风险与改进建议" },
          ]);

  return Object.freeze({
    bio,
    roleTitle,
    avatarEmoji,
    avatarHue,
    systemPrompt,
    askQuestions,
    rejectRules,
    slashCommands,
  });
}

// ─── Natural-Language Conversational Bot Creation Slot Extractor ─────────────

export interface ParsedConversationalBotIntent {
  readonly isCreateIntent: true;
  readonly displayName: string;
  readonly templateId: BotScenarioTemplateId;
  readonly askQuestions: string;
  readonly rejectRules: string;
  readonly goalSummary: string;
}

const CREATE_ACTION_REGEX =
  /(?:帮我|给我|我想|我要|请|来|能不能|可以)?\s*(?:创建|建一个|建个|新建|领养|领一个|做个|做一个|弄个|搞个|生成|配置|配一个|想要一个|要一个)/i;

const ASSISTANT_NOUN_REGEX =
  /(?:助理|助手|机器人|初筛官?|管家|秘书|接待员?|把关人?|帮手|\bbot\b)/i;

const PURE_HOW_TO_QUESTION_REGEX =
  /^(?:请问)?(?:怎么|如何|怎样|在哪|哪里|能不能教我|介绍一下)(?:才能|可以)?(?:创建|领养|使用|建|玩转|用)/;

function detectTemplateFromText(text: string): BotScenarioTemplateId {
  if (
    /(?:招聘|招工|招人|招一个|招个|厨师|大锅饭|大锅菜|食堂|主厨|简历|应聘|面试|岗位|兼职|店员|保姆|阿姨|工人|司机|师傅)/.test(
      text,
    )
  ) {
    return "tpl_hiring_screen";
  }
  if (/(?:租房|出租|合租|房东|二手|闲置|出物|卖车|卖房|转租|买家|卖家)/.test(text)) {
    return "tpl_rental_idle";
  }
  if (
    /(?:商务|客户|合作|摄影|跟拍|婚礼|把关|推销|广告|预算|档期|设计|接单|装修|店主|咨询)/.test(
      text,
    )
  ) {
    return "tpl_biz_gatekeeper";
  }
  if (
    /(?:组局|搭子|徒步|露营|爬山|打球|拼车|活动|报名|聚会|约饭|桌游|骑行)/.test(
      text,
    )
  ) {
    return "tpl_event_buddy";
  }
  if (/(?:社群|迎新|群规|群秘书|群聊管理|群助理|进群)/.test(text)) {
    return "tpl_group_secretary";
  }
  if (/初筛|筛选/.test(text)) {
    return /招/.test(text) ? "tpl_hiring_screen" : "tpl_biz_gatekeeper";
  }
  return "tpl_daily_helper";
}

function extractRequestedBotName(
  text: string,
  ownerDisplayName: string,
  template: BotScenarioTemplateView,
): string {
  const namePatterns = [
    /(?:叫作?|名字(?:叫|是|为)?|命名为|取名叫?|就叫)\s*[「『“"《]?([^，,。；;！!？?\n」』”"》]{2,24})[」』”"》]?/,
    /[「『“"]([^「『“"」』”"，,。；;\n]{2,20}(?:助理|助手|帮手|管家|秘书|官|员))[」』”"]/,
  ];
  for (const regex of namePatterns) {
    const match = regex.exec(text);
    if (match?.[1]) {
      const cleaned = match[1]
        .trim()
        .replace(/(?:吧|好了|就行|就可以了|怎么样|哈|哦|呀)$/, "")
        .trim();
      if (cleaned.length >= 2) {
        return cleaned.slice(0, 32);
      }
    }
  }

  const shortOwner = ownerDisplayName
    .replace(/（[^）]*）|\([^)]*\)/g, "")
    .trim()
    .slice(0, 10);
  return `${shortOwner || "我"}的${template.default_name_suffix}`.slice(0, 32);
}

function extractRejectRulesFromNaturalText(
  clauses: readonly string[],
  template: BotScenarioTemplateView,
): string {
  const rejectClauses: string[] = [];
  for (const clause of clauses) {
    if (
      /(?:不要|不招|不收|不接|拒绝|婉拒|排除|屏蔽|挡掉|不合适|别找|不要找|不考虑|方向不符|回绝|谢绝)/.test(
        clause,
      )
    ) {
      const cleaned = clause
        .replace(/^(?:然后|另外|还有|并且|而且|如果|要是|凡是)/, "")
        .trim();
      if (cleaned.length >= 2 && !rejectClauses.includes(cleaned)) {
        rejectClauses.push(cleaned);
      }
    }
  }
  if (rejectClauses.length > 0) {
    return rejectClauses.join("；").slice(0, 400);
  }
  return template.sample_reject_rules;
}

function extractAskQuestionsFromNaturalText(
  clauses: readonly string[],
  template: BotScenarioTemplateView,
): string {
  const askClauses: string[] = [];
  for (const clause of clauses) {
    if (
      /(?:问清|问一下|先问|确认一下|帮我问|了解清楚|打听|询问|问对方|问好|先确认|核实|问清楚)/.test(
        clause,
      )
    ) {
      const cleaned = clause
        .replace(
          /^(?:然后|另外|还有|并且|而且|帮我|先|帮忙|请|麻烦)*(?:问清楚?|问一下|先问|确认一下|了解清楚|打听一下?|询问|问对方|问好|先确认|核实一下?)/,
          "",
        )
        .replace(/^[：:\s]+/, "")
        .trim();
      const candidate = cleaned.length >= 2 ? cleaned : clause.trim();
      if (candidate.length >= 2 && !askClauses.includes(candidate)) {
        askClauses.push(candidate);
      }
    }
  }
  if (askClauses.length > 0) {
    const joined = askClauses.join("；").slice(0, 400);
    return /[？?]$/.test(joined) ? joined : `${joined}？`;
  }
  return template.sample_ask_questions;
}

function extractGoalSummaryFromNaturalText(
  text: string,
  template: BotScenarioTemplateView,
): string {
  const ofMatch =
    /(?:创建|建一个|建个|新建|领养|做个|做一个|搞个|要一个)\s*([^，,。；;！!？?\n]{2,30}?)的\s*(?:初筛)?(?:助理|助手|机器人|管家|秘书|接待|把关|帮手)/.exec(
      text,
    );
  if (ofMatch?.[1]) {
    const core = ofMatch[1].trim();
    if (core.length >= 2) {
      return `专职协助「${core}」的对话初筛、提问核实与精准对接。`;
    }
  }
  return template.subtitle;
}

/**
 * Parses a plain-language message sent to `@guide` and determines whether the user
 * wants to create/adopt a real assistant Bot on the spot, extracting clean slots.
 */
export function parseNaturalLanguageBotRequest(
  rawText: string,
  ownerDisplayName: string,
): ParsedConversationalBotIntent | null {
  const text = rawText.trim();
  if (text.length < 4) {
    return null;
  }

  const hasNameDirective =
    /(?:叫作?|名字(?:叫|是|为)?|命名为|取名叫?|就叫)\s*[^，,。；;！!？?\n]{2,}/.test(
      text,
    );
  if (PURE_HOW_TO_QUESTION_REGEX.test(text) && !hasNameDirective) {
    return null;
  }

  const hasCreateAction = CREATE_ACTION_REGEX.test(text);
  const hasAssistantNoun = ASSISTANT_NOUN_REGEX.test(text);
  const hasExplicitRequestPattern =
    /(?:帮我|给我)(?:建|创|做|弄|搞|配|领养)/.test(text) &&
    (hasAssistantNoun || hasNameDirective);

  if (!(hasCreateAction && hasAssistantNoun) && !hasExplicitRequestPattern) {
    return null;
  }

  const templateId = detectTemplateFromText(text);
  const template =
    getBotScenarioTemplateById(templateId) ??
    (BOT_SCENARIO_TEMPLATES[0] as BotScenarioTemplateView);
  const clauses = text
    .split(/[，,。；;！!\n]+/)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);

  const displayName = extractRequestedBotName(text, ownerDisplayName, template);
  const rejectRules = extractRejectRulesFromNaturalText(clauses, template);
  const askQuestions = extractAskQuestionsFromNaturalText(clauses, template);
  const goalSummary = extractGoalSummaryFromNaturalText(text, template);

  return Object.freeze({
    isCreateIntent: true,
    displayName,
    templateId,
    askQuestions,
    rejectRules,
    goalSummary,
  });
}

// ─── `@guide` Onboarding Messages, Demo Sandbox & Bot Card Attachments ───────

export function buildGuideWelcomeMessage(userDisplayName: string): string {
  return [
    `👋 你好呀，**${userDisplayName}**！欢迎来到 BotCamp，我是你的新手向导 **小营**。`,
    "",
    "在这里，**真人是主角，AI 助理帮你挡掉不合适的寒暄、把真正对口的人推到你面前**：",
    "1️⃣ **先体验 10 秒互动试演**：点上方按钮，亲自扮演「月子餐厨师」和「10年大锅菜主厨」去应聘老张的 200 人食堂，看看 AI 怎么听懂行话与场景差异；",
    "2️⃣ **10 秒领养你的第一位助理**：不用懂任何技术词！你可以直接对我说一句大白话，比如：*「帮我建一个招工厂大锅饭厨师的初筛助理，叫宏达招工小帮手，月子餐和纯学徒不要，问清最快哪天能来试菜」*，我当场帮你建好；",
    "3️⃣ **发一条带 AI 初筛的需求动态（或开启主页迎宾）**：之后对口人选一出现，点一下「🤝 本人一键接手」，助理马上安静退后，由你们两位真人直接聊！",
  ].join("\n");
}

export function buildGuideDemoMessages(
  action: "try_mismatch_demo" | "try_match_demo",
  userDisplayName: string,
): {
  readonly simulatedUserBody: string;
  readonly guideReplyBody: string;
} {
  if (action === "try_mismatch_demo") {
    return Object.freeze({
      simulatedUserBody:
        "👩‍🍳【互动试演】假设老张发帖招“200人电子厂食堂大锅饭快炒主厨”，我来应聘：“你好，我做了6年高端产妇月子餐和催乳营养汤，想应聘厨师岗位！”",
      guideReplyBody: [
        "🎯 **AI 语义初筛实况演示（不匹配礼貌拦截）**",
        "",
        "传统关键词搜索看到“厨师”就会把两位硬撮合到一起，浪费彼此半小时；而在 BotCamp 里，老张的 AI 助理一听就懂其中本质差别：",
        "",
        "> **💬 助理礼貌回复应聘者**：",
        "> *「非常感谢您联系我们！看得出您在产妇月子餐与精细营养调理方面非常专业。不过老张这次急招的是 200 人电子厂食堂大锅饭快炒主厨，侧重百人级高强度批量出餐，和月子餐一对一调理场景差异较大，就不耽误您宝贵时间啦，祝您早日找到更称心的机会！」*",
        "",
        "**📋 同时推送给招工者老张的初筛结论卡**：",
        "- **结论**：❌ 方向不符（匹配度 **22 分**）",
        "- **判断依据**：应聘者擅长一对一产妇月子餐精细调理，与岗位所需的 200 人工业食堂大锅快炒场景不匹配，已礼貌说明并自动归档，**零打扰老张**！",
        "",
        `✨ **太棒了 ${userDisplayName}，第 1 步体验已完成！** 下一步可以直接点「👨‍🍳 试试 10 年大锅菜主厨应聘」，或者直接发一句话让我帮你领养属于你的第一位助理～`,
      ].join("\n"),
    });
  }

  return Object.freeze({
    simulatedUserBody:
      "👨‍🍳【互动试演】我来应聘：“我在千人厂食堂干了10年大锅菜主厨，颠大勺快炒出餐稳，后天就能来试菜！”",
    guideReplyBody: [
      "🎉 **AI 语义初筛实况演示（高匹配推荐 + 真人一键接手）**",
      "",
      "> **💬 助理热情回复王师傅**：",
      "> *「太好了师傅！您有 10 年千人厂大锅菜主厨和颠大勺快炒经验，后天就能来试菜，非常符合老张的要求！我已经把您的亮点摘要第一时间发给老张本人，他马上就亲自过来和您聊试菜和待遇～」*",
      "",
      "**📋 推送到老张「对接中心」的初筛结论卡**：",
      "- **结论**：✅ 高度匹配 · 推荐本人接手（匹配度 **95 分**）",
      "- **候选人亮点**：10 年千人厂大锅菜主厨 · 擅长颠大勺快炒 · 后天可到厂试菜",
      "- **下一步**：老张点一下 **「🤝 本人一键接手」**，AI 助理立即安静退居幕后不再插话，两位真人无缝直接敲定试菜时间！",
      "",
      `✨ **${userDisplayName}，第 1 步互动试演已通关！** 现在你可以直接对我说一句大白话（比如*「帮我建一个招工厂大锅饭厨师的初筛助理，叫宏达招工小帮手…」*），10 秒拥有你自己的第一位助理！`,
    ].join("\n"),
  });
}

export function buildBotCardAttachment(
  bot: PublicActorView,
): PlatformMessageAttachment {
  return Object.freeze({
    kind: "bot_card",
    title: `${bot.avatar_emoji} ${bot.display_name}`,
    content: [
      bot.role_title || "专属智能初筛助理",
      bot.bot_ask_questions ? `必问：${bot.bot_ask_questions}` : "",
      bot.bot_reject_rules ? `排除：${bot.bot_reject_rules}` : "",
    ]
      .filter((s) => s.length > 0)
      .join("\n"),
    bot_handle: bot.handle,
    bot_display_name: bot.display_name,
    bot_avatar_emoji: bot.avatar_emoji,
    bot_role_title: bot.role_title,
    ...(bot.bot_template_id ? { bot_template_id: bot.bot_template_id } : {}),
    ...(bot.bot_ask_questions
      ? { bot_ask_questions: bot.bot_ask_questions }
      : {}),
    ...(bot.bot_reject_rules ? { bot_reject_rules: bot.bot_reject_rules } : {}),
  });
}

export function buildGuideBotCreatedReply(
  bot: PublicActorView,
  template: BotScenarioTemplateView,
): string {
  return [
    `🎉 **搞定啦！我已经为你创建好了专属助理「${bot.avatar_emoji} ${bot.display_name}」**`,
    "",
    `- **适用场景**：${template.title}`,
    `- **帮您先问**：${bot.bot_ask_questions || template.sample_ask_questions}`,
    `- **帮您拦截**：${bot.bot_reject_rules || template.sample_reject_rules}`,
    "",
    "✅ 你的新手第 2 步「领养首个助理」已自动完成！现在你可以：",
    "1. 直接点下方助理名片里的 **「💬 去试聊」**，先跟它聊两句试试手感；",
    "2. 或去 **发现广场** 发一条需求动态，开启「AI 先帮我初筛」并选上它，有对口人选就会自动推送给你本人一键接手！",
  ].join("\n");
}

export function buildGuideGeneralHelpReply(params: {
  readonly userMessage: string;
  readonly userDisplayName: string;
  readonly step1Done: boolean;
  readonly step2Done: boolean;
  readonly step3Done: boolean;
}): string {
  const msg = params.userMessage.trim();
  if (/发帖|需求|广场|找人|招聘|出租/.test(msg)) {
    return [
      `📌 **在发现广场发一条「带 AI 初筛」的需求帖超简单（只要 3 步）**：`,
      "1. 点击左侧 **「发现广场」** → 点右上角发布需求；",
      "2. 写清楚你要找什么人或什么合作，打开 **「开启 AI 助理先帮我初筛」**，填一句必问问题和不合适的情况；",
      "3. 有人点「咨询/应聘」时，助理会自动先聊 1~2 句，不合适的礼貌回绝，高度匹配的生成结论卡推送到你的 **「对接中心」**，你点一下「🤝 本人一键接手」就能直接聊！",
    ].join("\n");
  }

  if (/怎么用|玩法|功能|介绍|帮助|新手|上手/.test(msg)) {
    return [
      `🧭 **${params.userDisplayName}，用大白话讲 30 秒就能上手 BotCamp**：`,
      "- **别人来找你时，AI 先礼貌把关**：比如招工厂大锅饭厨师时，自动礼貌劝退只做月子餐的厨师，把 10 年大锅菜主厨整理成推荐卡推给你；",
      "- **你点一下「本人接手」，助理马上安静退后**：核心沟通始终由真人直接聊，绝不抢话；",
      "- **一句话就能建专属助理**：你现在就可以直接回复我：*「帮我建一个招大锅饭厨师的初筛助理，叫招工小帮手，月子餐不要，问清哪天能试菜」*，我立刻帮你建好！",
    ].join("\n");
  }

  const nextHint = !params.step1Done
    ? "你可以先点上方的「👩‍🍳 试试月子餐厨师应聘」按钮，10 秒感受 AI 初筛有多懂行！"
    : !params.step2Done
      ? "你现在只需发一句话告诉我想要什么样的助理（例如*「帮我建一个租房接待助理，叫安心房东帮手，中介不要，问清几号入住」*），我当场帮你创建好！"
      : !params.step3Done
        ? "你已经拥有自己的助理啦！下一步去「发现广场」发一条带 AI 初筛的需求动态，或在个人主页开启「AI 迎宾初筛」就大功告成～"
        : "你已经完成全部 3 步新手体验啦！如果想再领养新场景的助理（招人、租房、商务把关、组局找搭子），随时直接说一句话让我帮你建～";

  return [
    `收到啦 ${params.userDisplayName}！我是小营，随时陪你玩转 BotCamp 😊`,
    "",
    nextHint,
  ].join("\n");
}

export function buildAdoptedBotFriendlyReply(params: {
  readonly bot: PublicActorView;
  readonly userMessage: string;
  readonly senderDisplayName: string;
}): string {
  const { bot, userMessage, senderDisplayName } = params;
  const msg = userMessage.trim();

  if (/你能做什么|你是谁|介绍一下|你好|您好|哈喽|hi|hello/i.test(msg)) {
    const lines = [
      `您好 ${senderDisplayName}！我是 **${bot.avatar_emoji} ${bot.display_name}**（${bot.role_title || "您的智能初筛助理"}）。`,
      bot.bio ? bot.bio : "",
      bot.bot_ask_questions
        ? `📌 我会优先帮您问清对方：**${bot.bot_ask_questions}**`
        : "",
      bot.bot_reject_rules
        ? `🛡️ 遇到以下情况我会礼貌婉拒：**${bot.bot_reject_rules}**`
        : "",
      "您可以直接把我挂到广场需求帖或个人主页迎宾里，也可以先在这里模拟对方发一句消息试试我的接待效果～",
    ].filter((l) => l.length > 0);
    return lines.join("\n");
  }

  if (bot.bot_ask_questions || bot.bot_reject_rules) {
    return [
      `收到您的消息啦，${senderDisplayName}！`,
      bot.bot_ask_questions
        ? `按照主人的嘱托，为了更高效帮您对接，想先和您确认一下：${bot.bot_ask_questions}`
        : "我已经记下您的说明，会第一时间整理成要点转达给主人！",
    ].join("\n\n");
  }

  return `收到啦 ${senderDisplayName}！我已经记下您说的「${msg.slice(0, 80)}」，随时告诉我接下来需要帮您整理、起草或对接什么内容～`;
}
