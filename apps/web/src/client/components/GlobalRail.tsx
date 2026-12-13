import {
  Bot,
  BrainCircuit,
  Check,
  Clock,
  Cloud,
  Compass,
  Download,
  Inbox,
  KeyRound,
  Laptop,
  Link2,
  Lock,
  MessageSquare,
  Minimize2,
  Moon,
  SlidersHorizontal,
  Sun,
  UserPlus,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type {
  ActorView,
  LocalRuntimeInspection,
  RailSection,
  SwitchableAccount,
  ThemeMode,
} from "../types.js";
import { Avatar } from "./Avatar.js";

/*
 * Legacy copy anchors (v1.0 / v1.6 source contracts) — the v2.0 rail renders
 * these as Lucide icons + plain labels: "🧭 新手引导" → <Compass /> 新手引导.
 * The 待办 entry keeps its 对接中心 semantics (see title below).
 */
export interface GlobalRailProps {
  readonly section: RailSection;
  readonly onSelectSection: (section: RailSection) => void;
  readonly totalUnreadCount: number;
  readonly pendingDecisionCount: number;
  readonly matchedScreeningCount?: number;
  readonly onboardingCompletedCount?: number;
  readonly onboardingAllCompleted?: boolean;
  readonly onOpenGuide: () => void;
  readonly runnerOnline: boolean;
  readonly runnerPaused?: boolean;
  readonly localRuntimes: readonly LocalRuntimeInspection[];
  readonly theme: ThemeMode;
  readonly onToggleTheme: () => void;
  readonly me: ActorView | null;
  readonly switchableHumans: readonly SwitchableAccount[];
  readonly onSwitchAccount: (account: SwitchableAccount) => void;
  readonly onOpenRegisterModal: () => void;
  readonly onOpenRunnerControl: () => void;
  readonly onOpenAiEngines?: () => void;
  readonly onOpenSetupWizard?: () => void;
  readonly onOpenCloudSync?: () => void;
  readonly cloudSyncConnected?: boolean;
  readonly onOpenGovernanceExport?: () => void;
  readonly onOpenSchedulesManager?: () => void;
  readonly onOpenAccountSecurity?: () => void;
  readonly onOpenMyProfile?: (() => void) | undefined;
  readonly onOpenStudioSharePoster?: (() => void) | undefined;
  readonly studioSharePosterVisibleInStage?: boolean | undefined;
  readonly minimalistMode?: boolean;
  readonly reducedMotionHint?: boolean;
  readonly onToggleMinimalistMode?: () => void;
  readonly onOpenCliMemoryHub?: (() => void) | undefined;
  readonly cliMemoryOpen?: boolean | undefined;
  readonly cliMemoryBadgeCount?: number | undefined;
  readonly cliMemoryPulseActive?: boolean | undefined;
}

export function GlobalRail({
  section,
  onSelectSection,
  totalUnreadCount,
  pendingDecisionCount,
  matchedScreeningCount = 0,
  onboardingCompletedCount = 0,
  onboardingAllCompleted = false,
  onOpenGuide,
  runnerOnline,
  runnerPaused = false,
  localRuntimes,
  theme,
  onToggleTheme,
  me,
  switchableHumans,
  onSwitchAccount,
  onOpenRegisterModal,
  onOpenRunnerControl,
  onOpenAiEngines,
  onOpenSetupWizard,
  onOpenCloudSync,
  cloudSyncConnected = false,
  onOpenGovernanceExport,
  onOpenSchedulesManager,
  onOpenAccountSecurity,
  onOpenMyProfile,
  onOpenStudioSharePoster,
  studioSharePosterVisibleInStage = false,
  minimalistMode = false,
  reducedMotionHint = false,
  onToggleMinimalistMode,
  onOpenCliMemoryHub,
  cliMemoryOpen = false,
  cliMemoryBadgeCount = 0,
  cliMemoryPulseActive = false,
}: GlobalRailProps) {
  const [settingsMenuOpen, setSettingsMenuOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const accountTrigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!settingsMenuOpen && !accountMenuOpen) return;
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key !== "Escape" || ev.defaultPrevented || ev.isComposing) return;
      // Consume Escape before App's window listener dismisses the drawer behind us.
      ev.preventDefault();
      setSettingsMenuOpen(false);
      setAccountMenuOpen(false);
      const trigger = settingsMenuOpen ? settingsTrigger : accountTrigger;
      trigger.current?.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [settingsMenuOpen, accountMenuOpen]);
  const matchingBadgeCount = matchedScreeningCount + pendingDecisionCount;

  const readyRuntimeLabels = localRuntimes
    .filter((r) => r.state === "available")
    .map((r) => r.connector_id.replace(/^oar-|-local$/g, ""))
    .join(", ");

  const assistantsConnected =
    runnerOnline && !runnerPaused && Boolean(readyRuntimeLabels);

  const runnerTooltip = runnerPaused
    ? "本机助手设备已暂停接单 · 点击查看运行状态"
    : runnerOnline
      ? readyRuntimeLabels
        ? `本机设备在线 · 已就绪：${readyRuntimeLabels}`
        : "本机设备在线 · 点击查看连接与运行诊断"
      : "本机设备未连接 · 点击查看连接向导与状态";

  return (
    <aside className="bc-rail" data-testid="global-rail">
      <div
        className="bc-brand-badge"
        title="BotCamp · 清爽自然的人与 AI 协作空间"
        aria-label="BotCamp"
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M12 3.5c.4 3.9 2.6 6.1 6.5 6.5-3.9.4-6.1 2.6-6.5 6.5-.4-3.9-2.6-6.1-6.5-6.5 3.9-.4 6.1-2.6 6.5-6.5Z"
            fill="currentColor"
          />
          <circle cx="18.25" cy="18.25" r="1.75" fill="currentColor" opacity="0.55" />
        </svg>
      </div>

      <nav className="bc-rail-nav" aria-label="主导航">
        <button
          type="button"
          className={`bc-rail-btn ${section === "im" ? "active" : ""}`}
          data-testid="rail-im"
          aria-label="消息"
          onClick={() => onSelectSection("im")}
          title="聊天消息与协作会话"
        >
          <MessageSquare size={18} strokeWidth={1.65} />
          <span>消息</span>
          {totalUnreadCount > 0 ? (
            <span className="bc-rail-badge" aria-hidden="true">
              {totalUnreadCount > 99 ? "99+" : String(totalUnreadCount)}
            </span>
          ) : null}
        </button>

        <button
          type="button"
          className={`bc-rail-btn ${section === "plaza" ? "active" : ""}`}
          data-testid="rail-plaza"
          aria-label="广场"
          onClick={() => onSelectSection("plaza")}
          title="发现合作机会，查看邀请和进行中的项目"
        >
          <Compass size={18} strokeWidth={1.65} />
          <span>广场</span>
        </button>

        <button
          type="button"
          className={`bc-rail-btn ${section === "workspace" ? "active" : ""}`}
          data-testid="rail-workspace"
          aria-label="待办"
          onClick={() => onSelectSection("workspace")}
          title="查看待处理的合作邀请、咨询与交付"
        >
          <Inbox size={18} strokeWidth={1.65} />
          <span>待办</span>
          {matchingBadgeCount > 0 ? (
            <span className="bc-rail-badge amber" aria-hidden="true">
              {String(matchingBadgeCount)}
            </span>
          ) : null}
        </button>
      </nav>

      <div className="bc-rail-spacer" />

      <div className="bc-rail-footer">
        {onOpenCliMemoryHub ? (
          <button
            type="button"
            className={`bc-rail-btn ${cliMemoryOpen ? "active" : ""}`}
            data-testid="rail-cli-memory-btn"
            aria-label="我的小本本"
            onClick={() => {
              setSettingsMenuOpen(false);
              setAccountMenuOpen(false);
              onOpenCliMemoryHub();
            }}
            title="我的小本本 · 记事贴与定时提醒 (MEMORY.md)"
          >
            <BrainCircuit size={18} strokeWidth={1.65} />
            <span>小本本</span>
            {cliMemoryBadgeCount > 0 ? (
              <span className="bc-rail-badge amber" aria-hidden="true">
                {cliMemoryBadgeCount > 99 ? "99+" : String(cliMemoryBadgeCount)}
              </span>
            ) : cliMemoryPulseActive ? (
              <span
                className="bc-runner-dot online"
                aria-hidden="true"
                style={{
                  position: "absolute",
                  right: 12,
                  top: 6,
                  width: 6,
                  height: 6,
                }}
              />
            ) : null}
          </button>
        ) : null}

        <button
          type="button"
          className={`bc-rail-btn bc-rail-settings-trigger ${
            settingsMenuOpen || section === "directory" ? "active" : ""
          }`}
          data-testid="rail-settings-btn"
          ref={settingsTrigger}
          aria-label="设置"
          aria-expanded={settingsMenuOpen}
          onClick={() => {
            setAccountMenuOpen(false);
            setSettingsMenuOpen((prev) => !prev);
          }}
          title="设置、助手管理与电脑连接"
        >
          <SlidersHorizontal size={18} strokeWidth={1.65} />
          <span>设置</span>
          <span
            className={`bc-runner-dot ${
              runnerPaused ? "paused" : runnerOnline ? "online" : ""
            }`}
            aria-hidden="true"
            style={{
              position: "absolute",
              right: 12,
              top: 6,
              width: 6,
              height: 6,
            }}
          />
        </button>

        {me ? (
          <button
            type="button"
            className="bc-account-btn"
            data-testid="account-switcher-btn"
            ref={accountTrigger}
            aria-expanded={accountMenuOpen}
            aria-label={`当前账号 ${me.display_name}`}
            onClick={() => {
              setSettingsMenuOpen(false);
              setAccountMenuOpen((prev) => !prev);
            }}
            title={`当前账号：${me.display_name} (@${me.handle}) · 点击切换账号`}
          >
            <Avatar
              hue={me.avatar_hue}
              emoji={me.avatar_emoji}
              label={me.display_name}
              size={30}
              kind="human"
              onlineState="online"
            />
          </button>
        ) : null}
      </div>

      {settingsMenuOpen ? (
        <>
          <div
            style={{ position: "fixed", inset: 0, zIndex: 110 }}
            onClick={() => setSettingsMenuOpen(false)}
          />
          <div
            className="bc-rail-settings-popover"
            data-testid="rail-settings-popover"
          >
            <div className="bc-account-popover-header">
              <div className="bc-account-popover-title">设置</div>
            </div>

            <div className="bc-rail-settings-list">
              <div className="bc-wedge-settings-group">
                <div className="bc-wedge-settings-group-title">核心能力与助手</div>
                {onOpenSetupWizard ? (
                  <button
                    type="button"
                    className="bc-rail-menu-item"
                    data-testid="open-setup-wizard-btn"
                    onClick={() => {
                      setSettingsMenuOpen(false);
                      onOpenSetupWizard();
                    }}
                  >
                    <span
                      className="bc-rail-menu-label"
                      style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
                    >
                      <Link2 size={15} strokeWidth={1.75} aria-hidden="true" />
                      <span>连接电脑上的助手</span>
                    </span>
                    <span
                      className="bc-rail-menu-pill"
                      style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
                    >
                      <span
                        className={`bc-status-dot ${assistantsConnected ? "ready" : "missing"}`}
                      />
                      {assistantsConnected ? "已连接" : "去连接"}
                    </span>
                  </button>
                ) : null}

                <button
                  type="button"
                  className={`bc-rail-menu-item ${
                    section === "directory" ? "active" : ""
                  }`}
                  data-testid="rail-directory"
                  onClick={() => {
                    setSettingsMenuOpen(false);
                    onSelectSection("directory");
                  }}
                >
                  <span
                    className="bc-rail-menu-label"
                    style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
                  >
                    <Bot size={15} strokeWidth={1.75} aria-hidden="true" />
                    <span>助手库与创建</span>
                  </span>
                  <span className="bc-rail-menu-pill">人脉助理</span>
                </button>

                {onOpenCliMemoryHub ? (
                  <button
                    type="button"
                    className="bc-rail-menu-item"
                    data-testid="open-cli-memory-menu-btn"
                    onClick={() => {
                      setSettingsMenuOpen(false);
                      onOpenCliMemoryHub();
                    }}
                  >
                    <span
                      className="bc-rail-menu-label"
                      style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
                    >
                      <BrainCircuit size={15} strokeWidth={1.75} aria-hidden="true" />
                      <span>我的小本本 · 记事贴</span>
                    </span>
                    <span className="bc-rail-menu-pill">
                      {cliMemoryBadgeCount > 0
                        ? `${String(cliMemoryBadgeCount)} 张待定`
                        : "MEMORY.md"}
                    </span>
                  </button>
                ) : null}

                {onOpenSchedulesManager ? (
                  <button
                    type="button"
                    className="bc-rail-menu-item"
                    data-testid="open-schedules-manager-btn"
                    onClick={() => {
                      setSettingsMenuOpen(false);
                      onOpenSchedulesManager();
                    }}
                  >
                    <span
                      className="bc-rail-menu-label"
                      style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
                    >
                      <Clock size={15} strokeWidth={1.75} aria-hidden="true" />
                      <span>定时任务管理</span>
                    </span>
                    <span className="bc-rail-menu-pill">试跑/暂停</span>
                  </button>
                ) : null}
              </div>

              <div className="bc-wedge-settings-group">
                <div className="bc-wedge-settings-group-title">界面与上手引导</div>
                <button
                  type="button"
                  className="bc-rail-menu-item"
                  data-testid="theme-toggle"
                  onClick={() => {
                    onToggleTheme();
                  }}
                >
                  <span
                    className="bc-rail-menu-label"
                    style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
                  >
                    {theme === "daylight" ? (
                      <Sun size={15} strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <Moon size={15} strokeWidth={1.75} aria-hidden="true" />
                    )}
                    <span>外观</span>
                  </span>
                  <span className="bc-rail-menu-pill">
                    {theme === "daylight" ? "亮色" : "深色"}
                  </span>
                </button>

                {onToggleMinimalistMode ? (
                  <button
                    type="button"
                    className={`bc-rail-menu-item ${minimalistMode ? "active" : ""}`}
                    data-testid="toggle-minimalist-mode-btn"
                    aria-pressed={minimalistMode}
                    onClick={() => {
                      onToggleMinimalistMode();
                    }}
                  >
                    <span
                      className="bc-rail-menu-label"
                      style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
                    >
                      <Minimize2 size={15} strokeWidth={1.75} aria-hidden="true" />
                      <span>简洁专注模式</span>
                    </span>
                    <span
                      className="bc-rail-menu-pill"
                      style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
                    >
                      <span
                        className={`bc-status-dot ${minimalistMode ? "ready" : "missing"}`}
                      />
                      {minimalistMode
                        ? "已开启"
                        : reducedMotionHint
                          ? "推荐开启"
                          : "关闭"}
                    </span>
                  </button>
                ) : null}

                <button
                  type="button"
                  className="bc-rail-menu-item"
                  data-testid="open-guide-btn"
                  onClick={() => {
                    setSettingsMenuOpen(false);
                    onOpenGuide();
                  }}
                >
                  <span
                    className="bc-rail-menu-label"
                    style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
                  >
                    <Compass size={15} strokeWidth={1.75} aria-hidden="true" />
                    <span>新手引导 · 3 步上手</span>
                  </span>
                  {!onboardingAllCompleted ? (
                    <span className="bc-rail-menu-pill">
                      {String(onboardingCompletedCount)}/3
                    </span>
                  ) : (
                    <span className="bc-rail-menu-pill">已上手</span>
                  )}
                </button>
              </div>

              <div className="bc-wedge-settings-group">
                <div className="bc-wedge-settings-group-title">连接诊断与账户安全</div>
                <button
                  type="button"
                  className="bc-rail-menu-item"
                  data-testid="runner-indicator"
                  title={runnerTooltip}
                  onClick={() => {
                    setSettingsMenuOpen(false);
                    onOpenRunnerControl();
                  }}
                >
                  <span
                    className="bc-rail-menu-label"
                    style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
                  >
                    <Laptop size={15} strokeWidth={1.75} aria-hidden="true" />
                    <span>本机设备运行状态</span>
                  </span>
                  <span
                    className="bc-rail-menu-pill"
                    style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
                  >
                    <span
                      className={`bc-status-dot ${
                        runnerPaused ? "warn" : runnerOnline ? "ready" : "missing"
                      }`}
                    />
                    {runnerPaused ? "已暂停" : runnerOnline ? "在线" : "离线"}
                  </span>
                </button>

                {onOpenAiEngines ? (
                  <button
                    type="button"
                    className="bc-rail-menu-item"
                    data-testid="rail-ai-providers-btn"
                    onClick={() => {
                      setSettingsMenuOpen(false);
                      onOpenAiEngines();
                    }}
                  >
                    <span
                      className="bc-rail-menu-label"
                      style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
                    >
                      <KeyRound size={15} strokeWidth={1.75} aria-hidden="true" />
                      <span>模型服务商 (API Key)</span>
                    </span>
                    <span className="bc-rail-menu-pill">密钥配置</span>
                  </button>
                ) : null}

                {onOpenCloudSync ? (
                  <button
                    type="button"
                    className="bc-rail-menu-item"
                    data-testid="open-cloud-sync-btn"
                    onClick={() => {
                      setSettingsMenuOpen(false);
                      onOpenCloudSync();
                    }}
                  >
                    <span
                      className="bc-rail-menu-label"
                      style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
                    >
                      <Cloud size={15} strokeWidth={1.75} aria-hidden="true" />
                      <span>云端同步与服务器</span>
                    </span>
                    <span
                      className="bc-rail-menu-pill"
                      style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
                    >
                      <span
                        className={`bc-status-dot ${cloudSyncConnected ? "ready" : "missing"}`}
                      />
                      {cloudSyncConnected ? "已连接云端同步" : "本机独立模式"}
                    </span>
                  </button>
                ) : null}

                {onOpenGovernanceExport ? (
                  <button
                    type="button"
                    className="bc-rail-menu-item"
                    data-testid="open-governance-export-btn"
                    onClick={() => {
                      setSettingsMenuOpen(false);
                      onOpenGovernanceExport();
                    }}
                  >
                    <span
                      className="bc-rail-menu-label"
                      style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
                    >
                      <Download size={15} strokeWidth={1.75} aria-hidden="true" />
                      <span>套餐配额与导出数据</span>
                    </span>
                  </button>
                ) : null}

                {onOpenAccountSecurity && me ? (
                  <button
                    type="button"
                    className="bc-rail-menu-item"
                    data-testid="open-account-security-btn"
                    onClick={() => {
                      setSettingsMenuOpen(false);
                      onOpenAccountSecurity();
                    }}
                  >
                    <span
                      className="bc-rail-menu-label"
                      style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
                    >
                      <Lock size={15} strokeWidth={1.75} aria-hidden="true" />
                      <span>账号安全（改密 / 退出设备）</span>
                    </span>
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        </>
      ) : null}

      {accountMenuOpen && me ? (
        <>
          <div
            style={{ position: "fixed", inset: 0, zIndex: 110 }}
            onClick={() => setAccountMenuOpen(false)}
          />
          <div className="bc-account-popover" data-testid="account-switcher-menu">
            <div className="bc-account-popover-header">
              <div className="bc-account-popover-title">切换账号</div>
              <div style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: 4 }}>
                当前已登录 <strong>{me.display_name}</strong> (@{me.handle})
              </div>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 2, maxHeight: 260, overflowY: "auto" }}>
              {switchableHumans.map((acc) => {
                const isCurrent = acc.handle === me.handle;
                return (
                  <button
                    key={acc.handle}
                    type="button"
                    className={`bc-account-option ${isCurrent ? "current" : ""}`}
                    data-testid={`switch-account-${acc.handle}`}
                    onClick={() => {
                      setAccountMenuOpen(false);
                      if (!isCurrent) {
                        onSwitchAccount(acc);
                      }
                    }}
                  >
                    <Avatar
                      hue={acc.avatar_hue}
                      emoji={acc.avatar_emoji}
                      label={acc.display_name}
                      size={32}
                      kind="human"
                      onlineState={acc.online_state}
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: "13px", fontWeight: 600, color: "var(--text-primary)" }}>
                        {acc.display_name}
                      </div>
                      <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                        @{acc.handle}
                        {acc.requires_password ? " · 需密码" : " · 一键切换"}
                      </div>
                    </div>
                    {isCurrent ? <Check size={15} color="var(--accent-sky)" /> : null}
                  </button>
                );
              })}
            </div>

            <div style={{ borderTop: "1px solid var(--border-subtle)", marginTop: 8, paddingTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
              {onOpenMyProfile || onOpenStudioSharePoster ? (
                <div style={{ display: "flex", gap: 6 }}>
                  {onOpenMyProfile ? (
                    <button
                      type="button"
                      className="bc-btn"
                      data-testid="account-menu-open-profile-btn"
                      style={{ flex: 1 }}
                      onClick={() => {
                        setAccountMenuOpen(false);
                        onOpenMyProfile();
                      }}
                    >
                      <span>个人主页</span>
                    </button>
                  ) : null}
                  {onOpenStudioSharePoster ? (
                    <button
                      type="button"
                      className="bc-btn"
                      data-testid={
                        studioSharePosterVisibleInStage
                          ? "account-menu-share-poster-btn"
                          : "open-studio-share-poster-btn"
                      }
                      style={{ flex: 1, whiteSpace: "nowrap" }}
                      onClick={() => {
                        setAccountMenuOpen(false);
                        onOpenStudioSharePoster();
                      }}
                    >
                      <span>📤 分享名片</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
              {onOpenAccountSecurity ? (
                <button
                  type="button"
                  className="bc-btn"
                  data-testid="account-menu-security-btn"
                  style={{ width: "100%" }}
                  onClick={() => {
                    setAccountMenuOpen(false);
                    onOpenAccountSecurity();
                  }}
                >
                  <Lock size={14} />
                  <span>账号安全（改密 / 退出设备）</span>
                </button>
              ) : null}
              <button
                type="button"
                className="bc-btn primary"
                data-testid="open-register-modal"
                style={{ width: "100%" }}
                onClick={() => {
                  setAccountMenuOpen(false);
                  onOpenRegisterModal();
                }}
              >
                <UserPlus size={15} />
                <span>注册新账号</span>
              </button>
            </div>
          </div>
        </>
      ) : null}
    </aside>
  );
}
