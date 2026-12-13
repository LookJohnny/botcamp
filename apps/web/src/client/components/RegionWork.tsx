import { useState } from "react";
import { Check, Download, Eye, FileText, Send } from "lucide-react";
import type { RegionHome, RegionProject, RegionWorkView } from "@botcamp/contracts";
import { requestMarkdownDownload, when } from "./OpportunityKit.js";
import { regionLabel, type RegionReview } from "./region-connection.js";

const progress: Record<RegionWorkView["phase"], string> = {
  proposal: "等待双方授权", running: "等待本机助手", preview: "待本人核对",
  waiting: "等待伙伴共享", review: "双方验收", delivered: "已交付", stopped: "已停止",
};

export function workStatus(work: RegionWorkView) {
  if (work.phase === "proposal") return work.myGranted ? "等伙伴授权" : "待我授权";
  if (work.phase === "review" && work.myApproved) return "等伙伴验收";
  return progress[work.phase];
}

export function JointFile({ work, allowApproval, approve }: {
  work: RegionWorkView; allowApproval: boolean; approve: (hash: string) => void;
}) {
  const [result, setResult] = useState<"failed" | "started" | null>(null);
  const file = work.artifact;
  if (!file?.text.trim() || !file.hash || !work.myShared || !work.peerShared) return null;
  const complete = work.phase === "delivered" && work.myApproved && work.peerApproved;
  const download = () => {
    try {
      requestMarkdownDownload("跨区共同成果-第" + String(work.round) + "轮.md", file.text);
      setResult("started");
    } catch {
      setResult("failed");
    }
  };
  return <section className="v55-section">
    <h3><FileText /> 共同成果 · 第 {work.round} 轮</h3>
    <div className="v55-report">{file.text}</div>
    <small>版本校验值 {file.hash}</small>
    <div className="v55-row v55-actions">
      <span className="v55-pill">{work.myApproved ? "我已验收" : "待我验收"}</span>
      <span className="v55-pill">{work.peerApproved ? "伙伴已验收" : "待伙伴验收"}</span>
    </div>
    {complete ? <div className="v55-actions">
      <button className="v55-primary" onClick={download}><Download /> 下载共同成果</button>
      {result === "failed" && <p role="alert">下载未能发起。请检查下载权限后重试。</p>}
      {result === "started" && <p role="status">已发起下载，请确认文件已保存。</p>}
    </div> : work.phase === "review" && !work.myApproved &&
      <button className="v55-primary v55-actions" disabled={!allowApproval} onClick={() => approve(file.hash)}>
        <Check /> 验收这一版
      </button>}
  </section>;
}

function DeviceForm({ home, busy, select, setup }: {
  home: RegionHome; busy: boolean; select: (bot: string, device: string) => void;
  setup: (() => void) | undefined;
}) {
  const [device, setDevice] = useState("");
  const [bot, setBot] = useState("");
  const selected = home.devices.find(d => d.device_id === device);
  const ready = selected && home.bots.some(b => b.actor_id === bot);
  return <div className="v55-form">
    <div className="v55-grid">
      <label>我的设备<select value={device} onChange={e => setDevice(e.target.value)} disabled={busy}>
        <option value="">选择已配对设备</option>
        {home.devices.map(d => <option key={d.device_id} value={d.device_id}>
          {d.device_label}{d.online === false ? "（离线等待）" : ""}
        </option>)}
      </select></label>
      <label>我的助手<select value={bot} onChange={e => setBot(e.target.value)} disabled={busy}>
        <option value="">选择本地助手</option>
        {home.bots.map(b => <option key={b.actor_id} value={b.actor_id}>{b.display_name} · @{b.handle}</option>)}
      </select></label>
    </div>
    <p>仅使用所选设备上已配置的本机文本模型。双方授权后各自起草，先由本人预览，草稿不会自动发送给伙伴。</p>
    {selected?.online === false && <p role="status">设备当前离线。授权后请在有效期内启动这台设备上的 Runner。</p>}
    {(!home.bots.length || !home.devices.length) && <div className="v55-soft">
      <p>请先创建本地受控助手，配对并启动自己的 Runner，保持设备在线。</p>
      {setup && <button className="v55-link" onClick={setup}>打开助手设置</button>}
    </div>}
    <button disabled={!ready || busy} onClick={() => select(bot, device)} className="v55-primary">授权我的设备</button>
  </div>;
}

export function RegionWork({ project, home, busy, review, goal, setGoal, setup }: {
  project: RegionProject; home: RegionHome; busy: boolean; review: RegionReview;
  goal: string; setGoal: (goal: string) => void; setup: (() => void) | undefined;
}) {
  const { work, proposals, isHost, id: projectId } = project;
  const rest = !work || work.phase === "stopped" || work.phase === "delivered";
  const scope = { projectId, round: work?.round ?? 0, consentTo: home.peerRegion };
  const active = project.state === "active";
  const propose = active && rest && isHost;
  return <section className="v55-panel">
    <header className="v55-between"><h2>双助手协作</h2>
      {work && <span className="v55-pill">第 {work.round} 轮 · {workStatus(work)}</span>}
    </header>
    {work && <>
      <p className="v55-quote v55-pre">{work.goal}</p>
      {work.reason && <p className="v55-hint">{work.reason}</p>}
      {active && !rest && <>
        {work.phase !== "review" && <p>我{work.myGranted ? "已授权" : "待授权"} · 伙伴{work.peerGranted ? "已授权" : "待授权"}
          {work.expiresAt ? " · 有效至 " + when(work.expiresAt) : ""}</p>}
        {work.phase === "proposal" && !work.myGranted &&
          <DeviceForm key={work.round} home={home} busy={busy} setup={setup}
            select={(botId, deviceId) => review({ ...scope, kind: "grant", botId, deviceId })} />}
        {work.phase === "running" && <p>请让本人设备保持在线，收到本地结果后将自动显示。</p>}
        {work.phase === "preview" && work.draft && <div className="v55-section">
          <h3><Eye /> 本人草稿 · 尚未共享</h3>
          <p>请对照上方目标，逐项核对谁做什么、数字和限定条件是否对应。如有偏差，请停止本轮，由发起方重新提案。</p>
          <div className="v55-report">{work.draft.text}</div>
          <button className="v55-primary" disabled={busy || !work.draft.text.trim()}
            onClick={() => work.draft && review({ ...scope, kind: "share", hash: work.draft.hash })}>
            预览发送给{regionLabel[home.peerRegion]}伙伴的内容
          </button>
        </div>}
        {work.myShared && !work.peerShared && <p>你的稿件已提交共享。待双方都共享后，再核对合稿。</p>}
      </>}
      <JointFile key={work.round} work={work} allowApproval={!busy && active}
        approve={hash => review({ ...scope, kind: "approve", hash })} />
      {active && !rest && !work.myApproved &&
        <button className="v55-actions" disabled={busy}
          onClick={() => review({ kind: "stop", projectId, round: work.round })}>
          {work.phase === "review" ? "退回修改" : "停止本轮"}
        </button>}
    </>}
    {active && proposals.map(item => <div className="v55-soft" key={item.id}>
      <b>助手建议 · 仅在本区，尚未发送</b>
      <p className="v55-pre">{item.text}</p>
      <div className="v55-row v55-actions">
        {propose && <button disabled={busy || !!goal.trim()} onClick={() => setGoal(item.text)}>填入目标再编辑</button>}
        <button disabled={busy} onClick={() => review({ kind: "dismiss", projectId, proposalId: item.id })}>忽略建议</button>
      </div>
    </div>)}
    {propose ? <div className="v55-form">
      <label>共同目标<textarea maxLength={4000} rows={3} value={goal} onChange={e => setGoal(e.target.value)}
        disabled={busy} placeholder="写清双方分工、需要保留的事实和验收标准" /></label>
      <div className="v55-row">
        <button disabled={busy || !goal.trim()} className="v55-primary"
          onClick={() => review({ ...scope, kind: "propose", goal: goal.trim() })}>
          <Send /> {work ? "提出新一轮" : "提出共同目标"}
        </button>
        {work?.phase === "delivered" && <small>新一轮开始前请下载本轮文稿。</small>}
      </div>
    </div> : active && rest && <p>你可以在群里讨论分工，由邀请人提出{work ? "下一轮" : "共同"}目标。</p>}
  </section>;
}
