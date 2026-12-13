import { useCallback, useEffect, useRef, useState } from "react";
import type { RegionAction, RegionCode, RegionHome } from "@botcamp/contracts";
import { ApiHttpError, getStoredApiBaseUrl, getStoredSessionToken, regionApi } from "../api.js";

export const regionLabel = { cn: "中国大陆", us: "美国" } as const;

export function useRegionInfo(enabled: boolean) {
  const [region, setRegion] = useState<RegionHome["region"] | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    setRegion(null);
    setUnavailable(false);
    if (!enabled) return;
    let current = true;
    const read = async () => {
      try {
        const info = await regionApi.info();
        if (!current) return;
        setRegion(info.region === "cn" || info.region === "us" ? info.region : null);
        setUnavailable(false);
      } catch (error) {
        if (current && !(error instanceof ApiHttpError && error.status === 404)) setUnavailable(true);
      }
    };
    void read();
    window.addEventListener("online", read);
    return () => {
      current = false;
      window.removeEventListener("online", read);
    };
  }, [enabled]);
  return { region, unavailable };
}

type Preview<T> = T extends { requestId: string } ? Omit<T, "requestId"> : T;
export type RegionReview = (action: Preview<RegionAction>) => void;

/** Only keep in-flight idempotency keys in this session, never draft text in browser storage. */
export function prepareRegionAction(action: Preview<RegionAction>, attempts: ReadonlyMap<string, string>): RegionAction {
  if (action.kind !== "invite" && action.kind !== "message") return action;
  const requestId = attempts.get(JSON.stringify(action)) ??
    (crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join("-"));
  return { ...action, requestId };
}

export function rememberAttempt(action: RegionAction, attempts: Map<string, string>, completed: boolean) {
  if (!("requestId" in action)) return;
  const { requestId, ...payload } = action;
  const key = JSON.stringify(payload);
  if (completed) attempts.delete(key);
  else attempts.set(key, requestId);
}

function changedSession() {
  return new Error("账号或归属区已变化，请重新进入跨区协作。");
}

/** A background read may never overwrite a newer command or switch its recipient. */
export function useRegionHome(region: RegionCode, active: boolean, refresh: number) {
  const [home, setHome] = useState<RegionHome | null>(null);
  const [warning, setWarning] = useState("");
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const sending = useRef(false);
  const [session] = useState(() => {
    const token = getStoredSessionToken();
    const server = getStoredApiBaseUrl();
    return () => token === getStoredSessionToken() && server === getStoredApiBaseUrl();
  });
  const owner = useRef("");
  const accept = useCallback((data: RegionHome) => {
    if (!session() || data.region !== region || !data.globalId ||
      (owner.current && owner.current !== data.globalId)) {
      setHome(null);
      setWarning(changedSession().message);
      throw changedSession();
    }
    owner.current = data.globalId;
    setHome(data);
    setWarning("");
  }, [region, session]);
  const revoke = useCallback((error: unknown) => {
    if (!session() || (error instanceof ApiHttpError && error.status === 401)) {
      setHome(null);
      setWarning("当前登录已失效，请重新登录。");
      return true;
    }
    return false;
  }, [session]);

  useEffect(() => {
    if (!active) return;
    let loading = false;
    const read = async () => {
      if (sending.current || loading || document.hidden) return;
      const seq = ++sequence.current;
      loading = true;
      try {
        if (!session()) throw changedSession();
        const data = await regionApi.home();
        if (sequence.current === seq) accept(data);
      } catch (error) {
        if (sequence.current === seq && !revoke(error)) {
          if (error instanceof ApiHttpError && error.status === 403) setHome(null);
          setWarning(error instanceof Error ? error.message : "无法读取跨区项目。");
        }
      } finally {
        loading = false;
      }
    };
    void read();
    const timer = window.setInterval(read, 4000);
    window.addEventListener("online", read);
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", read);
    return () => {
      ++sequence.current;
      window.clearInterval(timer);
      window.removeEventListener("online", read);
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, [active, refresh, accept, revoke, session]);

  const submit = async (action: RegionAction) => {
    if (sending.current || !active || !home) return;
    sending.current = true;
    ++sequence.current;
    setBusy(true);
    try {
      if (!session()) throw changedSession();
      const data = await regionApi.act(action);
      accept(data);
      return data;
    } catch (error) {
      if (!revoke(error)) throw error;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  return { home, warning, busy, submit };
}
