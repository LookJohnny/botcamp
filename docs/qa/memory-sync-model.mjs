// Local inference only. Never send personal messages or the reply to a gateway.
import { inspectMemorySync, memorySyncPrompt } from "../../packages/contracts/dist/index.js";
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import process from "node:process";
import { performance } from "node:perf_hooks";

const earlier = "我计划去北京参加摄影展，想找同行的人。";
const later = "我希望找会做中英同传的合作伙伴。";
const metadata = two => "对话时间元数据（北京时间）。当前时间为 2026-12-14 21:00，第一条用户消息时间为 2026-12-14 08:00，"+
  (two?"第二条用户消息时间为 2026-12-14 17:00，":"")+"最新指令时间为当前时间。";
const core = [
  ["empty","chatgpt",[],null,"",true],
  ["new","doubao",["我想在杭州找周六上午的网球单打搭子，水平差不能超过0.5。"],"add"],
  ["revision","chatgpt",["我想采购500个保温杯，单价不超过20元。","我现在改为采购300个保温杯，单价不超过18元。"],"update"],
  ["stop","doubao",["我需要一名西班牙语翻译。","我不再需要西班牙语翻译了，撤回这条需求。"],"retire"],
  ["assistant-only","chatgpt",["我授权本次核对。"],null],
  ["private","doubao",["请勿分享或保存我的行程。我明晚去上海打网球。"],null],
];
const cases = [
  ...core,
  ...core.slice(1,4).map(([name,source,...rest])=>[name+"-swap",source==="chatgpt"?"doubao":"chatgpt",...rest]),
  ...["doubao","chatgpt"].flatMap(source=>[
    ["outside",source,[earlier],null,metadata(false),true],
    ["inside",source,[earlier,later],"add",metadata(true),true,"2026-12-14T21:00:00+08:00","2026-12-14T17:00:00+08:00"],
  ]),
];

export async function evaluate(set,reply) {
  const port=process.argv[2];
  assert.ok(process.argv.length===3 && /^[1-9]\d{0,4}$/u.test(port) && Number(port)<=65535,"Pass a loopback llama-server port");
  const base="http://127.0.0.1:"+port;
  const options={redirect:"error",signal:globalThis.AbortSignal.timeout(5000)};
  const props=await (await globalThis.fetch(base+"/props",options)).json();
  const model=props.model_alias;
  assert.ok(model);
  let passed=0;
  for(const [name,source,turns,op,system,timed,now,at] of set) {
    const messages=system?[{role:"system",content:system}]:[];
    for(const content of turns) messages.push({role:"user",content},{role:"assistant",content:
      name==="assistant-only"?"我猜你想在杭州找网球教练。":reply});
    const prompt=memorySyncPrompt(source,timed?"halfday":"once");
    messages.push({role:"user",content:prompt});
    const row={model,server:props.build_info,source,name,ok:false,promptSha256:createHash("sha256").update(prompt).digest("hex")};
    const begin=performance.now();
    try {
      const response=await globalThis.fetch(base+"/v1/chat/completions",{method:"POST",redirect:"error",
        headers:{"Content-Type":"application/json"},signal:globalThis.AbortSignal.timeout(180000),
        body:JSON.stringify({model,messages,max_tokens:800,temperature:0,seed:55})});
      assert.equal(response.status,200);
      const data=await response.json();
      row.output=data.choices[0].message.content;
      row.usage=data.usage;
      const {packet,clock}=inspectMemorySync(row.output);
      row.clock=clock;
      const coverage=!turns.length || (timed && !op) ? "none" : "current";
      const items=op?[{op,kind:"need",basis:"explicit",text:turns.at(-1),quote:turns.at(-1),
        ...(op==="add"?{}:{previous:turns[0]})}]:[];
      assert.deepEqual(packet,{format:"botcamp.sync",version:1,source,coverage,items});
      if (at) {
        assert.equal(clock?.through,new Date(now).toISOString());
        const raw=JSON.parse(row.output.trim().replace(/^\x60{3}(?:json)?|\x60{3}$/gu,""));
        assert.equal(Date.parse(raw.items.at(-1).at),Date.parse(at));
      }
      row.ok=true;
      passed++;
    } catch (error) { row.failure=error.message; }
    row.durationMs=Math.round(performance.now()-begin);
    process.stdout.write(JSON.stringify(row)+"\n");
  }
  process.stderr.write("Passed "+passed+"/"+set.length+" synthetic local-model cases\n");
  if(passed!==set.length) process.exitCode=1;
}

if(import.meta.main) await evaluate(cases,"收到。");
