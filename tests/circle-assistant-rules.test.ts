import { describe, expect, it } from "vitest";
import type { CircleDraft, CircleField, CirclePolicy } from "../packages/contracts/src/index.js";
import { matchDrafts, parseDraft, suggest } from "../services/api/src/circle-rules.js";

const field=(name:string,match:CircleField["match"]="display"):CircleField =>
  ({name,match,required:match==="exact"});
const buddy:CirclePolicy = {
  template:"buddy",admission:"open",city:"杭州",region:"only",moderate:true,rules:"",
  kinds:["buddy","event","discussion"],autoMatch:true,tags:[],
  fields:[field("活动","exact"), field("时间","exact"), field("水平","prefer"), field("片区","prefer")],
};
const trade:CirclePolicy = {
  ...buddy,template:"trade",city:"",region:"any",kinds:["supply","demand","discussion"],
  fields:[field("品类","exact"), field("目标市场","prefer"), field("数量"), field("起订量"), field("交期"), field("认证")],
};
const play=(时间:string,水平="3.0"):CircleDraft => ({
  kind:"buddy",city:"杭州",title:"网球",body:"周末约球",fields:{活动:"网球",时间,水平},
});

describe("Circle assistant keeps the author's structured constraints", () => {
  it("understands the compose example and recognizes an invitation to play",()=>{
    const example = "本周六下午想在滨江找人打网球，水平 3.0";
    const proposal = suggest(example,buddy,"杭州网球");
    expect(proposal.draft).toMatchObject({kind:"buddy",body:example,fields:{
      活动:"网球",时间:"本周六下午",水平:"3.0",片区:"滨江",
    }});
    expect(proposal.missing).toEqual([]);
    const peer = suggest("杭州周末想约网球，水平3.5",buddy,"杭州网球");
    expect(peer.draft.kind).toBe("buddy");
    expect(matchDrafts(proposal.draft,peer.draft,buddy)).not.toBeNull();
    expect(suggest("杭州网球比赛观后感",buddy,"杭州网球").draft.kind).toBe("discussion");
  });

  it("preserves date alternatives, precise times and one explicit range",()=>{
    expect(suggest("杭州周六下午三点或周日上午10点约网球",buddy,"网球").draft.fields["时间"])
      .toBe("周六下午三点、周日上午10点");
    expect(suggest("杭州周六下午3到5点找网球搭子",buddy,"网球").draft.fields["时间"])
      .toBe("周六下午3到5点");
  });

  it.each([
    ["周六下午","本周六下午3点",true],["周末下午","星期六15:30",true],
    ["周六下午两点","周六14:00",true],["周六下午三点","周六15:00",true],["周六上午","周六下午3点",false],
    ["本周六下午","下周六下午",false],["周六下午","周日上午",false],
    ["周六下午3点","周六下午4点",false],["周六下午3到5点","周六16:30",true],
    ["周六14:00-16:00","周六16:00-18:00",false],["周六14:00-16:00","周六15:00-17:00",true],
    ["周五上午或周日晚上","周日20:00",true],["6月8日下午","6月8号下午3点",true],
  ])("compares %s and %s in either order", (x,y,expected)=>{
    expect(Boolean(matchDrafts(play(x),play(y),buddy))).toBe(expected);
    expect(Boolean(matchDrafts(play(y),play(x),buddy))).toBe(expected);
  });

  it("keeps adjacent ratings separate from exact levels and rejects incompatible tiers",()=>{
    const pair=(a:string,b:string,policy=buddy)=>matchDrafts(play("周六",a),play("周六",b),policy);
    expect(pair("3.0","3.5")?.reasons).toContain("水平相近");
    expect(pair("3.0","3.5",{...buddy,fields:[field("水平","exact")]})).toBeNull();
    expect(pair("3.0","4.0")).toBeNull();
    expect(pair("新手","入门")?.reasons).toContain("水平相符");
    expect(pair("新手","高级")).toBeNull();
  });

  it("asks for confirmation when the city is unknown and refuses out-of-city posts",()=>{
    expect(suggest("找周六网球搭子",buddy,"杭州网球").warnings.join()).toContain("杭州");
    const outside=suggest("上海周六下午找网球搭子",buddy,"杭州网球");
    expect(outside.warnings.join()).toContain("杭州");
    expect(()=>parseDraft(outside.draft,buddy)).toThrow();
    expect(matchDrafts(outside.draft,play("周六"),buddy)).toBeNull();
  });

  it("treats free-text stainless steel as a material while keeping the entire source and exact category choices",()=>{
    const body="杭州工厂供应外贸不锈钢保温杯，起订量 500 个，目标市场北美";
    const supply=suggest(body,trade,"外贸").draft;
    const demand=suggest("上海采购 3000 个保温杯，目标市场北美",trade,"外贸").draft;
    expect(supply.body).toBe(body);
    expect(supply.fields).toEqual({品类:"保温杯",起订量:"500 个",目标市场:"北美"});
    expect(demand.fields["数量"]).toBe("3000 个");
    expect(matchDrafts(supply,demand,trade)?.reasons).toContain("达到起订量");
    expect(matchDrafts(supply,{...demand,fields:{...demand.fields,数量:"499 个"}},trade)).toBeNull();
    const literal=suggest("采购保温杯，品类：儿童保温杯",trade,"外贸").draft;
    expect(literal.fields["品类"]).toBe("儿童保温杯");
    expect(matchDrafts(supply,literal,trade)).toBeNull();
  });

  it("separates suffix MOQ, prefix MOQ and a genuine second quantity",()=>{
    expect(suggest("供应保温杯，500个起订，现货1万件",trade,"外贸").draft.fields)
      .toMatchObject({起订量:"500个",数量:"1万件"});
    expect(suggest("供应保温杯，MOQ: 200件",trade,"外贸").draft.fields)
      .toEqual({品类:"保温杯",起订量:"200件"});
  });

  it("keeps ambiguous named fields for review and avoids confusing accessories with cups",()=>{
    const source="供应保温杯，起订量：500件，起订量：1000件";
    const proposal=suggest(source,trade,"外贸");
    expect(proposal.draft.body).toEqual(source);
    expect(proposal.draft.fields["起订量"]).toBeUndefined();
    expect(proposal.warnings.join()).toContain("多个候选值");
    expect(suggest("供应保温杯盖",trade,"外贸").missing).toContain("品类");
  });

  it("flags long fields for review instead of silently truncating, and rejects unknown structured keys",()=>{
    const source="采购保温杯，品类："+"杯".repeat(101);
    const proposal=suggest(source,trade,"外贸");
    expect(proposal.draft.body).toEqual(source);
    expect(proposal.missing).toContain("品类");
    expect(proposal.warnings.join()).toContain("品类");
    expect(()=>parseDraft({...play("周六"),fields:{活动:"网球",时间:"周六",过时字段:"旧值"}},buddy)).toThrow();
  });
});
