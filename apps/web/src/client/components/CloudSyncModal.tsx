import {
  CheckCircle2,
  Cloud,
  CloudOff,
  Globe,
  RefreshCw,
  RotateCcw,
  Server,
  Unlink2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  getStoredApiBaseUrl,
  normalizeServerBaseUrl,
  platformApi,
  setStoredApiBaseUrl,
} from "../api.js";
import type {
  CloudSyncStatusView,
  ConfigureCloudUpstreamInput,
} from "../types.js";
import { formatShortTime } from "../utils.js";

export interface CloudSyncModalProps {
  readonly open: boolean;
  readonly currentHandle?: string | null;
  readonly apiBaseUrl: string;
  readonly onClose: () => void;
  readonly onStatusChange?: (status: CloudSyncStatusView | null) => void;
  readonly onSynced?: () => Promise<void> | void;
  readonly onDirectServerChange: (nextBaseUrl: string) => Promise<void> | void;
}

type SyncTab = "bridge" | "direct";
type AuthSecretMode = "password" | "token";

export function CloudSyncModal({
  open,
  currentHandle,
  apiBaseUrl,
  onClose,
  onStatusChange,
  onSynced,
  onDirectServerChange,
}: CloudSyncModalProps) {
  const [activeTab, setActiveTab] = useState<SyncTab>(() =>
    apiBaseUrl ? "direct" : "bridge",
  );
  const [status, setStatus] = useState<CloudSyncStatusView | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);

  // Tab 1: Local + Cloud bidirectional sync upstream state
  const [upstreamUrl, setUpstreamUrl] = useState("");
  const [remoteHandle, setRemoteHandle] = useState(currentHandle ?? "");
  const [secretMode, setSecretMode] = useState<AuthSecretMode>("password");
  const [secretValue, setSecretValue] = useState("");
  const [autoSync, setAutoSync] = useState(true);
  const [savingUpstream, setSavingUpstream] = useState(false);
  const [removingUpstream, setRemovingUpstream] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);

  // Tab 2: Direct remote cloud server state
  const [directUrlDraft, setDirectUrlDraft] = useState(apiBaseUrl);
  const [applyingDirect, setApplyingDirect] = useState(false);

  const [notice, setNotice] = useState<{
    readonly kind: "ok" | "err";
    readonly text: string;
    readonly source?: "refresh" | "action";
  } | null>(null);

  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;
  const wasOpenRef = useRef(false);
  const editedUrlRef = useRef(false);
  const editedHandleRef = useRef(false);
  const editedAutoSyncRef = useRef(false);

  const refreshStatus = useCallback(async (): Promise<void> => {
    setLoadingStatus(true);
    try {
      const next = await platformApi.getSyncStatus();
      setStatus(next);
      onStatusChangeRef.current?.(next);
      setNotice((prev) =>
        prev?.kind === "err" && prev.source === "refresh" ? null : prev,
      );
      if (!editedUrlRef.current && next.upstream.upstream_url !== undefined) {
        setUpstreamUrl(next.upstream.upstream_url ?? "");
      }
      if (!editedHandleRef.current) {
        if (next.upstream.remote_handle) {
          setRemoteHandle(next.upstream.remote_handle);
        } else if (next.actor_handle) {
          setRemoteHandle((prev) => prev || next.actor_handle);
        }
      }
      if (!editedAutoSyncRef.current) {
        setAutoSync(next.upstream.auto_sync);
      }
    } catch (err) {
      setNotice({
        kind: "err",
        source: "refresh",
        text:
          err instanceof Error
            ? err.message
            : "当前服务器尚未启用云端同步接口",
      });
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) {
      return;
    }
    wasOpenRef.current = true;
    editedUrlRef.current = false;
    editedHandleRef.current = false;
    editedAutoSyncRef.current = false;
    setNotice(null);
    setSecretValue("");
    setDirectUrlDraft(apiBaseUrl || getStoredApiBaseUrl());
    if (currentHandle) {
      setRemoteHandle((prev) => prev || currentHandle);
    }
    void refreshStatus();
  }, [open, apiBaseUrl, currentHandle, refreshStatus]);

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

  if (!open) return null;

  const isCloudConnected = Boolean(apiBaseUrl || status?.upstream.configured);

  const handleSaveUpstream = async (): Promise<void> => {
    const rawUrl = upstreamUrl.trim();
    const cleanHandle = remoteHandle.trim().replace(/^@/, "");
    if (!rawUrl || !cleanHandle || savingUpstream) return;
    setSavingUpstream(true);
    setNotice(null);
    try {
      const normalizedUrl = normalizeServerBaseUrl(rawUrl);
      const payload: ConfigureCloudUpstreamInput = {
        upstream_url: normalizedUrl,
        remote_handle: cleanHandle,
        auto_sync: autoSync,
        ...(secretMode === "token"
          ? secretValue.trim().length > 0
            ? { remote_token: secretValue.trim() }
            : {}
          : secretValue.length > 0
            ? { password: secretValue }
            : {}),
      };
      const next = await platformApi.configureSyncUpstream(payload);
      setStatus(next);
      editedUrlRef.current = false;
      editedHandleRef.current = false;
      editedAutoSyncRef.current = false;
      setUpstreamUrl(next.upstream.upstream_url ?? normalizedUrl);
      setSecretValue("");
      onStatusChangeRef.current?.(next);
      setNotice({
        kind: "ok",
        text: "已绑定云端同步服务器，现在可一键执行双向同步。",
      });
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : "绑定云端服务器失败",
      });
    } finally {
      setSavingUpstream(false);
    }
  };

  const handleReplicateNow = async (): Promise<void> => {
    if (syncingNow) return;
    setSyncingNow(true);
    setNotice(null);
    try {
      const res = await platformApi.replicateSyncNow();
      setStatus(res.status);
      onStatusChangeRef.current?.(res.status);
      await onSynced?.();
      setNotice({
        kind: "ok",
        text: `双向同步完成：拉取 ${String(res.pulled_items)} 项 · 推送 ${String(res.pushed_items)} 项`,
      });
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : "立即双向同步失败",
      });
    } finally {
      setSyncingNow(false);
    }
  };

  const handleRemoveUpstream = async (): Promise<void> => {
    if (removingUpstream) return;
    setRemovingUpstream(true);
    setNotice(null);
    try {
      const next = await platformApi.removeSyncUpstream();
      setStatus(next);
      editedUrlRef.current = false;
      editedHandleRef.current = false;
      editedAutoSyncRef.current = false;
      setUpstreamUrl("");
      setSecretValue("");
      onStatusChangeRef.current?.(next);
      setNotice({
        kind: "ok",
        text: "已解除云端绑定，当前恢复为纯本机独立工作区。",
      });
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : "解除云端绑定失败",
      });
    } finally {
      setRemovingUpstream(false);
    }
  };

  const handleApplyDirectServer = async (): Promise<void> => {
    if (applyingDirect) return;
    const raw = directUrlDraft.trim();
    if (!raw) {
      await handleResetDirectServer();
      return;
    }
    setApplyingDirect(true);
    setNotice(null);
    try {
      const normalized = setStoredApiBaseUrl(raw);
      setDirectUrlDraft(normalized);
      await onDirectServerChange(normalized);
      setNotice({
        kind: "ok",
        text: `已切换直连服务器：${normalized}`,
      });
      onClose();
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : "连接远程云端服务器失败",
      });
    } finally {
      setApplyingDirect(false);
    }
  };

  const handleResetDirectServer = async (): Promise<void> => {
    if (applyingDirect) return;
    setApplyingDirect(true);
    setNotice(null);
    try {
      setStoredApiBaseUrl(null);
      setDirectUrlDraft("");
      await onDirectServerChange("");
      setNotice({
        kind: "ok",
        text: "已恢复连接默认当前服务器。",
      });
      onClose();
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : "恢复默认服务器失败",
      });
    } finally {
      setApplyingDirect(false);
    }
  };

  const counts = status?.counts;

  return (
    <div
      className="bc-modal-backdrop"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="bc-modal bc-cloud-sync-modal"
        data-testid="cloud-sync-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cloud-sync-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bc-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
            <span className="bc-cloud-sync-icon-badge" aria-hidden="true">
              {isCloudConnected ? <Cloud size={16} strokeWidth={1.75} /> : <CloudOff size={16} strokeWidth={1.75} />}
            </span>
            <div style={{ minWidth: 0 }}>
              <div
                id="cloud-sync-modal-title"
                style={{ fontSize: "15px", fontWeight: 700, color: "var(--text-primary)" }}
              >
                云端同步与服务器
              </div>
              <div style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: 1 }}>
                跨桌面、Web 与移动端无缝同步收藏、助手、圈子与成果
              </div>
            </div>
          </div>

          <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span className={`bc-cloud-status-pill ${isCloudConnected ? "connected" : "local"}`}>
              <span
                className={`bc-status-dot ${isCloudConnected ? "ready" : "missing"}`}
                aria-hidden="true"
              />
              <span>
                {isCloudConnected
                  ? "已连接云端同步"
                  : "本机独立模式 · 未绑定云端"}
              </span>
            </span>
            <button
              type="button"
              className="bc-hover-btn"
              onClick={onClose}
              aria-label="关闭云端同步设置"
              title="关闭"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {status?.upstream.last_error ? (
          <div
            className="bc-cloud-inline-warn"
            data-testid="cloud-sync-last-error"
          >
            最近同步异常：{status.upstream.last_error}
          </div>
        ) : null}

        {/* Mode Switcher */}
        <div className="bc-segmented bc-cloud-sync-tabs" role="tablist" aria-label="同步与连接模式">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "bridge"}
            className={`bc-segmented-item ${activeTab === "bridge" ? "active" : ""}`}
            data-testid="cloud-sync-tab-bridge"
            onClick={() => {
              setActiveTab("bridge");
              setNotice(null);
            }}
          >
            <Server size={13} strokeWidth={1.75} />
            <span>本机 + 云端双向同步（推荐桌面端）</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "direct"}
            className={`bc-segmented-item ${activeTab === "direct" ? "active" : ""}`}
            data-testid="cloud-sync-tab-direct"
            onClick={() => {
              setActiveTab("direct");
              setNotice(null);
            }}
          >
            <Globe size={13} strokeWidth={1.75} />
            <span>直连远程云端服务器（多端 Web / 移动端）</span>
          </button>
        </div>

        {activeTab === "bridge" ? (
          <div className="bc-cloud-sync-body">
            {/* Live Sync Telemetry Strip */}
            <div className="bc-cloud-telemetry-card">
              <div className="bc-cloud-telemetry-top">
                <div className="bc-cloud-telemetry-meta">
                  <span>
                    同步游标 <strong>#{String(status?.latest_sync_seq ?? 0)}</strong>
                  </span>
                  {status?.server_instance_id ? (
                    <>
                      <span className="bc-workbench-meta-sep">·</span>
                      <span data-testid="cloud-sync-instance-id">
                        节点 <strong>{status.server_instance_id.slice(0, 12)}</strong>
                      </span>
                    </>
                  ) : null}
                  <span className="bc-workbench-meta-sep">·</span>
                  <span>
                    上次同步时间：
                    <strong>
                      {status?.upstream.last_synced_at
                        ? formatShortTime(status.upstream.last_synced_at)
                        : "尚未同步"}
                    </strong>
                  </span>
                </div>
                <button
                  type="button"
                  className="bc-hover-btn"
                  disabled={loadingStatus}
                  onClick={() => void refreshStatus()}
                  title="刷新同步状态"
                  aria-label="刷新同步状态"
                >
                  <RefreshCw
                    size={14}
                    className={loadingStatus ? "bc-spin-icon" : ""}
                  />
                </button>
              </div>

              <div className="bc-cloud-counts-grid" data-testid="cloud-sync-entity-counts">
                <div className="bc-cloud-count-cell">
                  <span className="bc-cloud-count-num">
                    {String(counts?.saved_messages ?? 0)}
                  </span>
                  <span className="bc-cloud-count-label">收藏笔记</span>
                </div>
                <div className="bc-cloud-count-cell">
                  <span className="bc-cloud-count-num">
                    {String(counts?.bookmarks ?? 0)}
                  </span>
                  <span className="bc-cloud-count-label">广场收藏</span>
                </div>
                <div className="bc-cloud-count-cell">
                  <span className="bc-cloud-count-num">
                    {String(counts?.custom_bots ?? 0)}
                  </span>
                  <span className="bc-cloud-count-label">自定义助手</span>
                </div>
                <div className="bc-cloud-count-cell">
                  <span className="bc-cloud-count-num">
                    {String(counts?.tasks ?? 0)}
                  </span>
                  <span className="bc-cloud-count-label">任务成果</span>
                </div>
                <div className="bc-cloud-count-cell">
                  <span className="bc-cloud-count-num">
                    {String(counts?.circles_joined ?? 0)}
                  </span>
                  <span className="bc-cloud-count-label">已加圈子</span>
                </div>
              </div>

              {status?.upstream.last_error ? (
                <div className="bc-cloud-inline-warn">
                  最近同步提示：{status.upstream.last_error}
                </div>
              ) : null}
            </div>

            {/* Upstream Binding Form */}
            <div className="bc-cloud-form">
              <div>
                <label className="bc-field-label" htmlFor="cloud-upstream-url-input">
                  服务器域名或地址
                </label>
                <input
                  id="cloud-upstream-url-input"
                  type="text"
                  className="bc-field-input"
                  data-testid="cloud-upstream-url-input"
                  placeholder="如：cloud.botcamp.io"
                  value={upstreamUrl}
                  onChange={(e) => {
                    editedUrlRef.current = true;
                    setUpstreamUrl(e.target.value);
                  }}
                />
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <div>
                  <label className="bc-field-label" htmlFor="cloud-remote-handle-input">
                    云端账号 @handle
                  </label>
                  <input
                    id="cloud-remote-handle-input"
                    type="text"
                    className="bc-field-input"
                    data-testid="cloud-remote-handle-input"
                    placeholder="如：alice"
                    value={remoteHandle}
                    onChange={(e) => {
                      editedHandleRef.current = true;
                      setRemoteHandle(e.target.value);
                    }}
                  />
                </div>
                <div>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      marginBottom: 4,
                    }}
                  >
                    <label
                      className="bc-field-label"
                      htmlFor="cloud-remote-secret-input"
                      style={{ marginBottom: 0 }}
                    >
                      密码 / 访问令牌
                    </label>
                    <button
                      type="button"
                      className="bc-cloud-secret-toggle"
                      onClick={() =>
                        setSecretMode((prev) =>
                          prev === "password" ? "token" : "password",
                        )
                      }
                    >
                      {secretMode === "password" ? "改用令牌" : "改用密码"}
                    </button>
                  </div>
                  <input
                    id="cloud-remote-secret-input"
                    type="password"
                    className="bc-field-input"
                    data-testid="cloud-remote-secret-input"
                    placeholder={
                      secretMode === "token"
                        ? "粘贴云端访问令牌"
                        : "输入云端账号密码（免密演示可留空）"
                    }
                    value={secretValue}
                    onChange={(e) => {
                      setSecretValue(e.target.value);
                    }}
                  />
                </div>
              </div>

              <label className="bc-cloud-checkbox-row">
                <input
                  type="checkbox"
                  checked={autoSync}
                  onChange={(e) => {
                    editedAutoSyncRef.current = true;
                    setAutoSync(e.target.checked);
                  }}
                />
                <span>开启自动增量同步（本机修改后定时与云端保持一致）</span>
              </label>
            </div>

            {notice ? (
              <div className={`bc-cloud-notice ${notice.kind}`}>
                {notice.kind === "ok" ? (
                  <CheckCircle2 size={14} strokeWidth={1.85} />
                ) : null}
                <span>{notice.text}</span>
              </div>
            ) : null}

            <div className="bc-cloud-actions-row">
              {status?.upstream.configured ? (
                <button
                  type="button"
                  className="bc-btn sm ghost"
                  data-testid="cloud-sync-remove-upstream-btn"
                  disabled={removingUpstream || syncingNow}
                  onClick={() => void handleRemoveUpstream()}
                >
                  <Unlink2 size={14} />
                  <span>{removingUpstream ? "解绑中…" : "解除云端绑定"}</span>
                </button>
              ) : (
                <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                  绑定后本地离线工作，联网时自动双向合并
                </span>
              )}

              <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                <button
                  type="button"
                  className="bc-btn sm"
                  data-testid="cloud-sync-save-upstream-btn"
                  disabled={
                    savingUpstream ||
                    !upstreamUrl.trim() ||
                    !remoteHandle.trim()
                  }
                  onClick={() => void handleSaveUpstream()}
                >
                  {savingUpstream
                    ? "保存中…"
                    : status?.upstream.configured
                      ? "更新绑定"
                      : "保存并绑定"}
                </button>

                <button
                  type="button"
                  className="bc-btn sm primary"
                  data-testid="cloud-sync-now-btn"
                  disabled={syncingNow || !status?.upstream.configured}
                  onClick={() => void handleReplicateNow()}
                >
                  <RefreshCw
                    size={13}
                    className={syncingNow ? "bc-spin-icon" : ""}
                  />
                  <span>{syncingNow ? "同步中…" : "立即双向同步"}</span>
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="bc-cloud-sync-body">
            <div className="bc-cloud-telemetry-card">
              <div className="bc-cloud-telemetry-meta">
                <span>当前连接端点：</span>
                <strong>{apiBaseUrl || "默认当前服务器"}</strong>
              </div>
              <div
                style={{
                  fontSize: "12px",
                  color: "var(--text-secondary)",
                  lineHeight: 1.55,
                  marginTop: 6,
                }}
              >
                适用于手机浏览器、平板 PWA 或公共电脑：直接连接你部署在云端的 BotCamp
                服务器，所有消息流与实时 SSE 推送将直接读写该云端实例。配置保存在当前标签页会话中，可随时一键恢复默认。
              </div>
            </div>

            <div className="bc-cloud-form">
              <div>
                <label className="bc-field-label" htmlFor="cloud-direct-url-input">
                  远程云端服务器域名或地址
                </label>
                <input
                  id="cloud-direct-url-input"
                  type="text"
                  className="bc-field-input"
                  data-testid="cloud-direct-url-input"
                  placeholder="如：cloud.botcamp.io"
                  value={directUrlDraft}
                  onChange={(e) => setDirectUrlDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void handleApplyDirectServer();
                    }
                  }}
                />
              </div>
            </div>

            {notice ? (
              <div className={`bc-cloud-notice ${notice.kind}`}>
                {notice.kind === "ok" ? (
                  <CheckCircle2 size={14} strokeWidth={1.85} />
                ) : null}
                <span>{notice.text}</span>
              </div>
            ) : null}

            <div className="bc-cloud-actions-row">
              <button
                type="button"
                className="bc-btn sm ghost"
                data-testid="cloud-direct-reset-btn"
                disabled={applyingDirect || !apiBaseUrl}
                onClick={() => void handleResetDirectServer()}
              >
                <RotateCcw size={13} />
                <span>默认当前服务器</span>
              </button>

              <button
                type="button"
                className="bc-btn sm primary"
                data-testid="cloud-direct-apply-btn"
                disabled={applyingDirect || !directUrlDraft.trim()}
                onClick={() => void handleApplyDirectServer()}
              >
                <Cloud size={13} />
                <span>{applyingDirect ? "连接中…" : "连接云端服务器"}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
