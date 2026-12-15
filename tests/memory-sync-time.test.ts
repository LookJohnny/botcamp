import { expect, it } from "vitest";
import { importMemory, inspectMemorySync } from "../packages/contracts/src/index.js";

const now = "2026-12-14T21:00:00+08:00";
const end = Date.parse(now), start = end-43_200_000;
const first = new Date(start).toISOString(), before = new Date(start-1).toISOString(), after = new Date(end+1).toISOString();
const text = "我希望找翻译。";
const row = {op:"add",kind:"need",basis:"explicit",text,quote:text,at:first};
const edit = {...row,op:"update",previous:"我想找同传。",previousAt:first,at:now};
const envelope = (items:unknown[])=>({format:"botcamp.sync",version:1,source:"chatgpt",coverage:"current",now,items});
const preview = (data:unknown)=>importMemory(JSON.stringify(data),"手机",{recent:true,now:end}).items.map(d=>d.item.text);
const message = (content:string,timestamp:unknown)=>({role:"user",content,timestamp});

it("honours both edges and excludes the whole revision if its evidence predates the start",()=>{
  const result=inspectMemorySync(envelope([row,edit,{...edit,previousAt:before}]));
  expect(result.clock).toEqual({from:first,through:new Date(end).toISOString(),excluded:1});
  expect(result.packet).toMatchObject({coverage:"partial",items:[{op:"add"},{op:"update"}]});
  expect(JSON.stringify(result.packet)).not.toMatch(/previousAt|"at"|"now"/u);
  expect(inspectMemorySync(envelope([{...row,at:before}])).packet).toMatchObject({coverage:"none",items:[]});
  expect(()=>inspectMemorySync(envelope([{...row,at:before,quote:"内部成本80元"}]))).toThrow();
});
it("rejects incomplete, reordered or unknown time metadata",()=>{
  expect(()=>inspectMemorySync(envelope([]))).toThrow();
  for (const bad of [after,"2026-12-14T12:45","2026-11-31T10:00Z","2026-12-12T24:00Z",
    "2026-12-13T09:00-00:00","2026-12-13T09:00+14:01",123,null,undefined]) {
    expect(()=>inspectMemorySync(envelope([{...row,at:bad}]))).toThrow();
  }
  for(const bad of [{...row,previousAt:first},{...edit,at:first,previousAt:now},{...edit,previousAt:undefined}]) {
    expect(()=>inspectMemorySync(envelope([bad]))).toThrow();
  }
  expect(()=>inspectMemorySync({...envelope([row]),now:undefined})).toThrow();
});
it("uses only independently dated human turns before deduplication and caps",()=>{
  const messages=[
    ...Array.from({length:301},(_,i)=>message(String(i),before)),message(text,before),
    message("不要保存这段话。我想找翻译。",end),message("请勿分享我的安排。明天去旅行。",first),
    message(text,start/1000),message("终点",end),message("未来",after),message("无时间",null),
    {...message("矛盾",start),created_at:now},{...message("相同",start),created_at:first},
    {...message("别人的话",start),role:"assistant"},{...message("隐藏",start),hidden:true},
    {...message("引用",end),quoted:true},message("无时区","2026-12-14T14:00"),
  ];
  expect(preview({messages})).toEqual([text,"终点","相同"]);
  expect(preview({chat_messages:messages})).toEqual([text,"终点","相同"]);
  expect(importMemory(text,"手机",{recent:true,now:end}).items).toEqual([]);
  expect(importMemory(text,"手机",end).items).toHaveLength(1);
});
it("never revives a discarded ChatGPT branch and preserves the selected quote",()=>{
  const turn=(body:string)=>({author:{role:"user"},content:{content_type:"text",parts:[body]},create_time:end/1000});
  const mapping={root:{parent:null,message:null},old:{parent:"root",message:turn("已被改写")},final:{parent:"root",message:turn(text)}};
  expect(preview([{mapping,current_node:"final"}])).toEqual([text]);
  expect(preview([{mapping,current_node:"unknown"}])).toEqual([]);
});

it("reports missing current changes separately from wholly out-of-window evidence",()=>{
  const stale={...row,at:before,text:"过期发言",quote:"过期发言"};
  const recent=envelope([stale,row]);
  expect(inspectMemorySync(recent)).toMatchObject({
    packet:{coverage:"current",items:[{text}]},clock:{excluded:1},
  });
  expect(inspectMemorySync({...recent,coverage:"partial"}).packet.coverage).toBe("partial");
  expect(inspectMemorySync(envelope([{...edit,previousAt:before}])).packet).toMatchObject({
    coverage:"partial",items:[],
  });
});
