import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RegionAction, RegionHome, RegionProject, RegionWorkView } from "@botcamp/contracts";
import { ApiConnectionError, regionApi } from "../src/client/api.js";
import { RegionDirectory, RegionProfile } from "../src/client/components/RegionDirectory.js";
import { RegionReviewSheet } from "../src/client/components/RegionReviewSheet.js";
import { RegionRoom } from "../src/client/components/RegionRoom.js";
import { prepareRegionAction, rememberAttempt } from "../src/client/components/region-connection.js";

const work: RegionWorkView = {
  round: 1, phase: "proposal", goal: "共同制作读书会手册",
  myGranted: false, peerGranted: false, myShared: false, peerShared: false,
  myApproved: false, peerApproved: false, draft: null, artifact: null, expiresAt: null, reason: null,
};
const project: RegionProject = {
  id: "us:project", state: "active", title: "读书会", peerId: "us:peer", isHost: false,
  messages: [], proposals: [], work, delivery: "delivered",
};
const home: RegionHome = {
  region: "cn", peerRegion: "us", globalId: "cn:me", projects: [project],
  profile: null, cards: [], devices: [{ device_id: "d", device_label: "local-device", online: true }],
  bots: [{ actor_id: "a", display_name: "local-bot", handle: "helper", oar_runtime_family: "codex" }],
};
const noop = () => {};
const review = (action: RegionAction, data = home) => renderToStaticMarkup(createElement(RegionReviewSheet, {
  home: data, action, busy: false, error: "", close: noop, confirm: noop,
}));
const room = (patch: Partial<RegionProject> = {}) => renderToStaticMarkup(createElement(RegionRoom, {
  project: { ...project, ...patch }, home, review: noop, busy: false, back: noop, setup: undefined,
  message: "", setMessage: noop, goal: "", setGoal: noop,
}));
const scope = { consentTo: "us", projectId: project.id, round: 1 } as const;
const draft = { hash: "h1", text: "本人草稿正文" };
const artifact = { hash: "h2", text: "共同文件正文" };

afterEach(() => vi.unstubAllGlobals());

describe("跨区协作的人类确认流程", () => {
  it("不展示未授权的名片信息，说明搜索与公开的不同接收方和字段", () => {
    const props = { home, review: noop, busy: false };
    const first = renderToStaticMarkup(createElement(RegionProfile, props));
    expect(first).toContain("未公开");
    expect(first).not.toContain("撤下名片");
    expect(first).not.toContain("local-bot");
    const directory = renderToStaticMarkup(createElement(RegionDirectory, {
      ...props, clear: noop, cards: [{ globalId: "us:peer", alias: "别名", summary: "手册" }],
    }));
    expect(directory).toContain("us:peer");
    expect(directory).not.toContain("local-device");
    expect(directory).not.toContain(home.globalId);
    const search = review({ kind: "search", consentTo: "us", query: "手册" });
    expect(search).toContain("美国名片目录");
    expect(search).toContain("只发送本次搜索词");
    expect(search).not.toContain(home.globalId);
    const publish = review({ kind: "publish", consentTo: "us", alias: "我的别名", summary: "写作" });
    expect(publish).toContain("美国的用户");
    expect(publish).toContain("全球 ID、别名和简介");
    expect(publish).toContain("cn:me");
    expect(publish).toContain("已被保存的副本无法收回");
  });

  it("邀请、消息、关闭和本区建议按项目与接收方展示", () => {
    const invite = review({ kind: "invite", consentTo: "us", peerId: project.peerId,
      title: "一起写作", requestId: "r" });
    expect(invite).toContain(project.peerId);
    expect(invite).toContain(home.globalId);
    expect(invite).toContain("一起写作");
    expect(room({ state: "invited", work: null })).toContain("接受邀请");
    expect(room({ state: "invited", isHost: true, work: null })).not.toContain("接受邀请");
    const chat = room({ delivery: "pending", proposals: [{ id: "one", text: "仅本区建议" }],
      messages: [{ from: "me", at: "", id: "1", text: "<foo>", status: "pending" }] });
    expect(chat).toContain("仅本区建议");
    expect(chat).toContain("连接恢复后自动重试");
    expect(chat).toContain("&lt;foo&gt;");
    expect(chat).not.toContain("填入目标再编辑");
    expect(room({ isHost: true, work: null, proposals: [{ id: "one", text: "仅本区建议" }] })).toContain("填入目标再编辑");
    const closed = room({ state: "closed", delivery: "rejected" });
    expect(closed).toContain("对方未接收");
    expect(closed).not.toMatch(/预览消息|授权我的设备|停止本轮/);
    const action = { ...scope, kind: "message", text: "检查正文", requestId: "new" } as const;
    const message = review(action);
    expect(message).toContain("美国项目伙伴");
    expect(message).toContain(project.peerId);
    expect(message).toContain("检查正文");
    expect(message).not.toContain("local-device");
    expect(review({ ...action, consentTo: "cn" })).not.toContain("同意并发送");
  });

  it("本人须指定本机助手和设备，允许离线等待，撤销配对后原确认失效", () => {
    const proposal = room();
    expect(proposal).toContain("选择已配对设备");
    expect(proposal).toContain("选择本地助手");
    expect(proposal).toMatch(/<button[^>]+disabled[^>]*>授权我的设备/);
    const grant = { ...scope, kind: "grant", deviceId: "d", botId: "a" } as const;
    const html = review(grant);
    expect(html).toContain("local-device");
    expect(html).toContain("local-bot");
    expect(html).toContain("最长 1 小时");
    const offline = review(grant, { ...home, devices: home.devices.map(d => ({ ...d, online: false })) });
    expect(offline).toContain("设备当前离线");
    expect(offline).toContain("同意并授权");
    expect(review(grant, { ...home, devices: [] })).not.toContain("同意并授权");
    expect(room({ work: { ...work, myGranted: true } })).not.toContain("授权我的设备");
  });

  it("草稿和验收绑定当前项目、轮次和版本，签收后才能交付下载", () => {
    const preview = { ...work, phase: "preview", myGranted: true, peerGranted: true, draft } as const;
    const shared = { ...preview, phase: "review", myShared: true, peerShared: true, artifact } as const;
    const share = { ...scope, kind: "share", hash: draft.hash } as const;
    const approval = { ...scope, kind: "approve", hash: artifact.hash } as const;
    const local = { ...home, projects: [{ ...project, work: preview }] };
    expect(review(share, local)).toContain(draft.text);
    expect(review({ ...share, round: 0 }, local)).not.toContain("同意共享全文");
    expect(review({ ...share, hash: "other" }, local)).not.toContain(draft.text);
    expect(room({ work: preview })).not.toContain("验收这一版");
    const both = { ...home, projects: [{ ...project, work: shared }] };
    expect(review(approval, both)).toContain("签收不可撤回");
    expect(review(approval, both)).toContain(artifact.text);
    expect(review(approval, both)).not.toContain(draft.text);
    expect(review({ ...approval, hash: "old" }, both)).not.toContain("确认验收此版");
    expect(room({ work: shared })).toContain("退回修改");
    const signed = { ...shared, myApproved: true, peerApproved: true };
    expect(room({ work: signed })).not.toMatch(/下载共同成果|退回修改/);
    expect(room({ work: { ...signed, phase: "delivered" } })).toContain("下载共同成果");
    expect(room({ work: { ...signed, phase: "delivered", peerApproved: false } })).not.toContain("下载共同成果");
  });

  it("响应丢失后只对同一账号、项目和正文重用请求标识，确认成功后允许再次发送相同内容", () => {
    const attempts = new Map<string, string>();
    const input = { kind: "message", consentTo: "us", projectId: project.id, text: "msg" } as const;
    const action = prepareRegionAction(input, attempts);
    rememberAttempt(action, attempts, false);
    expect(prepareRegionAction({ ...input }, attempts)).toEqual(action);
    expect(prepareRegionAction(input, new Map())).not.toEqual(action);
    expect(prepareRegionAction({ ...input, text: "new" }, attempts)).not.toMatchObject({ requestId: attempts.values().next().value });
    expect(prepareRegionAction({ ...input, projectId: "other" }, attempts)).not.toMatchObject({ requestId: attempts.values().next().value });
    rememberAttempt(action, attempts, true);
    expect(prepareRegionAction(input, attempts)).not.toEqual(action);
  });

  it("登录前匿名查询归属，登录后统一调用同一接口，网络中断不自动代替本人重发", async () => {
    vi.stubGlobal("window", { sessionStorage: { getItem: (key: string) => key.endsWith("session_token") ? "test-session" : null } });
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ region: "cn" }))
      .mockResolvedValueOnce(Response.json(home)).mockRejectedValueOnce(new TypeError());
    vi.stubGlobal("fetch", fetcher);
    await expect(regionApi.info()).resolves.toEqual({ region: "cn" });
    expect(fetcher.mock.calls[0]).toEqual(["/v1/regions/info", { method: "GET", headers: {} }]);
    await expect(regionApi.home()).resolves.toEqual(home);
    expect(fetcher.mock.calls[1]?.[1].headers.authorization).toBe("Bearer test-session");
    const action: RegionAction = { kind: "search", consentTo: "us", query: "合成" };
    await expect(regionApi.act(action)).rejects.toBeInstanceOf(ApiConnectionError);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls[2]).toEqual(["/v1/platform/region", {
      method: "POST", body: JSON.stringify(action),
      headers: { authorization: "Bearer test-session", "content-type": "application/json" },
    }]);
  });
});
