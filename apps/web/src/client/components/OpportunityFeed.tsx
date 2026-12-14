import { useState } from "react";
import { ArrowRight, Bookmark, CheckCircle2, ChevronRight, Clock3, Heart, LockKeyhole, NotebookPen, Send } from "lucide-react";
import type { V55Feedback, V55Home, V55Intent, V55Opportunity } from "@botcamp/contracts";
import { BotRankEntry, RankFeedbackMenu } from "./BotRankEntry.js";
import { Sheet, modes, terms, when } from "./OpportunityKit.js";
import { draftGoal } from "./OpportunityIntent.js";
import { findReminder, type LocalGoal, type PrivateShelf } from "./opportunity-memory.js";
import type { UpdateLocal } from "./OpportunityPeople.js";

export const checkLabels = { verified: "规则核对通过", unchecked: "尚未核对", missing: "待补充条件" };
export function InviteEditor({ opportunity: op, close, submit, busy, error, intent, name }: {
  opportunity: V55Opportunity; close: () => void; submit: (text: string) => void; busy: boolean;
  error: string; intent: V55Intent | undefined; name: string;
}) {
  const [text, setText] = useState("你好，想和你一起完成一份《" + op.deliverable + "》。我们可以先在项目群里商量分工和时间。");
  const identity = intent?.sharing.identity;
  return <Sheet title={"邀请 " + op.peer.alias + " 一起做"} close={close} busy={busy} error={error}>
    <div className="v55-form">
      <p>{op.title}</p>
      <div className="v55-soft"><b>对方会看到</b><p>
        {identity === "recommendation" || identity === "invitation" ? name : op.mine.alias}
        {identity === "accepted" && "（接受后显示 " + name + "）"}、本次合作提议和邀请内容。</p>
      </div>
      <label>邀请内容<textarea rows={5} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} /></label>
      <small>私人备注不会附在邀请中。对方接受后才建群，双方另行授权助手执行。</small>
      <button className="v55-primary" disabled={busy || !text.trim()} onClick={() => submit(text.trim())}><Send /> 发出邀请</button>
    </div>
  </Sheet>;
}

function Paths() {
  return <svg className="v55-paths" width="200" height="120" viewBox="0 0 200 120" fill="none" aria-hidden="true">
    <g stroke="currentColor" strokeWidth="1.3">
      <ellipse cx="100" cy="60" rx="88" ry="31" transform="rotate(24 100 60)" />
      <ellipse cx="100" cy="60" rx="88" ry="31" transform="rotate(-24 100 60)" />
      <circle cx="20" cy="24" r="5" fill="var(--ui-surface)" />
      <circle cx="174" cy="85" r="4" fill="currentColor" />
    </g>
    <path d="M100 35Q101 59 125 60Q101 61 100 85Q99 61 75 60Q99 59 100 35" fill="currentColor"/>
  </svg>;
}

export function GoalStarter({ idea, setIdea, edit, hasIntents = false, draft }: {
  idea: string; setIdea: (text: string) => void; edit: (goal: LocalGoal) => void;
  hasIntents?: boolean; draft?: LocalGoal | undefined;
}) {
  return <article className="v55-panel v55-hero v55-start">
    <Paths />
    <h2>{hasIntents ? "等一个合适的合作机会" : "先说说你想做的事"}</h2>
    <p>{hasIntents ? "目前还没有双向合适的提议。可以调整已有目标或再写一个。"
      : "从一句话开始，想清楚彼此能提供什么，再决定分享给谁。"}</p>
    <form onSubmit={(event) => { event.preventDefault(); edit(draftGoal(idea.trim())); }}>
      <input aria-label="我的目标原话" value={idea} onChange={(e) => setIdea(e.target.value)}
        maxLength={600} placeholder="例如，想找一位增长 CMO" />
      <button type="submit" className="v55-primary">起草目标 <ArrowRight /></button>
    </form>
    <small><LockKeyhole /> 原话留在本机，确认前不会分享。</small>
    {draft && <button className="v55-list-item" onClick={() => edit(draft)}>
      <span><small>继续上次的本机草稿</small><strong>{draft.goal || draft.original}</strong></span><ChevronRight />
    </button>}
  </article>;
}

export function OpportunityFeed({ data, shelf, busy, edit, openProject, note, invite, feedback,
  idea, setIdea, selected, select, write, paginate, canGoBack, openGoals, openRank, openProfile, onRankChange }: {
  data: V55Home; shelf: PrivateShelf; busy: boolean; edit: (goal: LocalGoal, prior?: V55Intent) => void;
  idea: string; setIdea: (text: string) => void;
  openProject: (id: string) => void; note: (alias: string, peerKey: string) => void;
  invite: (op: V55Opportunity) => void; feedback: (op: V55Opportunity, code: V55Feedback) => void;
  selected: string; select: (id: string) => void; write: UpdateLocal;
  openRank?: () => void; openProfile?: () => void; onRankChange?: () => void;
  paginate: (forward: boolean) => void; canGoBack: boolean; openGoals: () => void;
}) {
  const { circleId, opportunities, publicIntents, intents, nextCursor, checkedAt } = data.discovery;
  const [more, setMore] = useState(false);
  const [savedOnly, setSavedOnly] = useState(false);
  const pinned = (id: string) => shelf.bookmarks.includes(id);
  const matches = savedOnly ? opportunities.filter((o) => pinned(o.opportunityId)) : opportunities;
  const publicOffers = savedOnly ? publicIntents.filter((i) => pinned(i.publicId)) : publicIntents;
  const op = matches.find((o) => o.opportunityId === selected) ?? matches[0];
  const alternatives = matches.filter((o) => o !== op);
  const mine = intents.find((intent) => intent.intentId === op?.intentId);
  const linked = data.projects.find((p) => p.opportunityId === op?.opportunityId);
  const reminder = findReminder(shelf, opportunities.filter((o) =>
    !data.projects.some((p) => p.opportunityId === o.opportunityId)));
  const draft = shelf.goals.find((g) => g.circleId === circleId && !intents.some((i) => g.id === i.intentId));
  const dismiss = () => {
    if (reminder) void write({ kind: "seen", peerKey: reminder.note.peerKey, opportunityId: reminder.opportunity.opportunityId });
  };
  const pin = (id: string) => <button type="button" className="v55-icon" aria-label={pinned(id) ? "取消本机收藏" : "收藏到本机"}
    title={pinned(id) ? "取消本机收藏" : "收藏到本机"} aria-pressed={pinned(id)}
    onClick={() => void write({ kind: "bookmark", id })}><Bookmark fill={pinned(id) ? "currentColor" : "none"} /></button>;
  return <>
    <div className="v55-between v55-heading">
      <h1>{circleId ? "圈内合作机会" : "今天可以一起做什么？"}</h1>
      <div className={openProfile && openRank ? "v55-row v55-quick-actions" : "v55-row"}>
        {openRank && <BotRankEntry open={openRank} />}
        {openProfile && <button data-testid="open-personal-agent" onClick={openProfile}><NotebookPen /> AI 档案</button>}
        <button aria-pressed={savedOnly} onClick={() => setSavedOnly(!savedOnly)}><Bookmark /> 我的收藏</button>
        <button onClick={openGoals}>我的目标{intents.length ? " · " + String(intents.length) : ""}</button>
      </div>
    </div>
    {reminder && <aside className="v55-quote">
      <b><LockKeyhole /> 仅你可见 · 适合再合作</b>
      <p>{reminder.note.alias} 有了符合你目标的新机会。{reminder.opportunity.title}</p>
      <details><summary>为什么是现在？</summary>
        <p>{reminder.opportunity.peer.availability || "双方已核对时间范围"} · {reminder.opportunity.deliverable}</p>
        {reminder.note.projects[0] && <p>你们曾参与《{reminder.note.projects[0].title}》。</p>}
        {reminder.note.reason && <p className="v55-pre">你曾记下「{reminder.note.reason}」</p>}
      </details>
      <div className="v55-row">
        <button onClick={() => invite(reminder.opportunity)}>预览重联邀请</button>
        <button className="v55-link" onClick={dismiss}>这次略过</button>
      </div>
    </aside>}
    {!savedOnly && !canGoBack && (!op || idea) &&
      <GoalStarter idea={idea} setIdea={setIdea} edit={edit} hasIntents={!op && intents.length > 0} draft={draft} />}
    {op && <>
      <article className="v55-panel v55-hero" key={op.opportunityId} data-testid="opportunity-card">
        <div className="v55-between">
          <span className="v55-pill" data-tone={op.status === "verified" ? "green" : "amber"}>
            {op.status === "verified" ? <CheckCircle2 /> : <Clock3 />} {checkLabels[op.status]}</span>
          <div className="v55-row"><small>{modes[op.mode]} · {terms[op.peer.term]}</small>{pin(op.opportunityId)}</div>
        </div>
        <h2>{op.title}</h2>
        <p>{op.peer.displayName ?? op.peer.alias} 想要{op.peer.needs.join("、")}，也能为你提供「{op.mine.needs.join("、")}」方面的支持。</p>
        {op.peer.goal && <p className="v55-hint">对方的目标 {op.peer.goal}</p>}
        <div className="v55-pair">
          <div><b>你能得到</b><p>{op.peer.offers.join("、")}</p></div>
          <div><b>对方能得到</b><p>{op.mine.offers.join("、")}</p></div>
        </div>
        <p><b>先一起做 </b>{op.deliverable}</p>
        <details><summary>核对依据与可见范围</summary>
          <div className="v55-soft">
            <p>对方声明 {op.peer.alias} · {op.peer.availability || "时间未公开"}</p>
            {op.peer.proof && <p>对方分享的经验 {op.peer.proof}</p>}
            {op.checks.map((check) => <p key={check}><CheckCircle2 /> {check}</p>)}
            {op.questions.map((q) => <p key={q}>待确认 {q}</p>)}
            {mine && <p>对方可见 {op.mine.displayName ?? op.mine.alias}、合作方式和周期
              {op.mine.goal && "、目标"}{op.mine.offers.length > 0 && "、资源"}{op.mine.needs.length > 0 && "、需求"}
              {op.mine.proof && "、经验"}{op.mine.availability && "、时间"}。授权至 {when(mine.sharing.expiresAt)}。</p>}
            <small>按双方声明进行规则核对，不代表任何一方已承诺参与。上次核对 {when(checkedAt)}</small>
          </div>
        </details>
        <div className="v55-row v55-actions">
          {linked ? <button className="v55-primary" onClick={() => openProject(linked.id)}>
            {linked.phase === "invited" ? "查看邀请" : "打开项目群"} <ArrowRight /></button>
            : op.status === "verified" ? <button className="v55-primary" onClick={() => invite(op)}>邀请一起做 <ArrowRight /></button>
            : op.status === "missing" && mine ? <button className="v55-primary" onClick={() => edit(draftGoal("", mine), mine)}>补充条件</button>
            : <button className="v55-primary" disabled={busy} onClick={() => feedback(op, "check")}>请求核对</button>}
          <button onClick={() => note(op.peer.alias, op.peerKey)}><Heart /> 记下欣赏理由</button>
          <button className="v55-link" onClick={() => feedback(op, "direction")}>换个方向</button>
        </div>
        {op.botrank && <RankFeedbackMenu circleId={circleId} reference={op.botrank} onChange={onRankChange} />}
      </article>
      {alternatives.length > 0 && <>
        <h3>还有这些做法</h3>
        <div className="v55-grid v55-alternatives">
          {alternatives.slice(0, more ? undefined : 2).map((item) => <button key={item.opportunityId}
            className="v55-choice" onClick={() => select(item.opportunityId)}>
            <small>{modes[item.mode]} · {checkLabels[item.status]} <ArrowRight /></small>
            <strong>{item.title}</strong><span>{item.deliverable}</span>
          </button>)}
        </div>
        {alternatives.length > 2 && <button className="v55-link" onClick={() => setMore(!more)}>{more ? "收起" : "更多可能"}</button>}
      </>}
    </>}
    <div className="v55-between v55-section"><h3>{circleId ? (savedOnly ? "本页收藏的圈内提议" : "圈内可见的提议")
      : (savedOnly ? "本页收藏的公开提议" : "公开合作提议")}</h3>
      {savedOnly && <button className="v55-link" onClick={() => setSavedOnly(false)}>查看全部</button>}</div>
    {publicOffers.length ? publicOffers.map((item) => <article className="v55-panel" key={item.publicId}>
      <div className="v55-between"><small>{item.displayName || item.alias} · {terms[item.term]} · {item.modes.map((k) => modes[k]).join("、")}</small>
        {pin(item.publicId)}</div>
      <h3>{item.goal || "寻找" + (item.needs.join("、") || "合作伙伴")}</h3>
      {item.offers.length > 0 && <p>能提供 {item.offers.join("、")}</p>}
      {item.needs.length > 0 && <p>希望得到 {item.needs.join("、")}</p>}
      {item.proof && <p>{item.proof}</p>}
      <div className="v55-between">
        <small>{item.availability || "时间待定"} · 尚未核对</small>
        <button onClick={() => edit({ ...draftGoal(), modes: [...item.modes], term: item.term })}>按这个方向起草 <ArrowRight /></button>
      </div>
    </article>) : <p className="v55-empty">{savedOnly ? "本页没有仍可查看的收藏。"
      : circleId ? "这个圈子还没有可浏览的合作提议。" : "暂时没有可浏览的公开提议。"}</p>}
    {(canGoBack || nextCursor) && <div className="v55-between">
      <button disabled={!canGoBack || busy} onClick={() => paginate(false)}>上一页</button>
      <button disabled={!nextCursor || busy} onClick={() => paginate(true)}>更多可能 <ChevronRight /></button>
    </div>}
  </>;
}
