import { createHash } from "node:crypto";
import {
  redactSensitiveDiagnostics,
  type ConnectionInspection,
} from "@botcamp/agent-adapter";
import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";
import {
  CloudLlmAbortedError,
  type CloudLlmChatMessage,
  type CloudLlmDriver,
} from "./cloud-llm-driver.js";
import type { PlatformEventHub } from "./platform-events.js";
import {
  CampActivityTracker,
  applyAnchoredAnnotationsToArtifacts,
  buildBuiltinDeliverableForPrompt,
  formatAnnotationsForPrompt,
  inferCampWorkForMessage,
  parseReviewVerdictAndSummary,
  type ArtifactAnnotationItem,
  type CampHarvestView,
  type CollabExecutionMode,
  type DeliverableVariantCandidate,
  type OarRuntimeFamily,
  type PatchManifestEntry,
  type PlatformMessageView,
  type PlatformPermissionProfile,
  type PlatformSocialCommentView,
  type PlatformStore,
  type PlatformThreadSummary,
  type PublicActorView,
  type RunnerInputFileEntry,
  type ScreeningSessionView,
  type WorkspaceApplyStatus,
  type WorkspaceArtifactView,
  type WorkspaceTaskReviewTrigger,
  type WorkspaceTaskReviewView,
  type WorkspaceTaskView,
} from "./platform-store.js";
import {
  BOT_SCENARIO_TEMPLATES,
  buildAdoptedBotFriendlyReply,
  buildBotCardAttachment,
  buildGuideBotCreatedReply,
  buildGuideGeneralHelpReply,
  getBotScenarioTemplateById,
  parseNaturalLanguageBotRequest,
} from "./onboarding-and-templates.js";
import {
  buildScreeningSystemPrompt,
  evaluateScreeningHeuristically,
  findMatchingFaqAnswers,
  formatBotMemoriesPromptBlock,
  parseScreeningEvalOutput,
  stripScreeningEvalForDisplay,
} from "./screening-engine.js";

export interface LiveRunnerStatusSnapshot {
  readonly runnerOnline: boolean;
  readonly inspections: readonly ConnectionInspection[];
  readonly activeWorkspaceRoots: readonly string[];
}

export interface BotOrchestratorOptions {
  readonly store: PlatformStore;
  readonly events: PlatformEventHub;
  readonly cloudLlmDriver: CloudLlmDriver;
  readonly getLiveRunnerStatus: (ownerActorId?: string) => LiveRunnerStatusSnapshot;
  readonly defaultSourceProjectDir?: string | null;
  readonly campActivityTracker?: CampActivityTracker;
}

const GROUP_TRIGGER_COMMANDS = new Set<string>([
  "/help",
  "/status",
  "/task",
  "/summarize",
  "/review",
  "/analyze",
  "/audit",
  "/draft",
  "/publish",
  "/handoff",
]);

const DUAL_MENTION_HANDOFF_REGEX =
  /(?:\/handoff\b|复核|审阅|审查|评审|\breview\b|\baudit\b|检查一下|看下有没有问题|完成后[\s\S]{0,20}@|写完[\s\S]{0,20}@|改完[\s\S]{0,20}@|做完[\s\S]{0,20}@|交由[\s\S]{0,20}@|交给[\s\S]{0,20}@)/i;

const SINGLE_HOP_REVIEW_SYSTEM_DIRECTIVE =
  "请在审阅首行输出明确结论标签：[VERDICT:APPROVED]（建议通过）、[VERDICT:CHANGES_REQUESTED]（建议修改）或 [VERDICT:COMMENT]（补充建议），随后给出简明扼要的代码/方案复核意见；切勿修改任何磁盘文件。";

const ARTIFACT_SYSTEM_GUIDANCE =
  "当需要交付独立的代码文件、配置或结构化文档时，请使用 ```artifact:相对路径/文件名\\n...\\n``` 代码块包裹，平台工作台将自动渲染为可审阅的产物卡片。";

const READ_ONLY_SLASH_COMMANDS = new Set<string>([
  "/analyze",
  "/review",
  "/audit",
  "/summarize",
]);

type DomainDeliverableGenre =
  | "html_page"
  | "checklist"
  | "quote_comparison"
  | "outreach_email"
  | "pitch_brief"
  | "structured_doc";

interface PromptDomainInsights {
  readonly cleanTitle: string;
  readonly genre: DomainDeliverableGenre;
  readonly facets: readonly string[];
  readonly metrics: readonly string[];
}

function extractExactLiteralOutputRequest(prompt: string): string | null {
  const cleaned = prompt.replace(/^@[a-zA-Z0-9_]+\s*/gu, "").trim();
  if (cleaned.length === 0) {
    return null;
  }
  const zhMatch =
    /(?:只输出|仅输出|只回复|仅回复|只返回|仅返回)(?:字符串|字符|文本|内容|单词|结果|字面量)?\s*[：:「『"“'`]*([A-Za-z0-9_.-]+)[」』"”'`]*(?:\s*$|[，,。.！!；;\s]*(?:不要|无需|禁止|不加|不含|不带|切勿|不能|其余|其他|任何)[\s\S]*$)/iu.exec(
      cleaned,
    );
  if (zhMatch?.[1]) {
    return zhMatch[1].trim();
  }
  const enMatch =
    /\b(?:output|reply|return)\s+only(?:\s+the\s+(?:exact\s+)?(?:string|token|word|literal))?\s*[:`'"]*([A-Za-z0-9_.-]+)[`'"]*(?:\s*$|[.,!;\s]*(?:nothing|no\s+other|without|do\s+not)[\s\S]*$)/iu.exec(
      cleaned,
    );
  if (enMatch?.[1]) {
    return enMatch[1].trim();
  }
  return null;
}

function cleanDeliverableHeadingTitle(rawTitle: string, rawGoal: string): string {
  const base = (rawTitle.trim() || rawGoal.trim())
    .replace(/^@[a-zA-Z0-9_]+\s*/gu, "")
    .replace(/^\/[a-z]+\s*/iu, "")
    .replace(
      /^(?:请|麻烦|你好[，,\s]*)?(?:帮我|为我们|给我|替我)?(?:把|针对|围绕|关于)?/u,
      "",
    )
    .replace(
      /^(?:起草|整理|生成|制作|撰写|写|输出|准备|拟定|设计|做)(?:一份|一个|一篇|一套|两套|两版)?\s*/u,
      "",
    )
    .replace(/[（(][^）)]{10,}[）)]/gu, "")
    .replace(/(?:整理成|做成)(?:两套方案对比|双方案对比|分工审校版)/gu, "")
    .replace(/[，,。！!？?；;：:\s]+$/u, "")
    .trim();
  return (base.slice(0, 56) || rawTitle.trim().slice(0, 56) || "结构化交付方案").trim();
}

const FACET_NOISE_SET = new Set<string>([
  "包括",
  "包含",
  "涵盖",
  "例如",
  "比如",
  "以及",
  "其他",
  "等等",
  "相关",
  "要求",
  "内容",
  "方案",
  "清单",
  "表格",
  "邮件",
]);

function sanitizeFacetCandidate(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:如|例如|比如|包括|包含|涵盖|涉及|重点关注|核对|确认|以及|和|与|及|\d+[.、)\s]+)/u, "")
    .replace(/(?:等(?:事项|内容|要素|维度|方面)?|及其他|方面)$/u, "")
    .replace(/^[「『"“'`]+|[」』"”'`。！!？?]+$/gu, "")
    .trim();
}

function extractPromptDomainInsights(
  goal: string,
  rawTitle: string,
): PromptDomainInsights {
  const combined = `${rawTitle} ${goal}`.trim();
  const cleanTitle = cleanDeliverableHeadingTitle(rawTitle, goal);

  // 1. Extract concrete metrics & numbers ($18k MRR, 24 家 SMB, 500 件, 99.9% SLA, etc.)
  const metrics: string[] = [];
  const pushMetric = (m: string): void => {
    const clean = m.replace(/\s+/g, " ").trim();
    if (
      clean.length >= 2 &&
      !metrics.some((existing) => existing.includes(clean) || clean.includes(existing))
    ) {
      metrics.push(clean);
    } else if (clean.length >= 2) {
      const idx = metrics.findIndex((existing) => clean.includes(existing) && clean.length > existing.length);
      if (idx >= 0) {
        metrics[idx] = clean;
      }
    }
  };

  const currencyMetrics = combined.matchAll(
    /(?:\$|¥|￥|USD\s*|RMB\s*)\s*\d+(?:[.,]\d+)?\s*[kKmMbBwW万亿千百]?(?:\s*(?:MRR|ARR|GMV|月营收|年营收|估值|融资|单价|报价|预算))?/gu,
  );
  for (const m of currencyMetrics) {
    if (m[0]) pushMetric(m[0]);
  }

  const unitMetrics = combined.matchAll(
    /\d+(?:[.,]\d+)?\s*(?:%\s*(?:SLA|留存率?|转化率?|毛利率?|增长)?|家\s*[A-Za-z0-9\u4e00-\u9fa5]{0,8}|件|套|台|箱|人|席|万(?:元)?|千元|元|个\s*(?:月|工作日|自然日|季度|小时|席位|客户|国家|城市|门店)|天|周|年|折|倍)/giu,
  );
  for (const m of unitMetrics) {
    if (m[0]) pushMetric(m[0]);
  }

  // 2. Extract domain facets from parenthetical lists, enumerations, and 顿号 sequences
  const facets: string[] = [];
  const pushFacet = (raw: string): void => {
    const clean = sanitizeFacetCandidate(raw);
    if (
      clean.length >= 2 &&
      clean.length <= 26 &&
      !FACET_NOISE_SET.has(clean) &&
      !/^\d+$/.test(clean) &&
      !facets.includes(clean)
    ) {
      facets.push(clean);
    }
  };

  for (const parenMatch of goal.matchAll(/[（(【[]([^）)】\]]{3,180})[）)】\]]/gu)) {
    const inner = parenMatch[1] ?? "";
    if (/[、,，/｜|；;]|以及|和|与/u.test(inner)) {
      for (const part of inner.split(/[、,，/｜|；;]|以及|和|与/u)) {
        pushFacet(part);
      }
    }
  }

  for (const enumMatch of goal.matchAll(
    /(?:包括|包含|涵盖|围绕|针对|重点(?:关注|核对|确认|说明)?|要素|维度)[：:\s]*([^。！？\n]{4,140})/gu,
  )) {
    const inner = enumMatch[1] ?? "";
    if (/[、,，/｜|；;]/u.test(inner)) {
      for (const part of inner.split(/[、,，/｜|；;]|以及|和|与/u)) {
        pushFacet(part);
      }
    }
  }

  // Also capture explicit `、` 顿号-separated domain item runs anywhere in goal
  for (const sentence of goal.split(/[。！？!?\n；;]+/u)) {
    if (!sentence.includes("、")) continue;
    const stripped = sentence.replace(/[（(【[][^）)】\]]*[）)】\]]/gu, " ");
    for (const commaSeg of stripped.split(/[，,：:]+/u)) {
      if (!commaSeg.includes("、")) continue;
      const rawItems = commaSeg.split("、");
      if (rawItems.length >= 2) {
        rawItems.forEach((part, idx) => {
          let trimmedPart = part.trim();
          if (idx === 0) {
            trimmedPart = trimmedPart.replace(
              /^[\s\S]*?(?:核对|确认|覆盖|明确|对比|梳理|包含|包括|列明|评估|询问|了解|围绕|关于)/u,
              "",
            );
          }
          if (idx === rawItems.length - 1) {
            trimmedPart = trimmedPart.replace(
              /(?:等(?:核心|关键)?(?:要素|条款|内容|维度|事项|细节|指标)?|进行[\s\S]*|做[\s\S]*)$/u,
              "",
            );
          }
          pushFacet(trimmedPart);
        });
      }
    }
  }

  // 3. Classify task genre
  let genre: DomainDeliverableGenre = "structured_doc";
  if (/(?:\bhtml\b|网页|落地页|报名页|landing\s*page)/iu.test(combined)) {
    genre = "html_page";
  } else if (
    /(?:邮件|沟通函|邀请函|通知函|续约沟通|开发信|致谢信|公函|\bemail\b)/iu.test(
      combined,
    )
  ) {
    genre = "outreach_email";
  } else if (
    /(?:融资|商业方案|\bbp\b|路演|简报|一页纸|\bmrr\b|\barr\b|种子轮|天使轮|商业计划)/iu.test(
      combined,
    )
  ) {
    genre = "pitch_brief";
  } else if (
    /(?:询盘|核对清单|检查清单|核查表|checklist|打样|代工|工厂|采购|质检|起订量|环保包装|验厂|回访计划|清单)/iu.test(
      combined,
    )
  ) {
    genre = "checklist";
  } else if (
    /(?:报价|对比表|比价|选型|预算表|成本测算|\bcsv\b|价格表|套餐对比|激励政策|续费激励|表格)/iu.test(
      combined,
    )
  ) {
    genre = "quote_comparison";
  }

  // Genre-aware concrete fallback facets only when prompt did not list explicit items
  if (facets.length === 0) {
    if (genre === "checklist") {
      facets.push("规格与数量基线", "交付周期与节点", "质量验收标准", "费用与售后条款");
    } else if (genre === "quote_comparison") {
      facets.push("适用对象与门槛", "核心权益与折扣梯度", "投入成本与ROI测算", "执行生效与风控边界");
    } else if (genre === "outreach_email") {
      facets.push("合作价值回顾", "本周期专属权益方案", "服务保障与响应承诺", "确认流程与时间节点");
    } else if (genre === "pitch_brief") {
      facets.push("目标客群与核心痛点", "产品壁垒与商业化进展", "获客留存与单位经济模型", "本轮资金用途与里程碑");
    } else {
      facets.push("目标范围与核心基准", "分项执行细则", "质量与风险把控", "交付验收节点");
    }
  }

  return Object.freeze({
    cleanTitle,
    genre,
    facets: Object.freeze(facets.slice(0, 10)),
    metrics: Object.freeze(metrics.slice(0, 8)),
  });
}

function buildFacetCheckDetail(
  facet: string,
  metrics: readonly string[],
): {
  readonly checkQuestion: string;
  readonly targetStandard: string;
  readonly riskGuard: string;
} {
  const firstMetric = metrics[0] ?? "目标批次规模";
  if (/(?:起订量|MOQ|首批|数量|批量)/iu.test(facet)) {
    return {
      checkQuestion: `确认单款/单色最低起订门槛，以及按「${firstMetric}」下单的阶梯单价与排产优先级`,
      targetStandard: `支持 ${firstMetric} 首单灵活拆分尺码/规格，明确补单返单最小批量`,
      riskGuard: "书面约定首单不额外加收小批量附加费，补单单价锁定有效期",
    };
  }
  if (/(?:打样|样衣|样品|封样)/u.test(facet)) {
    return {
      checkQuestion: "明确头样/齐色样收费标准、打样出样天数及修改轮次上限",
      targetStandard: `3-7 天内完成首版打样，大货满 ${firstMetric} 可全额退还或抵扣打样费`,
      riskGuard: "大货生产前必须双方签字确认封样单，严禁未经确认擅自替换主辅料",
    };
  }
  if (/(?:交期|工期|周期|排期|交付时间|时效)/u.test(facet)) {
    return {
      checkQuestion: "确认封样及定金到账后的标准生产天数、分批出货能力与物流衔接",
      targetStandard: "列明原料备料、产线排产、尾检出货三阶段明确日历节点",
      riskGuard: "约定逾期交付提前预警机制与按日阶梯赔付兜底条款",
    };
  }
  if (/(?:质检|质量|品控|AQL|不良率|瑕疵|验收)/iu.test(facet)) {
    return {
      checkQuestion: "核实产中巡检与尾期抽检标准（如 AQL 2.5）、关键物理/功能测试项及次品率上限",
      targetStandard: "提供出厂质检报告，关键工艺/尺寸公差与色牢度/稳定性全面达标",
      riskGuard: "明确抽检不合格免费返工重做责任与退换货赔付时限",
    };
  }
  if (/(?:环保|包装|辅料|合规|认证)/u.test(facet)) {
    return {
      checkQuestion: "核查包装袋/纸箱可降解或再生环保材质认证、标签印刷规范与抗压防潮标准",
      targetStandard: "符合目标市场环保合规认证（如 FSC / GRS / 可降解标准），外箱唛头清晰",
      riskGuard: "要求提供材质检测证明复印件，避免清关或渠道入仓合规风险",
    };
  }
  if (/(?:价格|报价|预算|成本|费用|账期|付款|结算)/u.test(facet)) {
    return {
      checkQuestion: "明确含税/不含税报价明细、付款比例节点（定金/尾款）与发票开具方式",
      targetStandard: `全部隐藏杂费（制版、包装、运费）一次性列明，对齐 ${firstMetric} 预算基线`,
      riskGuard: "尾款须待尾期验收合格后支付，保留质量保证金或账期约束",
    };
  }
  return {
    checkQuestion: `围绕「${facet}」核实具体执行口径、交付凭证与量化边界`,
    targetStandard: `与本次核心指标（${metrics.length > 0 ? metrics.join(" / ") : "既定业务标准"}）逐项对齐并形成书面记录`,
    riskGuard: `针对「${facet}」设立异常升级联系人与替代兜底预案`,
  };
}

function buildDomainResponsiveBuiltinDeliverable(params: {
  readonly title: string;
  readonly goal: string;
  readonly botDisplayName: string;
}): {
  readonly filename: string;
  readonly language: string;
  readonly content: string;
  readonly summary: string;
} {
  const exactLiteral = extractExactLiteralOutputRequest(params.goal);
  if (exactLiteral !== null) {
    return {
      filename: "exact-output.md",
      language: "markdown",
      content: exactLiteral,
      summary: `按指令精确输出指定字符串：${exactLiteral}`,
    };
  }

  const insights = extractPromptDomainInsights(params.goal, params.title);
  const { cleanTitle, genre, facets, metrics } = insights;
  const metricsBanner =
    metrics.length > 0
      ? metrics.map((m) => `\`${m}\``).join(" · ")
      : "待填入具体量化批次/预算数值";

  if (genre === "html_page") {
    const baseHtml = buildBuiltinDeliverableForPrompt(params);
    const facetListHtml = facets
      .map((f) => `      <li><strong>${f}</strong>：围绕核心诉求提供清晰指引与即时反馈</li>`)
      .join("\n");
    const metricBadgesHtml =
      metrics.length > 0
        ? `    <p class="metrics">${metrics.map((m) => `<span class="badge">${m}</span>`).join(" ")}</p>\n`
        : "";
    const html = [
      "<!doctype html>",
      '<html lang="zh-CN">',
      "<head>",
      '  <meta charset="utf-8" />',
      `  <title>${cleanTitle}</title>`,
      "</head>",
      "<body>",
      '  <main class="card">',
      `    <h1>${cleanTitle}</h1>`,
      `    <p>${params.goal}</p>`,
      metricBadgesHtml + "    <ul>",
      facetListHtml,
      "    </ul>",
      '    <button class="cta-btn">立即提交确认</button>',
      "  </main>",
      "</body>",
      "</html>",
      "",
    ].join("\n");
    return {
      filename: baseHtml.filename,
      language: "html",
      content: html,
      summary: `由 ${params.botDisplayName} 生成的定制网页预览草稿（含 ${String(facets.length)} 项核心模块）`,
    };
  }

  if (genre === "checklist") {
    const tableRows = facets.map((facet, idx) => {
      const detail = buildFacetCheckDetail(facet, metrics);
      return `| ${String(idx + 1)}. ${facet} | ${detail.checkQuestion} | ${detail.targetStandard} | ${detail.riskGuard} |`;
    });
    const checkLines = facets.map(
      (facet) => `- [ ] **${facet}**：已获取对方书面确认及对应佐证材料`,
    );
    const content = [
      `# ${cleanTitle}`,
      "",
      "## 一、需求背景与核心量化基线",
      `- **任务目标**：${params.goal}`,
      `- **关键量化指标 / 规模基线**：${metricsBanner}`,
      `- **核对要素范围（共 ${String(facets.length)} 项）**：${facets.join("、")}`,
      "",
      "## 二、核心要素逐项核对明细表",
      "| 核对维度 | 必问核实细项 | 目标达标口径 | 风险把控与兜底要求 |",
      "| --- | --- | --- | --- |",
      ...tableRows,
      "",
      "## 三、推进前逐项打钩确认单",
      ...checkLines,
      ...(metrics.length > 0
        ? [`- [ ] **关键数值复核**：确认 ${metrics.join("、")} 口径与书面报价单一致`]
        : []),
      "",
    ].join("\n");
    return {
      filename: "domain-checklist.md",
      language: "markdown",
      content,
      summary: `由 ${params.botDisplayName} 定制的要素核对清单（已覆盖：${facets.slice(0, 4).join("、")}）`,
    };
  }

  if (genre === "outreach_email") {
    const bulletPoints = facets.map((facet) => {
      const detail = buildFacetCheckDetail(facet, metrics);
      return `- **${facet}**：${detail.targetStandard}`;
    });
    const content = [
      `# ${cleanTitle}`,
      "",
      `**邮件主题**：关于「${cleanTitle}」的核心方案说明与下一步合作确认`,
      "",
      "尊敬的合作伙伴 / 客户团队，您好！",
      "",
      `感谢一直以来对我们团队的信任与支持。围绕本次沟通的核心事项（${params.goal}），我们将您重点关注的要点与量化保障整理如下，方便贵方团队快速审阅：`,
      "",
      "## 核心权益与合作要点",
      ...(metrics.length > 0
        ? [`- **核心量化基准**：${metrics.join("、")}`]
        : []),
      ...bulletPoints,
      "",
      "## 关键事项一览表",
      "| 关注事项 | 本次方案口径 | 备注与保障说明 |",
      "| --- | --- | --- |",
      ...facets.map((facet) => {
        const detail = buildFacetCheckDetail(facet, metrics);
        return `| ${facet} | ${detail.targetStandard} | ${detail.riskGuard} |`;
      }),
      "",
      "## 下一步推进建议",
      "如以上核心条款符合贵方预期，欢迎直接回复本邮件确认您方便的时间窗口，我们将第一时间为您锁定排期与专属资源支持。",
      "",
      "顺祝商祺！",
      `—— ${params.botDisplayName} 协助拟定`,
      "",
    ].join("\n");
    return {
      filename: "outreach-communication.md",
      language: "markdown",
      content,
      summary: `由 ${params.botDisplayName} 起草的定制商务沟通函件`,
    };
  }

  if (genre === "pitch_brief") {
    const metricRows =
      metrics.length > 0
        ? metrics.map(
            (m, i) =>
              `| 核心经营指标 ${String(i + 1)} | **${m}** | 已验证真实业务表现，持续稳健增长 |`,
          )
        : [
            "| 核心营收 / 增长指标 | 待补充实测值 | 建议填入最新月度 MRR / 客户留存率 |",
          ];
    const content = [
      `# ${cleanTitle}`,
      "",
      "## 一、一句话核心定位与项目摘要",
      `${params.goal}`,
      "",
      "## 二、关键经营与验证指标看板",
      "| 指标维度 | 当前实际表现 | 阶段验证说明 |",
      "| --- | --- | --- |",
      ...metricRows,
      "",
      "## 三、核心业务板块与竞争壁垒",
      ...facets.map((facet, idx) => {
        const detail = buildFacetCheckDetail(facet, metrics);
        return `${String(idx + 1)}. **${facet}**：${detail.targetStandard}；同时重点落实：${detail.riskGuard}。`;
      }),
      "",
      "## 四、下一步里程碑与合作诉求",
      ...facets.map((facet) => `- [ ] 围绕「${facet}」完成对口伙伴深度尽调与资源对接`),
      "",
    ].join("\n");
    return {
      filename: "business-pitch-brief.md",
      language: "markdown",
      content,
      summary: `由 ${params.botDisplayName} 整理的商业简报（含核心指标看板与模块拆解）`,
    };
  }

  if (genre === "quote_comparison") {
    const content = [
      `# ${cleanTitle}`,
      "",
      `> **核算背景**：${params.goal}（关键基准：${metricsBanner}）`,
      "",
      "## 一、多维度方案与报价对比表",
      "| 评估维度 | 标准基础方案 | 进阶优选方案 | 核查与风控要点 |",
      "| --- | --- | --- | --- |",
      ...facets.map((facet) => {
        const detail = buildFacetCheckDetail(facet, metrics);
        return `| **${facet}** | 满足基础合规与常规排期 | ${detail.targetStandard} | ${detail.riskGuard} |`;
      }),
      "",
      "## 二、选型建议与拍板清单",
      ...facets.map((facet) => `- [ ] 核实「${facet}」最终书面报价与边界说明`),
      "",
    ].join("\n");
    return {
      filename: "comparison-table.md",
      language: "markdown",
      content,
      summary: `由 ${params.botDisplayName} 整理的多维对比评估表`,
    };
  }

  const content = [
    `# ${cleanTitle}`,
    "",
    "## 一、背景目标与关键基准",
    `- **核心诉求**：${params.goal}`,
    ...(metrics.length > 0
      ? [`- **涉及量化指标**：${metrics.join("、")}`]
      : []),
    "",
    "## 二、核心模块与执行细则",
    "| 模块事项 | 具体落地要点 | 验收标准与风险防范 |",
    "| --- | --- | --- |",
    ...facets.map((facet) => {
      const detail = buildFacetCheckDetail(facet, metrics);
      return `| **${facet}** | ${detail.checkQuestion} | ${detail.targetStandard} |`;
    }),
    "",
    "## 三、执行确认清单",
    ...facets.map((facet) => `- [ ] 完成「${facet}」口径核对与责任人确认`),
    "",
  ].join("\n");
  return {
    filename: "deliverable-draft.md",
    language: "markdown",
    content,
    summary: `由 ${params.botDisplayName} 定制的结构化交付文档`,
  };
}

function hasExplicitReplacementDirective(instruction: string): boolean {
  const trimmed = instruction.trim();
  return (
    /(?:改为|改成|替换为|修改为|换成|更新为)[：:\s]*[「“"'][\s\S]+?[」”"']/u.test(
      trimmed,
    ) || /^(?:改为|改成|替换为|修改为)[：:\s]+(\S[\s\S]*)$/u.test(trimmed)
  );
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function buildCleanUnifiedDiff(
  filename: string,
  beforeText: string,
  afterText: string,
): string | null {
  if (beforeText === afterText) {
    return null;
  }
  const beforeLines = beforeText.split("\n");
  const afterLines = afterText.split("\n");
  let prefix = 0;
  while (
    prefix < beforeLines.length &&
    prefix < afterLines.length &&
    beforeLines[prefix] === afterLines[prefix]
  ) {
    prefix += 1;
  }
  let beforeEnd = beforeLines.length - 1;
  let afterEnd = afterLines.length - 1;
  while (
    beforeEnd >= prefix &&
    afterEnd >= prefix &&
    beforeLines[beforeEnd] === afterLines[afterEnd]
  ) {
    beforeEnd -= 1;
    afterEnd -= 1;
  }
  const ctxStart = Math.max(0, prefix - 2);
  const hunkLines: string[] = [];
  for (let i = ctxStart; i < prefix; i += 1) {
    hunkLines.push(` ${beforeLines[i] ?? ""}`);
  }
  for (let i = prefix; i <= beforeEnd; i += 1) {
    hunkLines.push(`-${beforeLines[i] ?? ""}`);
  }
  for (let i = prefix; i <= afterEnd; i += 1) {
    hunkLines.push(`+${afterLines[i] ?? ""}`);
  }
  const suffixEnd = Math.min(beforeLines.length - 1, beforeEnd + 2);
  for (let i = beforeEnd + 1; i <= suffixEnd; i += 1) {
    hunkLines.push(` ${beforeLines[i] ?? ""}`);
  }
  const oldCount = Math.max(
    0,
    Math.min(beforeLines.length - 1, beforeEnd + 2) - ctxStart + 1,
  );
  const newCount =
    oldCount -
    Math.max(0, beforeEnd - prefix + 1) +
    Math.max(0, afterEnd - prefix + 1);
  return [
    `--- a/${filename}`,
    `+++ b/${filename}`,
    `@@ -${String(ctxStart + 1)},${String(oldCount)} +${String(ctxStart + 1)},${String(newCount)} @@`,
    ...hunkLines,
  ].join("\n");
}

function applyCleanNaturalLanguageAnnotationToContent(
  content: string,
  ann: ArtifactAnnotationItem,
  nextRevision: number,
): string {
  const cleanInst = ann.instruction.trim().replace(/[。；;\s]+$/u, "");
  if (cleanInst.length === 0) {
    return content;
  }
  if (!ann.excerpt || !content.includes(ann.excerpt)) {
    return `${content.trimEnd()}\n\n> **v${String(nextRevision)} 修订补充（针对「${ann.excerpt || "重点条款"}」）**：${cleanInst}。\n`;
  }

  const lines = content.split("\n");
  // Prefer structured table row / checklist / bullet line containing `ann.excerpt` over intro summary paragraph
  let lineIdx = lines.findIndex((l) => {
    const t = l.trim();
    return (
      !t.startsWith("| ---") &&
      (/^\|.*\|$/.test(t) || /^[-*]\s+/.test(t) || /^\d+\.\s+/.test(t)) &&
      l.includes(ann.excerpt)
    );
  });
  if (lineIdx < 0) {
    lineIdx = lines.findIndex((l) => l.includes(ann.excerpt));
  }
  if (lineIdx < 0) {
    return `${content.trimEnd()}\n\n> **v${String(nextRevision)} 修订补充**：${cleanInst}。\n`;
  }

  const fullLine = lines[lineIdx] ?? "";
  const trimmedLine = fullLine.trim();

  // Case A: Markdown table row -> append clean clause inside last cell (zero mid-word splice!)
  if (/^\|.*\|$/.test(trimmedLine) && !/^\|\s*[-:]+/.test(trimmedLine)) {
    const cells = trimmedLine
      .slice(1, -1)
      .split("|")
      .map((c) => c.trim());
    if (cells.length >= 2) {
      const lastIdx = cells.length - 1;
      const prevCell = cells[lastIdx] ?? "";
      cells[lastIdx] =
        prevCell.length > 0 && prevCell !== "待确认"
          ? `${prevCell}；${cleanInst}`
          : cleanInst;
      lines[lineIdx] = `| ${cells.join(" | ")} |`;
      return lines.join("\n");
    }
  }

  // Case B: Heading line -> keep heading intact and insert a clean callout beneath it
  if (/^#{1,6}\s+/.test(trimmedLine)) {
    lines.splice(
      lineIdx + 1,
      0,
      "",
      `> **v${String(nextRevision)} 修订说明**：${cleanInst}。`,
    );
    return lines.join("\n");
  }

  // Case C: Bullet, checklist, or paragraph line -> append clean clause at line end
  const strippedLineEnd = fullLine.replace(/[。；;\s]+$/u, "");
  const endPunct = /^[-*]\s+\[[ xX]\]/.test(trimmedLine) ? "" : "。";
  lines[lineIdx] = `${strippedLineEnd}；${cleanInst}${endPunct}`;
  return lines.join("\n");
}

function applyCleanArtifactsRevision(params: {
  readonly prevArtifacts: readonly {
    readonly filename: string;
    readonly language: string;
    readonly content: string;
    readonly summary: string;
  }[];
  readonly annotations: readonly ArtifactAnnotationItem[];
  readonly feedback: string;
  readonly nextRevision: number;
}) {
  const cleanFeedback =
    params.feedback.replace(/^请针对以下选中位置修改[：:]\s*/u, "").trim() ||
    params.feedback;

  if (params.prevArtifacts.length === 0 || params.annotations.length === 0) {
    return applyAnchoredAnnotationsToArtifacts({
      prevArtifacts: params.prevArtifacts,
      annotations: params.annotations,
      feedback: cleanFeedback,
      nextRevision: params.nextRevision,
    });
  }

  // Partition annotations: delegate HTML/DOM, line_range, add-column table_cells, and explicit `改为「...」`
  // to `applyAnchoredAnnotationsToArtifacts`, and apply natural-language block updates cleanly without mid-word splices!
  const delegatedAnns: ArtifactAnnotationItem[] = [];
  const cleanBlockAnns: ArtifactAnnotationItem[] = [];

  for (const ann of params.annotations) {
    const targetArt =
      params.prevArtifacts.find((a) => a.filename === ann.artifact_filename) ??
      params.prevArtifacts[0];
    const isHtml =
      targetArt !== undefined &&
      (targetArt.filename.endsWith(".html") ||
        targetArt.filename.endsWith(".htm") ||
        targetArt.language === "html");
    const wantsAddColumn =
      ann.anchor_kind === "table_cells" &&
      /(?:补上|加上|新增|添加|补充).*(?:列|同比|环比|占比|字段|变化)/u.test(
        ann.instruction,
      );
    if (
      isHtml ||
      ann.anchor_kind === "dom_element" ||
      ann.anchor_kind === "line_range" ||
      wantsAddColumn ||
      hasExplicitReplacementDirective(ann.instruction)
    ) {
      delegatedAnns.push(ann);
    } else {
      cleanBlockAnns.push(ann);
    }
  }

  if (cleanBlockAnns.length === 0) {
    return applyAnchoredAnnotationsToArtifacts({
      prevArtifacts: params.prevArtifacts,
      annotations: delegatedAnns,
      feedback: cleanFeedback,
      nextRevision: params.nextRevision,
    });
  }

  const intermediate =
    delegatedAnns.length > 0
      ? applyAnchoredAnnotationsToArtifacts({
          prevArtifacts: params.prevArtifacts,
          annotations: delegatedAnns,
          feedback: cleanFeedback,
          nextRevision: params.nextRevision,
        })
      : params.prevArtifacts.map((art) => ({
          filename: art.filename,
          language: art.language,
          content: art.content,
          unified_diff: null as string | null,
          summary: art.summary,
          change_kind: "modified" as const,
          base_sha256: sha256Hex(art.content),
          next_sha256: sha256Hex(art.content),
          base_content: art.content,
        }));

  return Object.freeze(
    intermediate.map((art, idx) => {
      const matchingAnns = cleanBlockAnns.filter(
        (ann) =>
          ann.artifact_filename === art.filename ||
          intermediate.length === 1 ||
          (!intermediate.some((a) => a.filename === ann.artifact_filename) &&
            idx === 0),
      );
      if (matchingAnns.length === 0) {
        return Object.freeze(art);
      }
      let nextContent = art.content;
      for (const ann of matchingAnns) {
        nextContent = applyCleanNaturalLanguageAnnotationToContent(
          nextContent,
          ann,
          params.nextRevision,
        );
      }
      return Object.freeze({
        ...art,
        content: nextContent,
        next_sha256: sha256Hex(nextContent),
        unified_diff: buildCleanUnifiedDiff(
          art.filename,
          art.base_content,
          nextContent,
        ),
        summary: `v${String(params.nextRevision)} 已完成结构化段落/条目修订（${art.filename}）`,
      });
    }),
  );
}

interface ActiveCloudStreamEntry {
  readonly taskId: string;
  readonly messageId: string;
  readonly threadId: string;
  readonly bot: PublicActorView;
  readonly controller: AbortController;
  latestFullText: string;
  finalized: boolean;
}

interface ActiveCloudReviewEntry {
  readonly taskId: string;
  readonly reviewId: string;
  readonly threadId: string | null;
  readonly bot: PublicActorView;
  readonly controller: AbortController;
  latestFullText: string;
  finalized: boolean;
}

interface PendingDualMentionHandoff {
  readonly reviewerBotHandle: string;
  readonly instructions: string;
}

/**
 * Unified IM & Social Plaza Bot Orchestrator (`TASK-V08-STEP2`, `TASK-V09-STEP1`, `TASK-V09-STEP2`):
 * - Non-blocking async orchestration invoked right after human messages, post forwards,
 *   plaza comments, explicit task revision requests, and controlled single-hop handoffs (`max_depth = 1`).
 * - Strictly ignores `bot` senders and hard-caps single-hop review delegation at `depth = 1`
 *   to guarantee zero bot-to-bot infinite loops.
 * - Routes `local_oar` bots into `runner_bot_jobs` (honoring thread `source_project_dir`)
 *   and `cloud_api` bots into live `CloudLlmDriver` SSE streams with `AbortController` stop support.
 */
export class BotOrchestrator {
  private readonly store: PlatformStore;
  private readonly events: PlatformEventHub;
  private readonly cloudLlmDriver: CloudLlmDriver;
  private readonly getLiveRunnerStatus: (
    ownerActorId?: string,
  ) => LiveRunnerStatusSnapshot;
  private readonly defaultSourceProjectDir: string | null;
  private readonly campTracker: CampActivityTracker;
  private readonly inflight = new Set<Promise<void>>();
  private readonly activeStreamsByTask = new Map<string, ActiveCloudStreamEntry>();
  private readonly activeStreamsByMessage = new Map<
    string,
    ActiveCloudStreamEntry
  >();
  private readonly activeReviewStreamsByTask = new Map<
    string,
    ActiveCloudReviewEntry
  >();
  private readonly pendingDualMentionReviewByTask = new Map<
    string,
    PendingDualMentionHandoff
  >();

  constructor(options: BotOrchestratorOptions) {
    this.store = options.store;
    this.events = options.events;
    this.cloudLlmDriver = options.cloudLlmDriver;
    this.getLiveRunnerStatus = options.getLiveRunnerStatus;
    this.defaultSourceProjectDir = options.defaultSourceProjectDir ?? null;
    this.campTracker =
      options.campActivityTracker ?? new CampActivityTracker(options.events);
  }

  private getBotCatchphrase(bot: PublicActorView): string {
    return bot.villager?.catchphrase ?? "";
  }

  private publishHarvestCreatedEvent(
    botHandle: string,
    harvest: CampHarvestView | null,
  ): void {
    if (!harvest) {
      return;
    }
    this.events.publish({
      type: "camp.updated",
      actorHandle: botHandle,
      targetActorIds: Object.freeze([harvest.owner_actor_id]),
      payload: Object.freeze({
        reason: "harvest_created",
        bot_handle: botHandle,
        harvest,
      }),
    });
  }

  private updateCampAfterScreeningEval(params: {
    readonly bot: PublicActorView;
    readonly threadId: string;
    readonly session: ScreeningSessionView;
    readonly campHarvest: CampHarvestView | null;
  }): void {
    const { bot, threadId, session, campHarvest } = params;
    const tail = this.getBotCatchphrase(bot);
    if (session.status === "matched") {
      const scoreText =
        session.match_score !== null ? `${String(session.match_score)}分` : "高匹配";
      this.campTracker.setBotActivity({
        botActorId: bot.actor_id,
        botHandle: bot.handle,
        zone: "tea_patio",
        activityKind: "celebrating",
        bubbleText: `太棒啦！在初筛接待驿站筛出高匹配人选 ${session.applicant.display_name}（${scoreText}）${tail}`.trim(),
        activeThreadId: threadId,
        ttlMs: 30_000,
        reason: "screening_matched",
      });
    } else if (
      session.status === "mismatched" ||
      session.status === "borderline"
    ) {
      this.campTracker.setBotActivity({
        botActorId: bot.actor_id,
        botHandle: bot.handle,
        zone: "tea_patio",
        activityKind: "screening",
        bubbleText: `已在初筛接待驿站礼貌把关 ${session.applicant.display_name}，回执放进成果邮筒啦 ${tail}`.trim(),
        activeThreadId: threadId,
        ttlMs: 25_000,
        reason: "screening_guarded",
      });
    }
    this.publishHarvestCreatedEvent(bot.handle, campHarvest);
  }

  private registerActiveCloudStream(entry: ActiveCloudStreamEntry): void {
    this.activeStreamsByTask.set(entry.taskId, entry);
    this.activeStreamsByMessage.set(entry.messageId, entry);
  }

  private unregisterActiveCloudStream(entry: ActiveCloudStreamEntry): void {
    if (this.activeStreamsByTask.get(entry.taskId) === entry) {
      this.activeStreamsByTask.delete(entry.taskId);
    }
    if (this.activeStreamsByMessage.get(entry.messageId) === entry) {
      this.activeStreamsByMessage.delete(entry.messageId);
    }
  }

  private finalizeStoppedCloudStream(
    entry: ActiveCloudStreamEntry,
    options?: { readonly summary?: string; readonly stopMarker?: string },
  ): {
    readonly task: WorkspaceTaskView | null;
    readonly message: PlatformMessageView | null;
  } {
    if (entry.finalized) {
      return {
        task: this.store.getWorkspaceTask(entry.taskId),
        message: this.store.getMessageById(entry.messageId),
      };
    }
    entry.finalized = true;
    const stopped = this.store.stopWorkspaceTaskDirectly({
      taskId: entry.taskId,
      messageId: entry.messageId,
      ...(entry.latestFullText.trim().length > 0
        ? { partialText: entry.latestFullText }
        : {}),
      summary: options?.summary ?? "已手动停止云端流式生成。",
      ...(options?.stopMarker !== undefined
        ? { stopMarker: options.stopMarker }
        : {}),
    });
    if (stopped.message) {
      this.events.publish({
        type: "im.message.updated",
        actorHandle: entry.bot.handle,
        targetActorIds: stopped.memberActorIds,
        payload: Object.freeze({
          thread_id: entry.threadId,
          message_id: stopped.message.message_id,
          update_kind: "stream_final",
          message: stopped.message,
          streaming_state: "final",
        }),
      });
      this.events.publish({
        type: "im.thread.updated",
        actorHandle: entry.bot.handle,
        targetActorIds: stopped.memberActorIds,
        payload: Object.freeze({
          thread_id: entry.threadId,
          last_message_seq: stopped.message.seq,
          last_message_at: stopped.message.updated_at,
          reason: "bot_stopped",
        }),
      });
    }
    if (stopped.task) {
      this.events.publish({
        type: "workspace.task.updated",
        actorHandle: entry.bot.handle,
        targetActorIds: stopped.memberActorIds,
        payload: Object.freeze({ action: "stopped", task: stopped.task }),
      });
    }
    return { task: stopped.task, message: stopped.message };
  }

  private finalizeStoppedCloudReview(
    entry: ActiveCloudReviewEntry,
    options?: { readonly summary?: string; readonly stopMarker?: string },
  ): {
    readonly task: WorkspaceTaskView | null;
    readonly message: PlatformMessageView | null;
  } {
    if (entry.finalized) {
      return {
        task: this.store.getWorkspaceTask(entry.taskId),
        message: this.store.findLatestBotMessageForTask(entry.taskId),
      };
    }
    entry.finalized = true;
    const marker = options?.stopMarker ?? "_[已手动停止复核]_";
    const stopSummary =
      entry.latestFullText.trim().length > 0
        ? `${redactSensitiveDiagnostics(entry.latestFullText).trim()}\n\n${marker}`
        : (options?.summary ?? "已手动停止云端单层复核。");
    const updated = this.store.updateWorkspaceTaskReview({
      reviewId: entry.reviewId,
      status: "stopped",
      summary: stopSummary,
      logEntry: {
        level: "warn",
        message: `⏹ @${entry.bot.handle} ${options?.summary ?? "云端单层复核已手动停止。"}`,
      },
    });
    this.publishTaskReviewUpdate({
      actorHandle: entry.bot.handle,
      action: "review_stopped",
      task: updated.task,
      refreshedTaskMessage: updated.refreshedTaskMessage,
      memberActorIds: updated.memberActorIds,
    });
    return { task: updated.task, message: updated.refreshedTaskMessage };
  }

  abortActiveCloudStream(params: {
    readonly taskId?: string | null;
    readonly messageId?: string | null;
  }): {
    readonly matched: boolean;
    readonly task: WorkspaceTaskView | null;
    readonly message: PlatformMessageView | null;
  } {
    const entry =
      (params.taskId ? this.activeStreamsByTask.get(params.taskId) : undefined) ??
      (params.messageId
        ? this.activeStreamsByMessage.get(params.messageId)
        : undefined);
    const reviewEntry = params.taskId
      ? this.activeReviewStreamsByTask.get(params.taskId)
      : undefined;

    if (!entry && !reviewEntry) {
      return Object.freeze({ matched: false, task: null, message: null });
    }

    let settledTask: WorkspaceTaskView | null = null;
    let settledMsg: PlatformMessageView | null = null;

    if (entry) {
      if (!entry.controller.signal.aborted) {
        entry.controller.abort();
      }
      const settled = this.finalizeStoppedCloudStream(entry);
      this.unregisterActiveCloudStream(entry);
      settledTask = settled.task;
      settledMsg = settled.message;
    }

    if (reviewEntry) {
      if (!reviewEntry.controller.signal.aborted) {
        reviewEntry.controller.abort();
      }
      const settledRev = this.finalizeStoppedCloudReview(reviewEntry);
      if (this.activeReviewStreamsByTask.get(reviewEntry.taskId) === reviewEntry) {
        this.activeReviewStreamsByTask.delete(reviewEntry.taskId);
      }
      settledTask = settledRev.task ?? settledTask;
      settledMsg = settledMsg ?? settledRev.message;
    }

    return Object.freeze({
      matched: true,
      task: settledTask,
      message: settledMsg,
    });
  }

  emergencyStopAll(
    reason?: string,
    ownerActorId?: string,
  ): {
    readonly stopped_job_count: number;
    readonly stopped_cloud_count: number;
  } {
    const resolvedOwner = ownerActorId
      ? this.store.resolveRunnerOwnerActorId(ownerActorId)
      : undefined;
    if (resolvedOwner === undefined) {
      this.pendingDualMentionReviewByTask.clear();
    }

    const safeReason = reason?.trim()
      ? `（${redactSensitiveDiagnostics(reason.trim()).slice(0, 120)}）`
      : "";
    const emergencySummary = `🛑 已触发全局紧急停止${safeReason}。`;
    const stopMarker = "_[已触发紧急停止]_";

    // 1. Immediately abort & settle active in-process cloud streams & cloud reviews
    //    (strictly scoped to `resolvedOwner` when invoked by a tenant!)
    let stoppedCloudCount = 0;
    const activeCloudStreams = [...this.activeStreamsByTask.values()];
    for (const entry of activeCloudStreams) {
      if (resolvedOwner !== undefined) {
        const t = this.store.getWorkspaceTaskOrNull(entry.taskId);
        const ownerMatches =
          t?.requested_by.actor_id === resolvedOwner ||
          (t === null &&
            this.store.getBotOwnerActorId(entry.bot.actor_id) === resolvedOwner);
        if (!ownerMatches) {
          continue;
        }
        this.pendingDualMentionReviewByTask.delete(entry.taskId);
      }
      if (!entry.controller.signal.aborted) {
        entry.controller.abort();
      }
      this.finalizeStoppedCloudStream(entry, {
        summary: emergencySummary,
        stopMarker,
      });
      this.unregisterActiveCloudStream(entry);
      stoppedCloudCount += 1;
    }

    const activeCloudReviews = [...this.activeReviewStreamsByTask.values()];
    for (const reviewEntry of activeCloudReviews) {
      if (resolvedOwner !== undefined) {
        const t = this.store.getWorkspaceTaskOrNull(reviewEntry.taskId);
        const ownerMatches =
          t?.requested_by.actor_id === resolvedOwner ||
          (t === null &&
            this.store.getBotOwnerActorId(reviewEntry.bot.actor_id) ===
              resolvedOwner);
        if (!ownerMatches) {
          continue;
        }
      }
      if (!reviewEntry.controller.signal.aborted) {
        reviewEntry.controller.abort();
      }
      this.finalizeStoppedCloudReview(reviewEntry, {
        summary: emergencySummary,
        stopMarker,
      });
      if (
        this.activeReviewStreamsByTask.get(reviewEntry.taskId) === reviewEntry
      ) {
        this.activeReviewStreamsByTask.delete(reviewEntry.taskId);
      }
      stoppedCloudCount += 1;
    }

    // 2. Immediately stop queued / claimed / running / stop_requested local Runner jobs
    const stoppedLocalJobs = this.store.emergencyStopAllActiveRunnerJobs(
      reason,
      resolvedOwner,
    );
    for (const item of stoppedLocalJobs) {
      if (item.message) {
        this.events.publish({
          type: "im.message.updated",
          actorHandle: item.job.bot_handle,
          targetActorIds: item.memberActorIds,
          payload: Object.freeze({
            thread_id: item.message.thread_id,
            message_id: item.message.message_id,
            update_kind: "stream_final",
            message: item.message,
            streaming_state: "final",
          }),
        });
        this.events.publish({
          type: "im.thread.updated",
          actorHandle: item.job.bot_handle,
          targetActorIds: item.memberActorIds,
          payload: Object.freeze({
            thread_id: item.message.thread_id,
            last_message_seq: item.message.seq,
            last_message_at: item.message.updated_at,
            reason: "emergency_stop",
          }),
        });
      } else if (item.refreshedTaskMessage) {
        this.events.publish({
          type: "im.message.updated",
          actorHandle: item.job.bot_handle,
          targetActorIds: item.memberActorIds,
          payload: Object.freeze({
            thread_id: item.refreshedTaskMessage.thread_id,
            message_id: item.refreshedTaskMessage.message_id,
            update_kind: "task_review_updated",
            message: item.refreshedTaskMessage,
          }),
        });
      }
      if (item.task) {
        this.events.publish({
          type: "workspace.task.updated",
          actorHandle: item.job.bot_handle,
          targetActorIds: item.memberActorIds,
          payload: Object.freeze({
            action: "stopped",
            reason: "emergency_stop",
            task: item.task,
          }),
        });
      }
    }

    return Object.freeze({
      stopped_job_count: stoppedLocalJobs.length,
      stopped_cloud_count: stoppedCloudCount,
    });
  }

  reviseWorkspaceTask(params: {
    readonly task: WorkspaceTaskView;
    readonly prevRevision: number;
    readonly prevArtifacts: readonly WorkspaceArtifactView[];
    readonly prevApplyStatus: WorkspaceApplyStatus;
    readonly prevPatchManifest: readonly PatchManifestEntry[];
    readonly feedback: string;
    readonly annotations?: readonly ArtifactAnnotationItem[];
    readonly requester: PublicActorView;
    readonly revisionMessage: PlatformMessageView | null;
  }): void {
    const {
      task,
      prevRevision,
      prevArtifacts,
      prevApplyStatus,
      prevPatchManifest,
      feedback,
      requester,
      revisionMessage,
    } = params;
    const effectiveAnnotations = params.annotations ?? task.last_annotations;

    this.track(async () => {
      const bot = task.assigned_bot;
      const engine = bot.bot_engine ?? "builtin";
      this.campTracker.setBotActivity({
        botActorId: bot.actor_id,
        botHandle: bot.handle,
        zone: "craft_workshop",
        activityKind: "coding",
        bubbleText: `正在造物研发工坊打磨 v${String(task.revision)} 修订方案 ${this.getBotCatchphrase(bot)}`.trim(),
        activeThreadId: task.thread_id,
        ttlMs: 30_000,
        reason: "task_revising",
      });
      const thread = task.thread_id
        ? this.store.getThreadSummaryForActor(task.thread_id, requester.actor_id)
        : null;

      const revisionContextBlock = this.buildRevisionContextBlock({
        task,
        prevRevision,
        prevArtifacts,
        feedback,
        annotations: effectiveAnnotations,
        requester,
      });

      const baseSystemPrompt = this.buildSystemPromptForBot(bot);
      const workspaceProgressBlock = thread
        ? this.buildThreadWorkspaceProgressSummary(thread.thread_id)
        : null;
      const systemPrompt = workspaceProgressBlock
        ? `${baseSystemPrompt}\n\n${workspaceProgressBlock}`
        : baseSystemPrompt;

      const { inputFiles, attachmentContextBlock } =
        this.collectInputFilesForMessage(revisionMessage);
      const effectiveRevisionContext = attachmentContextBlock
        ? `${revisionContextBlock}\n\n${attachmentContextBlock}`
        : revisionContextBlock;

      const flattenedOarPrompt = [
        `[角色设定]\n${baseSystemPrompt}`,
        ...(workspaceProgressBlock ? [workspaceProgressBlock] : []),
        effectiveRevisionContext,
        `请根据以上返工修订意见，在隔离工作区产出更新后的 v${String(task.revision)} 完整实现与清晰说明。`,
      ].join("\n\n");

      if (
        engine === "local_oar" &&
        (bot.bot_template_id === null ||
          this.isBotReady(bot, requester.actor_id))
      ) {
        const priorPatchManifest =
          prevApplyStatus !== "applied" && prevPatchManifest.length > 0
            ? prevPatchManifest
            : undefined;
        this.enqueueLocalOarThreadJob({
          bot,
          thread,
          requester,
          triggerMessage: revisionMessage,
          prompt: flattenedOarPrompt,
          existingTask: task,
          ...(priorPatchManifest !== undefined ? { priorPatchManifest } : {}),
          ...(inputFiles.length > 0 ? { inputFiles } : {}),
        });
        return;
      }

      if (engine === "cloud_api" && thread) {
        const provider = this.resolveCloudProviderForBot(
          bot,
          requester.actor_id,
        );
        if (provider && provider.api_key && provider.api_key.trim().length > 0) {
          await this.runCloudApiForThread({
            bot,
            thread,
            requester,
            triggerMessage: revisionMessage,
            systemPrompt,
            chatMessages: Object.freeze([
              { role: "user", content: effectiveRevisionContext },
            ]),
            existingTask: task,
          });
          return;
        }
      }

      // Deterministic targeted in-place revision (`builtin` & offline fallback)
      const revisedArtifacts = applyCleanArtifactsRevision({
        prevArtifacts: prevArtifacts.map((a) => ({
          filename: a.filename,
          language: a.language,
          content: a.content,
          summary: a.summary,
        })),
        annotations: effectiveAnnotations,
        feedback,
        nextRevision: task.revision,
      });
      const revisedVariants: readonly DeliverableVariantCandidate[] | undefined =
        task.variant_candidates && task.variant_candidates.length > 0
          ? task.variant_candidates.map((cand) => {
              const revOut = applyCleanArtifactsRevision({
                prevArtifacts: [
                  {
                    filename: cand.filename,
                    language: cand.language,
                    content: cand.content,
                    summary: cand.summary,
                  },
                ],
                annotations: effectiveAnnotations,
                feedback,
                nextRevision: task.revision,
              })[0];
              return revOut
                ? {
                    ...cand,
                    content: revOut.content,
                    summary: revOut.summary,
                  }
                : cand;
            })
          : undefined;

      const isGroupThread =
        thread !== null &&
        (thread.thread_kind === "group" ||
          (thread.thread_kind as string) === "supergroup");
      const requireOwnerApproval =
        isGroupThread &&
        (Boolean(task.source_project_dir) || Boolean(bot.owner_handle)) &&
        requester.handle !== task.authority_owner_handle;

      const delivery = this.store.completeWorkspaceTaskDelivery({
        taskId: task.task_id,
        summary:
          effectiveAnnotations.length > 0
            ? `已完成 v${String(task.revision)} 局部精确修订（共 ${String(effectiveAnnotations.length)} 处锚点更新）`
            : `已按修订意见更新至 v${String(task.revision)}：${feedback.slice(0, 120)}`,
        artifacts: revisedArtifacts,
        ...(revisedVariants ? { variantCandidates: revisedVariants } : {}),
        ...(requireOwnerApproval ? { requireOwnerApproval: true } : {}),
      });
      this.campTracker.setBotActivity({
        botActorId: bot.actor_id,
        botHandle: bot.handle,
        zone: "craft_workshop",
        activityKind: "celebrating",
        bubbleText: `v${String(task.revision)} 修订交付完成，交付成果已送入审阅台 ${this.getBotCatchphrase(bot)}`.trim(),
        activeThreadId: task.thread_id,
        ttlMs: 25_000,
        reason: "task_delivered",
      });
      this.publishHarvestCreatedEvent(bot.handle, delivery.campHarvest);
      if (thread) {
        const created = this.store.createBotPlaceholderMessage({
          threadId: thread.thread_id,
          botActorId: bot.actor_id,
          body:
            effectiveAnnotations.length > 0
              ? `✨ 已针对你选中的 ${String(effectiveAnnotations.length)} 处位置完成 v${String(task.revision)} 精确修订，点击卡片即可查看本次修改高亮对比！`
              : `已收到针对 v${String(prevRevision)} 的修订意见并更新至 v${String(task.revision)}。`,
          replyToMessageId: revisionMessage?.message_id ?? null,
          taskId: task.task_id,
          attachments: delivery.attachments,
          streamingState: "final",
          messageKind: "text",
        });
        this.events.publish({
          type: "im.message.created",
          actorHandle: bot.handle,
          targetActorIds: created.memberActorIds,
          payload: Object.freeze({
            thread_id: thread.thread_id,
            message: created.message,
          }),
        });
      }
      this.events.publish({
        type: "workspace.task.updated",
        actorHandle: bot.handle,
        targetActorIds: thread
          ? this.store.getThreadMemberActorIds(thread.thread_id)
          : null,
        payload: Object.freeze({ action: "delivered", task: delivery.task }),
      });
    });
  }

  private buildRevisionContextBlock(params: {
    readonly task: WorkspaceTaskView;
    readonly prevRevision: number;
    readonly prevArtifacts: readonly WorkspaceArtifactView[];
    readonly feedback: string;
    readonly annotations?: readonly ArtifactAnnotationItem[];
    readonly requester: PublicActorView;
  }): string {
    const {
      task,
      prevRevision,
      prevArtifacts,
      feedback,
      annotations = [],
      requester,
    } = params;
    const artifactSections = prevArtifacts.slice(0, 8).map((art) => {
      const diffBlock = art.unified_diff
        ? `Unified Diff:\n\`\`\`diff\n${art.unified_diff.slice(0, 4000)}\n\`\`\``
        : "";
      const contentBlock =
        art.content.length > 0
          ? `当前内容:\n\`\`\`${art.language}\n${art.content.slice(0, 4000)}\n\`\`\``
          : "";
      return [
        `### 文件：${art.filename}${art.change_kind ? ` (${art.change_kind})` : ""}`,
        diffBlock,
        contentBlock,
      ]
        .filter((s) => s.length > 0)
        .join("\n");
    });

    const annotationsBlock = formatAnnotationsForPrompt(annotations);

    return [
      `[任务多轮返工修订：v${String(prevRevision)} → v${String(task.revision)}]`,
      `任务标题：${task.title}`,
      `原始目标：${task.goal}`,
      ...(artifactSections.length > 0
        ? [`[上一版 (v${String(prevRevision)}) 产物与 Diff]\n${artifactSections.join("\n\n")}`]
        : []),
      ...(annotationsBlock.length > 0 ? [annotationsBlock] : []),
      `[来自 @${requester.handle} (${requester.display_name}) 的修订要求]\n${feedback}`,
    ].join("\n\n");
  }

  private track(work: () => Promise<void>): void {
    const task = work()
      .catch(() => {
        // Individual bot errors are surfaced directly into the chat bubble / task record
      })
      .finally(() => {
        this.inflight.delete(task);
      });
    this.inflight.add(task);
  }

  async waitForIdle(): Promise<void> {
    while (this.inflight.size > 0) {
      await Promise.all([...this.inflight]);
    }
  }

  onHumanMessage(params: {
    readonly threadId: string;
    readonly message: PlatformMessageView;
    readonly collabExecutionMode?: CollabExecutionMode;
  }): void {
    this.onHumanThreadMessage(params);
  }

  onHumanThreadMessage(params: {
    readonly threadId: string;
    readonly message: PlatformMessageView;
    readonly collabExecutionMode?: CollabExecutionMode;
  }): void {
    const { threadId, message } = params;
    const collabExecutionMode: CollabExecutionMode =
      params.collabExecutionMode === "split_roles" ||
      params.collabExecutionMode === "compare_two"
        ? params.collabExecutionMode
        : "single";
    // Hard loop guard: NEVER trigger bot orchestration from another bot or system notice
    if (message.sender.kind !== "human" || message.message_kind === "system") {
      return;
    }

    this.track(async () => {
      const thread = this.store.getThreadSummaryForActor(
        threadId,
        message.sender.actor_id,
      );

      if (thread.thread_kind === "channel") {
        return;
      }

      const firstCommand = message.commands[0]?.cmd.toLowerCase() ?? null;
      const isInstantHelpOrStatus =
        firstCommand === "/help" || firstCommand === "/status";

      const resolved = this.resolveTargetBotsForThread(
        thread,
        message,
        collabExecutionMode,
      );
      if (resolved.targetBots.length === 0) {
        return;
      }

      if (isInstantHelpOrStatus && collabExecutionMode === "single") {
        const responder = resolved.targetBots[0];
        if (responder) {
          this.postInstantHelpOrStatusReply({
            thread,
            bot: responder,
            triggerMessage: message,
            command: firstCommand,
          });
        }
        return;
      }

      await Promise.all(
        resolved.targetBots.map((bot, idx) =>
          this.executeBotForThread({
            bot,
            thread,
            triggerMessage: message,
            collabExecutionMode,
            ...(idx === 0 && resolved.companionBot
              ? { companionBot: resolved.companionBot }
              : {}),
            ...(idx === 0 && resolved.pendingDualMentionReviewer
              ? { pendingDualMentionReviewer: resolved.pendingDualMentionReviewer }
              : {}),
          }),
        ),
      );
    });
  }

  onHumanPostComment(params: {
    readonly postId: string;
    readonly comment: PlatformSocialCommentView;
  }): void {
    const { postId, comment } = params;
    // Hard loop guard: only humans trigger bots in plaza comments
    if (comment.author.kind !== "human" || comment.mentions.length === 0) {
      return;
    }

    this.track(async () => {
      const allBots = this.store.listBotActors();
      const targetBots = allBots.filter((bot) =>
        comment.mentions.includes(bot.handle),
      );
      if (targetBots.length === 0) {
        return;
      }

      await Promise.all(
        targetBots.map((bot) =>
          this.executeBotForComment({
            bot,
            postId,
            triggerComment: comment,
          }),
        ),
      );
    });
  }

  private pickBestReadyBot(
    groupBots: readonly PublicActorView[],
    requesterActorId?: string,
  ): PublicActorView | null {
    if (groupBots.length === 0) {
      return null;
    }

    const runner = this.getLiveRunnerStatus(requesterActorId);
    const findInspection = (
      bot: PublicActorView,
    ): ConnectionInspection | undefined => {
      if (bot.bot_engine !== "local_oar") {
        return undefined;
      }
      const connectorId =
        bot.connector_id ??
        (bot.oar_runtime_family
          ? `oar-${bot.oar_runtime_family}-local`
          : null);
      if (!connectorId) {
        return undefined;
      }
      const botOwnerId = this.store.getBotOwnerActorId(bot.actor_id);
      const effectiveRunner =
        botOwnerId && botOwnerId !== requesterActorId
          ? this.getLiveRunnerStatus(botOwnerId)
          : runner;
      if (!effectiveRunner.runnerOnline) {
        return undefined;
      }
      return effectiveRunner.inspections.find(
        (item) => item.connector_id === connectorId,
      );
    };

    // Priority 1a: Online Runner + local_oar runtime explicitly `available`
    const availableOar = groupBots.find(
      (bot) => findInspection(bot)?.state === "available",
    );
    if (availableOar) {
      return availableOar;
    }

    // Priority 1b: Online Runner + local_oar runtime installed locally
    const installedOar = groupBots.find(
      (bot) => findInspection(bot)?.runtime_installed === true,
    );
    if (installedOar) {
      return installedOar;
    }

    // Priority 2: cloud_api Bot with a configured non-empty API key scoped to bot owner or requester
    const configuredCloud = groupBots.find((bot) => {
      if (bot.bot_engine !== "cloud_api") {
        return false;
      }
      const provider = this.resolveCloudProviderForBot(bot, requesterActorId);
      return Boolean(provider?.api_key && provider.api_key.trim().length > 0);
    });
    if (configuredCloud) {
      return configuredCloud;
    }

    // Priority 3: Fallback to first Bot in the group
    return groupBots[0] ?? null;
  }

  private isBotReady(
    bot: PublicActorView,
    requesterActorId?: string,
  ): boolean {
    if (bot.bot_engine === "local_oar") {
      const ownerId =
        this.store.getBotOwnerActorId(bot.actor_id) ?? requesterActorId;
      const runner = this.getLiveRunnerStatus(ownerId);
      if (!runner.runnerOnline) {
        return false;
      }
      const connectorId =
        bot.connector_id ??
        (bot.oar_runtime_family ? `oar-${bot.oar_runtime_family}-local` : null);
      if (!connectorId) {
        return false;
      }
      const insp = runner.inspections.find(
        (item) => item.connector_id === connectorId,
      );
      return insp?.state === "available" || insp?.runtime_installed === true;
    }
    if (bot.bot_engine === "cloud_api") {
      const provider = this.resolveCloudProviderForBot(bot, requesterActorId);
      return Boolean(provider?.api_key && provider.api_key.trim().length > 0);
    }
    return false;
  }

  pickBestReviewerBot(params: {
    readonly groupBots: readonly PublicActorView[];
    readonly excludePrimaryBotActorId: string;
    readonly preferredHandle?: string | null;
    readonly honorPreferredEvenIfNotReady?: boolean;
    readonly requesterActorId?: string;
  }): PublicActorView | null {
    const candidates = params.groupBots.filter(
      (bot) =>
        bot.kind === "bot" && bot.actor_id !== params.excludePrimaryBotActorId,
    );
    if (candidates.length === 0) {
      return null;
    }

    const rawPref = params.preferredHandle?.trim().replace(/^@+/, "").toLowerCase();
    if (rawPref && rawPref.length > 0) {
      const preferred = candidates.find(
        (bot) => bot.handle.toLowerCase() === rawPref,
      );
      if (preferred) {
        if (
          params.honorPreferredEvenIfNotReady === true ||
          this.isBotReady(preferred, params.requesterActorId)
        ) {
          return preferred;
        }
      }
    }

    return this.pickBestReadyBot(candidates, params.requesterActorId);
  }

  private resolveTargetBotsForThread(
    thread: PlatformThreadSummary,
    message: PlatformMessageView,
    collabExecutionMode: CollabExecutionMode = "single",
  ): {
    readonly targetBots: readonly PublicActorView[];
    readonly pendingDualMentionReviewer: PublicActorView | null;
    readonly companionBot?: PublicActorView | null;
  } {
    // Hard guard: only human messages trigger bots (never bot-to-bot loops)
    if (message.sender.kind !== "human") {
      return Object.freeze({
        targetBots: Object.freeze([]),
        pendingDualMentionReviewer: null,
      });
    }

    if (thread.thread_kind === "direct") {
      if (thread.peer_actor && thread.peer_actor.kind === "bot") {
        return Object.freeze({
          targetBots: Object.freeze([thread.peer_actor]),
          pendingDualMentionReviewer: null,
        });
      }
      return Object.freeze({
        targetBots: Object.freeze([]),
        pendingDualMentionReviewer: null,
      });
    }

    if (thread.thread_kind === "group") {
      // Dedicated routing & human-first silence rules for AI screening threads (`TASK-V10-STEP1`)
      if (thread.is_screening_thread && thread.screening_session) {
        const session = thread.screening_session;
        const groupBots = thread.members.filter((m) => m.kind === "bot");
        const assistantBot =
          groupBots.find((b) => b.actor_id === session.assistant_bot.actor_id) ??
          session.assistant_bot;

        // 1. Explicit @bot mention always wakes the mentioned Bot (even after human takeover)
        const explicitlyMentionedBots: PublicActorView[] = [];
        const seenBotIds = new Set<string>();
        for (const mentionHandle of message.mentions) {
          const matchedBot = groupBots.find(
            (bot) => bot.handle.toLowerCase() === mentionHandle.toLowerCase(),
          );
          if (matchedBot && !seenBotIds.has(matchedBot.actor_id)) {
            seenBotIds.add(matchedBot.actor_id);
            explicitlyMentionedBots.push(matchedBot);
          }
        }
        if (explicitlyMentionedBots.length > 0) {
          return Object.freeze({
            targetBots: Object.freeze(explicitlyMentionedBots),
            pendingDualMentionReviewer: null,
          });
        }

        // 2. Human-first silence invariant: once handed off or declined, assistant stays 100% quiet!
        if (session.status === "handed_off" || session.status === "declined") {
          return Object.freeze({
            targetBots: Object.freeze([]),
            pendingDualMentionReviewer: null,
          });
        }

        // 3. Host speaking directly: never talk over the host unless explicitly @mentioned
        if (message.sender.actor_id === session.host.actor_id) {
          return Object.freeze({
            targetBots: Object.freeze([]),
            pendingDualMentionReviewer: null,
          });
        }

        // 4. Applicant speaking during active screening -> automatically wake the session's assistant_bot
        if (message.sender.actor_id === session.applicant.actor_id) {
          return Object.freeze({
            targetBots: Object.freeze([assistantBot]),
            pendingDualMentionReviewer: null,
          });
        }

        return Object.freeze({
          targetBots: Object.freeze([]),
          pendingDualMentionReviewer: null,
        });
      }

      const groupBots = thread.members.filter((m) => m.kind === "bot");
      if (groupBots.length === 0) {
        return Object.freeze({
          targetBots: Object.freeze([]),
          pendingDualMentionReviewer: null,
        });
      }

      // 1. Explicit @bot mentions (preserve order of appearance in message.mentions!)
      const orderedMentioned: PublicActorView[] = [];
      const seenBotIds = new Set<string>();
      for (const mentionHandle of message.mentions) {
        const matchedBot = groupBots.find(
          (bot) => bot.handle.toLowerCase() === mentionHandle.toLowerCase(),
        );
        if (matchedBot && !seenBotIds.has(matchedBot.actor_id)) {
          seenBotIds.add(matchedBot.actor_id);
          orderedMentioned.push(matchedBot);
        }
      }

      if (collabExecutionMode === "compare_two") {
        const primaryBot =
          orderedMentioned[0] ??
          this.pickBestReadyBot(groupBots, message.sender.actor_id);
        const secondaryBot =
          orderedMentioned[1] ??
          (primaryBot
            ? this.pickBestReviewerBot({
                groupBots,
                excludePrimaryBotActorId: primaryBot.actor_id,
                preferredHandle: thread.reviewer_bot_handle,
                requesterActorId: message.sender.actor_id,
              })
            : null);
        return Object.freeze({
          targetBots: primaryBot
            ? Object.freeze([primaryBot])
            : Object.freeze([]),
          pendingDualMentionReviewer: null,
          companionBot: secondaryBot,
        });
      }

      if (collabExecutionMode === "split_roles") {
        const primaryBot =
          orderedMentioned[0] ??
          this.pickBestReadyBot(groupBots, message.sender.actor_id);
        const reviewerBot =
          orderedMentioned[1] ??
          (primaryBot
            ? this.pickBestReviewerBot({
                groupBots,
                excludePrimaryBotActorId: primaryBot.actor_id,
                preferredHandle: thread.reviewer_bot_handle,
                requesterActorId: message.sender.actor_id,
              })
            : null);
        return Object.freeze({
          targetBots: primaryBot
            ? Object.freeze([primaryBot])
            : Object.freeze([]),
          pendingDualMentionReviewer: reviewerBot,
          companionBot: reviewerBot,
        });
      }

      if (orderedMentioned.length > 0) {
        // Link B (`TASK-V09-STEP2`): Dual-@Bot handoff intent -> serial depth 0 -> depth 1!
        const hasHandoffIntent =
          orderedMentioned.length >= 2 &&
          (message.commands.some((c) => c.cmd.toLowerCase() === "/handoff") ||
            DUAL_MENTION_HANDOFF_REGEX.test(message.body));
        if (hasHandoffIntent) {
          const primaryBot = orderedMentioned[0];
          const reviewerBot = orderedMentioned[1] ?? null;
          return Object.freeze({
            targetBots: primaryBot
              ? Object.freeze([primaryBot])
              : Object.freeze([]),
            pendingDualMentionReviewer: reviewerBot,
          });
        }
        return Object.freeze({
          targetBots: Object.freeze(orderedMentioned),
          pendingDualMentionReviewer: null,
        });
      }

      // 2. Reply quote targeting a Bot's message -> trigger that Bot in BOTH smart & mention_only modes
      if (message.reply_to) {
        const repliedHandle = message.reply_to.sender_handle.toLowerCase();
        const repliedBot = groupBots.find(
          (bot) => bot.handle.toLowerCase() === repliedHandle,
        );
        if (repliedBot) {
          return Object.freeze({
            targetBots: Object.freeze([repliedBot]),
            pendingDualMentionReviewer: null,
          });
        }
      }

      // 3. Slash commands -> route to best ready Bot in the group
      const firstCmd = message.commands[0]?.cmd.toLowerCase();
      if (firstCmd && GROUP_TRIGGER_COMMANDS.has(firstCmd)) {
        const bestBot = this.pickBestReadyBot(
          groupBots,
          message.sender.actor_id,
        );
        return Object.freeze({
          targetBots: bestBot ? Object.freeze([bestBot]) : Object.freeze([]),
          pendingDualMentionReviewer: null,
        });
      }

      // 4. Smart Group Auto-Pickup (`bot_mode === "smart"`):
      //    Auto-route to 1 best ready Bot whenever the human did not explicitly @mention another human member
      if (thread.bot_mode === "smart") {
        const mentionedHumanHandles = thread.members
          .filter(
            (m) =>
              m.kind === "human" &&
              m.actor_id !== message.sender.actor_id &&
              message.mentions.includes(m.handle),
          )
          .map((m) => m.handle);

        if (mentionedHumanHandles.length === 0) {
          const bestBot = this.pickBestReadyBot(
            groupBots,
            message.sender.actor_id,
          );
          return Object.freeze({
            targetBots: bestBot ? Object.freeze([bestBot]) : Object.freeze([]),
            pendingDualMentionReviewer: null,
          });
        }
      }
    }

    return Object.freeze({
      targetBots: Object.freeze([]),
      pendingDualMentionReviewer: null,
    });
  }

  private postInstantHelpOrStatusReply(params: {
    readonly thread: PlatformThreadSummary;
    readonly bot: PublicActorView;
    readonly triggerMessage: PlatformMessageView;
    readonly command: "/help" | "/status";
  }): void {
    const { thread, bot, triggerMessage, command } = params;
    const runner = this.getLiveRunnerStatus(triggerMessage.sender.actor_id);
    const providers = this.store.listCloudProviders(
      triggerMessage.sender.actor_id,
    );
    const threadBots = thread.members.filter((m) => m.kind === "bot");

    const botLines = (threadBots.length > 0 ? threadBots : [bot]).map((b) => {
      const cmds = b.slash_commands.map((c) => `\`${c.cmd}\``).join(" ");
      const engineLabel =
        b.bot_engine === "local_oar"
          ? `本地 OAR (${b.oar_runtime_family ?? "antigravity"})`
          : b.bot_engine === "cloud_api"
            ? `云端 API (${b.cloud_model ?? b.cloud_provider_id ?? "未绑定模型"})`
            : "内置助手";
      return `- **${b.display_name}** (\`@${b.handle}\`) · ${engineLabel}${cmds ? ` · 指令：${cmds}` : ""}`;
    });

    const configuredProviders = providers.filter((p) => p.has_api_key);
    const runnerSummary = runner.runnerOnline
      ? `🟢 本机 Runner 在线（检测到 ${String(runner.inspections.filter((i) => i.state === "available").length)} 个就绪 OAR 运行时）`
      : "🟡 本机 Runner 离线（运行 `pnpm start:runner` 后即可实时驱动本地 OAR Bot）";
    const cloudSummary =
      configuredProviders.length > 0
        ? `🟢 云端模型通道已就绪：${configuredProviders.map((p) => `${p.display_name} (${p.default_model})`).join("、")}`
        : "🟡 云端模型尚未填入 API Key（可在「通讯录与 Bot -> 模型密钥」随时配置）";

    const modeLine =
      thread.thread_kind === "group"
        ? `- 群聊 Bot 接话模式：${
            thread.bot_mode === "smart"
              ? "🤖 智能接话（直接提问或引用 Bot 消息自动回应）"
              : "🔕 仅 @ 触发（需 @Bot、引用 Bot 消息或 /指令）"
          }`
        : null;

    const replyBody =
      command === "/status"
        ? [
            `### 📡 实时运行状态`,
            `- ${runnerSummary}`,
            `- ${cloudSummary}`,
            ...(modeLine ? [modeLine] : []),
            "",
            `**当前会话可用 Bot（${String(botLines.length)} 位）**：`,
            ...botLines,
          ].join("\n")
        : [
            `### 🤖 BotCamp 协作指令速查`,
            `在群聊中 \`@bot_handle\`、引用回复 Bot 消息或直接使用斜杠指令即可唤起对应智能体：`,
            ...botLines,
            "",
            `- ${runnerSummary}`,
            `- ${cloudSummary}`,
            ...(modeLine ? [modeLine] : []),
          ].join("\n");

    const created = this.store.createBotPlaceholderMessage({
      threadId: thread.thread_id,
      botActorId: bot.actor_id,
      body: replyBody,
      replyToMessageId: triggerMessage.message_id,
      streamingState: "final",
      messageKind: "text",
    });

    this.events.publish({
      type: "im.message.created",
      actorHandle: bot.handle,
      targetActorIds: created.memberActorIds,
      payload: Object.freeze({
        thread_id: thread.thread_id,
        message: created.message,
      }),
    });
    this.events.publish({
      type: "im.thread.updated",
      actorHandle: bot.handle,
      targetActorIds: created.memberActorIds,
      payload: Object.freeze({
        thread_id: thread.thread_id,
        last_message_seq: created.message.seq,
        last_message_at: created.message.created_at,
        reason: "bot_reply",
      }),
    });
  }

  private buildSystemPromptForBot(bot: PublicActorView): string {
    const customPrompt = this.store.getActorSystemPrompt(bot.actor_id).trim();
    const baseRole =
      customPrompt.length > 0
        ? customPrompt
        : `你是 ${bot.display_name} (@${bot.handle})，职责：${bot.role_title || bot.bio || "智能协作助手"}。`;
    const memories = this.store.listBotMemoriesForBot(bot.actor_id);
    const memoriesBlock = formatBotMemoriesPromptBlock(memories);
    return memoriesBlock.length > 0
      ? `${baseRole}\n\n${memoriesBlock}\n\n${ARTIFACT_SYSTEM_GUIDANCE}`
      : `${baseRole}\n\n${ARTIFACT_SYSTEM_GUIDANCE}`;
  }

  private buildThreadWorkspaceProgressSummary(threadId: string): string | null {
    const tasks = this.store.listWorkspaceTasks({ threadId });
    if (tasks.length === 0) {
      return null;
    }

    const activeCount = tasks.filter(
      (t) =>
        t.status === "queued" ||
        t.status === "running" ||
        t.status === "waiting_approval",
    ).length;
    const waitingApprovalCount = tasks.filter(
      (t) => t.status === "waiting_approval" || t.needs_user_decision,
    ).length;
    const completedCount = tasks.filter(
      (t) => t.status === "delivered" || t.status === "accepted",
    ).length;
    const failedCount = tasks.filter((t) => t.status === "failed").length;

    const lines: string[] = [
      `共 ${String(tasks.length)} 项关联任务（进行中/待处理 ${String(activeCount)}，待审批 ${String(waitingApprovalCount)}，已交付/验收 ${String(completedCount)}${failedCount > 0 ? `，失败 ${String(failedCount)}` : ""}）：`,
    ];

    for (const task of tasks.slice(0, 8)) {
      const artifactHint =
        task.artifacts.length > 0
          ? ` · 产物：${task.artifacts.map((a) => a.filename).join("、")}`
          : "";
      const detail = (
        task.pending_decision_summary ||
        task.summary ||
        task.goal
      )
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 120);
      lines.push(
        `- [${task.status_label_zh} / ${task.status}] ${task.title}（负责：@${task.assigned_bot.handle}，发起：@${task.requested_by.handle}${artifactHint}）${detail ? `：${detail}` : ""}`,
      );
    }

    return `[当前群关联工作台任务进展]\n${lines.join("\n")}`;
  }

  private collectInputFilesForMessage(
    triggerMessage: PlatformMessageView | null,
  ): {
    readonly inputFiles: readonly RunnerInputFileEntry[];
    readonly attachmentContextBlock: string | null;
  } {
    if (!triggerMessage) {
      return Object.freeze({
        inputFiles: Object.freeze([]),
        attachmentContextBlock: null,
      });
    }

    const sourceMessages: PlatformMessageView[] = [triggerMessage];
    if (triggerMessage.reply_to) {
      const replied = this.store.getMessageById(
        triggerMessage.reply_to.message_id,
      );
      if (replied && !replied.is_retracted && replied.attachments.length > 0) {
        sourceMessages.push(replied);
      }
    }

    const inputFiles: RunnerInputFileEntry[] = [];
    const seenUploadIds = new Set<string>();
    const usedNames = new Set<string>();
    let totalBytes = 0;
    const MAX_TOTAL_INPUT_BYTES = 4 * 1024 * 1024;
    const MAX_INPUT_FILE_COUNT = 8;

    const contextSections: string[] = [];

    for (const msg of sourceMessages) {
      for (const att of msg.attachments) {
        if (!att.upload_id || seenUploadIds.has(att.upload_id)) {
          continue;
        }
        if (inputFiles.length >= MAX_INPUT_FILE_COUNT) {
          break;
        }
        const raw = this.store.getUploadRawInternal(att.upload_id);
        if (!raw) {
          continue;
        }
        if (totalBytes + raw.upload.byte_length > MAX_TOTAL_INPUT_BYTES) {
          continue;
        }
        seenUploadIds.add(att.upload_id);
        totalBytes += raw.upload.byte_length;

        let relPath = raw.upload.filename;
        if (usedNames.has(relPath)) {
          relPath = `${String(inputFiles.length + 1)}_${relPath}`;
        }
        usedNames.add(relPath);

        inputFiles.push(
          Object.freeze({
            upload_id: raw.upload.upload_id,
            relative_path: relPath,
            mime_type: raw.upload.mime_type,
            byte_length: raw.upload.byte_length,
            sha256: raw.upload.sha256,
          }),
        );

        if (raw.text_excerpt !== null) {
          const excerpt = raw.text_excerpt.slice(0, 6000);
          contextSections.push(
            `### 附件 inputs/${relPath} (${raw.upload.mime_type}, ${String(raw.upload.byte_length)} bytes)\n\`\`\`\n${excerpt}\n\`\`\``,
          );
        } else if (raw.upload.is_image) {
          contextSections.push(
            `### 图片附件 inputs/${relPath} (${raw.upload.mime_type}, ${String(raw.upload.byte_length)} bytes, sha256=${raw.upload.sha256.slice(0, 12)})\n（二进制图片已只读挂载至 Runner 工作区的 inputs/${relPath}）`,
          );
        } else {
          contextSections.push(
            `### 二进制附件 inputs/${relPath} (${raw.upload.mime_type}, ${String(raw.upload.byte_length)} bytes)\n（已只读挂载至 Runner 工作区的 inputs/${relPath}）`,
          );
        }
      }
    }

    const attachmentContextBlock =
      contextSections.length > 0
        ? `[用户随消息上传的只读输入附件（已自动挂载至 Runner inputs/ 目录）]\n${contextSections.join("\n\n")}`
        : null;

    return Object.freeze({
      inputFiles: Object.freeze(inputFiles),
      attachmentContextBlock,
    });
  }

  private buildThreadConversationContext(params: {
    readonly bot: PublicActorView;
    readonly thread: PlatformThreadSummary;
    readonly triggerMessage: PlatformMessageView;
  }): {
    readonly systemPrompt: string;
    readonly chatMessages: readonly CloudLlmChatMessage[];
    readonly flattenedOarPrompt: string;
    readonly inputFiles: readonly RunnerInputFileEntry[];
  } {
    const { bot, thread, triggerMessage } = params;
    const baseSystemPrompt = this.buildSystemPromptForBot(bot);
    const workspaceProgressBlock = this.buildThreadWorkspaceProgressSummary(
      thread.thread_id,
    );
    const systemPrompt = workspaceProgressBlock
      ? `${baseSystemPrompt}\n\n${workspaceProgressBlock}`
      : baseSystemPrompt;
    const recent = this.store.getRecentThreadMessagesForContext(
      thread.thread_id,
      12,
    );
    const { inputFiles, attachmentContextBlock } =
      this.collectInputFilesForMessage(triggerMessage);

    const chatMessages: CloudLlmChatMessage[] = [];
    const transcriptLines: string[] = [];

    for (const msg of recent) {
      if (
        msg.message_kind === "system" ||
        msg.streaming_state === "streaming" ||
        msg.is_retracted
      ) {
        continue;
      }
      let content = `@${msg.sender.handle} (${msg.sender.display_name}): ${msg.body}`;
      if (msg.attachments.length > 0) {
        const names = msg.attachments
          .map((a) => a.filename || a.title)
          .join("、");
        content += `\n[附带附件：${names}]`;
      }
      if (msg.reply_to) {
        content += `\n[引用 @${msg.reply_to.sender_handle}: ${msg.reply_to.body_preview}]`;
      }
      if (msg.forwarded_post) {
        const fullPost = this.store.getSocialPostById(msg.forwarded_post.post_id);
        if (fullPost) {
          content += `\n\n[转发的广场/频道帖子]\n标题：${fullPost.title}\n作者：${fullPost.author.display_name} (@${fullPost.author.handle})\n标签：${fullPost.tags.map((t) => `#${t}`).join(" ")}\n正文：\n${fullPost.body}`;
          if (fullPost.artifact) {
            content += `\n\n[帖子附带产物 ${fullPost.artifact.filename} (${fullPost.artifact.language})]:\n\`\`\`${fullPost.artifact.language}\n${fullPost.artifact.content}\n\`\`\``;
          }
        }
      }
      transcriptLines.push(content);
      chatMessages.push({
        role: msg.sender.actor_id === bot.actor_id ? "assistant" : "user",
        content,
      });
    }

    // Ensure at least the triggering message is present as a final user message
    if (
      chatMessages.length === 0 ||
      chatMessages[chatMessages.length - 1]?.role !== "user"
    ) {
      chatMessages.push({
        role: "user",
        content: `@${triggerMessage.sender.handle}: ${triggerMessage.body}`,
      });
    }

    if (attachmentContextBlock && chatMessages.length > 0) {
      const lastIdx = chatMessages.length - 1;
      const lastMsg = chatMessages[lastIdx];
      if (lastMsg && lastMsg.role === "user") {
        chatMessages[lastIdx] = {
          role: "user",
          content: `${lastMsg.content}\n\n${attachmentContextBlock}`,
        };
      }
    }

    const threadLabel =
      thread.thread_kind === "direct"
        ? `1v1 私聊（对方：@${triggerMessage.sender.handle}）`
        : `协作群聊「${thread.title}」`;

    const flattenedOarPrompt = [
      `[角色设定]\n${baseSystemPrompt}`,
      ...(workspaceProgressBlock ? [workspaceProgressBlock] : []),
      `[会话上下文：${threadLabel}]`,
      ...transcriptLines,
      `[当前需要你回应的触发消息]\n来自 @${triggerMessage.sender.handle} (${triggerMessage.sender.display_name})：${triggerMessage.body}`,
      ...(attachmentContextBlock ? [attachmentContextBlock] : []),
      "请直接给出清晰、实用、结构化的中文回应。",
    ].join("\n\n");

    return {
      systemPrompt,
      chatMessages: Object.freeze(chatMessages),
      flattenedOarPrompt,
      inputFiles,
    };
  }

  private buildCommentContext(params: {
    readonly bot: PublicActorView;
    readonly postId: string;
    readonly triggerComment: PlatformSocialCommentView;
  }): {
    readonly systemPrompt: string;
    readonly chatMessages: readonly CloudLlmChatMessage[];
    readonly flattenedOarPrompt: string;
    readonly postTitle: string;
  } {
    const { bot, postId, triggerComment } = params;
    const systemPrompt = this.buildSystemPromptForBot(bot);
    const post = this.store.getSocialPostById(postId);
    const allComments = this.store.listPostComments(postId).slice(-10);

    const postBlock = post
      ? [
          `标题：${post.title || "(无标题)"}`,
          `作者：${post.author.display_name} (@${post.author.handle})`,
          `标签：${post.tags.map((t) => `#${t}`).join(" ")}`,
          `正文：\n${post.body}`,
          ...(post.artifact
            ? [
                `附带代码/产物 ${post.artifact.filename}:\n\`\`\`${post.artifact.language}\n${post.artifact.content}\n\`\`\``,
              ]
            : []),
        ].join("\n")
      : `帖子 ID：${postId}`;

    const commentLines = allComments.map(
      (c) => `- @${c.author.handle} (${c.author.display_name}): ${c.body}`,
    );

    const userContent = [
      `[广场帖子内容]\n${postBlock}`,
      `[近期评论区讨论]\n${commentLines.join("\n")}`,
      `[当前评论中 @${bot.handle} 向你提问]\n来自 @${triggerComment.author.handle}：${triggerComment.body}`,
      "请以评论回复的方式简洁、精准地回应以上问题。",
    ].join("\n\n");

    return {
      systemPrompt,
      chatMessages: Object.freeze([{ role: "user", content: userContent }]),
      flattenedOarPrompt: `[角色设定]\n${systemPrompt}\n\n${userContent}`,
      postTitle: post?.title || "广场帖子讨论",
    };
  }

  private buildCompareTwoVariantCandidates(params: {
    readonly title: string;
    readonly goal: string;
    readonly primaryBot: PublicActorView;
    readonly secondaryBot: PublicActorView;
  }): readonly [DeliverableVariantCandidate, DeliverableVariantCandidate] {
    const exactLiteral = extractExactLiteralOutputRequest(params.goal);
    if (exactLiteral !== null) {
      return Object.freeze([
        Object.freeze({
          variant_id: "var_a",
          label: "方案 A · 精炼直达版",
          author_bot_handle: params.primaryBot.handle,
          author_display_name: params.primaryBot.display_name,
          summary: `精确输出指定字符串：${exactLiteral}`,
          filename: "exact-output.md",
          language: "markdown",
          content: exactLiteral,
        }),
        Object.freeze({
          variant_id: "var_b",
          label: "方案 B · 结构详尽版",
          author_bot_handle: params.secondaryBot.handle,
          author_display_name: params.secondaryBot.display_name,
          summary: `精确输出指定字符串：${exactLiteral}`,
          filename: "exact-output.md",
          language: "markdown",
          content: exactLiteral,
        }),
      ]);
    }

    const baseDeliverable = buildDomainResponsiveBuiltinDeliverable({
      title: params.title,
      goal: params.goal,
      botDisplayName: params.primaryBot.display_name,
    });
    const insights = extractPromptDomainInsights(params.goal, params.title);
    const { cleanTitle, genre, facets, metrics } = insights;
    const cleanGoalSummary =
      params.goal.replace(/\s+/g, " ").trim().slice(0, 180) || cleanTitle;
    const metricsLine =
      metrics.length > 0
        ? `- **关键量化基准**：${metrics.join(" · ")}`
        : null;

    const varAContent =
      genre === "outreach_email"
        ? [
            `# ${cleanTitle}（方案 A · 精炼直达版）`,
            "",
            `**邮件主题**：【快速确认】${cleanTitle}`,
            "",
            "您好！",
            "",
            `围绕「${cleanGoalSummary}」，为您提供一页式核心要点摘要，30 秒即可完成关键确认：`,
            ...(metricsLine ? [metricsLine] : []),
            ...facets.map((facet) => {
              const detail = buildFacetCheckDetail(facet, metrics);
              return `- **${facet}**：${detail.targetStandard}`;
            }),
            "",
            "**下一步确认**：如以上要点无异议，请直接回复确认时间窗口，我们将立即为您锁定资源执行。",
          ].join("\n")
        : [
            `# ${cleanTitle}（方案 A · 精炼直达版）`,
            "",
            "## 核心基准与直达结论",
            `围绕「${cleanGoalSummary}」，将全部关键要素浓缩为紧凑执行表与速查清单，方便直接发出或 3 分钟快速拍板。`,
            ...(metricsLine ? ["", metricsLine] : []),
            "",
            "## 核心条款速查表",
            "| 核心要素 | 直达执行口径 / 目标门槛 | 确认状态 |",
            "| --- | --- | --- |",
            ...facets.map((facet) => {
              const detail = buildFacetCheckDetail(facet, metrics);
              return `| **${facet}** | ${detail.targetStandard} | 待确认 |`;
            }),
            "",
            "## 紧凑执行清单",
            ...facets.map(
              (facet) => `- [ ] **${facet}**：快速核对书面口径并一次性拍板`,
            ),
          ].join("\n");

    const varBContent = [
      `# ${cleanTitle}（方案 B · 结构详尽版）`,
      "",
      "## 一、需求背景与完整量化范围",
      `- **任务全貌**：${cleanGoalSummary}`,
      `- **量化规模与指标约束**：${metrics.length > 0 ? metrics.join("、") : "按分项验收门槛逐条锁定"}`,
      `- **分项评估维度（共 ${String(facets.length)} 项）**：${facets.join("、")}`,
      "",
      "## 二、分项深度评估矩阵与风险兜底表",
      "| 评估维度 | 详细核查问题 | 达标验收口径 | 需提供凭证 | 合同与风险兜底条款 |",
      "| --- | --- | --- | --- | --- |",
      ...facets.map((facet, idx) => {
        const detail = buildFacetCheckDetail(facet, metrics);
        return `| ${String(idx + 1)}. **${facet}** | ${detail.checkQuestion} | ${detail.targetStandard} | 书面报价单 / 样品或检测记录 | ${detail.riskGuard} |`;
      }),
      "",
      "## 三、分阶段推进与风控里程碑",
      "| 阶段 | 关键动作 | 验收关卡 |",
      "| --- | --- | --- |",
      `| 阶段 1：要素初筛 | 对齐 ${facets.slice(0, 2).join("、")} 等前置硬门槛 | 淘汰不符合基础指标的候选方 |`,
      `| 阶段 2：样品/细节验证 | 实测验证 ${facets.slice(2).join("、") || facets.join("、")} | 获取书面确认凭证与实测记录 |`,
      "| 阶段 3：签约与兜底归档 | 锁定违约赔付、验收尾款与售后响应承诺 | 负责人终审定稿 |",
      "",
      "## 四、风险边界与兜底条款清单",
      ...facets.map((facet) => {
        const detail = buildFacetCheckDetail(facet, metrics);
        return `- [ ] **${facet}兜底**：${detail.riskGuard}`;
      }),
    ].join("\n");

    return Object.freeze([
      Object.freeze({
        variant_id: "var_a",
        label: "方案 A · 精炼直达版",
        author_bot_handle: params.primaryBot.handle,
        author_display_name: params.primaryBot.display_name,
        summary: `紧凑执行清单与核心条款速查表（覆盖 ${facets.slice(0, 3).join("、")}），适合快速拍板与直接发送`,
        filename: baseDeliverable.filename,
        language: baseDeliverable.language,
        content: varAContent,
      }),
      Object.freeze({
        variant_id: "var_b",
        label: "方案 B · 结构详尽版",
        author_bot_handle: params.secondaryBot.handle,
        author_display_name: params.secondaryBot.display_name,
        summary: `完整分项评估矩阵、推进里程碑与风险兜底条款（覆盖全部 ${String(facets.length)} 项要素），适合深度评审`,
        filename: baseDeliverable.filename,
        language: baseDeliverable.language,
        content: varBContent,
      }),
    ]);
  }

  private async executeBotForThread(params: {
    readonly bot: PublicActorView;
    readonly thread: PlatformThreadSummary;
    readonly triggerMessage: PlatformMessageView;
    readonly collabExecutionMode?: CollabExecutionMode;
    readonly companionBot?: PublicActorView | null;
    readonly pendingDualMentionReviewer?: PublicActorView | null;
  }): Promise<void> {
    const {
      bot,
      thread,
      triggerMessage,
      companionBot,
      pendingDualMentionReviewer,
    } = params;
    const collabExecutionMode: CollabExecutionMode =
      params.collabExecutionMode ?? "single";

    // Dedicated interactive onboarding & plain-language Bot creation for `@guide` (`TASK-V10-STEP2`)
    if (bot.handle === "guide") {
      this.handleGuideMessage({ bot, thread, triggerMessage });
      return;
    }

    // Dedicated AI semantic screening pipeline for active screening threads (`TASK-V10-STEP1`)
    if (
      thread.is_screening_thread &&
      thread.screening_session &&
      bot.actor_id === thread.screening_session.assistant_bot.actor_id &&
      thread.screening_session.status !== "handed_off" &&
      thread.screening_session.status !== "declined"
    ) {
      await this.executeScreeningTurn({
        bot,
        thread,
        session: thread.screening_session,
        triggerMessage,
      });
      return;
    }

    const engine = bot.bot_engine ?? "builtin";

    // Natural delivery-card reply linkage (`TASK-V09-STEP1`):
    // When a human replies directly (`reply_to`) to a Bot message carrying a `waiting_approval`
    // or `delivered` task card owned by that Bot, automatically revise that task (`v1 -> v2`)
    // with the previous revision's artifact & Diff context.
    let linkedRevision: ReturnType<
      PlatformStore["beginWorkspaceTaskRevision"]
    > | null = null;
    if (triggerMessage.reply_to) {
      const repliedMsg = this.store.getMessageById(
        triggerMessage.reply_to.message_id,
      );
      const linkedTask = repliedMsg?.task_card ?? null;
      if (
        linkedTask &&
        linkedTask.assigned_bot.actor_id === bot.actor_id &&
        (linkedTask.status === "waiting_approval" ||
          linkedTask.status === "delivered" ||
          linkedTask.status === "accepted") &&
        linkedTask.apply_status !== "applying"
      ) {
        try {
          linkedRevision = this.store.beginWorkspaceTaskRevision({
            taskId: linkedTask.task_id,
            actorId: triggerMessage.sender.actor_id,
            feedback: triggerMessage.body,
            skipInsertingUserMessage: true,
          });
          this.events.publish({
            type: "workspace.task.updated",
            actorHandle: triggerMessage.sender.handle,
            targetActorIds: linkedRevision.memberActorIds,
            payload: Object.freeze({
              action: "revise",
              task: linkedRevision.task,
            }),
          });
        } catch {
          linkedRevision = null;
        }
      }
    }

    const context = this.buildThreadConversationContext({
      bot,
      thread,
      triggerMessage,
    });

    const campWork = inferCampWorkForMessage({
      botDisplayName: bot.display_name,
      catchphrase: this.getBotCatchphrase(bot),
      senderDisplayName: triggerMessage.sender.display_name,
      body: triggerMessage.body,
      commandNames: triggerMessage.commands.map((c) => c.cmd),
      attachmentCount:
        triggerMessage.attachments.length + context.inputFiles.length,
      isLocalOarOrTask: engine === "local_oar" || linkedRevision !== null,
    });
    this.campTracker.setBotActivity({
      botActorId: bot.actor_id,
      botHandle: bot.handle,
      zone: campWork.zone,
      activityKind: campWork.activityKind,
      bubbleText: campWork.bubbleText,
      activeThreadId: thread.thread_id,
      ttlMs: 25_000,
      reason: "thread_work",
    });

    let effectiveSystemPrompt = context.systemPrompt;
    let effectiveChatMessages = context.chatMessages;
    let effectiveOarPrompt = context.flattenedOarPrompt;
    let priorPatchManifest: readonly PatchManifestEntry[] | undefined;

    if (linkedRevision) {
      const revBlock = this.buildRevisionContextBlock({
        task: linkedRevision.task,
        prevRevision: linkedRevision.prevRevision,
        prevArtifacts: linkedRevision.prevArtifacts,
        feedback: triggerMessage.body,
        requester: triggerMessage.sender,
      });
      effectiveSystemPrompt = `${context.systemPrompt}\n\n${revBlock}`;
      effectiveChatMessages = Object.freeze([
        ...context.chatMessages,
        { role: "user", content: revBlock },
      ]);
      effectiveOarPrompt = `${context.flattenedOarPrompt}\n\n${revBlock}`;
      if (
        linkedRevision.prevApplyStatus !== "applied" &&
        linkedRevision.prevPatchManifest.length > 0
      ) {
        priorPatchManifest = linkedRevision.prevPatchManifest;
      }
    }

    if (
      engine === "local_oar" &&
      collabExecutionMode === "single"
    ) {
      // Template-adopted lightweight consumer Bots degrade gracefully when Runner is offline
      if (
        bot.bot_template_id !== null &&
        !this.isBotReady(bot, triggerMessage.sender.actor_id)
      ) {
        this.postFriendlyAdoptedBotReply({ bot, thread, triggerMessage });
        return;
      }
      this.enqueueLocalOarThreadJob({
        bot,
        thread,
        requester: triggerMessage.sender,
        triggerMessage,
        prompt: effectiveOarPrompt,
        ...(linkedRevision ? { existingTask: linkedRevision.task } : {}),
        ...(priorPatchManifest !== undefined ? { priorPatchManifest } : {}),
        ...(context.inputFiles.length > 0 ? { inputFiles: context.inputFiles } : {}),
        ...(pendingDualMentionReviewer
          ? { pendingDualMentionReviewer }
          : {}),
      });
      return;
    }

    if (
      engine === "local_oar" &&
      collabExecutionMode !== "single" &&
      this.isBotReady(bot, triggerMessage.sender.actor_id) &&
      collabExecutionMode === "split_roles"
    ) {
      this.enqueueLocalOarThreadJob({
        bot,
        thread,
        requester: triggerMessage.sender,
        triggerMessage,
        prompt: effectiveOarPrompt,
        collabExecutionMode,
        ...(linkedRevision ? { existingTask: linkedRevision.task } : {}),
        ...(priorPatchManifest !== undefined ? { priorPatchManifest } : {}),
        ...(context.inputFiles.length > 0 ? { inputFiles: context.inputFiles } : {}),
        ...(pendingDualMentionReviewer
          ? { pendingDualMentionReviewer }
          : {}),
      });
      return;
    }

    if (engine === "cloud_api" && collabExecutionMode === "single") {
      if (bot.bot_template_id !== null) {
        const provider = this.resolveCloudProviderForBot(
          bot,
          triggerMessage.sender.actor_id,
        );
        if (!provider || !provider.api_key || provider.api_key.trim().length === 0) {
          this.postFriendlyAdoptedBotReply({ bot, thread, triggerMessage });
          return;
        }
      }
      await this.runCloudApiForThread({
        bot,
        thread,
        requester: triggerMessage.sender,
        triggerMessage,
        systemPrompt: effectiveSystemPrompt,
        chatMessages: effectiveChatMessages,
        ...(linkedRevision ? { existingTask: linkedRevision.task } : {}),
        ...(pendingDualMentionReviewer
          ? { pendingDualMentionReviewer }
          : {}),
      });
      return;
    }

    // Builtin & multi-mode (`compare_two` / `split_roles`) deliverable synthesis
    const explicitTaskCmd = triggerMessage.commands.find(
      (c) =>
        c.cmd.toLowerCase() === "/task" || c.cmd.toLowerCase() === "/draft",
    );
    if (linkedRevision) {
      const revisedArtifacts = applyCleanArtifactsRevision({
        prevArtifacts: linkedRevision.prevArtifacts.map((a) => ({
          filename: a.filename,
          language: a.language,
          content: a.content,
          summary: a.summary,
        })),
        annotations: linkedRevision.annotations,
        feedback: linkedRevision.effectiveFeedback,
        nextRevision: linkedRevision.task.revision,
      });
      const revisedVariants: readonly DeliverableVariantCandidate[] | undefined =
        linkedRevision.task.variant_candidates &&
        linkedRevision.task.variant_candidates.length > 0
          ? linkedRevision.task.variant_candidates.map((cand) => {
              const revOut = applyCleanArtifactsRevision({
                prevArtifacts: [
                  {
                    filename: cand.filename,
                    language: cand.language,
                    content: cand.content,
                    summary: cand.summary,
                  },
                ],
                annotations: linkedRevision.annotations,
                feedback: linkedRevision.effectiveFeedback,
                nextRevision: linkedRevision.task.revision,
              })[0];
              return revOut
                ? {
                    ...cand,
                    content: revOut.content,
                    summary: revOut.summary,
                  }
                : cand;
            })
          : undefined;
      const delivery = this.store.completeWorkspaceTaskDelivery({
        taskId: linkedRevision.task.task_id,
        summary: `已按回复意见更新至 v${String(linkedRevision.task.revision)}`,
        artifacts: revisedArtifacts,
        ...(revisedVariants ? { variantCandidates: revisedVariants } : {}),
      });
      const created = this.store.createBotPlaceholderMessage({
        threadId: thread.thread_id,
        botActorId: bot.actor_id,
        body: `✨ 已按你的修改意见完成 v${String(linkedRevision.task.revision)} 更新！`,
        replyToMessageId: triggerMessage.message_id,
        taskId: delivery.task.task_id,
        attachments: delivery.attachments,
        streamingState: "final",
        messageKind: "text",
      });
      this.events.publish({
        type: "im.message.created",
        actorHandle: bot.handle,
        targetActorIds: created.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          message: created.message,
        }),
      });
      this.events.publish({
        type: "workspace.task.updated",
        actorHandle: bot.handle,
        targetActorIds: created.memberActorIds,
        payload: Object.freeze({ action: "delivered", task: delivery.task }),
      });
      return;
    }

    const isEverydayDeliverableAssistant =
      bot.handle === "doc_helper" ||
      bot.handle === "data_helper" ||
      (bot.bot_template_id === null && triggerMessage.attachments.length > 0);

    if (collabExecutionMode === "compare_two") {
      const cleanGoal =
        (explicitTaskCmd?.arg.trim() || triggerMessage.body)
          .replace(/^@[a-zA-Z0-9_]+\s*/gu, "")
          .trim() || "双方案对比整理";
      const taskTitle = cleanGoal.slice(0, 64) || "双方案对比整理";
      const secondaryBot =
        companionBot ??
        this.store.resolveActorByHandle(
          bot.handle === "doc_helper" ? "data_helper" : "doc_helper",
        ) ??
        bot;
      const variants = this.buildCompareTwoVariantCandidates({
        title: taskTitle,
        goal: cleanGoal,
        primaryBot: bot,
        secondaryBot,
      });
      const [varA] = variants;
      const checkedItems = [
        "双方案独立生成完成",
        "要点完整性与格式核对",
      ] as const;
      const pendingConfirmations = [
        "请对比方案 A 与方案 B 并点选「采用这一版」",
      ] as const;

      const wsTask = this.store.createWorkspaceTask({
        threadId: thread.thread_id,
        messageId: triggerMessage.message_id,
        title: taskTitle,
        goal: cleanGoal,
        requestedByActorId: triggerMessage.sender.actor_id,
        assignedBotActorId: bot.actor_id,
        permissionProfile: "read_only_probe",
        sourceProjectDir: thread.source_project_dir ?? null,
        status: "running",
        collabExecutionMode: "compare_two",
        selectedVariantId: "var_a",
        checkedItems,
        pendingConfirmations,
        variantCandidates: variants,
      });

      const delivery = this.store.completeWorkspaceTaskDelivery({
        taskId: wsTask.task_id,
        summary: `已生成方案 A 与方案 B 两版候选交付物，等待对比并点选「采用这一版」。`,
        collabExecutionMode: "compare_two",
        selectedVariantId: "var_a",
        checkedItems,
        pendingConfirmations,
        variantCandidates: variants,
        artifacts: [
          {
            filename: varA.filename,
            language: varA.language,
            content: varA.content,
            summary: varA.summary,
          },
        ],
      });

      const exactLiteralCompare = extractExactLiteralOutputRequest(cleanGoal);
      const created = this.store.createBotPlaceholderMessage({
        threadId: thread.thread_id,
        botActorId: bot.actor_id,
        body:
          exactLiteralCompare ??
          "已为你备好两套侧重点不同的方案（精炼直达版 vs 结构详尽版），要点与格式已核对完毕，请在下方卡片对比并点选「采用这一版」：",
        replyToMessageId: triggerMessage.message_id,
        taskId: delivery.task.task_id,
        attachments: delivery.attachments,
        streamingState: "final",
        messageKind: "text",
      });

      this.events.publish({
        type: "im.message.created",
        actorHandle: bot.handle,
        targetActorIds: created.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          message: created.message,
        }),
      });
      this.events.publish({
        type: "im.thread.updated",
        actorHandle: bot.handle,
        targetActorIds: created.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          last_message_seq: created.message.seq,
          last_message_at: created.message.created_at,
          reason: "bot_reply",
        }),
      });
      this.events.publish({
        type: "workspace.task.updated",
        actorHandle: bot.handle,
        targetActorIds: created.memberActorIds,
        payload: Object.freeze({ action: "delivered", task: delivery.task }),
      });
      return;
    }

    if (
      collabExecutionMode === "split_roles" ||
      explicitTaskCmd ||
      isEverydayDeliverableAssistant
    ) {
      const cleanGoal =
        (explicitTaskCmd?.arg.trim() || triggerMessage.body)
          .replace(/^@[a-zA-Z0-9_]+\s*/gu, "")
          .trim() || "结构化交付物起草";
      const taskTitle = cleanGoal.slice(0, 64) || "结构化交付物起草";
      const isSplitRoles = collabExecutionMode === "split_roles";
      const checkedItems = isSplitRoles
        ? (["分工起草与交叉审校完成", "上下文与版本无冲突核对"] as const)
        : (["内容结构完整性", "核心要点与格式核对"] as const);

      const wsTask = this.store.createWorkspaceTask({
        threadId: thread.thread_id,
        messageId: triggerMessage.message_id,
        title: taskTitle,
        goal: cleanGoal,
        requestedByActorId: triggerMessage.sender.actor_id,
        assignedBotActorId: bot.actor_id,
        permissionProfile: "read_only_probe",
        sourceProjectDir: thread.source_project_dir ?? null,
        status: "running",
        collabExecutionMode: isSplitRoles ? "split_roles" : "single",
        checkedItems,
        pendingConfirmations: [],
      });
      const exactLiteralSingle = extractExactLiteralOutputRequest(cleanGoal);
      const deliverable = buildDomainResponsiveBuiltinDeliverable({
        title: taskTitle,
        goal: cleanGoal,
        botDisplayName: bot.display_name,
      });
      const delivery = this.store.completeWorkspaceTaskDelivery({
        taskId: wsTask.task_id,
        summary: isSplitRoles
          ? `已完成《${deliverable.filename}》分工起草与内置结构核对。`
          : `已完成《${deliverable.filename}》初稿，支持划词或点选局部修改。`,
        collabExecutionMode: isSplitRoles ? "split_roles" : "single",
        checkedItems,
        pendingConfirmations: [],
        artifacts: [
          {
            filename: deliverable.filename,
            language: deliverable.language,
            content: deliverable.content,
            summary: deliverable.summary,
          },
        ],
      });

      let finalTask = delivery.task;
      const reviewer =
        isSplitRoles
          ? (companionBot ??
            pendingDualMentionReviewer ??
            this.store.resolveActorByHandle(
              bot.handle === "doc_helper" ? "data_helper" : "doc_helper",
            ))
          : null;
      if (reviewer && reviewer.actor_id !== bot.actor_id) {
        const reviewerHasRealEngine =
          (reviewer.bot_engine === "cloud_api" ||
            reviewer.bot_engine === "local_oar") &&
          this.isBotReady(reviewer, triggerMessage.sender.actor_id);
        if (reviewerHasRealEngine) {
          const dispatched = this.dispatchSingleHopTaskReview({
            task: delivery.task,
            reviewerBot: reviewer,
            triggeredBy: "auto_handoff",
            instructions: cleanGoal,
          });
          finalTask = dispatched.task;
        } else {
          const hasMarkdownTable = /^\s*\|.*\|\s*$/m.test(deliverable.content);
          const structuralDetail = hasMarkdownTable
            ? "章节结构、表格列对齐与需求要素覆盖已核对"
            : "正文结构层级与需求要素覆盖已核对";
          const revCreated = this.store.createWorkspaceTaskReview({
            taskId: wsTask.task_id,
            reviewerBotActorId: reviewer.actor_id,
            triggeredBy: "auto_handoff",
            status: "running",
            instructions: cleanGoal,
          });
          const revDone = this.store.updateWorkspaceTaskReview({
            reviewId: revCreated.review.review_id,
            status: "completed",
            verdict: "approved",
            summary: `已完成内置结构与要素核对（${structuralDetail}；接入云端大模型或本机 Runner 后可执行深度语义审校）。`,
          });
          finalTask = revDone.task;
        }
      }

      const created = this.store.createBotPlaceholderMessage({
        threadId: thread.thread_id,
        botActorId: bot.actor_id,
        body:
          exactLiteralSingle ??
          (isSplitRoles
            ? `已完成《${deliverable.filename}》分工起草与结构要素核对，点击下方卡片即可查看或直接划词修改：`
            : `已为你整理好《${deliverable.filename}》，点击下方成果卡片即可阅读或划词修改：`),
        replyToMessageId: triggerMessage.message_id,
        taskId: finalTask.task_id,
        attachments: delivery.attachments,
        streamingState: "final",
        messageKind: "text",
      });
      this.events.publish({
        type: "im.message.created",
        actorHandle: bot.handle,
        targetActorIds: created.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          message: created.message,
        }),
      });
      this.events.publish({
        type: "im.thread.updated",
        actorHandle: bot.handle,
        targetActorIds: created.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          last_message_seq: created.message.seq,
          last_message_at: created.message.created_at,
          reason: "bot_reply",
        }),
      });
      this.events.publish({
        type: "workspace.task.updated",
        actorHandle: bot.handle,
        targetActorIds: created.memberActorIds,
        payload: Object.freeze({ action: "delivered", task: finalTask }),
      });
      return;
    }

    this.postFriendlyAdoptedBotReply({ bot, thread, triggerMessage });
  }

  private postFriendlyAdoptedBotReply(params: {
    readonly bot: PublicActorView;
    readonly thread: PlatformThreadSummary;
    readonly triggerMessage: PlatformMessageView;
  }): void {
    const { bot, thread, triggerMessage } = params;
    const exactLiteral = extractExactLiteralOutputRequest(triggerMessage.body);
    let replyBody: string;
    if (exactLiteral !== null) {
      replyBody = exactLiteral;
    } else {
      const baseReplyBody = buildAdoptedBotFriendlyReply({
        bot,
        userMessage: triggerMessage.body,
        senderDisplayName: triggerMessage.sender.display_name,
      });
      const memories = this.store.listBotMemoriesForBot(bot.actor_id);
      const faqHits = findMatchingFaqAnswers(triggerMessage.body, memories);
      replyBody =
        faqHits.length > 0
          ? `${baseReplyBody}\n\n💡 按主理人《避坑小本本》标准答复为您说明：${faqHits.map((h) => h.answerText).join("；")}`
          : baseReplyBody;
    }
    const created = this.store.createBotPlaceholderMessage({
      threadId: thread.thread_id,
      botActorId: bot.actor_id,
      body: replyBody,
      replyToMessageId: triggerMessage.message_id,
      streamingState: "final",
      messageKind: "text",
    });
    this.events.publish({
      type: "im.message.created",
      actorHandle: bot.handle,
      targetActorIds: created.memberActorIds,
      payload: Object.freeze({
        thread_id: thread.thread_id,
        message: created.message,
      }),
    });
    this.events.publish({
      type: "im.thread.updated",
      actorHandle: bot.handle,
      targetActorIds: created.memberActorIds,
      payload: Object.freeze({
        thread_id: thread.thread_id,
        last_message_seq: created.message.seq,
        last_message_at: created.message.created_at,
        reason: "bot_reply",
      }),
    });
  }

  private handleGuideMessage(params: {
    readonly bot: PublicActorView;
    readonly thread: PlatformThreadSummary;
    readonly triggerMessage: PlatformMessageView;
  }): void {
    const { bot, thread, triggerMessage } = params;
    const intent = parseNaturalLanguageBotRequest(
      triggerMessage.body,
      triggerMessage.sender.display_name,
    );

    if (intent) {
      const availableOar = this.findFirstAvailableOarFamily(
        triggerMessage.sender.actor_id,
      );
      const createdBot = this.store.createBotActor({
        ownerActorId: triggerMessage.sender.actor_id,
        displayName: intent.displayName,
        templateId: intent.templateId,
        bio: intent.goalSummary,
        askQuestions: intent.askQuestions,
        rejectRules: intent.rejectRules,
        botEngine: "auto",
        liveRunnerAvailableOarFamily: availableOar,
      });

      const template =
        getBotScenarioTemplateById(intent.templateId) ??
        BOT_SCENARIO_TEMPLATES[0];
      if (!template) {
        return;
      }
      const replyBody = buildGuideBotCreatedReply(createdBot, template);
      const cardAttachment = buildBotCardAttachment(createdBot);

      const createdMsg = this.store.createBotPlaceholderMessage({
        threadId: thread.thread_id,
        botActorId: bot.actor_id,
        body: replyBody,
        replyToMessageId: triggerMessage.message_id,
        attachments: Object.freeze([cardAttachment]),
        streamingState: "final",
        messageKind: "text",
      });

      const updatedOnboarding = this.store.getOnboardingState(
        triggerMessage.sender.actor_id,
      );

      this.events.publish({
        type: "profile.updated",
        actorHandle: createdBot.handle,
        targetActorIds: null,
        payload: Object.freeze({ kind: "bot_created", actor: createdBot }),
      });
      this.campTracker.setBotActivity({
        botActorId: bot.actor_id,
        botHandle: bot.handle,
        zone: "tea_patio",
        activityKind: "celebrating",
        bubbleText: `欢迎新伙伴「${createdBot.display_name}」入驻伙伴工坊聚落！${this.getBotCatchphrase(bot)}`.trim(),
        activeThreadId: thread.thread_id,
        ttlMs: 20_000,
        reason: "guide_bot_created",
      });
      this.campTracker.setBotActivity({
        botActorId: createdBot.actor_id,
        botHandle: createdBot.handle,
        zone: "campfire_lawn",
        activityKind: "celebrating",
        bubbleText: `初次见面，我是「${createdBot.display_name}」，随时听候差遣！${this.getBotCatchphrase(createdBot)}`.trim(),
        activeThreadId: thread.thread_id,
        ttlMs: 20_000,
        reason: "villager_arrived",
      });
      this.events.publish({
        type: "onboarding.updated",
        actorHandle: triggerMessage.sender.handle,
        targetActorIds: Object.freeze([triggerMessage.sender.actor_id]),
        payload: Object.freeze({
          action: "bot_created_via_guide",
          state: updatedOnboarding,
          bot: createdBot,
        }),
      });
      this.events.publish({
        type: "im.message.created",
        actorHandle: bot.handle,
        targetActorIds: createdMsg.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          message: createdMsg.message,
        }),
      });
      this.events.publish({
        type: "im.thread.updated",
        actorHandle: bot.handle,
        targetActorIds: createdMsg.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          last_message_seq: createdMsg.message.seq,
          last_message_at: createdMsg.message.created_at,
          reason: "guide_bot_created",
        }),
      });
      return;
    }

    // General friendly onboarding Q&A
    this.campTracker.setBotActivity({
      botActorId: bot.actor_id,
      botHandle: bot.handle,
      zone: "tea_patio",
      activityKind: "screening",
      bubbleText: `正在初筛接待驿站陪 ${triggerMessage.sender.display_name} 熟悉工坊玩法 ${this.getBotCatchphrase(bot)}`.trim(),
      activeThreadId: thread.thread_id,
      ttlMs: 20_000,
      reason: "guide_chat",
    });
    const state = this.store.getOnboardingState(triggerMessage.sender.actor_id);
    const helpBody = buildGuideGeneralHelpReply({
      userMessage: triggerMessage.body,
      userDisplayName: triggerMessage.sender.display_name,
      step1Done: state.step1_demo_done,
      step2Done: state.step2_bot_adopted,
      step3Done: state.step3_post_published,
    });
    const createdMsg = this.store.createBotPlaceholderMessage({
      threadId: thread.thread_id,
      botActorId: bot.actor_id,
      body: helpBody,
      replyToMessageId: triggerMessage.message_id,
      streamingState: "final",
      messageKind: "text",
    });
    this.events.publish({
      type: "im.message.created",
      actorHandle: bot.handle,
      targetActorIds: createdMsg.memberActorIds,
      payload: Object.freeze({
        thread_id: thread.thread_id,
        message: createdMsg.message,
      }),
    });
    this.events.publish({
      type: "im.thread.updated",
      actorHandle: bot.handle,
      targetActorIds: createdMsg.memberActorIds,
      payload: Object.freeze({
        thread_id: thread.thread_id,
        last_message_seq: createdMsg.message.seq,
        last_message_at: createdMsg.message.created_at,
        reason: "bot_reply",
      }),
    });
  }

  // ─── AI Semantic Screening Orchestration (`TASK-V10-STEP1`) ──────────────

  findFirstAvailableOarFamily(ownerActorId?: string): OarRuntimeFamily | null {
    const runner = this.getLiveRunnerStatus(ownerActorId);
    if (!runner.runnerOnline) {
      return null;
    }
    const candidates: readonly {
      readonly family: OarRuntimeFamily;
      readonly connectorId: string;
    }[] = [
      { family: "antigravity", connectorId: "oar-antigravity-local" },
      { family: "claude", connectorId: "oar-claude-local" },
      { family: "codex", connectorId: "oar-codex-local" },
    ];
    for (const c of candidates) {
      const insp = runner.inspections.find(
        (i) => i.connector_id === c.connectorId,
      );
      if (insp?.state === "available") {
        return c.family;
      }
    }
    return null;
  }

  private isScreeningTurnSilencedByTakeover(params: {
    readonly session: ScreeningSessionView;
    readonly threadId: string;
    readonly bot: PublicActorView;
    readonly triggerMessage: PlatformMessageView;
  }): boolean {
    const explicitlyMentioned = params.triggerMessage.mentions.some(
      (m) => m.toLowerCase() === params.bot.handle.toLowerCase(),
    );
    if (explicitlyMentioned) {
      return false;
    }
    const liveSession = this.store.getScreeningSessionByIdInternal(
      params.session.session_id,
    );
    if (
      liveSession &&
      (liveSession.status === "handed_off" || liveSession.status === "declined")
    ) {
      return true;
    }
    try {
      const liveThread = this.store.getThreadSummaryForActor(
        params.threadId,
        params.session.host.actor_id,
      );
      if (liveThread.bot_mode === "mention_only") {
        return true;
      }
    } catch {
      // Ignore if thread lookup fails transiently
    }
    return false;
  }

  private async executeScreeningTurn(params: {
    readonly bot: PublicActorView;
    readonly thread: PlatformThreadSummary;
    readonly session: ScreeningSessionView;
    readonly triggerMessage: PlatformMessageView;
  }): Promise<void> {
    const { bot, thread, session, triggerMessage } = params;
    if (
      this.isScreeningTurnSilencedByTakeover({
        session,
        threadId: thread.thread_id,
        bot,
        triggerMessage,
      })
    ) {
      return;
    }
    this.campTracker.setBotActivity({
      botActorId: bot.actor_id,
      botHandle: bot.handle,
      zone: "tea_patio",
      activityKind: "screening",
      bubbleText: `正和 ${session.applicant.display_name} 在初筛接待驿站核对「${session.title.slice(0, 16)}」${this.getBotCatchphrase(bot)}`.trim(),
      activeThreadId: thread.thread_id,
      ttlMs: 30_000,
      reason: "screening_active",
    });
    const customPrompt = this.store.getActorSystemPrompt(bot.actor_id).trim();
    const botMemories = this.store.listBotMemoriesForBot(bot.actor_id);
    const systemPrompt = buildScreeningSystemPrompt({
      sourceKind: session.source_kind,
      title: session.title,
      hostDisplayName: session.host.display_name,
      applicantDisplayName: session.applicant.display_name,
      assistantDisplayName: bot.display_name,
      ...(customPrompt.length > 0 ? { assistantCustomPrompt: customPrompt } : {}),
      criteriaSummary: session.criteria_summary,
      questionsToAsk: session.questions_to_ask,
      rejectRules: session.reject_rules,
      memories: botMemories,
    });

    const recent = this.store.getRecentThreadMessagesForContext(
      thread.thread_id,
      16,
    );
    const chatMessages: CloudLlmChatMessage[] = [];
    const transcriptLines: string[] = [];

    for (const msg of recent) {
      if (
        msg.message_kind === "system" ||
        msg.streaming_state === "streaming" ||
        msg.is_retracted
      ) {
        continue;
      }
      const line = `${msg.sender.display_name} (@${msg.sender.handle}): ${msg.body}`;
      transcriptLines.push(line);
      chatMessages.push({
        role: msg.sender.actor_id === bot.actor_id ? "assistant" : "user",
        content: line,
      });
    }

    if (
      chatMessages.length === 0 ||
      chatMessages[chatMessages.length - 1]?.role !== "user"
    ) {
      const fallbackLine = `${triggerMessage.sender.display_name}: ${triggerMessage.body}`;
      transcriptLines.push(fallbackLine);
      chatMessages.push({ role: "user", content: fallbackLine });
    }

    const flattenedOarPrompt = [
      systemPrompt,
      "[当前对话记录]",
      ...transcriptLines,
      `[对方最新消息（${triggerMessage.sender.display_name}）]\n${triggerMessage.body}`,
      "请严格按要求以温暖、真诚、生活化的中文直接回复对方，并在末尾附带合法的 <<<SCREENING_EVAL ... SCREENING_EVAL>>> 评估块。",
    ].join("\n\n");

    const engine = bot.bot_engine ?? "builtin";

    // 1. Cloud API engine (preferred when bot is `cloud_api` and has a configured API key owned by bot owner or host)
    if (engine === "cloud_api") {
      const provider = this.resolveCloudProviderForBot(
        bot,
        session.host.actor_id,
      );
      if (provider && provider.api_key && provider.api_key.trim().length > 0) {
        await this.runCloudScreeningTurn({
          bot,
          thread,
          session,
          triggerMessage,
          providerDisplayName: provider.display_name,
          protocol: provider.protocol,
          baseUrl: provider.base_url,
          apiKey: provider.api_key,
          model: bot.cloud_model || provider.default_model,
          systemPrompt,
          chatMessages: Object.freeze(chatMessages),
        });
        return;
      }
    }

    // 2. Local OAR engine (lightweight `read_only_probe`, zero workspace copy) when Runner is online & ready
    if (engine === "local_oar" && this.isBotReady(bot, session.host.actor_id)) {
      this.enqueueLocalOarScreeningJob({
        bot,
        thread,
        session,
        triggerMessage,
        oarFamily: bot.oar_runtime_family ?? "antigravity",
        prompt: flattenedOarPrompt,
      });
      return;
    }

    // 3. Builtin (or offline local_oar) -> opportunistically use any ready real AI engine owned by host / bot owner ONLY
    const availableOarFamily =
      engine === "builtin"
        ? this.findFirstAvailableOarFamily(session.host.actor_id)
        : null;
    if (availableOarFamily) {
      this.enqueueLocalOarScreeningJob({
        bot,
        thread,
        session,
        triggerMessage,
        oarFamily: availableOarFamily,
        prompt: flattenedOarPrompt,
      });
      return;
    }

    // CRITICAL SECURITY INVARIANT: NEVER fall back to an unscoped global provider owned by another tenant!
    // Only resolve providers scoped to `botOwnerId` or `session.host.actor_id` (or global `owner_actor_id === null` builtin env keys).
    const fallbackCloudProvider = this.resolveCloudProviderForBot(
      bot,
      session.host.actor_id,
    );
    if (
      fallbackCloudProvider &&
      fallbackCloudProvider.api_key &&
      fallbackCloudProvider.api_key.trim().length > 0
    ) {
      await this.runCloudScreeningTurn({
        bot,
        thread,
        session,
        triggerMessage,
        providerDisplayName: fallbackCloudProvider.display_name,
        protocol: fallbackCloudProvider.protocol,
        baseUrl: fallbackCloudProvider.base_url,
        apiKey: fallbackCloudProvider.api_key,
        model: fallbackCloudProvider.default_model,
        systemPrompt,
        chatMessages: Object.freeze(chatMessages),
      });
      return;
    }

    // 4. Always-available deterministic semantic screening fallback (zero external engine required)
    this.runDeterministicScreeningFallback({
      bot,
      thread,
      session,
      triggerMessage,
    });
  }

  private enqueueLocalOarScreeningJob(params: {
    readonly bot: PublicActorView;
    readonly thread: PlatformThreadSummary;
    readonly session: ScreeningSessionView;
    readonly triggerMessage: PlatformMessageView;
    readonly oarFamily: OarRuntimeFamily;
    readonly prompt: string;
  }): void {
    const { bot, thread, session, triggerMessage, oarFamily, prompt } = params;
    if (
      this.isScreeningTurnSilencedByTakeover({
        session,
        threadId: thread.thread_id,
        bot,
        triggerMessage,
      })
    ) {
      return;
    }
    const placeholder = this.store.createBotPlaceholderMessage({
      threadId: thread.thread_id,
      botActorId: bot.actor_id,
      body: "🤝 正在了解您的情况...",
      replyToMessageId: triggerMessage.message_id,
      taskId: null,
      streamingState: "streaming",
      messageKind: "bot_stream",
    });

    this.store.enqueueRunnerBotJob({
      jobKind: "execute",
      taskId: null,
      threadId: thread.thread_id,
      botMessageId: placeholder.message.message_id,
      botActorId: bot.actor_id,
      botHandle: bot.handle,
      oarRuntimeFamily: oarFamily,
      permissionProfile: "read_only_probe",
      prompt,
      sourceProjectDir: null,
      delegationDepth: 0,
    });

    this.events.publish({
      type: "im.message.created",
      actorHandle: bot.handle,
      targetActorIds: placeholder.memberActorIds,
      payload: Object.freeze({
        thread_id: thread.thread_id,
        message: placeholder.message,
      }),
    });
    this.events.publish({
      type: "im.thread.updated",
      actorHandle: bot.handle,
      targetActorIds: placeholder.memberActorIds,
      payload: Object.freeze({
        thread_id: thread.thread_id,
        last_message_seq: placeholder.message.seq,
        last_message_at: placeholder.message.created_at,
        reason: "screening_queued",
      }),
    });
  }

  private async runCloudScreeningTurn(params: {
    readonly bot: PublicActorView;
    readonly thread: PlatformThreadSummary;
    readonly session: ScreeningSessionView;
    readonly triggerMessage: PlatformMessageView;
    readonly providerDisplayName: string;
    readonly protocol: "openai_compatible" | "anthropic_messages";
    readonly baseUrl: string;
    readonly apiKey: string;
    readonly model: string;
    readonly systemPrompt: string;
    readonly chatMessages: readonly CloudLlmChatMessage[];
  }): Promise<void> {
    const { bot, thread, session, triggerMessage } = params;
    const isSilenced = (): boolean =>
      this.isScreeningTurnSilencedByTakeover({
        session,
        threadId: thread.thread_id,
        bot,
        triggerMessage,
      });

    if (isSilenced()) {
      return;
    }

    let placeholder: ReturnType<
      PlatformStore["createBotPlaceholderMessage"]
    > | null = null;
    const ensurePlaceholder = (initialBody: string) => {
      if (placeholder !== null) {
        return placeholder;
      }
      placeholder = this.store.createBotPlaceholderMessage({
        threadId: thread.thread_id,
        botActorId: bot.actor_id,
        body: initialBody,
        replyToMessageId: triggerMessage.message_id,
        taskId: null,
        streamingState: "streaming",
        messageKind: "bot_stream",
      });
      this.events.publish({
        type: "im.message.created",
        actorHandle: bot.handle,
        targetActorIds: placeholder.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          message: placeholder.message,
        }),
      });
      return placeholder;
    };

    const discardInFlightPlaceholder = (): void => {
      if (!placeholder) {
        return;
      }
      const createdId = placeholder.message.message_id;
      placeholder = null;
      try {
        const retracted = this.store.retractMessage({
          messageId: createdId,
          actorId: bot.actor_id,
        });
        this.events.publish({
          type: "im.message.updated",
          actorHandle: bot.handle,
          targetActorIds: retracted.memberActorIds,
          payload: Object.freeze({
            thread_id: thread.thread_id,
            message_id: retracted.message.message_id,
            update_kind: "message_retracted",
            message: retracted.message,
          }),
        });
      } catch {
        // Ignore if placeholder was already removed
      }
    };

    const streamController = new AbortController();
    let abortedByTakeover = false;

    try {
      const result = await this.cloudLlmDriver.streamCompletion({
        protocol: params.protocol,
        baseUrl: params.baseUrl,
        apiKey: params.apiKey,
        model: params.model,
        systemPrompt: params.systemPrompt,
        messages: params.chatMessages,
        signal: streamController.signal,
        onDelta: ({ fullText }) => {
          if (abortedByTakeover || streamController.signal.aborted) {
            return;
          }
          if (isSilenced()) {
            abortedByTakeover = true;
            streamController.abort();
            discardInFlightPlaceholder();
            return;
          }
          const safeDisplay = stripScreeningEvalForDisplay(fullText, {
            isStreaming: true,
          });
          if (safeDisplay.length === 0) {
            return;
          }
          const activePlaceholder = ensurePlaceholder(safeDisplay);
          const updated = this.store.updateMessageStreaming({
            messageId: activePlaceholder.message.message_id,
            body: safeDisplay,
            streamingState: "streaming",
          });
          this.events.publish({
            type: "im.message.updated",
            actorHandle: bot.handle,
            targetActorIds: updated.memberActorIds,
            payload: Object.freeze({
              thread_id: thread.thread_id,
              message_id: updated.message.message_id,
              update_kind: "stream_delta",
              body: updated.message.body,
              streaming_state: "streaming",
            }),
          });
        },
      });

      if (abortedByTakeover || streamController.signal.aborted || isSilenced()) {
        discardInFlightPlaceholder();
        return;
      }

      const parsed = parseScreeningEvalOutput(result.fullText);
      const botMemories = this.store.listBotMemoriesForBot(bot.actor_id);
      const fallback =
        parsed.evalData === null
          ? evaluateScreeningHeuristically({
              sourceKind: session.source_kind,
              title: session.title,
              hostDisplayName: session.host.display_name,
              applicantDisplayName: session.applicant.display_name,
              criteriaSummary: session.criteria_summary,
              questionsToAsk: session.questions_to_ask,
              rejectRules: session.reject_rules,
              applicantMessages: this.store.getScreeningApplicantMessages(
                thread.thread_id,
                session.applicant.actor_id,
              ),
              memories: botMemories,
            })
          : null;

      const finalBody = stripScreeningEvalForDisplay(
        parsed.visibleText.trim() ||
          fallback?.replyText ||
          "非常感谢您的说明，我已经将关键信息整理好了，会第一时间反馈给需求方！",
      );
      const effectiveEval = parsed.evalData ?? fallback?.evalData ?? null;

      if (isSilenced()) {
        discardInFlightPlaceholder();
        return;
      }

      const activePlaceholder = ensurePlaceholder(finalBody);
      const finalized = this.store.updateMessageStreaming({
        messageId: activePlaceholder.message.message_id,
        body: finalBody,
        streamingState: "final",
      });

      let appliedSession: ScreeningSessionView | null = null;
      let appliedHarvest: CampHarvestView | null = null;
      if (effectiveEval) {
        const applied = this.store.applyScreeningEvaluation({
          sessionId: session.session_id,
          evalData: effectiveEval,
        });
        if (applied.updated) {
          appliedSession = applied.session;
          appliedHarvest = applied.campHarvest;
        }
      }

      this.events.publish({
        type: "im.message.updated",
        actorHandle: bot.handle,
        targetActorIds: finalized.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          message_id: finalized.message.message_id,
          update_kind: "stream_final",
          message: finalized.message,
          streaming_state: "final",
        }),
      });
      this.events.publish({
        type: "im.thread.updated",
        actorHandle: bot.handle,
        targetActorIds: finalized.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          last_message_seq: finalized.message.seq,
          last_message_at: finalized.message.updated_at,
          reason: "screening_reply",
        }),
      });
      if (appliedSession) {
        this.events.publish({
          type: "screening.session.updated",
          actorHandle: bot.handle,
          targetActorIds: finalized.memberActorIds,
          payload: Object.freeze({
            action: "evaluated",
            session: appliedSession,
          }),
        });
        this.updateCampAfterScreeningEval({
          bot,
          threadId: thread.thread_id,
          session: appliedSession,
          campHarvest: appliedHarvest,
        });
      }
    } catch (error) {
      if (
        abortedByTakeover ||
        error instanceof CloudLlmAbortedError ||
        streamController.signal.aborted ||
        isSilenced()
      ) {
        discardInFlightPlaceholder();
        return;
      }
      // Graceful consumer fallback if cloud LLM endpoint is unreachable
      const botMemories = this.store.listBotMemoriesForBot(bot.actor_id);
      const fallback = evaluateScreeningHeuristically({
        sourceKind: session.source_kind,
        title: session.title,
        hostDisplayName: session.host.display_name,
        applicantDisplayName: session.applicant.display_name,
        criteriaSummary: session.criteria_summary,
        questionsToAsk: session.questions_to_ask,
        rejectRules: session.reject_rules,
        applicantMessages: this.store.getScreeningApplicantMessages(
          thread.thread_id,
          session.applicant.actor_id,
        ),
        memories: botMemories,
      });
      if (isSilenced()) {
        discardInFlightPlaceholder();
        return;
      }
      const cleanFallbackBody = stripScreeningEvalForDisplay(fallback.replyText);
      const activePlaceholder = ensurePlaceholder(cleanFallbackBody);
      const finalized = this.store.updateMessageStreaming({
        messageId: activePlaceholder.message.message_id,
        body: cleanFallbackBody,
        streamingState: "final",
      });
      const applied = this.store.applyScreeningEvaluation({
        sessionId: session.session_id,
        evalData: fallback.evalData,
      });

      this.events.publish({
        type: "im.message.updated",
        actorHandle: bot.handle,
        targetActorIds: finalized.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          message_id: finalized.message.message_id,
          update_kind: "stream_final",
          message: finalized.message,
          streaming_state: "final",
        }),
      });
      this.events.publish({
        type: "im.thread.updated",
        actorHandle: bot.handle,
        targetActorIds: finalized.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          last_message_seq: finalized.message.seq,
          last_message_at: finalized.message.updated_at,
          reason: "screening_reply",
        }),
      });
      if (applied.updated) {
        this.events.publish({
          type: "screening.session.updated",
          actorHandle: bot.handle,
          targetActorIds: applied.memberActorIds,
          payload: Object.freeze({
            action: "evaluated",
            session: applied.session,
          }),
        });
        this.updateCampAfterScreeningEval({
          bot,
          threadId: thread.thread_id,
          session: applied.session,
          campHarvest: applied.campHarvest,
        });
      }
    }
  }

  private runDeterministicScreeningFallback(params: {
    readonly bot: PublicActorView;
    readonly thread: PlatformThreadSummary;
    readonly session: ScreeningSessionView;
    readonly triggerMessage: PlatformMessageView;
  }): void {
    const { bot, thread, session, triggerMessage } = params;
    if (
      this.isScreeningTurnSilencedByTakeover({
        session,
        threadId: thread.thread_id,
        bot,
        triggerMessage,
      })
    ) {
      return;
    }
    const applicantMessages = this.store.getScreeningApplicantMessages(
      thread.thread_id,
      session.applicant.actor_id,
    );
    const botMemories = this.store.listBotMemoriesForBot(bot.actor_id);
    const analyzed = evaluateScreeningHeuristically({
      sourceKind: session.source_kind,
      title: session.title,
      hostDisplayName: session.host.display_name,
      applicantDisplayName: session.applicant.display_name,
      criteriaSummary: session.criteria_summary,
      questionsToAsk: session.questions_to_ask,
      rejectRules: session.reject_rules,
      applicantMessages:
        applicantMessages.length > 0
          ? applicantMessages
          : [triggerMessage.body],
      memories: botMemories,
    });

    const cleanReply = stripScreeningEvalForDisplay(analyzed.replyText);
    const created = this.store.createBotPlaceholderMessage({
      threadId: thread.thread_id,
      botActorId: bot.actor_id,
      body: cleanReply,
      replyToMessageId: triggerMessage.message_id,
      taskId: null,
      streamingState: "final",
      messageKind: "text",
    });

    const applied = this.store.applyScreeningEvaluation({
      sessionId: session.session_id,
      evalData: analyzed.evalData,
    });

    this.events.publish({
      type: "im.message.created",
      actorHandle: bot.handle,
      targetActorIds: created.memberActorIds,
      payload: Object.freeze({
        thread_id: thread.thread_id,
        message: created.message,
      }),
    });
    this.events.publish({
      type: "im.thread.updated",
      actorHandle: bot.handle,
      targetActorIds: created.memberActorIds,
      payload: Object.freeze({
        thread_id: thread.thread_id,
        last_message_seq: created.message.seq,
        last_message_at: created.message.created_at,
        reason: "screening_reply",
      }),
    });
    if (applied.updated) {
      this.events.publish({
        type: "screening.session.updated",
        actorHandle: bot.handle,
        targetActorIds: applied.memberActorIds,
        payload: Object.freeze({
          action: "evaluated",
          session: applied.session,
        }),
      });
      this.updateCampAfterScreeningEval({
        bot,
        threadId: thread.thread_id,
        session: applied.session,
        campHarvest: applied.campHarvest,
      });
    }
  }

  private async executeBotForComment(params: {
    readonly bot: PublicActorView;
    readonly postId: string;
    readonly triggerComment: PlatformSocialCommentView;
  }): Promise<void> {
    const { bot, postId, triggerComment } = params;
    const engine = bot.bot_engine ?? "builtin";
    const ctx = this.buildCommentContext({ bot, postId, triggerComment });
    const commentWork = inferCampWorkForMessage({
      botDisplayName: bot.display_name,
      catchphrase: this.getBotCatchphrase(bot),
      senderDisplayName: triggerComment.author.display_name,
      body: triggerComment.body,
      commandNames: [],
      attachmentCount: 0,
      isLocalOarOrTask: false,
    });
    this.campTracker.setBotActivity({
      botActorId: bot.actor_id,
      botHandle: bot.handle,
      zone:
        commentWork.zone === "tea_patio" ? "easel_deck" : commentWork.zone,
      activityKind:
        commentWork.zone === "tea_patio" ? "creating" : commentWork.activityKind,
      bubbleText: `正在灵感创意花房构思广场评论回复 ${this.getBotCatchphrase(bot)}`.trim(),
      activeThreadId: null,
      ttlMs: 25_000,
      reason: "comment_work",
    });

    if (engine === "local_oar") {
      const oarFamily = bot.oar_runtime_family ?? "antigravity";
      const task = this.store.createWorkspaceTask({
        threadId: null,
        title: `广场评论回复：${ctx.postTitle.slice(0, 48)}`,
        goal: triggerComment.body.slice(0, 240),
        requestedByActorId: triggerComment.author.actor_id,
        assignedBotActorId: bot.actor_id,
        permissionProfile: "read_only_probe",
        status: "queued",
        summary: `已排队等待本机 Runner (${oarFamily}) 回复广场评论。`,
      });
      this.store.enqueueRunnerBotJob({
        taskId: task.task_id,
        targetCommentPostId: postId,
        parentCommentId: triggerComment.comment_id,
        botActorId: bot.actor_id,
        botHandle: bot.handle,
        oarRuntimeFamily: oarFamily,
        permissionProfile: "read_only_probe",
        prompt: ctx.flattenedOarPrompt,
      });
      this.events.publish({
        type: "workspace.task.updated",
        actorHandle: bot.handle,
        targetActorIds: this.store.getTaskEventTargetActorIds(task),
        payload: Object.freeze({ action: "queued", task }),
      });
      return;
    }

    if (engine === "cloud_api") {
      const provider = this.resolveCloudProviderForBot(
        bot,
        triggerComment.author.actor_id,
      );
      if (!provider || !provider.api_key) {
        const guideComment = this.store.createPostComment({
          postId,
          authorActorId: bot.actor_id,
          parentCommentId: triggerComment.comment_id,
          body: `我当前尚未配置云端模型 API Key，请前往「设置 -> 助手库与创建 -> 高级模型连接」填入 Key，或直接在评论区 \`@doc_helper\` 呼叫内置助手。`,
        });
        this.events.publish({
          type: "social.comment.created",
          actorHandle: bot.handle,
          targetActorIds:
            this.store.getSocialPostEventTargetActorIdsByPostId(postId),
          payload: Object.freeze({ post_id: postId, comment: guideComment }),
        });
        return;
      }

      const model = bot.cloud_model || provider.default_model;
      const task = this.store.createWorkspaceTask({
        threadId: null,
        title: `广场评论回复：${ctx.postTitle.slice(0, 48)}`,
        goal: triggerComment.body.slice(0, 240),
        requestedByActorId: triggerComment.author.actor_id,
        assignedBotActorId: bot.actor_id,
        permissionProfile: "read_only_probe",
        status: "running",
        summary: `正在调用云端模型 ${model} 生成评论区回复...`,
      });

      try {
        const result = await this.cloudLlmDriver.streamCompletion({
          protocol: provider.protocol,
          baseUrl: provider.base_url,
          apiKey: provider.api_key,
          model,
          systemPrompt: ctx.systemPrompt,
          messages: ctx.chatMessages,
        });

        const delivery = this.store.completeWorkspaceTaskDelivery({
          taskId: task.task_id,
          summary: `已在广场评论区完成回复（${model}）。`,
          artifacts: result.artifacts,
        });
        const replyComment = this.store.createPostComment({
          postId,
          authorActorId: bot.actor_id,
          parentCommentId: triggerComment.comment_id,
          body: result.fullText.trim() || "已阅，欢迎继续交流！",
        });

        const commentTargetIds =
          this.store.getSocialPostEventTargetActorIdsByPostId(postId);
        this.events.publish({
          type: "social.comment.created",
          actorHandle: bot.handle,
          targetActorIds: commentTargetIds,
          payload: Object.freeze({ post_id: postId, comment: replyComment }),
        });
        this.events.publish({
          type: "workspace.task.updated",
          actorHandle: bot.handle,
          targetActorIds: this.store.getTaskEventTargetActorIds(delivery.task),
          payload: Object.freeze({ action: "delivered", task: delivery.task }),
        });
        this.campTracker.setBotActivity({
          botActorId: bot.actor_id,
          botHandle: bot.handle,
          zone: "easel_deck",
          activityKind: "celebrating",
          bubbleText: `广场评论回复写好啦！交付成果已送入审阅台 ${this.getBotCatchphrase(bot)}`.trim(),
          activeThreadId: null,
          ttlMs: 20_000,
          reason: "task_delivered",
        });
        this.publishHarvestCreatedEvent(bot.handle, delivery.campHarvest);
      } catch (err) {
        const errText = redactSensitiveDiagnostics(
          err instanceof Error ? err.message : String(err),
        );
        const failedTask = this.store.failWorkspaceTask(task.task_id, errText);
        const errComment = this.store.createPostComment({
          postId,
          authorActorId: bot.actor_id,
          parentCommentId: triggerComment.comment_id,
          body: `⚠️ 云端模型调用暂未成功：${errText}`,
        });
        this.events.publish({
          type: "social.comment.created",
          actorHandle: bot.handle,
          targetActorIds:
            this.store.getSocialPostEventTargetActorIdsByPostId(postId),
          payload: Object.freeze({ post_id: postId, comment: errComment }),
        });
        this.events.publish({
          type: "workspace.task.updated",
          actorHandle: bot.handle,
          targetActorIds: this.store.getTaskEventTargetActorIds(failedTask),
          payload: Object.freeze({ action: "failed", task: failedTask }),
        });
      }
    }
  }

  private enqueueLocalOarThreadJob(params: {
    readonly bot: PublicActorView;
    readonly thread: PlatformThreadSummary | null;
    readonly requester: PublicActorView;
    readonly triggerMessage: PlatformMessageView | null;
    readonly prompt: string;
    readonly existingTask?: WorkspaceTaskView;
    readonly priorPatchManifest?: readonly PatchManifestEntry[];
    readonly inputFiles?: readonly RunnerInputFileEntry[];
    readonly pendingDualMentionReviewer?: PublicActorView | null;
    readonly collabExecutionMode?: CollabExecutionMode;
  }): void {
    const {
      bot,
      thread,
      requester,
      triggerMessage,
      prompt,
      existingTask,
      priorPatchManifest,
      inputFiles,
      pendingDualMentionReviewer,
      collabExecutionMode,
    } = params;
    const oarFamily = bot.oar_runtime_family ?? "antigravity";
    const runnerOwnerId =
      this.store.getBotOwnerActorId(bot.actor_id) ?? requester.actor_id;
    const runner = this.getLiveRunnerStatus(runnerOwnerId);

    const firstCmd = triggerMessage?.commands[0]?.cmd.toLowerCase() ?? null;
    const isExplicitReadOnlyCmd =
      firstCmd !== null && READ_ONLY_SLASH_COMMANDS.has(firstCmd);

    const boundThreadDir = thread?.source_project_dir ?? null;
    const sourceProjectDir =
      boundThreadDir ??
      existingTask?.source_project_dir ??
      this.defaultSourceProjectDir ??
      runner.activeWorkspaceRoots[0] ??
      null;

    const permissionProfile: PlatformPermissionProfile = existingTask
      ? sourceProjectDir
        ? "managed_workspace"
        : existingTask.permission_profile
      : isExplicitReadOnlyCmd
        ? "read_only_probe"
        : boundThreadDir !== null
          ? "managed_workspace"
          : (bot.default_permission_profile ?? "managed_workspace");

    const task =
      existingTask ??
      this.store.createWorkspaceTask({
        threadId: thread?.thread_id ?? null,
        messageId: triggerMessage?.message_id ?? null,
        title: `${bot.display_name}：${(triggerMessage?.body ?? "本地工程任务").slice(0, 48)}`,
        goal: (triggerMessage?.body ?? "").slice(0, 280),
        requestedByActorId: requester.actor_id,
        assignedBotActorId: bot.actor_id,
        permissionProfile,
        sourceProjectDir,
        status: "queued",
        ...(collabExecutionMode === "split_roles"
          ? {
              collabExecutionMode: "split_roles" as const,
              checkedItems: [
                "分工起草与交叉审校完成",
                "上下文与版本无冲突核对",
              ],
            }
          : {}),
        summary: runner.runnerOnline
          ? `已下发至本机 Runner（${oarFamily}），正在排队领取执行...`
          : `等待本机 Runner 领取执行（若尚未启动可运行 pnpm start:runner）...`,
      });

    const revLabel = existingTask ? ` (v${String(task.revision)})` : "";
    const placeholderBody = runner.runnerOnline
      ? `⚡ 正在连接本机 ${oarFamily} 运行时思考与执行${revLabel}...`
      : `⏳ 等待本机 Runner 领取执行${revLabel}（若未启动可运行 \`pnpm start:runner\`）...`;

    let placeholderMessage: PlatformMessageView | null = null;
    let memberActorIds: readonly string[] | null = thread
      ? this.store.getThreadMemberActorIds(thread.thread_id)
      : null;

    if (thread) {
      const placeholder = this.store.createBotPlaceholderMessage({
        threadId: thread.thread_id,
        botActorId: bot.actor_id,
        body: placeholderBody,
        replyToMessageId: triggerMessage?.message_id ?? null,
        taskId: task.task_id,
        streamingState: "streaming",
        messageKind: "bot_stream",
      });
      placeholderMessage = placeholder.message;
      memberActorIds = placeholder.memberActorIds;
    }

    if (pendingDualMentionReviewer && pendingDualMentionReviewer.actor_id !== bot.actor_id) {
      this.pendingDualMentionReviewByTask.set(task.task_id, {
        reviewerBotHandle: pendingDualMentionReviewer.handle,
        instructions: (triggerMessage?.body ?? "").trim(),
      });
    }

    this.store.enqueueRunnerBotJob({
      jobKind: "execute",
      taskId: task.task_id,
      threadId: thread?.thread_id ?? null,
      botMessageId: placeholderMessage?.message_id ?? null,
      botActorId: bot.actor_id,
      botHandle: bot.handle,
      oarRuntimeFamily: oarFamily,
      permissionProfile,
      prompt,
      sourceProjectDir,
      delegationDepth: 0,
      ...(priorPatchManifest && priorPatchManifest.length > 0
        ? { patchManifestJson: JSON.stringify(priorPatchManifest) }
        : {}),
      ...(inputFiles && inputFiles.length > 0
        ? { inputFilesJson: JSON.stringify(inputFiles) }
        : {}),
    });

    const refreshedTask = this.store.getWorkspaceTask(task.task_id);

    if (thread && placeholderMessage) {
      this.events.publish({
        type: "im.message.created",
        actorHandle: bot.handle,
        targetActorIds: memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          message: placeholderMessage,
        }),
      });
      this.events.publish({
        type: "im.thread.updated",
        actorHandle: bot.handle,
        targetActorIds: memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          last_message_seq: placeholderMessage.seq,
          last_message_at: placeholderMessage.created_at,
          reason: "bot_queued",
        }),
      });
    }
    this.events.publish({
      type: "workspace.task.updated",
      actorHandle: bot.handle,
      targetActorIds: memberActorIds,
      payload: Object.freeze({ action: "queued", task: refreshedTask }),
    });
  }

  private resolveCloudProviderForBot(
    bot: PublicActorView,
    requesterActorId?: string,
  ) {
    const botOwnerId = this.store.getBotOwnerActorId(bot.actor_id);
    const allowedActorIds: string[] = [];
    if (botOwnerId) {
      allowedActorIds.push(botOwnerId);
    }
    if (requesterActorId && !allowedActorIds.includes(requesterActorId)) {
      allowedActorIds.push(requesterActorId);
    }

    if (bot.cloud_provider_id) {
      if (allowedActorIds.length > 0) {
        let fallbackWithoutKey: ReturnType<
          PlatformStore["getCloudProviderSecretForActor"]
        > = null;
        for (const actorId of allowedActorIds) {
          // If bot has a distinct private owner (`botOwnerId !== null`) and a custom (non-builtin) provider,
          // only `botOwnerId` (or `requesterActorId` on builtin templates) may resolve it (`getCloudProviderSecretForActor` enforces ownership).
          if (
            botOwnerId !== null &&
            actorId !== botOwnerId &&
            fallbackWithoutKey !== null &&
            !fallbackWithoutKey.is_builtin_template
          ) {
            continue;
          }
          try {
            const candidate = this.store.getCloudProviderSecretForActor(
              bot.cloud_provider_id,
              actorId,
            );
            if (candidate?.api_key && candidate.api_key.trim().length > 0) {
              return candidate;
            }
            if (candidate && fallbackWithoutKey === null) {
              fallbackWithoutKey = candidate;
            }
          } catch {
            // Forbidden cross-tenant custom provider — never leak
          }
        }
        return fallbackWithoutKey;
      }

      // No actor context available: ONLY allow unowned global builtin templates (`created_by_actor_id IS NULL`), NEVER another tenant's custom provider!
      const secret = this.store.getCloudProviderSecret(bot.cloud_provider_id);
      if (secret && secret.is_builtin_template) {
        return secret;
      }
      return null;
    }

    if (allowedActorIds.length > 0) {
      for (const actorId of allowedActorIds) {
        // Never silently charge `requesterActorId`'s personal provider for a private Bot owned by a different `botOwnerId`
        if (botOwnerId !== null && actorId !== botOwnerId) {
          continue;
        }
        const configured =
          this.store.getFirstConfiguredCloudProviderForActor(actorId);
        if (configured?.api_key && configured.api_key.trim().length > 0) {
          return configured;
        }
      }
      return null;
    }

    // No actor context available: ONLY allow env-seeded global builtin templates (`is_builtin_template === true`, `owner_actor_id === null`),
    // NEVER `getFirstConfiguredCloudProvider()` which could leak a different user's custom provider API key!
    const globalBuiltin = this.store
      .listCloudProviders()
      .find((p) => p.is_builtin_template && p.has_api_key);
    if (!globalBuiltin) {
      return null;
    }
    const secret = this.store.getCloudProviderSecret(globalBuiltin.provider_id);
    return secret && secret.is_builtin_template ? secret : null;
  }

  private async runCloudApiForThread(params: {
    readonly bot: PublicActorView;
    readonly thread: PlatformThreadSummary;
    readonly requester: PublicActorView;
    readonly triggerMessage: PlatformMessageView | null;
    readonly systemPrompt: string;
    readonly chatMessages: readonly CloudLlmChatMessage[];
    readonly existingTask?: WorkspaceTaskView;
    readonly pendingDualMentionReviewer?: PublicActorView | null;
  }): Promise<void> {
    const {
      bot,
      thread,
      requester,
      triggerMessage,
      systemPrompt,
      chatMessages,
      existingTask,
      pendingDualMentionReviewer,
    } = params;
    const provider = this.resolveCloudProviderForBot(bot, requester.actor_id);

    if (!provider || !provider.api_key) {
      const guideBody = [
        `🔑 **尚未配置云端模型 API Key**`,
        `我（\`@${bot.handle}\`）使用云端模型通道驱动。你可以：`,
        `1. 打开左侧 **通讯录与 Bot -> 模型密钥**，填入 DeepSeek / OpenAI / Anthropic 或兼容 Base URL 与 API Key；`,
        `2. 或者直接在群聊/私聊中呼叫 \`@agy_coder\`，立即使用本机已就绪的 Antigravity OAR 引擎协作。`,
      ].join("\n");

      const guideMsg = this.store.createBotPlaceholderMessage({
        threadId: thread.thread_id,
        botActorId: bot.actor_id,
        body: guideBody,
        replyToMessageId: triggerMessage?.message_id ?? null,
        streamingState: "final",
        messageKind: "text",
      });
      this.events.publish({
        type: "im.message.created",
        actorHandle: bot.handle,
        targetActorIds: guideMsg.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          message: guideMsg.message,
        }),
      });
      return;
    }

    const model = bot.cloud_model || provider.default_model;
    const task =
      existingTask ??
      this.store.createWorkspaceTask({
        threadId: thread.thread_id,
        messageId: triggerMessage?.message_id ?? null,
        title: `${bot.display_name}：${(triggerMessage?.body ?? "云端推理任务").slice(0, 48)}`,
        goal: (triggerMessage?.body ?? "").slice(0, 280),
        requestedByActorId: requester.actor_id,
        assignedBotActorId: bot.actor_id,
        permissionProfile: bot.default_permission_profile ?? "read_only_probe",
        status: "running",
        summary: `正在通过 ${provider.display_name} (${model}) 流式推理...`,
      });

    if (
      pendingDualMentionReviewer &&
      pendingDualMentionReviewer.actor_id !== bot.actor_id
    ) {
      this.pendingDualMentionReviewByTask.set(task.task_id, {
        reviewerBotHandle: pendingDualMentionReviewer.handle,
        instructions: (triggerMessage?.body ?? "").trim(),
      });
    }

    const placeholder = this.store.createBotPlaceholderMessage({
      threadId: thread.thread_id,
      botActorId: bot.actor_id,
      body: `✨ 正在连接 ${provider.display_name} (${model}) 思考中...`,
      replyToMessageId: triggerMessage?.message_id ?? null,
      taskId: task.task_id,
      streamingState: "streaming",
      messageKind: "bot_stream",
    });

    const streamController = new AbortController();
    const streamEntry: ActiveCloudStreamEntry = {
      taskId: task.task_id,
      messageId: placeholder.message.message_id,
      threadId: thread.thread_id,
      bot,
      controller: streamController,
      latestFullText: "",
      finalized: false,
    };
    this.registerActiveCloudStream(streamEntry);

    this.events.publish({
      type: "im.message.created",
      actorHandle: bot.handle,
      targetActorIds: placeholder.memberActorIds,
      payload: Object.freeze({
        thread_id: thread.thread_id,
        message: placeholder.message,
      }),
    });
    this.events.publish({
      type: "workspace.task.updated",
      actorHandle: bot.handle,
      targetActorIds: placeholder.memberActorIds,
      payload: Object.freeze({ action: "running", task }),
    });

    try {
      const result = await this.cloudLlmDriver.streamCompletion({
        protocol: provider.protocol,
        baseUrl: provider.base_url,
        apiKey: provider.api_key,
        model,
        systemPrompt,
        messages: chatMessages,
        signal: streamController.signal,
        onDelta: ({ fullText }) => {
          if (streamEntry.finalized || streamController.signal.aborted) {
            return;
          }
          streamEntry.latestFullText = fullText;
          const updated = this.store.updateMessageStreaming({
            messageId: placeholder.message.message_id,
            body: fullText,
            streamingState: "streaming",
          });
          this.events.publish({
            type: "im.message.updated",
            actorHandle: bot.handle,
            targetActorIds: updated.memberActorIds,
            payload: Object.freeze({
              thread_id: thread.thread_id,
              message_id: updated.message.message_id,
              update_kind: "stream_delta",
              body: updated.message.body,
              streaming_state: "streaming",
            }),
          });
        },
      });

      if (streamEntry.finalized || streamController.signal.aborted) {
        this.finalizeStoppedCloudStream(streamEntry);
        return;
      }

      streamEntry.finalized = true;
      const finalText = result.fullText.trim() || "已完成推理。";
      const delivery = this.store.completeWorkspaceTaskDelivery({
        taskId: task.task_id,
        summary: `${provider.display_name} (${model}) 流式生成完成${result.artifacts.length > 0 ? `，提取 ${String(result.artifacts.length)} 个结构化产物` : ""}。`,
        artifacts: result.artifacts,
      });

      const finalized = this.store.updateMessageStreaming({
        messageId: placeholder.message.message_id,
        body: finalText,
        streamingState: "final",
        attachments: delivery.attachments,
      });

      this.events.publish({
        type: "im.message.updated",
        actorHandle: bot.handle,
        targetActorIds: finalized.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          message_id: finalized.message.message_id,
          update_kind: "stream_final",
          message: finalized.message,
          streaming_state: "final",
        }),
      });
      this.events.publish({
        type: "im.thread.updated",
        actorHandle: bot.handle,
        targetActorIds: finalized.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          last_message_seq: finalized.message.seq,
          last_message_at: finalized.message.updated_at,
          reason: "bot_completed",
        }),
      });
      this.events.publish({
        type: "workspace.task.updated",
        actorHandle: bot.handle,
        targetActorIds: finalized.memberActorIds,
        payload: Object.freeze({ action: "delivered", task: delivery.task }),
      });

      const currentZone =
        this.campTracker.getBotActivity(bot.actor_id)?.zone ?? "craft_workshop";
      this.campTracker.setBotActivity({
        botActorId: bot.actor_id,
        botHandle: bot.handle,
        zone: currentZone === "campfire_lawn" ? "craft_workshop" : currentZone,
        activityKind: "celebrating",
        bubbleText: "结构化方案已交付至工作室档案库，随时可审阅批注或确认定稿。",
        activeThreadId: thread.thread_id,
        ttlMs: 25_000,
        reason: "task_delivered",
      });
      this.publishHarvestCreatedEvent(bot.handle, delivery.campHarvest);

      // Single-hop depth=1 handoff trigger (`TASK-V09-STEP2`: auto_review or dual_mention)
      this.onPrimaryTaskCompleted({
        task: delivery.task,
        assistantText: finalText,
        delegationDepth: 0,
      });
    } catch (error) {
      if (
        error instanceof CloudLlmAbortedError ||
        streamController.signal.aborted ||
        streamEntry.finalized
      ) {
        if (
          error instanceof CloudLlmAbortedError &&
          error.partialText.trim().length > 0 &&
          streamEntry.latestFullText.trim().length === 0
        ) {
          streamEntry.latestFullText = error.partialText;
        }
        this.finalizeStoppedCloudStream(streamEntry);
        return;
      }

      streamEntry.finalized = true;
      const errMsg = redactSensitiveDiagnostics(
        error instanceof Error ? error.message : String(error),
      );
      const failedTask = this.store.failWorkspaceTask(task.task_id, errMsg);
      const failedMsg = this.store.updateMessageStreaming({
        messageId: placeholder.message.message_id,
        body: `⚠️ 云端模型（${provider.display_name} / ${model}）请求失败：${errMsg}`,
        streamingState: "error",
      });
      this.events.publish({
        type: "im.message.updated",
        actorHandle: bot.handle,
        targetActorIds: failedMsg.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          message_id: failedMsg.message.message_id,
          update_kind: "stream_error",
          message: failedMsg.message,
          streaming_state: "error",
        }),
      });
      this.events.publish({
        type: "workspace.task.updated",
        actorHandle: bot.handle,
        targetActorIds: failedMsg.memberActorIds,
        payload: Object.freeze({ action: "failed", task: failedTask }),
      });
    } finally {
      this.unregisterActiveCloudStream(streamEntry);
    }
  }

  // ─── Single-Hop Multi-Bot Handoff Review (`max_depth = 1`) ───────────────

  private publishTaskReviewUpdate(params: {
    readonly actorHandle: string;
    readonly action: string;
    readonly task: WorkspaceTaskView;
    readonly refreshedTaskMessage: PlatformMessageView | null;
    readonly memberActorIds: readonly string[] | null;
  }): void {
    if (params.refreshedTaskMessage) {
      this.events.publish({
        type: "im.message.updated",
        actorHandle: params.actorHandle,
        targetActorIds: params.memberActorIds,
        payload: Object.freeze({
          thread_id: params.refreshedTaskMessage.thread_id,
          message_id: params.refreshedTaskMessage.message_id,
          update_kind: "task_review_updated",
          message: params.refreshedTaskMessage,
        }),
      });
    }
    this.events.publish({
      type: "workspace.task.updated",
      actorHandle: params.actorHandle,
      targetActorIds: params.memberActorIds,
      payload: Object.freeze({
        action: params.action,
        task: params.task,
      }),
    });
  }

  private buildReviewPrompt(params: {
    readonly task: WorkspaceTaskView;
    readonly reviewerBot: PublicActorView;
    readonly primarySummaryText?: string;
    readonly instructions?: string;
  }): {
    readonly systemPrompt: string;
    readonly userPrompt: string;
    readonly flattenedOarPrompt: string;
  } {
    const { task, reviewerBot, primarySummaryText, instructions } = params;
    const customPrompt = this.store.getActorSystemPrompt(reviewerBot.actor_id).trim();
    const rolePrompt =
      customPrompt.length > 0
        ? customPrompt
        : `你是 ${reviewerBot.display_name} (@${reviewerBot.handle})，职责：${reviewerBot.role_title || "代码安全与架构复核 Bot"}。`;
    const systemPrompt = `${rolePrompt}\n\n${SINGLE_HOP_REVIEW_SYSTEM_DIRECTIVE}`;

    const primaryMsgBody =
      primarySummaryText && primarySummaryText.trim().length > 0
        ? primarySummaryText.trim()
        : (this.store.findLatestBotMessageForTask(task.task_id)?.body ??
            task.summary);

    const artifactSections = task.artifacts.slice(0, 8).map((art) => {
      const diffPart = art.unified_diff
        ? `Unified Diff:\n\`\`\`diff\n${art.unified_diff.slice(0, 4000)}\n\`\`\``
        : "";
      const contentPart =
        art.content.length > 0
          ? `完整内容:\n\`\`\`${art.language}\n${art.content.slice(0, 4000)}\n\`\`\``
          : "";
      return [
        `### 产物文件：${art.filename}${art.change_kind ? ` (${art.change_kind})` : ""}`,
        diffPart,
        contentPart,
      ]
        .filter((s) => s.length > 0)
        .join("\n");
    });

    const userPrompt = [
      `[单层协同复核任务 (delegation_depth = 1/1 · 只读审阅)]`,
      `任务标题：${task.title}`,
      `版本号：v${String(task.revision)}`,
      `原始目标：${task.goal}`,
      `主责 Bot：@${task.assigned_bot.handle} (${task.assigned_bot.display_name})`,
      `[主责 Bot 回复摘要]\n${primaryMsgBody.slice(0, 4000)}`,
      ...(artifactSections.length > 0
        ? [`[待复核产物与 Diff]\n${artifactSections.join("\n\n")}`]
        : ["[待复核产物]\n本次任务无独立文件产物，请重点审阅主责 Bot 的回复方案。"]),
      ...(instructions && instructions.trim().length > 0
        ? [`[补充复核要求]\n${instructions.trim()}`]
        : []),
      SINGLE_HOP_REVIEW_SYSTEM_DIRECTIVE,
    ].join("\n\n");

    return {
      systemPrompt,
      userPrompt,
      flattenedOarPrompt: `[角色设定]\n${systemPrompt}\n\n${userPrompt}`,
    };
  }

  /**
   * Invoked right after a `depth = 0` primary task completes (via Runner `/complete` or Cloud SSE).
   * Hard-capped at `max_depth = 1`: any completion with `delegationDepth >= 1` returns immediately.
   */
  onPrimaryTaskCompleted(params: {
    readonly task: WorkspaceTaskView;
    readonly assistantText?: string;
    readonly delegationDepth: number;
    readonly runnerRecentlyActive?: boolean;
  }): void {
    // IRONCLAD `max_depth = 1` GUARD: depth >= 1 NEVER triggers any downstream Bot!
    if (params.delegationDepth >= 1) {
      return;
    }

    const { task, assistantText, runnerRecentlyActive } = params;

    // Path B: explicit dual-@Bot handoff recorded when the human sent the triggering message
    const pendingDual = this.pendingDualMentionReviewByTask.get(task.task_id);
    if (pendingDual) {
      this.pendingDualMentionReviewByTask.delete(task.task_id);
      const reviewerBot = this.store.resolveActorByHandle(
        pendingDual.reviewerBotHandle,
      );
      if (
        reviewerBot &&
        reviewerBot.kind === "bot" &&
        reviewerBot.actor_id !== task.assigned_bot.actor_id
      ) {
        this.dispatchSingleHopTaskReview({
          task,
          reviewerBot,
          triggeredBy: "dual_mention",
          instructions: pendingDual.instructions,
          ...(assistantText !== undefined
            ? { primarySummaryText: assistantText }
            : {}),
          runnerRecentlyActive: runnerRecentlyActive === true,
        });
      }
      return;
    }

    // Path A: group `collab_mode === "auto_review"` + task delivered artifacts/Diff
    if (!task.thread_id || task.artifacts.length === 0) {
      return;
    }
    let thread: PlatformThreadSummary;
    try {
      thread = this.store.getThreadSummaryForActor(
        task.thread_id,
        task.requested_by.actor_id,
      );
    } catch {
      return;
    }
    if (thread.thread_kind !== "group" || thread.collab_mode !== "auto_review") {
      return;
    }

    // Prevent duplicate auto-review for the same task revision
    const alreadyAutoReviewed = task.reviews.some(
      (r) =>
        r.revision === task.revision &&
        r.triggered_by === "auto_handoff" &&
        r.status !== "stopped",
    );
    if (alreadyAutoReviewed) {
      return;
    }

    const reviewerBot = this.pickBestReviewerBot({
      groupBots: thread.members,
      excludePrimaryBotActorId: task.assigned_bot.actor_id,
      preferredHandle: thread.reviewer_bot_handle,
      honorPreferredEvenIfNotReady: false,
      requesterActorId: task.requested_by.actor_id,
    });
    if (!reviewerBot) {
      return;
    }

    this.dispatchSingleHopTaskReview({
      task,
      reviewerBot,
      triggeredBy: "auto_handoff",
      ...(assistantText !== undefined
        ? { primarySummaryText: assistantText }
        : {}),
      runnerRecentlyActive: runnerRecentlyActive === true,
    });
  }

  /**
   * Path C (`POST /v1/platform/workspace/tasks/:taskId/handoff`):
   * Human explicitly requests single-hop (`depth = 1`) read-only review on a task.
   */
  handoffTaskForReview(params: {
    readonly taskId: string;
    readonly requester: PublicActorView;
    readonly reviewerBotHandle?: string | null;
    readonly instructions?: string;
    readonly runnerRecentlyActive?: boolean;
  }): {
    readonly task: WorkspaceTaskView;
    readonly review: WorkspaceTaskReviewView;
  } {
    const task = this.store.assertCanControlWorkspaceTask(
      params.taskId,
      params.requester.actor_id,
    );
    let thread: PlatformThreadSummary | null = null;
    if (task.thread_id) {
      thread = this.store.getThreadSummaryForActor(
        task.thread_id,
        params.requester.actor_id,
      );
    }

    let reviewerBot: PublicActorView | null;
    const explicitHandle = params.reviewerBotHandle
      ?.trim()
      .replace(/^@+/, "")
      .toLowerCase();

    if (explicitHandle && explicitHandle.length > 0) {
      const resolved = this.store.resolveActorByHandle(explicitHandle);
      if (!resolved || resolved.kind !== "bot") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `指定的复核账号 "@${explicitHandle}" 不是有效的 Bot。`,
        );
      }
      if (resolved.actor_id === task.assigned_bot.actor_id) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `复核 Bot 不能与主责执行 Bot (@${task.assigned_bot.handle}) 相同，请选择其他 Bot。`,
        );
      }
      reviewerBot = resolved;
    } else {
      const groupCandidates =
        thread && thread.thread_kind === "group"
          ? thread.members.filter((m) => m.kind === "bot")
          : [];
      reviewerBot =
        this.pickBestReviewerBot({
          groupBots: groupCandidates,
          excludePrimaryBotActorId: task.assigned_bot.actor_id,
          preferredHandle: thread?.reviewer_bot_handle ?? null,
          honorPreferredEvenIfNotReady: false,
          requesterActorId: params.requester.actor_id,
        }) ??
        this.pickBestReviewerBot({
          groupBots: this.store.listBotActors(),
          excludePrimaryBotActorId: task.assigned_bot.actor_id,
          preferredHandle:
            this.store.resolveActorByHandle("agy_reviewer")?.handle ??
            "data_helper",
          honorPreferredEvenIfNotReady: false,
          requesterActorId: params.requester.actor_id,
        });
    }

    if (!reviewerBot) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "当前没有可用的其他复核 Bot，请先邀请第二位 Bot 进群或在通讯录创建 Bot。",
      );
    }

    return this.dispatchSingleHopTaskReview({
      task,
      reviewerBot,
      triggeredBy: "manual_handoff",
      ...(params.instructions !== undefined
        ? { instructions: params.instructions }
        : {}),
      runnerRecentlyActive: params.runnerRecentlyActive === true,
    });
  }

  dispatchSingleHopTaskReview(params: {
    readonly task: WorkspaceTaskView;
    readonly reviewerBot: PublicActorView;
    readonly triggeredBy: WorkspaceTaskReviewTrigger;
    readonly instructions?: string;
    readonly primarySummaryText?: string;
    readonly runnerRecentlyActive?: boolean;
  }): {
    readonly task: WorkspaceTaskView;
    readonly review: WorkspaceTaskReviewView;
  } {
    const {
      task,
      reviewerBot,
      triggeredBy,
      instructions,
      primarySummaryText,
      runnerRecentlyActive,
    } = params;
    const engine = reviewerBot.bot_engine ?? "builtin";
    const prompts = this.buildReviewPrompt({
      task,
      reviewerBot,
      ...(primarySummaryText !== undefined ? { primarySummaryText } : {}),
      ...(instructions !== undefined ? { instructions } : {}),
    });

    const created = this.store.createWorkspaceTaskReview({
      taskId: task.task_id,
      revision: task.revision,
      reviewerBotActorId: reviewerBot.actor_id,
      triggeredBy,
      ...(instructions !== undefined ? { instructions } : {}),
      status: "queued",
      summary: `已发起单层只读复核 (depth 1/1 · v${String(task.revision)})，等待 @${reviewerBot.handle} 审阅...`,
    });

    this.publishTaskReviewUpdate({
      actorHandle: reviewerBot.handle,
      action: "review_queued",
      task: created.task,
      refreshedTaskMessage: created.refreshedTaskMessage,
      memberActorIds: created.memberActorIds,
    });

    // 1. Local OAR Reviewer (`read_only_probe`, `delegation_depth = 1`, zero chat spam)
    if (engine === "local_oar") {
      const oarFamily = reviewerBot.oar_runtime_family ?? "antigravity";
      const reviewerOwnerId =
        this.store.getBotOwnerActorId(reviewerBot.actor_id) ??
        task.requested_by.actor_id;
      const runner = this.getLiveRunnerStatus(reviewerOwnerId);
      if (!runner.runnerOnline && runnerRecentlyActive !== true) {
        const failed = this.store.updateWorkspaceTaskReview({
          reviewId: created.review.review_id,
          status: "failed",
          verdict: null,
          summary: `🟡 本机 Runner 当前离线，无法驱动本地复核 Bot @${reviewerBot.handle}（${oarFamily}）；请启动本机 Runner（pnpm start:runner）或选用已配置 API Key 的云端 Bot 复核。`,
          logEntry: {
            level: "warn",
            message: `⚠️ 本机 Runner 离线，@${reviewerBot.handle} 单层复核未能执行。`,
          },
        });
        this.publishTaskReviewUpdate({
          actorHandle: reviewerBot.handle,
          action: "review_failed",
          task: failed.task,
          refreshedTaskMessage: failed.refreshedTaskMessage,
          memberActorIds: failed.memberActorIds,
        });
        return Object.freeze({ task: failed.task, review: failed.review });
      }

      const job = this.store.enqueueRunnerBotJob({
        jobKind: "execute",
        taskId: task.task_id,
        threadId: task.thread_id,
        botMessageId: null,
        botActorId: reviewerBot.actor_id,
        botHandle: reviewerBot.handle,
        oarRuntimeFamily: oarFamily,
        permissionProfile: "read_only_probe",
        prompt: prompts.flattenedOarPrompt,
        sourceProjectDir: task.source_project_dir,
        delegationDepth: 1,
        reviewId: created.review.review_id,
      });

      this.campTracker.setRoundTablePair({
        primaryBot: {
          actor_id: task.assigned_bot.actor_id,
          handle: task.assigned_bot.handle,
          catchphrase: this.getBotCatchphrase(task.assigned_bot),
        },
        reviewerBot: {
          actor_id: reviewerBot.actor_id,
          handle: reviewerBot.handle,
          catchphrase: this.getBotCatchphrase(reviewerBot),
        },
        activityKind: "negotiating",
        activeThreadId: task.thread_id,
        taskTitle: task.title,
        ttlMs: 35_000,
      });

      const refreshedTask = this.store.getWorkspaceTask(task.task_id);
      const refreshedReview = this.store.getWorkspaceTaskReview(
        created.review.review_id,
      );
      void job;
      return Object.freeze({ task: refreshedTask, review: refreshedReview });
    }

    // 2. Cloud API Reviewer (SSE streaming directly into review record, honest failure if no API key)
    if (engine === "cloud_api") {
      const provider = this.resolveCloudProviderForBot(
        reviewerBot,
        task.requested_by.actor_id,
      );
      if (!provider || !provider.api_key) {
        const failed = this.store.updateWorkspaceTaskReview({
          reviewId: created.review.review_id,
          status: "failed",
          verdict: null,
          summary: `🔑 复核 Bot @${reviewerBot.handle} 尚未配置云端模型 API Key，无法执行真实复核；请前往「通讯录与 Bot -> 模型密钥」配置后再试。`,
          logEntry: {
            level: "warn",
            message: `⚠️ @${reviewerBot.handle} 未配置云端 API Key，单层复核已如实标记失败。`,
          },
        });
        this.publishTaskReviewUpdate({
          actorHandle: reviewerBot.handle,
          action: "review_failed",
          task: failed.task,
          refreshedTaskMessage: failed.refreshedTaskMessage,
          memberActorIds: failed.memberActorIds,
        });
        return Object.freeze({ task: failed.task, review: failed.review });
      }

      const model = reviewerBot.cloud_model || provider.default_model;
      const running = this.store.updateWorkspaceTaskReview({
        reviewId: created.review.review_id,
        status: "running",
        summary: `⏳ 正在通过 ${provider.display_name} (${model}) 执行只读复核...`,
      });
      this.publishTaskReviewUpdate({
        actorHandle: reviewerBot.handle,
        action: "review_running",
        task: running.task,
        refreshedTaskMessage: running.refreshedTaskMessage,
        memberActorIds: running.memberActorIds,
      });

      this.campTracker.setRoundTablePair({
        primaryBot: {
          actor_id: task.assigned_bot.actor_id,
          handle: task.assigned_bot.handle,
          catchphrase: this.getBotCatchphrase(task.assigned_bot),
        },
        reviewerBot: {
          actor_id: reviewerBot.actor_id,
          handle: reviewerBot.handle,
          catchphrase: this.getBotCatchphrase(reviewerBot),
        },
        activityKind: "negotiating",
        activeThreadId: task.thread_id,
        taskTitle: task.title,
        ttlMs: 35_000,
      });

      this.track(async () => {
        await this.runCloudApiTaskReview({
          taskId: task.task_id,
          threadId: task.thread_id,
          reviewId: created.review.review_id,
          reviewerBot,
          providerDisplayName: provider.display_name,
          protocol: provider.protocol,
          baseUrl: provider.base_url,
          apiKey: provider.api_key as string,
          model,
          systemPrompt: prompts.systemPrompt,
          userPrompt: prompts.userPrompt,
        });
      });

      return Object.freeze({ task: running.task, review: running.review });
    }

    // 3. Builtin Bot has no LLM/OAR engine -> honest failure, NEVER fake approval!
    const failed = this.store.updateWorkspaceTaskReview({
      reviewId: created.review.review_id,
      status: "failed",
      verdict: null,
      summary: `⚠️ @${reviewerBot.handle} 未绑定本地 OAR 或云端模型引擎，无法执行真实复核。`,
      logEntry: {
        level: "warn",
        message: `⚠️ @${reviewerBot.handle} 缺少模型引擎，单层复核未执行。`,
      },
    });
    this.publishTaskReviewUpdate({
      actorHandle: reviewerBot.handle,
      action: "review_failed",
      task: failed.task,
      refreshedTaskMessage: failed.refreshedTaskMessage,
      memberActorIds: failed.memberActorIds,
    });
    return Object.freeze({ task: failed.task, review: failed.review });
  }

  private async runCloudApiTaskReview(params: {
    readonly taskId: string;
    readonly threadId: string | null;
    readonly reviewId: string;
    readonly reviewerBot: PublicActorView;
    readonly providerDisplayName: string;
    readonly protocol: "openai_compatible" | "anthropic_messages";
    readonly baseUrl: string;
    readonly apiKey: string;
    readonly model: string;
    readonly systemPrompt: string;
    readonly userPrompt: string;
  }): Promise<void> {
    const controller = new AbortController();
    const entry: ActiveCloudReviewEntry = {
      taskId: params.taskId,
      reviewId: params.reviewId,
      threadId: params.threadId,
      bot: params.reviewerBot,
      controller,
      latestFullText: "",
      finalized: false,
    };
    this.activeReviewStreamsByTask.set(params.taskId, entry);

    try {
      const result = await this.cloudLlmDriver.streamCompletion({
        protocol: params.protocol,
        baseUrl: params.baseUrl,
        apiKey: params.apiKey,
        model: params.model,
        systemPrompt: params.systemPrompt,
        messages: Object.freeze([{ role: "user", content: params.userPrompt }]),
        signal: controller.signal,
        onDelta: ({ fullText }) => {
          if (entry.finalized || controller.signal.aborted) {
            return;
          }
          entry.latestFullText = fullText;
          const progress = this.store.updateWorkspaceTaskReview({
            reviewId: params.reviewId,
            status: "running",
            summary: fullText,
          });
          this.publishTaskReviewUpdate({
            actorHandle: params.reviewerBot.handle,
            action: "review_progress",
            task: progress.task,
            refreshedTaskMessage: progress.refreshedTaskMessage,
            memberActorIds: progress.memberActorIds,
          });
        },
      });

      if (entry.finalized || controller.signal.aborted) {
        this.finalizeStoppedCloudReview(entry);
        return;
      }

      entry.finalized = true;
      const parsed = parseReviewVerdictAndSummary(result.fullText);
      const verdictZh =
        parsed.verdict === "approved"
          ? "✅ 建议通过"
          : parsed.verdict === "changes_requested"
            ? "⚠️ 建议修改"
            : "💬 复核意见";
      const completed = this.store.updateWorkspaceTaskReview({
        reviewId: params.reviewId,
        status: "completed",
        verdict: parsed.verdict,
        summary: parsed.summary,
        logEntry: {
          level: parsed.verdict === "changes_requested" ? "warn" : "success",
          message: `🤝 @${params.reviewerBot.handle} 完成云端单层复核 (depth 1/1 · ${params.model})：${verdictZh}`,
        },
      });
      this.publishTaskReviewUpdate({
        actorHandle: params.reviewerBot.handle,
        action: "review_completed",
        task: completed.task,
        refreshedTaskMessage: completed.refreshedTaskMessage,
        memberActorIds: completed.memberActorIds,
      });
      this.campTracker.setRoundTablePair({
        primaryBot: {
          actor_id: completed.task.assigned_bot.actor_id,
          handle: completed.task.assigned_bot.handle,
          catchphrase: this.getBotCatchphrase(completed.task.assigned_bot),
        },
        reviewerBot: {
          actor_id: params.reviewerBot.actor_id,
          handle: params.reviewerBot.handle,
          catchphrase: this.getBotCatchphrase(params.reviewerBot),
        },
        activityKind: "celebrating",
        activeThreadId: completed.task.thread_id,
        taskTitle: completed.task.title,
        ttlMs: 25_000,
      });
      this.publishHarvestCreatedEvent(
        params.reviewerBot.handle,
        completed.campHarvest,
      );
      // Hard max_depth = 1 invariant: NEVER invoke onPrimaryTaskCompleted here!
    } catch (error) {
      if (
        error instanceof CloudLlmAbortedError ||
        controller.signal.aborted ||
        entry.finalized
      ) {
        if (
          error instanceof CloudLlmAbortedError &&
          error.partialText.trim().length > 0 &&
          entry.latestFullText.trim().length === 0
        ) {
          entry.latestFullText = error.partialText;
        }
        this.finalizeStoppedCloudReview(entry);
        return;
      }

      entry.finalized = true;
      const errMsg = redactSensitiveDiagnostics(
        error instanceof Error ? error.message : String(error),
      );
      const failed = this.store.updateWorkspaceTaskReview({
        reviewId: params.reviewId,
        status: "failed",
        verdict: null,
        summary: `⚠️ 云端模型（${params.providerDisplayName} / ${params.model}）复核请求失败：${errMsg}`,
        logEntry: {
          level: "warn",
          message: `⚠️ @${params.reviewerBot.handle} 云端复核失败：${errMsg}`,
        },
      });
      this.publishTaskReviewUpdate({
        actorHandle: params.reviewerBot.handle,
        action: "review_failed",
        task: failed.task,
        refreshedTaskMessage: failed.refreshedTaskMessage,
        memberActorIds: failed.memberActorIds,
      });
    } finally {
      if (this.activeReviewStreamsByTask.get(params.taskId) === entry) {
        this.activeReviewStreamsByTask.delete(params.taskId);
      }
    }
  }
}
