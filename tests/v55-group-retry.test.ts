import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";

it("restores missing built-in helpers on a server upgrade without replacing an existing account", () => {
  const dir = mkdtempSync(join(tmpdir(), "bc-server-upgrade-"));
  const open = () => new BotCampApiGateway({
    platformDbPath: join(dir, "test.sqlite"), autoSeedPlatform: false,
    cleanWorkspaceBootstrap: false, allowDevImpersonation: false,
  });
  let gw = open();
  try {
    const db = gw.platformStore.getDatabaseHandle();
    db.exec("DELETE FROM platform_actors WHERE handle IN ('doc_helper','data_helper')");
    const register = (handle: string) => gw.platformStore.registerHumanAccount({
      handle, password: randomUUID(), display_name: handle,
    }).actor.actor_id;
    const existing = register("doc_helper");
    const creatorActorId = register("task_host");
    gw.close();
    gw = open();
    const restored = gw.platformStore.getDatabaseHandle();
    expect(restored.prepare("SELECT actor_id FROM platform_actors WHERE handle='doc_helper'").get())
      .toEqual({actor_id: existing});
    expect(restored.prepare("SELECT actor_id FROM platform_actors WHERE handle='data_helper'").get())
      .toEqual({actor_id: "act_bot_data_analyst"});
    expect(() => gw.platformStore.createGroupThread({
      creatorActorId, memberHandles: ["doc_helper", "data_helper"], title: "新任务",
    })).toThrow("内置助手名称已被占用");
    expect(restored.prepare("SELECT thread_id FROM im_threads WHERE thread_kind='group'").all()).toEqual([]);
  } finally {
    gw.close();
    rmSync(dir, {recursive:true, force:true});
  }
});

it("replays a lost group creation response across restarts only for the same actor and inputs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bc-group-replay-"));
  const open = () => new BotCampApiGateway({
    platformDbPath: join(dir, "test.sqlite"), autoSeedPlatform: false,
    cleanWorkspaceBootstrap: true, allowDevImpersonation: false,
  });
  let gw = open();
  try {
    const register = (handle: string) => gw.platformStore.registerHumanAccount({
      handle, password: randomUUID(), display_name: handle,
    });
    const first = register("workshop_host"), other = register("other_host");
    const create = async (token: string, key: string, title = "工作坊", status = 201) => {
      const res = await gw.dispatch({
        method: "POST", path: "/v1/platform/im/threads",
        headers: {authorization: "Bearer " + token},
        body: {thread_kind:"group", title, member_handles: [], client_thread_id: key},
      });
      expect(res.status).toBe(status);
      return (res.body as {thread?: {thread_id:string}}).thread?.thread_id;
    };
    const key = randomUUID();
    const id = await create(first.session_token, key);
    expect(id).toBeTruthy();
    gw.close();
    gw = open();
    expect(await create(first.session_token, key, "工作坊", 200)).toBe(id);
    await create(first.session_token, key, "另一项目", 409);
    await create(first.session_token, "", "空标识", 400);
    expect(await create(other.session_token, key)).not.toBe(id);
    expect(await create(first.session_token, randomUUID())).not.toBe(id);
  } finally {
    gw.close();
    rmSync(dir, {recursive:true, force:true});
  }
});
