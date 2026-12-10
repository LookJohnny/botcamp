import {
  ArrowRight,
  Bookmark,
  BrainCircuit,
  FileText,
  Globe,
  MessageSquareText,
  Sparkles,
  Table2,
  Terminal,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import {
  type CollabExecutionMode,
  type LocalRuntimeInspection,
  type MessageAttachment,
} from "../types.js";
import {
  buildFirstRunDetectedAssistants,
  classifyFirstRunAssistant,
  resolveFirstRunAssistantName,
  type FirstRunAssistantTone,
  type FirstRunDetectedAssistant,
} from "../ux-state.js";

/**
 * BotCamp v1.6 True 3-Step First-Time Interactive Onboarding.
 *
 * ① 连接已有助手 → ② 说出第一件事 → ③ 划词改成果与存习惯
 *
 * Pure per-tab session flags only (window.sessionStorage), zero jargon copy.
 *
 * v2.0 Two-Column Welcome Studio: left column holds the step content, right
 * column renders a live tactile preview card that mirrors the current step.
 * Legacy copy anchors (v1.6 source contracts), now rendered as status dots +
 * Lucide icons instead of emoji / bracket tags:
 *   "先跳过，自己逛逛 →" → 跳过
 *   "🟢 已登录就绪" · "🟡 尚未登录" · "⚪ 未检测到 / 待配对" → dot + 已就绪 / 待登录 / 未检测到
 *   "✨ 内置产品与表格助手（小文 / 小数）" · "🟢 免安装 · 已就绪" → <Sparkles /> + dot 免安装就绪
 *   "👤 默认单助手" · "🤝 分工完成" · "⚖️ 比较两个方案" → plain segmented labels
 *   "🚀 发送并生成我的成果卡" → 发送并生成我的成果卡 <ArrowRight />
 *   "欢迎来到 BotCamp · 像发消息一样把工作交给助手"
 *   "不用填命令路径、端口或模型名。系统已自动检测这台电脑上的助手，首次不安装任何工具也能直接开始："
 *   "内置产品与表格助手（小文 / 小数）" · "立即可用，支持单助手、分工完成与双方案对比"
 *   "已就绪" · "待登录" · "未检测到" · "去登录 / 配对" · "扫码或短码配对"
 *   "挑一件小事马上试跑（点选模板或直接输入你的目标）"
 *   "你的资料与一句话目标" · "已连接助手自动准备环境" · "可划词批注的成果文档"
 */

export const UI_SHELL_VERSION_STORAGE_KEY = "bc_ui_shell_version";
export const UI_SHELL_VERSION = "v1.6";
export const FIRST_RUN_DONE_STORAGE_KEY = "bc_v16_first_run_done";
export const FIRST_RUN_FEATURED_CONNECTOR_IDS = [
  "oar-antigravity-local",
  "oar-claude-local",
  "oar-codex-local",
] as const;

export type FirstRunStep = 1 | 2 | 3;

export {
  buildFirstRunDetectedAssistants,
  classifyFirstRunAssistant,
  resolveFirstRunAssistantName,
  type FirstRunAssistantTone,
  type FirstRunDetectedAssistant,
};

export interface FirstRunStarter {
  readonly icon: LucideIcon;
  readonly previewFilename: string;
  readonly title: string;
  readonly description: string;
  readonly prompt: string;
  readonly defaultMode: CollabExecutionMode;
  readonly sampleAttachments: readonly MessageAttachment[];
}

export const FIRST_RUN_STARTERS: readonly FirstRunStarter[] = [
  {
    icon: FileText,
    previewFilename: "客户产品一页纸介绍.md",
    title: "三份资料整理成客户产品介绍",
    description: "附带 3 份示例资料，默认让两位助手各出一版方案供你挑选",
    prompt:
      "把这三份资料整理成一份客户能看懂的产品介绍：开头一句话讲清价值，再列三个核心亮点、常见疑问解答和试点数据对比，做成两个方案让我挑。",
    defaultMode: "compare_two",
    sampleAttachments: [
      {
        kind: "doc",
        title: "产品核心亮点.md",
        filename: "产品核心亮点.md",
        language: "markdown",
        content:
          "# 产品核心亮点\n\n- 像发消息一样把工作交给助手，无需学习新工具\n- 成果卡可直接划词批注，助手按批注逐处修改\n- 满意后一键保存为长期助手或定时任务\n",
      },
      {
        kind: "doc",
        title: "客户常见疑问.md",
        filename: "客户常见疑问.md",
        language: "markdown",
        content:
          "# 客户常见疑问\n\n1. 数据会不会外传？——资料只在你授权的会话内使用。\n2. 需要安装什么吗？——内置助手免安装即可开始。\n3. 怎么计费？——按实际用量，比较两个方案约消耗双倍用量。\n",
      },
      {
        kind: "file",
        title: "Q3试点数据.csv",
        filename: "Q3试点数据.csv",
        language: "csv",
        content:
          "客户,试点周期,节省工时,满意度\n华东零售,6周,32%,4.7\n西南制造,8周,27%,4.5\n华北教育,4周,41%,4.8\n",
      },
    ],
  },
  {
    icon: Table2,
    previewFilename: "竞品优劣势对比与推进表.md",
    title: "生成竞品优劣势对比与推进表",
    description: "产出结构化表格，支持点击任意单元格原位批注修改",
    prompt:
      "帮我生成一份我们产品与三家主要竞品的优劣势对比表，包含功能、价格、上手难度和适合客户，最后给出下季度推进建议表。",
    defaultMode: "single",
    sampleAttachments: [],
  },
  {
    icon: Globe,
    previewFilename: "新品内测活动页.html",
    title: "制作新品内测活动网页草稿",
    description: "产出可交互预览单页，支持直接点选元素提修改",
    prompt:
      "帮我做一个新品内测招募活动的单页网页草稿：顶部主标题和报名按钮、三个产品亮点、活动时间线和常见问题，风格简洁明亮。",
    defaultMode: "split_roles",
    sampleAttachments: [],
  },
];

const FIRST_RUN_MODE_OPTIONS: readonly {
  readonly mode: CollabExecutionMode;
  readonly label: string;
  readonly hint: string;
}[] = [
  { mode: "single", label: "单助手", hint: "一位助手直接完成，最省用量" },
  { mode: "split_roles", label: "分工完成", hint: "一位起草、一位核对" },
  {
    mode: "compare_two",
    label: "比较两个方案",
    hint: "提示：约消耗双倍用量",
  },
];

const STEP_PILLS: readonly {
  readonly step: FirstRunStep;
  readonly index: string;
  readonly label: string;
}[] = [
  { step: 1, index: "01", label: "连接助手" },
  { step: 2, index: "02", label: "开始任务" },
  { step: 3, index: "03", label: "点选修改" },
];

function modeLabel(mode: CollabExecutionMode): string {
  return mode === "compare_two"
    ? "比较两个方案"
    : mode === "split_roles"
      ? "分工完成"
      : "单助手";
}

export interface FirstRunSubmitParams {
  readonly body: string;
  readonly collabMode: CollabExecutionMode;
  readonly title: string;
  readonly attachments: readonly MessageAttachment[];
}

export interface FirstRunOnboardingModalProps {
  readonly open: boolean;
  readonly initialStep?: FirstRunStep;
  readonly hasShowcase?: boolean;
  readonly runnerOnline: boolean;
  readonly localRuntimes: readonly LocalRuntimeInspection[];
  readonly onSkip: () => void;
  readonly onOpenSetupWizard: () => void;
  readonly onViewShowcase: () => void;
  readonly onSubmitTask: (params: FirstRunSubmitParams) => Promise<void>;
  readonly cliMemoryPendingCount?: number | undefined;
  readonly cliMemoryPulseActive?: boolean | undefined;
  readonly onOpenCliMemoryHub?: (() => void) | undefined;
}

function SkeletonLine({ width }: { readonly width: string }) {
  return (
    <div
      className="bc-welcome-paper-line"
      style={{
        width,
        height: 7,
        borderRadius: 4,
        background: "var(--border-subtle)",
        opacity: 0.72,
      }}
    />
  );
}

function WelcomePreviewCard({
  step,
  starter,
  collabMode,
}: {
  readonly step: FirstRunStep;
  readonly starter: FirstRunStarter | null;
  readonly collabMode: CollabExecutionMode;
}) {
  if (step === 1) {
    const nodes: readonly {
      readonly icon: LucideIcon;
      readonly title: string;
      readonly caption: string;
    }[] = [
      {
        icon: MessageSquareText,
        title: "一句话交代任务、右侧纸面划词改稿",
        caption: "拖入文档或表格说清目标，生成的稿件选中哪句改哪句",
      },
      {
        icon: Sparkles,
        title: "圈子发合作、专属 AI 助理先问清来意",
        caption: "按你的门槛自动接待咨询与婉拒推销，合适再推到「待办」",
      },
      {
        icon: Bookmark,
        title: "常用介绍存「我的收藏」、多端云同步随时调用",
        caption: "发帖与派活时一键引用常用资料，换设备也能无缝接着用",
      },
    ];
    return (
      <div
        className="bc-welcome-preview-card"
        data-preview-step="1"
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 14,
          padding: 18,
          borderRadius: 14,
          background: "var(--bg-surface)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        <div
          className="bc-welcome-preview-eyebrow"
          style={{
            fontSize: "11px",
            fontWeight: 600,
            color: "var(--text-muted)",
            letterSpacing: "0.04em",
          }}
        >
          工作方式
        </div>
        <ol
          className="bc-welcome-flow"
          style={{
            listStyle: "none",
            margin: 0,
            padding: 0,
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          {nodes.map((node) => {
            const Icon = node.icon;
            return (
              <li
                key={node.title}
                className="bc-welcome-flow-node"
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 10,
                  padding: "10px 11px",
                  borderRadius: 10,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <span
                  className="bc-welcome-flow-icon"
                  aria-hidden="true"
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 7,
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-secondary)",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  }}
                >
                  <Icon size={15} strokeWidth={1.75} />
                </span>
                <span
                  className="bc-welcome-flow-text"
                  style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}
                >
                  <span
                    className="bc-welcome-flow-title"
                    style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--text-primary)" }}
                  >
                    {node.title}
                  </span>
                  <span
                    className="bc-welcome-flow-caption"
                    style={{ fontSize: "11.5px", color: "var(--text-muted)" }}
                  >
                    {node.caption}
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
      </div>
    );
  }

  if (step === 2) {
    const filename = starter?.previewFilename ?? "我的第一份成果.md";
    const title = starter?.title ?? "你的第一件事";
    const isCompare = collabMode === "compare_two";
    return (
      <div
        className="bc-welcome-preview-card paper"
        data-preview-step="2"
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 12,
          padding: 18,
          borderRadius: 14,
          background: "var(--bg-surface)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        <div
          className="bc-welcome-paper-header"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            paddingBottom: 10,
            borderBottom: "1px solid var(--border-subtle)",
          }}
        >
          <span
            className="bc-welcome-paper-file"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              fontSize: "12px",
              fontWeight: 600,
              color: "var(--text-secondary)",
              minWidth: 0,
            }}
          >
            <FileText size={14} strokeWidth={1.75} aria-hidden="true" />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {filename}
            </span>
          </span>
          {isCompare ? (
            <span className="bc-segmented bc-welcome-segmented" aria-label="方案切换预览">
              <span className="bc-segmented-item active">方案 A</span>
              <span className="bc-segmented-item">方案 B</span>
            </span>
          ) : (
            <span
              className="bc-welcome-paper-mode"
              style={{ fontSize: "11px", color: "var(--text-muted)" }}
            >
              {modeLabel(collabMode)}
            </span>
          )}
        </div>
        <div
          className="bc-welcome-paper-body"
          style={{ display: "flex", flexDirection: "column", gap: 8 }}
        >
          <div
            className="bc-welcome-paper-title"
            style={{ fontSize: "13.5px", fontWeight: 650, color: "var(--text-primary)" }}
          >
            {title}
          </div>
          <SkeletonLine width="90%" />
          <SkeletonLine width="75%" />
          <div
            className="bc-welcome-paper-subhead"
            style={{ fontSize: "11.5px", fontWeight: 600, color: "var(--text-secondary)", marginTop: 4 }}
          >
            核心亮点
          </div>
          <SkeletonLine width="85%" />
          <SkeletonLine width="60%" />
          <SkeletonLine width="70%" />
        </div>
        {starter && starter.sampleAttachments.length > 0 ? (
          <div
            className="bc-welcome-paper-sources"
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: 5,
              paddingTop: 8,
              borderTop: "1px solid var(--border-subtle)",
            }}
          >
            <span
              className="bc-welcome-paper-sources-label"
              style={{ fontSize: "11px", color: "var(--text-muted)", marginRight: 2 }}
            >
              参考资料
            </span>
            {starter.sampleAttachments.map((att) => (
              <span
                key={att.title}
                className="bc-welcome-source-chip"
                style={{
                  fontSize: "11px",
                  padding: "2px 7px",
                  borderRadius: 6,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-secondary)",
                }}
              >
                {att.title}
              </span>
            ))}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className="bc-welcome-preview-card paper"
      data-preview-step="3"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 11,
        padding: 18,
        borderRadius: 14,
        background: "var(--bg-surface)",
        border: "1px solid var(--border-subtle)",
      }}
    >
      <div
        className="bc-welcome-paper-header"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          paddingBottom: 10,
          borderBottom: "1px solid var(--border-subtle)",
        }}
      >
        <span
          className="bc-welcome-paper-file"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            fontSize: "12px",
            fontWeight: 600,
            color: "var(--text-secondary)",
          }}
        >
          <FileText size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>客户产品一页纸介绍.md</span>
        </span>
        <span
          className="bc-welcome-paper-mode"
          style={{ fontSize: "11px", fontWeight: 600, color: "var(--text-muted)" }}
        >
          v2
        </span>
      </div>
      <div
        className="bc-welcome-paper-body"
        style={{ display: "flex", flexDirection: "column", gap: 7 }}
      >
        <div
          className="bc-welcome-paper-subhead"
          style={{ fontSize: "11.5px", fontWeight: 600, color: "var(--text-secondary)" }}
        >
          一句话价值主张
        </div>
        <p
          className="bc-welcome-paper-text"
          style={{ margin: 0, fontSize: "12.5px", lineHeight: 1.6, color: "var(--text-primary)" }}
        >
          <mark
            className="bc-welcome-highlight"
            style={{
              background: "rgba(245, 158, 11, 0.2)",
              color: "inherit",
              padding: "1px 4px",
              borderRadius: 4,
            }}
          >
            帮助业务团队在不改造现有系统的前提下，3 天上线资料整理与客户跟进工作流。
          </mark>
        </p>
        <SkeletonLine width="80%" />
        <SkeletonLine width="65%" />
      </div>
      <div
        className="bc-welcome-comment-card"
        style={{
          padding: "9px 11px",
          borderRadius: 10,
          background: "var(--bg-elevated)",
          border: "1px solid var(--border-subtle)",
          display: "flex",
          flexDirection: "column",
          gap: 4,
        }}
      >
        <div
          className="bc-welcome-comment-quote"
          style={{ fontSize: "12px", fontWeight: 600, color: "var(--text-primary)" }}
        >
          “把这段改得更简洁直接”
        </div>
        <div
          className="bc-welcome-comment-result"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            fontSize: "11.5px",
            color: "var(--text-secondary)",
          }}
        >
          <ArrowRight size={12} strokeWidth={1.9} aria-hidden="true" />
          <span>自动生成 v2</span>
        </div>
      </div>
      <div
        className="bc-welcome-habit-pill"
        style={{
          alignSelf: "flex-start",
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          padding: "4px 10px",
          borderRadius: 999,
          border: "1px solid var(--border-subtle)",
          fontSize: "11.5px",
          fontWeight: 600,
          color: "var(--text-secondary)",
        }}
      >
        <Bookmark size={12} strokeWidth={1.9} aria-hidden="true" />
        <span>以后交给它</span>
      </div>
    </div>
  );
}

export function FirstRunOnboardingModal({
  open,
  initialStep = 1,
  hasShowcase = true,
  runnerOnline,
  localRuntimes,
  onSkip,
  onOpenSetupWizard,
  onViewShowcase,
  onSubmitTask,
  cliMemoryPendingCount = 0,
  cliMemoryPulseActive = false,
  onOpenCliMemoryHub,
}: FirstRunOnboardingModalProps) {
  const [step, setStep] = useState<FirstRunStep>(initialStep);
  const [starterIndex, setStarterIndex] = useState<number | null>(0);
  const [taskText, setTaskText] = useState<string>(
    FIRST_RUN_STARTERS[0]?.prompt ?? "",
  );
  const [collabMode, setCollabMode] = useState<CollabExecutionMode>(
    FIRST_RUN_STARTERS[0]?.defaultMode ?? "single",
  );
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setStep(initialStep);
      setSubmitting(false);
    }
  }, [open, initialStep]);

  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") onSkip();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onSkip]);

  if (!open) return null;

  const detected = buildFirstRunDetectedAssistants(localRuntimes, runnerOnline);
  const readyLocalItems = detected.filter((item) => item.tone === "ready");
  const needsLoginLocalItems = detected.filter(
    (item) => item.tone === "needs_login",
  );
  const readyLocalCount = readyLocalItems.length;
  const activeStarter =
    starterIndex !== null ? (FIRST_RUN_STARTERS[starterIndex] ?? null) : null;

  const pickStarter = (index: number): void => {
    const starter = FIRST_RUN_STARTERS[index];
    if (!starter) return;
    setStarterIndex(index);
    setTaskText(starter.prompt);
    setCollabMode(starter.defaultMode);
  };

  const handleSubmit = async (): Promise<void> => {
    const body = taskText.trim();
    if (!body || submitting) return;
    setSubmitting(true);
    try {
      const usesStarterPrompt =
        activeStarter !== null && body === activeStarter.prompt.trim();
      await onSubmitTask({
        body,
        collabMode,
        title: activeStarter ? activeStarter.title : body.slice(0, 18),
        attachments:
          activeStarter && usesStarterPrompt ? activeStarter.sampleAttachments : [],
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="bc-modal-backdrop bc-first-run-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="BotCamp 首次使用引导"
    >
      <div
        className="bc-first-run-modal"
        data-testid="first-run-onboarding-modal"
        data-step={String(step)}
      >
        <div className="bc-welcome-studio-grid">
          <div className="bc-welcome-studio-main">
            <header className="bc-first-run-header">
              <div className="bc-first-run-steps" role="tablist">
                {STEP_PILLS.map((pill) => (
                  <button
                    key={pill.step}
                    type="button"
                    role="tab"
                    aria-selected={step === pill.step}
                    className={`bc-first-run-step-pill ${step === pill.step ? "active" : ""} ${step > pill.step ? "done" : ""}`}
                    data-testid={`first-run-step-pill-${String(pill.step)}`}
                    onClick={() => setStep(pill.step)}
                  >
                    <span className="bc-first-run-step-index">{pill.index}</span>
                    <span>{pill.label}</span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="bc-first-run-skip-link"
                data-testid="first-run-skip-btn"
                onClick={onSkip}
              >
                跳过
              </button>
            </header>

            {step === 1 ? (
              <section className="bc-first-run-body">
                <h2 className="bc-first-run-title">
                  欢迎来到 BotCamp · 把写稿、对接与资料整理交给专属 AI 助理
                </h2>
                <p className="bc-first-run-subtitle">
                  无需任何复杂配置，开箱即可完成日常工作与合作接待：一句话交代任务并在右侧纸面划词改稿，去圈子发合作让专属助理先问清来意，还能把常用介绍存进「我的收藏」随时一键引用。
                </p>

                <div
                  className="bc-first-run-assistant-list"
                  data-testid="first-run-detected-assistants"
                >
                  <div className="bc-first-run-assistant-card builtin ready">
                    <span className="bc-first-run-assistant-icon" aria-hidden="true">
                      <Sparkles size={15} strokeWidth={1.75} />
                    </span>
                    <div className="bc-first-run-assistant-main">
                      <div className="bc-first-run-assistant-name">
                        写作与表格小助理（小文 / 小数）
                      </div>
                      <div className="bc-first-run-assistant-desc">
                        一句话生成方案、表格或网页草稿，右侧纸面划词即可逐句修改
                      </div>
                    </div>
                    <span
                      className="bc-first-run-status-pill ready"
                      style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
                    >
                      <span className="bc-status-dot ready" aria-hidden="true" />
                      <span>免安装就绪</span>
                    </span>
                  </div>

                  <div className="bc-first-run-assistant-card builtin ready">
                    <span className="bc-first-run-assistant-icon" aria-hidden="true">
                      <Bookmark size={15} strokeWidth={1.75} />
                    </span>
                    <div className="bc-first-run-assistant-main">
                      <div className="bc-first-run-assistant-name">
                        圈子 AI 代接待 &amp;「我的收藏」知识夹
                      </div>
                      <div className="bc-first-run-assistant-desc">
                        发合作帖由助理按门槛先问清预算与来意；常用介绍存收藏，多端云同步一键调用
                      </div>
                    </div>
                    <span
                      className="bc-first-run-status-pill ready"
                      style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
                    >
                      <span className="bc-status-dot ready" aria-hidden="true" />
                      <span>开箱即用</span>
                    </span>
                  </div>

                  <div
                    className={`bc-first-run-assistant-card ${readyLocalCount > 0 ? "ready" : "missing"}`}
                    data-testid="first-run-assistant-custom-connect"
                  >
                    <span className="bc-first-run-assistant-icon" aria-hidden="true">
                      <Terminal size={15} strokeWidth={1.75} />
                    </span>
                    <div className="bc-first-run-assistant-main">
                      <div className="bc-first-run-assistant-name">
                        连接自有模型密钥或电脑常驻助手（可选）
                      </div>
                      <div className="bc-first-run-assistant-desc">
                        {readyLocalCount > 0
                          ? `已自动识别并就绪：${readyLocalItems
                              .map((item) => item.displayName)
                              .join("、")}（共 ${String(readyLocalCount)} 位）${
                              needsLoginLocalItems.length > 0
                                ? ` · 另有 ${needsLoginLocalItems
                                    .map((item) => item.displayName)
                                    .join("、")} 待登录`
                                : ""
                            }`
                          : needsLoginLocalItems.length > 0
                            ? `已检测到本机已安装 ${needsLoginLocalItems
                                .map((item) => item.displayName)
                                .join("、")}（完成终端登录后即可调用）`
                            : "支持自动识别 Claude Code、Codex、Antigravity、Gemini、Cursor、OpenCode、Qwen、Kimi 等 18 款主流 CLI"}
                      </div>
                    </div>
                    {readyLocalCount > 0 ? (
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <span className="bc-first-run-connected-tag">已连接</span>
                        {onOpenCliMemoryHub ? (
                          <button
                            type="button"
                            className="bc-btn sm ghost"
                            data-testid="first-run-open-cli-memory-btn"
                            onClick={onOpenCliMemoryHub}
                          >
                            <BrainCircuit size={13} strokeWidth={1.75} />
                            <span>
                              {cliMemoryPulseActive
                                ? "正在整理小本本"
                                : cliMemoryPendingCount > 0
                                  ? `我的小本本 (${String(cliMemoryPendingCount)})`
                                  : "我的小本本"}
                            </span>
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="bc-btn sm ghost"
                          data-testid="first-run-open-setup-btn"
                          onClick={onOpenSetupWizard}
                        >
                          查看全部
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="bc-btn sm"
                        data-testid="first-run-open-setup-btn"
                        onClick={onOpenSetupWizard}
                      >
                        按需连接
                      </button>
                    )}
                  </div>
                </div>

                <footer className="bc-first-run-footer">
                  <button
                    type="button"
                    className="bc-btn ghost"
                    data-testid="first-run-skip-footer-btn"
                    onClick={onSkip}
                  >
                    跳过引导，直接进入首页
                  </button>
                  <button
                    type="button"
                    className="bc-btn primary"
                    data-testid="first-run-to-step2-btn"
                    onClick={() => setStep(2)}
                  >
                    下一步：试做第一件事 →
                  </button>
                </footer>
              </section>
            ) : null}

            {step === 2 ? (
              <section className="bc-first-run-body">
                <h2 className="bc-first-run-title">
                  挑一件小事马上试跑（点选模板或直接输入你的目标）
                </h2>

                <div className="bc-first-run-starter-grid">
                  {FIRST_RUN_STARTERS.map((starter, index) => {
                    const Icon = starter.icon;
                    return (
                      <button
                        key={starter.title}
                        type="button"
                        className={`bc-first-run-starter-card ${starterIndex === index ? "active" : ""}`}
                        data-testid={`first-run-starter-card-${String(index)}`}
                        onClick={() => pickStarter(index)}
                      >
                        <div className="bc-first-run-starter-title">
                          <Icon size={15} strokeWidth={1.75} aria-hidden="true" />
                          <span>{starter.title}</span>
                        </div>
                        <div className="bc-first-run-starter-desc">
                          {starter.description}
                        </div>
                        <div className="bc-first-run-starter-mode">
                          默认：{modeLabel(starter.defaultMode)}
                        </div>
                      </button>
                    );
                  })}
                </div>

                <textarea
                  className="bc-first-run-task-input"
                  data-testid="first-run-task-input"
                  rows={3}
                  value={taskText}
                  placeholder="直接写下你想交给助手的事，例如：把会议纪要整理成三条行动项..."
                  onChange={(e) => {
                    setTaskText(e.target.value);
                    if (
                      activeStarter &&
                      e.target.value.trim() !== activeStarter.prompt.trim()
                    ) {
                      setStarterIndex(null);
                    }
                  }}
                />

                <div className="bc-first-run-mode-row" role="radiogroup" aria-label="协作方式">
                  {FIRST_RUN_MODE_OPTIONS.map((opt) => (
                    <button
                      key={opt.mode}
                      type="button"
                      role="radio"
                      aria-checked={collabMode === opt.mode}
                      className={`bc-first-run-mode-pill ${collabMode === opt.mode ? "active" : ""}`}
                      data-testid={`first-run-collab-mode-${opt.mode}`}
                      title={opt.hint}
                      onClick={() => setCollabMode(opt.mode)}
                    >
                      {opt.label}
                    </button>
                  ))}
                  {collabMode === "compare_two" ? (
                    <span className="bc-first-run-mode-hint">
                      {FIRST_RUN_MODE_OPTIONS[2]?.hint}
                    </span>
                  ) : null}
                </div>

                <footer className="bc-first-run-footer">
                  <button
                    type="button"
                    className="bc-btn ghost"
                    data-testid="first-run-back-btn"
                    onClick={() => setStep(1)}
                  >
                    ← 上一步
                  </button>
                  <div className="bc-first-run-footer-right">
                    {hasShowcase ? (
                      <button
                        type="button"
                        className="bc-btn"
                        data-testid="first-run-view-showcase-btn"
                        onClick={onViewShowcase}
                      >
                        直接打开现成双方案成果示例 →
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="bc-btn primary"
                      data-testid="first-run-submit-task-btn"
                      disabled={submitting || taskText.trim().length === 0}
                      onClick={() => void handleSubmit()}
                    >
                      <span>{submitting ? "正在准备会话..." : "发送并生成我的成果卡"}</span>
                      {submitting ? null : (
                        <ArrowRight size={14} strokeWidth={1.9} aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </footer>
              </section>
            ) : null}

            {step === 3 ? (
              <section className="bc-first-run-body">
                <h2 className="bc-first-run-title">
                  划词改稿、圈子代接待与「我的收藏」三步闭环
                </h2>
                <ol className="bc-first-run-gesture-list">
                  <li>
                    <strong>右侧纸面划词改稿</strong>
                    <span>打开成果后划选任意句子或点表格单元格，写下想怎么改，或对比方案 A / B 一键采用</span>
                  </li>
                  <li>
                    <strong>圈子发合作 · 专属 AI 助理先问清来意</strong>
                    <span>在广场圈子发需求时开启「AI 代接待」，助理按你的门槛先问清预算与交期，合适再推到「待办」</span>
                  </li>
                  <li>
                    <strong>常用介绍存「我的收藏」· 多端云同步随时调用</strong>
                    <span>把项目介绍、合作说明存进「我的收藏」，发帖与派活时点「📚 引用我的收藏」一键插入</span>
                  </li>
                </ol>
                <footer className="bc-first-run-footer">
                  <button
                    type="button"
                    className="bc-btn ghost"
                    onClick={() => setStep(2)}
                  >
                    ← 上一步
                  </button>
                  <div className="bc-first-run-footer-right">
                    {hasShowcase ? (
                      <button
                        type="button"
                        className="bc-btn"
                        data-testid="first-run-step3-showcase-btn"
                        onClick={onViewShowcase}
                      >
                        打开示例成果亲手试试
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="bc-btn primary"
                      data-testid={
                        hasShowcase
                          ? "first-run-step3-finish-btn"
                          : "first-run-step3-showcase-btn"
                      }
                      onClick={onSkip}
                    >
                      开始我的第一件事 →
                    </button>
                  </div>
                </footer>
              </section>
            ) : null}
          </div>

          <aside className="bc-welcome-studio-preview" aria-hidden="true">
            <WelcomePreviewCard
              step={step}
              starter={activeStarter ?? FIRST_RUN_STARTERS[0] ?? null}
              collabMode={collabMode}
            />
          </aside>
        </div>
      </div>
    </div>
  );
}
