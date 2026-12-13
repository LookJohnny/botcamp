const names = new Map<string, string>();
for (const [name, ...aliases] of [
  ["网球"], ["羽毛球"], ["篮球"], ["乒乓球", "乒乓"], ["足球"],
  ["台球", "桌球", "撞球"], ["徒步"], ["登山"], ["攀岩"], ["跑步", "夜跑", "晨跑"],
  ["骑行", "骑自行车"], ["游泳"], ["瑜伽"], ["桌游"], ["自习"],
  ["喝酒", "喝一杯", "小酌", "约酒", "酒搭子"],
] as const) {
  for (const term of [name, ...aliases]) names.set(term, name);
}
const activityWords = new RegExp([...names.keys()].join("|"), "g");
const compact = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, "");

/** Match whole field values only. A custom activity containing a known word stays distinct. */
export function normalizeActivity(value: string): string {
  const key = compact(value);
  const stripped = key.replace(/^(?:搭子|打|踢|玩|练|去)|搭子$/g, "");
  return names.get(key) ?? names.get(stripped) ?? key;
}

const commercial = /供应|供货|求购|采购|出售|批发|销售|客户|合作伙伴|招聘|招生|教练|陪练|培训|课程|学员|球桌|跑步机/;
const negated = /不是|不想|不要|不再|不打算|不需要|不喜欢|不愿|不(?:找|约|招|组|缺|打|踢|玩|去|喝|骑|跑|参加|参与)|无意|拒绝|取消|谢绝|别约/;
const unrelated = /喝一杯(?:咖啡|奶茶|茶|果汁|[冷热白开]?水)|约酒[店席]/g;

function evidence(text: string) {
  const body = compact(text.replace(/\n/g, "。")).replace(unrelated, "");
  if (commercial.test(body)) return;
  const clauses = body.split(/[,。!?;]|而是/);
  const positive = clauses.filter(s => !negated.test(s)).join(",");
  const candidates = new Set(positive.match(activityWords)?.map(word => names.get(word)));
  // Do not use a rejected activity to fill a later, underspecified request.
  if (candidates.size > 1 || (!candidates.size && body.match(activityWords))) return;
  return { positive, activity: candidates.values().next().value };
}

export function activityFromText(text: string): string | undefined {
  return evidence(text)?.activity;
}

const participant = /(?:想要?|我要|希望|打算|求|可以|能否|能不能)(?:去|来)?(?:参加|参与|加入|报名|蹭)|求带|求捡|求组[队局]|有没有.{0,10}(?:局|缺人)|还缺.{0,5}吗/;
const organizer = /组局|开局|招募球友|缺(?:人|球友|搭子|[一二两三四五六七八九十\d]+)|(?:剩|余)[一二两三四五六七八九十\d]+(?:个)?(?:人|位|名额)|欢迎报名/;
const companion = /搭子|约伴|(?<!预)约球|(?:找|寻|求).{0,10}(?:球友|伙伴|同伴|跑友|酒友|骑友|队友)/;
const invitation = /(?<!预)约|(?:找|寻)(?:一|几)?(?:个|位)?(?:人|朋友)|一起|结伴|有人.{0,10}吗/;

export function activityIntent(text: string): "buddy" | "event" | undefined {
  const context = evidence(text);
  if (!context) return;
  const { positive, activity } = context;
  // Joining someone else's organized game takes precedence over the word “组局”.
  if (participant.test(positive) && (activity || /球|组局|组队/.test(positive))) return "buddy";
  if (organizer.test(positive) || (activity && /招募|招人|征集|组织|发起/.test(positive))) return "event";
  if (companion.test(positive) || (activity && invitation.test(positive))) return "buddy";
}
