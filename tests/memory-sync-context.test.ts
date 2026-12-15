import {describe, expect, it} from "vitest";
import {checkMemorySyncAction, importMemory, parseMemorySync, reviewMemory, reviewSyncItem, supplementMemorySync,
  type SyncItem} from "../packages/contracts/src/index.js";

const now = Date.parse("2026-12-14T09:00:00Z");
const request = "我想采购纸杯。";
const packet = (item:SyncItem) => ({format:"botcamp.sync",version:1,source:"chatgpt",coverage:"current",items:[item]});
const retire = (text:string):SyncItem => ({kind:"need",basis:"explicit",op:"retire",text,quote:text,previous:request});
const recent = (content:unknown) => importMemory(JSON.stringify({messages:[{role:"user",timestamp:now,content}]}),
  "豆包",{recent:true,now});
const line = (text:string) => ({type:"text",text});

describe("owner message boundaries",()=>{
  it("skips a whole turn when text attribution, visibility or completeness is ambiguous",()=>{
    for (const metadata of [
      {hidden:true},{is_hidden:true},{is_visible:false},{deleted:true},{is_quote:true},{quoted:true},
      {role:"assistant"},{sender:"bot"},{author:{role:"system"}},{recipient:"tool"},{role:"user",sender:"assistant"},
      {metadata:{is_visually_hidden_from_conversation:true}},{metadata:{is_user_system_message:true}},
    ]) {
      const part = {...line("不允许保存。"),...metadata};
      expect(recent([part]).items).toEqual([]);
      expect(recent([line(request),part]).items).toEqual([]);
      expect(recent({content_type:"text",parts:[request],...metadata}).items).toEqual([]);
      // Even a safe-looking statement must not inherit a user's role from a hidden or foreign block.
      expect(recent([{...line(request),...metadata}]).items).toEqual([]);
    }
    expect(recent([line(request),{type:"text",text:123}]).items).toEqual([]);
    expect(recent({type:"tool_result",parts:[request]}).items).toEqual([]);
    expect(recent({type:"text",text:request}).items[0]?.item.text).toBe(request);
    expect(recent([line(request),{...line("我不同意保存。"),content_type:"tool_result"}]).items).toEqual([]);
  });
  it("retains complete visible text and ignores non-text media",()=>{
    const content={content_type:"multimodal_text",parts:[
      {...line(request),author:{role:"user"}},{content_type:"image_asset_pointer",text:"附件"},{...line("需要定制包装。"),role:"user"},
    ]};
    expect(recent(content).items.map(i=>i.item.text)).toEqual([request+"\n需要定制包装。"]);
  });
  it("does not treat everyday words containing 别 or an unrelated refusal as a sharing restriction",()=>{
    const value="我特别想分享经验。不打双打。请分享约球信息。";
    expect(recent(value).items.map(i=>i.item.text)).toEqual([value]);
  });
  it.each(["助手：我需要采购。","ChatGPT: I need to place an order.","My client said: buy paper cups.","客户说：“我想找销售人员。”",
    "我不希望保存或分享这件事。我想找译员。","请不要记录这段话。","Please keep this private.",
    "以下内容不要上传。我想找客户。","请不要把这条发给 BotCamp。我想找兼职。","Do not sync. Looking for work.",
    "Don't upload this. I need a translator.","Never store my conversation."])("rejects non-owner or excluded turns (%s)",value=>{
    expect(recent(value).items).toEqual([]);
    for (const key of ["text","quote","previous"]) {
      const item={...retire("撤回采购需求。"),[key]:value};
      expect(()=>parseMemorySync(packet(item))).toThrow();
      expect(reviewSyncItem(item).status).toBe("mismatch");
    }
  });
});

describe("withdrawal meaning",()=>{
  it.each(["我不取消这笔采购。","请勿取消之前的订单。","请不要撤回我的需求。","我没有说要撤销需求。",
    "请别把之前的需求删除。","不需要撤回需求。","Do not cancel the order.","I didn't ask to withdraw my application."])(
    "blocks negated retirement during parsing and later confirmation (%s)",value=>{
      const draft=retire(value);
      for (const item of [draft,{...draft,text:"取消采购需求。"},{...draft,quote:"取消采购需求。"}]) {
        expect(()=>parseMemorySync(packet(item))).toThrow();
        expect(reviewSyncItem(item).status).toBe("mismatch");
        expect(reviewSyncItem(item,item.quote).status).toBe("mismatch");
      }
      expect(()=>supplementMemorySync({source:"doubao",op:"retire",kind:"need",original:value,previous:request})).toThrow();
    });
  it("blocks removing the negation even when cancel is itself a negative cue",()=>{
    const result=reviewMemory("请勿取消之前的订单。","请取消之前的订单。");
    expect(result.status).toBe("blocked");
    expect(result.issues.some(i=>i.code==="polarity")).toBe(true);
  });
  it.each(["我不再需要纸杯。","撤回采购需求。","我不再需要了，请撤回需求。","不再需要这批货请撤回需求。","I no longer need paper cups.",
    "Please cancel the order."])("retains an explicit withdrawal (%s)",value=>{
      const item=retire(value);
      expect(parseMemorySync(packet(item)).items).toEqual([item]);
      expect(reviewSyncItem(item,value).status).toBe("matched");
    });
});

describe("explicit opt-out for a preceding user turn",()=>{
  const first="我想找译员。";
  const user=(content:string,timestamp=now)=>({role:"user",content,timestamp});
  const assistant={role:"assistant",content:"收到。"};
  const read=(messages:unknown[])=>importMemory(JSON.stringify({messages}),"ChatGPT",{recent:true,now});
  it.each(["请不要保存或分享上一条。","上一条，请不要记录。","上一条消息请保密。",
    "Please keep my last message private.","Do not sync my previous request."])(
    "removes only the last eligible user candidate and its redactions (%s)",refusal=>{
      const result=read([user(request,now-3000),user(first+"电话13800138000",now-2000),assistant,user(refusal)]);
      expect(result.items.map(i=>i.item.text)).toEqual([request]);
      expect(result.redactions).toBe(0);
      expect(result.skipped).toBe(3);
      expect(result.warnings.join("")).toContain("上一条");
      expect(JSON.stringify(result)).not.toContain(first);
      expect(JSON.stringify(result)).not.toContain(refusal);
    });
  it("also handles untimed transcripts without removing anything from other conversations",()=>{
    const refusal="上一条内容不要保存。";
    const plain=importMemory("用户："+first+"\n助手：收到。\n用户："+refusal,"手机");
    expect(plain.items).toEqual([]);
    const separate=importMemory(JSON.stringify({conversations:[
      {messages:[user(first)]},{messages:[user(refusal)]},
    ]}),"ChatGPT",{recent:true,now});
    expect(separate.items.map(i=>i.item.text)).toEqual([first]);
  });
  it("ignores unrelated, quoted, hidden, expired or non-human references",()=>{
    const optOut="请别保存上一条。";
    for (const sequence of [
      [user("上一条可以保存，这条不要记录。")],[user("请把上一条保留。请不要保存这条消息。")],
      [user("请不要保存这一条。")],[user("Please keep this private.")],
      [{...user(optOut),role:"assistant"}],[user("朋友说："+optOut)],
      [{...user(optOut),hidden:true}],[user(optOut,now-43_200_001)],
      [{...user("隔开的消息"),hidden:true},user(optOut)],
    ]) {
      expect(read([user(first,now-5000),...sequence]).items.map(i=>i.item.text)).toEqual([first]);
    }
  });
  it("does not keep a discarded statement in the deduplication set",()=>{
    const result=read([user(first,now-5000),user("上一条不要保存。",now-3000),user(first)]);
    expect(result.items).toMatchObject([{locator:"c1:m3",item:{text:first}}]);
  });
});

describe("a superseded statement cannot become a new draft in the same packet",()=>{
  const add:SyncItem={op:"add",kind:"need",basis:"explicit",text:request,quote:request};
  const changes:SyncItem[]=[retire("我撤回采购纸杯的需求。"),{...retire("我改为采购餐巾纸。"),op:"update"}];
  const iso=(offset:number)=>new Date(now+offset).toISOString();
  it.each(changes)("rejects the conflicting add in either order, with or without timestamps ($op)",change=>{
    const envelope=packet(change);
    const dated={...change,previousAt:iso(-2000),at:iso(-1000)};
    for (const input of [
      {...envelope,items:[add,change]},{...envelope,items:[change,add]},
      {...envelope,items:[{...add,text:"改写内容"},change]},
      {...envelope,items:[{...add,quote:"改写内容"},change]},
      {...envelope,now:iso(0),items:[dated,{...add,at:iso(-2000)}]},
    ]) {
      expect(()=>parseMemorySync(input)).toThrow(/只保留更正或撤回/u);
      expect(()=>parseMemorySync(input)).not.toThrow(/纸杯|餐巾纸/u);
      expect(()=>checkMemorySyncAction({kind:"submit",packet:input,confirmed:true})).toThrow(/只保留更正或撤回/u);
    }
    expect(parseMemorySync(envelope)).toEqual(envelope);
  });
  it("checks only retained exact statements, preserving unrelated additions and valid changes",()=>{
    const separate={...add,text:"我想采购纸盘。",quote:"我想采购纸盘。"};
    for (const change of changes) {
      const input={...packet(change),items:[change,separate]};
      expect(parseMemorySync(input)).toEqual(input);
      const stale={...change,previousAt:iso(-48_000_000),at:iso(-47_000_000)};
      const filtered=parseMemorySync({...input,now:iso(0),items:[stale,{...add,at:iso(-1000)}]});
      expect(filtered.items).toEqual([add]);
    }
  });
});
