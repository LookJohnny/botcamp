/* global fetch, AbortSignal */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { URL } from "node:url";

// The caller owns the disposable local instance and the browser. Only the Node
// client signs in. The guest must complete the whole journey without that login.
export async function verifyPublicPages(browser, origin) {
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), "Expected a local test origin");
  const context = await browser.newContext({ serviceWorkers: "block" });
  let step = "prepare the test studio";
  try {
    await context.route("**/*", route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    const item = id => page.getByTestId(id);
    const post = async (path, body, token) => {
      const response = await fetch(origin + "/v1/platform/" + path, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
        headers: { "content-type": "application/json", ...(token && { authorization: "Bearer " + token }) },
        body: JSON.stringify(body),
      });
      assert(response.ok, "Studio request failed with HTTP " + response.status);
      return response.json();
    };
    const interact = async (suffix, trigger, method = "POST") => {
      const [response] = await Promise.all([
        page.waitForResponse(r => r.request().method() === method && new URL(r.url()).pathname.endsWith(suffix)),
        trigger(),
      ]);
      assert(response.ok(), "Guest request failed with HTTP " + response.status());
      assert(!response.request().headers().authorization, "Guest request used a login");
      return response.json();
    };
    const { session_token } = await post("auth/register", {
      handle: "qa_" + randomUUID().slice(0, 8), display_name: "验收工作室", password: randomUUID(),
    });
    assert(session_token);
    const owner = (path, body) => post(path, body, session_token);
    const { link } = await owner("intake-links", {
      public_title: "验收工作室 · 项目需求咨询", public_welcome: "您好，有什么可以帮您的？",
      criteria_summary: "承接企业官网设计与软件定制开发，项目预算至少 5 万元",
      questions_to_ask: "1. 您需要我们交付什么？\n2. 您的预算和上线时间是？",
      reject_rules: "预算低于5万元婉拒",
    });

    step = "send the initial inquiry";
    await page.goto(origin + "/?intake=" + encodeURIComponent(link.slug));
    const send = async (message, suffix) => {
      await item("public-intake-chat-input").fill(message);
      const turn = await interact(suffix, () => item("public-intake-send-btn").click());
      assert(turn.reply_message.body.trim());
      await page.getByText(turn.reply_message.body, { exact: true }).last().waitFor();
      return turn.intake_session_id;
    };
    const id = await send("您好，我是企业负责人，想委托你们开发官网和数据看板，已有原型。", "/sessions");
    step = "continue the inquiry";
    assert(id && await send("项目预算8万元，计划6周内上线。", "/messages") === id);
    step = "submit guest contact details";
    const open = item("public-intake-open-contact-btn");
    if (await open.isVisible()) await open.click();
    await item("public-intake-name-input").fill("张客户");
    await item("public-intake-contact-kind-email").click();
    await item("public-intake-contact-value-input").fill("qa@example.test");
    const submitted = await interact("/submit", () => item("public-intake-submit-btn").click());
    assert(submitted.submitted && submitted.intake_session_id === id && submitted.receipt_id);
    await item("public-intake-buyer-brief").waitFor();

    step = "draft and share the proposal";
    const total = 8_000_000;
    const draft = await owner("commercial/draft-proposal", {
      intake_session_id: id, quoted_total_minor: total, quoted_currency: "CNY", delivery_weeks: 6,
    });
    const room = await owner("workspace/tasks/" + draft.task_id + "/client-acceptance", { status: "active" });
    const token = encodeURIComponent(room.acceptance.token);
    step = "reload the receipt and open the proposal";
    await page.reload();
    const proposal = item("public-intake-open-acceptance-btn");
    assert(await proposal.getAttribute("href") === "/?accept=" + token);
    const initial = await interact("/public-acceptance/" + token, () => proposal.click(), "GET");
    assert.equal(initial.acceptance_state, "awaiting_client");
    assert.match(initial.current_content_sha256, /^[a-f0-9]{64}$/i);
    await item("public-acceptance-signer-name").fill("张客户");
    await item("public-acceptance-signer-contact").fill("qa@example.test");
    step = "sign the proposal";
    const signed = await interact("/decision", () => item("public-acceptance-submit-btn").click());
    assert.equal(signed.acceptance_state, "accepted_current");
    assert(signed.receipt.event_id && signed.receipt.receipt_code);
    assert.equal(signed.receipt.revision, initial.current_revision);
    assert.equal(signed.receipt.content_sha256, initial.current_content_sha256);
    assert.equal(signed.receipt.locked_total_minor, total);
    await item("public-acceptance-receipt-card").waitFor();

    step = "reopen the signed deal and verify milestones";
    const deal = await interact("/public-acceptance/" + token, () => page.goto(origin + "/?deal=" + token), "GET");
    assert.equal(deal.acceptance_state, "accepted_current");
    assert.equal(deal.latest_receipt.event_id, signed.receipt.event_id);
    assert.equal(deal.latest_receipt.content_sha256, initial.current_content_sha256);
    assert.equal(deal.effective_contract_total_minor, total);
    assert.equal(deal.quoted_currency, "CNY");
    assert.equal(deal.milestones.length, 3);
    assert.equal(deal.milestones.reduce((sum, m) => sum + m.amount_minor, 0), total);
    await item("public-acceptance-receipt-card").waitFor();
    assert((await item("public-acceptance-terms-summary").innerText()).includes("¥80,000"));
    assert.equal(await page.locator('[data-testid^="public-deal-milestone-"]').count(), 3);
  } catch (error) {
    // Playwright errors can contain a full URL with guest or signature tokens.
    const detail = error instanceof assert.AssertionError ? error.message : error.name;
    assert.fail("Could not " + step + " (" + detail + ")");
  } finally {
    await context.close();
  }
}
