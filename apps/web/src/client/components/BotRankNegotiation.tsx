import { useState } from "react";
import { CheckCircle2, Clock3, LockKeyhole, Plus, RefreshCw } from "lucide-react";
import type {
  BotRankNegotiationAction, BotRankNegotiationView, BotRankPrivatePolicy, BotRankTerms, CircleBotRankPolicy, RankView,
} from "@botcamp/contracts";
import { ConfirmSheet, Sheet, when } from "./OpportunityKit.js";

type Act = (action: BotRankNegotiationAction) => Promise<boolean>;
type Round = BotRankNegotiationView["rounds"][number];
type Confirm = (action: BotRankNegotiationAction, label: string, message: string, terms?: readonly BotRankTerms[]) => void;

const status = {
  open: "协商中", confirmed: "双方已确认", completed: "双方已验收", stopped: "已终止", expired: "已过期",
};
const currencies = { CNY: "人民币", USD: "美元", EUR: "欧元", GBP: "英镑" };
type Currency = keyof typeof currencies;
const money = (minor: number, currency?: Currency) =>
  (minor / 100).toFixed(2) + (currency ? " " + currencies[currency] : "");

function value(data: FormData, key: string) {
  return String(data.get(key) ?? "").trim();
}

function currency(data: FormData, key: string): Currency {
  const unit = value(data, key);
  if (!(unit === "CNY" || unit === "USD" || unit === "EUR" || unit === "GBP")) throw new Error("请选择计价币种。");
  return unit;
}

// Native inputs validate the step. Parse decimal text directly so a re-confirmed
// amount never silently changes by one minor unit due to floating point rounding.
export function priceMinor(amount: string) {
  if (!/^\d+(?:\.\d{1,2})?$/.test(amount)) throw new Error("请使用非负金额，最多保留两位小数。");
  const [whole, fraction = ""] = amount.split(".");
  const minor = Number(whole + fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(minor)) throw new Error("金额太大，请重新核对。");
  return minor;
}

export function parseTerms(data: FormData, prefix: string): BotRankTerms {
  const field = (key: string) => value(data, prefix + key);
  const price = field("price");
  const cost = field("cost");
  if (field("quantity") && price && !field("unit")) throw new Error("同时指定数量和单价时，请说明计价单位。");
  if (!field("scope")) throw new Error("请写明每个方案的合作内容。");
  return {
    scope: field("scope"),
    ...(price || cost ? { currency: currency(data, prefix + "currency") } : {}),
    ...(price && { priceMinor: priceMinor(price) }),
    ...(cost && { agentCostMinor: priceMinor(cost) }),
    ...(field("quantity") && { quantity: Number(field("quantity")) }),
    ...(field("unit") && { unit: field("unit") }),
    ...(field("delivery") && { deliveryDays: Number(field("delivery")) }),
    ...(field("term") && { termDays: Number(field("term")) }),
    ...(field("quality") && { quality: field("quality") }),
    ...(field("payment") && { payment: field("payment") }),
    ...(field("service") && { afterSales: field("service") }),
  };
}

function CurrencySelect({ name, selected }: { name: string; selected?: Currency | undefined }) {
  return <label>币种<select name={name} defaultValue={selected ?? "CNY"}>
    {Object.entries(currencies).map(([code, label]) => <option value={code} key={code}>{label}</option>)}
  </select></label>;
}

export function Terms({ terms: t }: { terms: BotRankTerms }) {
  return <div className="v55-soft br-terms">
    <strong className="v55-pre">{t.scope}</strong>
    <dl className="br-facts">
      {t.priceMinor !== undefined && <div><dt>单价</dt><dd>{money(t.priceMinor, t.currency)}{t.unit && " / " + t.unit}</dd></div>}
      {t.quantity !== undefined && <div><dt>数量</dt><dd>{t.quantity} {t.unit}</dd></div>}
      {t.deliveryDays !== undefined && <div><dt>交期</dt><dd>{t.deliveryDays} 天</dd></div>}
      {t.termDays !== undefined && <div><dt>合作期限</dt><dd>{t.termDays} 天</dd></div>}
      {t.agentCostMinor !== undefined && <div><dt>助手费用</dt><dd>{money(t.agentCostMinor, t.currency)}</dd></div>}
      {t.quality && <div><dt>质量要求</dt><dd>{t.quality}</dd></div>}
      {t.payment && <div><dt>付款条件</dt><dd>{t.payment}</dd></div>}
      {t.afterSales && <div><dt>售后服务</dt><dd>{t.afterSales}</dd></div>}
    </dl>
  </div>;
}

function OfferForm({ view, confirm, busy }: { view: BotRankNegotiationView; confirm: Confirm; busy: boolean }) {
  const [choices, setChoices] = useState(1);
  const [error, setError] = useState("");
  return <form className="v55-form" onSubmit={e => {
    e.preventDefault();
    setError("");
    const data = new FormData(e.currentTarget);
    try {
      const proposals = Array.from({ length: choices }, (_, i) => parseTerms(data, i + "."));
      if (value(data, "mode") === "authorize") {
        const policy = { ...view.myPolicy, alternatives: proposals };
        confirm({ op: "policy", version: view.version, policy }, "授权以下试报方案",
          "替换原先授权给助手的方案。助手只能试报这些完整内容，正式确认仍需本人操作。", proposals);
      } else {
        const formal = value(data, "mode") === "formal";
        confirm({ op: "offer", version: view.version, formal, proposals },
          formal ? "发送正式方案" : "发送试探方案",
          "对方将看到以下所有条款。发送后会替换上一轮方案，之前的确认随之失效。", proposals);
      }
    } catch (err) { setError(err instanceof Error ? err.message : "请检查方案。"); }
  }}>
    {Array.from({ length: choices }, (_, i) => <fieldset className="br-stack" key={i}>
      <legend>方案 {i + 1}</legend>
      <label>合作内容<textarea name={i + ".scope"} maxLength={240} rows={2} required
        placeholder="约定要交付什么，或写下你希望交换的条件" /></label>
      <div className="br-grid">
        <label>单价<input name={i + ".price"} type="number" min={0} step="0.01" /></label>
        <CurrencySelect name={i + ".currency"} />
        <label>数量<input name={i + ".quantity"} type="number" min={1} /></label>
        <label>计价单位<input name={i + ".unit"} maxLength={20} placeholder="件、小时、次" /></label>
        <label>交期（天）<input name={i + ".delivery"} type="number" min={1} /></label>
        <label>合作期限（天）<input name={i + ".term"} type="number" min={1} /></label>
      </div>
      <details>
        <summary>质量、付款和服务</summary>
        <div className="br-stack">
          <label>质量要求<input name={i + ".quality"} maxLength={120} /></label>
          <label>付款条件<input name={i + ".payment"} maxLength={120} /></label>
          <label>售后服务<input name={i + ".service"} maxLength={120} /></label>
          <label>助手费用（同一币种）<input name={i + ".cost"} type="number" min={0} step="0.01" /></label>
        </div>
      </details>
    </fieldset>)}
    <div className="v55-row">
      {choices < 4 && <button type="button" onClick={() => setChoices(choices + 1)}><Plus /> 增加备选方案</button>}
      {choices > 1 && <button type="button" onClick={() => setChoices(choices - 1)}>移除最后一个方案</button>}
    </div>
    <label>处理方式<select name="mode">
      <option value="explore">试探性方案，仅供讨论</option>
      <option value="formal">正式方案，双方可确认</option>
      <option value="authorize">仅授权助手试报，暂不发送</option>
    </select></label>
    {error && <p className="v55-alert" role="alert">{error}</p>}
    <button disabled={busy} className="v55-primary">核对方案</button>
  </form>;
}

function PrivatePolicy({ view, confirm, busy }: { view: BotRankNegotiationView; confirm: Confirm; busy: boolean }) {
  const [error, setError] = useState("");
  const prior = view.myPolicy;
  const major = (v?: number) => v !== undefined ? (v / 100).toFixed(2) : "";
  return <details>
    <summary><LockKeyhole /> 我的协商限制与容量</summary>
    <form className="v55-form" onSubmit={e => {
      e.preventDefault();
      setError("");
      const data = new FormData(e.currentTarget);
      const field = (key: string) => value(data, key);
      try {
        if (!!field("key") !== !!field("capacity")) throw new Error("请同时填写资源名称和可用容量。");
        const policy: BotRankPrivatePolicy = {
          ...(prior?.required && { required: prior.required }),
          ...(prior?.alternatives && { alternatives: prior.alternatives }),
          ...(field("min") || field("max") || field("cost") ? { currency: currency(data, "currency") } : {}),
          ...(field("min") && { minPriceMinor: priceMinor(field("min")) }),
          ...(field("max") && { maxPriceMinor: priceMinor(field("max")) }),
          ...(field("minQty") && { minQuantity: Number(field("minQty")) }),
          ...(field("maxQty") && { maxQuantity: Number(field("maxQty")) }),
          ...(field("cost") && { maxAgentCostMinor: priceMinor(field("cost")) }),
          ...(field("days") && { maxDeliveryDays: Number(field("days")) }),
          ...(field("key") && { resource: { key: field("key"), capacity: Number(field("capacity")),
            meter: field("meter") === "quantity" ? "quantity" : "slot" } }),
        };
        confirm({ op: "policy", version: view.version, policy }, "保存私有限制",
          "以这次填写为准，留空的限制将移除。对方看不到这些限制。现有的试报授权会保留。");
      } catch (err) { setError(err instanceof Error ? err.message : "请检查限制。"); }
    }}>
      <small>仅用于检查方案。相同资源请使用同一个名称，双方确认后才占用容量。</small>
      <div className="br-grid">
        <label>最低单价<input type="number" min={0} step="0.01" name="min" defaultValue={major(prior?.minPriceMinor)} /></label>
        <label>最高单价<input type="number" min={0} step="0.01" name="max" defaultValue={major(prior?.maxPriceMinor)} /></label>
        <CurrencySelect name="currency" selected={prior?.currency} />
        <label>助手费用上限<input type="number" min={0} step="0.01" name="cost" defaultValue={major(prior?.maxAgentCostMinor)} /></label>
        <label>最小数量<input type="number" min={1} name="minQty" defaultValue={prior?.minQuantity} /></label>
        <label>最大数量<input type="number" min={1} name="maxQty" defaultValue={prior?.maxQuantity} /></label>
        <label>最长交期（天）<input type="number" min={1} name="days" defaultValue={prior?.maxDeliveryDays} /></label>
        <label>资源名称<input name="key" maxLength={64} defaultValue={prior?.resource?.key} /></label>
        <label>可用容量<input type="number" min={1} name="capacity" defaultValue={prior?.resource?.capacity} /></label>
        <label>占用方式<select name="meter" defaultValue={prior?.resource?.meter}>
          <option value="slot">每单一个名额</option><option value="quantity">按方案数量</option>
        </select></label>
      </div>
      {error && <p className="v55-alert" role="alert">{error}</p>}
      <button disabled={busy}>更新限制</button>
    </form>
  </details>;
}

function RoundSummary({ round, view, confirm, busy, waitingForSample }: {
  waitingForSample?: boolean;
  round: Round; view: BotRankNegotiationView; confirm?: Confirm; busy: boolean;
}) {
  return <section className="br-stack">
    <h3>{round.mine ? "我" : "对方"}{round.source === "agent" && "的助手"} · 第 {round.round} 轮{round.formal ? "正式方案" : "试探方案"}</h3>
    <small>{when(round.at)}</small>
    {round.proposals.map(({ terms, hash }) => {
      const selected = view.selectedHash === hash;
      const ready = view.state === "open" && !view.confirmedByMe && round.formal && (!view.selectedHash || selected);
      return <div key={hash}>
        <Terms terms={terms} />
        {selected && <small><CheckCircle2 /> {view.confirmedByMe ? "我已确认" : "等待我确认"} · {view.confirmedByPeer ? "对方已确认" : "等待对方确认"}</small>}
        {confirm && ready && <button type="button" disabled={busy || waitingForSample} className="v55-primary"
          onClick={() => confirm({ op: "confirm", version: view.version, hash }, "确认此方案",
            "请再次核对以下条款。双方确认同一方案后，将按约定锁定已设置的容量。", [terms])}>选择此方案</button>}
        {confirm && selected && view.state === "confirmed" && !view.completedByMe &&
          <button type="button" disabled={busy} className="v55-primary"
            onClick={() => confirm({ op: "complete", version: view.version, hash }, "确认实际履约",
              "请在实际完成合作后验收。双方都验收后会记录本次履约结果。", [terms])}>验收合作</button>}
      </div>;
    })}
  </section>;
}

type SampleChange = "sent" | "received";
type SampleRequest = (op: "view" | SampleChange) => Promise<RankView["sample"]>;

export function BotRankNegotiation({ alias, view, act, close, error, busy, requestSample, rules }: {
  rules: CircleBotRankPolicy | undefined;
  alias: string; view: BotRankNegotiationView; act: Act; close: () => void; error: string; busy: boolean;
  requestSample?: SampleRequest | undefined;
}) {
  const [sample, setSample] = useState<RankView["sample"]>();
  const [change, setChange] = useState<SampleChange>();
  const [pending, setPending] = useState<{
    action: BotRankNegotiationAction; label: string; message: string; terms: readonly BotRankTerms[];
  }>();
  const confirm: Confirm = (action, label, message, terms = []) => setPending({ action, label, message, terms });
  const last = view.rounds.at(-1);
  const alternatives = view.myPolicy?.alternatives;
  const open = view.state === "open";
  const more = view.rounds.length < view.maxRounds && view.budgetUsed < view.tokenBudget;
  const canUpdateSample = open || view.state === "confirmed";
  const waitingForSample = !!(open && requestSample && rules?.requireSample && !sample?.received);
  return <Sheet title={"与「" + alias + "」协商"} close={close} busy={busy} error={pending || change ? "" : error}>
    <div className="v55-form">
      <div className="v55-between">
        <span className="v55-pill" data-tone={open ? "amber" : "green"}>{status[view.state]}</span>
        <button type="button" className="v55-link" disabled={busy} onClick={() => void act({ op: "view" })}><RefreshCw /> 刷新协商</button>
      </div>
      {open && <small><Clock3 /> 截至 {when(view.expiresAt)} · 已用 {view.rounds.length}/{view.maxRounds} 轮 · 预算 {view.budgetUsed}/{view.tokenBudget}</small>}
      {waitingForSample && <p className="v55-quote">本圈要求先寄样并确认收样。请在下方查看或刷新寄样记录后再确认方案。</p>}
      {open && rules?.requireReceiptHistory && <small>本圈要求供方有同领域、同类任务的双方验收记录，助手才能试报。双方也可亲自协商。</small>}
      {last ? <RoundSummary round={last} view={view} busy={busy} confirm={confirm} waitingForSample={waitingForSample} />
        : <p>还没有收到或发出方案。你可以先提出条件，对方可以回复其他方案。</p>}
      {view.state === "confirmed" && <p className="v55-quote">{view.completedByMe ? "我已验收，等待对方。" :
        view.completedByPeer ? "对方已验收，请核对实际交付。" : "双方已认可同一方案。实际完成后请分别验收。"}</p>}
      {view.receiptHash && <details><summary>查看双方回执摘要</summary><small>{view.receiptHash}</small></details>}
      {requestSample && <section className="br-stack br-divider" aria-label="寄样记录">
        <div className="v55-between">
          <h3>寄样记录</h3>
          <button type="button" disabled={busy} className="v55-link"
            onClick={() => void requestSample("view").then(setSample)}>{sample ? "刷新寄样记录" : "查看寄样记录"}</button>
        </div>
        {sample && <>
          <p role="status">{sample.received ? "需方已确认收到样品" : sample.sent ? "供方已发出样品，等待需方签收" : "尚未记录寄样"}</p>
          <small>仅记录双方本人的声明，平台未核验物流。样品签收不代表订单验收。</small>
          {canUpdateSample && sample.role === "supply" && !sample.sent &&
            <button type="button" disabled={busy} onClick={() => setChange("sent")}>记录寄出样品</button>}
          {canUpdateSample && sample.role === "demand" && sample.sent && !sample.received &&
            <button type="button" disabled={busy} onClick={() => setChange("received")}>记录收到样品</button>}
        </>}
      </section>}
      {view.rounds.length > 1 && <details>
        <summary>查看之前的 {view.rounds.length - 1} 轮</summary>
        {view.rounds.slice(0, -1).reverse().map(round => <RoundSummary key={round.round} round={round} view={view} busy={busy} />)}
      </details>}
      {open && <>
        {more ? <details open={!last} key={"offer" + view.version}>
          <summary>{last ? "提出其他方案" : "起草方案"}</summary>
          <OfferForm view={view} confirm={confirm} busy={busy} />
        </details> : <p>可用轮次或预算已耗尽，无法继续报价。</p>}
        <PrivatePolicy key={"limits" + view.version} view={view} confirm={confirm} busy={busy} />
        {!!alternatives?.length && <div className="v55-row">
          <button type="button" disabled={busy || !more} onClick={() => confirm(
            { op: "delegate", version: view.version }, "请助手试报", "助手会从已授权的方案中发送尚未使用的备选。", alternatives
          )}>请助手试报</button>
          <button type="button" disabled={busy} onClick={() => confirm(
            { op: "takeover", version: view.version }, "由我接管", "停止委托，后续由你本人处理。"
          )}>由我接管</button>
        </div>}
        <button type="button" className="v55-link" disabled={busy} onClick={() => confirm(
          { op: "stop", version: view.version }, "终止协商", "双方将无法继续本次协商。"
        )}>终止协商</button>
      </>}
    </div>
    {pending && <ConfirmSheet title="核对协商操作" label={pending.label} busy={busy} error={error}
      close={() => setPending(undefined)} confirm={() => void act(pending.action).then(saved => { if (saved) setPending(undefined); })}>
      <p>{pending.message}</p>
      {pending.terms.map((t, index) => <Terms key={index} terms={t} />)}
    </ConfirmSheet>}
    {change && requestSample && <ConfirmSheet title="核对寄样记录" busy={busy} error={error}
      label={change === "sent" ? "确认已寄出" : "确认已收到"} close={() => setChange(undefined)}
      confirm={() => void requestSample(change).then(result => {
        if (result) { setSample(result); setChange(undefined); }
      })}>
      <p>{change === "sent" ? "请在实际寄出样品后确认。" : "请在实际收到样品后确认。"}对方可以查看这条声明，平台未核验物流。</p>
    </ConfirmSheet>}
  </Sheet>;
}
