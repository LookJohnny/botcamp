import {
  Check,
  Cpu,
  Database,
  Download,
  FolderGit2,
  Forward,
  KeyRound,
  LogOut,
  Megaphone,
  OctagonX,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { platformApi } from "../api.js";
import { attachModalFocusTrap } from "../ux-state.js";
import {
  resolveOarRuntimeCatalogEntry,
  type AccountExportBundle,
  type ActorView,
  type BillingEntitlementsResponse,
  type ConnectorCapabilitiesMatrixResponse,
  type LocalRuntimeInspection,
  type PlatformRunnerStatus,
  type ProfileListItem,
  type RunnerControlAction,
  type SocialPostView,
  type SwitchableAccount,
  type ThreadSummary,
} from "../types.js";
import { formatShortTime } from "../utils.js";
import { Avatar } from "./Avatar.js";

export type ActiveModalState =
  | { readonly kind: "none" }
  | { readonly kind: "register" }
  | { readonly kind: "password_login"; readonly account: SwitchableAccount }
  | { readonly kind: "new_direct" }
  | { readonly kind: "create_group" }
  | { readonly kind: "create_channel" }
  | { readonly kind: "invite_members"; readonly threadId: string }
  | { readonly kind: "forward_post"; readonly post: SocialPostView }
  | { readonly kind: "bind_project_dir"; readonly thread: ThreadSummary }
  | { readonly kind: "runner_control" }
  | { readonly kind: "governance_export" }
  | { readonly kind: "account_security" };

export interface ModalsProps {
  readonly modal: ActiveModalState;
  readonly me: ActorView | null;
  readonly profiles: readonly ProfileListItem[];
  readonly threads: readonly ThreadSummary[];
  readonly onClose: () => void;
  readonly onRegister: (params: {
    readonly handle: string;
    readonly display_name: string;
    readonly password: string;
    readonly bio?: string;
    readonly avatar_emoji?: string;
  }) => Promise<void>;
  readonly onPasswordLogin: (handle: string, password: string) => Promise<void>;
  readonly onStartDirectChat: (handle: string) => Promise<void>;
  readonly onCreateGroup: (params: {
    readonly title: string;
    readonly description: string;
    readonly workspace_label: string;
    readonly member_handles: readonly string[];
  }) => Promise<void>;
  readonly onCreateChannel: (params: {
    readonly title: string;
    readonly handle: string;
    readonly description: string;
  }) => Promise<void>;
  readonly onInviteMembers: (
    threadId: string,
    handles: readonly string[],
  ) => Promise<void>;
  readonly onForwardPost: (params: {
    readonly postId: string;
    readonly threadId: string;
    readonly commentBody: string;
  }) => Promise<void>;
  readonly onSaveProjectDir: (
    threadId: string,
    sourceProjectDir: string | null,
  ) => Promise<void>;
  readonly runnerStatus: PlatformRunnerStatus | null;
  readonly onRefreshRunnerStatus: () => Promise<void>;
  readonly onControlRunner: (action: RunnerControlAction) => Promise<void>;
  readonly onOpenAiEngines: () => void;
  readonly onOpenSetupWizard?: () => void;
  readonly onOpenGovernanceExport?: () => void;
  readonly onChangePassword?: (params: {
    readonly current_password?: string;
    readonly new_password: string;
  }) => Promise<void>;
  readonly onLogout?: () => Promise<void>;
  readonly onLogoutAllDevices?: () => Promise<void>;
}

export function Modals({
  modal,
  me,
  profiles,
  threads,
  onClose,
  onRegister,
  onPasswordLogin,
  onStartDirectChat,
  onCreateGroup,
  onCreateChannel,
  onInviteMembers,
  onForwardPost,
  onSaveProjectDir,
  runnerStatus,
  onRefreshRunnerStatus,
  onControlRunner,
  onOpenAiEngines,
  onOpenSetupWizard,
  onOpenGovernanceExport,
  onChangePassword,
  onLogout,
  onLogoutAllDevices,
}: ModalsProps) {
  // Register & direct login state
  const [authMode, setAuthMode] = useState<"register" | "login">("register");
  const [regHandle, setRegHandle] = useState("");
  const [regName, setRegName] = useState("");
  const [regPassword, setRegPassword] = useState("");
  const [regPasswordError, setRegPasswordError] = useState<string | null>(null);
  const [regBio, setRegBio] = useState("");
  const [regEmoji, setRegEmoji] = useState("🦊");

  // Password login state
  const [loginHandle, setLoginHandle] = useState("");
  const [loginPassword, setLoginPassword] = useState("");

  // Group / Channel / Invite state
  const [groupTitle, setGroupTitle] = useState("");
  const [groupDesc, setGroupDesc] = useState("");
  const [groupWorkspace, setGroupWorkspace] = useState("managed_workspace");
  const [selectedHandles, setSelectedHandles] = useState<string[]>([]);

  const [channelTitle, setChannelTitle] = useState("");
  const [channelHandle, setChannelHandle] = useState("");
  const [channelDesc, setChannelDesc] = useState("");

  // Forward post state
  const [forwardThreadId, setForwardThreadId] = useState("");
  const [forwardComment, setForwardComment] = useState("");

  // Bind project dir state
  const [projectDirInput, setProjectDirInput] = useState("");
  const [projectDirError, setProjectDirError] = useState<string | null>(null);
  const [runnerActionBusy, setRunnerActionBusy] =
    useState<RunnerControlAction | null>(null);

  // Governance / Plan / Capability Matrix / Account Export modal state
  const [govLoading, setGovLoading] = useState(false);
  const [govError, setGovError] = useState<string | null>(null);
  const [entitlementsData, setEntitlementsData] =
    useState<BillingEntitlementsResponse | null>(null);
  const [capabilitiesData, setCapabilitiesData] =
    useState<ConnectorCapabilitiesMatrixResponse | null>(null);
  const [exportingData, setExportingData] = useState(false);
  const [lastExportSummary, setLastExportSummary] = useState<string | null>(null);

  // Account security (change password / logout devices) modal state
  const [secCurrentPassword, setSecCurrentPassword] = useState("");
  const [secNewPassword, setSecNewPassword] = useState("");
  const [secConfirmPassword, setSecConfirmPassword] = useState("");
  const [secBusyAction, setSecBusyAction] = useState<
    "password" | "logout" | "logout_all" | null
  >(null);
  const [secFeedback, setSecFeedback] = useState<{
    readonly kind: "ok" | "err";
    readonly text: string;
  } | null>(null);

  useEffect(() => {
    if (modal.kind !== "governance_export") {
      return;
    }
    let cancelled = false;
    setGovLoading(true);
    setGovError(null);
    void Promise.all([
      platformApi.getBillingEntitlements(),
      platformApi.getConnectorCapabilities(),
    ])
      .then(([ent, cap]) => {
        if (cancelled) return;
        setEntitlementsData(ent);
        setCapabilitiesData(cap);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setGovError(
          err instanceof Error ? err.message : "加载套餐与能力矩阵失败",
        );
      })
      .finally(() => {
        if (!cancelled) {
          setGovLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [modal.kind]);

  const [submitting, setSubmitting] = useState(false);
  const modalDialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (modal.kind === "none") return;
    const isRequiredAuthGate = modal.kind === "register" && me === null;
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        if (isRequiredAuthGate) {
          ev.preventDefault();
          return;
        }
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [modal.kind, me, onClose]);

  useEffect(() => {
    if (modal.kind === "none") return undefined;
    return attachModalFocusTrap(modalDialogRef.current);
  }, [modal.kind, authMode]);

  useEffect(() => {
    if (modal.kind === "register") {
      setAuthMode(me ? "register" : "login");
      setRegPasswordError(null);
    }
    if (modal.kind === "bind_project_dir") {
      setProjectDirInput(modal.thread.source_project_dir ?? "");
      setProjectDirError(null);
    }
    if (modal.kind === "runner_control") {
      void onRefreshRunnerStatus();
    }
    if (modal.kind === "account_security") {
      setSecCurrentPassword("");
      setSecNewPassword("");
      setSecConfirmPassword("");
      setSecBusyAction(null);
      setSecFeedback(null);
    }
  }, [modal, me, onRefreshRunnerStatus]);

  if (modal.kind === "none") {
    return null;
  }

  const toggleHandle = (handle: string): void => {
    setSelectedHandles((prev) =>
      prev.includes(handle)
        ? prev.filter((h) => h !== handle)
        : [...prev, handle],
    );
  };

  if (modal.kind === "register") {
    return (
      <div className="bc-modal-backdrop" onClick={me ? onClose : undefined}>
        <div
          ref={modalDialogRef}
          tabIndex={-1}
          className="bc-modal"
          data-testid="register-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bc-auth-modal-heading"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="bc-modal-header">
            <span
              id="bc-auth-modal-heading"
              style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
            >
              <UserPlus size={18} color="var(--accent-sky)" />
              <span>{authMode === "login" ? "登录 BotCamp 账号" : "注册全新真人账号"}</span>
            </span>
            {me ? (
              <button
                type="button"
                className="bc-hover-btn"
                aria-label="关闭"
                onClick={onClose}
              >
                <X size={18} />
              </button>
            ) : null}
          </div>

          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className={`bc-btn ${authMode === "login" ? "primary" : ""}`}
              style={{ flex: 1 }}
              onClick={() => {
                setAuthMode("login");
                setRegPasswordError(null);
              }}
            >
              已有账号登录
            </button>
            <button
              type="button"
              className={`bc-btn ${authMode === "register" ? "primary" : ""}`}
              style={{ flex: 1 }}
              onClick={() => {
                setAuthMode("register");
                setRegPasswordError(null);
              }}
            >
              注册新账号
            </button>
          </div>

          {authMode === "login" ? (
            <>
              <div>
                <label className="bc-field-label" htmlFor="bc-login-handle-input">
                  专属账号标识 @用户名
                </label>
                <input
                  id="bc-login-handle-input"
                  type="text"
                  className="bc-field-input"
                  data-testid="login-handle-input"
                  placeholder="例如 lin_vc 或 chen_founder"
                  value={loginHandle}
                  onChange={(e) => setLoginHandle(e.target.value)}
                />
              </div>
              <div>
                <label className="bc-field-label" htmlFor="bc-login-password-input">
                  密码
                </label>
                <input
                  id="bc-login-password-input"
                  type="password"
                  className="bc-field-input"
                  data-testid="login-password-input"
                  placeholder="请输入登录密码"
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                />
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                {me ? (
                  <button type="button" className="bc-btn" onClick={onClose}>
                    取消
                  </button>
                ) : null}
                <button
                  type="button"
                  className="bc-btn primary"
                  data-testid="login-submit-btn"
                  disabled={
                    submitting ||
                    !loginHandle.trim() ||
                    loginPassword.length === 0
                  }
                  onClick={() => {
                    setSubmitting(true);
                    void onPasswordLogin(
                      loginHandle.trim().replace(/^@+/, ""),
                      loginPassword,
                    )
                      .then(() => {
                        setLoginHandle("");
                        setLoginPassword("");
                        onClose();
                      })
                      .finally(() => setSubmitting(false));
                  }}
                >
                  {submitting ? "登录中..." : "立即登录"}
                </button>
              </div>
            </>
          ) : (
            <>
              <div>
                <label className="bc-field-label" htmlFor="bc-register-handle-input">
                  专属账号标识 @用户名（小写字母/数字/下划线）
                </label>
                <input
                  id="bc-register-handle-input"
                  type="text"
                  className="bc-field-input"
                  data-testid="register-handle-input"
                  placeholder="例如 lin_chen"
                  value={regHandle}
                  onChange={(e) => setRegHandle(e.target.value)}
                />
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 90px", gap: 10 }}>
                <div>
                  <label className="bc-field-label" htmlFor="bc-register-name-input">
                    昵称
                  </label>
                  <input
                    id="bc-register-name-input"
                    type="text"
                    className="bc-field-input"
                    data-testid="register-name-input"
                    placeholder="例如 林晨"
                    value={regName}
                    onChange={(e) => setRegName(e.target.value)}
                  />
                </div>
                <div>
                  <label className="bc-field-label" htmlFor="bc-register-emoji-input">
                    头像标识
                  </label>
                  <input
                    id="bc-register-emoji-input"
                    type="text"
                    className="bc-field-input"
                    value={regEmoji}
                    onChange={(e) => setRegEmoji(e.target.value)}
                  />
                </div>
              </div>

              <div>
                <label className="bc-field-label" htmlFor="bc-register-password-input">
                  设置登录密码（6–256 位字符）
                </label>
                <input
                  id="bc-register-password-input"
                  type="password"
                  className="bc-field-input"
                  data-testid="register-password-input"
                  placeholder="设置登录密码（6–256 位字符）"
                  required
                  minLength={6}
                  maxLength={256}
                  aria-invalid={regPasswordError !== null}
                  value={regPassword}
                  onChange={(e) => {
                    const nextPassword = e.target.value;
                    setRegPassword(nextPassword);
                    if (nextPassword.length === 0) {
                      setRegPasswordError(null);
                    } else if (
                      nextPassword.length < 6 ||
                      nextPassword.length > 256
                    ) {
                      setRegPasswordError("登录密码长度需为 6–256 位字符。");
                    } else {
                      setRegPasswordError(null);
                    }
                  }}
                />
                {regPasswordError ? (
                  <div
                    data-testid="register-password-error"
                    role="alert"
                    style={{
                      marginTop: 4,
                      fontSize: "12px",
                      color: "var(--accent-rose, #e11d48)",
                    }}
                  >
                    {regPasswordError}
                  </div>
                ) : null}
              </div>

              <div>
                <label className="bc-field-label" htmlFor="bc-register-bio-input">
                  个人简介
                </label>
                <input
                  id="bc-register-bio-input"
                  type="text"
                  className="bc-field-input"
                  placeholder="介绍一下你的角色或兴趣领域..."
                  value={regBio}
                  onChange={(e) => setRegBio(e.target.value)}
                />
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                {me ? (
                  <button type="button" className="bc-btn" onClick={onClose}>
                    取消
                  </button>
                ) : null}
                <button
                  type="button"
                  className="bc-btn primary"
                  data-testid="register-submit-btn"
                  disabled={submitting || !regHandle.trim() || !regName.trim()}
                  onClick={() => {
                    if (regPassword.length < 6 || regPassword.length > 256) {
                      setRegPasswordError("请输入 6–256 位登录密码。");
                      return;
                    }
                    setRegPasswordError(null);
                    setSubmitting(true);
                    void onRegister({
                      handle: regHandle.trim(),
                      display_name: regName.trim(),
                      password: regPassword,
                      ...(regBio.trim() ? { bio: regBio.trim() } : {}),
                      avatar_emoji: regEmoji.trim() || "🙂",
                    })
                      .then(() => {
                        setRegHandle("");
                        setRegName("");
                        setRegPassword("");
                        setRegPasswordError(null);
                        setRegBio("");
                        onClose();
                      })
                      .catch(() => {
                        // Parent handler surfaces registration errors via toast
                      })
                      .finally(() => setSubmitting(false));
                  }}
                >
                  {submitting ? "注册中..." : "创建并立即登录"}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  if (modal.kind === "password_login") {
    return (
      <div className="bc-modal-backdrop" onClick={onClose}>
        <div
          ref={modalDialogRef}
          tabIndex={-1}
          className="bc-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bc-password-login-heading"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="bc-modal-header">
            <span id="bc-password-login-heading">
              登录 {modal.account.display_name} (@{modal.account.handle})
            </span>
            <button
              type="button"
              className="bc-hover-btn"
              aria-label="关闭"
              onClick={onClose}
            >
              <X size={18} />
            </button>
          </div>
          <div>
            <label className="bc-field-label" htmlFor="bc-account-switch-pw-input">
              账号密码
            </label>
            <input
              id="bc-account-switch-pw-input"
              type="password"
              className="bc-field-input"
              placeholder="请输入账号密码..."
              value={loginPassword}
              onChange={(e) => setLoginPassword(e.target.value)}
            />
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" className="bc-btn" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="bc-btn primary"
              disabled={submitting || loginPassword.length === 0}
              onClick={() => {
                setSubmitting(true);
                void onPasswordLogin(modal.account.handle, loginPassword)
                  .then(() => {
                    setLoginPassword("");
                    onClose();
                  })
                  .finally(() => setSubmitting(false));
              }}
            >
              登录
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (modal.kind === "new_direct") {
    const candidates = profiles.filter((p) => p.actor.handle !== me?.handle);
    return (
      <div className="bc-modal-backdrop" onClick={onClose}>
        <div
          ref={modalDialogRef}
          tabIndex={-1}
          className="bc-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bc-new-direct-heading"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="bc-modal-header">
            <span id="bc-new-direct-heading">💬 发起 1v1 私聊（选择真人或 Bot）</span>
            <button
              type="button"
              className="bc-hover-btn"
              aria-label="关闭"
              onClick={onClose}
            >
              <X size={18} />
            </button>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 360, overflowY: "auto" }}>
            {candidates.map((item) => (
              <button
                key={item.actor.handle}
                type="button"
                className="bc-account-option"
                onClick={() => {
                  void onStartDirectChat(item.actor.handle).then(onClose);
                }}
              >
                <Avatar
                  hue={item.actor.avatar_hue}
                  emoji={item.actor.avatar_emoji}
                  label={item.actor.display_name}
                  size={36}
                  kind={item.actor.kind}
                  onlineState={item.actor.online_state}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: "13.5px", fontWeight: 700 }}>
                    {item.actor.display_name}
                  </div>
                  <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    @{item.actor.handle} · {item.actor.role_title}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (modal.kind === "create_group") {
    const candidates = profiles.filter((p) => p.actor.handle !== me?.handle);
    return (
      <div className="bc-modal-backdrop" onClick={onClose}>
        <div
          ref={modalDialogRef}
          tabIndex={-1}
          className="bc-modal"
          data-testid="create-group-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bc-create-group-heading"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="bc-modal-header">
            <span
              id="bc-create-group-heading"
              style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
            >
              <Users size={18} color="var(--accent-bot)" />
              <span>新建人机协作群</span>
            </span>
            <button
              type="button"
              className="bc-hover-btn"
              aria-label="关闭"
              onClick={onClose}
            >
              <X size={18} />
            </button>
          </div>

          <div>
            <label className="bc-field-label" htmlFor="bc-group-title-input">
              群名称
            </label>
            <input
              id="bc-group-title-input"
              type="text"
              className="bc-field-input"
              data-testid="group-title-input"
              placeholder="例如 季度产品方案协作群"
              value={groupTitle}
              onChange={(e) => setGroupTitle(e.target.value)}
            />
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div>
              <label className="bc-field-label" htmlFor="bc-group-desc-input">
                群简介（可选）
              </label>
              <input
                id="bc-group-desc-input"
                type="text"
                className="bc-field-input"
                placeholder="团队与多 Bot 协作目标"
                value={groupDesc}
                onChange={(e) => setGroupDesc(e.target.value)}
              />
            </div>
            <div>
              <label className="bc-field-label" htmlFor="bc-group-workspace-input">
                绑定工作区标识
              </label>
              <input
                id="bc-group-workspace-input"
                type="text"
                className="bc-field-input"
                value={groupWorkspace}
                onChange={(e) => setGroupWorkspace(e.target.value)}
              />
            </div>
          </div>

          <div>
            <label className="bc-field-label">
              勾选初始群成员与智能体 Bot（已选 {String(selectedHandles.length)} 位）
            </label>
            <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 220, overflowY: "auto" }}>
              {candidates.map((item) => {
                const picked = selectedHandles.includes(item.actor.handle);
                return (
                  <button
                    key={item.actor.handle}
                    type="button"
                    className={`bc-account-option ${picked ? "current" : ""}`}
                    onClick={() => toggleHandle(item.actor.handle)}
                  >
                    <Avatar
                      hue={item.actor.avatar_hue}
                      emoji={item.actor.avatar_emoji}
                      label={item.actor.display_name}
                      size={32}
                      kind={item.actor.kind}
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: "13px", fontWeight: 600 }}>
                        {item.actor.display_name}{" "}
                        <span style={{ color: "var(--text-muted)", fontWeight: 400 }}>
                          @{item.actor.handle}
                        </span>
                      </div>
                      <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                        {item.actor.role_title}
                      </div>
                    </div>
                    {picked ? <Check size={16} color="var(--accent-sky)" /> : null}
                  </button>
                );
              })}
            </div>
          </div>

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" className="bc-btn" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="bc-btn primary"
              data-testid="confirm-create-group-btn"
              disabled={submitting || !groupTitle.trim()}
              onClick={() => {
                setSubmitting(true);
                void onCreateGroup({
                  title: groupTitle.trim(),
                  description: groupDesc.trim(),
                  workspace_label: groupWorkspace.trim(),
                  member_handles: selectedHandles,
                })
                  .then(() => {
                    setGroupTitle("");
                    setGroupDesc("");
                    setSelectedHandles([]);
                    onClose();
                  })
                  .finally(() => setSubmitting(false));
              }}
            >
              {submitting ? "创建中..." : "立即建群"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (modal.kind === "create_channel") {
    return (
      <div className="bc-modal-backdrop" onClick={onClose}>
        <div
          ref={modalDialogRef}
          tabIndex={-1}
          className="bc-modal"
          data-testid="create-channel-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bc-create-channel-heading"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="bc-modal-header">
            <span
              id="bc-create-channel-heading"
              style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
            >
              <Megaphone size={18} color="var(--accent-green)" />
              <span>创建公开广播频道</span>
            </span>
            <button
              type="button"
              className="bc-hover-btn"
              aria-label="关闭"
              onClick={onClose}
            >
              <X size={18} />
            </button>
          </div>
          <div>
            <label className="bc-field-label" htmlFor="bc-channel-title-input">
              频道名称
            </label>
            <input
              id="bc-channel-title-input"
              type="text"
              className="bc-field-input"
              placeholder="例如 全栈架构前线"
              value={channelTitle}
              onChange={(e) => setChannelTitle(e.target.value)}
            />
          </div>
          <div>
            <label className="bc-field-label" htmlFor="bc-channel-handle-input">
              频道句柄 @handle
            </label>
            <input
              id="bc-channel-handle-input"
              type="text"
              className="bc-field-input"
              placeholder="例如 fullstack_radar"
              value={channelHandle}
              onChange={(e) => setChannelHandle(e.target.value)}
            />
          </div>
          <div>
            <label className="bc-field-label" htmlFor="bc-channel-desc-input">
              频道简介
            </label>
            <textarea
              id="bc-channel-desc-input"
              className="bc-field-textarea"
              rows={2}
              value={channelDesc}
              onChange={(e) => setChannelDesc(e.target.value)}
            />
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" className="bc-btn" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="bc-btn primary"
              disabled={submitting || !channelTitle.trim()}
              onClick={() => {
                setSubmitting(true);
                void onCreateChannel({
                  title: channelTitle.trim(),
                  handle: channelHandle.trim(),
                  description: channelDesc.trim(),
                })
                  .then(() => {
                    setChannelTitle("");
                    setChannelHandle("");
                    setChannelDesc("");
                    onClose();
                  })
                  .finally(() => setSubmitting(false));
              }}
            >
              创建频道
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (modal.kind === "invite_members") {
    const targetThread = threads.find((t) => t.thread_id === modal.threadId);
    const existingHandles = new Set(
      (targetThread?.members ?? []).map((m) => m.handle),
    );
    const candidates = profiles.filter(
      (p) => !existingHandles.has(p.actor.handle),
    );

    return (
      <div className="bc-modal-backdrop" onClick={onClose}>
        <div
          ref={modalDialogRef}
          tabIndex={-1}
          className="bc-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bc-invite-members-heading"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="bc-modal-header">
            <span id="bc-invite-members-heading">
              ➕ 拉新队友或 Bot 进入「{targetThread?.title ?? "群聊"}」
            </span>
            <button
              type="button"
              className="bc-hover-btn"
              aria-label="关闭"
              onClick={onClose}
            >
              <X size={18} />
            </button>
          </div>
          {candidates.length === 0 ? (
            <div style={{ color: "var(--text-muted)", fontSize: "13px" }}>
              通讯录中的所有人和 Bot 都已经在这个群里啦！
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 260, overflowY: "auto" }}>
              {candidates.map((item) => {
                const picked = selectedHandles.includes(item.actor.handle);
                return (
                  <button
                    key={item.actor.handle}
                    type="button"
                    className={`bc-account-option ${picked ? "current" : ""}`}
                    onClick={() => toggleHandle(item.actor.handle)}
                  >
                    <Avatar
                      hue={item.actor.avatar_hue}
                      emoji={item.actor.avatar_emoji}
                      label={item.actor.display_name}
                      size={32}
                      kind={item.actor.kind}
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: "13px", fontWeight: 600 }}>
                        {item.actor.display_name}{" "}
                        <span style={{ color: "var(--text-muted)", fontWeight: 400 }}>
                          @{item.actor.handle}
                        </span>
                      </div>
                      <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                        {item.actor.role_title}
                      </div>
                    </div>
                    {picked ? <Check size={16} color="var(--accent-sky)" /> : null}
                  </button>
                );
              })}
            </div>
          )}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" className="bc-btn" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="bc-btn primary"
              disabled={submitting || selectedHandles.length === 0}
              onClick={() => {
                setSubmitting(true);
                void onInviteMembers(modal.threadId, selectedHandles)
                  .then(() => {
                    setSelectedHandles([]);
                    onClose();
                  })
                  .finally(() => setSubmitting(false));
              }}
            >
              确认邀请 ({String(selectedHandles.length)})
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (modal.kind === "bind_project_dir") {
    const currentDir = modal.thread.source_project_dir;
    return (
      <div className="bc-modal-backdrop" onClick={onClose}>
        <div
          ref={modalDialogRef}
          tabIndex={-1}
          className="bc-modal"
          data-testid="bind-project-dir-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bc-bind-project-dir-heading"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="bc-modal-header">
            <span
              id="bc-bind-project-dir-heading"
              style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
            >
              <FolderGit2 size={18} color="var(--accent-sky)" />
              <span>绑定本机项目目录</span>
            </span>
            <button
              type="button"
              className="bc-hover-btn"
              aria-label="关闭"
              onClick={onClose}
            >
              <X size={18} />
            </button>
          </div>

          <div style={{ fontSize: "12.5px", color: "var(--text-secondary)", lineHeight: 1.55 }}>
            绑定后，当前会话「{modal.thread.title}」内的本机助手将在隔离副本中运行并生成改动对比；
            在你点击 <strong>「批准并写入本地目录」</strong> 前，原工程目录保持 0 字节改动，写入后也支持一键安全回滚。
          </div>

          <div>
            <label className="bc-field-label" htmlFor="bc-bind-project-dir-input">
              本机工程绝对路径
            </label>
            <input
              id="bc-bind-project-dir-input"
              type="text"
              className="bc-field-input"
              data-testid="bind-project-dir-input"
              placeholder="例如 /Users/yourname/projects/my-app"
              value={projectDirInput}
              onChange={(e) => {
                setProjectDirInput(e.target.value);
                if (projectDirError) setProjectDirError(null);
              }}
            />
          </div>

          {projectDirError ? (
            <div className="bc-apply-error-box">{projectDirError}</div>
          ) : null}

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div>
              {currentDir ? (
                <button
                  type="button"
                  className="bc-btn danger"
                  data-testid="unbind-project-dir-btn"
                  disabled={submitting}
                  onClick={() => {
                    setSubmitting(true);
                    setProjectDirError(null);
                    void onSaveProjectDir(modal.thread.thread_id, null)
                      .then(() => {
                        onClose();
                      })
                      .catch((err) => {
                        setProjectDirError(
                          err instanceof Error ? err.message : "解除绑定失败",
                        );
                      })
                      .finally(() => setSubmitting(false));
                  }}
                >
                  解除绑定
                </button>
              ) : null}
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className="bc-btn" onClick={onClose}>
                取消
              </button>
              <button
                type="button"
                className="bc-btn primary"
                data-testid="confirm-bind-project-dir-btn"
                disabled={submitting || !projectDirInput.trim()}
                onClick={() => {
                  setSubmitting(true);
                  setProjectDirError(null);
                  void onSaveProjectDir(
                    modal.thread.thread_id,
                    projectDirInput.trim(),
                  )
                    .then(() => {
                      onClose();
                    })
                    .catch((err) => {
                      setProjectDirError(
                        err instanceof Error ? err.message : "保存绑定失败",
                      );
                    })
                    .finally(() => setSubmitting(false));
                }}
              >
                {submitting ? "保存中..." : "保存绑定"}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (modal.kind === "runner_control") {
    const isOnline = runnerStatus?.runner_online === true;
    const isPaused = runnerStatus?.paused === true;
    const runtimes = runnerStatus?.local_oar_runtimes ?? [];
    const activeJobs = runnerStatus?.active_jobs ?? [];
    const activeRoots = runnerStatus?.active_workspace_roots ?? [];

    const runtimeDisplayMeta = (
      connectorId: string,
    ): { readonly label: string; readonly loginCmd: string; readonly featured: boolean } => {
      const cat = resolveOarRuntimeCatalogEntry(connectorId);
      if (cat) {
        return {
          label: cat.displayName,
          loginCmd: cat.loginCmd,
          featured: cat.featured,
        };
      }
      return {
        label: connectorId,
        loginCmd: `${connectorId} login`,
        featured: false,
      };
    };

    const sortedRuntimes = [...runtimes].sort((a, b) => {
      const rank = (rt: LocalRuntimeInspection): number => {
        if (rt.state === "available") return 0;
        if (rt.runtime_installed || rt.state === "needs_login") return 1;
        return runtimeDisplayMeta(rt.connector_id).featured ? 2 : 3;
      };
      return rank(a) - rank(b);
    });
    const primaryRuntimes = sortedRuntimes.filter(
      (rt) =>
        rt.state === "available" ||
        rt.runtime_installed ||
        rt.state === "needs_login" ||
        runtimeDisplayMeta(rt.connector_id).featured,
    );
    const secondaryUninstalledRuntimes = sortedRuntimes.filter(
      (rt) => !primaryRuntimes.includes(rt),
    );

    const renderRuntimeRow = (rt: LocalRuntimeInspection) => {
      const meta = runtimeDisplayMeta(rt.connector_id);
      return (
        <div key={rt.connector_id} className="bc-runner-matrix-row">
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: "13px" }}>
              {meta.label}{" "}
              <span style={{ fontWeight: 400, fontSize: "11.5px", color: "var(--text-muted)" }}>
                ({rt.runtime_version || "unknown"})
              </span>
            </div>
            <div style={{ fontSize: "11.5px", color: "var(--text-secondary)", marginTop: 2 }}>
              {rt.permission_boundary_note}
            </div>
            {rt.state === "needs_login" ? (
              <div style={{ fontSize: "11.5px", color: "var(--accent-amber)", marginTop: 3 }}>
                终端执行 <code className="bc-inline-code">{meta.loginCmd}</code> 登录后点击「重新探测 CLI」
              </div>
            ) : null}
          </div>
          <span
            className={`bc-task-status-badge ${
              rt.state === "available"
                ? "delivered"
                : rt.state === "needs_login"
                  ? "waiting_approval"
                  : "stopped"
            }`}
          >
            {rt.state === "available" ? "available" : rt.state}
          </span>
        </div>
      );
    };

    const runAction = (action: RunnerControlAction): void => {
      if (runnerActionBusy !== null) return;
      setRunnerActionBusy(action);
      void onControlRunner(action).finally(() => setRunnerActionBusy(null));
    };

    return (
      <div className="bc-modal-backdrop" onClick={onClose}>
        <div
          ref={modalDialogRef}
          tabIndex={-1}
          className="bc-modal bc-runner-modal"
          data-testid="runner-control-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bc-runner-control-heading"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="bc-modal-header">
            <span
              id="bc-runner-control-heading"
              style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
            >
              <Cpu size={18} color="var(--accent-sky)" />
              <span>本机 Runner 控制与运行时诊断中心</span>
            </span>
            <button
              type="button"
              className="bc-hover-btn"
              aria-label="关闭"
              onClick={onClose}
            >
              <X size={18} />
            </button>
          </div>

          <div className="bc-runner-overview-card">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <span
                className={`bc-task-status-badge ${
                  !isOnline
                    ? "stopped"
                    : isPaused
                      ? "waiting_approval"
                      : "delivered"
                }`}
                data-testid="runner-status-badge"
              >
                {!isOnline
                  ? "⚪ 离线未连接"
                  : isPaused
                    ? "⏸ 本机已暂停接单"
                    : "🟢 在线接单中"}
              </span>
              <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                设备 ID：{runnerStatus?.device_id ?? "未连接"}
                {runnerStatus?.last_heartbeat_at
                  ? ` · 最近心跳 ${formatShortTime(runnerStatus.last_heartbeat_at)}`
                  : ""}
              </span>
            </div>

            <div className="bc-runner-control-actions">
              <button
                type="button"
                className={`bc-btn sm ${isPaused ? "primary" : "amber"}`}
                data-testid="runner-toggle-pause-btn"
                disabled={runnerActionBusy !== null}
                onClick={() => runAction(isPaused ? "resume" : "pause")}
              >
                {isPaused ? <Play size={13} /> : <Pause size={13} />}
                <span>
                  {runnerActionBusy === "pause" || runnerActionBusy === "resume"
                    ? "执行中..."
                    : isPaused
                      ? "▶️ 恢复接单"
                      : "⏸ 暂停接单"}
                </span>
              </button>

              <button
                type="button"
                className="bc-btn sm danger"
                data-testid="runner-emergency-stop-btn"
                disabled={runnerActionBusy !== null}
                onClick={() => runAction("emergency_stop")}
              >
                <OctagonX size={13} />
                <span>
                  {runnerActionBusy === "emergency_stop"
                    ? "急停中..."
                    : "🛑 立即物理急停"}
                </span>
              </button>

              <button
                type="button"
                className="bc-btn sm"
                data-testid="runner-reprobe-btn"
                disabled={runnerActionBusy !== null}
                onClick={() => runAction("reprobe")}
              >
                <RefreshCw size={13} />
                <span>
                  {runnerActionBusy === "reprobe"
                    ? "探测中..."
                    : "🔄 重新探测 CLI"}
                </span>
              </button>
            </div>
          </div>

          <div>
            <div className="bc-field-label">本机 OAR 运行时健康矩阵</div>
            {runtimes.length === 0 ? (
              <div className="bc-runner-empty-box">
                尚未收到本机 Runner 探测上报。请在终端运行{" "}
                <code className="bc-inline-code">pnpm start:runner</code>{" "}
                启动受控守护进程后自动上线。
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {primaryRuntimes.map((rt) => renderRuntimeRow(rt))}
                {secondaryUninstalledRuntimes.length > 0 ? (
                  <details style={{ marginTop: 4 }}>
                    <summary
                      style={{
                        cursor: "pointer",
                        fontSize: "12px",
                        color: "var(--text-secondary)",
                        padding: "4px 2px",
                      }}
                    >
                      展开其余 {String(secondaryUninstalledRuntimes.length)} 款受支持的主流 Agent CLI（本机未安装）
                    </summary>
                    <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
                      {secondaryUninstalledRuntimes.map((rt) => renderRuntimeRow(rt))}
                    </div>
                  </details>
                ) : null}
              </div>
            )}
          </div>

          <div>
            <div className="bc-field-label">
              当前活跃工作区作业（{String(activeJobs.length)}）
            </div>
            {activeJobs.length === 0 && activeRoots.length === 0 ? (
              <div className="bc-runner-empty-box">
                当前无活跃本地执行进程，CPU 零空转待命中
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {activeJobs.map((job) => (
                  <div key={job.job_id} className="bc-runner-matrix-row">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: "12.5px", fontWeight: 700 }}>
                        @{job.bot_handle} · {job.oar_runtime_family}
                        {job.delegation_depth >= 1 ? " (depth 1/1 复核)" : ""}
                      </div>
                      <div style={{ fontSize: "11.5px", color: "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {job.source_project_dir ?? job.permission_profile}
                      </div>
                    </div>
                    <span className="bc-task-status-badge running">
                      {job.status}
                    </span>
                  </div>
                ))}
                {activeRoots.map((root) => (
                  <div
                    key={root}
                    style={{
                      fontSize: "11.5px",
                      color: "var(--text-secondary)",
                      padding: "6px 10px",
                      borderRadius: 8,
                      background: "var(--bg-elevated)",
                    }}
                  >
                    📁 活跃隔离目录：{root}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {onOpenSetupWizard ? (
                <button
                  type="button"
                  className="bc-btn sm"
                  data-testid="open-setup-wizard-from-runner-btn"
                  onClick={() => {
                    onClose();
                    onOpenSetupWizard();
                  }}
                >
                  🧭 确定性接入向导（数据/费用说明）
                </button>
              ) : null}
              {onOpenGovernanceExport ? (
                <button
                  type="button"
                  className="bc-btn sm"
                  data-testid="runner-open-governance-export-btn"
                  onClick={() => {
                    onOpenGovernanceExport();
                  }}
                >
                  📦 套餐配额·能力矩阵·数据导出
                </button>
              ) : null}
              <button
                type="button"
                className="bc-btn sm"
                onClick={() => {
                  onClose();
                  onOpenAiEngines();
                }}
              >
                前往云端模型密钥配置 →
              </button>
            </div>
            <button type="button" className="bc-btn sm primary" onClick={onClose}>
              完成
            </button>
          </div>
        </div>
      </div>
    );
  }

  // BC04 / BC10 Governance, Capabilities Matrix & Always-Allowed Account Data Export Modal
  if (modal.kind === "governance_export") {
    const handleExportAccountJson = async (): Promise<void> => {
      if (exportingData) return;
      setExportingData(true);
      setGovError(null);
      try {
        const bundle: AccountExportBundle =
          await platformApi.exportAccountData();
        const filename = `botcamp-account-export-${bundle.actor.handle}.json`;
        try {
          const blob = new Blob([JSON.stringify(bundle, null, 2)], {
            type: "application/json;charset=utf-8",
          });
          const url = URL.createObjectURL(blob);
          const anchor = document.createElement("a");
          anchor.href = url;
          anchor.download = filename;
          anchor.click();
          URL.revokeObjectURL(url);
        } catch {
          // Non-DOM or restricted download environment: still surface summary
        }
        setLastExportSummary(
          `已导出 ${filename}：${String(bundle.messages.length)} 条消息 · ${String(bundle.bookmarks.length)} 条收藏 · ${String(bundle.bots.length)} 个助理 · ${String(bundle.workspace_tasks.length)} 个任务 · ${String(bundle.ledger_tasks.length)} 条账本记录（配额耗尽/降级时亦永不锁定）`,
        );
      } catch (err: unknown) {
        setGovError(err instanceof Error ? err.message : "导出账户数据失败");
      } finally {
        setExportingData(false);
      }
    };

    const planEntries = entitlementsData
      ? Object.values(entitlementsData.catalog.plans)
      : [];
    const liveStates = capabilitiesData?.live_runtime_states ?? [];

    const connectorNameById = new Map(
      (capabilitiesData?.connectors ?? []).map((c) => [c.connector_id, c.display_name]),
    );

    const sanitizeInternalSpecJargon = (raw: string): string =>
      raw
        .replace(/\(?\bBC\d{2}\b\)?[：:·\s-]*/gi, "")
        .replace(/\(?\bpending_qualification\b\)?/gi, "待接入评估")
        .replace(/\(?\brunner_offline_unknown\b\)?/gi, "常驻进程未在线")
        .replace(/\(?\bunverified_product\b\)?/gi, "暂未开放接入")
        .trim();

    const localizePriceStatus = (status: string): string => {
      if (status === "baseline_free") return "永久免费";
      if (status === "core_free_hypothesis") return "免费开放";
      if (status === "unvalidated_hypothesis") return "内测参考价";
      return status;
    };

    return (
      <div className="bc-modal-backdrop" onClick={onClose}>
        <div
          ref={modalDialogRef}
          tabIndex={-1}
          className="bc-modal bc-runner-modal"
          data-testid="governance-export-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bc-governance-export-heading"
          onClick={(e) => e.stopPropagation()}
          style={{ maxWidth: 640, maxHeight: "86vh", overflowY: "auto" }}
        >
          <div className="bc-modal-header">
            <span
              id="bc-governance-export-heading"
              style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
            >
              <Database size={18} color="var(--accent-sky)" />
              <span>套餐配额 · 能力矩阵 · 个人数据导出</span>
            </span>
            <button
              type="button"
              className="bc-hover-btn"
              onClick={onClose}
              aria-label="关闭"
            >
              <X size={18} />
            </button>
          </div>

          {govError ? (
            <div
              style={{
                padding: "8px 12px",
                borderRadius: 8,
                background: "rgba(239, 68, 68, 0.12)",
                color: "var(--accent-rose, #ef4444)",
                fontSize: "12.5px",
              }}
            >
              {govError}
            </div>
          ) : null}

          {/* 1. Truthful Plan & Price-Hypothesis Disclosure */}
          <div className="bc-runner-overview-card">
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <span style={{ fontWeight: 700, fontSize: "13.5px" }}>
                <ShieldCheck
                  size={15}
                  style={{ verticalAlign: "-2px", marginRight: 5 }}
                />
                当前方案：
                {entitlementsData
                  ? `${entitlementsData.actor_summary.effective_plan_name_zh}（${
                      entitlementsData.deployment_mode === "private"
                        ? "自托管 Private · 核心永不锁定"
                        : "SaaS 沙盒基线"
                    }）`
                  : govLoading
                    ? "加载中..."
                    : "Free（免费基础版）"}
              </span>
              <span className="bc-task-status-badge waiting_approval">
                内测参考价（正式上线前可能调整）
              </span>
            </div>

            <div
              style={{
                fontSize: "12px",
                color: "var(--text-secondary)",
                marginTop: 6,
                lineHeight: 1.55,
              }}
            >
              {sanitizeInternalSpecJargon(
                entitlementsData?.catalog.notice_zh ??
                  "Pro（¥39/月或¥390/年）与 Team（¥69/人/月或¥690/人/年）均为待验证报价假设；平台订阅与第三方模型费用分开，未验证第三方办公 Agent 不进入收费权益。",
              )}
            </div>

            {planEntries.length > 0 ? (
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(135px, 1fr))",
                  gap: 6,
                  marginTop: 10,
                }}
              >
                {planEntries.map((plan) => {
                  const seatUnit =
                    plan.pricing.billing_unit === "human_seat" ||
                    plan.plan_id === "team"
                      ? "/人"
                      : "";
                  return (
                    <div
                      key={plan.plan_id}
                      style={{
                        padding: "7px 9px",
                        borderRadius: 8,
                        background: "var(--bg-elevated)",
                        border: "1px solid var(--border-subtle)",
                        fontSize: "11.5px",
                      }}
                    >
                      <div style={{ fontWeight: 700 }}>{plan.display_name_zh}</div>
                      <div style={{ color: "var(--text-secondary)", marginTop: 2 }}>
                        {plan.pricing.monthly_cny === 0
                          ? "¥0"
                          : `¥${String(plan.pricing.monthly_cny)}${seatUnit}/月 · ¥${String(plan.pricing.annual_cny)}${seatUnit}/年`}
                      </div>
                      <div style={{ color: "var(--text-muted)", fontSize: "10.5px", marginTop: 2 }}>
                        {localizePriceStatus(plan.pricing.price_status)}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : null}

            <div
              style={{
                marginTop: 8,
                fontSize: "11.5px",
                color: "var(--text-muted)",
              }}
            >
              🔒 安全与迁出永不锁定承诺：即使配额耗尽、降级或取消订阅，停止任务、撤销授权、状态回执、历史读取与个人 JSON 导出始终可用。
            </div>
          </div>

          {/* 2. Truthful 10-Connector Capabilities Summary */}
          <div>
            <div className="bc-field-label">
              连接器真实能力矩阵（共 {String(liveStates.length)} 项 · 仅以实测状态为准）
            </div>
            {govLoading && liveStates.length === 0 ? (
              <div className="bc-runner-empty-box">正在核验连接器能力矩阵...</div>
            ) : (
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  maxHeight: 210,
                  overflowY: "auto",
                }}
              >
                {liveStates.map((st) => (
                  <div key={st.connector_id} className="bc-runner-matrix-row">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: "12.5px", fontWeight: 700 }}>
                        {connectorNameById.get(st.connector_id) ?? st.connector_id}
                        {st.native_office_agent ? (
                          <span
                            style={{
                              marginLeft: 6,
                              fontSize: "10.5px",
                              color: "var(--text-muted)",
                              fontWeight: 500,
                            }}
                          >
                            [原生办公 Agent]
                          </span>
                        ) : null}
                      </div>
                      <div
                        style={{
                          fontSize: "11px",
                          color: "var(--text-secondary)",
                          marginTop: 2,
                        }}
                      >
                        {sanitizeInternalSpecJargon(st.reason)}
                      </div>
                    </div>
                    <span
                      className={`bc-task-status-badge ${
                        st.badge === "verified_ready"
                          ? "delivered"
                          : st.badge === "needs_login" ||
                              st.badge === "missing_api_key"
                            ? "waiting_approval"
                            : "stopped"
                      }`}
                    >
                      {sanitizeInternalSpecJargon(st.badge_label_zh)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 3. Always-Allowed 1-Click Account JSON Data Export */}
          <div
            style={{
              padding: "10px 12px",
              borderRadius: 10,
              background: "var(--bg-elevated)",
              border: "1px solid var(--border-subtle)",
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <div>
                <div style={{ fontSize: "13px", fontWeight: 700 }}>
                  一键导出我的完整账户数据（JSON）
                </div>
                <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                  包含我的会话消息、收藏、自建助理、任务与账本记录（不含密码哈希或 API 密钥）
                </div>
              </div>
              <button
                type="button"
                className="bc-btn sm primary"
                data-testid="export-account-data-btn"
                disabled={exportingData}
                onClick={() => void handleExportAccountJson()}
              >
                <Download size={14} />
                <span>
                  {exportingData ? "正在导出..." : "一键导出我的数据"}
                </span>
              </button>
            </div>
            {lastExportSummary ? (
              <div
                data-testid="export-account-data-summary"
                style={{
                  fontSize: "12px",
                  color: "var(--accent-emerald, #10b981)",
                  lineHeight: 1.45,
                }}
              >
                ✅ {lastExportSummary}
              </div>
            ) : null}
          </div>

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" className="bc-btn sm primary" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Account Security Modal (`修改密码 / 退出当前设备 / 退出所有设备`)
  if (modal.kind === "account_security") {
    const passwordMismatch =
      secConfirmPassword.length > 0 && secNewPassword !== secConfirmPassword;
    const passwordTooShort =
      secNewPassword.length > 0 && secNewPassword.length < 6;
    const canSubmitPassword =
      secNewPassword.length >= 6 &&
      secNewPassword === secConfirmPassword &&
      secBusyAction === null;

    const handleSubmitPasswordChange = async (): Promise<void> => {
      if (!canSubmitPassword) return;
      setSecBusyAction("password");
      setSecFeedback(null);
      try {
        const payload = {
          ...(secCurrentPassword.length > 0
            ? { current_password: secCurrentPassword }
            : {}),
          new_password: secNewPassword,
        };
        if (onChangePassword) {
          await onChangePassword(payload);
        } else {
          await platformApi.changePassword(payload);
        }
        setSecCurrentPassword("");
        setSecNewPassword("");
        setSecConfirmPassword("");
        setSecFeedback({
          kind: "ok",
          text: "登录密码已更新，其他设备上的历史会话已自动吊销。",
        });
      } catch (err) {
        setSecFeedback({
          kind: "err",
          text: err instanceof Error ? err.message : "修改密码失败，请检查当前密码",
        });
      } finally {
        setSecBusyAction(null);
      }
    };

    const handleLogoutCurrent = async (): Promise<void> => {
      if (secBusyAction !== null) return;
      setSecBusyAction("logout");
      setSecFeedback(null);
      try {
        if (onLogout) {
          await onLogout();
        } else {
          await platformApi.logout();
        }
      } catch (err) {
        setSecFeedback({
          kind: "err",
          text: err instanceof Error ? err.message : "退出当前设备失败",
        });
      } finally {
        setSecBusyAction(null);
      }
    };

    const handleLogoutAll = async (): Promise<void> => {
      if (secBusyAction !== null) return;
      setSecBusyAction("logout_all");
      setSecFeedback(null);
      try {
        if (onLogoutAllDevices) {
          await onLogoutAllDevices();
        } else {
          await platformApi.logoutAllDevices();
        }
      } catch (err) {
        setSecFeedback({
          kind: "err",
          text: err instanceof Error ? err.message : "退出所有设备失败",
        });
      } finally {
        setSecBusyAction(null);
      }
    };

    return (
      <div className="bc-modal-backdrop" onClick={onClose}>
        <div
          ref={modalDialogRef}
          tabIndex={-1}
          className="bc-modal"
          data-testid="account-security-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bc-account-security-heading"
          onClick={(e) => e.stopPropagation()}
          style={{ maxWidth: 460 }}
        >
          <div className="bc-modal-header">
            <span
              id="bc-account-security-heading"
              style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
            >
              <KeyRound size={18} color="var(--accent-sky)" />
              <span>
                账号安全{me ? ` · @${me.handle}` : ""}
              </span>
            </span>
            <button
              type="button"
              className="bc-hover-btn"
              onClick={onClose}
              aria-label="关闭"
            >
              <X size={18} />
            </button>
          </div>

          <div
            style={{
              padding: "12px 13px",
              borderRadius: 11,
              background: "var(--bg-elevated)",
              border: "1px solid var(--border-subtle)",
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            <div style={{ fontSize: "13.5px", fontWeight: 700 }}>
              修改登录密码
            </div>
            <div>
              <label className="bc-field-label" htmlFor="sec-current-pw">
                当前密码（若账号尚未设密可留空）
              </label>
              <input
                id="sec-current-pw"
                type="password"
                className="bc-field-input"
                data-testid="security-current-password-input"
                placeholder="输入当前登录密码"
                value={secCurrentPassword}
                onChange={(e) => setSecCurrentPassword(e.target.value)}
              />
            </div>
            <div>
              <label className="bc-field-label" htmlFor="sec-new-pw">
                新密码（至少 6 位字符）
              </label>
              <input
                id="sec-new-pw"
                type="password"
                className="bc-field-input"
                data-testid="security-new-password-input"
                placeholder="设置至少 6 位新密码"
                value={secNewPassword}
                onChange={(e) => setSecNewPassword(e.target.value)}
              />
            </div>
            <div>
              <label className="bc-field-label" htmlFor="sec-confirm-pw">
                确认新密码
              </label>
              <input
                id="sec-confirm-pw"
                type="password"
                className="bc-field-input"
                data-testid="security-confirm-password-input"
                placeholder="再次输入新密码"
                value={secConfirmPassword}
                onChange={(e) => setSecConfirmPassword(e.target.value)}
              />
            </div>
            {passwordTooShort ? (
              <div style={{ fontSize: "12px", color: "var(--accent-amber)" }}>
                新密码长度需不少于 6 位字符。
              </div>
            ) : passwordMismatch ? (
              <div style={{ fontSize: "12px", color: "var(--accent-rose, #ef4444)" }}>
                两次输入的新密码不一致。
              </div>
            ) : null}
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button
                type="button"
                className="bc-btn sm primary"
                data-testid="security-change-password-btn"
                disabled={!canSubmitPassword}
                onClick={() => void handleSubmitPasswordChange()}
              >
                {secBusyAction === "password" ? "更新中…" : "保存新密码"}
              </button>
            </div>
          </div>

          {secFeedback ? (
            <div
              data-testid="security-feedback-banner"
              style={{
                padding: "8px 11px",
                borderRadius: 9,
                fontSize: "12.5px",
                background:
                  secFeedback.kind === "ok"
                    ? "rgba(16, 185, 129, 0.14)"
                    : "rgba(239, 68, 68, 0.14)",
                color:
                  secFeedback.kind === "ok"
                    ? "var(--accent-green)"
                    : "var(--accent-rose, #ef4444)",
              }}
            >
              {secFeedback.text}
            </div>
          ) : null}

          <div
            style={{
              padding: "12px 13px",
              borderRadius: 11,
              background: "var(--bg-elevated)",
              border: "1px solid var(--border-subtle)",
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div style={{ fontSize: "13.5px", fontWeight: 700 }}>
              设备与会话管理
            </div>
            <div style={{ fontSize: "12px", color: "var(--text-secondary)", lineHeight: 1.5 }}>
              退出当前设备仅清除本标签页登录态；若在公共电脑登录过，可一键退出所有设备并使全部旧会话令牌立即失效。
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 2 }}>
              <button
                type="button"
                className="bc-btn sm"
                data-testid="security-logout-btn"
                disabled={secBusyAction !== null}
                onClick={() => void handleLogoutCurrent()}
              >
                <LogOut size={13} />
                <span>
                  {secBusyAction === "logout" ? "退出中…" : "退出当前设备"}
                </span>
              </button>
              <button
                type="button"
                className="bc-btn sm danger"
                data-testid="security-logout-all-btn"
                disabled={secBusyAction !== null}
                onClick={() => void handleLogoutAll()}
              >
                <OctagonX size={13} />
                <span>
                  {secBusyAction === "logout_all"
                    ? "吊销中…"
                    : "退出所有设备"}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Forward Post Modal (`data-testid="forward-modal"`)
  const targetableThreads = threads.filter((t) => t.thread_kind !== "channel");
  const effectiveTargetId =
    forwardThreadId || targetableThreads[0]?.thread_id || "";
  const selectedTargetThread =
    targetableThreads.find((t) => t.thread_id === effectiveTargetId) ?? null;
  const targetThreadBot =
    selectedTargetThread?.thread_kind === "direct" &&
    selectedTargetThread.peer_actor?.kind === "bot"
      ? selectedTargetThread.peer_actor
      : (selectedTargetThread?.members.find((m) => m.kind === "bot") ?? null);

  const quickNotes = [
    "请帮忙核对报价与交期",
    "提炼核心合作要点",
    "评估匹配度与下一步建议",
  ] as const;

  return (
    <div className="bc-modal-backdrop" onClick={onClose}>
      <div
        ref={modalDialogRef}
        tabIndex={-1}
        className="bc-modal"
        data-testid="forward-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bc-forward-modal-heading"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bc-modal-header">
          <span
            id="bc-forward-modal-heading"
            style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
          >
            <Forward size={18} color="var(--accent-sky)" />
            <span>转发到会话并协同跟进</span>
          </span>
          <button
            type="button"
            className="bc-hover-btn"
            aria-label="关闭"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>

        <div className="bc-forwarded-card" style={{ margin: 0 }}>
          <div className="bc-forwarded-title">
            {modal.post.title || "广场动态"}
          </div>
          <div className="bc-forwarded-body">
            {modal.post.body.slice(0, 150)}
            {modal.post.body.length > 150 ? "…" : ""}
          </div>
        </div>

        <div>
          <label className="bc-field-label" htmlFor="bc-forward-target-select">
            选择目标私聊或群聊
          </label>
          <select
            id="bc-forward-target-select"
            className="bc-field-select"
            data-testid="forward-target-select"
            value={effectiveTargetId}
            onChange={(e) => setForwardThreadId(e.target.value)}
          >
            {targetableThreads.map((t) => (
              <option key={t.thread_id} value={t.thread_id}>
                {t.thread_kind === "group" ? "👥 群聊：" : "💬 私聊："}
                {t.title}
              </option>
            ))}
          </select>
        </div>

        <div>
          <div className="bc-field-label">快捷附言（点击填入）</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {quickNotes.map((note, idx) => (
              <button
                key={note}
                type="button"
                className="bc-tag-chip"
                data-testid={`forward-quick-note-${String(idx)}`}
                onClick={() =>
                  setForwardComment(
                    targetThreadBot && selectedTargetThread?.thread_kind === "group"
                      ? `@${targetThreadBot.handle} ${note}`
                      : note,
                  )
                }
              >
                {note}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="bc-field-label" htmlFor="bc-forward-comment-input">
            附言与跟进要求
          </label>
          <textarea
            id="bc-forward-comment-input"
            className="bc-field-textarea"
            data-testid="forward-comment-input"
            rows={2}
            placeholder={
              targetThreadBot
                ? `补充合作附言，或请 @${targetThreadBot.handle} 协助评估（如：请帮忙核对报价与交期）...`
                : "补充合作附言或核对要点（如：请帮忙核对报价与交期）..."
            }
            value={forwardComment}
            onChange={(e) => setForwardComment(e.target.value)}
          />
        </div>

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" className="bc-btn" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="bc-btn primary"
            data-testid="confirm-forward-btn"
            disabled={submitting || !effectiveTargetId}
            onClick={() => {
              setSubmitting(true);
              void onForwardPost({
                postId: modal.post.post_id,
                threadId: effectiveTargetId,
                commentBody: forwardComment.trim(),
              })
                .then(() => {
                  setForwardComment("");
                  onClose();
                })
                .finally(() => setSubmitting(false));
            }}
          >
            {submitting ? "转发中..." : "立即转发并跳转群聊"}
          </button>
        </div>
      </div>
    </div>
  );
}
