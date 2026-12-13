import { describe, expect, it } from "vitest";
import { activityFromText, activityIntent, normalizeActivity } from "../services/api/src/circle-activities.js";

describe("Circle activity inference", () => {
  it.each([
    ["杭州周五晚上想找人打台球", "台球"],
    ["杭州周六想找个人打网球，自带球拍", "网球"],
    ["杭州周六晚上找酒搭子，清吧小酌", "喝酒"],
    ["想找桌球搭子，一起打撞球", "台球"],
    ["本周六下午想在滨江找人打网球，水平 3.0", "网球"],
    ["周六约羽毛球", "羽毛球"],
    ["周末约伴徒步", "徒步"],
    ["今晚谁一起玩桌游", "桌游"],
    ["找个跑友一起夜跑", "跑步"],
    ["周六求约攀岩", "攀岩"],
    ["约酒，想一起喝一杯", "喝酒"],
    ["杭州西湖区找搭子自习", "自习"],
    ["周日找自习搭子", "自习"],
    ["一起骑行吗", "骑行"],
    ["不打台球，只想找网球搭子", "网球"],
  ])("recognizes a partner request in %s", (text, expected) => {
    expect(activityFromText(text)).toBe(expected);
    expect(activityIntent(text)).toBe("buddy");
  });

  it.each(["篮球", "乒乓球", "足球", "游泳", "瑜伽", "跑步", "登山", "喝酒"])("retains %s", name => {
    expect(activityFromText("找人一起" + name)).toBe(name);
  });

  it.each([
    ["杭州周六下午羽毛球双打组局，缺一人", "event"],
    ["羽毛球局还缺人吗？想加入", "buddy"],
    ["报名参加周末网球组局，求带", "buddy"],
    ["我想参与别人的桌游组局", "buddy"],
    ["我想参加周日羽毛球组局", "buddy"],
    ["招募网球球友", "event"],
    ["周六骑行，余 ２ 位", "event"],
    ["杭州台球局，还缺人", "event"],
    ["周末约球", "buddy"],
    ["周末找个球友", "buddy"],
    ["杭州网球比赛观后感", undefined],
  ])("distinguishes joining from organizing in %s", (text, expected) => {
    expect(activityIntent(text)).toBe(expected);
  });

  it.each([
    "杭州不打台球", "不是找球友", "不想找桌游搭子", "不喝酒，别约酒",
    "周末找人打台球或网球", "找人夜跑，也想去攀岩", "招网球教练",
    "供应台球桌", "招募羽毛球学员", "找人采购跑步机", "一起喝一杯咖啡", "周日预约酒店", "招募外贸客户",
  ])("leaves conflicting or non-social input for review in %s", text => {
    expect(activityFromText(text)).toBeUndefined();
    expect(activityIntent(text)).toBeUndefined();
  });

  it.each([
    [" 桌　球 ", "台球"], ["打撞球", "台球"], ["夜跑", "跑步"],
    ["喝一杯", "喝酒"], ["酒搭子", "喝酒"], ["搭子自习", "自习"], ["自习搭子", "自习"],
    ["ＦＰＶ 飞行", "fpv飞行"], ["网球双打", "网球双打"], ["台球或篮球", "台球或篮球"],
  ])("normalizes a complete field %s without substring matching", (raw, expected) => {
    expect(normalizeActivity(raw)).toBe(expected);
  });
});
