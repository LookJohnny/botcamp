import { describe, expect, it } from "vitest";
import { checkMemorySyncAction, importMemory, isMemorySyncText, memorySyncPrompt, parseMemorySync,
  parsePersonalSummary, reviewSyncItem, supplementMemorySync, type SyncItem } from "../packages/contracts/src/index.js";

const text = "我要找一位会做多语种同传的搭档。";
const old = "我要找一位英语翻译。";
const item:SyncItem = {op:"add",kind:"need",basis:"explicit",text,quote:text};
const packet = {format:"botcamp.sync",source:"doubao",version:1,coverage:"current",items:[item]};
const update = {...item,op:"update",previous:old};
const asText = JSON.stringify(packet);

describe("portable memory drafts",()=>{
  it("accepts exactly one response and keeps all six prompts local",()=>{
    expect(parseMemorySync("\x60\x60\x60json\n"+asText+"\n\x60\x60\x60")).toEqual(packet);
    for(const source of ["chatgpt","doubao"] as const) for(const mode of ["once","halfday","scheduled"] as const) {
      const prompt=memorySyncPrompt(source,mode);
      expect(prompt.includes("{{")).toBe(false);
      expect(prompt.includes("09:00")).toBe(mode==="scheduled");
      expect(prompt.includes("previousAt")).toBe(mode!=="once");
      expect(prompt.match(new RegExp('"source":"'+source+'"',"gu"))).toHaveLength(4);
    }
  });

  it("requires independent evidence and never treats a paraphrase as a verified quote",()=>{
    expect(reviewSyncItem(item).status).toBe("unverified");
    expect(reviewSyncItem(item,text).status).toBe("matched");
    expect(reviewSyncItem(item,old).status).toBe("mismatch");
    expect(reviewSyncItem({...item,text:"需要采购200个保温杯。",quote:"需要采购210个保温杯。"}).status).toBe("mismatch");
    expect(reviewSyncItem({...item,basis:"inferred"},text).warnings.length).toBeGreaterThan(0);
  });

  it("allows verbatim owner supplements without importing hidden authority",()=>{
    const args={source:"chatgpt",op:"update",kind:"need",original:text,previous:old};
    expect(supplementMemorySync(args)).toEqual({...packet,source:"chatgpt",coverage:"partial",items:[update]});
    expect(()=>supplementMemorySync({...args,approved:true})).toThrow();
    expect(()=>supplementMemorySync({...args,op:"retire",previous:text.slice(0,-1)})).toThrow();
    expect(()=>supplementMemorySync({...args,op:"add"})).toThrow();
  });

  it("recognizes retired and incomplete packets before generic add-only import",()=>{
    for (const raw of [asText,asText.slice(0,-8),JSON.stringify([{...update,op:"retire"}]),
      JSON.stringify({items:[{kind:"need",text,quote:text}]}),JSON.stringify({format:"botcamp.sync",items:[]})]) {
      expect(isMemorySyncText(raw)).toBe(true);
      expect(()=>parsePersonalSummary(raw,"手机")).toThrow(/整理/u);
      expect(()=>importMemory(raw,"手机")).toThrow(/整理/u);
    }
    const messages=[memorySyncPrompt("chatgpt"),asText,text].map(content=>({role:"user",content}));
    expect(importMemory(JSON.stringify({messages}),"手机").items.map(d=>d.item.text)).toEqual([text]);
  });

  it("rejects surplus controls, type confusion, ambiguous operations and silent truncation",()=>{
    for(const raw of [asText+asText,asText.padEnd(4001),{...packet,source:"other"},{...packet,version:"1"},
        {...packet,coverage:"none"},{...packet,scope:"public"},{...packet,items:Array(9).fill(item)},
        {...packet,items:Array(4).fill({...item,text:"x".repeat(550),quote:"x".repeat(550)})},
        {...packet,items:Array(1)},Object.create(packet)]) expect(()=>parseMemorySync(raw)).toThrow();
    for(const row of [{...item,previous:old},{...item,op:"update"},{...item,quote:"x".repeat(801)},
      {...item,confirmed:true},{...update,op:"retire",basis:"inferred"},{...item,text:"<原句>"},
      {...item,text:text+"\u200b"},{...item,[Symbol("x")]:42}]) expect(()=>parseMemorySync({...packet,items:[row]})).toThrow();
    let reads=0;
    const withGetter={...item,get text(){reads++;return text;}};
    expect(()=>parseMemorySync({...packet,items:[withGetter]})).toThrow();
    expect(reads).toBe(0);
  });

  it.each(["机密内容","不要保存这条信息","不同意分享","请勿同步","不允许保存","don’t disclose",
    "内部成本30元","owner@example.com","bcsync_"+"A".repeat(43),"bcrm_"+"A".repeat(24)])("rejects sensitive fragments in all positions (%s)",secret=>{
    for(const key of ["quote","text","previous"]) {
      const raw={...packet,items:[{...update,[key]:secret}]};
      expect(()=>parseMemorySync(raw)).toThrow();
    }
  });

  it("validates owner actions without mutating them or accepting arbitrary archive fields",()=>{
    const accept={kind:"decide",id:"sy_a",decision:"accept",target:{id:"mm_1",version:1},confirmed:true};
    expect(checkMemorySyncAction(accept)).toEqual(accept);
    for(const action of [{kind:"issue",source:"chatgpt",days:31,confirmed:true},{kind:"list",circleId:null},
        {...accept,decision:"dismiss"},{...accept,confirmed:false},{...accept,target:{id:"x",version:0}},
        {...accept,target:{id:"x",version:1,owner:"x"}},{...accept,owner:"x"},{...accept,text:"内部成本10元"}]) {
      expect(()=>checkMemorySyncAction(action)).toThrow();
    }
  });
});
