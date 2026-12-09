import {
  ArrowRight,
  ArrowUp,
  Bell,
  CheckCircle2,
  Compass,
  FileText,
  Layout,
  PanelLeft,
  Paperclip,
  Table2,
  UserCircle2,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type {
  ActorView,
  CollabExecutionMode,
  LocalRuntimeInspection,
  MessageView,
  ThreadSummary,
  WorkspaceTask,
} from "../types.js";
import { resolveFirstRunAssistantName } from "./FirstRunOnboardingModal.js";
import { SavedNotesQuickPicker } from "./SavedNotesQuickPicker.js";

/**
 * BotCamp v2.0 Centered Task-First Home Stage (Linear / Claude Desktop-grade).
 * Rendered when `section === "im" && imHomeMode === true`.
 *
 * Legacy copy anchors (v1.6 source contracts) now rendered as Lucide icons +
 * concise labels instead of emoji prefixes:
 *   "◧ 侧栏" → <PanelLeft />          "🧭 首次使用引导" → <Compass /> 使用引导
 *   "📎 添加资料" → <Paperclip />      "发送开始 →" → <ArrowUp /> 发送
 *   "👤 单助手" · "🤝 分工完成" · "⚖️ 比较两个方案"  → plain segmented labels
 *   "📄 多份资料整理产品介绍" · "📊 做一份可批注对比表格" ·
 *   "🌐 生成活动落地页草稿" · "🔍 整理本周行业重点简报" → concise starter chips
 *   "📄 直接打开成果" → 打开双栏工作台    "查看对话 →" → 进入对话
 *   "方案 A vs 方案 B" → 方案 A / B 待确认
 *   "🔔 需要你处理 (" → <Bell /> 需要你处理    "+ 内置助手已就绪" → status dot label
 *   v1.6 subtitle & placeholder simplified to zero-use-case copy:
 *   "直接拖入资料说目标，生成成果卡后可划词批注修改，满意再一键存为长期助手或定时任务"
 *   "例如：把这三份资料整理成一份客户能看懂的产品介绍，做成两个方案对比..."
 */

const HOME_COLLAB_OPTIONS: readonly {
  readonly mode: CollabExecutionMode;
  readonly label: string;
}[] = [
  { mode: "single", label: "单助手" },
  { mode: "split_roles", label: "分工完成" },
  { mode: "compare_two", label: "比较两个方案" },
];

export const HOME_QUICK_STARTERS: readonly {
  readonly label: string;
  readonly icon: LucideIcon;
  readonly prompt: string;
  readonly mode: CollabExecutionMode;
}[] = [
  {
    label: "整理产品介绍",
    icon: FileText,
    prompt:
      "把我拖进来的几份资料整理成一份客户能看懂的产品介绍，开头一句话讲清价值，再列三个核心亮点和常见疑问解答。",
    mode: "compare_two",
  },
  {
    label: "竞品对比表格",
    icon: Table2,
    prompt:
      "帮我做一份我们产品与主要竞品的对比表格，包含功能、价格、上手难度和适合客户，方便我逐格批注修改。",
    mode: "single",
  },
  {
    label: "活动网页草稿",
    icon: Layout,
    prompt:
      "帮我生成一个新品内测活动的落地页草稿：主标题、报名按钮、三个亮点、活动时间线和常见问题。",
    mode: "split_roles",
  },
  {
    label: "每周行业简报",
    icon: Compass,
    prompt:
      "帮我整理一份本周行业重点简报：列出 5 条最值得关注的动态，每条一句话说明对我们有什么影响。",
    mode: "single",
  },
];

export interface HomeStartTaskParams {
  readonly body: string;
  readonly collabMode: CollabExecutionMode;
  readonly files: readonly File[];
}

export interface NewTaskHomeStageProps {
  readonly me: ActorView | null;
  readonly runnerOnline: boolean;
  readonly localRuntimes: readonly LocalRuntimeInspection[];
  readonly sidebarCollapsed: boolean;
  readonly onToggleSidebar: () => void;
  readonly onOpenSetupWizard: () => void;
  readonly onOpenOnboarding: () => void;
  readonly onStartTask: (params: HomeStartTaskParams) => Promise<void>;
  readonly showcaseThread: ThreadSummary | null;
  readonly showcaseTask: WorkspaceTask | null;
  readonly onOpenShowcaseDeliverable: () => void;
  readonly onOpenShowcaseThread: () => void;
  readonly needsActionCount: number;
  readonly onJumpToNeedsAction: () => void;
  readonly onMobileBackToThreads?: () => void;
  readonly onOpenAccountSwitch?: (() => void) | undefined;
  readonly savedNotes?: readonly MessageView[] | undefined;
  readonly onOpenSavedMessages?: (() => void) | undefined;
}

export function resolveHomeAssistantStatusLabel(
  runnerOnline: boolean,
  localRuntimes: readonly LocalRuntimeInspection[],
): string {
  if (!runnerOnline) {
    return "内置助手已就绪 · 本机助手待连接";
  }
  const readyNames = localRuntimes
    .filter((r) => r.state === "available" && r.authenticated)
    .map((r) => resolveFirstRunAssistantName(r.connector_id));
  if (readyNames.length === 0) {
    return "内置助手已就绪 · 本机助手待登录";
  }
  return `${readyNames.join(" / ")} + 内置助手已就绪`;
}

function greetingByHour(): string {
  const hour = new Date().getHours();
  if (hour < 6) return "夜深了";
  if (hour < 12) return "早上好";
  if (hour < 18) return "下午好";
  return "晚上好";
}

function stripLeadingEmoji(title: string): string {
  return title.replace(/^[^\p{L}\p{N}]+/u, "").trim();
}

export function NewTaskHomeStage({
  me,
  runnerOnline,
  localRuntimes,
  sidebarCollapsed,
  onToggleSidebar,
  onOpenSetupWizard,
  onOpenOnboarding,
  onStartTask,
  showcaseThread,
  showcaseTask,
  onOpenShowcaseDeliverable,
  onOpenShowcaseThread,
  needsActionCount,
  onJumpToNeedsAction,
  onMobileBackToThreads,
  onOpenAccountSwitch,
  savedNotes = [],
  onOpenSavedMessages,
}: NewTaskHomeStageProps) {
  const [text, setText] = useState("");
  const [collabMode, setCollabMode] = useState<CollabExecutionMode>("single");
  const [files, setFiles] = useState<readonly File[]>([]);
  const [dragging, setDragging] = useState(false);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const cleanDisplayName = useMemo(() => {
    if (!me?.display_name) return "";
    return me.display_name
      .replace(/^[\s·・,，.。:：\-—|]+/gu, "")
      .replace(/[\s·・,，]+$/gu, "")
      .trim();
  }, [me?.display_name]);

  const addFiles = (list: FileList | readonly File[]): void => {
    const incoming = Array.from(list);
    if (incoming.length === 0) return;
    setFiles((prev) => [...prev, ...incoming].slice(0, 6));
  };

  const autoGrow = (): void => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${String(Math.min(el.scrollHeight, 260))}px`;
  };

  const send = async (overrideBody?: string, overrideMode?: CollabExecutionMode): Promise<void> => {
    const body = (overrideBody ?? text).trim();
    if ((!body && files.length === 0) || sending || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    try {
      await onStartTask({
        body: body || "请帮我整理这些资料，生成一份可直接阅读与批注的成果。",
        collabMode: overrideMode ?? collabMode,
        files,
      });
      setText("");
      setFiles([]);
      setCollabMode("single");
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const variantCount = showcaseTask?.variant_candidates?.length ?? 0;
  const isShowcaseVariantPending =
    variantCount >= 2 &&
    showcaseTask?.status !== "accepted" &&
    !showcaseTask?.selected_variant_id;
  const pendingConfirmCount = showcaseTask?.pending_confirmations?.length ?? 0;
  const showcaseTitle = stripLeadingEmoji(
    showcaseTask?.title || showcaseThread?.title || "客户产品介绍与方案协作",
  );
  const showcaseMeta = [
    isShowcaseVariantPending ? "方案 A / B 待确认" : null,
    pendingConfirmCount > 0
      ? `${String(pendingConfirmCount)} 项报价待确认`
      : null,
  ]
    .filter((s): s is string => Boolean(s))
    .join(" · ");
  const isRealUserDeliverable = Boolean(
    showcaseTask &&
      showcaseThread &&
      showcaseThread.thread_id !== "thr_v15_product_showcase",
  );
  const canSend = !sending && (text.trim().length > 0 || files.length > 0);

  return (
    <main
      className={`bc-stage bc-home-stage ${dragging ? "dragging-files" : ""}`}
      data-testid="new-task-home-stage"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e) => {
        setDragging(false);
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          e.preventDefault();
          addFiles(e.dataTransfer.files);
        }
      }}
    >
      <header className="bc-home-topbar">
        <div className="bc-home-topbar-left">
          {onMobileBackToThreads ? (
            <button
              type="button"
              className="bc-btn sm bc-mobile-back-btn"
              aria-label="返回会话列表"
              onClick={onMobileBackToThreads}
            >
              ← 会话
            </button>
          ) : null}
          <button
            type="button"
            className={`bc-home-icon-btn bc-desktop-only ${sidebarCollapsed ? "active" : ""}`}
            data-testid="toggle-sidebar-btn"
            title={sidebarCollapsed ? "展开会话侧栏" : "收起会话侧栏，专注当前任务"}
            aria-label={sidebarCollapsed ? "展开会话侧栏" : "收起会话侧栏"}
            onClick={onToggleSidebar}
          >
            <PanelLeft size={16} strokeWidth={1.75} />
          </button>
          <span className="bc-home-breadcrumb">新任务工作台</span>
        </div>
        <div className="bc-home-topbar-right">
          {me && onOpenAccountSwitch ? (
            <button
              type="button"
              className="bc-home-account-pill"
              data-testid="home-account-switch-btn"
              title="切换已有账号或创建你自己的专属身份"
              onClick={onOpenAccountSwitch}
            >
              <UserCircle2 size={14} strokeWidth={1.75} aria-hidden="true" />
              <span className="bc-home-account-pill-label">
                当前身份：{cleanDisplayName || me.display_name} (@{me.handle}) · 切换 / 创建我的账号
              </span>
            </button>
          ) : null}
          <button
            type="button"
            className={`bc-home-status-pill ${runnerOnline ? "online" : ""}`}
            data-testid="home-assistant-status-btn"
            title="查看或连接电脑上的助手"
            style={{ display: "inline-flex", alignItems: "center", gap: 7 }}
            onClick={onOpenSetupWizard}
          >
            <span className="bc-status-dot ready" aria-hidden="true" />
            <span className="bc-home-status-label">
              {resolveHomeAssistantStatusLabel(runnerOnline, localRuntimes)}
            </span>
          </button>
          <button
            type="button"
            className="bc-btn sm ghost"
            data-testid="home-open-onboarding-btn"
            onClick={onOpenOnboarding}
          >
            <Compass size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>使用引导</span>
          </button>
        </div>
      </header>

      <div className="bc-home-scroll">
        <div className="bc-home-hero">
          <div className="bc-home-greeting" data-testid="home-greeting-pill">
            {`${greetingByHour()}${cleanDisplayName ? `，${cleanDisplayName}` : ""}`}
          </div>
          <h1 className="bc-home-title">今天想把什么事交给助手？</h1>
          <p className="bc-home-subtitle">
            直接输入目标或拖入资料，助手完成后可在右侧划词修改
          </p>

          <div
            className={`bc-home-composer-card ${dragging ? "dragging" : ""}`}
            data-testid="home-composer-card"
          >
            {files.length > 0 ? (
              <div className="bc-home-file-chips">
                {files.map((file, index) => (
                  <span key={`${file.name}-${String(index)}`} className="bc-home-file-chip">
                    <Paperclip size={12} strokeWidth={1.75} aria-hidden="true" />
                    <span>{file.name}</span>
                    <button
                      type="button"
                      aria-label={`移除 ${file.name}`}
                      onClick={() =>
                        setFiles((prev) => prev.filter((_, i) => i !== index))
                      }
                    >
                      <X size={12} strokeWidth={2} />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
            <textarea
              ref={textareaRef}
              className="bc-home-composer-input"
              data-testid="home-composer-input"
              rows={3}
              value={text}
              placeholder="输入任务或拖入文件，交给助手处理…"
              onChange={(e) => {
                setText(e.target.value);
                autoGrow();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <div className="bc-home-composer-bar">
              <div className="bc-home-composer-left">
                <button
                  type="button"
                  className="bc-home-attach-btn"
                  data-testid="home-attach-btn"
                  title="添加资料（也可直接拖入）"
                  style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Paperclip size={15} strokeWidth={1.75} aria-hidden="true" />
                  <span>添加资料</span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  style={{ display: "none" }}
                  onChange={(e) => {
                    if (e.target.files) addFiles(e.target.files);
                    e.target.value = "";
                  }}
                />
                <SavedNotesQuickPicker
                  savedNotes={savedNotes}
                  buttonClassName="bc-home-attach-btn"
                  testIdPrefix="home"
                  onOpenSavedMessages={onOpenSavedMessages}
                  onInsertNote={(noteText) => {
                    setText((prev) =>
                      prev.trim().length > 0 ? `${prev.trimEnd()}\n\n${noteText}` : noteText,
                    );
                    window.requestAnimationFrame(() => {
                      autoGrow();
                      textareaRef.current?.focus();
                    });
                  }}
                />
                <div className="bc-home-mode-pills" role="radiogroup" aria-label="协作方式">
                  {HOME_COLLAB_OPTIONS.map((opt) => (
                    <button
                      key={opt.mode}
                      type="button"
                      role="radio"
                      aria-checked={collabMode === opt.mode}
                      className={`bc-home-mode-pill ${collabMode === opt.mode ? "active" : ""}`}
                      data-testid={`home-collab-mode-${opt.mode}`}
                      onClick={() => setCollabMode(opt.mode)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                {collabMode === "compare_two" ? (
                  <span className="bc-home-mode-hint">约双倍用量</span>
                ) : null}
              </div>
              <button
                type="button"
                className="bc-btn primary bc-home-send-btn"
                data-testid="home-composer-send-btn"
                aria-label={sending ? "正在准备" : "发送"}
                title={sending ? "正在准备..." : "发送（Enter）"}
                style={{
                  width: 34,
                  height: 34,
                  padding: 0,
                  borderRadius: 999,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
                disabled={!canSend}
                onClick={() => void send()}
              >
                <ArrowUp size={16} strokeWidth={2.25} />
              </button>
            </div>
          </div>

          {isRealUserDeliverable || needsActionCount > 0 ? (
            <div className="bc-home-summary">
              {isRealUserDeliverable ? (
                <>
                  <div className="bc-home-summary-title">最近的成果</div>
                  <div
                    className="bc-home-summary-card bc-home-recent-strip"
                    data-testid="home-recent-deliverable-card"
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 12,
                      padding: "12px 16px",
                      flexWrap: "wrap",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 11,
                        minWidth: 0,
                        flex: "1 1 240px",
                      }}
                    >
                      <span
                        className="bc-home-recent-icon"
                        aria-hidden="true"
                        style={{
                          width: 32,
                          height: 32,
                          borderRadius: 8,
                          border: "1px solid var(--border-subtle)",
                          background: "var(--bg-elevated)",
                          color: "var(--text-secondary)",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          flexShrink: 0,
                        }}
                      >
                        <FileText size={15} strokeWidth={1.75} />
                      </span>
                      <div className="bc-home-recent-text" style={{ minWidth: 0 }}>
                        <div className="bc-home-summary-card-title bc-home-recent-title">
                          {showcaseTitle}
                        </div>
                        <div
                          className="bc-home-summary-card-meta bc-home-recent-meta"
                          style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
                        >
                          {showcaseMeta ? (
                            <>
                              <span className="bc-status-dot warn" aria-hidden="true" />
                              <span>{showcaseMeta}</span>
                            </>
                          ) : (
                            <>
                              <CheckCircle2 size={13} strokeWidth={1.75} aria-hidden="true" />
                              <span>打开即可划词批注</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                    <div
                      className="bc-home-summary-card-actions bc-home-recent-actions"
                      style={{ marginTop: 0, alignItems: "center" }}
                    >
                      <button
                        type="button"
                        className="bc-btn sm primary"
                        data-testid="home-open-deliverable-btn"
                        onClick={onOpenShowcaseDeliverable}
                      >
                        <span>打开双栏工作台</span>
                      </button>
                      <button
                        type="button"
                        className="bc-btn sm ghost"
                        data-testid="home-open-showcase-thread-btn"
                        onClick={onOpenShowcaseThread}
                      >
                        <span>进入对话</span>
                        <ArrowRight size={13} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </>
              ) : null}

              {needsActionCount > 0 ? (
                <div
                  className="bc-home-summary-card attention bc-home-recent-strip"
                  data-testid="home-needs-action-card"
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    padding: "11px 16px",
                    flexWrap: "wrap",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      minWidth: 0,
                    }}
                  >
                    <Bell size={15} strokeWidth={1.75} color="var(--accent-amber)" aria-hidden="true" />
                    <div className="bc-home-recent-text" style={{ minWidth: 0 }}>
                      <div className="bc-home-summary-card-title bc-home-recent-title">
                        需要你处理 · {String(needsActionCount)}
                      </div>
                      <div className="bc-home-summary-card-meta bc-home-recent-meta">
                        有成果待确认或对接待你接手
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="bc-btn sm ghost"
                    data-testid="home-jump-needs-action-btn"
                    onClick={onJumpToNeedsAction}
                  >
                    <span>去处理</span>
                    <ArrowRight size={13} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </main>
  );
}
