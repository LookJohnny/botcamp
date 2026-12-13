import { ArrowLeft, Send } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { RegionHome, RegionMessage, RegionMessagePage, RegionProject } from "@botcamp/contracts";
import { when } from "./OpportunityKit.js";
import { RegionWork, workStatus } from "./RegionWork.js";
import { regionLabel, type RegionReview } from "./region-connection.js";

export function projectStatus(project: RegionProject) {
  if (project.delivery === "rejected") return "对方未接收";
  if (project.state === "closed") return "已关闭";
  if (project.state === "invited") return !project.isHost ? "待我接受" :
    project.delivery === "pending" ? "等待投递" : "等待接受";
  if (project.proposals.length) return "待看建议";
  return project.work ? workStatus(project.work) : "协作中";
}

function Messages({ messages }: { messages: RegionMessage[] }) {
  const list = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const last = messages.at(-1);
  useEffect(() => {
    const el = list.current;
    if (el && (atEnd.current || last?.from === "me")) el.scrollTop = el.scrollHeight;
  }, [last?.id, last?.from]);
  return <div className="v55-chat" ref={list} role="log" aria-label="项目消息" tabIndex={0}
    onScroll={e => {
      const el = e.currentTarget;
      atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    }}>
    {messages.length === 0 && <p>还没有消息。可以先讨论分工和验收要求。</p>}
    {messages.map(m => <article className="v55-message" key={m.id}>
      <span className="v55-avatar" data-peer={m.from === "peer"}>{m.from === "me" ? "我" : "伙伴"}</span>
      <div>
        <small>{when(m.at)}{m.from === "me" && (m.status === "delivered" ? " · 已送达对方地区" :
          m.status === "pending" ? " · 待投递，连接恢复后自动重试" : " · 对方未接收")}</small>
        <div className="v55-pre">{m.text}</div>
      </div>
    </article>)}
  </div>;
}

export function RegionRoom({ home, project, review, busy, back, message, setMessage, goal, setGoal, setup, loadHistory }: {
  home: RegionHome; project: RegionProject; review: RegionReview; busy: boolean; back: () => void;
  message: string; setMessage: (value: string) => void; goal: string; setGoal: (value: string) => void;
  setup: (() => void) | undefined;
  loadHistory?: (projectId: string, before: string) => Promise<RegionMessagePage>;
}) {
  const { state, title, peerId, delivery, isHost, id: projectId } = project;
  const consentTo = home.peerRegion;
  const close = () => review({ kind: "close", projectId });
  const [page, setPage] = useState<RegionMessagePage | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const before = page ? page.before : project.before;
  const older = async () => {
    if (!before || !loadHistory || reading) return;
    setReading(true);
    setError("");
    try {
      setPage(await loadHistory(projectId, before));
    } catch (e) {
      setError(e instanceof Error ? e.message : "历史消息读取失败，请重试。");
    } finally {
      setReading(false);
    }
  };
  return <>
    <button className="v55-link" onClick={back}><ArrowLeft /> 跨区项目</button>
    <header className="v55-heading">
      <h1><bdi>{title}</bdi></h1><span className="v55-pill">{projectStatus(project)}</span>
    </header>
    <p>{regionLabel[consentTo]}伙伴 · <bdi>{peerId}</bdi></p>
    {delivery === "rejected" &&
      <p className="v55-alert" role="alert">对方未接收，可能已撤下名片或关闭项目。请核对最新状态。</p>}
    {delivery === "pending" &&
      <p role="status" className="v55-soft">操作已在归属区记录，正在等待对方地区接收。连接恢复后会自动重试。</p>}
    {state === "invited" && <section className="v55-panel">
      <h2>{isHost ? "已发起项目邀请" : "邀请你加入双人项目"}</h2>
      <p>{isHost ? "对方接受后即可开始聊天和协作。" : "请先核对邀请人身份。加入项目不会自动授权你的设备。"}</p>
      <div className="v55-row v55-actions">
        {!isHost && <button className="v55-primary" disabled={busy}
          onClick={() => review({ kind: "join", projectId, consentTo })}>接受邀请</button>}
        <button disabled={busy} onClick={close}>{isHost ? "撤回邀请" : "拒绝邀请"}</button>
      </div>
    </section>}
    {state === "closed" && <p className="v55-soft">项目已关闭，无法继续发送消息或授权。</p>}
    {(state === "active" || project.messages.length > 0) && <section className="v55-panel">
      <h2>双人群聊</h2>
      {project.before === undefined && project.messages.length >= 200 && <small>仅显示最近 200 条消息。</small>}
      {page && <small>历史消息 · 投递状态以本次读取为准</small>}
      {(page || (before && loadHistory)) && <div className="v55-row v55-actions">
        {before && <button disabled={reading} onClick={older}>{reading ? "正在读取…" : "查看更早消息"}</button>}
        {page && <button disabled={reading} onClick={() => { setPage(null); setError(""); }}>返回最新消息</button>}
      </div>}
      {error && <p className="v55-alert" role="alert">{error}</p>}
      <Messages key={page?.messages[0]?.id ?? "latest"} messages={page?.messages ?? project.messages} />
      {state === "active" && !page && <div className="v55-composer">
        <label>发给{regionLabel[consentTo]}伙伴
          <textarea rows={2} maxLength={4000} value={message} onChange={e => setMessage(e.target.value)}
            disabled={busy} placeholder="发送前会显示完整内容供你确认" /></label>
        <div className="v55-between">
          <small>仅发送你确认过的文字。请勿填写私密信息。</small>
          <button className="v55-primary" disabled={busy || !message.trim()}
            onClick={() => review({ kind: "message", consentTo, projectId, text: message.trim() })}>
            <Send /> 预览消息</button>
        </div>
      </div>}
    </section>}
    {(state === "active" || project.work) && <RegionWork project={project} home={home}
      setup={setup} busy={busy} goal={goal} setGoal={setGoal} review={review} />}
    {state === "active" && <button disabled={busy} onClick={close}>关闭双人项目</button>}
  </>;
}
