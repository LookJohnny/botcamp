import { useState } from "react";
import { ArrowLeft, ArrowRight, Eye, LockKeyhole, Save } from "lucide-react";
import type { V55Audience, V55Field, V55Identity, V55Intent, V55IntentInput,
  V55Mode, V55Sharing, V55Term } from "@botcamp/contracts";
import type { CircleSummaryView } from "../types.js";
import type { LocalGoal } from "./opportunity-memory.js";
import { Sheet, modes, terms, when } from "./OpportunityKit.js";

export const audiences: Record<V55Audience, string> = {
  matching: "仅平台匹配", person: "指定一位伙伴", circle: "指定圈子", members: "平台成员", public: "允许公开浏览",
};
export const circleAudiences: Record<V55Audience, string> = {
  matching: "仅平台匹配", person: "指定圈内伙伴", circle: "仅向圈内匹配对象展示",
  members: "圈内成员匹配", public: "允许圈内成员浏览",
};
// Managed circles omit the owner's handle. The short code still distinguishes identical names.
export function circleLabel(circle: CircleSummaryView) {
  const identity = circle.managed || !circle.creator_handle || circle.creator_handle === "unknown"
    ? "#" + circle.circle_id.slice(-6) : "@" + circle.creator_handle;
  return circle.title + " · " + identity;
}

const identities: Record<V55Identity, string> = {
  alias: "始终使用化名", accepted: "双方接受后", invitation: "发出邀请时", recommendation: "推荐时",
};
const fields: Record<V55Field, string> = {
  goal: "合作目标", offers: "我能提供", needs: "我希望得到", availability: "可投入的时间", proof: "可引用的经验",
};
const fieldKeys = Object.keys(fields) as V55Field[];
const visible: V55Field[] = ["goal", "offers", "needs", "availability"];
const growthIdeas = [
  { label: "先有人来试用", goal: "邀请真实团队试用产品，共办一场实操活动", mode: "workshop", need: "试用团队" },
  { label: "试完愿意留下", goal: "观察新团队第一次使用产品的卡点，设计留存实验", mode: "diagnosis", need: "体验诊断" },
  { label: "寻找长期负责人", goal: "寻找长期负责增长的伙伴，一起制定实验计划", mode: "cofound", need: "长期增长负责人" },
] as const;

export function draftGoal(original = "", intent?: V55Intent): LocalGoal {
  return {
    ...(intent?.circleId ? { circleId: intent.circleId } : {}),
    id: intent?.intentId ?? crypto.getRandomValues(new Uint32Array(4)).join("-"), original,
    goal: intent?.goal ?? "", offers: intent?.offers.join("、") ?? "", needs: intent?.needs.join("、") ?? "",
    modes: intent ? [...intent.modes] : [], term: intent?.term ?? "either",
    alias: intent?.alias ?? "", availability: intent?.availability ?? "", proof: intent?.proof ?? "",
  };
}

function splitTags(value: string) {
  return [...new Set(value.split(/[、，,；;\n]/u).map((s) => s.trim()).filter(Boolean))];
}

function toggle<T>(values: readonly T[], value: T): T[] {
  return values.includes(value) ? values.filter((v) => v !== value) : [...values, value];
}

type IdeaLabel = (typeof growthIdeas)[number]["label"];
type EditorState = {
  draft: LocalGoal;
  ideas?: { labels: IdeaLabel[]; snapshot: Pick<LocalGoal, "goal" | "needs" | "modes" | "term"> };
};

export function toggleGrowthIdea({ draft, ideas }: EditorState, label: IdeaLabel): EditorState {
  const labels = toggle(ideas?.labels ?? [], label);
  if (ideas && !labels.length) return { draft: { ...draft, ...ideas.snapshot } };
  const { goal, needs, modes, term } = draft;
  const selected = growthIdeas.filter((idea) => labels.includes(idea.label));
  return {
    ideas: { labels, snapshot: ideas?.snapshot ?? { goal, needs, modes, term } },
    draft: {
      ...draft,
      goal: selected.map((idea) => idea.goal).join("；"),
      needs: selected.map((idea) => idea.need).join("、"),
      modes: selected.map((idea) => idea.mode),
      term: selected.length === 1 && selected[0]?.mode === "cofound" ? "long" : "either",
    },
  };
}

function sameScope(first: V55Sharing, second: V55Sharing) {
  const keys = (values: readonly V55Field[]) => [...values].sort().join();
  return first.audience === second.audience && first.target === second.target
    && first.prechat === second.prechat && first.identity === second.identity
    && Date.parse(first.expiresAt) === Date.parse(second.expiresAt) && keys(first.relay) === keys(second.relay)
    && (!first.prechat || keys(first.assistantFields ?? first.relay) === keys(second.assistantFields ?? second.relay));
}

/** The server may return a pre-existing record for an identical publish. */
export function publishedGoalId(input: V55IntentInput, intents: readonly V55Intent[]) {
  return input.intentId ?? intents.find((i) => input.circleId === i.circleId && sameScope(input.sharing, i.sharing)
    && i.alias === input.alias && i.term === input.term && i.modes.join() === input.modes.join()
    && i.goal === input.goal && i.availability === input.availability && (i.proof ?? "") === (input.proof ?? "")
    && JSON.stringify(i.offers) === JSON.stringify(input.offers) && JSON.stringify(i.needs) === JSON.stringify(input.needs)
  )?.intentId;
}

/** Explicit allowlist. Do not spread a LocalGoal into an API payload. */
export function sharedGoal(draft: LocalGoal, sharing: V55Sharing, previous?: V55Intent): V55IntentInput {
  const circleId = previous?.circleId ?? draft.circleId;
  return {
    ...(circleId ? { circleId } : {}),
    ...(previous ? { intentId: previous.intentId, version: previous.version } : {}),
    alias: draft.alias.trim(), term: draft.term, modes: draft.modes,
    goal: draft.goal.trim(), offers: splitTags(draft.offers), needs: splitTags(draft.needs),
    availability: draft.availability.trim(), ...(draft.proof.trim() ? { proof: draft.proof.trim() } : {}),
    sharing, confirmed: true,
  };
}

function validation(draft: LocalGoal) {
  if (!draft.goal.trim()) return "请写一句希望达成的结果。";
  const offers = splitTags(draft.offers);
  const needs = splitTags(draft.needs);
  if (!offers.length || !needs.length) return "请分别写下能提供的资源和希望得到的帮助。";
  if (offers.length > 8 || needs.length > 8 || [...offers, ...needs].some((s) => s.length > 80)) {
    return "供需各限 8 项，每项最多 80 字。";
  }
  if (!draft.modes.length) return "请至少选择一种合作方式。";
  if (draft.term === "short" && draft.modes.every((m) => m === "cofound")) return "长期共建需要选择长期合作或长短期都行。";
  if (!draft.alias.trim()) return "请设置这次合作使用的化名。";
  return "";
}

export function IntentEditor({ initial, previous, circles, close, publish, keep, busy, error, displayName }: {
  initial: LocalGoal; previous: V55Intent | undefined; circles: readonly CircleSummaryView[];
  close: () => void; publish: (input: V55IntentInput, draft: LocalGoal) => void;
  keep: (draft: LocalGoal) => void; busy: boolean; error: string; displayName: string;
}) {
  const [{ draft, ideas }, setEditor] = useState<EditorState>({ draft: initial });
  const update = (patch: Partial<LocalGoal>) => setEditor((old) => ({ ...old, draft: { ...old.draft, ...patch } }));
  const [step, setStep] = useState<"edit" | "scope" | "confirm">("edit");
  const [warning, setWarning] = useState("");
  const [ok, setOk] = useState(false);
  const old = previous?.sharing;
  const circleId = previous?.circleId ?? initial.circleId;
  const circle = circleId ? circles.find(c => c.circle_id === circleId) : undefined;
  const labels = circleId ? circleAudiences : audiences;
  const [audience, setAudience] = useState<V55Audience | "local">(old?.audience ?? "local");
  const [target, setTarget] = useState(old?.target ?? "");
  const [identity, setIdentity] = useState<V55Identity>(old?.identity ?? "alias");
  const [relay, setRelay] = useState<readonly V55Field[]>(old?.relay ?? visible);
  const [assistant, setAssistant] = useState<readonly V55Field[]>(old?.assistantFields ?? old?.relay ?? visible);
  const [prechat, setPrechat] = useState(old?.prechat ?? false);
  const [expiresAt, setExpiresAt] = useState(old?.expiresAt ?? new Date(Date.now() + 30 * 86400000).toISOString());
  const [viewer, setViewer] = useState<"peer" | "assistant" | "platform">("peer");
  const peerVisible = audience !== "matching" && audience !== "local";
  const allowedPrechat = peerVisible && prechat;
  const scope: V55Sharing = {
    audience: audience === "local" ? "matching" : audience, expiresAt,
    ...(audience === "circle" && circleId ? { target: circleId } :
      audience === "person" ? { target: target.trim().replace(/^@/, "") } : {}),
    identity: peerVisible ? identity : "alias", prechat: allowedPrechat,
    relay: peerVisible ? relay : [], assistantFields: allowedPrechat ? assistant : [],
  };
  const selected = sharedGoal(draft, scope, previous);
  const scopeName = audience === "person" ? "@" + scope.target : labels[scope.audience];
  const shown = viewer === "platform" ? fieldKeys : viewer === "peer" ? scope.relay : scope.assistantFields ?? [];
  const scopeChanged = previous && !sameScope(previous.sharing, scope);
  const fieldsChanged = previous ? fieldKeys.filter((k) => JSON.stringify(selected[k] ?? "") !== JSON.stringify(previous[k] ?? "")) : [];
  const previousTags = previous && (previous.alias !== draft.alias || previous.term !== draft.term ||
    previous.modes.join() !== draft.modes.join());

  function advance() {
    setWarning("");
    setOk(false);
    if (step === "edit") {
      const message = validation(draft);
      if (message) return setWarning(message);
      setStep("scope");
    } else if (step === "scope") {
      if (audience === "local") return keep(draft);
      if ((audience === "person" && !scope.target) || (audience === "circle" && !circle)) {
        return setWarning("请选择有效的接收对象。");
      }
      if (Date.parse(expiresAt) <= Date.now()) return setWarning("请重新设置有效期。");
      setViewer(peerVisible ? "peer" : "platform");
      setStep("confirm");
    } else if (ok) publish(selected, draft);
  }
  const shortcuts = !previous && (!!ideas || /cmo|增长|试用|留存|获客/i.test(draft.original));
  return <Sheet title={step === "edit" ? previous ? "编辑目标" : "写下合作目标"
    : step === "scope" ? "谁能看到什么" : "确认分享内容"} close={close} busy={busy} error={error}>
    <div className="v55-form" key={step}>
      {circleId && <p className="v55-soft">
        <b>{circle ? circleLabel(circle) : "正在确认圈子资格"}</b>
        <br />此目标仅在该圈内匹配，原话和未发布的草稿留在本机。
      </p>}
      {step === "edit" && <>
        <div className="v55-soft">
          <label><span><LockKeyhole /> 我的原话 · 仅本机</span>
            <textarea rows={2} maxLength={600} value={draft.original} placeholder="例如，想找一位增长 CMO"
              onChange={(e) => update({ original: e.target.value })} />
          </label>
          {shortcuts && <>
            <p className="v55-hint">想先解决什么？可多选。选中后替换目标、需求、合作方式和周期，全部取消可恢复原填写内容。</p>
            <div className="v55-row">{growthIdeas.map((idea) => <button type="button" key={idea.label}
              aria-pressed={ideas?.labels.includes(idea.label) ?? false}
              onClick={() => setEditor((old) => toggleGrowthIdea(old, idea.label))}>{idea.label}</button>)}</div>
          </>}
        </div>
        <label><span>合作目标 <button type="button" className="v55-link" disabled={!draft.original.trim()}
          onClick={() => update({ goal: draft.original.slice(0, 240) })}>复制原话到目标</button></span>
          <textarea rows={2} maxLength={240} placeholder="一起完成什么？" value={draft.goal} onChange={(e) => update({ goal: e.target.value })} />
        </label>
        <div className="v55-grid">
          <label>我能提供<input value={draft.offers} placeholder="试用产品、现场辅导" onChange={(e) => update({ offers: e.target.value })} /></label>
          <label>我希望得到<input value={draft.needs} placeholder="试用团队、体验诊断" onChange={(e) => update({ needs: e.target.value })} /></label>
        </div>
        <small>多项用顿号分开，每边最多填写 8 项。</small>
        <fieldset><legend>合作方式 · 可多选</legend>
          <div className="v55-row">
            {(Object.keys(modes) as V55Mode[]).map((mode) => <button key={mode} type="button"
              aria-pressed={draft.modes.includes(mode)} onClick={() => update({ modes: toggle(draft.modes, mode) })}>{modes[mode]}</button>)}
          </div>
          <p className="v55-mode-summary" role="status">{draft.modes.length
            ? "已选方式 · " + draft.modes.map((mode) => modes[mode]).join("、") : "请至少选择一种合作方式。"}</p>
        </fieldset>
        <div className="v55-grid">
          <label>周期<select value={draft.term} onChange={(e) => update({ term: e.target.value as V55Term })}>
            {(Object.keys(terms) as V55Term[]).map((k) => <option key={k} value={k}>{terms[k]}</option>)}</select></label>
          <label>可投入时间<input value={draft.availability} maxLength={80} placeholder="例如，本周半天" onChange={(e) => update({ availability: e.target.value })} /></label>
        </div>
        <label>项目化名<input value={draft.alias} maxLength={40} placeholder="对方看到的称呼" onChange={(e) => update({ alias: e.target.value })} /></label>
        <label>可引用的经验（选填）<input value={draft.proof} maxLength={240} placeholder="只填写能对外分享的内容" onChange={(e) => update({ proof: e.target.value })} /></label>
      </>}
      {step === "scope" && <>
        <label>接收范围<select value={audience} onChange={(e) => {
          setAudience(e.target.value as V55Audience | "local"); setTarget(""); setIdentity("alias"); setPrechat(false);
        }}>
          <option value="local">仅本机 · 不上传</option>
          {(Object.keys(labels) as V55Audience[]).filter(k =>
            circleId ? (k !== "members" || old?.audience === "members") : k !== "circle"
          ).map((k) => <option key={k} value={k}>{labels[k]}</option>)}
        </select></label>
        {audience === "person" && <label>对方账号<input value={target} maxLength={80} placeholder="@账号" onChange={(e) => setTarget(e.target.value)} /></label>}
        {!circleId && <small>当前为圈外目标。需要圈内匹配时，请先保存草稿，再到合作机会选择圈子单独起草。</small>}
        {audience === "local" ? <p>草稿保存在这台设备当前账号下。{previous ? "原有分享继续生效，可在「我的目标」单独撤回。" : "准备好后可从「我的目标」继续编辑。"}</p>
          : <p className="v55-hint">平台会收到合作目标、供需、时间、经验、化名和方式，用于双向匹配。原话与私人备注留在本机。</p>}
        {audience === "matching" && <p className="v55-soft">平台将保存这份目标并建立匹配索引，不向他人或助手展示。开启双向展示后才能收到推荐。</p>}
        {peerVisible && <>
          <label className="v55-check"><input type="checkbox" checked={prechat} onChange={(e) => setPrechat(e.target.checked)} />
            允许双方助手用规则预先核对合作条件</label>
          <div className="v55-permissions">
            <div><b>分享字段</b><b>对方本人</b><b>规则助手</b></div>
            {fieldKeys.map((k) => <div key={k}><span>{fields[k]}</span>
              <input aria-label={"本人可见" + fields[k]} type="checkbox" checked={relay.includes(k)} onChange={() => setRelay(toggle(relay, k))} />
              <input aria-label={"助手可见" + fields[k]} type="checkbox" disabled={!prechat} checked={prechat && assistant.includes(k)} onChange={() => setAssistant(toggle(assistant, k))} />
            </div>)}
          </div>
          <small>化名、合作方式和周期随提议展示。双方都允许核对供需和时间，才有机会通过核对。</small>
          {(!relay.includes("offers") || !relay.includes("needs")) &&
            <p className="v55-soft">未同时允许对方查看供需，此目标不会生成双向推荐。</p>}
          <label>何时展示本人身份<select value={identity} onChange={(e) => setIdentity(e.target.value as V55Identity)}>
            {(Object.keys(identities) as V55Identity[]).map((k) => <option key={k} value={k}>{identities[k]}</option>)}</select></label>
        </>}
        {audience !== "local" && <label>有效期<select value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)}>
          <option value={expiresAt}>到 {when(expiresAt)}</option>
          {[7, 30, 90].map((days) => <option key={days} value={new Date(Date.now() + days * 86400000).toISOString()}>{days} 天</option>)}
        </select></label>}
      </>}
      {step === "confirm" && <>
        <p>{scopeName} · 有效至 {when(expiresAt)}</p>
        {previous && <div className="v55-soft"><b>本次修改</b>
          <p>{[...fieldsChanged.map((k) => fields[k]), previousTags ? "化名或合作方式" : "", scopeChanged ? "可见范围或授权" : ""].filter(Boolean).join("、") || "内容未变"}</p>
          <details><summary>查看上次分享</summary>
            <p>{previous.alias} · {labels[previous.sharing.audience]} · {when(previous.sharing.expiresAt)}</p>
            {fieldKeys.map((k) => <p key={k}>{fields[k]} {String(previous[k] || "未填写")}</p>)}
            <p>本人可见 {previous.sharing.relay.map((k) => fields[k]).join("、") || "无"}</p>
            <p>助手可见 {previous.sharing.prechat ? (previous.sharing.assistantFields ?? previous.sharing.relay).map((k) => fields[k]).join("、") : "未开启"}</p>
          </details></div>}
        <div className="v55-row" aria-label="接收方预览">
          <button aria-pressed={viewer === "platform"} onClick={() => setViewer("platform")}>平台匹配</button>
          {peerVisible && <button aria-pressed={viewer === "peer"} onClick={() => setViewer("peer")}>对方本人</button>}
          {allowedPrechat && <button aria-pressed={viewer === "assistant"} onClick={() => setViewer("assistant")}>规则助手</button>}
        </div>
        <div className="v55-soft">
          <b>{selected.alias} · {selected.modes.map((k) => modes[k]).join("、")} · {terms[selected.term]}</b>
          {shown.map((k) => <p key={k}>{fields[k]} {Array.isArray(selected[k]) ? selected[k].join("、") : selected[k] || "未填写"}</p>)}
        </div>
        <p>{scope.identity === "alias" ? "全程使用项目化名。" : identities[scope.identity] + "显示身份「" + displayName + "」。"}
          {allowedPrechat ? "允许规则核对。" : "未授权助手核对。"}</p>
        <small>平台会收到整份合作目标，勾选项限制对方和助手能看见的内容。撤回可阻止后续访问，无法收回对方已保留的副本。</small>
        <label className="v55-check"><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} />我同意按以上范围和期限分享</label>
      </>}
    </div>
    {warning && <p role="alert" className="v55-alert">{warning}</p>}
    <footer className="v55-between">
      {step === "edit" ? <button type="button" disabled={busy || !(draft.original.trim() || draft.goal.trim())} onClick={() => keep(draft)}>
        <Save /> 仅存本机</button> : <button type="button" disabled={busy} onClick={() => {
          setWarning(""); setStep(step === "confirm" ? "scope" : "edit");
        }}><ArrowLeft /> 上一步</button>}
      <button type="button" className="v55-primary" disabled={busy || (step === "confirm" && (!ok || !!circleId && !circle))} onClick={advance}>
        {step === "edit" ? <>设置分享 <ArrowRight /></> : step === "scope" ? audience === "local" ? "保存草稿" : <><Eye /> 预览分享</>
          : audience === "matching" ? "确认用于匹配" : "确认发布"}</button>
    </footer>
  </Sheet>;
}
