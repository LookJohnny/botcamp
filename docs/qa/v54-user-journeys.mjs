// Run with Node 24+ after pnpm build. This manual probe is outside the CI suite.
// No HTTP listener, external service, real payment, or existing database is used.
import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { log } from "node:console";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { BotCampApiGateway } from "../../services/api/dist/index.js";

const scratch = mkdtempSync(join(tmpdir(), "bc-v54-ux-"));
const originalCwd = process.cwd();
process.chdir(scratch);

async function withGateway(seed, run) {
  const gateway = new BotCampApiGateway({
    autoSeedPlatform: seed, cleanWorkspaceBootstrap: true,
    platformDbPath: ":memory:", defaultBrowserPrincipalId: null,
    allowDevImpersonation: false,
  });
  const client = (headers = {}) => async (path, body, method = body === undefined ? "GET" : "POST") => {
    const response = await gateway.handleRawHttpRequest({
      method, url: "/v1/platform/" + path,
      headers: { ...headers, "content-type": "application/json" },
      ...(body === undefined ? {} : { rawBody: JSON.stringify(body) }),
    });
    if (response.status >= 400) {
      const error = new Error(method + " " + path.split("/").at(-1) + " HTTP " + response.status);
      error.status = response.status;
      throw error;
    }
    return response.body;
  };
  const visitor = client();
  const account = async (handle) => {
    const { session_token } = await visitor("auth/register", {
      handle, display_name: handle, password: randomUUID(),
    });
    return client({ authorization: "Bearer " + session_token });
  };
  try {
    await run({ account, visitor, client, idle: () => gateway.botOrchestrator.waitForIdle() });
  } finally {
    gateway.close();
  }
}

async function intake({ account, visitor, client }) {
  const owner = await account("qa_studio");
  const { link } = await owner("intake-links", {
    public_title: "测试工作室 · 项目需求咨询", public_welcome: "您好，有什么可以帮您的？",
    criteria_summary: "承接企业官网设计与软件定制开发，项目预算至少 5 万元",
    questions_to_ask: "1. 您需要我们交付什么？\n2. 您的预算和上线时间是？",
    reject_rules: "预算低于5万元婉拒",
  });
  const sessions = "public-intake/" + link.slug + "/sessions";
  const start = async (initial_message) => {
    const data = await visitor(sessions, { initial_message });
    const guest = client({ "x-guest-token": data.guest_token });
    const id = data.intake_session_id;
    return { id, phase: data.intake_phase, post: (action, body) => guest(sessions + "/" + id + "/" + action, body) };
  };
  const show = s => [s.status, s.scorecard.fit_score, s.scorecard.original_budget_text];
  for (const amount of ["65000元", "六万五千元", "8万，首付2万元", "3万元，竞品报价8万", "3万元，现有日活10万"]) {
    const inquiry_text = "我是企业负责人，想委托你们开发官网和数据看板，已有原型，项目预算" + amount + "，计划6周内上线。";
    const { session } = await owner("commercial/evaluate-inquiry", { inquiry_text, guest_display_name: "测试客户" });
    const { id, phase } = await start(inquiry_text);
    const remote = (await owner("intake-links/overview")).sessions.find(s => s.intake_session_id === id);
    log("预算", amount, "粘贴", show(session), "外链", show(remote), phase);
  }

  const { id, post } = await start("您好，我是企业负责人，想委托你们开发官网和数据看板，已有原型。");
  await post("messages", { body: "项目预算8万元，计划6周内上线。" });
  const submission = await post("submit", {
    guest_display_name: "张客户", guest_org: "测试客户公司", contact_kind: "email",
    contact_value: "qa@example.test", final_note: "请安排设计启动会。", intake_track: "consultative",
  });
  const price = { quoted_total_minor: 8000000, quoted_currency: "CNY" };
  const draft = await owner("commercial/draft-proposal", {
    ...price, intake_session_id: id, delivery_weeks: 6,
  });
  const task = "workspace/tasks/" + draft.task_id;
  const room = await owner(task + "/client-acceptance", { status: "active" });
  const path = "public-acceptance/" + room.acceptance.token;
  const decide = async (decision, note) => {
    const snapshot = await visitor(path);
    return visitor(path + "/decision", {
      decision, note, expected_revision: snapshot.current_revision,
      expected_content_sha256: snapshot.current_content_sha256,
      signer_name: "张客户", signer_contact: "qa@example.test",
    });
  };
  log("已留联", submission.submitted, "回执关联报价", (await post("receipt")).ready_acceptance_path === room.public_path);
  await decide("request_revision", "希望五周上线");
  await owner(task + "/recompile-proposal", { ...price, delivery_weeks: 5 });
  await decide("accept_scope", "同意");
  const signed = await visitor(path);
  log("签署", signed.acceptance_state, "版本", signed.current_revision, "阶段数", signed.milestones.length);
  const stage = idx => {
    const suffix = "/milestones/" + signed.milestones[idx].milestone_id;
    return {
      send: note => owner(task + suffix, { delivery_status: "preview_submitted", preview_note_md: note }),
      accept: () => visitor(path + suffix + "/action", { action: "accept_stage_delivery", actor_name: "张客户" }),
      read: async () => (await visitor(path)).milestones[idx],
    };
  };
  const first = stage(0);
  await first.send("页面初稿 A。");
  await first.accept();
  const a = await first.read();
  await delay(1100);
  await first.send("页面二稿 B，已按意见更换架构。");
  const pending = await first.read();
  await first.accept();
  const b = await first.read();
  log("重交", pending.delivery_status, "待验时带旧回执", !!pending.client_acceptance_receipt_code,
    "两次编号相同", a.client_acceptance_receipt_code === b.client_acceptance_receipt_code,
    "两次时间相同", a.client_accepted_at === b.client_accepted_at);
  const second = stage(1);
  try {
    await second.send("");
    await second.accept();
    const empty = await second.read();
    log("空预览", empty.delivery_status, "已出回执", !!empty.client_acceptance_receipt_code);
  } catch (e) {
    if (![400, 409, 422].includes(e.status)) throw e;
    log("空预览被拒绝", e.status);
  }
  await decide("request_revision", "请修订服务范围");
  try {
    await decide("accept_scope", "维持本版原方案");
    log("原版再次确认成功");
  } catch (e) {
    if (e.status !== 409) throw e;
    log("签后请求微调再确认原版", e.status, (await visitor(path)).acceptance_state);
  }
}

async function collaboration({ account, idle }) {
  const owner = await account("qa_studio");
  const buyer = await account("qa_buyer");
  const publish = async (body, reject_rules, post_category = "service") => {
    const questions = post_category === "service" ? "你们的预算是多少？交付期限是哪天？" : "你有几年 React 开发经验？什么时候能入职？";
    return (await owner("social/posts", {
      title: "", body, post_category, allow_agent_assist: true, screening_bot_handle: null,
      screening_questions: questions, screening_reject_rules: reject_rules,
      screening: { enabled: true, goal: body, questions, reject_rules },
    })).post;
  };
  const ask = async (post, body) => {
    const { thread, session } = await buyer("social/posts/" + post.post_id + "/inquire", {});
    await buyer("im/threads/" + thread.thread_id + "/messages", { body });
    await idle();
    const s = (await owner("screening/sessions/" + session.session_id)).session;
    return [s.status, s.match_score, s.scorecard?.fit_score, s.scorecard?.hard_disqualifier];
  };
  const brief = "请定制企业书城商城前端，具体计划包括商品列表、商品详情、订单页。";
  const negotiate = async (post, yuan, days) => {
    const { session } = await buyer("a2a/negotiations", {
      target_host_handle: post.author.handle, target_bot_handle: post.screening.bot.handle,
      source_post_id: post.post_id, topic_title: post.title, public_brief: brief,
      public_initial_budget: { amount_minor: yuan * 100, currency: "CNY" },
      target_delivery_days: days, max_turns: 4, auto_run_to_conclusion: true,
    });
    const offer = session.my_conclusion_card.agreed_offer;
    log("自动接洽", yuan, "元", days, "天", session.terminal_outcome, "提议天数", offer?.delivery_days);
    if (session.terminal_outcome !== "matched") return;
    const decision = "a2a/negotiations/" + session.session_id + "/decision";
    const form = { decision: "accept", auto_draft_deal_proposal: true };
    await buyer(decision, form);
    const { drafted_proposal } = await owner(decision, form);
    log("报价草稿（分）", drafted_proposal?.compilation?.quoted_total_minor, drafted_proposal?.task.checked_items[1]);
  };
  const service = "杭州工作室提供企业商城前端定制。";
  const rule = "预算低于5万元的请婉拒。";
  for (const body of [service, service + rule]) {
    const p = await publish(body, rule);
    log("公开正文", body, "直接咨询", await ask(p, brief + "预算为1000元，要求35天交付。"));
    await negotiate(p, 1000, 35);
  }
  const p = await publish("杭州工作室提供企业商城前端定制，开发周期至少30天，人民币5万元起。",
    "人民币不足5万元，或者要求交付时间少于30天的请婉拒。");
  log("双门槛直接咨询", await ask(p, brief + "预算为1000元，要求3天交付。"));
  await negotiate(p, 1000, 3);
  await negotiate(p, 80000, 31);
  const vacancy = "招聘前端开发工程师，要求至少5年 React 开发经验，地点杭州。";
  const old = await publish(vacancy, "", "hiring");
  const revised = vacancy.replace("5年", "2年");
  const { post: edited } = await owner("social/posts/" + old.post_id, { title: "", body: revised, tags: [] }, "PATCH");
  const fresh = await publish(revised, "", "hiring");
  const reply = "我有3年 React 前端开发经验，在杭州工作生活，下周能入职。";
  log("修改旧贴", await ask(edited, reply), "同文新贴", await ask(fresh, reply));

  const { thread } = await owner("im/threads", { thread_kind: "direct", target_handle: "qa_buyer" });
  const chat = "im/threads/" + thread.thread_id;
  const marker = "首条杭州验收标记";
  for (let i = 1; i <= 125; i++) {
    await owner(chat + "/messages", { body: i === 1 ? marker : "进度 " + i, client_message_id: randomUUID() });
  }
  const page = await buyer(chat + "/messages");
  const found = await buyer("search?q=" + encodeURIComponent(marker));
  await buyer(chat + "/read", { last_read_seq: page.messages.at(-1).seq });
  const earlier = await buyer(chat + "/messages?before_seq=" + page.messages[0].seq);
  log("消息", page.messages.length, "首条序号", page.messages[0].seq,
    "首条可搜", found.messages.some(m => m.message_id === earlier.messages[0]?.message_id),
    "未加载条数", earlier.messages.length, "标记后未读", earlier.thread.unread_count);
}

async function delivery({ account, idle }) {
  const owner = await account("qa_owner");
  const results = [];
  for (const data of [[136, 74, 115], [3, 5, 6]]) {
    const { thread } = await owner("im/threads", {
      thread_kind: "group", title: "整理门店销量", member_handles: ["doc_helper", "data_helper"],
      description: "由「开始新任务」创建：内置助手协作完成并交付可批注成果卡", avatar_emoji: "📝",
    });
    const filename = "sales.txt";
    const { upload } = await owner("uploads", {
      filename, mime_type: "text/plain", thread_id: thread.thread_id,
      content_base64: Buffer.from(data.map((v,i) => "门店" + (i + 1) + " 销量 " + v + " 台").join("\n")).toString("base64"),
    });
    await owner("im/threads/" + thread.thread_id + "/messages", {
      body: "根据附件里的门店数据计算总销量。仅输出「合计：X 台」。", client_message_id: randomUUID(),
      attachments: [{ kind: "file", title: filename, filename, upload_id: upload.upload_id,
        mime_type: upload.mime_type, byte_length: upload.byte_length, sha256: upload.sha256, url: upload.url }],
    });
    await idle();
    const task = (await owner("workspace/tasks")).items.find(t => t.thread_id === thread.thread_id);
    const text = task?.artifacts[0]?.content;
    const expected = data.reduce((a, b) => a+b, 0);
    log("附件合计", expected, "状态", task?.status, "含合计数字", text?.includes(String(expected)), "交付开头", text?.slice(0, 45));
    results.push(text);
  }
  log("两个非空结果完全相同", !!results[0] && results[0] === results[1]);
  const { thread } = await owner("im/threads", {
    thread_kind: "group", title: "面试邀请", member_handles: ["doc_helper", "data_helper"],
  });
  await owner("im/threads/" + thread.thread_id + "/messages", {
    body: "@doc_helper /task 请写一封不超过80字的面试邀请邮件，邀请李明周五上午10点参加杭州办公室的前端工程师面试，落款是招聘组。只要正文。",
  });
  await idle();
  const getTask = async () => (await owner("workspace/tasks")).items.find(t => t.thread_id === thread.thread_id);
  const original = await getTask();
  const feedback = "面试时间改为周五下午3点，删除旧时间。不要出现改稿记录。";
  await owner("workspace/tasks/" + original.task_id + "/revise", { feedback });
  await idle();
  const revised = await getTask();
  const firstText = original.artifacts[0].content;
  const secondText = revised.artifacts[0].content;
  log("返工", original.status, firstText.length, revised.status, secondText.length,
    "保留完整原文", secondText.startsWith(firstText.trim()), "含指令原文", secondText.includes(feedback));
}

try {
  await withGateway(false, intake);
  await withGateway(true, collaboration);
  await withGateway(true, delivery);
} finally {
  process.chdir(originalCwd);
  rmSync(scratch, { recursive: true, force: true });
}
