import { useState } from "react";
import { ArrowRight, CheckCircle2, FileText, LockKeyhole, Plus, Sparkles, X } from "lucide-react";
import {
  previewCapabilities, type BotRankConstraint, type BotRankDomain, type BotRankFacts, type BotRankIntent,
  type BotRankPreference, type BotRankRole, type BotRankValue, type CapabilityProfile, type RankAction,
  type RankListing, type RankView, type V55Home, type V55Project, type CirclePolicy, type BotRankWindow, type PersonalMemory,
} from "@botcamp/contracts";

export const domains: Record<BotRankDomain, string> = {
  trade: "采购与供货", talent: "人才招聘", sport: "运动约伴", investment: "投融资", agent: "助手服务", custom: "其他合作",
};
const roles: Record<BotRankRole, string> = { demand: "我有需求", supply: "我能提供", buddy: "找搭子" };
const contributions = { individual: "本人负责", team: "团队完成", agent: "助手独立完成", participant: "本人参与" };
const sources = { explicit: "本人提供", agent: "助手推断", history: "历史偏好", third_party: "第三方说明", verified: "已核验" };
const names: Record<string, string> = {
  quantity: "数量", moq: "起订量", quantity_unit: "数量单位", unit_price: "单价", currency: "币种",
  max_price: "单价上限", max_cost: "费用上限", price_basis: "计价单位", delivery_days: "交期（天）",
  max_delivery_days: "最长交期（天）", custom_packaging: "定制包装", product: "产品品类", market: "目标市场",
  sample: "样品", format: "单双打", activity: "运动类型", level: "水平", city: "地点", industry: "领域",
  stage: "融资轮次", amount_low: "金额下限", amount_high: "金额上限", skill: "技能", responsibility: "个人贡献",
  verified: "能力凭证", willing: "合作意愿", start_days: "到岗天数", salary_low: "薪酬下限", salary_high: "薪酬上限",
  capability: "服务能力", call_cost: "调用价格", latency_ms: "延迟（毫秒）", max_latency_ms: "最长延迟（毫秒）",
  load: "当前负载", authorized: "调用授权", quality: "质量", success_rate: "履约率", available: "可用性",
  technical: "技术能力", capacity: "可用容量", period: "结算周期", role: "角色", time: "时间", level_gap: "水平差",
  price_if_fast: "加急单价", fast_days: "加急限时（天）", domain: "领域",
};

export function fieldName(field: string) {
  return Object.hasOwn(names, field) ? names[field] : field;
}
const labels: Record<string, string> = {
  pcs: "件", kg: "千克", set: "套", box: "箱", call: "次", hour: "小时", singles: "单打", doubles: "双打",
  either: "都可以", individual: "本人负责", team: "团队完成", month: "每月", year: "每年",
};
const localizedFields = new Set(["price_basis", "quantity_unit", "format", "period", "responsibility"]);
function display(key: string, value: BotRankValue) {
  if (localizedFields.has(key) && typeof value === "string" && Object.hasOwn(labels, value)) return labels[value] ?? value;
  return typeof value === "boolean" ? value ? "是" : "否" : String(value);
}
function describeTime(span: BotRankWindow) {
  const pad = (n: number) => String(n).padStart(2, "0");
  const offset = Math.abs(span.offsetMinutes);
  const zone = "UTC" + (span.offsetMinutes < 0 ? "−" : "+") + pad(Math.floor(offset / 60)) + ":" + pad(offset % 60);
  const point = (n: number) => span.kind === "weekly"
    ? "周" + "一二三四五六日"[Math.floor(n / 1440) % 7] + " " + pad(Math.floor(n / 60) % 24) + ":" + pad(n % 60)
    : new Date(n + span.offsetMinutes * 60000).toISOString().slice(0, 16).replace("T", " ");
  return (span.week ? "下" : "") + point(span.start) + " 至 " + point(span.end) + " · " + zone;
}
const ops = { eq: "为", gt: "高于", gte: "不低于", lt: "低于", lte: "不超过" };
export function renderRule(rule: BotRankConstraint): string {
  switch (rule.op) {
    case "and":
    case "or": return "（" + rule.items.map(renderRule).join(rule.op === "and" ? "，且" : "，或") + "）";
    case "if": return "如果" + renderRule(rule.when) + "，则" + renderRule(rule.then)
      + (rule.otherwise ? "，否则" + renderRule(rule.otherwise) : "");
    case "not": return "排除「" + renderRule(rule.item) + "」";
    case "between": return rule.low + (rule.openLow ? " ＜ " : " ≤ ") + fieldName(rule.field)
      + (rule.openHigh ? " ＜ " : " ≤ ") + rule.high;
    case "in": return fieldName(rule.field) + "可选 " + rule.values.map(val => display(rule.field, val)).join(" 或 ");
    default: return fieldName(rule.field) + ops[rule.op] + " " + display(rule.field, rule.value);
  }
}

export function RankFacts({ facts }: { facts: BotRankFacts }) {
  return <dl className="br-facts">
    {Object.entries(facts).map(([key, v]) => <div key={key}><dt>{fieldName(key)}</dt><dd>{display(key, v)}</dd></div>)}
  </dl>;
}

export function Organization({ name }: { name: string }) {
  return <div className="v55-soft">
    <b>代表组织 · {name}</b>
    <p>组织履约单独累计。平台未核验法人资格或企业资质。</p>
  </div>;
}

export function Experience({ profile }: { profile: CapabilityProfile }) {
  return <div className="v55-soft br-stack">
    <b><FileText /> {profile.name} · {contributions[profile.contribution]}</b>
    <small>{profile.verified ? profile.source === "delivery" ? "合作方出具，已核对履约记录" : "经平台核验的工作记录"
      : "由本人整理，平台未核验"}{profile.completedAt && " · " + profile.completedAt}</small>
    {profile.context && <p>{profile.context}</p>}
    {profile.responsibility && <p>{profile.responsibility}</p>}
    {profile.result && <p>结果 · {profile.result}</p>}
    {!!profile.tools.length && <small>使用工具 · {profile.tools.join("、")}</small>}
  </div>;
}

function ExperienceEditor({ initialNotes, selected, update, approved, approve, projects, run }: {
  run: (action: RankAction) => Promise<RankView | undefined>;
  initialNotes: string; projects: V55Project[];
  selected: CapabilityProfile | undefined; update: (profile: CapabilityProfile | undefined) => void;
  approved: boolean; approve: (enabled: boolean) => void;
}) {
  const [notes, setNotes] = useState(initialNotes);
  const [found, setFound] = useState(() => initialNotes ? previewCapabilities(initialNotes) : undefined);
  const [credentials, setCredentials] = useState<CapabilityProfile[]>();
  const change = (patch: Partial<CapabilityProfile>) => { if (selected) update({ ...selected, ...patch }); };
  return <details open={!!initialNotes}>
    <summary><FileText /> 附上工作经历{approved && " · 已选择"}</summary>
    <div className="br-stack">
      <button type="button" onClick={() => {
        if (selected?.source === "delivery") update(undefined);
        void run({ kind: "credentials" }).then(next => setCredentials(next?.credentials));
      }}>{credentials ? "刷新合作证明" : "查看收到的合作证明"}</button>
      {credentials && !credentials.length && <small>暂无可用的合作证明。</small>}
      {credentials?.map(item => <button className="v55-list-item" key={item.projectId} type="button" onClick={() => update(item)}>
        <span><strong>{item.name} · {contributions[item.contribution]}</strong><small>{item.completedAt}</small></span>
        <ArrowRight />
      </button>)}
      <small>工作记录只在此设备上整理。请先移除客户名、内部数据和其他机密。可改写本人整理的经历，再决定是否分享。</small>
      {projects.length > 0 && <label>从双方验收过的项目中选择
        <select value={selected?.source === "project" ? selected.projectId : ""} onChange={e => {
          const project = projects.find(item => item.id === e.target.value);
          update(project ? {
            source: "project", projectId: project.id, name: "", context: "", responsibility: "", contribution: "team",
            completedAt: project.deliveredAt?.slice(0, 10) ?? "", result: "", tools: [], confidence: 0, verified: false,
          } : undefined);
        }}>
          <option value="">不引用项目</option>
          {projects.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select>
      </label>}
      <label>工作记录（仅本机）<textarea rows={3} spellCheck={false} maxLength={100000} value={notes}
        onChange={e => { setNotes(e.target.value); setFound(undefined); update(undefined); }} /></label>
      <div className="v55-row">
        <button type="button" disabled={!notes.trim()} onClick={() => { setFound(previewCapabilities(notes)); update(undefined); }}>
          在本机提取
        </button>
        <button type="button" className="v55-link" onClick={() => {
          setNotes(""); setFound(undefined); update(undefined);
        }}>清除记录和经历</button>
      </div>
      {found && !found.length && <p>未识别到明确的实际经历。请说明做过什么和自己的贡献。</p>}
      {found?.map((item, index) => <button className="v55-list-item" type="button" key={index}
        onClick={() => update(item)}>
        <span><strong>{item.name} · {contributions[item.contribution]}</strong><small>{item.responsibility}</small></span>
        <ArrowRight />
      </button>)}
      {selected && <section className="v55-soft br-stack">
        <h3>可分享的工作经历</h3>
        {selected.source === "delivery" ? <>
          <Experience profile={selected} />
          <small>只分享合作方确认的能力名称、分工和验收日期，不会附带合同内容或个人补充说明。合作方撤销证明时，使用它的匹配需求也会撤回。</small>
        </> : <>
        <label>能力名称<input value={selected.name} maxLength={200} onChange={e => change({ name: e.target.value })} /></label>
        {selected.source === "project" && <p>能力名称应在项目目标中出现。共同交付仅证明团队成果。</p>}
        <label>实际分工<select disabled={selected.source === "project"} value={selected.contribution}
          onChange={e => change({ contribution: e.target.value as CapabilityProfile["contribution"] })}>
          {Object.entries(contributions).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select></label>
        <label>工作场景<input value={selected.context} maxLength={200} onChange={e => change({ context: e.target.value })} /></label>
        <label>实际负责内容<textarea value={selected.responsibility} rows={2} maxLength={200}
          onChange={e => change({ responsibility: e.target.value })} /></label>
        <label>完成日期<input type="date" disabled={selected.source === "project"} value={selected.completedAt} onChange={e => change({ completedAt: e.target.value })} /></label>
        <label>使用工具（用逗号分隔）<input value={selected.tools.join("，")} maxLength={480}
          onChange={e => change({ tools: e.target.value.split(/[,，、]/u) })} /></label>
        <label>可验证结果<input value={selected.result} maxLength={200} onChange={e => change({ result: e.target.value })} /></label>
        </>}
        <label className="v55-check"><input type="checkbox" checked={approved} disabled={!selected.name.trim()}
          onChange={e => approve(e.target.checked)} />允许将以上经历发送给当前服务，并在确认发布后展示给匹配对象</label>
      </section>}
    </div>
  </details>;
}

type Extra = { field: string; op: keyof typeof ops; value: string; use: "must" | "prefer" | "fact"; weight: number };
function parseExtras(items: Extra[]) {
  const constraints: BotRankConstraint[] = [];
  const preferences: BotRankPreference[] = [];
  const fields: Record<string, string> = {};
  for (const item of items) {
    const field = item.field.trim();
    const text = item.value.trim();
    if (!/^[\p{L}][\p{L}\d_-]{0,62}$/u.test(field) || !text || Object.hasOwn(Object.prototype, field) || field === "prototype") {
      throw new Error("请补全条件名称和值。名称以文字开头，可以带数字、下划线或短横。");
    }
    if (item.use === "fact") { fields[field] = text; continue; }
    const parsed = /^-?\d+(?:\.\d+)?$/u.test(text) ? Number(text) : text;
    const val = parsed === "是" ? true : parsed === "否" ? false : parsed;
    if (item.op !== "eq" && typeof val !== "number") throw new Error("比较大小时请填写纯数字。");
    let rule: BotRankConstraint;
    if (item.op === "eq") rule = { field, op: "eq", value: val };
    else rule = { field, op: item.op, value: Number(val) };
    if (item.use === "prefer") preferences.push({ rule, weight: item.weight });
    else constraints.push(rule);
  }
  return {
    ...(Object.keys(fields).length && { fields }),
    ...(constraints.length && { constraints }),
    ...(preferences.length && { preferences }),
  };
}

function ExtraRules({ items, set }: { items: Extra[]; set: (items: Extra[]) => void }) {
  const change = (i: number, patch: Partial<Extra>) => set(items.map((item, k) => k === i ? { ...item, ...patch } : item));
  return <details>
    <summary>补充条件与偏好{items.length > 0 && " · " + items.length}</summary>
    <div className="br-stack">
      <small>可以补充自己的条件，或指定对方必须满足和优先考虑的条件。自定义名称需要与对方一致。</small>
      {items.map((item, i) => <fieldset key={i} className="br-grid">
        <legend>条件 {i + 1}</legend>
        <label>用途<select value={item.use} onChange={e => change(i, { use: e.target.value as Extra["use"] })}>
          <option value="fact">我的情况</option><option value="must">必须满足</option><option value="prefer">优先考虑</option>
        </select></label>
        <label>条件名称<input list="br-fields" value={item.field} maxLength={63} onChange={e => change(i, { field: e.target.value })} /></label>
        {item.use !== "fact" && <label>关系<select value={item.op} onChange={e => change(i, { op: e.target.value as Extra["op"] })}>
          {Object.entries(ops).map(([key, text]) => <option value={key} key={key}>{text}</option>)}
        </select></label>}
        <label>值<input maxLength={100} value={item.value} onChange={e => change(i, { value: e.target.value })} /></label>
        {item.use === "prefer" && <label>重要程度<select value={item.weight} onChange={e => change(i, { weight: Number(e.target.value) })}>
          <option value="1">一般</option><option value="2">优先</option><option value="4">非常重要</option>
        </select></label>}
        <button className="v55-link" type="button" onClick={() => set(items.filter((_, k) => i !== k))}><X /> 移除</button>
      </fieldset>)}
      <datalist id="br-fields">{Object.entries(names).map(([id, title]) => <option key={id} value={id}>{title}</option>)}</datalist>
      <button type="button" disabled={items.length >= 12}
        onClick={() => set([...items, { use: "must", op: "eq", field: "", value: "", weight: 2 }])}><Plus /> 添加条件</button>
    </div>
  </details>;
}

function DraftPreview({ intent, draftId, scopeName, previous, profile, back, send, busy }: {
  intent: BotRankIntent; draftId: string; scopeName: string; previous: RankListing | undefined;
  profile: CapabilityProfile | undefined; back: () => void; send: (action: RankAction) => void; busy: boolean;
}) {
  const [alias, setAlias] = useState(previous?.alias ?? "");
  const [summary, setSummary] = useState(previous?.summary ?? "");
  const [disclosed, setDisclosed] = useState<string[]>([]);
  const [days, setDays] = useState(30);
  const [autonomy, setAutonomy] = useState<BotRankIntent["autonomy"]>("none");
  const facts = Object.entries(intent.facts);
  return <form data-testid="rank-preview" className="v55-form" onSubmit={e => {
    e.preventDefault();
    send({ kind: "publish", draftId, summary: summary.trim(), alias: alias.trim(), disclosed,
      expiresAt: Date.now() + days * 86_400_000, autonomy, confirmed: true });
  }}>
    <section className="br-stack">
      <div className="v55-between">
        <h2>先核对条件</h2>
        <button type="button" disabled={busy} onClick={back}>返回修改</button>
      </div>
      <p><LockKeyhole /> 仅你可见 · {domains[intent.domain]} · {roles[intent.role]}</p>
      {intent.offers.length > 0 && <p>能提供 · {intent.offers.join("、")}</p>}
      {intent.needs.length > 0 && <p>希望得到 · {intent.needs.join("、")}</p>}
      {!!intent.constraints.length && <div className="v55-quote">
        <b>对方需要满足</b>
        {intent.constraints.map((item, i) => <p key={i}>{renderRule(item)}</p>)}
      </div>}
      {intent.preferences.map((item, i) => <p key={i}>优先 · {renderRule(item.rule)}（权重 {item.weight}）</p>)}
      {intent.windows.map((span, i) => <p key={i}>可用时间 · {describeTime(span)}</p>)}
      {intent.tiers.map((tier, i) => <p key={i}>{tier.minimum} 起 · {tier.unitPrice} {tier.currency} / {tier.basis}</p>)}
      {!!intent.missing.length && <p className="v55-soft">待补充 · {intent.missing.map(fieldName).join("、")}。缺少关键条件时会先请双方核对。</p>}
      {!!intent.evidence.length && <details>
        <summary>查看提取依据</summary>
        {intent.evidence.map((item, i) => <p key={i}>{fieldName(item.field)} · {sources[item.source]} ·
          {item.confirmed ? " 已确认" : " 请核对"} · {Math.round(item.confidence * 100)}%<br />「{item.quote}」</p>)}
      </details>}
    </section>
    <section className="br-stack br-divider">
      <h2>对方可以看到</h2>
      <p>匹配范围 · {scopeName}。原话、未勾选的条件和私有偏好不会展示给对方。</p>
      {intent.organizationName && <Organization name={intent.organizationName} />}
      <label>展示昵称<input value={alias} onChange={e => setAlias(e.target.value)} maxLength={32} placeholder="可用化名" required /></label>
      <label>公开简介<textarea rows={2} value={summary} maxLength={180} onChange={e => setSummary(e.target.value)}
        placeholder="简要介绍想合作的事，请勿填写私人底价或联系方式" required /></label>
      {!!facts.length && <fieldset>
        <legend>可选公开信息 · 仅展示勾选项</legend>
        <div className="br-grid">{facts.map(([key, val]) => <label className="v55-check br-pick" key={key}>
          <input type="checkbox" checked={disclosed.includes(key)}
            onChange={e => setDisclosed(e.target.checked ? [...disclosed, key] : disclosed.filter(k => k !== key))} />
          <span>{fieldName(key)} · {display(key, val)}</span>
        </label>)}</div>
      </fieldset>}
      {profile && <><b>已授权分享的工作经历</b><Experience profile={profile} /></>}
    </section>
    <div className="br-grid">
      <label>有效期<select value={days} onChange={e => setDays(Number(e.target.value))}>
        {[1, 7, 14, 30, 90].map(d => <option key={d} value={d}>{d} 天</option>)}
      </select></label>
      <label>助手权限<select value={autonomy} onChange={e => setAutonomy(e.target.value as BotRankIntent["autonomy"])}>
        <option value="none">仅匹配</option><option value="clarify">允许追问缺项</option>
        <option value="propose">允许提出方案</option>
      </select></label>
    </div>
    {previous && <p>将替换旧版「{previous.summary}」。请重新选择要公开的字段和本次分享的工作经历。</p>}
    <button className="v55-primary" disabled={busy || !alias.trim() || !summary.trim()} type="submit">
      <CheckCircle2 /> {previous ? "确认替换并匹配" : "确认发布并匹配"}
    </button>
  </form>;
}

export function RankDraft({ initialText, memory, scopeName, previous, data, run, close, busy, home, policy, circleId, founder }: {
  founder: boolean;
  home: V55Home | undefined; policy: CirclePolicy | undefined; circleId: string | undefined;
  memory: PersonalMemory | undefined; initialText: string; scopeName: string; previous: RankListing | undefined; data: RankView;
  run: (action: RankAction) => Promise<RankView | undefined>; close: () => void; busy: boolean;
}) {
  const [text, setText] = useState(initialText);
  const [domain, setDomain] = useState<BotRankDomain | "">(previous?.domain ?? "");
  const [role, setRole] = useState<BotRankRole | "">(previous?.role ?? "");
  const [extra, setExtra] = useState<Extra[]>([]);
  const [agentId, setAgentId] = useState("");
  const [represent, setRepresent] = useState(false);
  const personal = !!memory || previous?.personalBound;
  const canRepresent = !personal && founder && !!circleId && !agentId && (!role || role === "supply") && domain !== "agent";
  const organization = canRepresent && represent;
  const [form, setForm] = useState<Record<string, string>>({});
  const projects = home?.projects.filter(p => p.phase === "delivered" && p.circleId === circleId) ?? [];
  const [model, setModel] = useState<"local" | "cloud" | "">("");
  const [selected, setSelected] = useState<CapabilityProfile>();
  const [approved, approve] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<{ intent: BotRankIntent; id: string; profile: CapabilityProfile | undefined }>();
  const profile = !organization && approved && selected ? { ...selected, tools: selected.tools.map(t => t.trim()).filter(Boolean) } : undefined;
  async function prepare() {
    setError("");
    try {
      if (profile && (profile.tools.length > 8 || profile.tools.some(t => t.length > 60))) {
        throw new Error("最多分享 8 项工具，每项不超过 60 字。");
      }
      const fields = Object.entries(form).filter(([, v]) => v.trim());
      const result = await run({
        kind: "preview", text: text.trim(), ...(previous && { previousId: previous.intentId }),
        ...(memory && { personalRef: { id: memory.id, version: memory.version } }),
        ...(domain && { domain }), ...(role && { role }), ...(agentId && { agentId }),
        ...(organization && { organization: true, role: "supply" }),
        ...parseExtras([...extra, ...fields.map(([field, value]) => ({ field, value, use: "fact", op: "eq", weight: 1 } as const))]),
        ...(model && { model }), ...(model || profile || organization ? { confirmed: true } : {}),
        ...(profile && { capability: profile }),
      });
      if (result?.draft && organization && (!result.draft.organizationName || result.draft.role !== "supply" ||
        result.draft.domain === "agent" || result.draft.agentId)) throw new Error("未能确认本圈组织身份，请重新核对。");
      if (result?.draft && result.draftId) setPreview({ intent: result.draft, id: result.draftId, profile: result.draftCapability });
    } catch (err) { setError(err instanceof Error ? err.message : "请检查输入。"); }
  }
  return <article className="v55-panel v55-hero br-draft">
    {personal && <div className="v55-quote" data-testid="personal-origin">
      <b>来自 AI 档案{memory && <> · {memory.source} · {memory.basis === "inferred" ? "助手推断，请核对" : "本人整理，未经平台核验"}</>}</b>
      <p>补充条件后仍与档案关联。{memory ? "匹配最晚到 " + new Date(memory.expiresAt).toLocaleString("zh-CN") + "。" : "匹配期限受档案有效期限制。"}
        编辑、删除或撤回来源授权会停止相关匹配，已签约的履约记录保留。</p>
    </div>}
    <form hidden={!!preview} className="v55-form" onSubmit={e => { e.preventDefault(); void prepare(); }}>
      <fieldset className="br-stack" disabled={busy}>
        <div className="v55-between">
          <h2>{previous ? "补充或修正条件" : "想找谁一起做什么？"}</h2>
          {data.intents.length > 0 && <button type="button" className="v55-link" onClick={close}>取消</button>}
        </div>
        {previous && <p>原简介 · {previous.summary}</p>}
        <textarea aria-label="匹配需求" rows={3} maxLength={4000} required value={text} onChange={e => setText(e.target.value)}
          placeholder={previous ? "例如，改为周六下午，其他条件不变" : "例如，杭州周六上午找网球搭子，我是 3.5 级，只打单打。"} />
        <small><LockKeyhole /> 点击整理后由当前服务处理原话。你确认后，才会在「{scopeName}」内匹配。</small>
        {canRepresent && <label className="v55-check">
          <input type="checkbox" checked={organization} onChange={e => { setRepresent(e.target.checked); approve(false); }} />
          代表本圈组织提供服务
        </label>}
        {organization ? <div className="br-stack">
          <small>发布后展示圈名，组织履约单独累计。平台未核验法人资格或企业资质。</small>
          <label>组织服务类型<select required disabled={!!previous} value={domain}
            onChange={e => setDomain(e.target.value as BotRankDomain | "")}>
            <option value="">请选择服务类型</option>
            {Object.entries(domains).filter(([id]) => id !== "agent").map(([id, label]) =>
              <option key={id} value={id}>{label}</option>)}
          </select></label>
          <small>角色 · 我能提供</small>
        </div> : <details>
          <summary>指定合作类型和角色</summary>
          <div className="br-grid">
            <label>类型<select disabled={!!previous} value={domain} onChange={e => setDomain(e.target.value as BotRankDomain | "")}>
              <option value="">自动识别</option>
              {Object.entries(domains).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select></label>
            <label>角色<select disabled={!!previous} value={role} onChange={e => setRole(e.target.value as BotRankRole | "")}>
              <option value="">自动识别</option>
              {Object.entries(roles).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select></label>
          </div>
        </details>}
        {!personal && !organization && !!home?.bots.length && <details>
          <summary>代表我的助手匹配</summary>
          <label>参与匹配的身份<select value={agentId} onChange={e => setAgentId(e.target.value)}>
            <option value="">本人</option>
            {home.bots.map(bot => <option key={bot.actor_id} value={bot.actor_id}>{bot.display_name}</option>)}
          </select></label>
          <small>请只选择自己拥有的助手。关联身份不会授权自动确认方案。</small>
        </details>}
        {!!policy?.fields.length && <details>
          <summary>补充圈子要求的字段</summary>
          <div className="br-grid">
            {policy.fields.map(item => <label key={item.name}>{item.name}{item.required ? "（必需）" : ""}
              <input value={Object.hasOwn(form, item.name) ? form[item.name] : ""} maxLength={100}
                onChange={e => setForm({ ...form, [item.name]: e.target.value })} />
            </label>)}
          </div>
          <small>已从原话中识别的值可留空。圈规要求的字段必须齐全。</small>
        </details>}
        {!organization && <ExperienceEditor initialNotes={memory?.kind === "ability" ? memory.text : ""} projects={projects} run={run} selected={selected} update={v => { setSelected(v); approve(false); }} approved={approved} approve={approve} />}
        <ExtraRules items={extra} set={setExtra} />
        {(data.localModel || data.cloudModel) && <label>整理方式
          <select value={model} onChange={e => setModel(e.target.value as typeof model)}>
            <option value="">内置规则，不调用模型</option>
            {data.localModel && <option value="local">服务端本机模型</option>}
            {data.cloudModel && <option value="cloud">云端模型，可能产生费用</option>}
          </select>
        </label>}
        {model && <label className="v55-check" key={model}>
          <input type="checkbox" required />同意向{model === "cloud" ? "云端模型供应商发送本次原话，可能产生费用" : "服务端本机模型发送本次原话"}
        </label>}
        {error && <p role="alert" className="v55-alert">{error}</p>}
        <div className="v55-row">
          <button className="v55-primary" disabled={busy || !text.trim()} type="submit">
            <Sparkles /> {busy ? "整理中…" : "整理匹配条件"} <ArrowRight />
          </button>
        </div>
      </fieldset>
    </form>
    {preview && <DraftPreview intent={preview.intent} draftId={preview.id} previous={previous} profile={preview.profile}
      scopeName={scopeName} back={() => setPreview(undefined)} busy={busy} send={action => void run(action)} />}
  </article>;
}
