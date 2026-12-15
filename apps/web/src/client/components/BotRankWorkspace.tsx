import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, CheckCircle2, Clock3, FileCheck2, Globe2, LockKeyhole, Plus, RefreshCw } from "lucide-react";
import type { BotRankNegotiationAction, BotRankNegotiationView, BotRankWeights, RankAction, RankCard, RankListing, RankView } from "@botcamp/contracts";
import { ApiHttpError, platformApi } from "../api.js";
import { ConfirmSheet, Sheet, when } from "./OpportunityKit.js";
import { BotRankNegotiation } from "./BotRankNegotiation.js";
import { Agreements } from "./BotRankAgreements.js";
import { domains, Experience, fieldName, Organization, RankDraft, RankFacts } from "./BotRankDraft.js";
import { RankFeedbackMenu, recordView, type WorkspaceProps } from "./BotRankEntry.js";
import { Assignment, Exchange, PlanComparison } from "./BotRankTools.js";
import "../styles/botrank.css";

type WindowState =
  | { kind: "open" | "ask"; card: RankCard }
  | { kind: "negotiate"; card: RankCard; view: BotRankNegotiationView }
  | { kind: "withdraw"; item: RankListing }
  | { kind: "agreements"; items: NonNullable<RankView["agreements"]> }
  | { kind: "consent" | "exchange" | "allocate" };

function RankResult({ card, circleId, show, negotiate, edit, changed, busy }: {
  card: RankCard; circleId: string | undefined; show: (next: WindowState) => void;
  negotiate: () => void; edit: () => void; changed: () => void; busy: boolean;
}) {
  const viewed = useRef(false);
  const ready = card.status === "SATISFIED" && !card.external;
  return <article className="v55-panel br-stack" data-testid="rank-candidate" data-state={card.status}>
    <div className="v55-between">
      <strong>{card.alias}</strong>
      <span className="v55-pill" data-tone={ready ? "green" : "amber"}>
        {ready ? <><CheckCircle2 /> 条件相符</> : <><Clock3 /> 待确认</>}
      </span>
    </div>
    <h2>{card.summary}</h2>
    {card.organizationName && <Organization name={card.organizationName} />}
    <p>{card.reasons.join(" · ")}</p>
    {!!Object.keys(card.facts).length && <RankFacts facts={card.facts} />}
    {!!card.satisfied.length && <p className="br-pass"><CheckCircle2 /> 已满足 · {card.satisfied.join("、")}</p>}
    {!!card.missing.length && <p className="br-wait"><Clock3 /> 待确认 · {card.missing.join("、")}</p>}
    {!!card.questions?.length && <div className="v55-quote">
      <strong>对方希望你补充</strong><p>{card.questions.join("、")}</p>
      <button type="button" disabled={busy} onClick={edit}>补充我的条件</button>
    </div>}
    <details onToggle={e => {
      if (e.currentTarget.open && !viewed.current) {
        viewed.current = true;
        void recordView(card, circleId);
      }
    }}>
      <summary>查看推荐依据{card.capability && "与工作经历"}</summary>
      {card.external ? <p>对方通过介绍信分享，只能核对信中披露的内容。签名不能证明交易或能力。</p> : <>
        <p>根据双方当前有效的声明和匹配偏好推荐。最终以双方确认的方案为准。</p>
        <small>{card.samples ? "可核对的历史合作记录 · " + card.samples + " 条" : "暂无可核对的历史合作记录"}</small>
      </>}
      {card.capability && <Experience profile={card.capability} />}
    </details>
    <div className="br-line">
      <p>{card.next}</p>
      {!card.external && <div className="v55-row">
        {!ready && <button type="button" disabled={busy} onClick={edit}>调整条件</button>}
        <button type="button" className="v55-primary" disabled={busy} onClick={() => {
          if (card.negotiationId) negotiate();
          else show({ kind: ready ? "open" : "ask", card });
        }}>
          {card.negotiationId ? "查看协商" : ready ? "发起协商" : "请对方补充"} <ArrowRight />
        </button>
      </div>}
    </div>
    <RankFeedbackMenu reference={card} circleId={circleId} onChange={changed} />
  </article>;
}

function StartNegotiation({ card, busy, error, close, start }: {
  card: RankCard; busy: boolean; error: string; close: () => void; start: (action: BotRankNegotiationAction) => void;
}) {
  return <Sheet title="发起协商" busy={busy} error={error} close={close}>
    <form className="v55-form" onSubmit={e => {
      e.preventDefault();
      const fields = new FormData(e.currentTarget);
      start({ op: "open", maxRounds: Number(fields.get("rounds")), ttlSeconds: Number(fields.get("duration")) * 3600,
        tokenBudget: Number(fields.get("budget")) });
    }}>
      <p>{card.alias} · {card.summary}</p>
      <p>双方可试报、还价和提出备选。只有双方确认同一正式方案后，才会占用已设置的资源。</p>
      <details>
        <summary>调整协商期限和预算</summary>
        <div className="br-grid">
          <label>最多轮数<input type="number" name="rounds" min="1" max="32" defaultValue="8" required /></label>
          <label>有效小时<input type="number" name="duration" min="1" max="168" defaultValue="24" required /></label>
          <label>通信预算（字节）<input type="number" name="budget" min="1" max="100000" defaultValue="8192" required /></label>
        </div>
        <small>通信预算限制全部方案的大小。内置协商不调用外部模型。</small>
      </details>
      <button className="v55-primary" disabled={busy}>确认发起协商</button>
    </form>
  </Sheet>;
}

const permissionExpired = (err: unknown) => err instanceof ApiHttpError && [401, 403, 404].includes(err.status);

export default function BotRankWorkspace({ circleId, scopeName, initialText, memory, onBack, backLabel, home, policy, founder }: WorkspaceProps) {
  const [data, setData] = useState<RankView>();
  const [rules, setRules] = useState(policy);
  const [circleOwner, setCircleOwner] = useState(false);
  const settings = (policy ?? rules)?.botRank;
  const revokeOnly = !!circleId && ((!policy && !rules) || settings?.allowExchange === false);
  const [dialog, setDialog] = useState<WindowState>();
  const [editing, setEditing] = useState<RankListing | "new" | undefined>(memory || initialText?.trim() ? "new" : undefined);
  const [seed, setSeed] = useState(memory);
  const [weights, setWeights] = useState<BotRankWeights>();
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const saving = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);
  const top = () => scroller.current?.scrollTo({ top: 0 });
  const current = data?.intents.find(item => item.intentId === data.intentId);
  const scope = circleId ? "仅「" + (scopeName ?? "当前圈子") + "」成员" : "当前服务的登录成员";
  const drafting = !!editing || !data?.intents.length;
  const run = useCallback(async (action: RankAction) => {
    if (saving.current) return;
    const request = ++sequence.current;
    const list = action.kind === "list";
    saving.current = !list;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const next = await platformApi.botrank({ ...action, ...(circleId && action.kind !== "credentials" && { circleId }) });
      if (request !== sequence.current) return;
      if (list || action.kind === "publish" || action.kind === "withdraw") {
        setData(next);
        if (!list || action.intentId) {
          setEditing(undefined);
          setSeed(undefined);
        }
        if (!list) {
          setWeights(undefined);
          setDialog(undefined);
        }
        top();
      }
      if (next.notice) setMessage(next.notice);
      return next;
    } catch (err) {
      if (request !== sequence.current) return;
      if (permissionExpired(err)) {
        setDialog(undefined);
        setData(undefined);
        setEditing(undefined);
        setSeed(undefined);
      }
      setError(err instanceof Error ? err.message : "连接失败，请刷新后核对最新状态。");
    } finally {
      if (request === sequence.current) {
        saving.current = false;
        setBusy(false);
      }
    }
  }, [circleId]);

  // A successful CircleHub poll creates a new policy object. It must not
  // invalidate an in-flight negotiation. The hub unmounts this workspace
  // when membership or the policy version actually changes.
  useEffect(() => {
    void run({ kind: "list" });
    return () => { ++sequence.current; };
  }, [run]);

  const hasPolicy = !!policy;
  useEffect(() => {
    if (!circleId || hasPolicy) return;
    let active = true;
    void platformApi.circleHub({ kind: "view", circleId }).then(next => {
      if (active && next.circle?.id === circleId && next.canPost) {
        setRules(next.circle.policy);
        setCircleOwner(next.circle.role === "founder");
      }
    }).catch(() => undefined);
    return () => { active = false; };
  }, [circleId, hasPolicy]);

  const close = () => { setDialog(undefined); setError(""); };
  const show = (next: WindowState) => { setDialog(next); setError(""); setMessage(""); };
  const agreements = async () => {
    const next = await run({ kind: "agreements" });
    if (next?.agreements) show({ kind: "agreements", items: next.agreements });
  };
  const refresh = (intentId = current?.intentId, preference = weights) => {
    void run({ kind: "list", ...(intentId && { intentId }), ...(preference && { weights: preference }) });
  };
  const edit = (item: RankListing | "new") => {
    close();
    setSeed(undefined);
    setEditing(item);
    setMessage("");
    top();
  };
  const negotiate = async (card: RankCard, action: BotRankNegotiationAction) => {
    const response = await run({ kind: "negotiate", matchId: card.matchId, action,
      ...(action.op !== "view" && { confirmed: true }) });
    if (!response?.negotiation || response.negotiation.matchId !== card.matchId) return false;
    show({ kind: "negotiate", card, view: response.negotiation });
    return true;
  };

  return <main className="bc-stage v55-home br-home" data-testid="botrank-workspace">
    <header className="v55-toolbar">
      <button className="v55-link" disabled={busy} onClick={onBack}><ArrowLeft /> {backLabel}</button>
      <div className="v55-row">
        {!circleId && <button className="v55-link" disabled={busy} aria-label="已确认的协议" onClick={() => void agreements()}>
          <FileCheck2 /> 协议
        </button>}
        {data && <button className="v55-link" aria-label={revokeOnly ? "撤销介绍信" : "交换介绍信"} disabled={busy} onClick={() => show({ kind: "exchange" })}>
          <Globe2 /> {revokeOnly ? "撤销介绍信" : "介绍信"}
        </button>}
        <button aria-label="刷新智能匹配" title="刷新" className="v55-icon" disabled={busy || (drafting && !!data)}
          onClick={() => refresh()}><RefreshCw /></button>
      </div>
    </header>
    <div className="v55-scroll" ref={scroller}>
      <div className="v55-content">
        <div className="v55-between v55-heading">
          <div><h1>智能匹配</h1><small><LockKeyhole /> {scope}</small></div>
          {!drafting && <button className="v55-primary" disabled={busy} onClick={() => edit("new")}><Plus /> 新需求</button>}
        </div>
        {!dialog && error && <p role="alert" className="v55-alert br-error">{error}</p>}
        {!dialog && message && <p role="status" className="v55-quote">{message}</p>}
        {!data && <div className="v55-empty">{error
          ? <button onClick={() => refresh()} disabled={busy}>重试</button> : "正在读取匹配信息…"}</div>}
        {data && drafting && <RankDraft key={editing && editing !== "new" ? editing.intentId : "new"}
          initialText={editing && editing !== "new" ? "" : seed?.text ?? initialText ?? ""} memory={seed} scopeName={scope}
          previous={editing && editing !== "new" ? editing : undefined} data={data} run={run}
          home={home} policy={policy ?? rules} circleId={circleId} founder={!!circleId && (founder ?? circleOwner)}
          busy={busy} close={() => { setSeed(undefined); setEditing(undefined); setError(""); }} />}
        {data && !drafting && <>
          <section className="v55-panel v55-hero br-stack" data-testid="rank-active">
            <label>我的需求<select value={data.intentId ?? ""} aria-label="切换匹配需求" disabled={busy}
              onChange={e => refresh(e.target.value)}>
              {data.intents.map(item => <option key={item.intentId} value={item.intentId}>
                {domains[item.domain]} · {item.summary}
              </option>)}
            </select></label>
            {current && <>
              <small>{current.alias} · 有效至 {when(new Date(current.expiresAt).toISOString())}</small>
              {current.organizationName && <Organization name={current.organizationName} />}
              {current.personalBound && <small>关联 AI 档案 · 档案失效或撤回后将停止匹配。</small>}
              <div className="v55-row">
                <button disabled={busy} onClick={() => edit(current)}>补充或修改</button>
                <button disabled={busy} className="v55-link" onClick={() => show({ kind: "withdraw", item: current })}>撤回分享</button>
              </div>
              <details>
                <summary>分享范围与助手权限</summary>
                <p>{scope} · {current.summary}</p>
                <p>额外公开的条件 · {current.disclosed.map(fieldName).join("、") || "无"}</p>
                <p>助手权限 · {{ none: "仅匹配", clarify: "可追问缺项", propose: "可提出方案" }[current.autonomy]}</p>
              </details>
            </>}
          </section>
          {data.comparison && <PlanComparison data={data} comparison={data.comparison} busy={busy} weights={weights}
            choose={value => { setWeights(value); refresh(current?.intentId, value); }} />}
          <div className="v55-between">
            <h2>匹配结果{data.cards.length > 0 && " · " + data.cards.length}</h2>
            {data.cards.filter(card => card.status === "SATISFIED" && !card.external).length > 1 &&
              <button disabled={busy} onClick={() => show({ kind: "allocate" })}>安排多个名额</button>}
          </div>
          {!data.cards.length && <div className="v55-empty">
            <p>暂时没有合适的对象。需求会持续参与匹配，你也可以补充条件。</p>
            <button type="button" disabled={busy} onClick={() => refresh()}>查看最新结果</button>
          </div>}
          {data.cards.map(card => <RankResult key={card.matchId} card={card} circleId={circleId}
            show={show} negotiate={() => void negotiate(card, { op: "view" })}
            busy={busy} edit={() => current && edit(current)} changed={() => refresh()} />)}
        </>}
        {data && <div className="br-line">
          <small>按本范围内的历史反馈调整推荐 · {data.learning ? "已开启" : "未开启"}</small>
          <button className="v55-link" disabled={busy} onClick={() => show({ kind: "consent" })}>
            {data.learning ? "停用个性化" : "开启个性化"}
          </button>
        </div>}
      </div>
    </div>
    {dialog?.kind === "withdraw" && <ConfirmSheet title="撤回这条需求？" label="确认撤回" busy={busy} error={error}
      close={close} confirm={() => void run({ kind: "withdraw", intentId: dialog.item.intentId, confirmed: true })}>
      <p>「{dialog.item.summary}」将停止匹配，附带的工作经历不再展示。已发出的介绍信或他人保存的副本无法自动收回。</p>
    </ConfirmSheet>}
    {data && dialog?.kind === "consent" && <ConfirmSheet title="个性化设置" label={data.learning ? "确认停用" : "同意开启"}
      busy={busy} error={error} close={close} confirm={() => {
        void run({ kind: "consent", enabled: !data.learning, confirmed: true }).then(next => {
          if (next) {
            setData(prev => prev ? { ...prev, learning: !data.learning } : prev);
            close();
            if (!drafting) refresh();
          }
        });
      }}>
      <p>{data.learning ? "停止使用本范围内的历史反馈调整推荐。" :
        "允许使用本范围内的合作和反馈记录，优先推荐更符合你偏好的对象。你可以随时停用。"}</p>
    </ConfirmSheet>}
    {dialog?.kind === "ask" && <ConfirmSheet title="请对方补充条件" label="确认追问" busy={busy} error={error}
      close={close} confirm={() => {
        void run({ kind: "ask", matchId: dialog.card.matchId, confirmed: true }).then(next => {
          if (next) { close(); setMessage(next.notice ?? "已请求补充条件。"); top(); }
        });
      }}><p>将请「{dialog.card.alias}」补充以下信息。</p><p>{dialog.card.missing.join("、")}</p></ConfirmSheet>}
    {dialog?.kind === "open" && <StartNegotiation card={dialog.card} busy={busy} error={error}
      close={close} start={action => void negotiate(dialog.card, action)} />}
    {dialog?.kind === "negotiate" && <BotRankNegotiation key={dialog.view.matchId} alias={dialog.card.alias} view={dialog.view}
      rules={settings}
      requestSample={current?.domain === "trade" ? async op => (await run({
        kind: "sample", matchId: dialog.view.matchId, op, confirmed: true,
      }))?.sample : undefined}
      close={() => { close(); refresh(); }} busy={busy} error={error} act={action => negotiate(dialog.card, action)} />}
    {dialog?.kind === "agreements" && !circleId && <Agreements initial={dialog.items} run={run}
      close={close} busy={busy} error={error} />}
    {dialog?.kind === "exchange" && <Exchange key={String(revokeOnly)} revokeOnly={revokeOnly} current={current} run={run} busy={busy} error={error}
      close={changed => { close(); if (changed && !drafting) refresh(); }} />}
    {dialog?.kind === "allocate" && data && <Assignment cards={data.cards} close={close} run={run} busy={busy} error={error} />}
  </main>;
}
