import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, ChevronRight, Compass, Globe2, LockKeyhole, MessagesSquare, Plus, RefreshCw, Users, UsersRound } from "lucide-react";
import type { PersonalMemory, V55Action, V55Home, V55Intent, V55Opportunity } from "@botcamp/contracts";
import { ApiHttpError, v55Api } from "../api.js";
import type { ActorView, CircleSummaryView } from "../types.js";
import { ConfirmSheet, Sheet, modes, when } from "./OpportunityKit.js";
import { audiences, circleAudiences, circleLabel, draftGoal, IntentEditor, publishedGoalId } from "./OpportunityIntent.js";
import { BotRankWorkspace } from "./BotRankEntry.js";
import { GoalStarter, InviteEditor, OpportunityFeed } from "./OpportunityFeed.js";
import { NoteEditor, People } from "./OpportunityPeople.js";
import { needsMe, ProjectRoom, requestLabel } from "./OpportunityProject.js";
import { useRegionInfo } from "./region-connection.js";
import { RegionWorkspace } from "./RegionWorkspace.js";
import { accessShelf, emptyShelf, findReminder, shelfScope, type LocalGoal, type ShelfChange } from "./opportunity-memory.js";
import "../styles/v55-opportunities.css";
import "../styles/opportunity-circles.css";

const PersonalAgentPanel = lazy(() => import("./PersonalAgentPanel.js"));

export interface OpportunityHomeProps {
  incomingShare?: { id: number; text: string } | null | undefined;
  onShareConsumed?: () => void;
  me: ActorView | null;
  apiBaseUrl: string;
  joinedCircles?: readonly CircleSummaryView[];
  circleId?: string | null;
  onSelectCircle?: (id: string | null, opportunityId?: string) => void;
  onOpenCircleHub?: (id: string | null, create: boolean) => void;
  onOpenCirclePosts?: (id: string) => void;
  initialOpportunityId?: string | null;
  onOpenPlaza: () => void;
  onOpenSetup?: () => void;
  onOpenAccountSwitch?: () => void;
  onNotifyToast?: (message: string) => void;
  initialProjectId?: string | null;
}

type View = "profile" | "rank" | "home" | "work" | "people" | "goals" | "region";
type Popup =
  | { kind: "edit"; goal: LocalGoal; prior?: V55Intent }
  | { kind: "remove"; id: string }
  | { kind: "delete"; id: string }
  | { kind: "note"; alias: string; peerKey: string }
  | { kind: "invite"; id: string; peerKey: string }
  | { kind: "feedback"; id: string };

const tabs = [
  { id: "home", label: "合作机会", icon: Compass },
  { id: "work", label: "邀请与项目", icon: MessagesSquare },
  { id: "people", label: "关系记忆", icon: Users },
] as const;

export function OpportunityHome(props: OpportunityHomeProps) {
  if (!props.me) return <main className="bc-stage v55-home"><p className="v55-empty">请先登录查看合作机会。</p></main>;
  const scope = shelfScope(props.apiBaseUrl, props.me.actor_id);
  const viewKey = JSON.stringify([scope, props.circleId, props.initialProjectId, props.initialOpportunityId]);
  return <Home {...props} key={viewKey} scope={scope} name={props.me.display_name} />;
}

class CircleScopeError extends Error {}

function invalidScope(error: unknown) {
  return error instanceof CircleScopeError ||
    (error instanceof ApiHttpError && [401, 403, 404].includes(error.status));
}

// Never present an unscoped response as a circle result, including from an older server.
function verifyCircle(home: V55Home, circleId: string | undefined) {
  const { discovery } = home;
  if (discovery.circleId !== circleId || discovery.intents.some(i => i.circleId !== circleId ||
      (i.sharing.audience === "circle" && (!circleId || i.sharing.target !== circleId)))
    || discovery.opportunities.some(o => o.circleId !== circleId)
    || discovery.publicIntents.some(i => i.circleId !== circleId)
    || (circleId && home.projects.some(p => p.circleId !== circleId))) {
    throw new CircleScopeError("服务端未确认当前圈子，已停止显示和发布。请刷新后再试。");
  }
  return home;
}

function Home({ scope, name, incomingShare, onShareConsumed, onOpenPlaza, onOpenSetup, onOpenAccountSwitch, joinedCircles = [], onNotifyToast, initialProjectId,
  circleId: selectedCircle, onSelectCircle, onOpenCircleHub, onOpenCirclePosts, initialOpportunityId }:
  OpportunityHomeProps & { scope: string; name: string }) {
  const circleId = selectedCircle ?? undefined;
  const circle = circleId ? joinedCircles.find(c => c.circle_id === circleId) : undefined;
  const [view, setView] = useState<View>(initialProjectId ? "work" : "home");
  const regionActive = view === "region";
  const rankActive = view === "rank";
  const profileActive = view === "profile";
  // Account and circle changes remount Home. Never persist a received share or use
  // it to replace a member's existing goal, even when returning from a draft.
  const [received, setReceived] = useState<{ id: number; text: string }>();
  const [memory, setMemory] = useState<PersonalMemory>();
  const handled = useRef<number>(undefined);
  useEffect(() => {
    if (!incomingShare || incomingShare.id === handled.current) return;
    handled.current = incomingShare.id;
    setReceived(incomingShare);
    setMemory(undefined);
    setPopup(null);
    setView("profile");
    onShareConsumed?.();
  }, [incomingShare, onShareConsumed]);
  const { region } = useRegionInfo(true);
  const [regionRefresh, setRegionRefresh] = useState(0);
  const [popup, setPopup] = useState<Popup | null>(null);
  const [idea, setIdea] = useState("");
  const [selected, setSelected] = useState(initialOpportunityId ?? "");
  const [room, setRoom] = useState(initialProjectId ?? "");
  const [data, setData] = useState<V55Home | null>(null);
  const [loadedCursor, setLoadedCursor] = useState<string>();
  const [pages, setPages] = useState<string[]>([]);
  const [privateShelf, setShelf] = useState(emptyShelf);
  const shelf = { ...privateShelf, goals: privateShelf.goals.filter(g => g.circleId === circleId) };
  const [diskError, setDiskError] = useState("");
  const [error, setError] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const requests = useRef(0);
  const diskRequests = useRef(0);
  const forgotten = useRef(shelf.forgotten);
  const channel = useRef<BroadcastChannel | null>(null);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      ++diskRequests.current;
    };
  }, []);
  const cursor = pages.at(-1);
  const project = data?.projects.find((p) => p.id === room);
  const pendingProjects = data?.projects.filter(needsMe) ?? [];
  const discovery = data?.discovery;
  const current = popup && (popup.kind === "invite" || popup.kind === "feedback")
    ? discovery?.opportunities.find((op) => op.opportunityId === popup.id) : undefined;
  const loadPrivate = useCallback(async (change?: ShelfChange) => {
    const sequence = ++diskRequests.current;
    try {
      const { shelf: next, notesChanged } = await accessShelf(scope, change);
      if (sequence === diskRequests.current) {
        const previous = forgotten.current;
        forgotten.current = next.forgotten;
        // Discard open drafts on forget, while allowing a later explicit re-enrolment.
        setPopup((active) => active && (active.kind === "note" || active.kind === "invite")
          && next.forgotten.includes(active.peerKey) && !previous.includes(active.peerKey) ? null : active);
        setShelf(next);
        setDiskError("");
      }
      if (change && (change.kind !== "history" || notesChanged)) channel.current?.postMessage("changed");
      return active.current;
    } catch {
      setDiskError("本机存储不可用，草稿与私人记录无法保存。请检查应用的存储权限。");
      return false;
    }
  }, [scope]);
  useEffect(() => {
    void loadPrivate();
    if (typeof BroadcastChannel === "undefined") return;
    const ch = new BroadcastChannel("v55-shelf:" + scope);
    channel.current = ch;
    ch.onmessage = () => { void loadPrivate(); };
    return () => { ch.close(); channel.current = null; };
  }, [loadPrivate, scope]);
  useEffect(() => {
    if (shelf.enabled && data?.projects.length) void loadPrivate({ kind: "history", projects: data.projects });
  }, [data, shelf.enabled, loadPrivate]);

  const refresh = useCallback(async (manual = false) => {
    if (pending.current) return;
    const seq = ++requests.current;
    if (manual) setLoading(true);
    try {
      const next = verifyCircle(await (circleId ? v55Api.home(cursor, circleId) : v55Api.home(cursor)), circleId);
      if (requests.current === seq) {
        setData(next);
        setLoadedCursor(cursor);
        setConnectionError("");
        if (manual) setError("");
      }
    } catch (err) {
      if (requests.current === seq) {
        if (invalidScope(err)) {
          setData(null);
          setPopup(null);
        }
        setConnectionError(err instanceof Error ? err.message : "暂时无法读取合作机会。");
      }
    } finally {
      if (requests.current === seq) setLoading(false);
    }
  }, [cursor, circleId]);
  useEffect(() => {
    if (regionActive || rankActive || profileActive) return;
    void refresh();
    const poll = () => { if (!document.hidden) void refresh(); };
    const timer = window.setInterval(poll, room ? 3500 : 15000);
    window.addEventListener("focus", poll);
    document.addEventListener("visibilitychange", poll);
    return () => {
      ++requests.current;
      window.clearInterval(timer);
      window.removeEventListener("focus", poll);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [refresh, room, regionActive, rankActive, profileActive]);
  const act = async (action: V55Action) => {
    if (pending.current) return null;
    if (circleId && (!circle || data?.discovery.circleId !== circleId)) {
      setError("请先确认当前圈子和成员资格。");
      return null;
    }
    pending.current = true;
    ++requests.current;
    setError(""); setBusy(true); setLoading(false);
    try {
      const next = verifyCircle(await (circleId ? v55Api.act(action, circleId) : v55Api.act(action)), circleId);
      if (!active.current) return null;
      setPages([]); setLoadedCursor(undefined); setData(next); setConnectionError("");
      return next;
    } catch (err) {
      if (circleId && invalidScope(err)) {
        setData(null);
        setPopup(null);
      }
      setError(err instanceof Error ? err.message : "未能完成操作，请刷新后重试。");
      return null;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const close = () => { setPopup(null); setError(""); };
  const open = (next: Popup) => { setError(""); setPopup(next); };
  const edit = (goal: LocalGoal, prior?: V55Intent) => {
    const local = shelf.goals.find((i) => i.id === goal.id);
    const previous = prior ?? discovery?.intents.find((i) => i.intentId === goal.id);
    const scopedGoal = { ...goal, ...(circleId ? { circleId } : {}), ...(local ? { original: local.original } : {}) };
    open({ kind: "edit", goal: scopedGoal, ...(previous ? { prior: previous } : {}) });
  };
  const note = (alias: string, peerKey: string) => open({ kind: "note", alias, peerKey });
  const top = () => scroller.current?.scrollTo({ top: 0 });
  const navigate = (next: View, id = "") => {
    close(); setView(next); setRoom(id); top();
  };
  const openProject = (id: string) => navigate("work", id);
  const feedback = async (op: V55Opportunity, code: "direction" | "busy" | "block" | "check") => {
    const next = await act({ kind: "feedback", opportunityId: op.opportunityId, feedback: code });
    if (next) {
      if (code === "block" && shelf.notes.some((n) => n.peerKey === op.peerKey)) {
        void loadPrivate({ kind: "mute", peerKey: op.peerKey, value: true });
      }
      close();
      onNotifyToast?.(code === "check" ? "已更新核对结果" : "已更新推荐偏好");
    }
  };
  const errorText = error || connectionError || diskError;
  if (profileActive) return <Suspense fallback={<main className="bc-stage v55-home"><p className="v55-empty">正在打开档案…</p></main>}>
    <PersonalAgentPanel key={received?.id ?? "profile"} name={name} circleId={circleId} sharedText={received?.text}
      loadedShare={() => setReceived(latest => latest && latest.id === received?.id ? { ...latest, text: "" } : latest)}
      scopeName={circleId ? circle?.managed ? circle.title : null : "圈外机会"}
      back={() => { setReceived(undefined); navigate("home"); }}
      match={item => { setReceived(undefined); setMemory(item); navigate("rank"); }} />
  </Suspense>;
  if (rankActive) return <BotRankWorkspace circleId={circleId} scopeName={circle?.title} initialText={memory ? "" : idea}
    memory={memory} home={data ?? undefined} backLabel={memory ? "AI 档案" : "合作机会"}
    onBack={() => { setMemory(undefined); navigate(memory ? "profile" : "home"); }} />;
  return <main className="bc-stage v55-home" data-testid="opportunity-home">
    <header className="v55-toolbar">
      <nav aria-label="合作广场" className={region ? "bc-region-tabs" : undefined}>
        {tabs.map(({ id, label, icon: Icon }) => <button key={id}
          aria-current={view === id || (view === "goals" && id === "home") ? "page" : undefined}
          onClick={() => navigate(id)}><Icon /> {label}{id === "work" && pendingProjects.length > 0 &&
            <span className="v55-count">{pendingProjects.length}</span>}</button>)}
        {region && <button aria-current={view === "region" ? "page" : undefined}
          onClick={() => navigate("region")}><Globe2 /> 跨区协作</button>}
      </nav>
      <div className="v55-row">
        {onOpenCircleHub && <button type="button" className="v55-circles-link" data-testid="open-circle-hub"
          onClick={() => onOpenCircleHub(null, false)}><UsersRound /> 圈子</button>}
        {onOpenAccountSwitch && <button onClick={onOpenAccountSwitch}>登录其他账号</button>}
        <button aria-label={view === "region" ? "刷新跨区协作" : "刷新合作机会"} title="刷新" className="v55-icon"
          disabled={view !== "region" && (loading || busy)} onClick={() => {
            if (view === "region") setRegionRefresh(n => n + 1);
            else void refresh(true);
          }}><RefreshCw /></button>
        <button onClick={onOpenPlaza}>广场动态 <ArrowRight /></button>
      </div>
    </header>
    <div className="v55-scroll" ref={scroller}>
      <div className="v55-content">
        {onSelectCircle && (view === "home" || view === "goals" || (!!circleId && view === "work")) &&
          <div className="v55-circle-bar">
            <label>
              <span>机会范围</span>
              <select aria-label="切换机会圈子" data-testid="opportunity-circle-select" value={circleId ?? ""}
                disabled={busy} onChange={e => onSelectCircle(e.target.value || null)}>
                <option value="">圈外机会</option>
                {circleId && !circle && <option disabled value={circleId}>圈子暂不可用</option>}
                {joinedCircles.map(c => <option value={c.circle_id} key={c.circle_id}>
                  {circleLabel(c)}
                </option>)}
              </select>
            </label>
            {circle ? <button type="button" className="v55-link" onClick={() => onOpenCirclePosts?.(circle.circle_id)}>
              {circle.managed ? "圈内供需" : "圈内动态"} <ArrowRight /></button>
              : onOpenCircleHub && <button type="button" className="v55-link" onClick={() => onOpenCircleHub(null, false)}>
                发现圈子 <ArrowRight /></button>}
            {onOpenCircleHub && <button type="button" className="v55-link" onClick={() => onOpenCircleHub(null, true)}>
              <Plus /> 创建圈子</button>}
          </div>}
        {view !== "region" && errorText && <p className="v55-alert" role="alert">{errorText}</p>}
        {region && <RegionWorkspace key={region} region={region} active={regionActive}
          refresh={regionRefresh} setup={onOpenSetup} top={top} />}
        {view === "region" && !region && <p className="v55-empty">当前服务器未启用跨区协作。</p>}
        {view === "people" && <People shelf={shelf} write={loadPrivate} error={diskError}
          edit={(person) => note(person.alias, person.peerKey)} openProject={openProject} />}
        {view === "home" && <>
          {pendingProjects.length > 0 && <button className="v55-pending" onClick={() => navigate("work")}>
            <strong>{pendingProjects.length} 件事等你处理</strong>
            <span>{pendingProjects[0]?.title} · {pendingProjects[0] && requestLabel(pendingProjects[0])}</span><ChevronRight />
          </button>}
          {selected && !discovery?.opportunities.some((o) => o.opportunityId === selected) &&
            <p className="v55-soft" role="status">{loadedCursor !== cursor
              ? (connectionError ? "未能查找来源机会，请刷新后重试。" : "正在查找来源机会…")
              : "当前页没有这条机会。它可能已失效、不可见或位于其他页。"}</p>}
          {data ? <OpportunityFeed data={data} shelf={shelf} busy={busy || loadedCursor !== cursor} edit={edit}
            idea={idea} setIdea={setIdea} openProfile={() => navigate("profile")} {...(!circleId || circle?.managed ? { openRank: () => navigate("rank") } : {})} onRankChange={() => void refresh()}
            selected={selected} select={(id) => { setSelected(id); top(); }} write={loadPrivate}
            openProject={openProject} note={note} invite={(op) => open({ kind: "invite", id: op.opportunityId, peerKey: op.peerKey })}
            feedback={(op, code) => code === "check" ? void feedback(op, code) : open({ kind: "feedback", id: op.opportunityId })}
            canGoBack={pages.length > 0} openGoals={() => navigate("goals")}
            paginate={(forward) => {
              const next = discovery?.nextCursor;
              setPages((old) => forward && next ? [...old, next] : old.slice(0, -1));
              setSelected(""); top();
            }} />
            : <>
              <div className="v55-between"><h1>{connectionError ? "可以先在本机起草目标" : "正在读取合作机会…"}</h1>
                <div className="v55-row">
                  <button data-testid="open-personal-agent" onClick={() => navigate("profile")}>AI 档案</button>
                  <button onClick={() => navigate("goals")}>我的目标</button>
                </div></div>
              {connectionError && <GoalStarter idea={idea} setIdea={setIdea} edit={edit} />}
            </>}
        </>}
        {view === "work" && (project && data ? <ProjectRoom key={project.id} project={project} data={data}
          busy={busy} error={error} act={act} back={() => navigate("work")} onOpenSetup={onOpenSetup}
          onSource={() => {
            const id = project.opportunityId;
            if (project.circleId !== circleId && onSelectCircle) {
              onSelectCircle(project.circleId ?? null, id);
              return;
            }
            if (!discovery?.opportunities.some((o) => o.opportunityId === id)) setPages([]);
            setSelected(id);
            navigate("home");
          }}
          onNote={() => note(project.peerName, project.peerKey)} /> : <>
          <h1>邀请与项目</h1>
          {room && data && <p className="v55-alert">该邀请或项目已失效，或你不再有权查看。</p>}
          {!data ? <p className="v55-empty">{connectionError ? "请刷新后再试。" : "读取中…"}</p>
            : data.projects.length ? <div className="v55-panel">{[...data.projects].sort((a, b) => Number(needsMe(b)) - Number(needsMe(a))).map((p) =>
              <button className="v55-list-item" key={p.id} onClick={() => openProject(p.id)}>
                <span><strong>{p.title}</strong><small>{p.peerName} · {when(p.updatedAt)}</small></span>
                <span className="v55-pill" data-tone={needsMe(p) ? "amber" : "green"}>{requestLabel(p)}</span><ChevronRight />
              </button>)}</div> : <div className="v55-empty"><p>还没有邀请。双方接受后会在这里建立私密项目群。</p>
              <button onClick={() => navigate("home")}>看看合作机会</button></div>}
        </>)}
        {view === "goals" && <>
          <div className="v55-between v55-heading"><h1>我的目标</h1>
            <button className="v55-primary" onClick={() => edit(draftGoal())}><Plus /> 新目标</button></div>
          <p>原话和草稿仅在本机。每个目标都可以单独调整分享范围、预聊授权和有效期。</p>
          {shelf.goals.map((goal) => <article key={"local-" + goal.id} className="v55-panel">
            <small><LockKeyhole /> 仅本机 · {discovery?.intents.some((i) => i.intentId === goal.id) ? "此目标的原话与本机草稿" : "草稿"}</small>
            <h3>{goal.goal || goal.original}</h3>
            <div className="v55-row v55-actions">
              <button onClick={() => edit(goal, discovery?.intents.find((i) => i.intentId === goal.id))}>继续编辑</button>
              <button className="v55-link" onClick={() => open({ kind: "delete", id: goal.id })}>删除草稿</button>
            </div>
          </article>)}
          {discovery?.intents.map((i) => <article key={i.intentId} className="v55-panel">
            <small>{i.alias} · {(circleId ? circleAudiences : audiences)[i.sharing.audience]} · 有效至 {when(i.sharing.expiresAt)}</small>
            <h3>{i.goal}</h3>
            <p>{i.modes.map((m) => modes[m]).join("、")} · {i.sharing.prechat ? "已授权规则核对" : "未授权规则核对"}</p>
            {i.sharingNotice && <p>{i.sharingNotice}</p>}
            <div className="v55-row v55-actions">
              <button onClick={() => edit(draftGoal("", i), i)}>编辑与分享设置</button>
              <button className="v55-link" onClick={() => open({ kind: "remove", id: i.intentId })}>撤回分享</button>
            </div>
          </article>)}
          {!shelf.goals.length && !discovery?.intents.length && <p className="v55-empty">还没有保存的目标。先写下你希望解决的事。</p>}
        </>}
      </div>
    </div>
    {popup?.kind === "edit" && <IntentEditor initial={popup.goal} previous={popup.prior} close={close}
      circles={joinedCircles} displayName={name} busy={busy} error={errorText}
      keep={async (goal) => {
        if (await loadPrivate({ kind: "goal", goal })) {
          if (popup.goal.original === idea.trim()) setIdea("");
          navigate("goals"); onNotifyToast?.("已保存到本机");
        }
      }}
      publish={async (intent, draft) => {
        if (intent.circleId !== circleId) return setError("目标所属圈子已更改，请重新确认。");
        const next = await act({ kind: "save", intent });
        if (next) {
          if (popup.goal.original === idea.trim()) setIdea("");
          if (draft.original.trim() || shelf.goals.some((g) => g.id === draft.id)) {
            const id = publishedGoalId(intent, next.discovery.intents) ?? draft.id;
            await loadPrivate({ kind: "goal", goal: { ...draft, id }, replaceId: draft.id });
          }
          if (!active.current) return;
          setSelected(""); navigate("home"); onNotifyToast?.("已更新目标和分享范围");
        }
      }} />}
    {popup?.kind === "note" && <NoteEditor partner={{ alias: popup.alias, peerKey: popup.peerKey }}
      shelf={shelf} write={loadPrivate} close={close} error={diskError} />}
    {popup?.kind === "delete" && <ConfirmSheet title="删除这份本机草稿？" close={close} label="删除草稿"
      busy={busy} error={diskError} confirm={() => {
        void loadPrivate({ kind: "deleteGoal", id: popup.id, ...(circleId ? { circleId } : {}) }).then((saved) => { if (saved) close(); });
      }}>将删除这份草稿和原话。此前发布的目标需另行撤回。</ConfirmSheet>}
    {popup?.kind === "remove" && <ConfirmSheet title="撤回分享？" close={close} label="确认撤回"
      busy={busy} error={error} confirm={() => {
        void act({ kind: "remove", intentId: popup.id }).then((next) => { if (next) close(); });
      }}>该目标将停止用于匹配和核对，待接受邀请失效。对方已保存的副本无法收回，已有项目的执行授权需单独管理。</ConfirmSheet>}
    {popup?.kind === "invite" && current?.status === "verified" && <InviteEditor opportunity={current}
      intent={discovery?.intents.find((i) => i.intentId === current.intentId)} close={close} name={name}
      busy={busy} error={error} submit={async (text) => {
        const next = await act({ kind: "invite", opportunityId: current.opportunityId, text });
        if (next) {
          if (findReminder(shelf, [current])) {
            void loadPrivate({ kind: "seen", peerKey: current.peerKey, opportunityId: current.opportunityId });
          }
          openProject(next.projects.find((p) => p.opportunityId === current.opportunityId)?.id ?? "");
        }
      }} />}
    {popup?.kind === "feedback" && current && <Sheet title="调整推荐" close={close} busy={busy} error={error}>
      <div className="v55-form">
        <p>{current.title} · {current.peer.alias}</p>
        {circleId && <p>跳过和暂停仅在当前圈子生效。停止推荐这位伙伴会同时影响其他圈子和圈外机会。</p>}
        <button disabled={busy} onClick={() => void feedback(current, "direction")}>方向不对，跳过与这位伙伴的这种合作</button>
        <button disabled={busy} onClick={() => void feedback(current, "busy")}>这次没空，暂停推荐这位伙伴 7 天</button>
        <button disabled={busy} onClick={() => void feedback(current, "block")}>别再推荐这位伙伴{circleId && "（所有圈子）"}</button>
      </div>
    </Sheet>}
    {((popup?.kind === "invite" && current?.status !== "verified") || (popup?.kind === "feedback" && !current))
      && <Sheet title="机会已更新" close={close}><p>这次机会已失效或需要重新核对，请返回查看最新记录。</p></Sheet>}
  </main>;
}
