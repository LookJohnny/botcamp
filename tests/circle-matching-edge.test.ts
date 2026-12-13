import { describe, expect, it } from "vitest";
import { circleMatchPresets } from "../packages/contracts/src/circle-presets.js";
import type { CircleDraft, CircleField } from "../packages/contracts/src/circle-hub.js";
import { matchDrafts, parseDraft, suggest } from "../services/api/src/circle-rules.js";

function preset(name:string) {
  const policy=circleMatchPresets.find(p=>p.label===name)?.policy;
  if (!policy) throw new Error(name);
  return {...policy,city:policy.region==="only" ? "杭州" : ""};
}

describe("matching boundaries",()=>{
  const funding=preset("投融资对接");
  const investor=suggest("上海投资人，聚焦医疗器械领域，天使轮，可投50万-200万",funding,"医械").draft;
  const round=suggest("杭州医疗器械领域创业团队，天使轮融资200万元",funding,"医械").draft;
  it("allows an exact endpoint and rejects the next yuan, a different stage, currency, sector or same side",()=>{
    expect(investor.fields).toEqual({领域:"医疗器械",轮次:"天使轮",金额:"50万-200万"});
    expect(matchDrafts(investor,round,funding)?.reasons).toContain("金额区间相符");
    for (const patch of [{金额:"2000001元"},{金额:"100万美元"},{轮次:"A轮"},{领域:"工业软件"}]) {
      const other={...round,fields:{...round.fields,...patch}};
      expect(matchDrafts(investor,other,funding)).toBeNull();
      expect(matchDrafts(other,investor,funding)).toBeNull();
    }
    expect(matchDrafts(investor,{...round,kind:"supply"},funding)).toBeNull();
  });

  it("rejects incompatible quantity units instead of assuming boxes are pieces",()=>{
    const policy=preset("外贸采购");
    const buy=suggest("上海采购2000个保温杯，目标市场北美",policy,"外贸").draft;
    const sell=suggest("杭州供应保温杯，目标市场北美，100箱起订",policy,"外贸").draft;
    expect(matchDrafts(buy,sell,policy)).toBeNull();
  });

  it("rejects a malformed or missing range on either end of a paired field",()=>{
    const policy=preset("相亲交友");
    const draft=suggest("杭州相亲，本人27岁，想找25-30岁，交往目标：长期交往",policy,"相亲").draft;
    expect(parseDraft(draft,policy)).toEqual(draft);
    for (const field of ["本人年龄","期望年龄"]) {
      for (const value of ["32-26岁","不确定",""]) {
        const wrong={...draft,fields:{...draft.fields,[field]:value}};
        expect(()=>parseDraft(wrong,policy)).toThrow();
        expect(matchDrafts(wrong,draft,policy)).toBeNull();
      }
    }
  });

  it("understands a natural role exchange without relying on circle names or colon labels",()=>{
    const policy=preset("创业合伙");
    const l=suggest("上海教育行业，我负责产品，希望找到技术合伙人",policy,"甲");
    const r=suggest("杭州教育行业，我是技术，寻找产品合伙人",policy,"乙");
    expect(l.draft.fields).toEqual({行业:"教育",我的角色:"产品",寻找角色:"技术"});
    expect(r.draft.fields).toEqual({行业:"教育",我的角色:"技术",寻找角色:"产品"});
    expect(matchDrafts(l.draft,r.draft,policy)).not.toBeNull();
  });

  it("avoids inferring a role from a negated request or an ambiguous trade",()=>{
    expect(suggest("我不是找相亲对象，只想分享经验",preset("相亲交友"),"交流").draft.kind).toBe("discussion");
    expect(suggest("供应保温杯，同时采购包装盒",preset("外贸采购"),"采购").draft.kind).toBe("discussion");
    expect(suggest("杭州不是招聘，我是求职后端工程师，月薪20K/月",preset("猎头招聘"),"招聘").draft.kind).toBe("supply");
  });

  it("keeps different preferences, self-declared ages and job types distinct",()=>{
    const dating=preset("相亲交友");
    const person=(self:string,target:string,goal="长期交往"):CircleDraft=>({
      title:"找对象",kind:"buddy",city:"杭州",body:"找合适的对象",fields:{本人年龄:self,期望年龄:target,交往目标:goal},
    });
    const a=person("30岁","28-35岁");
    expect(matchDrafts(a,person("28岁","30-35岁"),dating)).not.toBeNull();
    expect(matchDrafts(a,person("28岁","30-35岁","普通朋友"),dating)).toBeNull();
    expect(matchDrafts(a,person("25岁","29-32岁"),dating)).toBeNull();
    const jobs=preset("猎头招聘");
    const recruiter=suggest("杭州招聘产品经理，月薪20-30K/月",jobs,"招聘").draft;
    const candidate=suggest("上海求职产品经理，月薪2万/月",jobs,"招聘").draft;
    expect(matchDrafts(recruiter,candidate,jobs)).not.toBeNull();
    expect(matchDrafts(recruiter,{...candidate,fields:{岗位:"产品经理",月薪:"2万/年"}},jobs)).toBeNull();
    expect(matchDrafts(recruiter,{...candidate,fields:{岗位:"项目经理",月薪:"2万/月"}},jobs)).toBeNull();
  });
});

it("uses stated ages for adult matching and keeps the other person's range distinct",()=>{
  const policy=preset("相亲交友");
  const source=suggest("杭州相亲，我今年30岁，希望对方28-33岁，想长期交往",policy,"交友").draft;
  expect(source.fields).toMatchObject({本人年龄:"30岁",期望年龄:"28-33岁",交往目标:"长期交往"});
  const parsed=(self:string,wanted:string)=>parseDraft({...source,fields:{...source.fields,本人年龄:self,期望年龄:wanted}},policy);
  for (const bad of ["17岁","29-31岁","100万元","20岁以上"]) expect(()=>parsed(bad,"28-32岁")).toThrow();
  for (const bad of ["15-30岁","28-31年","100万元"]) expect(()=>parsed("30岁",bad)).toThrow();
  expect(matchDrafts(parsed("30","28-33"),parsed("32岁","29-35岁"),policy)).not.toBeNull();
  // The alternate field direction in the HTTP contract must enforce the same constraints.
  const fields:CircleField[]=[
    {name:"交往目标",match:"exact",required:true},
    {name:"本人年龄",match:"display",required:true},
    {name:"期望年龄",match:"range",required:true,counterpart:"本人年龄"},
  ];
  expect(()=>parseDraft({...source,fields:{...source.fields,本人年龄:"17岁"}},{...policy,fields})).toThrow();
  expect(parseDraft(source,{...policy,fields})).toEqual(source);
});

it("distinguishes the supplier from a buyer asking for a supplier",()=>{
  const policy=preset("外贸采购");
  expect(suggest("寻找供应商，采购北美保温杯",policy,"采购").draft.kind).toBe("demand");
  expect(suggest("需要供应北美市场的保温杯",policy,"采购").draft.kind).toBe("demand");
  expect(suggest("杭州供应北美市场的保温杯",policy,"采购").draft.kind).toBe("supply");
});

it("supports recruiting and financing without a labeled form",()=>{
  const jobs=preset("猎头招聘");
  const search=suggest("上海猎头在招产品经理，月薪20-30K/月",jobs,"招聘");
  expect(search.draft).toMatchObject({kind:"demand",fields:{岗位:"产品经理",月薪:"20-30K/月"}});
  const policy=preset("投融资对接");
  const investor=suggest("我是投资人，专注于新能源领域，A轮，单笔投资额为500万",policy,"创投");
  const founder=suggest("新能源领域，A轮，希望融资500万元",policy,"创投");
  expect(investor.draft.kind).toBe("supply");
  expect(founder.draft.kind).toBe("demand");
  expect(matchDrafts(investor.draft,founder.draft,policy)).not.toBeNull();
});
