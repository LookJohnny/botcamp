import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeft, ArrowRight, Bell, CirclePlus, Compass, Globe2, Handshake, LockKeyhole,
  MapPin, MessageCircle, Pin, Plus, RefreshCw, Search, Sparkles, UsersRound,
} from "lucide-react";
import { circleMatchPresets, matchesCircleQuery } from "@botcamp/contracts";
import type { CircleHubAction, CircleHubView, CirclePolicy, CircleBotRankPolicy, CircleField, CircleTemplate, CircleListingKind, CircleDirectoryItem, CircleDraft, CircleListing, CircleProfile, CircleGovernanceView } from "@botcamp/contracts";
import { ApiHttpError, platformApi } from "../api.js";
import { BotRankEntry, BotRankWorkspace, RankFeedbackMenu } from "./BotRankEntry.js";
import { ConfirmSheet, Sheet, when } from "./OpportunityKit.js";
import "../styles/v55-opportunities.css";
import "../styles/circle-hub.css";

export interface CircleHubProps {
  viewerHandle: string;
  initialCircleId?: string | null;
  startCreating?: boolean;
  onClose: () => void;
  onMembershipChange: () => void;
  onOpenOpportunities?: (circleId: string) => void;
  onOpenPlazaCircle?: (circleId: string) => void;
  onSelectCircle?: (circleId: string | null) => void;
}

type Commit = (action: CircleHubAction, message: string) => Promise<void>;
type Confirm = (action: CircleHubAction, label: string, detail: string) => void;
type SheetProps = { close: () => void; busy: boolean; error: string; commit: Commit };

function Submit({ children, busy, close }: Pick<SheetProps, "busy" | "close"> & { children: ReactNode }) {
  return <div className="ch-sheet-actions v55-row">
    <button type="button" disabled={busy} onClick={close}>取消</button>
    <button type="submit" disabled={busy} className="v55-primary">{busy ? "正在提交…" : children}</button>
  </div>;
}

function Choices<T extends string>({ name, options, value, select, children }: {
  name: string; options: Record<T, string>; value: T; select: (value: T) => void; children?: ReactNode;
}) {
  return <fieldset>
    <legend>{name}</legend>
    <div className="v55-row">
      {(Object.keys(options) as T[]).map(key =>
        <button key={key} type="button" aria-pressed={value === key} onClick={() => select(key)}>{options[key]}</button>)}
    </div>
    {children && <small>{children}</small>}
  </fieldset>;
}

function searchTerms(input: string) {
  return Array.from(new Set(input.split(/[,，、\n]/).map(term => term.trim()).filter(Boolean)));
}

const templates: Record<CircleTemplate, string> = { buddy: "兴趣约伴", trade: "商业供需", community: "兴趣交流", project: "项目合作" };
const kinds: Record<CircleListingKind, string> = { buddy: "找搭子", event: "组局", demand: "需求", supply: "供应", discussion: "交流" };
const visibleKinds = Object.keys(kinds) as CircleListingKind[];
const admission = { open: "自由加入", review: "申请审核", invite: "仅限邀请" };
const regions = { any: "不限地区", prefer: "同城优先", only: "限定地区" };
const roles = { founder: "圈主", moderator: "管理员", member: "成员" };
const matchModes = { exact:"必须相符", range:"区间重叠", prefer:"优先相符", display:"仅展示" };

function defaultPolicy(template: CircleTemplate): CirclePolicy {
  const field = (name: string, match: CircleField["match"] = "display"): CircleField =>
    ({ name, match, required: match === "exact" });
  const base = { template, city: "", rules: "", tags: [], moderate: true, autoMatch: true, admission: "open" as const };
  switch (template) {
    case "buddy": return { ...base, region: "only", kinds: ["buddy","event","discussion"],
      fields: [field("活动","exact"), field("时间","exact"), field("水平","prefer"), field("片区","prefer")] };
    case "trade": return { ...base, region: "any", kinds: ["supply","demand","discussion"],
      fields: [field("品类","exact"), field("目标市场","prefer"), field("数量"), field("起订量"), field("交期"), field("认证")] };
    case "community": return { ...base, region: "any", kinds: ["discussion","event","buddy"], fields: [field("话题","prefer")] };
    case "project": return { ...base, region: "any", kinds: ["demand","supply","discussion"], fields: [field("方向","prefer"),field("技能")] };
  }
}

// Use positions while editing so temporarily blank or duplicate names never move a pairing.
type FieldEditor = Omit<CircleField,"counterpart"> & { counterpart?: number };
type PolicyDraft = Omit<CirclePolicy,"fields"> & { fields: FieldEditor[] };

function editPolicy(policy: CirclePolicy): PolicyDraft {
  return { ...policy, fields:policy.fields.map(({counterpart,...field}) => counterpart
    ? { ...field, counterpart: policy.fields.findIndex(f=>f.name===counterpart) } : field) };
}

// Derive the locked fields instead of overwriting them so unlinking restores the draft.
function namedFields(fields: FieldEditor[]): CircleField[] {
  return fields.map(({counterpart,...field}, index)=>{
    const other = counterpart === undefined ? undefined : fields[counterpart];
    const name = field.name.trim();
    if (other) return {...field,name,required:true,counterpart:other.name.trim()};
    if (fields.some(f=>f.counterpart===index)) return {name,match:"display",required:true};
    return {...field,name};
  });
}

const rankStrategies = {
  default: "按需求类型选择",
  harmonic: "优先双方都满意的机会",
  geometric: "兼顾各自优势与不足",
  minimum: "优先改善意愿较低的一方",
};

function RankSettings({ value, save }: { value: CircleBotRankPolicy; save: (next: CircleBotRankPolicy) => void }) {
  return <details className="v55-soft">
    <summary>圈内智能匹配设置</summary>
    <div className="ch-stack">
      <small>只影响本圈的智能匹配，不改变普通帖子、其他圈子或双方已确认的协议。</small>
      <label>推荐顺序
        <select value={value.strategy ?? "default"} onChange={e => {
          const strategy = e.target.value as keyof typeof rankStrategies;
          const { strategy: _old, ...checks } = value;
          save(strategy === "default" ? checks : { ...checks, strategy });
        }}>
          {Object.entries(rankStrategies).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
      </label>
      <label className="v55-check"><input type="checkbox" checked={value.allowExchange ?? true}
        onChange={e => save({ ...value, allowExchange: e.target.checked })}/>允许成员自行签发或导入外部介绍信</label>
      <small>关闭后仍可撤销已签发的介绍信。开启不会自动分享资料。</small>
      <label className="v55-check"><input type="checkbox" checked={value.requireSample ?? false}
        onChange={e => save({ ...value, requireSample: e.target.checked })}/>贸易合作正式确认前，双方须核对寄样与收样</label>
      <label className="v55-check"><input type="checkbox" checked={value.requireReceiptHistory ?? false}
        onChange={e => save({ ...value, requireReceiptHistory: e.target.checked })}/>助手试报前，供方须有本圈同领域、同类任务的双边验收记录</label>
      <small>没有履约记录时，双方仍可亲自协商。</small>
    </div>
  </details>;
}

function RankSummary({ value }: { value: CircleBotRankPolicy }) {
  return <p>本圈智能匹配采用“{rankStrategies[value.strategy ?? "default"]}”。
    {value.allowExchange === false ? "外部介绍信仅可撤销。" : "可自行签发和导入外部介绍信。"}
    {value.requireSample && "贸易双方正式确认方案前须核对寄样与收样。"}
    {value.requireReceiptHistory && "助手试报需供方有本圈同领域、同类任务的双边验收记录。新人可亲自协商。"}
  </p>;
}

function PolicyEditor({ policy, update }: { policy: PolicyDraft; update: (next: PolicyDraft) => void }) {
  const change = (patch: Partial<PolicyDraft>) => update({ ...policy, ...patch });
  const fields = policy.fields;
  const updateField = (index: number, patch: Partial<FieldEditor>) =>
    change({fields:fields.map((field,i)=>{
      if (index !== i) return field;
      const next = {...field,...patch};
      if (next.match !== "exact" && next.match !== "range") delete next.counterpart;
      return next;
    })});
  const pair = (index:number, target:number) => change({fields:fields.map((field,i)=>{
    if (i !== index) return field;
    const next = {...field};
    if (target < 0) delete next.counterpart;
    else next.counterpart = target;
    return next;
  })});
  const remove = (index:number) => change({fields:fields.filter((_,i)=>index!==i).map(({counterpart,...field})=>
    counterpart === undefined || counterpart === index ? field :
      {...field,counterpart:counterpart > index ? counterpart-1 : counterpart})});
  const targets = new Set(fields.map(f=>f.counterpart));
  const effectiveFields = namedFields(fields);
  return <>
    <Choices name="地域规则" options={regions} value={policy.region} select={region => change({ region, city: region === "any" ? "" : policy.city })}>
      {policy.region === "any" ? "成员在不同城市也可以互相推荐。" :
        policy.region === "only" ? "发布时按本次活动或业务地点判断。" : "优先推荐同城信息，仍然允许异地撮合。"}
    </Choices>
    {policy.region !== "any" && <label>城市{policy.region === "prefer" ? "（选填）" : ""}
      <input value={policy.city} required={policy.region === "only"} maxLength={32} placeholder="如杭州"
        onChange={e => change({ city: e.target.value })}/>
    </label>}
    <Choices name="加入方式" options={admission} value={policy.admission} select={value => change({ admission: value })}>
      圈内帖子仅成员可见。圈名、简介与圈规请勿包含隐私信息。
    </Choices>
    <fieldset>
      <legend>允许发布</legend>
      <div className="v55-row">{visibleKinds.map(kind => {
        const selected = policy.kinds.includes(kind);
        return <button key={kind} type="button" aria-pressed={selected}
          disabled={selected && policy.kinds.length === 1}
          onClick={() => change({ kinds: selected ? policy.kinds.filter(k => k !== kind) : [...policy.kinds,kind] })}>
          {kinds[kind]}
        </button>;
      })}</div>
    </fieldset>
    <fieldset className="ch-stack">
      <legend>发布字段与匹配条件</legend>
      <small>默认比较同名字段。选另一项可双向匹配，例如让双方能提供的技能分别满足对方所需。配对后两项都必填。</small>
      {fields.map((field, index) => {
        const source = fields.findIndex(f=>f.counterpart===index);
        const linked = source >= 0 || field.counterpart !== undefined;
        const match = effectiveFields[index]?.match;
        return <div key={index} className="ch-field">
          <div className="ch-inline">
            <label><span>字段 {index + 1}</span><input value={field.name} placeholder="如产品品类" required maxLength={24}
              onChange={e => updateField(index,{ name:e.target.value })}/></label>
            <label>匹配方式<select value={match} disabled={source>=0} onChange={e => updateField(index,{ match:e.target.value as CircleField["match"] })}>
              {Object.entries(matchModes).map(([key,label])=><option key={key} value={key}>{key==="display" && source>=0 ? "已配对" : label}</option>)}
            </select></label>
            <label className="v55-check"><input type="checkbox" checked={effectiveFields[index]?.required} disabled={linked} aria-label={field.name+"必填"}
              onChange={e => updateField(index,{required:e.target.checked})}/>必填</label>
            <button type="button" className="v55-link" aria-label={"移除字段 "+(index+1)} onClick={()=>remove(index)}>移除</button>
          </div>
          {(match==="exact" || match==="range") && <label className="ch-pair">与对方哪一项比较
            <select value={field.counterpart ?? -1} onChange={e=>pair(index,Number(e.target.value))}>
              <option value={-1}>同名字段</option>
              {fields.map((other,i)=>i!==index && other.counterpart===undefined && (!targets.has(i) || field.counterpart===i)
                ? <option key={i} value={i}>{other.name.trim() || "字段 "+(i+1)}</option> : null)}
            </select>
          </label>}
          {match==="range" && <small>单个数值或范围有交集即可，例如 100万 和 50万-200万。</small>}
          {source>=0 && <div className="v55-between"><small>与「{fields[source]?.name || "字段 "+(source+1)}」双向匹配</small>
            <button type="button" className="v55-link" onClick={()=>pair(source,-1)}>解除配对</button>
          </div>}
        </div>;
      })}
      <button type="button" className="v55-link" disabled={fields.length >= 12}
        onClick={() => change({fields:[...fields,{name:"",match:"display",required:false}]})}><Plus/>添加字段</button>
    </fieldset>
    <label>圈规<textarea maxLength={600} rows={3} placeholder="说明发帖要求、禁止内容与处理方式" value={policy.rules}
      onChange={e => change({rules:e.target.value})}/></label>
    <fieldset className="ch-stack">
      <legend>守圈助手</legend>
      <label className="v55-check"><input type="checkbox" checked={policy.autoMatch} onChange={e=>change({autoMatch:e.target.checked})}/>按圈内规则自动推荐合适的伙伴</label>
      <label className="v55-check"><input type="checkbox" checked={policy.moderate} onChange={e=>change({moderate:e.target.checked})}/>筛查疑似违规内容，交给管理员复核</label>
    </fieldset>
    <RankSettings value={policy.botRank ?? {}} save={botRank => change({ botRank })}/>
  </>;
}

function ConfigureCircle({ existing, close, busy, error, commit }: SheetProps & { existing?: CircleDirectoryItem }) {
  const [policy, setPolicy] = useState(() => editPolicy(existing?.policy ?? defaultPolicy("buddy")));
  const [preset, setPreset] = useState("");
  const [name, setName] = useState(existing?.name ?? "");
  const [description, setDescription] = useState(existing?.description ?? "");
  const [tags, setTags] = useState(policy.tags.join("、"));
  const [validation, setValidation] = useState("");
  const choosePreset = (label:string, template = policy.template) => {
    const next = circleMatchPresets.find(p=>p.label===label)?.policy ?? defaultPolicy(template);
    setPreset(label);
    setPolicy(editPolicy({...next,city:""}));
    setTags(next.tags.join("、"));
    setValidation("");
  };
  return <Sheet title={existing ? "圈子设置" : "创建圈子"} close={close} busy={busy} error={validation || error}>
    <form className="v55-form" onChange={() => setValidation("")} onSubmit={e => {
      e.preventDefault();
      const labels = searchTerms(tags);
      if (labels.length > 8 || labels.some(t => t.length > 24)) return setValidation("最多 8 个标签，每个标签不超过 24 字。");
      const fields = namedFields(policy.fields);
      if (fields.some(f=>!f.name) || new Set(fields.map(f=>f.name)).size!==fields.length)
        return setValidation("请为每一项填写不同的字段名。");
      const attrs = {name:name.trim(),description:description.trim(),policy:{...policy,fields,tags:labels},confirmed:true} as const;
      if (existing) void commit({kind:"configure",circleId:existing.id,version:existing.version,...attrs},"已保存圈子设置");
      else void commit({kind:"create",...attrs},"圈子已创建");
    }}>
      <label>圈子名称<input required minLength={2} maxLength={48} value={name} placeholder="如杭州网球搭子圈"
        onChange={e=>setName(e.target.value)}/></label>
      <label>圈子简介<textarea rows={2} maxLength={300} value={description} onChange={e=>setDescription(e.target.value)}
        placeholder="你希望哪些人来这里交流？"/></label>
      {!existing && <section className="v55-soft">
        <label>快速设置
          <select aria-label="匹配预设" value={preset} onChange={e=>choosePreset(e.target.value)}>
            <option value="">使用原模板设置</option>
            {circleMatchPresets.map(p=><option key={p.label} value={p.label}>{p.label}</option>)}
          </select>
        </label>
        <small>{preset && policy.rules ? policy.rules : "选择预设会替换下方设置，套用后可逐项调整。"}</small>
      </section>}
      <label>行业与主题标签<input placeholder="如网球、单打、双打" value={tags} onChange={e=>setTags(e.target.value)}/></label>
      <Choices name="圈子模板" options={templates} value={policy.template} select={template => {
        if (preset) return choosePreset("",template);
        if (template === policy.template) return;
        const next = editPolicy(defaultPolicy(template));
        setPolicy({...policy,template,region:next.region,kinds:next.kinds,fields:next.fields,city:""});
      }}>{preset ? "点击模板将清除预设并重置下方设置与标签。" : "切换模板会重置地域、发布类型及自定义字段。"}</Choices>
      <PolicyEditor policy={policy} update={setPolicy}/>
      {existing && <p className="v55-quote">保存后原合作目标需重新确认。改变模板、放宽入圈范围或改动限定城市时，旧帖将仅作者可见，需要重新发布。不再符合字段规则的帖子也会暂停。</p>}
      <Submit busy={busy} close={close}>{existing ? "确认保存" : "确认创建"}</Submit>
    </form>
  </Sheet>;
}

function EditProfile({ circle, profile, muted, close, busy, error, commit }: SheetProps & {
  circle: CircleDirectoryItem; profile: CircleProfile; muted:boolean;
}) {
  const [next, setNext] = useState(profile);
  return <Sheet title="我的圈内资料" busy={busy} close={close} error={error}>
    <form className="v55-form" onSubmit={e => {
      e.preventDefault();
      void commit({kind:"profile",profile:next,circleId:circle.id,confirmed:true},"圈内资料已更新");
    }}>
      <p>在「{circle.name}」发帖时，其他成员会看到这里的昵称与简介。</p>
      <label>本圈昵称<input readOnly={muted} value={next.alias} maxLength={32} required onChange={e=>setNext({...next,alias:e.target.value})}/></label>
      <label>本圈简介<textarea readOnly={muted} value={next.bio} maxLength={240} rows={3} onChange={e=>setNext({...next,bio:e.target.value})}/></label>
      {muted && <p>禁言期间仅可调整推荐提醒。</p>}
      <label className="v55-check"><input type="checkbox" checked={next.notifications} onChange={e=>setNext({...next,notifications:e.target.checked})}/>接收本圈推荐提醒</label>
      <Submit busy={busy} close={close}>保存资料</Submit>
    </form>
  </Sheet>;
}

function Assistant({ circle, apply }: { circle: CircleDirectoryItem; apply: (draft: CircleDraft) => void }) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [suggestion, setSuggestion] = useState<CircleHubView["suggestion"]>();
  const [useModel,setUseModel] = useState(false);
  async function suggest() {
    setBusy(true); setError(""); setSuggestion(undefined);
    try {
      const result = await platformApi.circleHub({kind:"suggest",circleId:circle.id,text:text.trim(),
        ...(useModel ? { useModel:true,confirmed:true as const } : {})});
      setSuggestion(result.suggestion);
    } catch (err) {
      setError(err instanceof Error ? err.message : "暂时无法整理，可手动填写。");
    } finally {
      setBusy(false);
    }
  }
  return <details className="v55-soft">
    <summary><Sparkles/> 让守圈助手整理草稿</summary>
    <p>按本圈规则提取信息。点击整理会将原话交给当前服务处理，只有确认发布后其他成员才看得到帖子。</p>
    <label>一句话说说你的想法<textarea rows={3} value={text} disabled={busy} maxLength={2000}
      placeholder={circle.policy.fields.some(f=>f.counterpart || f.match==="range") ? "请说明你能提供什么、对另一方有哪些期待，数值请带上单位。" :
        circle.policy.template === "trade" ? "如采购 3000 个保温杯，目标市场北美" : "如本周六下午想在滨江找人打网球，水平 3.0"}
      onChange={e=>{setText(e.target.value);setSuggestion(undefined);}}/></label>
    {circle.localModelAvailable && <label className="v55-check">
      <input type="checkbox" disabled={busy} checked={useModel} onChange={e=>{setUseModel(e.target.checked);setSuggestion(undefined);}}/>
      允许服务端本机模型从这段原话补充字段
    </label>}
    <button type="button" className="v55-link" disabled={busy || !text.trim()} onClick={()=>void suggest()}>{busy ? "整理中…" : "整理成草稿"}</button>
    {error && <p role="alert">{error}</p>}
    {suggestion && <section className="ch-stack" aria-live="polite">
      <p>{kinds[suggestion.draft.kind]} · {suggestion.draft.title} {suggestion.draft.city}</p>
      <small>{suggestion.method==="local-model" ? "本机模型与规则整理" : "规则整理"} · 请核对后再使用</small>
      <Facts fields={suggestion.draft.fields}/>
      {!!suggestion.missing.length && <p>待补充 {suggestion.missing.join("、")}</p>}
      {!!suggestion.warnings.length && <p>{suggestion.warnings.join(" ")}</p>}
      <button type="button" onClick={()=>{ apply(suggestion.draft);setSuggestion(undefined); }}>用此草稿替换下方内容</button>
    </section>}
  </details>;
}

function Facts({ fields }: { fields: Record<string,string> }) {
  const pairs = Object.entries(fields).filter(([,value])=>value);
  return pairs.length ? <dl className="ch-facts">
    {pairs.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
  </dl> : null;
}

function matchHint(field:CircleField, fields:CircleField[]) {
  const source = fields.find(f=>f.counterpart===field.name);
  const mode = matchModes[source?.match ?? field.match];
  const other = source?.name ?? field.counterpart;
  return other ? "与对方的「"+other+"」"+mode : mode;
}

function MatchGuide({fields}:{fields:CircleField[]}) {
  const pairs = fields.filter(f=>f.counterpart);
  const range = fields.some(f=>f.match==="range");
  if (!pairs.length && !range) return null;
  return <div className="ch-guide">
    {pairs.map(f=><p key={f.name}>双方的「{f.name}」都要与对方的「{f.counterpart}」{f.match==="range" ? "有重叠" : "相符"}。</p>)}
    {range && <p>区间可填单个数值或范围，请注明单位。例如 30岁 与 28-32岁、100万 与 50万-200万 都能匹配。</p>}
  </div>;
}

function Compose({ circle, alias, close, busy, error, commit }: SheetProps & { circle: CircleDirectoryItem; alias: string }) {
  const { policy } = circle;
  const [draft, setDraft] = useState<CircleDraft>(()=>({
    kind:policy.kinds[0] ?? "discussion", title:"", body:"", fields:{}, city:policy.region === "only" ? policy.city : "",
  }));
  const [preview, setPreview] = useState(false);
  const change = (patch: Partial<CircleDraft>) => setDraft({...draft,...patch});
  const options = Object.fromEntries(policy.kinds.map(k=>[k,kinds[k]])) as Record<CircleListingKind,string>;
  return <Sheet title={preview ? "核对发布内容" : "发布到「"+circle.name+"」"} busy={busy} close={close} error={error}>
    {preview ? <div className="v55-form">
      <p><LockKeyhole/> 以「{alias}」发布，仅「{circle.name} · #{circle.id.slice(-6)}」的成员可见。</p>
      <section className="v55-soft ch-stack">
        <small>{kinds[draft.kind]} {draft.city}</small>
        <h3>{draft.title}</h3>
        {draft.body && draft.body!==draft.title && <p className="ch-copy">{draft.body}</p>}
        <Facts fields={draft.fields}/>
      </section>
      <div className="v55-between">
        <button type="button" disabled={busy} onClick={()=>setPreview(false)}>返回编辑</button>
        <button type="button" disabled={busy} className="v55-primary"
          onClick={()=>void commit({kind:"publish",draft,version:circle.version,confirmed:true,circleId:circle.id},"已提交到本圈")}>确认发布</button>
      </div>
    </div> : <form className="v55-form" onSubmit={e=>{e.preventDefault();setPreview(true);}}>
      <Assistant circle={circle} apply={setDraft}/>
      <Choices name="发布类型" options={options} value={draft.kind} select={kind=>change({kind})}/>
      {policy.rules && <p className="v55-quote">圈规 · {policy.rules}</p>}
      <label>标题<input required maxLength={90} value={draft.title} onChange={e=>change({title:e.target.value})}/></label>
      <label>内容<textarea rows={3} value={draft.body} maxLength={2000} onChange={e=>change({body:e.target.value})}/></label>
      <label>本次活动或业务所在城市{policy.region !== "only" && "（选填）"}
        <input value={draft.city} maxLength={32} required={policy.region==="only"} placeholder={policy.city}
          onChange={e=>change({city:e.target.value})}/></label>
      {draft.kind!=="discussion" && <MatchGuide fields={policy.fields}/>}
      <div className="ch-form-grid">{policy.fields.map(f=><label key={f.name}>{f.name}{(!f.required || draft.kind==="discussion") && "（选填）"}
        <input value={Object.hasOwn(draft.fields,f.name) ? draft.fields[f.name] : ""} required={f.required && draft.kind!=="discussion"} maxLength={100}
          placeholder={draft.kind==="discussion" ? "" : matchHint(f,policy.fields)}
          onChange={e=>change({fields:{...draft.fields,[f.name]:e.target.value}})}/></label>)}</div>
      <Submit busy={busy} close={close}>预览帖子</Submit>
    </form>}
  </Sheet>;
}

function Report({ item, close, busy, error, commit }: SheetProps & { item: CircleListing }) {
  const [reason,setReason] = useState("");
  return <Sheet title="向本圈管理员举报" busy={busy} close={close} error={error}>
    <form className="v55-form" onSubmit={e=>{
      e.preventDefault();
      void commit({kind:"report",circleId:item.circleId,listingId:item.id,reason,confirmed:true},"已提交给管理员");
    }}>
      <p>{item.title}</p>
      <label>举报原因<textarea rows={4} required maxLength={240} value={reason} onChange={e=>setReason(e.target.value)}/></label>
      <Submit busy={busy} close={close}>提交举报</Submit>
    </form>
  </Sheet>;
}

type ManageAction = Extract<CircleHubAction,{handle:string}>["kind"];
type ListingAction = Exclude<Extract<CircleHubAction,{listingId:string}>["kind"],"report">;

const activity: Record<string,string> = {
  create:"创建圈子", configure:"更新设置", join:"加入", apply:"申请加入", withdraw:"撤销申请",
  approve:"通过申请", reject:"拒绝申请", invite:"邀请", revokeInvite:"撤销邀请", declineInvite:"拒绝邀请",
  promote:"任命管理员", demote:"取消管理员", mute:"禁言", unmute:"解除禁言", remove:"移出成员",
  restore:"允许重新加入", transfer:"发起移交", cancelTransfer:"取消移交", acceptTransfer:"接任圈主",
  leave:"退出", archive:"归档", pin:"调整置顶", feature:"调整精选", hide:"下架", release:"通过复核",
  close:"撤回", publish:"发布", report:"举报",
};

function departureNotice(circleName: string, handle?: string) {
  const action = handle ? "将 @"+handle+" 移出「"+circleName+"」" : "退出「"+circleName+"」";
  return action+"后，将清除"+(handle ? "该成员" : "你")+"在本圈的帖子、资料、联系记录和推荐。重新加入也不会自动恢复。";
}

function Management({ circle, governance, viewerHandle, confirm, configure }: {
  circle: CircleDirectoryItem; governance: CircleGovernanceView;
  viewerHandle: string; confirm: Confirm; configure: () => void;
}) {
  const [invite, setInvite] = useState("");
  const founder = circle.role === "founder";
  const { members, pending, invited, removed, transferTo, audit } = governance;
  const action = (kind: ManageAction, handle: string, label: string) =>
    confirm({kind,circleId:circle.id,handle,confirmed:true},label,
      kind==="remove" ? departureNotice(circle.name,handle) : "「"+circle.name+"」 · @"+handle+(kind==="transfer" ? " 接受后将成为圈主，您将成为普通成员。" : ""));
  const button = (kind: ManageAction, handle: string, label: string) =>
    <button className={kind === "remove" ? "ch-danger" : ""} onClick={()=>action(kind,handle,label)}>{label}</button>;
  return <>
    {founder && !circle.archived && <div className="v55-between">
      <button onClick={configure}>圈子设置</button>
      <button className="ch-danger" onClick={()=>confirm({kind:"archive",circleId:circle.id,confirmed:true},"归档圈子",
        "「"+circle.name+"」将停止加入和发布，待处理的申请与邀请也会清除。此操作无法撤销。")}>归档圈子</button>
    </div>}
    {!circle.archived && <section className="v55-panel ch-stack">
      <h2>邀请与申请</h2>
      <form className="ch-inline" onSubmit={e=>{
        e.preventDefault();
        const handle = invite.trim().replace(/^@/,"");
        if (handle) action("invite",handle,"确认邀请");
      }}>
        <label>邀请平台用户<input value={invite} onChange={e=>setInvite(e.target.value)} maxLength={128} required placeholder="@账号"/></label>
        <button type="submit" disabled={!invite.trim()}>邀请加入</button>
      </form>
      {pending.map(h=><div key={h} className="ch-line v55-between">
        <strong>@{h} 申请加入</strong><div className="v55-row">{button("approve",h,"通过申请")}{button("reject",h,"拒绝申请")}</div>
      </div>)}
      {invited.map(h=><div key={h} className="ch-line v55-between"><span>等待 @{h} 回应</span>{button("revokeInvite",h,"撤销邀请")}</div>)}
      {!pending.length && !invited.length && <small>暂无待处理的邀请和申请。</small>}
    </section>}
    <section className="v55-panel ch-stack">
      <h2>成员 · {members.length}</h2>
      {members.map(m=>{
        const h = m.handle;
        const other = h !== viewerHandle && m.role !== "founder";
        return <div key={h} className="ch-line v55-between">
          <strong>@{h} <small>{roles[m.role]} {m.muted && "· 已禁言"}</small></strong>
          {other && !circle.archived && (founder || m.role === "member") && <div className="v55-row">
            {m.role === "member" && (m.muted ? button("unmute",h,"解除禁言") : button("mute",h,"禁言"))}
            {founder && !m.muted && (m.role === "moderator" ? button("demote",h,"取消管理员") : button("promote",h,"设为管理员"))}
            {founder && !m.muted && !transferTo && button("transfer",h,"移交圈主")}
            {button("remove",h,"移出圈子")}
          </div>}
        </div>;
      })}
      {!circle.archived && removed.map(h=><div key={h} className="ch-line v55-between">
        <span>@{h} · 已移出</span>{button("restore",h,"允许重新加入")}
      </div>)}
    </section>
    <details className="v55-panel">
      <summary>近期管理记录</summary>
      {audit.map((row,i)=><div className="ch-line v55-between" key={i}>
        <span>@{row.operator} · {activity[row.action] ?? row.action} {row.target && "· "+row.target}</span>
        <small>{when(row.at)}</small>
      </div>)}
    </details>
  </>;
}

function Statistics({ stats }: { stats: NonNullable<CircleHubView["stats"]> }) {
  return <section className="ch-stack v55-panel">
    <h2>近 7 天动态</h2>
    <p>仅统计仍在展示的帖子、对应发帖成员及本期新加入且仍在圈内的成员。</p>
    <dl className="ch-facts ch-metrics">
      <div><dt>发布数</dt><dd>{stats.posts7d}</dd></div>
      <div><dt>发帖成员</dt><dd>{stats.authors7d}</dd></div>
      <div><dt>新加入</dt><dd>{stats.joined7d}</dd></div>
    </dl>
    <h3 className="ch-line">圈内概况</h3>
    <dl className="ch-facts">
      <div><dt>当前活跃配对</dt><dd>{stats.matches}</dd></div>
      <div><dt>待复核或已下架</dt><dd>{stats.held}</dd></div>
      <div><dt>举报</dt><dd>{stats.reports}</dd></div>
      {visibleKinds.filter(k=>stats.byKind[k]!==undefined).map(k=><div key={k}>
        <dt>{kinds[k]}</dt><dd>{stats.byKind[k]}</dd>
      </div>)}
    </dl>
  </section>;
}

function Contacts({ data, circle, confirm }: { data: CircleHubView; circle: CircleDirectoryItem; confirm: Confirm }) {
  const contacts = data.contacts ?? [];
  return <section className="v55-panel ch-stack">
    <h2>联系请求</h2>
    <p>双方同意后才能看到彼此的账号。</p>
    {contacts.map(c=>{
      const target = {circleId:circle.id,contactId:c.id,confirmed:true} as const;
      return <div key={c.id} className="ch-line v55-between">
        <div>
          <small>{c.incoming ? "来自「"+c.alias+"」的请求" : "已向「"+c.alias+"」发出请求"}</small>
          <h3>{c.title}</h3>
          {c.bio && <p className="ch-copy">{c.bio}</p>}
        </div>
        {c.status === "accepted" ? <strong>已同意 {c.handle && "· @"+c.handle}</strong>
          : c.status === "declined" ? <small>{c.incoming ? "已婉拒" : "对方已婉拒"}</small>
          : c.incoming && !circle.archived ? <div className="v55-row">
            <button className="v55-primary" disabled={!data.canPost} onClick={()=>confirm({...target,kind:"acceptContact"},"同意交换账号","同意后，你与「"+c.alias+"」都可以看到彼此的平台账号。")}>同意</button>
            <button onClick={()=>confirm({...target,kind:"declineContact"},"婉拒请求","婉拒「"+c.alias+"」对「"+c.title+"」的联系请求。")}>婉拒</button>
          </div> : <small>等待回应</small>}
      </div>;
    })}
    {!contacts.length && <p className="v55-empty">还没有联系请求。</p>}
  </section>;
}

function Listing({ item, data, confirm, report, recommended, refresh }: {
  refresh: () => void;
  item: CircleListing; data: CircleHubView; confirm: Confirm; report: () => void; recommended: boolean;
}) {
  const manager = data.circle?.role === "founder" || data.circle?.role === "moderator";
  const archived = data.circle?.archived;
  const rec = recommended ? data.recommendations.find(r=>r.listingId===item.id) : undefined;
  const ownTitle = rec && data.listings.find(p=>p.id===rec.mineId)?.title;
  const complaints = data.reports?.filter(r=>r.listingId===item.id);
  const contact = data.contacts?.find(c=>c.listingId===item.id && !c.incoming);
  const button = (kind: ListingAction, label: string, info = item.title) =>
    <button className={kind==="contact" ? "v55-primary" : ""} onClick={()=>
      confirm({kind,circleId:item.circleId,listingId:item.id,confirmed:true},label,info)}>{label}</button>;
  return <article className="v55-panel ch-stack" data-testid="hub-listing">
    <div className="v55-between">
      <div className="v55-row">
        <span className="v55-pill">{kinds[item.kind]}</span>
        {item.pinned && <small><Pin/> 置顶</small>}
        {item.featured && <small>精选</small>}
        {item.state!=="active" && <span className="v55-pill" data-tone="amber">{item.state==="paused" ? "暂停展示" : item.state==="held" ? (item.reason==="管理员已下架" ? "已下架" : "待复核") : "已关闭"}</span>}
        {item.city && <small><MapPin/> {item.city}</small>}
      </div>
      <small>{when(item.createdAt)}</small>
    </div>
    <div>
      <h2>{item.title}</h2>
      <small>{item.alias}{item.mine && " · 我"}{item.bio && " · "+item.bio}</small>
    </div>
    {item.body && item.body!==item.title && <p className="ch-copy">{item.body}</p>}
    <Facts fields={item.fields}/>
    {rec && <div className="v55-quote">
      {rec.status === "UNKNOWN" ? <>
        <span className="v55-pill" data-tone="amber">待确认</span>
        <p>请先核对缺少的条件，再决定是否联系。</p>
      </> : <strong><Sparkles/> {ownTitle ? "与你的「"+ownTitle+"」匹配" : "推荐理由"}</strong>}
      <div>{rec.status !== "UNKNOWN" && "匹配度 " + rec.score + " 分 · "}{rec.reasons.join(" · ")}</div>
    </div>}
    {rec?.botrank && !archived && <RankFeedbackMenu circleId={item.circleId} reference={rec.botrank} onChange={refresh} />}
    {item.reason && <p>{item.reason}</p>}
    {manager && complaints?.map((r,i)=><p className="v55-quote" key={i}>举报原因 · {r.reason}</p>)}
    {!archived && item.state!=="closed" && <footer className="v55-row">
      {item.mine && button("close","撤回帖子","撤回「"+item.title+"」后，该帖将不再参与推荐。")}
      {!item.mine && item.state==="active" && <>
        {contact ? <span className="v55-pill">{contact.status==="declined" ? "对方已婉拒" : contact.status==="accepted" ? "已同意 · @"+(contact.handle??"") : "已请求联系"}</span>
          : data.canPost && button("contact","请求联系","向「"+item.alias+"」发起联系请求。对方同意后，你们将互相看到平台账号。")}
        {recommended && button("dismiss","不合适","仅在本圈隐藏这条推荐。")}
        <button className="v55-link" onClick={report}>举报</button>
      </>}
      {manager && item.state!=="paused" && <details>
        <summary>管理帖子</summary>
        <div className="v55-row">
          {item.state==="held" ? button("release","通过复核") : <>
            {button("pin",item.pinned?"取消置顶":"置顶")}
            {button("feature",item.featured?"取消精选":"设为精选")}
            {button("hide","下架","下架「"+item.title+"」后，将停止推荐并清除关联联系请求。")}
          </>}
        </div>
      </details>}
    </footer>}
  </article>;
}

function Stamp({ template }: { template: CircleTemplate }) {
  const Icon = { buddy: UsersRound, trade: Globe2, community: MessageCircle, project: Handshake }[template];
  return <span className="ch-stamp" data-tone={template}><Icon aria-hidden="true"/></span>;
}

function Tags({ circle }: { circle: CircleDirectoryItem }) {
  const { policy } = circle;
  return <div className="v55-row ch-tags">
    <span>{templates[policy.template]}</span>
    <span>{policy.region === "only" ? "仅限"+policy.city : regions[policy.region]+(policy.city ? " · "+policy.city : "")}</span>
    <span>{admission[policy.admission]}</span>
    {policy.tags.map(tag=><span key={tag}>#{tag}</span>)}
  </div>;
}

function circleOption(circle: CircleDirectoryItem) {
  const count = circle.recommendationCount;
  return circle.name + " · #" + circle.id.slice(-6) + (count ? " · "+count+" 条推荐" : "");
}

function Directory({ circles, create, navigate }: {
  circles: CircleDirectoryItem[]; create: () => void; navigate: (id:string) => void;
}) {
  const [query,setQuery] = useState("");
  const [tab,setTab] = useState<"all" | "joined" | "requests">("all");
  const [template,setTemplate] = useState("");
  const requests = (c:CircleDirectoryItem) => c.status==="pending" || c.status==="invited";
  const joined = circles.filter(c=>c.role);
  const invites = circles.filter(requests);
  const list = (tab==="requests" ? invites : tab==="joined" ? joined : circles)
    .filter(c=>!template || c.policy.template===template)
    .filter(c=>matchesCircleQuery(c,query));
  return <>
    <div className="ch-lead">
      <span className="ch-stamp"><Compass/></span>
      <div><h1>圈子</h1><p>找同好、约活动、对接供需。每个圈子独立推荐。</p></div>
      <button className="v55-primary" onClick={create} data-testid="hub-new-circle"><Plus/>创建圈子</button>
    </div>
    <div className="v55-row">
      <label className="ch-search"><Search aria-hidden="true"/>
        <input type="search" aria-label="搜索圈子" placeholder="圈名、城市或编号" maxLength={100} title="可搜索圈名、城市、行业、主题或短编号" value={query} onChange={e=>setQuery(e.target.value)}/>
      </label>
      <label><select className="ch-template-select" aria-label="按圈子类型筛选" value={template} onChange={e=>setTemplate(e.target.value)}>
        <option value="">全部类型</option>
        {Object.entries(templates).map(([key,label])=><option key={key} value={key}>{label}</option>)}
      </select></label>
    </div>
    <nav className="ch-tabs" aria-label="切换圈子列表">
      <button aria-current={tab==="all"?"page":undefined} onClick={()=>setTab("all")}>发现圈子</button>
      <button aria-current={tab==="joined"?"page":undefined} onClick={()=>setTab("joined")}>我的圈子 · {joined.length}</button>
      <button aria-current={tab==="requests"?"page":undefined} onClick={()=>setTab("requests")}>邀请与申请 · {invites.length}</button>
    </nav>
    <div className="ch-grid">
      {list.map(c=><article key={c.id} className="v55-panel ch-card">
        <header className="v55-row">
          <Stamp template={c.policy.template}/>
          <div>
            <h3>{c.name} <small>#{c.id.slice(-6)}</small></h3>
            <small>{c.members} 位成员 · 近 7 天 {c.activity7d} 条动态</small>
            {!!c.recommendationCount && <div className="v55-pill"><Bell/> {c.recommendationCount} 条推荐</div>}
          </div>
        </header>
        {c.description && <p>{c.description}</p>}
        <Tags circle={c}/>
        <footer className="v55-between">
          <strong>{c.archived ? "已归档" : c.role ? roles[c.role] : c.status==="pending" ? "待审核" :
            c.status==="invited" ? "邀请你加入" : c.status==="removed" ? "已被移出" : ""}</strong>
          <button onClick={()=>navigate(c.id)} aria-label={"查看圈子 "+c.name}>{c.role?"进入圈子":requests(c)?"查看详情":"了解圈子"}<ArrowRight/></button>
        </footer>
      </article>)}
    </div>
    {!list.length && <div className="v55-empty">
      {query || template ? "没有找到符合条件的圈子，试试其他关键词或类型。" : tab==="requests" ? "暂无邀请或申请。" :
        tab==="joined" ? "你还没有加入圈子。去发现圈子看看吧。" : "还没有可发现的圈子，创建第一个圈子吧。"}
    </div>}
  </>;
}

function Enrollment({ circle, confirm }: { circle: CircleDirectoryItem; confirm: Confirm }) {
  const scope = {circleId:circle.id,confirmed:true} as const;
  const requested = circle.status==="pending";
  const invited = circle.status==="invited";
  const apply = !invited && circle.policy.admission==="review";
  const label = invited ? "接受邀请" : apply ? "申请加入" : "加入圈子";
  if (circle.archived || circle.status==="removed") return <p className="v55-empty">当前无法加入该圈子。</p>;
  return <div className="v55-panel ch-stack">
    <p><LockKeyhole/> {requested ? "申请已提交，等待管理员审核。" : invited ? "你收到了本圈的邀请。" :
      circle.policy.admission==="invite" ? "本圈仅接受邀请加入。" : "加入后可查看圈内动态和供需信息。"}</p>
    <div className="v55-row">
      {!requested && (invited || circle.policy.admission!=="invite") &&
        <button className="v55-primary" onClick={()=>confirm({...scope,kind:"join"},label,"申请或加入「"+circle.name+"」后，本圈管理员可见你的账号。")}>{label}</button>}
      {(requested || invited) && <button onClick={()=>confirm({...scope,kind:"leave"},invited?"拒绝邀请":"撤回申请",circle.name)}>
        {invited ? "拒绝邀请" : "撤回申请"}
      </button>}
    </div>
  </div>;
}

type Popup =
  | { kind:"create"|"settings"|"profile"|"publish" }
  | { kind:"report"; item:CircleListing }
  | { kind:"confirm"; action:CircleHubAction; label:string; detail:string };
type RoomTab = "feed" | "recommend" | "contacts" | "review" | "manage" | "metrics";

function Room({ data, circle, viewerHandle, confirm, open, opportunities, openRank, refresh }: {
  openRank: () => void; refresh: () => void;
  data:CircleHubView; circle: CircleDirectoryItem; viewerHandle:string; confirm:Confirm; open:(p:Popup)=>void;
  opportunities: CircleHubProps["onOpenOpportunities"];
}) {
  const [selected,setSelected] = useState<RoomTab>("feed");
  const [filter,setFilter] = useState("all");
  const [query,setQuery] = useState("");
  const { policy, role, archived } = circle;
  const manager = role==="founder" || role==="moderator";
  const scope = {circleId:circle.id,confirmed:true} as const;
  const transfer = data.governance?.transferTo;
  const recipient = transfer===viewerHandle;
  const inbox = data.contacts?.filter(c=>c.incoming && c.status==="pending").length ?? 0;
  const review = data.listings.filter(p=>p.state==="held" || data.reports?.some(r=>r.listingId===p.id));
  const notices = data.notices.filter(n=>n.circleId===circle.id);
  const tabs: {id:RoomTab;title:string;count?:number}[] = [
    {id:"feed",title:"圈内动态"}, {id:"recommend",title:"推荐",count:data.recommendations.length}, {id:"contacts",title:"联系",count:inbox},
  ];
  if (manager) {
    tabs.push({id:"review",title:"待处理",count:review.length});
    if (data.governance) tabs.push({id:"manage",title:"管理",count:data.governance.pending.length});
    if (data.stats) tabs.push({id:"metrics",title:"运营数据"});
  }
  const tab = tabs.some(t=>t.id===selected) ? selected : "feed";
  const byId = new Map(data.listings.map(p=>[p.id,p]));
  const matches = Array.from(new Set(data.recommendations.map(r=>r.listingId)))
    .map(id=>byId.get(id)).filter((p):p is CircleListing=>!!p);
  const show = tab==="review" ? review : tab==="recommend" ? matches :
    data.listings.filter(p=>filter==="all" ? p.state==="active" : filter==="mine" ? p.mine :
      p.state==="active" && (filter==="featured" ? p.featured : filter===p.kind))
      .filter(p=>[p.title,p.body,p.city,p.alias,...Object.values(p.fields)].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  if (archived) return <div className="v55-panel ch-stack">
    <h1>{circle.name} · 已归档</h1>
    <p>圈子已停止加入、发帖与推荐。</p>
    {role && role!=="founder" && <button className="ch-danger" onClick={()=>confirm({...scope,kind:"leave"},"退出圈子",departureNotice(circle.name))}>退出圈子</button>}
  </div>;
  return <>
    <div className="ch-lead">
      <Stamp template={policy.template}/>
      <div>
        <h1>{circle.name}</h1>
        <small>#{circle.id.slice(-6)} · {circle.members} 位成员{role && " · "+roles[role]} {archived && " · 已归档"}</small>
        {circle.description && <p>{circle.description}</p>}
      </div>
      {data.canPost && <button className="v55-primary" onClick={()=>open({kind:"publish"})}><CirclePlus/>发布<span className="ch-optional">帖子</span></button>}
    </div>
    <Tags circle={circle}/>
    <details className="v55-soft">
      <summary>圈规与匹配方式</summary>
      <p className="ch-copy">{policy.rules || "圈主还没有补充圈规。"}</p>
      <p>{policy.autoMatch ? "按本圈的地域和字段规则推荐互补供需或约伴信息。" : "本圈未开启自动推荐。"}</p>
      {policy.autoMatch && <RankSummary value={policy.botRank ?? {}}/>}
      <MatchGuide fields={policy.fields}/>
      {policy.fields.length>0 && policy.kinds.includes("discussion") && <small>发布交流帖时，以下字段均可选填。</small>}
      {policy.fields.length>0 && <Facts fields={Object.fromEntries(policy.fields.map(f=>[f.name,
        (f.required?"必填 · ":"")+matchHint(f,policy.fields)]))}/>}
    </details>
    {!role ? <Enrollment circle={circle} confirm={confirm}/> : <>
      {transfer && (recipient || role==="founder") && <div className="v55-soft v55-between">
        <strong>{recipient ? "圈主希望将圈子移交给你" : "等待 @"+transfer+" 接任圈主"}</strong>
        {recipient && <button onClick={()=>confirm({...scope,kind:"acceptTransfer"},"接任圈主","你将管理「"+circle.name+"」，原圈主将成为普通成员。")}>接任圈主</button>}
        <button onClick={()=>confirm({...scope,kind:"cancelTransfer"},"取消移交",circle.name)}>取消移交</button>
      </div>}
      <div className="v55-row">
        {data.profile && !archived && <button onClick={()=>open({kind:"profile"})}>圈内资料 · {data.profile.alias}</button>}
        {data.canPost && policy.autoMatch && <BotRankEntry open={openRank} />}
        {opportunities && !archived && <button onClick={()=>opportunities(circle.id)}>合作机会 <ArrowRight/></button>}
        {role!=="founder" && <button className="v55-link" onClick={()=>confirm({...scope,kind:"leave"},"退出圈子",departureNotice(circle.name))}>退出圈子</button>}
      </div>
      {!data.canPost && !archived && <p className="v55-quote">当前暂时无法在本圈发帖。</p>}
      {tab==="feed" && filter!=="mine" && data.listings.some(p=>p.mine && p.state==="paused") &&
        <button className="v55-link" onClick={()=>{setFilter("mine");setQuery("");}}>圈规已变更，查看我暂停展示的帖子</button>}
      {tab==="feed" && !!notices.length && <button className="v55-pending ch-tagline" onClick={()=>setSelected("recommend")}>
        <Bell/><span>{notices[0]?.title}</span><strong>查看推荐</strong>
      </button>}
      <nav className="ch-tabs" aria-label="圈内栏目">
        {tabs.map(t=><button key={t.id} onClick={()=>setSelected(t.id)} aria-current={tab===t.id?"page":undefined}>
          {t.title}{!!t.count && <span className="v55-count">{t.count}</span>}
        </button>)}
      </nav>
      {tab==="metrics" && data.stats && <Statistics stats={data.stats}/>}
      {tab==="manage" && data.governance && <Management circle={circle} governance={data.governance} viewerHandle={viewerHandle}
        confirm={confirm} configure={()=>open({kind:"settings"})}/>}
      {tab==="contacts" && <Contacts data={data} circle={circle} confirm={confirm}/>}
      {tab==="feed" && <div className="v55-row">
        <label className="ch-search"><Search/><input type="search" value={query} placeholder="搜索本圈供需和帖子" aria-label="搜索本圈"
          onChange={e=>setQuery(e.target.value)}/></label>
        <label><select className="ch-template-select" value={filter} aria-label="按帖子类型筛选" onChange={e=>setFilter(e.target.value)}>
          <option value="all">全部动态</option><option value="mine">我的发布</option><option value="featured">圈内精选</option>
          {policy.kinds.map(k=><option key={k} value={k}>{kinds[k]}</option>)}
        </select></label>
      </div>}
      {(tab==="feed" || tab==="recommend" || tab==="review") && <>
        {show.map(item=><Listing key={item.id} item={item} data={data} confirm={confirm}
          refresh={refresh} recommended={tab==="recommend"} report={()=>open({kind:"report",item})}/>)}
        {!show.length && <p className="v55-empty">{tab==="review" ? "没有待复核或被举报的帖子。" :
          tab==="recommend" ? (policy.autoMatch ? "还没有相匹配的帖子。发布一条供需或约伴信息，助手会在本圈内寻找伙伴。" : "本圈未开启自动推荐。") :
          filter!=="all" || query ? "没有符合条件的帖子。" : "本圈还没有动态。"}</p>}
      </>}
    </>}
  </>;
}

function permissionKey(circle: CircleDirectoryItem | undefined, canPost?: boolean) {
  return circle && [circle.id,circle.version,circle.role,circle.status,canPost].join("|");
}

export function CircleHub(props: CircleHubProps) {
  const [id,setId] = useState(props.initialCircleId ?? "");
  const [rankOpen, setRankOpen] = useState(false);
  const [data,setData] = useState<CircleHubView>();
  const [popup,setPopup] = useState<Popup | null>(props.startCreating ? {kind:"create"} : null);
  const [busy,setBusy] = useState(false);
  const [loading,setLoading] = useState(false);
  const [status,setStatus] = useState("");
  const [connection,setConnection] = useState("");
  const [error,setError] = useState("");
  const seq = useRef(0);
  const writing = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);
  const lastPermission = useRef<string | undefined>(undefined);
  const circle = data?.circle;
  const close = () => { setPopup(null); setError(""); };
  const open = (dialog:Popup) => { setPopup(dialog); setError(""); setStatus(""); };
  const confirm: Confirm = (action,label,detail) => open({kind:"confirm",action,label,detail});
  const navigate = (next:string) => {
    if (writing.current || next === id) return;
    ++seq.current;
    lastPermission.current=undefined;
    close(); setStatus(""); setData(undefined); setConnection(""); setId(next);
    scroller.current?.scrollTo(0,0);
    props.onSelectCircle?.(next || null);
  };

  const refresh = useCallback(async (manual = false) => {
    if (writing.current) return;
    const request = ++seq.current;
    if (manual) { setLoading(true); setError(""); setStatus(""); }
    try {
      const next = await platformApi.circleHub(id ? {kind:"view",circleId:id} : {kind:"discover"});
      if (request !== seq.current) return;
      const permission = permissionKey(next.circle,next.canPost);
      if (lastPermission.current && lastPermission.current !== permission) {
        setRankOpen(false);
        setPopup(null);
        setError("");
        setStatus("圈规或成员权限已有变化，请重新确认后再操作。");
      }
      setConnection("");
      lastPermission.current=permission;
      setData(next);
    } catch (err) {
      if (request === seq.current) {
        setConnection(err instanceof Error ? err.message : "读取圈子失败，请重试。");
        if (err instanceof ApiHttpError && [401,403,404].includes(err.status)) { setData(undefined); setPopup(null); setRankOpen(false); }
      }
    } finally {
      if (request === seq.current) setLoading(false);
    }
  },[id]);
  useEffect(()=>{
    void refresh();
    const poll = () => { if (!document.hidden) void refresh(); };
    const timer = window.setInterval(poll,20000);
    window.addEventListener("focus",poll);
    document.addEventListener("visibilitychange",poll);
    return ()=>{
      ++seq.current;
      window.clearInterval(timer);
      window.removeEventListener("focus",poll);
      document.removeEventListener("visibilitychange",poll);
    };
  },[refresh]);

  const commit: Commit = async (action, message) => {
    if (writing.current) return;
    writing.current=true;
    setBusy(true); setLoading(false); setError("");
    const request=++seq.current;
    try {
      const result=await platformApi.circleHub(action);
      if (request!==seq.current) return;
      const target=result.circle?.id ?? "";
      lastPermission.current=permissionKey(result.circle,result.canPost);
      setData(result); setId(target); setConnection(""); close();
      if (target!==id) props.onSelectCircle?.(target || null);
      if (["join","leave","create","configure","acceptTransfer","archive"].includes(action.kind)) props.onMembershipChange();
      let feedback = message;
      if (action.kind==="publish" && result.listings.some(x=>x.mine && x.state==="held" && x.title===action.draft.title.trim())) {
        feedback="帖子待复核，请在「我的发布」中查看原因。";
      }
      setStatus(feedback);
      scroller.current?.scrollTo(0,0);
    } catch (err) {
      if (request===seq.current) setError(err instanceof Error ? err.message : "操作没有完成，请刷新后再试。");
    } finally {
      writing.current=false;
      if (request===seq.current) setBusy(false);
    }
  };
  const sheet = {busy,close,commit,error:error || connection};
  const joined = data?.circles.filter(c=>c.role && c.id!==id) ?? [];
  if (rankOpen && circle?.role && !circle.archived && data?.canPost && circle.policy.autoMatch) {
    return <BotRankWorkspace circleId={circle.id} scopeName={circle.name} policy={circle.policy} founder={circle.role==="founder"} backLabel="圈内动态"
      onBack={() => { setRankOpen(false); void refresh(); }} />;
  }
  return <main className="bc-stage v55-home ch-hub" data-testid="circle-hub">
    <header className="ch-top v55-between">
      <button className="v55-link" aria-label={id?"返回圈子列表":"返回"} disabled={busy}
        onClick={()=>id?navigate(""):props.onClose()}><ArrowLeft/>{id?"圈子列表":"返回"}</button>
      {(id || joined.length>0) && <select aria-label="切换圈子" disabled={busy} value={id} onChange={e=>navigate(e.target.value)}>
        <option value="">发现圈子</option>
        {id && <option value={id}>{circle?.name ?? "正在读取…"}</option>}
        {joined.map(c=><option key={c.id} value={c.id}>{circleOption(c)}</option>)}
      </select>}
      <button className="v55-icon" aria-label="刷新圈子" disabled={busy || loading} onClick={()=>void refresh(true)}><RefreshCw/></button>
    </header>
    <div className="v55-scroll" ref={scroller}>
      <div className="v55-content ch-body">
        {(error || connection) && !popup && <p role="alert" className="v55-alert">{error || connection}</p>}
        <div role="status" aria-live="polite" className="ch-status">{loading || (!data && !error && !connection) ? "正在读取圈子…" : status}</div>
        {data && (circle ? <Room key={circle.id} circle={circle} data={data} confirm={confirm}
          viewerHandle={props.viewerHandle} open={open} opportunities={props.onOpenOpportunities}
          openRank={() => setRankOpen(true)} refresh={() => void refresh()}/> :
          <Directory circles={data.circles} create={()=>open({kind:"create"})} navigate={navigate}/>)}
      </div>
    </div>
    {popup?.kind==="create" && <ConfigureCircle {...sheet}/>}
    {popup?.kind==="settings" && circle?.role==="founder" && <ConfigureCircle {...sheet} existing={circle}/>}
    {popup?.kind==="publish" && circle && data?.profile && data.canPost && <Compose {...sheet} circle={circle} alias={data.profile.alias}/>}
    {popup?.kind==="profile" && circle && data?.profile && <EditProfile {...sheet} circle={circle} profile={data.profile} muted={!data.canPost}/>}
    {popup?.kind==="report" && <Report {...sheet} item={popup.item}/>}
    {popup?.kind==="confirm" && <ConfirmSheet title={popup.label} close={close} label={popup.label} busy={busy} error={error}
      confirm={()=>void commit(popup.action,"操作已完成")}><p>{popup.detail}</p></ConfirmSheet>}
  </main>;
}
