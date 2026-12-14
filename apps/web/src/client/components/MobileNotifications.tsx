import { useCallback, useEffect, useRef, useState } from "react";
import { Bell } from "lucide-react";
import type { MobileNotifyView } from "@botcamp/contracts";
import { getStoredSessionToken, platformApi } from "../api.js";
import { waitForPush } from "../mobile-notify-browser.js";

function available() {
  return typeof window !== "undefined" && window.isSecureContext && "serviceWorker" in navigator &&
    "Notification" in window && "PushManager" in window;
}

function decode(publicKey: string) {
  const raw = atob(publicKey.replace(/-/gu, "+").replace(/_/gu, "/"));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

async function sameSubscription(view: MobileNotifyView, sub?: PushSubscription | null) {
  if (!view.subscriptionId || !sub) return false;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sub.endpoint));
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("") === view.subscriptionId;
}

/** Notifications are optional. The pending count also works without an OS grant. */
export function MobileNotifications() {
  const [view, setView] = useState<MobileNotifyView>();
  const [error, showError] = useState("");
  const [active, setActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);
  const generation = useRef(0);
  const supported = available();
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);

  const refresh = useCallback(async () => {
    if (document.hidden || busy) return;
    const ticket = ++generation.current;
    try {
      const result = await platformApi.mobileNotify({kind:"status"});
      const current = supported && result.subscriptionId
        ? await waitForPush(navigator.serviceWorker.getRegistration("/").then(reg => reg?.pushManager.getSubscription()),
          new AbortController().signal).catch(() => null) : null;
      const enabled = await sameSubscription(result, current);
      if (ticket !== generation.current) return;
      setActive(enabled);
      setView(result);
    } catch {
      if (ticket === generation.current) setView(undefined);
    }
  }, [busy, supported]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 30_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      generation.current++;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [refresh]);

  async function toggle(mode: "subscribe" | "unsubscribe" | "unsubscribe-all") {
    if (!view || busy || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    const session = getStoredSessionToken();
    const current = () => !controller.signal.aborted && session === getStoredSessionToken();
    const wait = async <T,>(promise: Promise<T>, timeout?: number) => {
      const value = await waitForPush(promise, controller.signal, timeout);
      if (!current()) throw new DOMException("Session changed", "AbortError");
      return value;
    };
    setBusy(true);
    showError("");
    setConfirmAll(false);
    const actorId = view.actorId;
    try {
      if (mode === "subscribe") {
        if (!view.publicKey || !supported) return;
        // iOS requires the permission request inside a user gesture.
        if (await wait(Notification.requestPermission(), 60_000) !== "granted") {
          showError("通知权限未开启。可在系统设置中允许本站通知。");
          return;
        }
        const reg = await wait(navigator.serviceWorker.getRegistration("/"));
        if (!reg?.active) {
          showError("通知服务尚未就绪，请稍后刷新重试。");
          return;
        }
        const existing = await wait(reg.pushManager.getSubscription());
        if (existing && !await wait(sameSubscription(view, existing))) {
          // A shared device must never re-bind another account's endpoint.
          await wait(existing.unsubscribe());
        }
        const sub = await wait(reg.pushManager.subscribe({
          userVisibleOnly: true, applicationServerKey: decode(view.publicKey),
        }));
        const result = await platformApi.mobileNotify({
          kind: "subscribe", actorId, endpoint: sub.endpoint, applicationKey: view.publicKey, confirmed: true,
        });
        // A delayed response may belong to a previous session. Do not tear down
        // a potentially shared native handle on error or retry the server write.
        if (!current()) return;
        setView(result);
        setActive(await wait(sameSubscription(result, sub)));
      } else {
        const result = await platformApi.mobileNotify({kind:mode, actorId, confirmed:true});
        if (!current()) return;
        setView(result);
        setActive(false);
        if (supported) {
          const reg = await wait(navigator.serviceWorker.getRegistration("/"));
          const sub = reg && await wait(reg.pushManager.getSubscription());
          if (sub && await wait(sameSubscription(view, sub))) await wait(sub.unsubscribe());
        }
      }
    } catch (err) {
      if (!current()) return;
      if (err instanceof DOMException && err.name === "TimeoutError") {
        showError(mode === "subscribe"
          ? "浏览器推送服务响应超时，未开启新订阅。可以稍后重试，站内待办仍可查看。"
          : "浏览器关闭通知超时。请刷新核对订阅状态。");
        return;
      }
      showError(mode === "subscribe"
        ? "未能开启。请检查登录账号、通知权限及浏览器推送服务。"
        : "请刷新核对订阅状态，也可以在浏览器设置关闭本站通知。");
    } finally {
      operation.current = null;
      setBusy(false);
    }
  }

  return <details className="v55-soft">
    <summary><Bell size={15} /> 合作提醒
      <span role="status">{view ? ` · ${view.pendingCount} 项待处理` : ""}{active ? " · 已开启" : ""}</span>
    </summary>
    {!view ? <div className="v55-row">
      <span>暂时无法获取状态</span>
      <button type="button" onClick={() => void refresh()}>重试</button>
    </div> : <>
      <p>合作邀请、授权、回传或验收需要你处理时，在「合作机会」中查看。</p>
      {!view.publicKey
        ? <small>本站仅提供页面内提醒。</small>
        : !supported
          ? <small>请在支持通知的安全浏览器中打开。iPhone 请先添加到主屏幕，再从图标启动。</small>
          : <p>开启后，本站保存加密订阅地址并通过浏览器的推送服务发送提醒。锁屏仅显示有待办，退出登录后停止发送。iPhone 请从主屏幕启动。</p>}
      <div className="v55-row">
        {supported && view.publicKey && !active &&
          <button type="button" className="v55-primary" disabled={busy}
            onClick={() => void toggle("subscribe")}>{busy ? "正在连接…" : "开启本机通知"}</button>}
        {view.subscriptionId &&
          <button type="button" disabled={busy}
            onClick={() => void toggle("unsubscribe")}>关闭本次登录的通知</button>}
        {view.subscriptions > (view.subscriptionId ? 1 : 0) &&
          <button type="button" disabled={busy}
            onClick={() => confirmAll ? void toggle("unsubscribe-all") : setConfirmAll(true)}>
            {confirmAll ? "确认关闭所有设备通知" : "关闭所有设备通知"}
          </button>}
        {confirmAll && <button type="button" onClick={() => setConfirmAll(false)}>取消</button>}
      </div>
    </>}
    {error && <p role="alert" className="v55-alert">{error}</p>}
  </details>;
}
