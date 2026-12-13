import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";
import type { WorkspaceTaskView } from "../services/api/src/platform-store.js";

let gateway: BotCampApiGateway;
afterEach(() => gateway.close());

async function setup(...replies: string[]) {
  type Message = { role: string; content: string };
  const requests: Message[][] = [];
  gateway = new BotCampApiGateway({
    platformDbPath: ":memory:", cleanWorkspaceBootstrap: true, autoSeedPlatform: false,
    allowDevImpersonation: false, defaultBrowserPrincipalId: null,
    cloudLlmFetch: async (_url, init) => {
      const { messages } = JSON.parse(String(init?.body)) as { messages: Message[] };
      const content = replies[requests.length];
      requests.push(messages);
      if (!content) throw new Error("Unexpected model call");
      const frame = JSON.stringify({ choices: [{ delta: { content } }] });
      return new Response("data: " + frame + "\n\ndata: [DONE]\n\n", {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  const { session_token } = gateway.platformStore.registerHumanAccount({
    handle: "sales_owner", display_name: "测试店主", password: randomUUID(),
  });
  const call = async <T>(path: string, body?: Record<string, unknown>) => {
    const res = await gateway.dispatch({
      path: "/v1/platform/" + path, headers: { authorization: "Bearer " + session_token },
      method: body ? "POST" : "GET", ...(body ? { body } : {}),
    });
    expect(res.status, path).toBeGreaterThanOrEqual(200);
    expect(res.status, path).toBeLessThan(300);
    return res.body as T;
  };
  const { provider } = await call<{ provider: { provider_id: string } }>("ai/providers", {
    display_name: "合成模型", protocol: "openai_compatible", base_url: "https://model.example.com/v1",
    default_model: "test-model", api_key: randomUUID(),
  });
  const { bot } = await call<{ bot: { handle: string } }>("bots", {
    handle: "sales_helper", display_name: "销量核对", bot_engine: "cloud_api",
    cloud_provider_id: provider.provider_id, cloud_model: "test-model",
    system_prompt: "只根据本次任务的材料作答。",
  });
  const group = async () => {
    const { thread } = await call<{ thread: { thread_id: string } }>("im/threads", {
      thread_kind: "group", title: "整理门店销量", member_handles: [bot.handle],
    });
    return thread.thread_id;
  };
  const tasks = async () => (await call<{ items: WorkspaceTaskView[] }>("workspace/tasks")).items;
  const deliver = async (thread_id: string, input: string) => {
    const before = new Set((await tasks()).map(t => t.task_id));
    const { upload } = await call<{ upload: { upload_id: string } }>("uploads", {
      thread_id, filename: "sales.txt", mime_type: "text/plain",
      content_base64: Buffer.from(input).toString("base64"),
    });
    const index = requests.length;
    await call("im/threads/" + thread_id + "/messages", {
      body: "@" + bot.handle + " /task 根据附件里的门店数据计算总销量。",
      client_message_id: randomUUID(), collab_execution_mode: "single",
      attachments: [{ kind: "file", title: "sales.txt", upload_id: upload.upload_id }],
    });
    await gateway.botOrchestrator.waitForIdle();
    expect(requests).toHaveLength(index + 1);
    expect(requests[index]?.map(m => m.content).join("\n")).toContain(JSON.stringify({ 只读内容: input }));
    const created = (await tasks()).filter(t => !before.has(t.task_id));
    expect(created).toHaveLength(1);
    const task = created[0];
    if (!task) throw new Error("Missing task");
    expect(task).toMatchObject({ status: "delivered", thread_id });
    return task;
  };
  const revise = async (task: WorkspaceTaskView, feedback: string) => {
    const index = requests.length;
    await call("workspace/tasks/" + task.task_id + "/revise", { feedback });
    await gateway.botOrchestrator.waitForIdle();
    expect(requests).toHaveLength(index + 1);
    const messages = requests[index];
    if (!messages) throw new Error("Missing revision request");
    const updated = (await tasks()).find(t => t.task_id === task.task_id);
    expect(updated).toMatchObject({ status: "delivered", revision: task.revision + 1 });
    const user = messages.filter(m => m.role === "user").map(m => m.content).join("\n");
    expect(user).toContain(feedback);
    return { user, all: messages.map(m => m.content).join("\n") };
  };
  return { group, deliver, revise };
}

describe("Owner's cloud_api task revisions", () => {
  it.each(["same", "another"])("reuses only the selected reply despite a newer task in %s group", async where => {
    const previous = "合计：325 台";
    const other = "合计：14 台";
    const foreignInput = "西区门店 销量 14 台";
    const { group, deliver, revise } = await setup(previous, other, "总销量：325 台");
    const thread = await group();
    const first = await deliver(thread, "东区门店\n销量 325 台");
    const second = await deliver(where === "same" ? thread : await group(), foreignInput);
    expect(second.task_id).not.toBe(first.task_id);
    expect(second.title).toBe(first.title);
    expect(first.artifacts).toHaveLength(0);
    expect(second.artifacts).toHaveLength(0);

    const { user, all } = await revise(first, "保留数字和单位，仅把合计改成总销量。");
    expect(user).toContain(previous);
    expect(all).not.toContain(foreignInput);
    expect(all).not.toContain(other);
  });

  it("uses the named artifact without falling back to its surrounding chat text", async () => {
    const aside = "这句话只用于说明交付进度。";
    const content = "合计：18 台";
    const reply = [aside, "```artifact:result.txt", content, "```"].join("\n");
    const { group, deliver, revise } = await setup(reply, "总销量：18 台");
    const task = await deliver(await group(), "北区门店 销量 18 台");
    expect(task.artifacts.map(a => a.filename)).toEqual(["result.txt"]);
    const { user, all } = await revise(task, "替换合计为总销量。");
    expect(user).toContain("result.txt");
    expect(user).toContain(content);
    expect(all).not.toContain(aside);
  });
});
