import { useState } from "react";
import { Copy, LockKeyhole } from "lucide-react";
import type {
  BotRankAllocation, BotRankComparison, BotRankWeights, RankAction, RankCard, RankListing, RankView,
} from "@botcamp/contracts";
import { Sheet } from "./OpportunityKit.js";
import { fieldName } from "./BotRankDraft.js";

type ToolProps = {
  run: (action: RankAction) => Promise<RankView | undefined>;
  busy: boolean;
  error: string;
};

const criteria = { balanced: "综合优先", cheapest: "成本最低", fastest: "交付最快", safest: "风险最低" };

export function PlanComparison({ data, comparison, weights, choose, busy }: {
  data: RankView; comparison: BotRankComparison; weights: BotRankWeights | undefined;
  choose: (weights: BotRankWeights) => void; busy: boolean;
}) {
  if (!comparison.choices.length) return null;
  return <section className="v55-panel br-stack">
    <div className="v55-between">
      <h2>选择适合你的方案</h2>
      <label>侧重
        <select aria-label="比较侧重" value={weights?.costMinor === 4 ? "cost" : weights?.deliveryDays === 4 ? "time" : "both"}
          disabled={busy} onChange={e => choose(e.target.value === "cost" ? { costMinor: 4, deliveryDays: 1 } :
            e.target.value === "time" ? { costMinor: 1, deliveryDays: 4 } : {})}>
          <option value="both">综合考虑</option><option value="cost">优先控制成本</option><option value="time">优先尽快交付</option>
        </select>
      </label>
    </div>
    <small>根据已披露的信息比较。价差和交期差以综合优先方案为基准。</small>
    {comparison.choices.map(item => {
      const card = data.cards.find(c => c.matchId === item.id);
      if (!card || card.external || card.status !== "SATISFIED") return null;
      const cents = item.extraCostMinor;
      const days = item.extraDays;
      return <div className="br-line" key={item.id}>
        <div><strong>{card.alias}</strong><p>{card.summary}</p></div>
        <div><b>{item.reasons.map(key => criteria[key]).join(" · ")}</b>
          {cents !== undefined && cents !== 0 && <p>{cents > 0 ? "多付 " : "节省 "}{(Math.abs(cents) / 100).toFixed(2)} {card.facts.currency}</p>}
          {days !== undefined && days !== 0 && <p>{days > 0 ? "延后 " : "提前 "}{Math.abs(days)} 天交付</p>}
        </div>
      </div>;
    })}
  </section>;
}

export function Assignment({ cards, close, run, busy, error }: ToolProps & { cards: RankCard[]; close: () => void }) {
  const candidates = cards.filter(card => card.status === "SATISFIED" && !card.external);
  const [limit, setLimit] = useState(Math.min(candidates.length, 3));
  const [selection, setSelection] = useState(() => candidates.map(card => card.matchId));
  const [result, setResult] = useState<BotRankAllocation>();
  return <Sheet title="安排多个名额" busy={busy} error={error} close={close}>
    <form className="v55-form" onSubmit={e => {
      e.preventDefault();
      setResult(undefined);
      void run({ kind: "arrange", capacity: limit, matchIds: selection }).then(next => setResult(next?.allocation));
    }}>
      <p>根据最新匹配条件预排名额，同一人只占一个名额。不会发出邀请或锁定对方时间。</p>
      <label>需要的人数<input type="number" min={1} max={candidates.length} disabled={busy} required value={limit}
        onChange={e => { setLimit(Number(e.target.value)); setResult(undefined); }} /></label>
      <fieldset className="br-stack" disabled={busy}>
        <legend>可选对象</legend>
        {candidates.map(item => <label key={item.matchId} className="v55-check">
          <input type="checkbox" checked={selection.includes(item.matchId)}
            onChange={e => {
              setSelection(e.target.checked ? [...selection, item.matchId] : selection.filter(id => id !== item.matchId));
              setResult(undefined);
            }} />
          {item.alias} · {item.summary}
        </label>)}
      </fieldset>
      <button className="v55-primary" disabled={busy || !selection.length}>生成建议</button>
      {result && <section className="v55-quote" role="status">
        <strong>建议安排 {result.units} 人</strong>
        {result.assignments.map(assignment => {
          const person = candidates.find(item => item.matchId === assignment.right);
          return person && <p key={assignment.right}>{person.alias} · {person.summary}</p>;
        })}
      </section>}
    </form>
  </Sheet>;
}

function CopyBox({ title, text }: { title: string; text: string }) {
  const [status, setStatus] = useState("");
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setStatus("已复制"); }
    catch { setStatus("请选中上方内容手动复制。"); }
  };
  return <div className="br-stack">
    <label>{title}<textarea aria-label={title} readOnly rows={2} value={text} onFocus={e => e.currentTarget.select()} /></label>
    <div className="v55-row">
      <button type="button" onClick={() => void copy()}><Copy /> 复制{title}</button>
      <small role="status">{status}</small>
    </div>
  </div>;
}

export function Exchange({ current, close, run, busy, error, revokeOnly }: ToolProps & {
  revokeOnly: boolean;
  current: RankListing | undefined; close: (changed: boolean) => void;
}) {
  const [issuer, setIssuer] = useState("");
  const [action, setAction] = useState<"export" | "import" | "revokeExport">("import");
  const [letter, setLetter] = useState("");
  const [received, setReceived] = useState("");
  return <Sheet title={revokeOnly ? "撤销介绍信" : "交换介绍信"} busy={busy} error={error} close={() => close(!!received)}>
    <div className="v55-form">
      {revokeOnly ? <p>本圈不开放外部介绍。可生成撤销信或导入对方发来的撤销信。</p> : <>
      <p>通过你信任的渠道，与其他圈子或服务的成员互换公开接收码。请独立确认对方身份。</p>
      {issuer ? <CopyBox title="我的接收码" text={issuer} /> : <button disabled={busy} onClick={() => {
        void run({ kind: "identity" }).then(next => setIssuer(next?.issuer ?? ""));
      }}>获取我的公开接收码</button>}</>}
      <label>操作<select value={action} disabled={busy}
        onChange={e => { setAction(e.target.value as typeof action); setLetter(""); }}>
        <option value="import">{revokeOnly ? "接收撤销信" : "接收介绍信或撤销信"}</option>
        {!revokeOnly && <option value="export" disabled={!current}>介绍我的当前需求</option>}
        <option value="revokeExport" disabled={!current}>撤销已发出的介绍信</option>
      </select></label>
      {action === "import" ? <form className="br-stack" onSubmit={e => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        void run({ kind: "import", issuer: String(data.get("issuer")).trim(),
          envelope: String(data.get("letter")).trim(), confirmed: true }).then(next => {
          if (next) setReceived(next.notice ?? "已接收，再次匹配时生效。");
        });
      }}>
        <label>发送方接收码<input name="issuer" maxLength={80} required /></label>
        <label>收到的信件<textarea name="letter" required rows={3} maxLength={32000} /></label>
        {!revokeOnly && <small>仅你可见，外部介绍需另行核对。不会自动建立联系。</small>}
        <button className="v55-primary" disabled={busy}>确认导入</button>
        {received && <p role="status">{received}</p>}
      </form> : current && <form key={action} className="br-stack" onSubmit={e => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        setLetter("");
        void run({ kind: action, audience: String(data.get("recipient")).trim(),
          intentId: current.intentId, confirmed: true }).then(next => {
          setLetter(next?.envelope ?? "");
          if (next?.issuer) setIssuer(next.issuer);
        });
      }}>
        <div className="v55-soft">
          <strong>{current.alias} · {current.summary}</strong>
          <p>已公开字段 · {current.disclosed.map(fieldName).join("、") || "无"}</p>
        </div>
        <label>接收方接收码<input name="recipient" maxLength={80} required onChange={() => setLetter("")} /></label>
        <small><LockKeyhole /> {action === "export" ?
          "内容有签名，但未加密。只向指定对象私下发送，最长有效 24 小时。原始需求和工作记录不随信发出。" :
          "需要把撤销信交给原接收方导入。已保存的副本无法收回。"}</small>
        <button className="v55-primary" disabled={busy}>{action === "export" ? "授权生成介绍信" : "生成撤销信"}</button>
        {letter && <CopyBox key={letter} title={action === "export" ? "介绍信" : "撤销信"} text={letter} />}
      </form>}
      {!current && !revokeOnly && <small>发布需求后，可为当前需求生成介绍信。</small>}
    </div>
  </Sheet>;
}
