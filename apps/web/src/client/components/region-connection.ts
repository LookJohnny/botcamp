import { useCallback, useEffect, useRef, useState } from "react";
import type { RegistrationMode, RegionAction, RegionCode, RegionHome } from "@botcamp/contracts";
import { ApiHttpError, getStoredApiBaseUrl, getStoredSessionToken, regionApi } from "../api.js";
import { readRegionFeed, regionPollDelay, RegionSessionChanged, watchRegionChanges, type RegionFeed } from "./region-sync.js";

export const regionLabel = { cn: "中国大陆", us: "美国" } as const;

export function useRegionInfo(enabled: boolean) {
  const [region, setRegion] = useState<RegionHome["region"] | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "unavailable">("loading");
  const [admission, setAdmission] = useState<RegistrationMode | null>(null);
  const [revision, setRevision] = useState(0);
  const refresh = () => {
    setStatus("loading");
    setRevision(r => r + 1);
  };
  useEffect(() => {
    if (!enabled) {
      setRegion(null);
      setAdmission(null);
      setStatus("loading");
      return;
    }
    let sequence = 0;
    const read = async () => {
      const request = ++sequence;
      setStatus("loading");
      try {
        const info = await regionApi.info();
        if (request !== sequence) return;
        // Only an explicit null identifies a nonregional site. A partial
        // response must not enable registration during a policy change.
        const standalone = info.region === null && info.admission === undefined;
        const regional = (info.region === "cn" || info.region === "us") &&
          (info.admission === "closed" || info.admission === "invite" || info.admission === "open");
        if (!standalone && !regional) {
          setStatus("unavailable");
          return;
        }
        setAdmission(info.admission ?? null);
        setRegion(info.region);
        setStatus("ready");
      } catch {
        if (request === sequence) setStatus("unavailable");
      }
    };
    void read();
    window.addEventListener("online", read);
    return () => {
      ++sequence;
      window.removeEventListener("online", read);
    };
  }, [enabled, revision]);
  return { region, status, admission, refresh };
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
  const feed = useRef<RegionFeed | undefined>(undefined);
  const reschedule = useRef<(() => void) | undefined>(undefined);
  const accept = useCallback((data: RegionFeed) => {
    const home = data.home.cards.length ? {...data.home, cards: []} : data.home;
    feed.current = {...data, home};
    setHome(home);
    setWarning("");
  }, []);
  const revoke = useCallback((error: unknown) => {
    if (!session() || error instanceof RegionSessionChanged ||
        (error instanceof ApiHttpError && (error.status === 401 || error.status === 403))) {
      ++sequence.current;
      feed.current = undefined;
      setHome(null);
      setWarning(error instanceof Error && session() ? error.message : "当前登录已失效，请重新登录。");
      return true;
    }
    return false;
  }, [session]);

  useEffect(() => {
    if (!active) return;
    let loading = false;
    let disposed = false;
    let pending = false;
    let idle = 0;
    let timer: number | undefined;
    const schedule = (failed = false) => {
      window.clearTimeout(timer);
      if (!disposed && !document.hidden) {
        const urgent = pending && !loading && !sending.current;
        timer = window.setTimeout(read, urgent ? 0 : regionPollDelay(idle, failed ? undefined : feed.current?.home));
      }
    };
    const read = async () => {
      if (disposed || loading || document.hidden) return;
      if (sending.current) return schedule();
      pending = false;
      const seq = ++sequence.current;
      loading = true;
      let failed = false;
      try {
        const next = await readRegionFeed(region, session, feed.current);
        if (sequence.current === seq) {
          idle = next.home === feed.current?.home || next.cursor === null ? idle + 1 : 0;
          accept(next);
        }
      } catch (error) {
        if (sequence.current === seq) {
          failed = true;
          idle++;
          if (!revoke(error)) setWarning(error instanceof Error ? error.message : "无法读取跨区项目。");
        }
      } finally {
        loading = false;
        schedule(failed);
      }
    };
    const wake = () => {
      idle = 0;
      window.clearTimeout(timer);
      // Coalesce notifications received while a request is in flight into
      // one follow-up GET, including notifications during an owner command.
      if (loading || sending.current) {
        pending = true;
        return;
      }
      void read();
    };
    reschedule.current = () => {
      idle = 0;
      schedule();
    };
    const stopWatching = watchRegionChanges(wake);
    wake();
    window.addEventListener("online", wake);
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      ++sequence.current;
      disposed = true;
      stopWatching();
      reschedule.current = undefined;
      window.clearTimeout(timer);
      window.removeEventListener("online", wake);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [active, refresh, region, accept, revoke, session]);

  const submit = async (action: RegionAction) => {
    const previous = feed.current;
    if (sending.current || !active || !previous || previous.home !== home) return;
    sending.current = true;
    ++sequence.current;
    setBusy(true);
    try {
      const next = await readRegionFeed(region, session, previous, action);
      if (feed.current !== previous) return;
      accept(next);
      return next.home;
    } catch (error) {
      if (!revoke(error)) throw error;
    } finally {
      sending.current = false;
      setBusy(false);
      reschedule.current?.();
    }
  };
  const loadHistory = async (projectId: string, before: string) => {
    try {
      if (!active || !session() || !home || !feed.current?.home.projects.some(p => p.id === projectId)) {
        throw new RegionSessionChanged();
      }
      const page = await regionApi.messages(projectId, before);
      if (!session() || page.region !== region || page.globalId !== home.globalId ||
          page.projectId !== projectId || feed.current?.home.globalId !== home.globalId) {
        throw new RegionSessionChanged();
      }
      return page;
    } catch (error) {
      revoke(error);
      throw error;
    }
  };
  return { home: session() ? home : null, warning, busy, submit, loadHistory };
}
