// Closed, non-negative ranges. Keep currency, quantity unit and payment period
// separate from the magnitude: "万件" must never be interpreted as a salary.
type Interval = { low: bigint; high?: bigint; unit: string; period: string };
const magnitudes = new Map([
  ["百",100n], ["千",1000n], ["k",1000n], ["万",10000n], ["十万",100000n],
  ["百万",1000000n], ["千万",10000000n], ["亿",100000000n],
]);
const aliases = new Map([
  ...["元","人民币","元人民币","人民币元","rmb","cny","¥"].map(s => [s,"cny"] as const),
  ...["美元","美金","usd","$"].map(s => [s,"usd"] as const),
  ["公斤","kg"], ["千克","kg"], ["克","g"], ["千米","km"], ["米","m"],
  ["个月","月"], ["日","天"], ["时","小时"], ["平米","平方米"],
]);
const canonical = (unit: string) => aliases.get(unit) ?? unit;
const units = new Set([
  "cny","usd","岁","年","月","周","天","小时","分钟","秒","%",
  "人","位","名","件","套","个","台","箱","只","双","批","份","本","张","辆","包","瓶","袋",
  "吨","kg","g","km","m","平方米","升","毫升",
]);
const currency = /^(人民币|美元|美金|usd|rmb|cny|[¥$])/;
const numeral = /^(?:(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,8}))?|([一二两三四五六七八九]))/;
// The negative lookaheads preserve measurement units such as 千克 and kg.
const magnitude = /^(十万|百万|千万|亿|万|千(?![克米])|百|k(?![gm]))/;
const periodSuffix = /\s*\/\s*(年|月|周|天|日|小时|时)$/;

function endpoint(raw: string) {
  const prefix = currency.exec(raw)?.[1] ?? "";
  const text = raw.slice(prefix.length).trimStart();
  const digits = numeral.exec(text);
  const rest = text.slice(digits?.[0].length ?? 0).trimStart();
  const scale = magnitude.exec(rest)?.[1] ?? "";
  if (!digits && !["十万","百万","千万"].includes(scale)) return;
  if (digits?.[3] && !scale) return;
  const tail = rest.slice(scale.length).trimStart();
  const period = periodSuffix.exec(tail);
  const suffix = tail.slice(0, period?.index);
  const unit = canonical(suffix || prefix);
  if ((unit && !units.has(unit)) || (prefix && canonical(prefix)!==unit)) return;
  // Fixed-point arithmetic keeps equal endpoints equal across notation changes.
  const whole = digits?.[1]?.replaceAll(",","") ??
    String("零一二三四五六七八九".indexOf(digits?.[3]?.replace("两","二") ?? "一"));
  const amount = BigInt(whole + (digits?.[2] ?? "").padEnd(8,"0"));
  return { amount, factor:magnitudes.get(scale), unit, hasSuffix:!!suffix, period:canonical(period?.[1] ?? "") };
}

function parse(value: string): Interval | undefined {
  if (typeof value !== "string" || value.length>100) return;
  const text = value.trim().replace(/[０-９Ａ-Ｚａ-ｚ，－＋～／．＄￥％]/g, c => c.normalize("NFKC")).toLowerCase();
  // Both "18K+/月" and "18K/月以上" use an inclusive lower bound.
  const bound = /(以上|以下|\+)(?=\s*\/|$)/.exec(text)?.[1];
  const parts = (bound ? text.replace(bound,"") : text).split(/[-–—~至到]/);
  if (parts.length>2 || (bound && parts.length!==1)) return;
  const a = endpoint(parts[0]?.trim() ?? "");
  const b = parts.length===1 ? a : endpoint(parts[1]?.trim() ?? "");
  if (!a || !b || (a.unit && b.unit && a.unit!==b.unit) || (a.period && b.period && a.period!==b.period)) return;
  const unit = a.unit || b.unit || (a.factor || b.factor ? "cny" : "");
  const period = a.period || b.period;
  // A trailing magnitude is shared in "18-25K", but not in "5000元-2万元".
  const low = a.amount * (a.factor ?? (a.hasSuffix ? 1n : b.factor ?? 1n));
  const high = b.amount * (b.factor ?? 1n);
  if (low>high) return;
  if (bound==="+" || bound==="以上") return { low, unit, period };
  return { low:bound==="以下" ? 0n : low, high, unit, period };
}

export function validRange(value: string): boolean {
  return !!parse(value);
}

export function matchesRange(left: string, right: string): boolean {
  const a = parse(left), b = parse(right);
  return !!a && !!b && a.unit===b.unit && a.period===b.period &&
    (a.high===undefined || a.high>=b.low) && (b.high===undefined || b.high>=a.low);
}
