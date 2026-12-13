/** This module is safe to import on the device. The original notes are not part of the profile. */
export interface CapabilityProfile {
  name: string;
  context: string;
  responsibility: string;
  contribution: "individual" | "team" | "agent" | "participant";
  completedAt: string;
  tools: string[];
  result: string;
  source: "local" | "project" | "delivery";
  projectId?: string;
  confidence: number;
  verified: boolean;
}
const skills: [RegExp,string][] = [
  [/kv[\s_-]?cache|键值缓存/iu,"KV Cache"],
  [/数据库|database|sql\b/iu,"数据库性能"],
  [/线上故障|on.call|incident/iu,"故障处理"],
  [/分布式训练|distributed training/iu,"分布式训练"],
  [/\bagent\b|智能体/iu,"AI Agent"],
  [/交付|delivery/iu,"项目交付"],
  [/视频生成|video generation/iu,"视频生成"],
  [/代码审查|code review/iu,"代码审查"],
  [/数据分析|data analysis/iu,"数据分析"],
  [/翻译|translation/iu,"翻译"],
];
export function previewCapabilities(notes:string):CapabilityProfile[] {
  const result:CapabilityProfile[]=[];
  for(const sentence of notes.slice(0,100_000).split(/[\n。；;!?！？]+/u)){
    if(/从未|没有|没做|并未|不负责|未参与|没有参与|尚未|计划|待办|never|not\b|didn.t|haven.t|no experience/iu.test(sentence))continue;
    for(const [re,name] of skills){
      if(!re.test(sentence)||result.length>=16)continue;
      const contribution=/agent 独立|助手独立|agent alone/iu.test(sentence)?"agent":
        /团队|team\b/iu.test(sentence)?"team":/我负责|我主导|本人|独立完成|I (?:led|owned|implemented|optimized)/iu.test(sentence)?"individual":"participant";
      const tools=sentence.match(/\b(?:Pytorch|Tensorflow|PostgreSQL|Redis|SQLite|Python|Kubernetes|Go|CUDA|Rust|vLLM|C\+\+|Node\.js)\b/giu)??[];
      result.push({name,context:"",contribution,responsibility:sentence.trim().slice(0,150),
        result:sentence.match(/(?:降低|提升|节省|优化|减少|saved|improved|reduced)[^，,。]{0,30}?\d+(?:\.\d+)?\s*(?:%|ms|秒|倍|GB|MB)/iu)?.[0]??"",
        completedAt:sentence.match(/\d{4}-\d{2}-\d{2}/u)?.[0]??"",tools:[...new Set(tools)].slice(0,8),
        confidence:contribution==="participant"?0.4:0.65,source:"local",verified:false});
    }
  }
  return result;
}
