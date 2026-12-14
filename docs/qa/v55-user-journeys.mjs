// Node 24, after pnpm build. Uses temporary SQLite by default, or a private local schema with --postgres.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { log } from "node:console";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { mock } from "node:test";
import { URL } from "node:url";
import { parseArgs } from "node:util";
import { postgresSandbox } from "./postgres-sandbox.mjs";
import { LocalReverseMcpBridge } from "../../apps/runner/dist/a2a-mcp-bridge.js";
import { LocalBotJobWorker } from "../../apps/runner/dist/bot-job-worker.js";
import { collaborationMcpStatus } from "../../packages/contracts/dist/index.js";
import { createControlledScriptedRuntime } from "../../packages/oar-host/dist/index.js";
import { collaborationFor } from "../../services/api/dist/a2a/v55-projects.js";
import { runCollabCli } from "../../services/api/dist/cli.js";
import { BotCampApiGateway } from "../../services/api/dist/index.js";

function checkDiscovery(store, host, guest, visitor) {
  const db = store.getDatabaseHandle();
  const service = collaborationFor(store).discovery;
  const sharing = {
    audience: "members", prechat: true, identity: "alias", relay: ["goal", "offers", "needs", "availability"],
    expiresAt: new Date(Date.now() + 86400000).toISOString(),
  };
  const launch = {
    goal: "招募试用团队", alias: "星舟", offers: ["试用产品"], needs: ["试用团队"],
    term: "either", modes: ["workshop"], confirmed: true, availability: "本周有空", sharing,
  };
  const team = { ...launch, goal: "安排实操课", alias: "陶杯", offers: ["社群成员"], needs: ["实操课题"] };

  // 每组独立计入核对额度，避免前一组耗尽当天名额。
  function pair(left, right, check) {
    db.exec("SAVEPOINT qa_pair");
    try {
      const intent = service.save(host, { ...launch, ...left });
      if (intent.sharing.audience === "public") {
        const [before] = service.list(visitor).publicIntents;
        assert.equal(before.alias, launch.alias);
        assert.equal(Object.hasOwn(before, "displayName"), false);
      }
      service.save(guest, { ...team, ...right });
      check(service.list(host).opportunities, intent);
    } finally {
      db.exec("ROLLBACK TO qa_pair; RELEASE qa_pair");
    }
  }
  function expectPair(left, right, expected) {
    pair(left, right, cards => {
      const statuses = cards.map(card => card.status);
      assert.deepEqual(statuses, expected, JSON.stringify({ left, right }));
      assert.deepEqual(service.list(guest).opportunities.map(card => card.status), expected);
    });
  }

  pair({ sharing: { ...sharing, audience: "public", identity: "recommendation" } }, {}, (cards, intent) => {
    assert.equal(cards[0].status, "verified");
    for (const reader of [visitor, guest]) {
      const [proposal] = service.list(reader).publicIntents;
      assert.equal(proposal.alias, launch.alias);
      assert.equal(Object.hasOwn(proposal, "displayName"), false);
    }
    assert.equal(service.list(guest).opportunities[0].peer.displayName, "甲本人");
    assert.throws(() => service.resolve(visitor, cards[0].opportunityId), { httpStatus: 404 });
    service.save(host, { ...intent, sharing: { ...intent.sharing, identity: "alias" } });
    assert.equal(Object.hasOwn(service.list(guest).opportunities[0].peer, "displayName"), false);
  });
  log("01 公开提议只显示化名，获准伙伴可见实名，撤权后隐藏");

  expectPair({}, {}, ["verified"]);
  expectPair({ offers: ["我目前无法提供试用产品"] }, {}, []);
  expectPair({ needs: ["暂时不需要试用团队"] }, {}, []);
  log("02 供给与需求中的句中否定均未产生推荐");

  const founder = { offers: ["工程支持"], needs: ["增长实验"], modes: ["cofound"] };
  const partner = { offers: ["增长实验"], needs: ["工程支持"], modes: ["cofound"] };
  expectPair(founder, partner, ["verified"]);
  expectPair(founder, { ...partner, goal: "无法长期合作" }, []);
  const designer = { offers: ["只提供交互设计，不接品牌"], needs: ["工程支持"], modes: ["project"] };
  const client = { ...founder, modes: ["project"] };
  expectPair({ ...client, term: "long" }, { ...partner, modes: ["project"], goal: "仅限一次分享" }, []);
  expectPair({ ...client, needs: ["品牌设计"] }, designer, []);
  expectPair({ ...client, needs: ["交互设计"] }, designer, ["verified"]);
  log("03 拒绝长期合作或排除品牌设计时拦截冲突，保留交互设计");

  const windows = { availability: "这周五上午或下周一晚上" };
  for (const [availability, expected] of [
    ["本周五早上", "verified"], ["下星期一夜间", "verified"],
    ["本周五晚上", "missing"], ["下周五上午", "missing"], ["下周四", "missing"],
  ]) expectPair(windows, { availability }, [expected]);
  expectPair({ availability: "周末两天" }, { availability: "仅工作日" }, ["missing"]);
  log("04 两个时间窗口均可命中，错配日期或时段均需补充信息");

  service.save(guest, team);
  for (let i = 0; i < 500; i++) {
    service.save("private-" + i, { ...team, alias: "仅匹配",
      sharing: { ...sharing, audience: "matching", prechat: false, relay: [] } });
  }
  service.save(host, launch);
  assert.equal(service.metrics().intents, 502);
  assert.equal(service.metrics().lastRanked, 1);
  const cards = service.list(host).opportunities;
  assert.deepEqual(cards.map(card => [card.peer.alias, card.status]), [[team.alias, "verified"]]);
  assert.equal(service.resolve(host, cards[0].opportunityId).peerOwnerId, guest);
  log("05 500 条 matching 意向未挤占唯一可推荐伙伴", cards[0].peer.alias);

  // 直接准备两天的历史记录，再通过正式收件箱接口读取。
  const add = db.prepare(`INSERT INTO public_intake_sessions
    (intake_session_id, host_actor_id, link_id, slug, status, host_action_status, is_sample, created_at, updated_at)
    VALUES (?, ?, 'pasted', 'pasted', ?, ?, 0, ?, ?)`);
  const old = "2026-01-01T00:00:00.000Z";
  const recent = "2026-01-02T00:00:00.000Z";
  add.run("pending", host, "matched", "shortlisted", old, old);
  add.run("review", host, "borderline", "unread", old, old);
  add.run("foreign", guest, "matched", "unread", recent, recent);
  for (let i = 0; i < 200; i++) add.run("archive-" + i, host, "matched", "archived", recent, recent);
  const { sessions, funnel } = store.getIntakeLinksOverview(host);
  assert.equal(sessions.length, 200);
  assert.deepEqual(sessions.slice(0, 2).map(s => s.intake_session_id).sort(), ["pending", "review"]);
  assert.equal(sessions.some(s => s.intake_session_id === "foreign"), false);
  assert.equal(funnel.total_sessions, 202);
  assert.equal(funnel.borderline_count, 1);
  assert.equal(funnel.high_intent_matched_count, 201);
  log("06 200 条较新的归档未挤出两条待办，当前账号漏斗总数", funnel.total_sessions);
  return cards[0].opportunityId;
}

async function checkRunner(root) {
  const shared = join(root, "MEMORY.md");
  let job, note, staged, prompt, receipt, modelSignal;
  const runtime = createControlledScriptedRuntime({
    id: "codex",
    onTurn(turn) {
      const file = join(turn.cwd, "MEMORY.md");
      staged = readFileSync(file, "utf8");
      prompt = turn.prompt;
      writeFileSync(file, "# MEMORY.md\n\n## 手头在忙的事\n\n- " + note + "\n");
      return "整理完成";
    },
  });
  const worker = new LocalBotJobWorker({
    apiUrl: "https://runner.invalid", deviceCredential: "qa-device",
    memoryFilePath: shared, memoryHomeDir: root, workspacesBaseDir: join(root, "jobs"),
    env: { HOME: root, BOTCAMP_V55_TEXT_TIMEOUT_MS: "" },
    customRuntimes: { codex: runtime },
    v55TextSettings: { localPort: "11434", localModel: "qa" },
    async fetchImpl(url, options) {
      if (url.endsWith("/claim")) return globalThis.Response.json({ job });
      if (url.endsWith("/v1/chat/completions")) {
        modelSignal = options.signal;
        return globalThis.Response.json({
          choices: [{ finish_reason: "stop", message: { role: "assistant", content: "合并完成" } }],
        });
      }
      if (url.endsWith("/complete")) receipt = JSON.parse(options.body);
      return globalThis.Response.json({ status: "running" });
    },
  });
  async function run(input) {
    receipt = staged = prompt = undefined;
    job = { oar_runtime_family: "codex", lease_epoch: 1, job_id: randomUUID(), ...input };
    const result = await worker.pollOnce();
    assert.equal(result.status, "completed", result.errorMessage);
    assert.deepEqual(worker.getActiveJobLeases(), []);
    assert.ok(receipt);
  }
  async function pulse(owner, text) {
    note = text;
    await run({
      owner_actor_id: owner, job_kind: "memory_pulse", permission_profile: "managed_workspace",
      prompt: "", memory_pulse_payload_json: JSON.stringify({ pulse_mode: "discover" }),
    });
    const { memory_file_path: file, memory_markdown: saved } = receipt.memory_pulse_receipt;
    assert.ok(saved.includes(text));
    assert.equal(readFileSync(file, "utf8"), saved);
    return { file, staged, prompt, receipt, saved };
  }
  const first = await pulse("act_a", "甲的私有待办");
  assert.equal(first.file, shared);
  const edited = first.saved.replace("甲的私有待办", "甲手写的改动");
  writeFileSync(first.file, edited);
  const second = await pulse("act_b", "乙的私有待办");
  assert.notEqual(second.file, first.file);
  assert.doesNotMatch(JSON.stringify(second), /甲的私有待办|甲手写的改动/);
  assert.equal(readFileSync(first.file, "utf8"), edited);
  const back = await pulse("act_a", "甲的新待办");
  assert.equal(back.file, first.file);
  assert.equal(back.staged, edited);
  assert.doesNotMatch(JSON.stringify(back), /乙的私有待办/);
  assert.equal(readFileSync(second.file, "utf8"), second.saved);
  log("07 同一 Runner 切换甲、乙、甲，提示、工作副本、文件和回执均按账号隔离");

  // 单独触发默认预算的信号，验证模型请求确实接入这个期限，避免实等四分钟。
  const deadline = new globalThis.AbortController();
  const timeout = globalThis.AbortSignal.timeout;
  const spy = mock.method(globalThis.AbortSignal, "timeout", ms => ms === 240_000 ? deadline.signal : timeout(ms));
  try {
    await run({
      job_kind: "v55_text", v55_provider: "local",
      permission_profile: "read_only_probe", task_grant_token: "qa-grant",
      v55_expires_at: new Date(Date.now() + 300_000).toISOString(),
      prompt: "合并两份项目记录\n" + "甲".repeat(4000) + "\n" + "乙".repeat(4000),
    });
    assert.equal(receipt.assistant_text, "合并完成");
    assert.equal(modelSignal.aborted, false);
    deadline.abort();
    assert.equal(modelSignal.aborted, true, "模型请求必须使用 240 秒推理预算");
  } finally {
    spy.mock.restore();
  }
  log("08 文本任务在 300 秒测试授权下使用 240 秒推理预算");
}

function checkLauncher(root) {
  const source = readFileSync(new URL("../../scripts/build-portable-release.sh", import.meta.url), "utf8");
  const launcher = source.split("<<'LAUNCHER'\n")[1]?.split("\nLAUNCHER\n")[0];
  assert.ok(launcher?.startsWith("#!/usr/bin/env bash"));
  mkdirSync(join(root, "bin"));
  const file = join(root, "bin", "botcamp");
  writeFileSync(file, launcher);
  const bash = (...args) => execFileSync("/bin/bash", args, {
    encoding: "utf8", env: { PATH: process.env.PATH, HOME: root },
  });
  const version = bash("-c", 'echo "$BASH_VERSION"').trim();
  if (process.platform === "darwin") assert.match(version, /^3\.2\./);
  bash("-n", file);
  assert.match(bash(file, "help"), /botcamp collab/);
  // 在启动器最后一跳记录参数，不启动第二个网关。仅做 -n 检查无法捕获 Bash 3.2 的空数组错误。
  const api = join(root, "services/api/dist");
  mkdirSync(api, { recursive: true });
  writeFileSync(join(api, "cli.js"), "console.log(JSON.stringify(process.argv.slice(2)))");
  assert.deepEqual(JSON.parse(bash(file, "server", "--host", "127.0.0.1", "--port", "0", "--data-dir", root)), []);
  assert.deepEqual(JSON.parse(bash(file, "collab")), ["collab"]);
  const args = ["collab", "message", "--json", JSON.stringify({ text: "@青禾 @海星 请写手册" })];
  assert.deepEqual(JSON.parse(bash(file, ...args)), args);
  log("09 便携启动器通过语法、帮助与参数转发检查，系统 Bash", version);
}

async function checkEntries(gateway, host, guest, opportunityId) {
  const server = gateway.createNodeHttpServer();
  let bridge;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const apiUrl = "http://127.0.0.1:" + server.address().port;
    const path = "/v1/platform/collaboration";
    const headers = { authorization: "Bearer " + host.session_token };
    const cli = (user, action, input = {}) => runCollabCli([
      action, "--api-url", apiUrl, "--token", user.session_token, "--json", JSON.stringify(input),
    ]);
    const read = async () => {
      const result = await gateway.dispatch({ method: "GET", path, headers });
      assert.equal(result.status, 200);
      const http = await globalThis.fetch(apiUrl + path, { headers });
      assert.equal(http.status, 200);
      const home = await http.json();
      assert.deepEqual(home, result.body);
      assert.deepEqual(await cli(host, "home"), { ok: true, data: home });
      return home;
    };

    const spec = await gateway.dispatch({ method: "GET", path: "/docs/a2a-openapi-v1.json" });
    assert.equal(spec.status, 200);
    assert.deepEqual(spec.body, JSON.parse(readFileSync(new URL("../a2a-openapi-v1.json", import.meta.url), "utf8")));
    const { get, post } = spec.body.paths[path];
    for (const method of [get, post]) assert.deepEqual(method.security, [{ BearerAuth: [] }]);
    assert.equal(post.requestBody.content["application/json"].schema.$ref, "#/components/schemas/V55Action");
    assert.equal(post.responses[200].content["application/json"].schema.$ref, "#/components/schemas/V55Home");
    // Two different authorization requests share one CLI verb. Preserve
    // multiplicity for all other verbs so accidental duplicates still fail.
    const actions = spec.body.components.schemas.V55Action.oneOf;
    const grants = actions.filter(action => action.properties.kind.const === "grant");
    assert.equal(grants.length, 2);
    const device = grants.find(action => action.required.includes("deviceId"));
    assert.ok(device?.required.includes("botId"));
    assert.equal(device.properties.provider.$ref, "#/components/schemas/V55Provider");
    const onsite = grants.find(action => action.required.includes("confirmed"));
    assert.ok(onsite && onsite !== device);
    assert.equal(onsite.properties.confirmed.const, true);
    assert.deepEqual(onsite.oneOf.map(option => option.properties.provider.const).sort(), ["managed", "manual"]);
    assert.ok(onsite.oneOf.find(option => option.properties.provider.const === "managed").required.includes("budget"));
    const kinds = actions.filter(action => action !== onsite).flatMap(({ properties: { kind } }) =>
      kind.enum ?? [kind.const]);
    const extraReads = [
      ["personal", "/v1/platform/personal-agent", "list"],
      ["mobile-notify", "/v1/platform/mobile-notify", "status"],
    ];
    const help = await runCollabCli(["--help"]);
    const expected = ["home", "shelf", ...kinds, ...extraReads.map(([action]) => action)];
    assert.equal(new Set(expected).size, expected.length);
    assert.deepEqual(help.data.actions.toSorted(), expected.sort());
    for (const [action, route, kind] of extraReads) {
      assert.deepEqual(spec.body.paths[route].post.security, [{ BearerAuth: [] }]);
      const result = await gateway.dispatch({ method: "POST", path: route, headers, body: { kind } });
      assert.equal(result.status, 200);
      assert.deepEqual(await cli(host, action, { kind }), { ok: true, data: result.body });
    }
    log("通过  两类 grant 请求对应一个 CLI 动作，个人档案与移动通知的授权读取和网关一致");

    const invitation = await cli(host, "invite", { opportunityId, text: "一起办体验课" });
    assert.ok(invitation.ok);
    const projectId = invitation.data.projects[0].id;
    assert.equal((await cli(host, "accept", { projectId })).error.http_status, 403);
    assert.equal((await cli(guest, "accept", { projectId })).data.projects[0].phase, "chat");
    const scope = { projectIds: [projectId], readOpportunities: true, allowPropose: true };
    bridge = new LocalReverseMcpBridge({ apiUrl, collaboration: { ...scope, sessionToken: host.session_token } });
    await bridge.start();
    const agent = bridge.createLocalClient();
    const status = "collaboration.status";
    const propose = "collaboration.propose";
    assert.deepEqual((await agent.listTools()).map(tool => tool.name), [status, propose]);
    const rpc = (name, args = {}) => bridge.handleMcpJsonRpcMessage({
      jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
    });
    const message = { projectId, text: "@青禾 @海星 请起草一份工作坊手册" };
    const denied = await rpc(propose, { ...message, projectId: "out-of-scope" });
    assert.equal(denied.error.data.code, "FORBIDDEN_RESOURCE_DOMAIN");
    const submitted = await agent.callTool({ tool_name: propose, arguments: message });
    assert.equal(submitted.data.status, "pending_bilateral_grant");
    const home = await read();
    const [room] = home.projects;
    assert.equal(room.goal, message.text);
    assert.equal(room.phase, "proposal");
    assert.equal(room.myGrant, null);
    assert.equal(room.peerGranted, false);
    const summary = (await agent.callTool({ tool_name: status, arguments: {} })).data;
    assert.deepEqual(summary, collaborationMcpStatus(home, scope));
    assert.equal(summary.projects[0].pending, "pending_bilateral_grant");
    assert.equal(summary.projects[0].needsAction, true);
    assert.equal(summary.opportunities[0].opportunityId, opportunityId);
    assert.equal(summary.opportunities[0].status, "verified");
    assert.doesNotMatch(JSON.stringify(summary), /messages|sharing|devices|一起办体验课/);
    log("通过  网关、HTTP、CLI 与 MCP 授权字段一致，OpenAPI 动作与 CLI 对齐，提案等待双方确认");

    for (const kind of ["grant", "approve", "accept", "save"]) {
      for (const reply of [await rpc("collaboration." + kind, message), await rpc(propose, { ...message, kind })]) {
        assert.equal(reply.error.data.http_status, 403);
        assert.equal(reply.error.data.code, "HUMAN_CONFIRMATION_REQUIRED");
      }
    }
    assert.deepEqual((await read()).projects, home.projects);
    gateway.platformStore.revokeSessionToken(host.session_token);
    assert.equal((await gateway.dispatch({ method: "GET", path, headers })).status, 401);
    assert.equal((await cli(host, "home")).error.http_status, 401);
    for (const [action, , kind] of extraReads) {
      assert.equal((await cli(host, action, { kind })).error.http_status, 401);
    }
    for (const reply of [await rpc(status), await rpc(propose, message)]) {
      assert.equal(reply.error.data.http_status, 401);
      assert.equal(reply.error.data.code, "UNAUTHORIZED");
    }
    log("通过  超范围提案被拒，代批返回 HUMAN_CONFIRMATION_REQUIRED，撤权后读取与提案均被拒绝");
  } finally {
    await bridge?.stop();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

const { values } = parseArgs({ options: { postgres: { type: "boolean" } } });
const original = process.cwd();
const home = process.env.HOME;
const root = mkdtempSync(join(realpathSync(tmpdir()), "botcamp-v55-qa-"));
let sandbox;
try {
  process.chdir(root);
  process.env.HOME = root;
  if (values.postgres) sandbox = postgresSandbox(root);
  const gateway = new BotCampApiGateway({
    autoSeedPlatform: false, cleanWorkspaceBootstrap: true,
    ...(sandbox ? { postgres: sandbox.options } : { platformDbPath: ":memory:" }),
    defaultBrowserPrincipalId: null, allowDevImpersonation: false, deploymentMode: "saas",
  });
  try {
    const account = (handle, display_name) => gateway.platformStore.registerHumanAccount({
      handle, display_name, password: randomUUID(),
    });
    const host = account("qa_studio", "甲本人");
    const guest = account("qa_team", "乙本人");
    const visitor = account("qa_reader", "旁观者");
    const opportunityId = checkDiscovery(gateway.platformStore, host.actor.actor_id, guest.actor.actor_id, visitor.actor.actor_id);
    await checkRunner(root);
    checkLauncher(root);
    await checkEntries(gateway, host, guest, opportunityId);
    sandbox?.verify();
  } finally {
    gateway.close();
  }
} finally {
  process.chdir(original);
  if (home === undefined) delete process.env.HOME;
  else process.env.HOME = home;
  try { sandbox?.close(); } finally { rmSync(root, { recursive: true, force: true }); }
}
log("V55 验收通过，已清理临时文件并关闭本地服务。");
