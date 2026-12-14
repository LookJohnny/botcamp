import { useEffect, useRef, useState } from "react";
import { ArrowLeft, AtSign, Check, Download, Heart, LockKeyhole, Send } from "lucide-react";
import { projectCautions } from "@botcamp/contracts";
import type { V55ManagedBudget, V55ManualStep, V55Action, V55Artifact, V55Home, V55Project, V55Provider } from "@botcamp/contracts";
import { ConfirmSheet, Sheet, phases, requestMarkdownDownload, when, type Act } from "./OpportunityKit.js";

const providers: Record<V55Provider, string> = {
  local: "本机纯文本模型（设备需已配置接口）",
  codex: "OpenAI API（独立配置，不使用 CLI 登录）",
  claude: "Claude 纯文本 API（隔离的 Claude CLI，独立配置）",
};

export function modelOptions(assistant: V55Home["bots"][number] | undefined): V55Provider[] {
  if (!assistant) return [];
  const family = assistant.oar_runtime_family;
  return family === "codex" || family === "claude" ? ["local", family] : ["local"];
}

export function delivered(p: V55Project): boolean {
  return p.phase === "delivered" && !!p.artifact?.mineAccepted && p.artifact.peerAccepted
    && !!p.artifact.text.trim() && new Set(p.artifact.contributions.filter((c) => c.text.trim()).map((c) => c.from)).size === 2;
}

export function needsMe(p: V55Project): boolean {
  return !!p.manualStep || (p.phase === "invited" && p.side === "guest") || (p.phase === "proposal" && !p.myGrant)
    || (p.phase === "review" && !!p.artifact && !p.artifact.mineAccepted);
}

export function requestLabel(p: V55Project) {
  if (p.manualStep) return "待我回传";
  if (p.phase === "invited") return p.side === "guest" ? "待回应" : "已发出";
  if (p.phase === "proposal") return p.myGrant ? "等对方授权" : "待我授权";
  if (p.phase === "review") return p.artifact?.mineAccepted ? "等对方验收" : "待我验收";
  return phases[p.phase];
}

function hasFullWidthTable(text: string) {
  if (!text.includes("｜")) return false;
  return text.split(/\r?\n/u).some((line, index, lines) => {
    if (!line.includes("｜") && !lines[index - 1]?.includes("｜")) return false;
    const cells = line.trim().replace(/^[|｜]|[|｜]$/gu, "").split(/[|｜]/u);
    return cells.length > 1 && cells.every((cell) => /^:?-+:?$/u.test(cell.trim()));
  });
}

function Artifact({ item, previous, project, busy, action }: {
  item: V55Artifact; previous: readonly V55Artifact[]; project: V55Project;
  busy: boolean; action: (kind: "approve" | "revise") => void;
}) {
  const prior = previous.find((v) => v.version === item.version - 1);
  return <article className="v55-panel v55-artifact">
    <div className="v55-between"><h2>共同成果 · v{item.version}</h2><small>{when(item.createdAt)}</small></div>
    <div className="v55-report">{item.text}</div>
    {item.cautions?.map(note => <p role="alert" className="v55-alert" key={note}>{note}</p>)}
    {project.phase === "review" && hasFullWidthTable(item.text) &&
      <p className="v55-hint">表格中的全角竖线「｜」可能影响 Markdown 显示。需要调整时，可退回修改并要求使用半角竖线「|」。</p>}
    {item.review && <div className="v55-soft"><b>复核意见</b><p className="v55-pre">{item.review}</p></div>}
    {prior && <details><summary>对照上一版 · v{prior.version}</summary>
      <div className="v55-grid">
        <div><b>上一版</b><p className="v55-pre">{prior.text}</p></div>
        <div><b>当前版</b><p className="v55-pre">{item.text}</p></div>
      </div>
    </details>}
    <details><summary>双方贡献与执行回执</summary>
      {item.contributions.map((c) => <section key={c.from} className="v55-soft">
        <b>{c.from} · {c.method === "manual" ? "本人回传" : c.method === "managed" ? "站点模型" : "已配对设备"}</b><p className="v55-pre">{c.text}</p>
        <small>执行回执 {c.receipt}<br />内容校验值 {c.hash}</small>
      </section>)}
      <small>合并版本校验值 {item.hash}</small>
    </details>
    <div className="v55-row v55-actions">
      <span className="v55-pill" data-tone={item.mineAccepted ? "green" : "muted"}>我{item.mineAccepted ? "已确认" : "待确认"}</span>
      <span className="v55-pill" data-tone={item.peerAccepted ? "green" : "muted"}>{project.peerName}{item.peerAccepted ? "已确认" : "待确认"}</span>
    </div>
    {delivered(project) ? <div className="v55-between v55-actions">
      <p>双方已确认同一版本。本轮授权已结束。</p>
      <button className="v55-primary" onClick={() => requestMarkdownDownload("共同成果-v" + String(item.version) + ".md", item.text)}><Download /> 下载成果</button>
    </div> : project.phase === "review" && <div className="v55-row v55-actions">
      {!item.mineAccepted && <button className="v55-primary" disabled={busy || !item.text.trim()} onClick={() => action("approve")}>
        <Check /> 我确认这一版</button>}
      <button disabled={busy} onClick={() => action("revise")}>退回修改</button>
    </div>}
  </article>;
}

function ManualStep({ step, project, busy, act }: {
  step: V55ManualStep; project: V55Project; busy: boolean; act: Act;
}) {
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(step.prompt);
      setNote("已复制提示词，请先检查要交给外部助手的内容。");
    } catch {
      setNote("请长按提示词，选择全部文字后复制。");
    }
  };
  const submit = async () => {
    if (busy || !text.trim() || text.length > step.maxChars) return;
    await act({ kind: "submit-step", projectId: project.id, round: project.round, stepId: step.id, text, confirmed: true });
  };
  const label = { plan: "拟定分工", draftA: "起草我方内容", draftB: "起草我方内容",
    merge: "合并双方草稿", review: "复核合并稿" }[step.step];
  return <div className="v55-form">
    <h3>轮到你{label}</h3>
    <small>可直接写正文，或检查下方资料后把提示词复制给自己的 AI。对方内容仅作参考，请关闭外部工具，避免带入私人记录。</small>
    <label>本步提示词<textarea aria-label="本步提示词" readOnly rows={4} value={step.prompt} /></label>
    <div className="v55-row">
      <button type="button" onClick={() => void copy()}>复制本步提示词</button>
      <small role="status">{note}</small>
    </div>
    <label>本步正文<textarea aria-label="本步正文" placeholder="粘贴助手整理的结果，或直接在这里写。" spellCheck={false}
      rows={5} value={text} disabled={busy} onChange={event => setText(event.target.value)} /></label>
    {text.length <= step.maxChars && projectCautions(project.goal, text).map(warning => <p className="v55-alert" key={warning}>{warning}</p>)}
    <small>提交后正文将用于本轮合作，与对方及本轮助手共享。请先移除机密信息。{text.length} / {step.maxChars} 字</small>
    <button className="v55-primary" type="button" disabled={busy || !text.trim() || text.length > step.maxChars}
      onClick={() => void submit()}>确认提交本步</button>
  </div>;
}

type Decision = "grant" | "stop" | "approve" | "revise" | "decline" | "withdraw" | "accept";

export function ProjectRoom({ project: p, data, busy, error, act, onNote, back, onOpenSetup, onSource }: {
  project: V55Project; data: V55Home; busy: boolean; error: string; act: Act; back: () => void;
  onNote: () => void; onOpenSetup: (() => void) | undefined; onSource?: () => void;
}) {
  const [text, setText] = useState("");
  const chat = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const latestId = p.messages.at(-1)?.id;
  useEffect(() => {
    if (chat.current && following.current) chat.current.scrollTop = chat.current.scrollHeight;
  }, [latestId]);
  const [device, setDevice] = useState("");
  const [bot, setBot] = useState("");
  const [provider, setProvider] = useState<V55Provider | "">("");
  const paired = data.bots.length > 0 && data.devices.length > 0;
  const [mode, setMode] = useState<"paired" | "manual" | "managed">("manual");
  const [budget, setBudget] = useState<V55ManagedBudget>();
  const [agree, setAgree] = useState(false);
  const [dialog, setDialog] = useState<{ kind: Decision; phase: string; round: number; hash?: string } | null>(null);
  const choose = (kind: Decision) => {
    setAgree(false);
    if (kind === "grant") {
      setProvider(""); setBot(""); setDevice(""); setMode(paired ? "paired" : "manual");
      setBudget(data.managedBudget?.[p.side]);
    }
    setDialog({ kind, phase: p.phase, round: p.round, ...(p.artifact ? { hash: p.artifact.hash } : {}) });
  };
  const previousDraft = p.previous[0];
  const sourceUnavailable = p.sourceAvailable === false
    && !data.discovery.opportunities.some((op) => op.opportunityId === p.opportunityId);
  const myBot = p.side === "host" ? "青禾" : "海星";
  const theirBot = p.side === "host" ? "海星" : "青禾";
  const hasDevice = data.devices.some((d) => d.device_id === device);
  const assistant = data.bots.find((b) => b.actor_id === bot);
  const choices = modelOptions(assistant);
  const hasBot = !!provider && choices.includes(provider);
  const selectedBot = data.bots.find((b) => b.actor_id === p.myGrant?.botId);
  const selectedDevice = data.devices.find((d) => d.device_id === p.myGrant?.deviceId);
  const isActive = ["planning", "writing", "merging", "reviewing"].includes(p.phase);
  const current = p.phase === "chat" ? 0 : p.phase === "proposal" ? 1 : isActive ? 2 : p.phase === "review" ? 3 : 4;
  const budgetChanged = mode === "managed" && JSON.stringify(budget) !== JSON.stringify(data.managedBudget?.[p.side]);
  const confirm = async () => {
    if (!dialog || dialog.round !== p.round || dialog.phase !== p.phase || dialog.hash !== p.artifact?.hash) return;
    const { kind, round, hash } = dialog;
    const projectId = p.id;
    let action: V55Action;
    if (kind === "grant") {
      if (!agree) return;
      if (mode === "manual") action = { kind, projectId, round, provider: "manual", confirmed: true };
      else if (mode === "managed") {
        if (!budget || budgetChanged) return;
        action = { kind, projectId, round, provider: "managed", budget, confirmed: true };
      } else {
        if (!hasDevice || !hasBot || !provider) return;
        action = { kind, projectId, round, deviceId: device, botId: bot, provider };
      }
    } else if (kind === "approve" || kind === "revise") {
      if (!hash) return;
      action = { kind, projectId, round, hash };
    } else if (kind === "stop") action = { kind, projectId, round };
    else action = { kind, projectId };
    const result = await act(action);
    if (result) {
      setDialog(null);
      if (kind === "withdraw" || kind === "decline") back();
    }
  };
  const labels = {
    accept: ["接受邀请", "接受后将建立私密项目群。双方还需各自确认执行范围。"],
    decline: ["拒绝邀请", "本次邀请将结束，不会建立群聊。"],
    withdraw: ["撤回邀请", "对方将无法再接受这次邀请。已查看的内容无法收回。"],
    stop: [p.myGrant ? "撤回授权" : "退回提案", "本轮协作将停止，双方需要重新确认才能继续执行。"],
    approve: ["确认 v" + String(p.artifact?.version ?? 0), "请核对正文和双方贡献。双方确认同一版本后，才会开放共同成果下载。"],
    revise: ["退回修改", "当前版本的确认将失效。请重新提出修改目标，双方重新授权后才能继续协作。"],
  } as const;
  const kind = dialog?.kind;
  const stale = dialog && ((dialog.kind === "grant" && budgetChanged) || dialog.round !== p.round || dialog.phase !== p.phase || dialog.hash !== p.artifact?.hash);
  const send = async () => {
    if (!text.trim()) return;
    following.current = true;
    if (await act({ kind: "message", projectId: p.id, text: text.trim() })) setText("");
  };
  return <>
    <div className="v55-between">
      <div className="v55-row">
        <button className="v55-link" onClick={back}><ArrowLeft /> 邀请与项目</button>
        {p.opportunityId && (sourceUnavailable ? <small>来源机会已失效或不再可见</small>
          : onSource && <button className="v55-link" onClick={onSource}>查看来源机会</button>)}
      </div>
      <button onClick={onNote}><Heart /> 记下欣赏理由</button>
    </div>
    <div className="v55-heading"><h1>{p.title}</h1><span className="v55-pill">{requestLabel(p)}</span></div>
    {p.phase === "invited" ? <article className="v55-panel">
      <h2>{p.side === "guest" ? p.peerName + " 邀请你一起做" : "已邀请 " + p.peerName}</h2>
      <p className="v55-report">{p.invitation}</p>
      <small>有效至 {when(p.inviteExpiresAt)} · 接受后建群，执行另行授权。</small>
      <div className="v55-row v55-actions">
        {p.side === "guest" ? <><button className="v55-primary" disabled={busy} onClick={() => choose("accept")}>接受邀请</button>
          <button disabled={busy} onClick={() => choose("decline")}>拒绝</button></>
          : <button disabled={busy} onClick={() => choose("withdraw")}>撤回邀请</button>}
      </div>
    </article> : <>
      <p className="v55-hint"><LockKeyhole /> 私密项目群 你和 {p.peerName} · {myBot}（我方）与{theirBot}（对方）</p>
      {p.phase !== "stopped" && <ol className="v55-steps">{["提出目标", "双方授权", "分工协作", "共同验收", "交付"].map((s, i) =>
        <li key={s} aria-current={i === current ? "step" : undefined} data-active={i <= current}>
          <span>{i < current ? <Check /> : i + 1}</span>{s}</li>)}</ol>}
      <article className="v55-panel">
        <details><summary>合作邀请</summary><p className="v55-pre">{p.invitation}</p></details>
        {!p.artifact && p.previous[0] && <details>
          <summary>上次退回的成果 · v{p.previous[0].version}</summary>
          <p className="v55-pre">{p.previous[0].text}</p>
          <p className="v55-pre">{p.previous[0].review}</p>
          <small>请在新目标中写明修改要求。双方重新授权后，模型会收到上一版正文和复核意见。</small>
        </details>}
        <div className="v55-chat" aria-label="项目群消息" role="log" ref={chat} onScroll={(event) => {
          const el = event.currentTarget;
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        }}>
          {p.messages.map((msg) => {
            const from = msg.from === "me" ? "我" : msg.from === "peer" ? p.peerName : msg.from === "system" ? "项目动态" : msg.from;
            return <div key={msg.id} className="v55-message">
              <span className="v55-avatar" data-peer={msg.from === "peer" || msg.from === theirBot}>{from.slice(0, 1)}</span>
              <div><b>{from}</b> <small>{when(msg.at)}</small><p className="v55-pre">{msg.text}</p></div>
            </div>;
          })}
        </div>
        <div className="v55-composer">
          <label>群聊 <textarea rows={2} maxLength={4000} value={text} disabled={busy}
            onChange={(e) => setText(e.target.value)} placeholder="给伙伴发消息，讨论下一步。" /></label>
          <div className="v55-between">
            {(p.phase === "chat" || p.phase === "stopped") && <button onClick={() =>
              setText(("@青禾 @海星 " + (text.replace(/@青禾|@海星/gu, "").trim()
              || "请一起完成《" + p.title + "》，提出分工、交付内容和验收标准。")).slice(0, 4000))}><AtSign /> 青禾和海星</button>}
            <button className="v55-primary" disabled={busy || !text.trim()} onClick={() => void send()}><Send /> 发到群里</button>
          </div>
          {(p.phase === "chat" || p.phase === "stopped") &&
            <small>同时提及 @青禾 和 @海星 提出共同目标，双方授权后才执行。</small>}
        </div>
        {(p.phase === "proposal" || isActive || p.phase === "review") && <>
          <div className="v55-soft">
            <div className="v55-between"><b>{p.phase === "proposal" ? "分工提案" : phases[p.phase]}</b><small>第 {p.round} 轮</small></div>
            <p className="v55-pre">{p.goal}</p>
            {p.plan ? <p className="v55-pre">{p.plan}</p> : <p>双方授权后，由两位助手规划分工、分别起草，再合并、复核并交给双方验收。</p>}
            {p.phase === "review" ? <p>助手已完成本轮任务，执行授权已结束。请查看下方成果。</p>
              : <p>{myBot} · {p.myGrant ? "已授权" : "待授权"} {theirBot} · {p.peerGranted ? "已授权" : "待授权"}</p>}
            {p.myGrant && <small>{selectedBot && selectedDevice && <>{selectedBot.display_name} · {selectedDevice.device_label} · </>}{
              { local: "本机纯文本模型", codex: "OpenAI API", claude: "Claude", manual: "手机手动回传", managed: "站点模型" }[p.myGrant.provider]
            } · 有效至 {when(p.myGrant.expiresAt)}</small>}
          </div>
          {p.manualStep && <ManualStep key={p.manualStep.id} project={p} step={p.manualStep} act={act} busy={busy} />}
          {p.phase !== "review" && <div className="v55-row v55-actions">
            {p.phase === "proposal" && !p.myGrant && <button className="v55-primary" disabled={busy} onClick={() => choose("grant")}>授权我的助手</button>}
            <button disabled={busy} onClick={() => choose("stop")}>{p.myGrant ? "撤回授权" : "退回提案"}</button>
            {isActive && !p.manualStep && <small>等待本步完成，页面会自动更新。</small>}
          </div>}
        </>}
      </article>
      {p.artifact && (p.phase === "review" || p.phase === "delivered") &&
        <Artifact item={p.artifact} previous={p.previous} project={p} busy={busy} action={choose} />}
    </>}
    {stale ? <Sheet title="项目已更新" close={() => setDialog(null)}><p>请返回查看最新版本，再确认本次操作。</p></Sheet>
      : kind === "grant" ? <Sheet title={"授权" + myBot + "参与本轮协作"} busy={busy} error={error} close={() => setDialog(null)}>
        <div className="v55-form">
          <div className="v55-soft"><b>与 {p.peerName} 共同完成</b><p className="v55-pre">{p.goal}</p></div>
          {previousDraft && <details>
            <summary>本次修改包含退回的 v{previousDraft.version} 正文和复核意见</summary>
            <div className="v55-report">{previousDraft.text}</div>
            <p className="v55-pre">{previousDraft.review}</p>
          </details>}
          <p>本轮有效期 24 小时。双方可将本轮目标、分工、草稿和复核意见交给各自选定的助手。请先核对资料，禁止读取私聊、私人记忆、调用其他工具或对外发布。</p>
          <fieldset>
            <legend>我方如何参与</legend>
            <label className="v55-check"><input type="radio" name="v55-mode" checked={mode === "manual"}
              onChange={() => { setMode("manual"); setAgree(false); }} />手机手动回传</label>
            {paired && <label className="v55-check"><input type="radio" name="v55-mode" checked={mode === "paired"}
              onChange={() => { setMode("paired"); setAgree(false); }} />使用配对设备</label>}
            {budget && <label className="v55-check"><input type="radio" name="v55-mode" checked={mode === "managed"}
              onChange={() => { setMode("managed"); setAgree(false); }} />由站点模型自动处理</label>}
          </fieldset>
          {mode === "manual" && <small>无需电脑。每一步由你填写或复制给自己的 AI 后回传，外部 AI 可能消耗你的额度。BotCamp 不会读取外部聊天历史。</small>}
          {mode === "managed" && budget && <small>授权站点上的 {budget.model} 在你离线时处理本轮文本，最多 {budget.maxCalls} 次，每次输入不超过 {budget.maxInputChars} 字，输出不超过 {budget.maxOutputTokens} 个 token。仅使用站点本地模型。</small>}
          {mode === "paired" && <><small>每方最多执行 3 次短文本任务，可能消耗自己的模型额度。</small>
            <label>我的助手<select value={bot} onChange={(e) => { setBot(e.target.value); setProvider(""); setAgree(false); }}>
              <option value="">选择助手</option>
              {data.bots.map((b) => <option key={b.actor_id} value={b.actor_id}>{b.display_name} · {b.oar_runtime_family}</option>)}
            </select></label>
            <label>我方模型<select value={provider} disabled={!assistant} onChange={(e) => {
              setProvider(choices.find((id) => id === e.target.value) ?? ""); setAgree(false);
            }}>
              <option value="">选择纯文本模型</option>
              {choices.map((id) => <option key={id} value={id}>{providers[id]}</option>)}
            </select></label>
            <small>材料将交给双方各自选定的模型。选择本机模型时，执行设备上的 Runner 须已配置本机接口。</small>
            <label>执行设备<select value={device} onChange={(e) => { setDevice(e.target.value); setAgree(false); }}>
              <option value="">选择已启用纯文本协作的独立配对设备</option>
              {data.devices.map((d) => <option key={d.device_id} value={d.device_id}>{d.device_label}{d.online === false ? " · 离线等待" : ""}</option>)}
            </select></label>
          </>}
          {!paired && onOpenSetup && <button className="v55-link" onClick={() => { setDialog(null); onOpenSetup(); }}>去设置中配对设备</button>}
          <label className="v55-check"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />仅授权我方助手在以上范围执行</label>
          <button className="v55-primary" disabled={!agree || (mode === "paired" && (!hasDevice || !hasBot)) || busy} onClick={() => void confirm()}>确认本轮授权</button>
        </div>
      </Sheet> : kind && <ConfirmSheet title={labels[kind][0]} label={labels[kind][0]} busy={busy} error={error}
        confirm={() => void confirm()} close={() => setDialog(null)}>{labels[kind][1]}</ConfirmSheet>}
  </>;
}
