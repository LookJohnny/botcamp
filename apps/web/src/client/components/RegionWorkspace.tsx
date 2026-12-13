import { useEffect, useRef, useState } from "react";
import { ChevronRight, Globe2, LockKeyhole } from "lucide-react";
import type { RegionAction, RegionCard, RegionCode, RegionHome } from "@botcamp/contracts";
import { ApiConnectionError } from "../api.js";
import { RegionDirectory, RegionProfile } from "./RegionDirectory.js";
import { RegionReviewSheet } from "./RegionReviewSheet.js";
import { RegionRoom, projectStatus } from "./RegionRoom.js";
import {
  prepareRegionAction, regionLabel, rememberAttempt, useRegionHome, type RegionReview,
} from "./region-connection.js";

interface RegionWorkspaceProps {
  region: RegionCode;
  refresh: number;
  active: boolean;
  setup: (() => void) | undefined;
  top: () => void;
}

export function RegionWorkspace(props: RegionWorkspaceProps) {
  const { region, refresh, active } = props;
  const { home, warning, busy, submit, loadHistory } = useRegionHome(region, active, refresh);
  return <div hidden={!active}>
    {warning && <p className="v55-alert" role="alert">{warning} 正在尝试重新同步。</p>}
    {home ? <Workspace key={home.globalId} {...props} home={home} busy={busy} submit={submit} loadHistory={loadHistory} /> :
      !warning && <p role="status">正在读取{regionLabel[region]}的项目…</p>}
  </div>;
}

function Workspace({ home, active, busy, submit, loadHistory, top, setup }: RegionWorkspaceProps & {
  home: RegionHome; busy: boolean; submit: (action: RegionAction) => Promise<RegionHome | undefined>;
  loadHistory: ReturnType<typeof useRegionHome>["loadHistory"];
}) {
  const [room, setRoom] = useState("");
  const [cards, setCards] = useState<RegionCard[] | null>(null);
  const [pending, setPending] = useState<RegionAction | null>(null);
  const [error, setError] = useState("");
  const [messages, setMessages] = useState<Record<string, string>>({});
  const [goals, setGoals] = useState<Record<string, string>>({});
  const attempts = useRef(new Map<string, string>());
  const project = home.projects.find(p => p.id === room);

  useEffect(() => {
    if (!active) {
      setPending(null);
      setCards(null);
      return;
    }
    if (!cards) return;
    const timeout = window.setTimeout(() => setCards(null), 120000);
    return () => window.clearTimeout(timeout);
  }, [cards, active]);

  const viewProject = (id: string) => {
    setRoom(id);
    setCards(null);
    top();
  };
  const review: RegionReview = draft => {
    setError("");
    setPending(prepareRegionAction(draft, attempts.current));
  };
  const confirm = async (action: RegionAction) => {
    setError("");
    rememberAttempt(action, attempts.current, false);
    try {
      const next = await submit(action);
      if (!next) return;
      rememberAttempt(action, attempts.current, true);
      setPending(null);
      if (action.kind === "search") setCards(next.cards);
      if (action.kind === "message") setMessages(drafts => ({ ...drafts, [action.projectId]: "" }));
      if (action.kind === "propose") setGoals(drafts => ({ ...drafts, [action.projectId]: "" }));
      if (action.kind === "invite") {
        const invitation = next.projects.find(p => p.peerId === action.peerId && p.title === action.title &&
          p.isHost && !home.projects.some(old => old.id === p.id));
        viewProject(invitation?.id ?? "");
      }
    } catch (e) {
      setError(e instanceof ApiConnectionError && "requestId" in action
        ? "未收到确认。请检查网络后再次确认，将沿用同一请求避免重复投递。"
        : e instanceof Error ? e.message : "提交失败，请稍后重试。");
    }
  };

  return <>
    {project ? <RegionRoom key={room} home={home} project={project} busy={busy} setup={setup} loadHistory={loadHistory}
      back={() => viewProject("")} review={review}
      message={messages[room] ?? ""} setMessage={value => setMessages(drafts => ({ ...drafts, [room]: value }))}
      goal={goals[room] ?? ""} setGoal={value => setGoals(drafts => ({ ...drafts, [room]: value }))} /> : <>
      <header className="v55-heading">
        <h1>跨区协作</h1>
        <span className="v55-pill"><Globe2 /> {regionLabel[home.region]} · {regionLabel[home.peerRegion]}</span>
      </header>
      <p><LockKeyhole /> 账号固定归属{regionLabel[home.region]}。向其他地区发送内容前，你会看到接收方和发送范围。</p>
      <p>我的全球 ID · <bdi>{home.globalId}</bdi></p>
      {room && <p className="v55-alert">无法查看这个项目，请检查账号和权限。</p>}
      {home.projects.length > 0 && <section className="v55-panel">
        <h2>跨区邀请与项目</h2>
        {home.projects.map(p => <button className="v55-list-item" key={p.id} onClick={() => viewProject(p.id)}>
          <span><strong><bdi>{p.title}</bdi></strong><small><bdi>{p.peerId}</bdi></small></span>
          <span className="v55-pill">{projectStatus(p)}</span>
          <ChevronRight />
        </button>)}
      </section>}
      <div className="v55-grid bc-region-directory">
        <RegionDirectory home={home} review={review} busy={busy} cards={cards} clear={() => setCards(null)} />
        <RegionProfile key={JSON.stringify(home.profile)} home={home} review={review} busy={busy} />
      </div>
    </>}
    {pending && active && <RegionReviewSheet action={pending} home={home} busy={busy} error={error}
      close={() => setPending(null)} confirm={() => void confirm(pending)} />}
  </>;
}
