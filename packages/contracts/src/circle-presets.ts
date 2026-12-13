import type { CircleField, CirclePolicy, CircleTemplate } from "./circle-hub.js";

function field(name:string, match:CircleField["match"]="exact", required=match==="exact" || match==="range"):CircleField {
  return {name,match,required};
}
function pair(name:string, counterpart:string, match:"exact"|"range"="exact"):CircleField[] {
  return [{...field(name,match),counterpart},field(counterpart,"display",true)];
}

// Presets are ordinary editable policies. No server decisions depend on their label.
function preset(
  label:string, template:CircleTemplate, region:CirclePolicy["region"], fields:CircleField[], rules:string,
): {label:string; policy:CirclePolicy} {
  return {label,policy:{
    template,region,city:"",tags:[label],admission:"open",autoMatch:true,moderate:true,rules,fields,
    kinds:template==="buddy" ? ["buddy","event","discussion"] :
      template==="community" ? ["buddy","discussion"] : ["supply","demand","discussion"],
  }};
}

export const circleMatchPresets = [
  preset("同城约伴","buddy","only",
    [field("活动"),field("时间"),field("水平","prefer"),field("片区","prefer")],
    "找同伴选找搭子，发起活动选组局。填写本次活动的城市与时间。"),
  preset("相亲交友","community","only",
    [field("交往目标"),...pair("本人年龄","期望年龄","range")],
    "限成年人。双方均选找搭子，填写交往目标和年龄条件。字段对圈内成员可见，请勿留下联系方式。"),
  preset("猎头招聘","project","any",
    [field("岗位"),field("月薪","range"),field("工作方式","prefer")],
    "招聘方选需求，求职者选供应。月薪使用相同的币种和周期，例如 18K/月 或 2万-3万/月。"),
  preset("创业合伙","community","any",
    [field("行业"),...pair("我的角色","寻找角色")],
    "双方均选找搭子。写明各自在项目中的分工和希望搭档承担的角色。"),
  preset("投融资对接","project","any",
    [field("领域"),field("轮次"),field("金额","range")],
    "投资方选供应，融资方选需求。金额为单笔可投或希望获得的投资额。配对只用于初步交流。"),
  preset("技能交换","community","any",
    [...pair("我能提供","我想学习"),field("时间","prefer")],
    "双方均选找搭子，分别填写自己能教的内容与想学的内容。"),
  preset("合租租房","trade","only",
    [field("片区"),field("月租","range"),field("户型","prefer")],
    "有房出租选供应，找房选需求。月租填写房租或能接受的范围。"),
  preset("服务接单","project","any",
    [field("服务"),field("预算","range")],
    "接单选供应，委托选需求。按相同的工作量填写报价或预算。"),
  preset("二手交易","trade","prefer",
    [field("商品"),field("价格","range")],
    "卖家选供应，买家选需求。请写清商品型号和能接受的价格。"),
  preset("拼车出行","trade","only",
    [field("起点"),field("终点"),field("时间")],
    "司机选供应，乘客选需求。填写公共上下车地点和出发时间。"),
  preset("外贸采购","trade","any",
    [field("品类"),field("目标市场"),field("数量","display"),field("起订量","display"),field("认证","prefer")],
    "供货方选供应，并填写起订量。采购方选需求，并填写采购数量。目标市场指销售地。"),
] as const;
