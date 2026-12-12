import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";
import type { WorkspaceTaskView } from "../services/api/src/platform-store.js";

let gateway: BotCampApiGateway;
afterEach(() => gateway.close());

function setup(localWorkspace = true) {
  gateway = new BotCampApiGateway({
    platformDbPath: ":memory:", cleanWorkspaceBootstrap: localWorkspace,
    autoSeedPlatform: localWorkspace, allowDevImpersonation: false,
  });
  const { session_token } = gateway.platformStore.registerHumanAccount({
    handle: "sales_owner", password: randomUUID(), display_name: "测试店主",
  });
  const request = async <T>(path: string, body?: Record<string, unknown>) => {
    const res = await gateway.dispatch({
      path: "/v1/platform/" + path, headers: { authorization: "Bearer " + session_token },
      method: body ? "POST" : "GET", ...(body ? { body } : {}),
    });
    expect(res.status).toBeGreaterThanOrEqual(200);
    expect(res.status).toBeLessThan(300);
    return res.body as T;
  };
  const read = async (threadId: string) => {
    await gateway.botOrchestrator.waitForIdle();
    const tasks = (await request<{items: WorkspaceTaskView[]}>("workspace/tasks")).items;
    const task = tasks.find(t => t.thread_id === threadId);
    if (!task) throw new Error("Missing task");
    return task;
  };
  const deliver = async (body: string, inputs: string[] = []) => {
    const { thread } = await request<{thread: {thread_id: string}}>("im/threads", {
      thread_kind: "group", title: "资料整理", member_handles: ["doc_helper", "data_helper"],
    });
    const thread_id = thread.thread_id;
    const attachments = [];
    for (const text of inputs) {
      const { upload } = await request<{upload: {upload_id: string}}>("uploads", {
        filename: "sales.txt", mime_type: "text/plain", thread_id,
        content_base64: Buffer.from(text).toString("base64"),
      });
      attachments.push({kind: "file", title: "sales.txt", upload_id: upload.upload_id});
    }
    await request("im/threads/" + thread_id + "/messages", { body, attachments });
    return read(thread_id);
  };
  const revise = async (task: WorkspaceTaskView, feedback: string) => {
    await request("workspace/tasks/" + task.task_id + "/revise", { feedback });
    return read(String(task.thread_id));
  };
  return {deliver, revise};
}

const total = "@doc_helper /task 根据附件里的门店数据计算总销量。仅输出「合计：X 台」。";
describe("Offline deliverables use the exact task inputs", () => {
  it("delivers the first task on a fresh server without enabling demo accounts or projects", async () => {
    const { deliver } = setup(false);
    const db = gateway.platformStore.getDatabaseHandle();
    expect(db.prepare("SELECT handle FROM platform_actors WHERE kind = 'human' OR is_demo_account = 1").all())
      .toEqual([{handle: "sales_owner"}]);
    expect(db.prepare("SELECT thread_id FROM im_threads WHERE thread_kind = 'group'").all()).toEqual([]);
    const result = await deliver(total, ["门店1 销量 2 台\n门店2 销量 5 台"]);
    expect(result.status).toBe("delivered");
    expect(result.artifacts[0]?.content).toBe("合计：7 台");
    expect(db.prepare("SELECT handle FROM platform_actors WHERE kind='bot' AND bot_engine='builtin' AND owner_actor_id IS NULL").all())
      .toEqual(expect.arrayContaining([{handle: "doc_helper"}, {handle: "data_helper"}]));
  });
  it("sums structured rows for independent same-name tasks without using excerpts or row IDs", async () => {
    const { deliver } = setup();
    for (const values of [[136,74,115], [3,5,6], [3,5,7], [7,3,5], Array<number>(800).fill(2)]) {
      const text = values.map((v,i) => "门店"+String(i+1)+" 销量 "+String(v)+" 台").join("\n");
      const result = await deliver(total, [text]);
      expect(result.status).toBe("delivered");
      expect(result.artifacts[0]?.content).toBe("合计：" + String(values.reduce((a,b) => a+b, 0)) + " 台");
    }
    const other = await deliver(total, ["门店,销量\nA,5\nB,7", "门店,销量\nC,0\nD,10"]);
    expect(other.artifacts[0]?.content).toBe("合计：22 台");
  });
  it("does not deliver a partial sum or a placeholder when inputs cannot be understood", async () => {
    const { deliver } = setup();
    for (const inputs of [[], ["门店1 销量 2 台\n门店2 销量 未知"], ["门店1 销量 8 台","说明不完整"], ["门店1 销量 8 台\n门店2 销量 3 件"]]) {
      const result = await deliver(total,inputs);
      expect(result.status).toBe("failed");
      expect(result.artifacts).toHaveLength(0);
      expect(result.summary).toContain("助手");
    }
  });
  it("never reports the unfiltered total when a task includes exclusions or corrections", async () => {
    const { deliver } = setup();
    for (const change of ["只统计上海门店", "不包括南京门店", "南京销量改为10台", "只看第一行", "上海门店的"]) {
      const task = await deliver("@doc_helper /task 根据附件计算总销量，" + change + "。仅输出「合计：X 台」。",
        ["门店,销量（台）\n上海,5\n南京,8"]);
      expect(task.status).toBe("failed");
      expect(task.artifacts).toHaveLength(0);
    }
  });
  it("rejects ambiguous and incomplete invitation changes instead of delivering a partial edit", async () => {
    const { deliver, revise } = setup();
    for (const change of [
      "不要改为周日上午8点，时间仍然是周五上午10点。",
      "面试地点改为南京办公室，面试时间改为周六下午3点。",
      "时间改为周六下午3点，正文控制在20字以内。",
      "时间改为周六下午3点，落款改为技术组。",
      "面试时间改为周六25点。",
    ]) {
      const first = await deliver("@doc_helper /task 请写一封面试邀请邮件，邀请李明周五上午10点参加杭州办公室的前端工程师面试，落款是招聘组。");
      expect(first.status).toBe("delivered");
      const revision = await revise(first, change);
      expect(revision.status).toBe("failed");
      expect(revision.artifacts).toHaveLength(0);
    }
  });
  it("writes a concise invitation from supplied facts and replaces the old time on revision", async () => {
    const {deliver,revise} = setup();
    const first = await deliver("@doc_helper /task 请写一封不超过80字的面试邀请邮件，邀请李明周五上午10点参加杭州办公室的前端工程师面试，落款是招聘组。只要正文。");
    const feedback = "面试时间改为周五下午3点，删除旧时间。不要出现改稿记录。";
    const next = await revise(first, feedback);
    for (const [task,time] of [[first,"周五上午10点"],[next,"周五下午3点"]] as const) {
      const text = task.artifacts[0]?.content ?? "";
      expect(task.status).toBe("delivered");
      expect(text.length).toBeLessThanOrEqual(80);
      for (const fact of ["李明",time,"杭州办公室","前端工程师","招聘组"]) expect(text).toContain(fact);
      expect(text).not.toContain("改稿");
    }
    expect(next.artifacts[0]?.content).not.toContain("上午10点");
  });
});
