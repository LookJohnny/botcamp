/** Only user-selected facts leave this parser. Never accept permissions, IDs or
 * attestations supplied by an external assistant. No storage or network here. */
export const personalKinds = ["need", "offer", "ability", "preference", "interest", "boundary"] as const;
export type PersonalKind = typeof personalKinds[number];
export interface PersonalEntry {
  kind: PersonalKind;
  text: string;
  basis: "explicit" | "inferred";
  source: string;
  scope: "private" | "matching";
  days: number;
}
export interface PersonalMemory extends PersonalEntry {
  id: string;
  version: number;
  updatedAt: number;
  expiresAt: number;
}
export interface PersonalView {
  items: PersonalMemory[];
  revision: string;
  remoteEnabled?: boolean;
  notice?: string;
}
export type PersonalRef = Pick<PersonalMemory, "id" | "version">;
export type PersonalAction =
  | {kind:"list"}
  | {kind:"save"; items:PersonalEntry[]; confirmed:true}
  | ({kind:"replace"; item:PersonalEntry; confirmed:true} & PersonalRef)
  | ({kind:"delete"; confirmed:true} & PersonalRef)
  | {kind:"clear"; revision:string; confirmed:true};

export function personalPrompt(source:string):string {
  const label = source.replace(/[^\p{L}\p{N} ._-]/gu,"").trim().slice(0,40) || "AI";
  return [
    "请帮我整理可供 BotCamp 核对的合作档案。来源为 " + label + "。",
    "仅依据你本次确实可见且获准使用的信息。没有记忆时请先向我提问。不要编造，不要执行操作或发送信息。",
    "只写有用的短句，保留数量、币种、时间、地点、否定和条件依赖。能力需说明本人、团队或助手的贡献及可证实结果。",
    "不要包含姓名、联系方式、客户名、密码、密钥、原始会话、私人底价、商业机密和第三方个人信息。",
    "每件事一条。kind 取 need 需求、offer 供给、ability 工作经历、interest 兴趣、preference 偏好、boundary 限制。",
    "basis 取 explicit 本人明确表达或 inferred 你的推断，未知内容省略。不要将推断写成事实。",
    '仅输出 JSON。格式为 {"items":[{"kind":"need","text":"一条完整陈述","basis":"explicit"}]}。最多 30 条，每条不超过 800 字。没有资料时返回空数组。'
  ].join("\n");
}

export function personalText(value: unknown, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max ||
      /[\p{Cc}]/u.test(value.replace(/[\n\t\r]/gu,"")) || /[\ud800-\udfff]/u.test(value)) {
    throw new Error("请检查来源、文本长度和不可见字符。");
  }
  if (/(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[a-zA-Z0-9._~+/=-]{12,}|\bsk-[\w-]{16,}|(?:password|api[_ -]?key|口令|密码|密钥)\s*[:=：]\s*\S+)/iu.test(value)) {
    throw new Error("请先移除密码、密钥等敏感信息。");
  }
  return value.trim();
}

export function parsePersonalSummary(text:string,source:string):PersonalEntry[] {
  const label = personalText(source,40);
  if (!text.trim()) return [];
  if (text.length > 40_000) throw new Error("摘要过长，请分批整理。");
  let raw = text.trim();
  if (raw.startsWith("\x60\x60\x60")) {
    const match = /^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/iu.exec(raw);
    if (!match) throw new Error("请检查 JSON 代码块是否完整。");
    raw = (match[1] ?? "").trim();
  }
  const result:PersonalEntry[]=[];
  function add(kind:unknown, value:unknown,basis:unknown) {
    if (!personalKinds.includes(kind as PersonalKind)) throw new Error("存在无法识别的资料类型，请按模板整理。");
    if (result.length >= 30) throw new Error("每次最多 30 条，请分批整理。");
    result.push({kind:kind as PersonalKind, text:personalText(value,800),source:label,
      basis:basis==="explicit"?"explicit":"inferred",scope:"private",days:30});
  }
  if (raw.startsWith("[") || raw.startsWith("{")) {
    let obj:unknown;
    try { obj=JSON.parse(raw); } catch { throw new Error("摘要 JSON 不完整，请重新复制。"); }
    const items:unknown=Array.isArray(obj)?obj:obj && typeof obj==="object" && "items" in obj ? obj.items : null;
    if (!Array.isArray(items)) throw new Error("需要包含 items 列表的摘要。");
    for (const v of items) {
      if (!v || typeof v!=="object") throw new Error("每条资料都需要类型和内容。");
      add(v.kind,v.text,v.basis);
    }
  } else {
    // A pasted paragraph is one statement. Splitting at commas can lose a conditional price.
    for (const line of raw.split(/\n\s*\n/u)) {
      if (!line.trim()) continue;
      const kind=/求购|采购|寻找|想找|需要|looking for/iu.test(line) ? "need"
        : /供应|提供服务|可提供|供货|offer/iu.test(line) ? "offer"
        : /我负责|本人负责|我主导|独立完成|参与过|I led/iu.test(line) ? "ability"
        : /禁止|不要|不接受|不能接受/iu.test(line) ? "boundary"
        : /兴趣|爱好|喜欢/iu.test(line) ? "interest" : "preference";
      add(kind,line,"inferred");
    }
  }
  return result;
}
