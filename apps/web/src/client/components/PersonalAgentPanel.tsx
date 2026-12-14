import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, CheckCircle2, Copy, ExternalLink, Import, LockKeyhole, RefreshCw, Trash2 } from "lucide-react";
import {
  parsePersonalSummary, personalKinds, personalPrompt, personalText, projectCautions,
  type PersonalAction, type PersonalEntry, type PersonalKind, type PersonalMemory, type PersonalView,
} from "@botcamp/contracts";
import { platformApi, resolveApiUrl } from "../api.js";
import { ConfirmSheet, Sheet } from "./OpportunityKit.js";
import { MobileNotifications } from "./MobileNotifications.js";
import "../styles/personal-agent.css";

const kinds: Record<PersonalKind, string> = {
  need: "我的需求", offer: "我能提供", ability: "工作经历", preference: "合作偏好", interest: "兴趣爱好", boundary: "限制条件",
};
const basis = { explicit: "本人表达", inferred: "助手推断" };
const sources = ["ChatGPT", "豆包", "DeepSeek", "千问", "Kimi", "Gemini", "Claude", "其他 AI", "手机分享", "本人填写"];
const withdrawal = "关联需求将停止匹配。已签约的履约记录保留，无法收回他人已保存的副本。";
const date = (ms: number) => new Date(ms).toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" });
type Dialog = { kind: "clear" | "discard" } |
  { kind: "edit" | "grant" | "revoke" | "delete"; memory: PersonalMemory };
type Row = { item: PersonalEntry; checked: boolean };
interface Props {
  name: string;
  scopeName: string | null;
  sharedText: string | undefined;
  loadedShare?: () => void;
  back: () => void;
  match: (item: PersonalMemory) => void;
}

// Construct a new payload. A versioned server row and any extra fields in a shared
// message must never be submitted as editable properties or a permission grant.
function entry(item: PersonalEntry, scope: PersonalEntry["scope"]): PersonalEntry {
  return { text: item.text.trim(), source: item.source, days: item.days, basis: item.basis, kind: item.kind, scope };
}

function Fields({ index, item, change }: { index: number; item: PersonalEntry; change: (v: PersonalEntry) => void }) {
  return <>
    <label>内容
      <textarea aria-label={"第 " + index + " 条内容"} value={item.text} rows={3} required maxLength={800} spellCheck={false}
        onChange={e => change({ ...item, text: e.target.value })} />
    </label>
    {(projectCautions("",item.text).length > 0 || /私人底价|预算底线|内部报价|不得外传|不许对外|保密|confidential|do not disclose/iu.test(item.text)) &&
      <p role="alert" className="v55-alert">可能含有网址、联系方式或保密内容。保存会把这一条发送到本站，请先删除不愿上传的部分。</p>}
    <div className="pa-fields">
      <label>类型<select value={item.kind} onChange={e => change({ ...item, kind: e.target.value as PersonalKind })}>
        {personalKinds.map(k => <option value={k} key={k}>{kinds[k]}</option>)}
      </select></label>
      <label>依据<select value={item.basis} onChange={e => change({ ...item, basis: e.target.value as PersonalEntry["basis"] })}>
        <option value="explicit">{basis.explicit}</option>
        <option value="inferred">{basis.inferred}</option>
      </select></label>
      <label>有效天数<input value={item.days || ""} type="number" inputMode="numeric" min={1} max={365} required
        onChange={e => change({ ...item, days: Number(e.target.value) })} /></label>
    </div>
  </>;
}

function Modify({ dialog, busy, error, close, send }: {
  dialog: Extract<Dialog, { memory: PersonalMemory }>; busy: boolean; error: string;
  close: () => void; send: (operation: PersonalAction) => void;
}) {
  const { memory, kind } = dialog;
  const [item, setItem] = useState(() => entry(memory, "private"));
  const { id, version } = memory;
  const grant = kind === "grant";
  const verb = grant ? "允许匹配" : kind === "revoke" ? "撤回" : "删除";
  const save = () => send({ kind: "replace", item: entry(item, grant ? "matching" : "private"), id, version, confirmed: true });
  if (kind === "edit") return <Sheet title="编辑档案" busy={busy} error={error} close={close}>
    <form className="v55-form" onSubmit={e => { e.preventDefault(); save(); }}>
      <p>来源 · {memory.source}</p>
      <Fields index={1} item={item} change={setItem} />
      <small>保存后有效期重新计算，资料恢复为私有。{memory.scope === "matching" && withdrawal}</small>
      <button className="v55-primary" disabled={!item.text.trim() || busy}>保存修改</button>
    </form>
  </Sheet>;
  return <ConfirmSheet title={grant ? "允许用这条资料起草匹配需求？" : kind === "delete" ? "删除这条资料？" : "撤回这条资料的匹配授权？"}
    label={"确认" + verb} busy={busy} error={error} close={close}
    confirm={() => kind === "delete" ? send({ kind, id, version, confirmed: true }) : save()}>
    <div className="v55-soft v55-pre">{memory.text}</div>
    {grant && <>
      <p>{memory.basis === "inferred" ? "这条内容来自推断，请先确认准确。" : ""}只允许带入本人草稿。你还需要在智能匹配里核对可见范围、公开字段并确认发布。</p>
      <p>编辑、删除、过期或撤回授权都会停止相关匹配。</p>
    </>}
    {kind === "delete" && <p>删除后无法恢复。{memory.scope === "matching" && withdrawal}</p>}
    {kind === "revoke" && <p>资料将恢复为私有。{withdrawal}</p>}
    {kind !== "delete" && <p>确认后，资料从现在起再保留 {memory.days} 天。</p>}
  </ConfirmSheet>;
}

export default function PersonalAgentPanel({ name, scopeName, sharedText, loadedShare, back, match }: Props) {
  const [data, setData] = useState<PersonalView>();
  const [importing, setImporting] = useState(!!sharedText);
  const [query, setQuery] = useState("");
  const [source, setSource] = useState(sharedText ? "手机分享" : "ChatGPT");
  const [original, setOriginal] = useState(sharedText ?? "");
  // Keep only this editable copy once the chunk loads. Closing, clearing or
  // saving the import must not leave a second raw copy in the parent view.
  useEffect(() => {
    if (sharedText) loadedShare?.();
  }, [sharedText, loadedShare]);
  const [rows, setRows] = useState<Row[]>([]);
  const [dialog, setDialog] = useState<Dialog>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [now, setNow] = useState(Date.now);
  const version = useRef(0);
  const sending = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);
  const promptDetail = useRef<HTMLDetailsElement>(null);
  const assistant = source === "手机分享" || source === "本人填写" ? "常用的 AI" : source;
  const prompt = personalPrompt(assistant);
  const current = data?.items.filter(item => item.expiresAt > now) ?? [];
  const keyword = query.trim().toLowerCase();
  const visible = keyword ? current.filter(item =>
    [kinds[item.kind], item.source, item.text].some(t => t.toLowerCase().includes(keyword))) : current;
  const selected = rows.filter(r => r.checked).map(r => r.item);
  const reviewing = rows.length > 0;
  const top = () => scroller.current?.scrollTo({ top: 0 });
  function reset() {
    setQuery(""); setOriginal(""); setRows([]); setError(""); setNotice(""); setDialog(undefined); setImporting(false); top();
  }
  const send = useCallback(async (action: PersonalAction) => {
    if (sending.current) return;
    const reading = action.kind === "list";
    const seq = ++version.current;
    sending.current = !reading;
    setBusy(true); setError(""); setNotice("");
    try {
      if (action.kind === "save") for (const row of action.items) {
        personalText(row.text, 800);
        if (!Number.isInteger(row.days) || row.days < 1 || row.days > 365) {
          throw new Error("请为选中的资料填写 1 到 365 之间的整数天数。");
        }
      }
      if (action.kind === "replace") personalText(action.item.text, 800);
      const next = await platformApi.personalAgent(action);
      if (seq !== version.current) return;
      setData(next); setNow(Date.now());
      if (!reading) {
        reset();
        setNotice(next.notice ?? (action.kind === "save" ? "已保存，仅自己可见。" : "档案已更新。"));
      } else if (!next.items.length) setImporting(true);
    } catch (err) {
      if (seq !== version.current) return;
      if (reading) setData(undefined);
      setError(err instanceof Error ? err.message : "未能读取档案，请刷新后再试。");
      top();
    } finally {
      if (seq === version.current) { sending.current = false; setBusy(false); }
    }
  }, []);
  useEffect(() => {
    void send({ kind: "list" });
    return () => { ++version.current; };
  }, [send]);
  useEffect(() => {
    if (!data?.items.length) return;
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 30_000);
    document.addEventListener("visibilitychange", tick);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, [data]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      setNotice("已复制。请发给" + assistant + "，再将回复粘贴到下方。");
    } catch {
      if (promptDetail.current) promptDetail.current.open = true;
      setNotice("未能复制，请长按或选中下方提示词手动复制。");
    }
  }
  function parse() {
    setNotice(""); setError("");
    try {
      const items = parsePersonalSummary(original, source);
      if (!items.length) throw new Error("没有可整理的资料。请选择「本人填写」，把下方摘要换成自己的需求原话，再点「在本机整理」。");
      setRows(items.map(item => ({ item, checked: false })));
      top();
    } catch (err) { setError(err instanceof Error ? err.message : "请检查摘要格式。"); top(); }
  }
  function change(index: number, patch: Partial<Row>) {
    setRows(prev => prev.map((row, i) => i === index ? { ...row, ...patch } : row));
  }
  const leave = () => {
    if (original.trim() || reviewing) setDialog({ kind: "discard" });
    else if (importing && current.length) reset();
    else back();
  };
  const close = () => { setDialog(undefined); setError(""); };
  return <main className="bc-stage v55-home pa-home" data-testid="personal-agent">
    <header className="v55-toolbar">
      <button type="button" className="v55-link" onClick={leave} disabled={busy}>
        <ArrowLeft /> {importing && current.length ? "已存档案" : "合作机会"}
      </button>
      <div className="v55-row">
        <small><LockKeyhole /> 仅自己可见 · {name}</small>
        <button type="button" className="v55-icon" aria-label="刷新档案" disabled={busy}
          onClick={() => void send({ kind: "list" })}><RefreshCw /></button>
      </div>
    </header>
    <div className="v55-scroll" ref={scroller}>
      <div className="v55-content">
        <div className="v55-between v55-heading">
          <h1>{reviewing ? "核对导入内容" : "AI 档案"}</h1>
          {!importing && !!data && <button className="v55-primary" type="button" onClick={() => { reset(); setImporting(true); }}>
            <Import /> 导入摘要
          </button>}
        </div>
        {notice && <p className="v55-quote" role="status">{notice}</p>}
        {!dialog && error && <p className="v55-alert" role="alert">{error}</p>}
        {!data && busy && <p role="status">正在读取你的档案…</p>}
        {!data && !busy && <button onClick={() => void send({ kind:"list" })}>重新连接</button>}
        {importing && !reviewing && <article className="v55-panel v55-hero v55-form">
          <h2>让熟悉你的助手帮你整理</h2>
          <p>把提示词发到相关对话，再将摘要贴到下方。若助手漏掉条件，可把选中的原话和提示词一起发给它，或直接自己填写。</p>
          <div className="pa-prompt">
            <label>来源助手<select value={source} onChange={e => { setSource(e.target.value); setNotice(""); }}>
              {sources.map(label => <option value={label} key={label}>{label}</option>)}
            </select></label>
            <button type="button" onClick={() => void copy()}><Copy /> 复制提示词</button>
          </div>
          <details ref={promptDetail}>
            <summary>查看提示词</summary>
            <textarea aria-label="提示词" readOnly rows={6} value={prompt} onFocus={e => e.target.select()} />
          </details>
          <label>AI 摘要<textarea aria-label="AI 摘要" rows={5} autoComplete="off" spellCheck={false} value={original}
            placeholder="杭州周六上午，想找 3.5 级网球单打搭子。"
            onChange={e => setOriginal(e.target.value)} /></label>
          <small><LockKeyhole /> 请移除客户名称、联系方式和敏感信息。整理只在本机进行，不会访问分享链接。</small>
          <div className="v55-row">
            <button className="v55-primary" type="button" disabled={!original.trim()} onClick={parse}>
              在本机整理 <ArrowRight />
            </button>
            {original && <button className="v55-link" type="button" onClick={() => setOriginal("")}>清空原文</button>}
          </div>
        </article>}
        {reviewing && <form className="v55-form pa-review" noValidate onSubmit={e => {
          e.preventDefault();
          if (selected.length && data) void send({ kind: "save", items: selected.map(i => entry(i, "private")), confirmed: true });
        }}>
          <p>来自{source}，共 {rows.length} 条。请对照原话核对时间、数量、例外条件和个人贡献，有遗漏可直接补充。未勾选项留在本机，不会上传。</p>
          {rows.map(({ item, checked }, index) => <fieldset className="v55-panel" key={index} disabled={busy}>
            <label className="v55-check"><input type="checkbox" aria-label={"保存第 " + (index+1) + " 条"} checked={checked}
              onChange={e => change(index, { checked: e.target.checked })} />
              保存第 {index+1} 条 · {kinds[item.kind]}
              {item.basis === "inferred" && <span className="v55-pill" data-tone="amber">待核对</span>}
            </label>
            <Fields item={item} index={index+1} change={next => change(index, { item: next })} />
          </fieldset>)}
          <footer>
            <small>仅将已选 {selected.length} 条发送到当前服务，保存为本人私有资料。现有档案可单独编辑。</small>
            <div className="v55-row">
              <button type="button" disabled={busy} onClick={() => { setRows([]); setError(""); top(); }}>返回原文</button>
              <button className="v55-primary" disabled={busy || !selected.length || !data}><CheckCircle2 /> 保存到私有档案</button>
            </div>
          </footer>
        </form>}
        {!importing && data && <>
          <p>你有 {current.length} 条有效资料。允许匹配后可逐条用来起草需求，发布前仍要由你确认。</p>
          {scopeName ? <small>当前匹配范围 · {scopeName}</small> : <small>此圈暂不支持智能匹配，请切换机会范围后再试。</small>}
          {(current.length > 4 || query) && <input type="search" placeholder="搜索内容、来源或类型"
            aria-label="搜索档案" autoComplete="off" spellCheck={false} value={query} onChange={e => setQuery(e.target.value)} />}
          {!!keyword && !visible.length && <p className="v55-empty">没有找到这条资料。</p>}
          {visible.map(item => <article className="v55-panel pa-card" key={item.id} data-testid="personal-memory">
            <div className="v55-between">
              <h3>{kinds[item.kind]}</h3>
              <span className="v55-pill" data-tone={item.scope === "matching" ? "green" : "muted"}>
                {item.scope === "matching" ? "已允许匹配" : "私有"}
              </span>
            </div>
            <p className="v55-pre">{item.text}</p>
            <small>{item.source} · {basis[item.basis]} · 未经平台核验</small>
            <small className="pa-dates"><span>更新于 {date(item.updatedAt)}</span><span>有效至 {date(item.expiresAt)}</span></small>
            <div className="v55-row">
              {item.scope === "matching" ? <>
                <button className="v55-primary" disabled={busy || !scopeName} onClick={() => {
                  if (item.expiresAt <= Date.now()) { setNow(Date.now()); return; }
                  match(item);
                }}>去匹配 <ArrowRight /></button>
                <button disabled={busy} onClick={() => setDialog({ kind: "revoke", memory: item })}>撤回授权</button>
              </> : <button disabled={busy} onClick={() => setDialog({ kind: "grant", memory: item })}>允许匹配</button>}
              <button className="v55-link" disabled={busy} onClick={() => setDialog({ kind: "edit", memory: item })}>编辑</button>
              <button className="v55-link" disabled={busy} onClick={() => setDialog({ kind: "delete", memory: item })}>删除</button>
            </div>
          </article>)}
          {!!current.length && !keyword && <button className="v55-link" disabled={busy} onClick={() => setDialog({ kind: "clear" })}>
            <Trash2 /> 清空档案
          </button>}
        </>}
        {!reviewing && <section className="pa-settings" aria-label="通知与外部助手">
          <MobileNotifications />
          {data?.remoteEnabled && <a href={resolveApiUrl("/v1/mcp/mobile/grants")} rel="noopener noreferrer" target="_blank">
            管理外部助手授权 <ExternalLink />
          </a>}
        </section>}
      </div>
    </div>
    {dialog && "memory" in dialog && <Modify dialog={dialog} busy={busy} close={close} send={send} error={error} />}
    {dialog?.kind === "discard" && <ConfirmSheet title="放弃本次导入？" label="放弃导入" busy={busy} error="" close={close}
      confirm={() => { reset(); if (!current.length) back(); }}>本机原文和未保存的修改会清空。</ConfirmSheet>}
    {dialog?.kind === "clear" && data && <ConfirmSheet title="清空全部档案？" label="确认清空" busy={busy} error={error}
      close={close} confirm={() => void send({ kind: "clear", revision: data.revision, confirmed: true })}>
      将删除本账号的档案资料，无法恢复。{withdrawal}
    </ConfirmSheet>}
  </main>;
}
