// Exact, bounded offline operations. A rejected input must never fall through
// to the generic draft template and be recorded as an attachment analysis.
interface DocumentResult {
  readonly filename: string;
  readonly content: string;
  readonly language: "markdown";
  readonly summary: string;
}
type Outcome = DocumentResult | { readonly error: string };
const salesName = "sales-total.md";
const invitationName = "interview-invitation.md";
const connect = "请在设置中连接能处理此任务的本机或云端助手。";
const unsupported = { error: "内置助手未能完整处理资料，未生成交付物。" + connect };

function salesRows(text: string): { amount: bigint; unit: string } | null {
  const lines = text.split(/\r\n?|\n/u).map(s => s.trim()).filter(Boolean);
  if (!lines.length) return null;
  const header = lines[0] ?? "";
  const sep = header.includes("\t") ? "\t" : ",";
  const columns = header.split(sep).map(s => s.trim());
  const field = /^(?:销量|销售量|数量|units|quantity)(?:[（(](台|件|个|份|套)[）)])?$/iu;
  const index = columns.findIndex(s => field.test(s));
  const table = index >= 0;
  if (table && (lines.length < 2 || columns.filter(s => field.test(s)).length !== 1)) return null;
  let amount = 0n;
  let unit = table ? field.exec(columns[index] ?? "")?.[1] ?? "" : "";
  for (const line of lines.slice(table ? 1 : 0)) {
    // Reject malformed/quoted CSV, mixed units, subtotals, decimals and
    // unrecognized rows. Do not accidentally sum IDs, prices or dates.
    if (/(?:合计|总计|小计|总销量|总销售量|total|["“”])/iu.test(line)) return null;
    const cells = line.split(sep);
    if (table && cells.length !== columns.length) return null;
    const value = table ? cells[index]?.trim() : line;
    if (!value) return null;
    const row = table ? /^(\d{1,16})\s*([台件个份套]?)$/u.exec(value)
      : /^(?:[^,，;；\t]{0,100}?(?:销量|销售量|数量)\s*[：:=]?\s*)?(\d{1,16})\s*([台件个份套]?)$/u.exec(value);
    if (!row?.[1] || (!table && (line.match(/销量|销售量|数量/gu)?.length ?? 0) > 1)) return null;
    if (unit && row[2] && row[2] !== unit) return null;
    unit ||= row[2] ?? "";
    amount += BigInt(row[1]);
  }
  return { amount, unit };
}

function salesTotal(goal: string, inputs: readonly Buffer[]): Outcome {
  if (!/(?:总(?:销量|销售量|数量)|(?:销量|销售量|数量).{0,6}(?:合计|汇总|求和|总和))/u.test(goal)
      || /(?:只算|仅统计|排除|不含|剔除|扣除|分组|分别|平均|环比|同比|最高|最低|按.{1,8}统计)/u.test(goal)) return unsupported;
  const format = /(合计|总计|总销量)([：:]\s*)[XxＸ]\s*([台件个份套]?)/u.exec(goal);
  let unit = format?.[3] ?? "";
  let amount = 0n;
  for (const data of inputs) {
    let rows;
    try {
      rows = salesRows(new TextDecoder("utf-8", { fatal: true }).decode(data));
    } catch {
      return unsupported;
    }
    if (!rows || (unit && rows.unit && rows.unit !== unit)) return unsupported;
    unit ||= rows.unit;
    amount += rows.amount;
  }
  const prefix = format ? String(format[1]) + String(format[2]) : "合计：";
  const content = prefix + String(amount) + (unit ? " " + unit : "");
  return { filename: salesName, content, language: "markdown", summary: content };
}

const day = /(?:下周|本周|周|星期)[一二三四五六日天]|(?:\d{4}年)?\d{1,2}月\d{1,2}[日号]/u;
const time = /(?:上午|中午|下午|早上|晚上)?(?:[01]?\d|2[0-3])(?:点(?:半|[0-5]?\d分)?|[:：][0-5]\d)/u;

function cappedInvitation(goal: string, content: string): Outcome {
  const limit = /(?:不超过|最多|限)?\s*(\d+)\s*(?:个)?字/u.exec(goal);
  if (limit && Array.from(content).length > Number(limit[1])) return unsupported;
  return {filename: invitationName, language: "markdown", content, summary: "面试邀请正文"};
}

function invitation(goal: string): Outcome {
  const date = day.exec(goal);
  const clock = time.exec(goal);
  if (!date || !clock || clock.index < date.index) return unsupported;
  const name = /邀请\s*([\p{L}·]{1,16}?)(?:于|在)?\s*$/u.exec(goal.slice(0,date.index))?.[1];
  const detail = /^(?:参加|前往|到|在)\s*([^，。；,]{1,32}?)的([^，。；,]{1,24}?)面试/u.exec(
    goal.slice(clock.index + clock[0].length).trim(),
  );
  const signature = /落款(?:是|为|[：:])?\s*([^，。；,\n]{1,24})/u.exec(goal)?.[1];
  if (!name || !detail || !signature) return unsupported;
  const content = name + "，您好！诚邀您于" + date[0] + clock[0] + "到" + String(detail[1]) +
    "参加" + String(detail[2]) + "面试。期待您的回复！\n" + signature;
  return cappedInvitation(goal,content);
}

export function builtinDocument(goal: string, inputs: readonly Buffer[]): Outcome | null {
  if (inputs.length) return salesTotal(goal, inputs);
  if (/(?:根据|读取|分析|处理|汇总|统计).{0,12}(?:附件|上传的文件)/u.test(goal)) return unsupported;
  if (/面试邀请|邀请.{1,48}参加.{1,48}面试/u.test(goal)) return invitation(goal);
  return null;
}

export function reviseBuiltinDocument(
  goal: string, previous: {filename: string; content: string} | undefined, feedback: string,
): Outcome | null {
  if (previous?.filename === salesName) {
    return {error: "请新建任务并附上更新后的完整销量表，或连接其他助手进行修改。"};
  }
  if (previous?.filename !== invitationName) return null;
  const replacement = feedback.split(/(?:改成|改为|调整到|调整为|换到)/u).at(-1) ?? "";
  const clock = time.exec(replacement);
  if (!clock || replacement === feedback) return unsupported;
  const date = day.exec(replacement);
  const content = previous.content.replace(time,clock[0]);
  return cappedInvitation(goal,date ? content.replace(day,date[0]) : content);
}

export { unsupported as unsupportedDocument };
