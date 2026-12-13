import { useState } from "react";
import { CheckCircle2, ChevronRight, RefreshCw } from "lucide-react";
import { previewCapabilities } from "@botcamp/contracts";
import type { BotRankNegotiationView, CapabilityProfile, RankAction, RankView } from "@botcamp/contracts";
import { ConfirmSheet, Sheet, when } from "./OpportunityKit.js";
import { Terms } from "./BotRankNegotiation.js";

type Items = NonNullable<RankView["agreements"]>;
type Finish = Extract<RankAction, { kind: "agreement" | "attest" | "revokeAttestation" }>;
const contributionLabels: Record<CapabilityProfile["contribution"], string> = {
  individual: "对方本人负责", team: "对方团队完成", agent: "对方助手独立完成", participant: "对方参与",
};

export function Agreements({ initial, run, close, busy, error }: {
  initial: Items;
  run: (action: RankAction) => Promise<RankView | undefined>;
  close: () => void;
  busy: boolean;
  error: string;
}) {
  const [items, setItems] = useState(initial);
  const [current, setCurrent] = useState<BotRankNegotiationView>();
  const [pending, setPending] = useState<Finish>();
  const [notice, setNotice] = useState("");
  const item = items.find(row => row.matchId === current?.matchId);
  // Never project the negotiation history, alternative offers or policy here,
  // even if an older server included them. Only the signed choice is relevant.
  const signed = current?.rounds.flatMap(round => round.formal ? round.proposals : [])
    .find(proposal => proposal.hash === current.selectedHash);
  const skills = signed ? [...new Set(previewCapabilities(signed.terms.scope).map(profile => profile.name))] : [];

  async function list() {
    const response = await run({ kind: "agreements" });
    if (response?.agreements) setItems(response.agreements);
  }

  async function view(matchId: string) {
    setNotice("");
    const result = await run({ kind: "agreement", matchId, action: { op: "view" } });
    if (result?.negotiation?.matchId === matchId) setCurrent(result.negotiation);
  }

  async function commit(change: Finish) {
    const response = await run(change);
    if (!response) return;
    setPending(undefined);
    if (response.negotiation?.matchId === change.matchId) setCurrent(response.negotiation);
    if (response.agreements) setItems(response.agreements);
    else await list();
    setNotice(change.kind === "attest" ? "已向合作方出具证明。" :
      change.kind === "revokeAttestation" ? "合作证明已撤销。" : "已记录本次验收。");
  }

  return <Sheet title={current ? "协议与履约" : "已确认的协议"} close={close} busy={busy} error={pending ? "" : error}>
    {!current ? <div className="v55-form">
      <p>这里只展示你和合作方已确认的协议。需求到期、撤回或退出圈子后，仍可在这里验收。</p>
      {!items.length && <div className="v55-empty">还没有双方确认的协议。</div>}
      {items.map(row => <button type="button" className="v55-list-item" key={row.matchId} disabled={busy}
        onClick={() => void view(row.matchId)}>
        <span><strong>{row.scope}</strong>
          <small>{when(row.at)} · {row.state === "completed" ? "双方已验收" : row.completedByMe ? "等待对方验收" : "待我验收"}
            {row.issued && " · 已出具证明"}</small></span>
        <ChevronRight />
      </button>)}
    </div> : <div className="v55-form">
      <div className="v55-between">
        <button type="button" className="v55-link" disabled={busy} onClick={() => {
          setCurrent(undefined);
          void list();
        }}>协议列表</button>
        <button type="button" className="v55-link" disabled={busy} onClick={() => void view(current.matchId)}>
          <RefreshCw /> 刷新协议
        </button>
      </div>
      {notice && <p role="status">{notice}</p>}
      {signed && current.confirmedByMe && current.confirmedByPeer ? <>
        <Terms terms={signed.terms} />
        <p className="br-pass"><CheckCircle2 /> {current.state === "completed" ? "双方已验收" :
          current.completedByMe ? "我已验收，等待对方。" : current.completedByPeer ? "对方已验收，请核对实际交付。" : "双方已确认，请在交付后验收。"}</p>
        {current.receiptHash && <details><summary>查看双方回执摘要</summary><small>{current.receiptHash}</small></details>}
        {current.state === "confirmed" && !current.completedByMe && <button disabled={busy} className="v55-primary"
          onClick={() => setPending({ kind: "agreement", matchId: current.matchId, confirmed: true,
            action: { op: "complete", hash: signed.hash, version: current.version } })}>验收合作</button>}
        {item?.issued ? <div className="br-stack br-divider">
          <h3>已为对方出具合作证明</h3>
          <p>{item.issued.skill} · {contributionLabels[item.issued.contribution]}</p>
          <button disabled={busy} onClick={() => setPending({
            kind: "revokeAttestation", matchId: current.matchId, confirmed: true,
          })}>撤销合作证明</button>
        </div> : current.state === "completed" && skills.length > 0 && <details>
          <summary>为对方出具合作证明</summary>
          <form className="v55-form" onSubmit={e => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            setPending({ kind: "attest", matchId: current.matchId, confirmed: true,
              skill: String(form.get("skill")), contribution: form.get("contribution") as CapabilityProfile["contribution"] });
          }}>
            <label>对方的能力<select name="skill" required>
              {skills.map(name => <option key={name}>{name}</option>)}
            </select></label>
            <label>对方的实际分工<select name="contribution" required defaultValue="">
              <option disabled value="">请选择实际分工</option>
              {Object.entries(contributionLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select></label>
            <button disabled={busy}>核对合作证明</button>
          </form>
        </details>}
      </> : <p role="alert">未能核对双方确认的条款，请刷新协议。</p>}
    </div>}
    {pending && <ConfirmSheet busy={busy} error={error} close={() => setPending(undefined)} confirm={() => void commit(pending)}
      title={pending.kind === "agreement" ? "已完成实际交付？" : pending.kind === "attest" ? "为合作方出具证明？" : "撤销合作证明？"}
      label={pending.kind === "agreement" ? "确认实际履约" : pending.kind === "attest" ? "确认出具" : "确认撤销证明"}>
      {pending.kind === "agreement" ? <>
        <p>请在核对交付后验收，双方都验收后将记录本次履约。</p>
        {signed && <Terms terms={signed.terms} />}
      </> : pending.kind === "attest" ? <>
        <strong>{pending.skill} · {contributionLabels[pending.contribution]}</strong>
        <p>同意对方在不同圈子展示这项能力、分工和验收日期。不会附带合同条款。</p>
      </> : <p>对方将不能再使用该证明。引用它的智能匹配需求将一并撤回，已经保存的副本无法收回。</p>}
    </ConfirmSheet>}
  </Sheet>;
}
