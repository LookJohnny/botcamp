import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountExport, requestAccountDownload } from "../src/client/components/AccountExport.js";
import type { AccountExportBundle } from "../src/client/types.js";

const bundle: AccountExportBundle = {
  schema_version: "1.0", exported_at: "2026-12-13T00:00:00Z",
  deployment_mode: "saas", always_allowed_under_quota_exhaustion: true,
  actor: {
    actor_id: "qa", handle: "qa_export", kind: "human", display_name: "合成用户",
    avatar_hue: 0, avatar_emoji: "", bio: "", role_title: "", online_state: "online",
    bot_engine: null, oar_runtime_family: null, connector_id: null, cloud_provider_id: null,
    cloud_model: null, default_permission_profile: null, slash_commands: [], created_at: "",
  },
  messages: [{ body: "测试消息" }], saved_messages: [], bookmarks: [], social_posts: [],
  bots: [], uploads: [], workspace_tasks: [], ledger_tasks: [], usage_records: [], billing_accounts: [],
};

function mockDownload() {
  vi.useFakeTimers();
  const link = { href: "", download: "", hidden: false, click: vi.fn(), remove: vi.fn() };
  const appendChild = vi.fn();
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.stubGlobal("document", { createElement: () => link, body: { appendChild } });
  vi.stubGlobal("window", { setTimeout });
  return { link, appendChild, create, revoke };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Account export", () => {
  it("names the separate copies needed for files, project data and local notes", () => {
    const html = renderToStaticMarkup(createElement(AccountExport, { actorId: "qa" }));
    expect(html).not.toContain("完整账户数据");
    expect(html).toContain("另存原件");
    expect(html).toContain("合作目标、项目记录和本机关系备注");
    expect(html).toContain("下载成果");
  });

  it("dispatches a downloadable JSON link on the document without claiming the file is saved", async () => {
    const { link, appendChild, create, revoke } = mockDownload();
    const notice = requestAccountDownload(bundle);
    expect(notice).toContain("已发起下载");
    expect(notice).not.toContain("已导出");
    expect(appendChild).toHaveBeenCalledWith(link);
    expect(appendChild).toHaveBeenCalledBefore(link.click);
    expect(link.download).toBe("botcamp-account-export-qa_export.json");
    expect(link.href).toBe("blob:test");
    expect(link.click).toHaveBeenCalledOnce();
    expect(link.remove).toHaveBeenCalledOnce();
    const blob = create.mock.calls[0]?.[0];
    if (!(blob instanceof Blob)) throw new Error("Expected a JSON blob");
    expect(JSON.parse(await blob.text())).toEqual(bundle);
    expect(revoke).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledWith("blob:test");
  });

  it("propagates a failed object URL without returning a success notice", () => {
    const { create, link } = mockDownload();
    create.mockImplementation(() => { throw new Error("No blob support"); });
    expect(() => requestAccountDownload(bundle)).toThrow("No blob support");
    expect(link.click).not.toHaveBeenCalled();
  });

  it("cleans up and reports a failed click", () => {
    const { link, revoke } = mockDownload();
    link.click.mockImplementation(() => { throw new Error("Click refused"); });
    expect(() => requestAccountDownload(bundle)).toThrow("Click refused");
    expect(link.remove).toHaveBeenCalledOnce();
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledWith("blob:test");
  });
});
