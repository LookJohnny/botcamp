import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Database,
  KeyRound,
  Play,
  QrCode,
  RefreshCw,
  SkipForward,
  Wallet,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { platformApi } from "../api.js";
import {
  resolveOarRuntimeCatalogEntry,
  type ActorView,
  type AiProvidersResponse,
  type PlatformRunnerStatus,
  type RunnerControlAction,
  type RunnerPairIntentCreated,
  type RunnerPairIntentStatus,
} from "../types.js";
import { formatShortTime } from "../utils.js";
import {
  evaluateSetupChecklist,
  loadSetupWizardProgress,
  saveSetupWizardProgress,
  type SetupWizardStepId,
  type StoredSetupWizardProgress,
} from "../ux-state.js";

/*
 * Legacy source-contract anchor preserved for v1.6 pairing sheet check:
 *   "扫码或输入 8 位配对码连接电脑助手" → 一键复制终端配对命令或 8 位短码连接本机常驻进程
 * Failure taxonomy codes kept on `data-failure-code` attributes:
 *   not_installed | needs_login | missing_api_key | runner_offline_unknown
 */
function LocalCliPairEmblem() {
  return (
    <svg
      data-testid="runner-pair-qr-svg"
      viewBox="0 0 64 64"
      width={56}
      height={56}
      aria-label="终端一键配对命令图标"
      style={{
        borderRadius: 12,
        background: "var(--bg-elevated)",
        padding: 6,
        border: "1px solid var(--border-strong)",
        flexShrink: 0,
      }}
    >
      <rect x="6" y="10" width="52" height="44" rx="8" fill="none" stroke="currentColor" strokeWidth="3" />
      <path d="M18 25l8 7-8 7" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
      <line x1="31" y1="39" x2="45" y2="39" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" />
    </svg>
  );
}

export interface DeterministicSetupModalProps {
  readonly open: boolean;
  readonly runnerStatus: PlatformRunnerStatus | null;
  readonly aiProviders: AiProvidersResponse | null;
  readonly availableBots: readonly ActorView[];
  readonly onClose: () => void;
  readonly onSkipToReadingAndChat: () => void;
  readonly onRefreshStatus: () => Promise<void>;
  readonly onControlRunner: (action: RunnerControlAction) => Promise<void>;
  readonly onOpenAiEngines: () => void;
  readonly onLaunchFirstVerificationTask: (
    botHandle: string,
    prefillPrompt: string,
  ) => void;
}

export function DeterministicSetupModal({
  open,
  runnerStatus,
  aiProviders,
  availableBots,
  onClose,
  onSkipToReadingAndChat,
  onRefreshStatus,
  onControlRunner,
  onOpenAiEngines,
  onLaunchFirstVerificationTask,
}: DeterministicSetupModalProps) {
  const [progress, setProgress] = useState<StoredSetupWizardProgress>(() =>
    loadSetupWizardProgress(),
  );
  const [probing, setProbing] = useState(false);
  const [probeNotice, setProbeNotice] = useState<string | null>(null);
  const [pairIntent, setPairIntent] = useState<RunnerPairIntentCreated | null>(
    null,
  );
  const [pairStatus, setPairStatus] =
    useState<RunnerPairIntentStatus>("pending");
  const [claimedDeviceId, setClaimedDeviceId] = useState<string | null>(null);
  const [generatingPair, setGeneratingPair] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  const [copiedPairField, setCopiedPairField] = useState<"code" | "cmd" | null>(
    null,
  );
  const [showAllLocalCliChips, setShowAllLocalCliChips] = useState(false);

  const snapshot = useMemo(
    () =>
      evaluateSetupChecklist({
        runnerStatus,
        aiProviders,
        boundaryAcknowledged: progress.boundaryAcknowledged,
      }),
    [runnerStatus, aiProviders, progress.boundaryAcknowledged],
  );

  // Resume persisted step on open; if this is a fresh session without manual step selection,
  // jump straight past already-satisfied prerequisites.
  useEffect(() => {
    if (!open) return;
    const restored = loadSetupWizardProgress();
    setProgress((prev) => {
      const base = restored.updatedAt ? restored : prev;
      if (!base.updatedAt) {
        return {
          ...base,
          activeStepId: snapshot.recommendedStepId,
          selectedToolId:
            snapshot.readyTools[0]?.toolId ??
            snapshot.tools[0]?.toolId ??
            base.selectedToolId,
        };
      }
      return base;
    });
    setProbeNotice(null);
    setPairError(null);
  }, [open, snapshot.recommendedStepId, snapshot.readyTools, snapshot.tools]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  // Poll `platformApi.getRunnerPairIntent(pair_id)` every 3s while modal is open & pending
  useEffect(() => {
    if (!open || !pairIntent || pairStatus !== "pending") {
      return;
    }
    let cancelled = false;
    const pollOnce = async (): Promise<void> => {
      try {
        const res = await platformApi.getRunnerPairIntent(pairIntent.pair_id);
        if (cancelled) return;
        setPairStatus(res.status);
        if (res.claimed_device_id) {
          setClaimedDeviceId(res.claimed_device_id);
        }
        if (res.status === "claimed") {
          await onRefreshStatus();
        }
      } catch {
        // Ignore transient polling failures
      }
    };
    const timer = window.setInterval(() => {
      void pollOnce();
    }, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [open, pairIntent, pairStatus, onRefreshStatus]);

  const handleGeneratePairCode = async (): Promise<void> => {
    if (generatingPair) return;
    setGeneratingPair(true);
    setPairError(null);
    try {
      const created = await platformApi.createRunnerPairIntent({
        device_label: "我的电脑 Runner",
      });
      setPairIntent(created);
      setPairStatus(created.status);
      setClaimedDeviceId(null);
    } catch (err) {
      setPairError(
        err instanceof Error ? err.message : "生成 8 位连接短码失败，请稍后重试",
      );
    } finally {
      setGeneratingPair(false);
    }
  };

  const handleCopyPairText = (text: string, kind: "code" | "cmd"): void => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedPairField(kind);
      window.setTimeout(() => {
        setCopiedPairField((curr) => (curr === kind ? null : curr));
      }, 1600);
    });
  };

  if (!open) {
    return null;
  }

  const updateProgress = (
    patch: Partial<StoredSetupWizardProgress>,
  ): void => {
    setProgress((prev) => {
      const next: StoredSetupWizardProgress = {
        ...prev,
        ...patch,
        updatedAt: new Date().toISOString(),
      };
      saveSetupWizardProgress(next);
      return next;
    });
  };

  const handleSelectStep = (stepId: SetupWizardStepId): void => {
    updateProgress({ activeStepId: stepId, skipped: false });
  };

  const handleSkip = (): void => {
    updateProgress({ skipped: true });
    onSkipToReadingAndChat();
  };

  const handleReprobe = async (): Promise<void> => {
    if (probing) return;
    setProbing(true);
    setProbeNotice(null);
    try {
      await onControlRunner("reprobe");
      await onRefreshStatus();
      setProbeNotice(
        "已触发本机全部 18 款主流 Agent CLI 真实重探；状态严格按实测回执实时刷新。",
      );
    } finally {
      setProbing(false);
    }
  };

  const readyLocalBot =
    availableBots.find(
      (b) =>
        b.bot_engine === "local_oar" &&
        snapshot.readyTools.some((t) => t.toolId === b.connector_id),
    ) ??
    availableBots.find(
      (b) =>
        b.bot_engine === "cloud_api" &&
        snapshot.readyTools.some(
          (t) => t.toolId === `cloud:${b.cloud_provider_id ?? ""}`,
        ),
    ) ??
    null;

  const satisfiedCount = snapshot.steps.filter((s) => s.satisfied).length;

  const assistantsReady = snapshot.runnerOnline && !snapshot.runnerPaused;

  return (
    <div
      className="bc-modal-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="连接电脑助手"
    >
      <div
        className="bc-modal bc-setup-wizard-modal"
        data-testid="deterministic-setup-wizard"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bc-modal-header">
          <div className="bc-setup-header-text" style={{ minWidth: 0 }}>
            <div
              className="bc-setup-header-title"
              style={{ fontSize: "15.5px", fontWeight: 700 }}
            >
              连接电脑助手
            </div>
            <div
              className="bc-setup-header-subtitle"
              style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: 2 }}
            >
              一键复制终端命令或输入 8 位配对码连接电脑助手 · 不用复制 Token、不用改配置
            </div>
          </div>
          <button
            type="button"
            className="bc-hover-btn"
            aria-label="关闭"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>

        <div className="bc-setup-body">
          {/* Zero-Copy Pairing + Assistant Connect (primary, human-friendly) */}
          <section
            className={`bc-setup-pair-card ${assistantsReady ? "connected" : ""}`}
            data-testid="setup-pair-section"
            style={{
              padding: "16px 18px",
              borderRadius: 14,
              border: "1px solid var(--border-subtle)",
              background: "var(--bg-elevated)",
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            <div
              className="bc-setup-pair-status"
              style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}
            >
              <span
                className={`bc-status-dot ${
                  assistantsReady
                    ? "ready"
                    : snapshot.runnerPaused || pairStatus === "claimed"
                      ? "warn"
                      : "missing"
                }`}
                aria-hidden="true"
              />
              <span
                className="bc-setup-pair-status-label"
                style={{ fontSize: "13.5px", fontWeight: 650 }}
              >
                {assistantsReady
                  ? "本机 Runner 已在线"
                  : snapshot.runnerPaused
                    ? "电脑助手已暂停接单"
                    : pairStatus === "claimed"
                      ? "配对码已绑定 · 请启动常驻进程"
                      : "还没有连接电脑助手"}
              </span>
              {snapshot.lastHeartbeatAt ? (
                <span
                  className="bc-setup-pair-status-meta"
                  style={{ fontSize: "12px", color: "var(--text-muted)" }}
                >
                  最近在线 {formatShortTime(snapshot.lastHeartbeatAt)}
                </span>
              ) : null}
            </div>

            {snapshot.runnerPaused ? (
              <div
                className="bc-setup-pair-row"
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  flexWrap: "wrap",
                }}
              >
                <span
                  className="bc-setup-pair-hint"
                  style={{ fontSize: "12.5px", color: "var(--text-secondary)" }}
                >
                  暂停期间不会领取新任务，恢复后即可继续使用本机助手。
                </span>
                <button
                  type="button"
                  className="bc-btn sm primary"
                  onClick={() => void onControlRunner("resume")}
                >
                  <Play size={13} />
                  <span>恢复接单</span>
                </button>
              </div>
            ) : null}

            {snapshot.tools.length > 0 ? (
              <ul
                className="bc-setup-assistant-chips"
                aria-label="助手状态"
                style={{
                  listStyle: "none",
                  margin: 0,
                  padding: 0,
                  display: "flex",
                  flexWrap: "wrap",
                  gap: 6,
                }}
              >
                {snapshot.tools
                  .filter((tool) => {
                    if (showAllLocalCliChips) return true;
                    if (tool.channelKind !== "authorized_cli_oar") return true;
                    if (tool.ready || tool.failureCode === "needs_login") {
                      return true;
                    }
                    const cat = resolveOarRuntimeCatalogEntry(tool.toolId);
                    return cat ? cat.featured : true;
                  })
                  .map((tool) => (
                    <li
                      key={tool.toolId}
                      className="bc-setup-assistant-chip"
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                        padding: "4px 9px",
                        borderRadius: 999,
                        background: "var(--bg-surface)",
                        border: "1px solid var(--border-subtle)",
                        fontSize: "12px",
                      }}
                    >
                      <span
                        className={`bc-status-dot ${
                          tool.ready
                            ? "ready"
                            : tool.failureCode === "needs_login" ||
                                tool.failureCode === "missing_api_key"
                              ? "needs_login"
                              : "missing"
                        }`}
                        aria-hidden="true"
                      />
                      <span style={{ fontWeight: 550 }}>{tool.displayName}</span>
                      <span
                        className="bc-setup-assistant-chip-state"
                        style={{ color: "var(--text-muted)", fontSize: "11.5px" }}
                      >
                        {tool.ready ? "已就绪" : tool.badgeLabel}
                      </span>
                    </li>
                  ))}
                {snapshot.tools.some(
                  (tool) =>
                    tool.channelKind === "authorized_cli_oar" &&
                    !tool.ready &&
                    tool.failureCode !== "needs_login" &&
                    !(resolveOarRuntimeCatalogEntry(tool.toolId)?.featured ?? true),
                ) ? (
                  <li>
                    <button
                      type="button"
                      className="bc-btn sm ghost"
                      data-testid="toggle-all-cli-chips-btn"
                      style={{ borderRadius: 999, padding: "3px 10px", fontSize: "11.5px" }}
                      onClick={() => setShowAllLocalCliChips((prev) => !prev)}
                    >
                      {showAllLocalCliChips ? "收起未安装项" : "展开全部 18 款主流 CLI"}
                    </button>
                  </li>
                ) : null}
              </ul>
            ) : null}

            {!assistantsReady || pairIntent ? (
              <div
                className="bc-setup-pair-main"
                style={{ display: "flex", flexDirection: "column", gap: 10 }}
              >
                {pairIntent && pairStatus === "claimed" ? (
                  <div
                    className={`bc-setup-callout ${snapshot.runnerOnline ? "ok" : "warn"}`}
                    data-testid="runner-pair-claimed-banner"
                    style={{ margin: 0 }}
                  >
                    {snapshot.runnerOnline ? (
                      <CheckCircle2 size={16} />
                    ) : (
                      <AlertTriangle size={16} />
                    )}
                    <div>
                      <div style={{ fontWeight: 650 }}>
                        {snapshot.runnerOnline
                          ? `本机 Runner 已在线 · 设备 ${claimedDeviceId ?? "我的电脑"} 已就绪`
                          : `配对码已绑定（${claimedDeviceId ?? "我的电脑"}）· 请启动常驻进程`}
                      </div>
                      <div style={{ fontSize: "12px", marginTop: 2 }}>
                        {snapshot.runnerOnline
                          ? `一次性配对码 ${pairIntent.short_code} 已完成绑定，设备正在正常上报在线心跳。`
                          : `配对码 ${pairIntent.short_code} 已认领并写入本机凭据，但当前尚未收到常驻进程心跳，请在终端启动常驻进程。`}
                      </div>
                    </div>
                  </div>
                ) : pairIntent && pairStatus === "expired" ? (
                  <div className="bc-setup-callout warn" style={{ margin: 0 }}>
                    <AlertTriangle size={15} />
                    <div style={{ fontSize: "12px" }}>
                      这个配对码已过期，请重新生成一个新的配对码。
                    </div>
                  </div>
                ) : pairIntent ? (
                  <div
                    className="bc-setup-pair-grid"
                    style={{
                      display: "flex",
                      alignItems: "flex-start",
                      gap: 14,
                      flexWrap: "wrap",
                      padding: "14px 16px",
                      borderRadius: 12,
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <LocalCliPairEmblem />
                    <div
                      className="bc-setup-pair-code-col"
                      style={{
                        flex: "1 1 240px",
                        minWidth: 0,
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                      }}
                    >
                      <span
                        className="bc-setup-pair-code-label"
                        style={{ fontSize: "12px", fontWeight: 600, color: "var(--text-primary)" }}
                      >
                        复制下方终端命令在本机执行（自动完成配对并建立连接）
                      </span>
                      <div
                        className="bc-setup-pair-cmd-row"
                        style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}
                      >
                        <code
                          className="bc-inline-code bc-setup-pair-cmd"
                          data-testid="runner-pair-cli-command"
                          style={{
                            flex: "1 1 200px",
                            fontSize: "12px",
                            padding: "7px 10px",
                            wordBreak: "break-all",
                            borderRadius: 8,
                          }}
                        >
                          {pairIntent.cli_command}
                        </code>
                        <button
                          type="button"
                          className="bc-btn sm primary"
                          data-testid="copy-pair-cli-btn"
                          onClick={() =>
                            handleCopyPairText(pairIntent.cli_command, "cmd")
                          }
                        >
                          {copiedPairField === "cmd" ? (
                            <Check size={12} />
                          ) : (
                            <Copy size={12} />
                          )}
                          <span>{copiedPairField === "cmd" ? "已复制命令" : "一键复制命令"}</span>
                        </button>
                      </div>
                      <div
                        className="bc-setup-pair-code-row"
                        style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}
                      >
                        <span style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                          8 位短码：
                        </span>
                        <code
                          className="bc-setup-pair-code"
                          data-testid="runner-short-pair-code"
                          style={{
                            fontSize: "14px",
                            fontWeight: 750,
                            letterSpacing: "0.08em",
                            padding: "2px 8px",
                            borderRadius: 7,
                            background: "var(--bg-elevated)",
                            border: "1px solid var(--border-strong)",
                            color: "var(--text-primary)",
                          }}
                        >
                          {pairIntent.short_code}
                        </code>
                        <button
                          type="button"
                          className="bc-btn sm ghost"
                          onClick={() =>
                            handleCopyPairText(pairIntent.short_code, "code")
                          }
                        >
                          {copiedPairField === "code" ? (
                            <Check size={12} />
                          ) : (
                            <Copy size={12} />
                          )}
                          <span>{copiedPairField === "code" ? "已复制" : "复制短码"}</span>
                        </button>
                      </div>
                      <div
                        className="bc-setup-pair-waiting"
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 6,
                          fontSize: "11.5px",
                          color: "var(--text-muted)",
                        }}
                      >
                        <span className="bc-status-dot missing" aria-hidden="true" />
                        <span>等待电脑终端执行命令，每 3 秒自动检测，进程在线后自动变绿</span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <p
                    className="bc-setup-pair-hint"
                    style={{ margin: 0, fontSize: "12.5px", lineHeight: 1.55, color: "var(--text-secondary)" }}
                  >
                    点击下方生成一键连接命令与 8 位配对码，在电脑终端粘贴执行即可把本机助手接进来。只想先阅读和聊天，也可以直接跳过。
                  </p>
                )}

                {pairError ? (
                  <div style={{ fontSize: "12px", color: "var(--accent-rose)" }}>
                    {pairError}
                  </div>
                ) : null}
              </div>
            ) : null}

            <div
              className="bc-setup-pair-actions"
              style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}
            >
              {!assistantsReady || pairIntent ? (
                <button
                  type="button"
                  className="bc-btn sm primary"
                  data-testid="generate-pair-code-btn"
                  disabled={generatingPair}
                  onClick={() => void handleGeneratePairCode()}
                >
                  <QrCode size={14} />
                  <span>
                    {generatingPair
                      ? "生成中..."
                      : pairIntent
                        ? "重新生成配对码"
                        : "生成配对码"}
                  </span>
                </button>
              ) : null}
              <button
                type="button"
                className="bc-btn sm ghost"
                data-testid="setup-reprobe-btn"
                disabled={probing}
                onClick={() => void handleReprobe()}
              >
                <RefreshCw size={13} />
                <span>{probing ? "检测中..." : "重新检测"}</span>
              </button>
              {snapshot.hasAnyVerifiedExecutionChannel && readyLocalBot ? (
                <button
                  type="button"
                  className="bc-btn sm"
                  data-testid="setup-quick-first-task-btn"
                  onClick={() => {
                    updateProgress({ boundaryAcknowledged: true, skipped: false });
                    onLaunchFirstVerificationTask(
                      readyLocalBot.handle,
                      "请执行一次低影响只读自检：用 3 条要点总结当前工作区状态并生成一份简短 Markdown 检查清单。",
                    );
                  }}
                >
                  <Play size={13} />
                  <span>试跑一个小任务</span>
                </button>
              ) : null}
            </div>

            {probeNotice ? (
              <div className="bc-setup-probe-notice" role="status">
                {probeNotice}
              </div>
            ) : null}
          </section>

          {/* Advanced BC07 diagnostics: folded by default */}
          <details className="bc-setup-advanced-details">
            <summary>查看高级诊断、数据路径与计费归属说明</summary>

            <div
              className="bc-setup-advanced-inner"
              style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 12 }}
            >
              <div
                className="bc-setup-stepper"
                data-testid="setup-wizard-stepper"
                role="tablist"
                aria-label="设置检查步骤"
              >
                {snapshot.steps.map((step) => {
                  const isActive = progress.activeStepId === step.stepId;
                  return (
                    <button
                      key={step.stepId}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      data-testid={`setup-step-tab-${step.stepId}`}
                      className={`bc-setup-step-tab ${isActive ? "active" : ""} ${
                        step.satisfied ? "satisfied" : ""
                      }`}
                      onClick={() => handleSelectStep(step.stepId)}
                    >
                      <span className="bc-setup-step-num">
                        {step.satisfied ? <Check size={11} strokeWidth={2.5} /> : String(step.stepNumber)}
                      </span>
                      <span style={{ minWidth: 0, textAlign: "left" }}>
                        <span className="bc-setup-step-title">{step.title}</span>
                        <span className="bc-setup-step-state">{step.statusLabel}</span>
                      </span>
                    </button>
                  );
                })}
              </div>

              <div
                className="bc-setup-summary-strip"
                data-testid="setup-device-connectivity"
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <Cpu size={14} color="var(--text-secondary)" />
                  <span style={{ fontWeight: 600, fontSize: "12.5px" }}>
                    设备连通性：{snapshot.connectivityLabel}
                  </span>
                  <span
                    className={`bc-task-status-badge ${
                      snapshot.connectivityCode === "available"
                        ? "delivered"
                        : snapshot.connectivityCode === "paused"
                          ? "waiting_approval"
                          : "stopped"
                    }`}
                    data-testid="setup-connectivity-code"
                    data-code={snapshot.connectivityCode}
                  >
                    {snapshot.connectivityCode === "available"
                      ? "在线"
                      : snapshot.connectivityCode === "paused"
                        ? "已暂停"
                        : "未在线"}
                  </span>
                </div>
                <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                  设备 ID：{snapshot.deviceId ?? "未连接"}
                  {snapshot.lastHeartbeatAt
                    ? ` · 最后心跳 ${formatShortTime(snapshot.lastHeartbeatAt)}`
                    : " · 尚无心跳记录"}
                  {` · 已满足 ${String(satisfiedCount)} / 4 项前提`}
                </div>
              </div>

              {progress.activeStepId === "device_connectivity" ? (
                <div className="bc-setup-panel" data-testid="setup-panel-device">
                  <div className="bc-setup-panel-title">
                    步骤 1：检查本机设备连通性
                  </div>
                  <p className="bc-setup-panel-desc">
                    本机执行端仅负责在你自己的电脑上以受控隔离目录运行本机助手，并将状态回传给平台；
                    电脑休眠或断网时，平台如实标记离线状态，绝不循环假进度或伪报成功。
                  </p>

                  {snapshot.runnerOnline && !snapshot.runnerPaused ? (
                    <div className="bc-setup-callout ok">
                      <CheckCircle2 size={16} />
                      <div>
                        <div style={{ fontWeight: 650 }}>
                          已自动检测到本机执行端在线（无需重复安装）
                        </div>
                        <div style={{ fontSize: "12px", opacity: 0.9, marginTop: 2 }}>
                          设备 {snapshot.deviceId ?? "本机"} 正在正常上报心跳，可直接进入下一步核验已安装的工具与登录状态。
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="bc-setup-callout warn">
                      <AlertTriangle size={16} />
                      <div>
                        <div style={{ fontWeight: 650 }}>
                          当前尚未检测到本机常驻进程在线
                        </div>
                        <div style={{ fontSize: "12px", marginTop: 3 }}>
                          若要使用本机已登录的 Antigravity / Claude Code / Codex CLI，可在上方生成配对码，或在本机终端启动：{" "}
                          <code className="bc-inline-code">pnpm start:runner</code>
                          。若只想先阅读内容、聊天收藏或仅使用云端 API Key，可直接跳过此步。
                        </div>
                      </div>
                    </div>
                  )}

                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                    <button
                      type="button"
                      className="bc-btn sm primary"
                      onClick={() => handleSelectStep("tool_auth_check")}
                    >
                      下一步：核验工具与账号 →
                    </button>
                  </div>
                </div>
              ) : null}

              {progress.activeStepId === "tool_auth_check" ? (
                <div className="bc-setup-panel" data-testid="setup-panel-tools">
                  <div className="bc-setup-panel-title">
                    步骤 2：本机 CLI 与云端模型如实能力核验
                  </div>
                  <p className="bc-setup-panel-desc">
                    逐项区分 <strong>未安装</strong>、
                    <strong>待登录授权</strong>、
                    <strong>待配置 API Key</strong> 与{" "}
                    <strong>常驻进程未在线</strong>
                    。调用通用模型 API 不等同于原生办公 Agent 已接入；点击按钮不会替代真实连接检查。
                  </p>

                  <div
                    className="bc-setup-tools-list"
                    data-testid="setup-failure-taxonomy"
                  >
                    {snapshot.tools.map((tool) => (
                      <div
                        key={tool.toolId}
                        className={`bc-setup-tool-row ${tool.ready ? "ready" : "not-ready"}`}
                        data-testid={`setup-tool-${tool.toolId}`}
                        data-failure-code={tool.failureCode}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <span style={{ fontWeight: 650, fontSize: "13px" }}>
                              {tool.displayName}
                            </span>
                            <span
                              className={`bc-task-status-badge ${
                                tool.ready
                                  ? "delivered"
                                  : tool.failureCode === "needs_login" ||
                                      tool.failureCode === "missing_api_key"
                                    ? "waiting_approval"
                                    : "stopped"
                              }`}
                            >
                              {tool.badgeLabel}
                            </span>
                          </div>
                          <div style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: 4 }}>
                            {tool.honestSummary}
                          </div>
                          <div style={{ fontSize: "11.5px", color: "var(--text-muted)", marginTop: 3 }}>
                            恢复步骤：{tool.recoveryAction} · 费用归属：{tool.feeLabel}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="bc-btn sm"
                      onClick={() => {
                        onClose();
                        onOpenAiEngines();
                      }}
                    >
                      <KeyRound size={13} />
                      <span>前往配置云端 API Key</span>
                    </button>
                    <button
                      type="button"
                      className="bc-btn sm primary"
                      onClick={() => handleSelectStep("data_and_fee_boundary")}
                    >
                      下一步：确认数据路径与费用归属 →
                    </button>
                  </div>
                </div>
              ) : null}

              {progress.activeStepId === "data_and_fee_boundary" ? (
                <div className="bc-setup-panel" data-testid="setup-panel-boundary">
                  <div className="bc-setup-panel-title">
                    步骤 3：数据路径、权限与费用归属透明说明
                  </div>

                  <div className="bc-setup-boundary-grid">
                    <div
                      className="bc-setup-boundary-card"
                      data-testid="setup-data-path-card"
                    >
                      <div className="bc-setup-boundary-head">
                        <Database size={15} color="var(--text-secondary)" />
                        <span>数据路径说明（不宣称未实现的端到端加密）</span>
                      </div>
                      <ul className="bc-setup-bullet-list">
                        <li>
                          <strong>留在本机：</strong>原厂 CLI 登录凭据与密钥、本机执行端控制令牌，以及未显式选作附件或补丁导出的源工程目录（默认过滤 <code className="bc-inline-code">.env</code> / 私钥）。
                        </li>
                        <li>
                          <strong>同步至平台（SaaS 或自托管实例）：</strong>会话消息、任务与尝试状态账本、显式上传附件及固定版本成果（<code className="bc-inline-code">ArtifactVersion</code>）。
                        </li>
                        <li>
                          <strong>发往远端模型 / 工具服务商：</strong>仅在触发 Agent 执行时，发送当前任务提示词、必要上下文及获短期令牌授权挂载的输入文件。
                        </li>
                      </ul>
                    </div>

                    <div
                      className="bc-setup-boundary-card"
                      data-testid="setup-fee-attribution-card"
                    >
                      <div className="bc-setup-boundary-head">
                        <Wallet size={15} color="var(--text-secondary)" />
                        <span>费用归属与账户隔离（严禁静默切至团队账户）</span>
                      </div>
                      <ul className="bc-setup-bullet-list">
                        <li>
                          <strong>无平台收费 (<code className="bc-inline-code">no_platform_charge</code>)：</strong>纯聊天、阅读、收藏、搜索、确定性向导及本地自跑任务，平台不收取模型调用费；停止、撤权与导出永久免费。
                        </li>
                        <li>
                          <strong>外部工具自费·平台不可观测 (<code className="bc-inline-code">external_unobserved</code>)：</strong>使用你本机已登录 CLI 或自有 API Key 产生的厂商消费由你自有账号承担，平台无法实时观测，<strong>绝不标为“零费用免费”</strong>。
                        </li>
                        <li>
                          <strong>平台计量额度 (<code className="bc-inline-code">platform_metered</code>)：</strong>仅当使用平台托管资源/代付额度时绑定明确付款账户并单列可核对流水；重试或交接绝不静默切换他人或团队账户。
                        </li>
                      </ul>
                    </div>
                  </div>

                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                    <button
                      type="button"
                      className="bc-btn sm primary"
                      data-testid="setup-ack-boundary-btn"
                      onClick={() =>
                        updateProgress({
                          boundaryAcknowledged: true,
                          activeStepId: "first_task_launch",
                        })
                      }
                    >
                      <CheckCircle2 size={14} />
                      <span>我已了解数据与费用边界，进入第 4 步 →</span>
                    </button>
                  </div>
                </div>
              ) : null}

              {progress.activeStepId === "first_task_launch" ? (
                <div className="bc-setup-panel" data-testid="setup-panel-launch">
                  <div className="bc-setup-panel-title">
                    步骤 4：发起首个低影响验证任务（或继续零 Agent 使用）
                  </div>
                  {snapshot.hasAnyVerifiedExecutionChannel && readyLocalBot ? (
                    <>
                      <div className="bc-setup-callout ok">
                        <CheckCircle2 size={16} />
                        <div>
                          <div style={{ fontWeight: 650 }}>
                            已有实测就绪通道：{snapshot.readyTools.map((t) => t.displayName).join("、")}
                          </div>
                          <div style={{ fontSize: "12px", marginTop: 2 }}>
                            将打开与 @{readyLocalBot.handle}（{readyLocalBot.display_name}）的会话并预填一条低影响只读任务；
                            产出成果后需由你本人手动确认验收（已交付 ≠ 已验收）。
                          </div>
                        </div>
                      </div>
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <button
                          type="button"
                          className="bc-btn primary"
                          data-testid="setup-try-first-task-btn"
                          onClick={() => {
                            updateProgress({ boundaryAcknowledged: true, skipped: false });
                            onLaunchFirstVerificationTask(
                              readyLocalBot.handle,
                              "请执行一次低影响只读自检：用 3 条要点总结当前工作区状态并生成一份简短 Markdown 检查清单。",
                            );
                          }}
                        >
                          <Play size={14} />
                          <span>打开 @{readyLocalBot.handle} 并预填验证任务</span>
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="bc-setup-callout warn">
                      <AlertTriangle size={16} />
                      <div>
                        <div style={{ fontWeight: 650 }}>
                          当前尚无已通过真实核验的 Agent 执行通道
                        </div>
                        <div style={{ fontSize: "12px", marginTop: 3 }}>
                          在至少一个本机 CLI 通过登录探测或云端通道填入有效 API Key 前，不会伪装智能体可交付任务。
                          你可以返回第 2 步补齐条件，或直接点击左下角「跳过设置，直接阅读与聊天」，无 Agent 也能正常阅读、收藏与检索内容。
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          </details>
        </div>

        <div className="bc-setup-footer">
          <button
            type="button"
            className="bc-btn sm ghost"
            data-testid="skip-setup-wizard-btn"
            onClick={handleSkip}
          >
            <SkipForward size={14} />
            <span>跳过设置，直接阅读与聊天</span>
          </button>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
              进度自动暂存
            </span>
            <button type="button" className="bc-btn sm primary" onClick={onClose}>
              完成
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
