"""Exercise the built site with isolated local accounts and a fresh database.

Requires Node 24, Chromium, Playwright and pnpm build. Nothing is sent to a
remote model or deployment. Optional BOTRANK_QA_IMAGES points to a private
directory for local screenshots of these synthetic accounts.
"""

import json
import os
from pathlib import Path
import re
import secrets
import select
import shutil
import subprocess
import tempfile

from playwright.sync_api import expect, sync_playwright
from postgres_web import test_storage

CLI = Path(__file__).resolve().parents[2] / "services/api/dist/cli.js"
PRIVATE = "内部记录不得上传"
TRADE = "采购500个保温杯，必须定制包装，正常情况下单价不能超过20元，如果10天以内可以交货，可以接受23元，最晚30天交货。"
OFFERS = [
    ("A", TRADE, "供应保温杯，22元，8天，支持定制", "义乌采购", "杭州工厂"),
    ("B", "杭州招聘工程师，要求负责过KV Cache优化，月薪20-30K，30天内到岗",
     "杭州求职工程师，我曾负责KV Cache优化，月薪25K，10天到岗", "招聘工程师", "求职工程师"),
    ("C", "杭州周六上午找网球搭子，3.5级，只打单打，水平差0.5以内",
     "杭州周六上午找网球搭子，4.0级，只打单打", "周末练球", "单打约球"),
    ("D", "杭州投资人，关注AI基础设施，天使轮，单笔可投50-200万元",
     "杭州AI基础设施，天使轮，融资100万元", "天使投资", "基础设施创业团队"),
    ("E", "委托翻译，价格不超过3元/次，延迟不超过300毫秒，负载不超过80%",
     "提供翻译服务，2元/次，延迟200毫秒，负载60%", "翻译委托", "翻译服务"),
]


def button(scope, name):
    return scope.get_by_role("button", name=name, exact=True)


def click(scope, name):
    button(scope, name).click()


def capture(page, name):
    expect(page.get_by_test_id("botrank-workspace")).to_be_visible()
    panes = page.locator(".br-home, .br-home .v55-scroll, .br-home .v55-sheet")
    overflow = panes.evaluate_all("""es=>es.filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+1)
                                  .map(e=>[e.className,e.clientWidth,e.scrollWidth])""")
    assert not overflow, (name, overflow)
    path = os.environ.get("BOTRANK_QA_IMAGES")
    if path:
        Path(path).mkdir(parents=True, exist_ok=True)
        page.screenshot(path=Path(path) / (name + ".png"), animations="disabled")


def enroll(browser, origin, user, width, errors, dark=False):
    page = browser.new_page(viewport={"width": width, "height": 854}, service_workers="block",
                            reduced_motion="reduce")
    page.set_default_timeout(8500)
    page.on("pageerror", lambda err: errors.append(str(err)))

    def keep_local(route):
        request = route.request
        if not request.url.startswith(origin + "/"):
            errors.append("unexpected network request")
            route.abort()
            return
        if request.post_data and PRIVATE in request.post_data:
            errors.append("raw notes left the browser")
            route.abort()
            return
        route.continue_()

    page.route("**/*", keep_local)
    page.goto(origin)
    click(page, "注册新账号")
    page.get_by_test_id("register-handle-input").fill(user)
    page.get_by_test_id("register-name-input").fill(user)
    page.get_by_test_id("register-password-input").fill(secrets.token_hex(16))
    page.get_by_test_id("register-submit-btn").click()
    page.get_by_test_id("open-botrank").wait_for()
    if page.get_by_test_id("first-run-skip-btn").is_visible():
        page.get_by_test_id("first-run-skip-btn").click()
    if dark:
        page.get_by_test_id("rail-settings-btn").click()
        page.get_by_test_id("theme-toggle").click()
        page.keyboard.press("Escape")
        expect(page.locator("html")).to_have_attribute("data-theme", "night")
    if page.get_by_test_id("toast-close-btn").is_visible():
        page.get_by_test_id("toast-close-btn").click()
    page.get_by_test_id("open-botrank").click()
    expect(page.get_by_label("匹配需求", exact=True)).to_be_visible()
    return page


def extract(page, raw, profile=False):
    page.get_by_label("匹配需求", exact=True).fill(raw)
    if profile:
        page.get_by_text("附上工作经历", exact=False).first.click()
        page.get_by_label("工作记录（仅本机）").fill(
            PRIVATE + "。我负责 KV Cache 优化，使用 CUDA，延迟降低20%。")
        click(page, "在本机提取")
        page.get_by_role("button").filter(has_text="KV Cache · 本人负责").click()
        page.get_by_label("实际负责内容").fill("优化 KV Cache 访问路径")
        page.get_by_role("checkbox", name="允许将以上经历", exact=False).check()
    click(page, "整理匹配条件")
    draft = page.get_by_test_id("rank-preview")
    expect(draft).to_be_visible()
    expect(draft.locator("input[type=checkbox]:checked")).to_have_count(0)
    return draft


def publish(page, raw, alias, summary, profile=False, update=False, quote=False):
    draft = extract(page, raw, profile)
    draft.get_by_label("展示昵称").fill(alias)
    draft.get_by_label("公开简介").fill(summary)
    if quote:
        for label in ["单价", "计价单位", "币种", "交期"]:
            draft.get_by_role("checkbox", name=re.compile("^" + label)).check()
    click(draft, "确认替换并匹配" if update else "确认发布并匹配")
    expect(draft).not_to_be_visible()
    expect(page.get_by_test_id("rank-active")).to_contain_text(summary)


def refresh(page):
    with page.expect_response(lambda res: res.url.endswith("/v1/platform/botrank")
                              and res.request.post_data_json["kind"] == "list") as response:
        click(page, "刷新智能匹配")
    assert response.value.ok, response.value.status
    expect(button(page, "刷新智能匹配")).to_be_enabled()
    return response.value.json()


def withdraw(page):
    click(page, "撤回分享")
    click(page.get_by_role("dialog"), "确认撤回")
    expect(page.get_by_label("匹配需求", exact=True)).to_be_visible()


def sign_offer(buyer, seller, scope, buyer_alias="青禾", seller_alias="松石", require_sample=False):
    click(buyer, "发起协商")
    click(buyer, "确认发起协商")
    room = buyer.get_by_role("dialog", name=f"与「{seller_alias}」协商")
    room.get_by_label("合作内容", exact=True).fill(scope)
    room.get_by_label("单价", exact=True).fill("22")
    room.get_by_label("数量", exact=True).fill("500")
    room.get_by_label("计价单位", exact=True).fill("件")
    room.get_by_label("交期（天）", exact=True).fill("8")
    room.get_by_label("处理方式").select_option(value="formal")
    click(room, "核对方案")
    click(buyer, "发送正式方案")
    if require_sample:
        expect(room).to_contain_text("本圈要求先寄样")
        expect(button(room, "选择此方案")).to_be_disabled()
        refresh(seller)
        click(seller, "查看协商")
        click(seller, "查看寄样记录")
        click(seller, "记录寄出样品")
        click(seller, "确认已寄出")
        expect(button(seller, "选择此方案")).to_be_disabled()
        click(room, "查看寄样记录")
        click(room, "记录收到样品")
        click(buyer, "确认已收到")
    click(room, "选择此方案")
    click(buyer, "确认此方案")
    expect(room).to_contain_text("我已确认")
    capture(buyer, "A-awaiting-second-signature")
    if require_sample:
        click(seller, "关闭")
        expect(button(seller, "刷新智能匹配")).to_be_enabled()
    refresh(seller)
    click(seller, "查看协商")
    if require_sample:
        click(seller, "查看寄样记录")
    click(seller, "选择此方案")
    click(seller, "确认此方案")
    seller_room = seller.get_by_role("dialog", name=f"与「{buyer_alias}」协商")
    expect(seller_room).to_contain_text("双方已确认")
    return room, seller_room


def negotiate(buyer, seller):
    room, seller_room = sign_offer(buyer, seller, "500个保温杯，定制包装，8天内交货")
    click(room, "刷新协商")
    expect(room).to_contain_text("双方已确认")
    for dialog in (room, seller_room):
        click(dialog, "查看寄样记录")
        expect(dialog).to_contain_text("尚未记录寄样")
        expect(dialog).to_contain_text("平台未核验物流")
    expect(button(room, "记录寄出样品")).to_have_count(0)
    expect(button(room, "记录收到样品")).to_have_count(0)
    click(seller_room, "记录寄出样品")
    click(seller, "确认已寄出")
    expect(seller_room).to_contain_text("供方已发出样品")
    expect(button(seller_room, "记录收到样品")).to_have_count(0)
    click(room, "刷新寄样记录")
    click(room, "记录收到样品")
    click(buyer, "确认已收到")
    expect(room).to_contain_text("需方已确认收到样品")
    expect(button(room, "验收合作")).to_be_visible()
    capture(buyer, "A-sample")
    click(seller_room, "刷新寄样记录")
    expect(seller_room).to_contain_text("需方已确认收到样品")
    print("PASS supplier dispatch and buyer sample receipt separate from delivery", flush=True)
    click(seller_room, "验收合作")
    click(seller, "确认实际履约")
    expect(seller_room).to_contain_text("我已验收")
    click(room, "刷新协商")
    expect(room).to_contain_text("对方已验收")
    click(room, "验收合作")
    click(buyer, "确认实际履约")
    expect(room).to_contain_text("双方已验收")
    click(seller_room, "刷新协商")
    expect(seller_room).to_contain_text("双方已验收")
    click(seller_room, "刷新寄样记录")
    expect(button(seller_room, "刷新寄样记录")).to_be_enabled()
    expect(seller_room.get_by_role("alert")).to_have_count(0)
    expect(seller_room).to_contain_text("需方已确认收到样品")
    expect(button(seller_room, "记录寄出样品")).to_have_count(0)
    capture(seller, "A-completed")
    for page in (buyer, seller):
        click(page, "关闭")
        expect(button(page, "刷新智能匹配")).to_be_enabled()


def delegated_trial(buyer, seller):
    click(buyer, "发起协商")
    click(buyer, "确认发起协商")
    room = buyer.get_by_role("dialog", name="与「松石」协商")
    expect(room).to_be_visible()
    expect(button(room, "查看寄样记录")).to_have_count(0)
    room.get_by_text("我的协商限制与容量", exact=False).click()
    room.get_by_label("助手费用上限").fill("2.87")
    room.get_by_label("资源名称").fill("私人翻译排期")
    room.get_by_label("可用容量").fill("2")
    click(room, "更新限制")
    click(buyer, "保存私有限制")
    expect(buyer.get_by_role("dialog", name="核对协商操作")).not_to_be_visible()
    click(room, "增加备选方案")
    for i, scope in enumerate(["翻译英文文档", "中英文互译及校对"]):
        fieldset = room.get_by_role("group", name=f"方案 {i + 1}")
        fieldset.get_by_label("合作内容").fill(scope)
        fieldset.get_by_text("质量、付款和服务", exact=True).click()
        fieldset.get_by_label("助手费用（同一币种）").fill("2" if i == 0 else "2.50")
    room.get_by_label("处理方式").select_option("authorize")
    click(room, "核对方案")
    click(buyer, "授权以下试报方案")
    click(room, "请助手试报")
    click(buyer.get_by_role("dialog", name="核对协商操作"), "请助手试报")
    expect(room).to_contain_text("我的助手 · 第 1 轮试探方案")
    refresh(seller)
    with seller.expect_response(lambda res: res.url.endswith("/v1/platform/botrank")
                                and res.request.post_data_json["kind"] == "negotiate") as response:
        click(seller, "查看协商")
    result = response.value.json()["negotiation"]
    assert "私人翻译排期" not in str(result) and not result.get("myPolicy")
    assert len(result["rounds"]) == 1 and len(result["rounds"][0]["proposals"]) == 1
    peer = seller.get_by_role("dialog", name="与「青禾」协商")
    expect(peer).to_contain_text("对方的助手 · 第 1 轮试探方案")
    expect(button(peer, "选择此方案")).to_have_count(0)
    click(room, "由我接管")
    click(buyer.get_by_role("dialog", name="核对协商操作"), "由我接管")
    expect(button(room, "请助手试报")).to_have_count(0)
    click(room, "终止协商")
    click(buyer.get_by_role("dialog", name="核对协商操作"), "终止协商")
    expect(room).to_contain_text("已终止")
    click(peer, "刷新协商")
    expect(peer).to_contain_text("已终止")
    for page in (buyer, seller):
        click(page, "关闭")
        expect(button(page, "刷新智能匹配")).to_be_enabled()
    print("PASS private policy and two authorized alternatives, single trial, takeover and stop", flush=True)


def missing_info(buyer, seller):
    publish(buyer, TRADE, "青禾", "义乌采购")
    publish(seller, "供应保温杯，22元，25天，支持定制", "松石", "交期较长")
    assert not refresh(buyer)["cards"]
    expect(seller.get_by_test_id("rank-candidate")).to_have_count(0)
    withdraw(seller)
    publish(seller, "供应保温杯，22元，8天", "松石", "杭州供货")
    refresh(buyer)
    card = buyer.get_by_test_id("rank-candidate")
    expect(card).to_have_attribute("data-state", "UNKNOWN")
    expect(card).to_contain_text("定制包装")
    expect(button(card, "发起协商")).to_have_count(0)
    click(card, "请对方补充")
    click(buyer, "确认追问")
    expect(buyer.get_by_role("dialog")).not_to_be_visible()
    refresh(seller)
    expect(seller.get_by_test_id("rank-candidate")).to_contain_text("对方希望你补充")
    click(seller, "补充我的条件")
    publish(seller, "支持定制包装", "松石", "杭州供货", update=True)
    refresh(buyer)
    expect(card).to_have_attribute("data-state", "SATISFIED")
    for page in (buyer, seller):
        withdraw(page)
    print("PASS trade violation rejected, pending bidirectional clarification, resubmission", flush=True)


def compare(buyer, fast, economical):
    publish(buyer, TRADE, "青禾", "义乌采购")
    publish(fast, "供应保温杯，22元/件，8天，支持定制", "松石", "快速交货", quote=True)
    publish(economical, "供应保温杯，19元/件，25天，支持定制", "白鹭", "经济实惠", quote=True)
    capture(economical, "A-narrow-night")
    results = refresh(buyer)
    assert len(results["cards"]) == 2, results["cards"]
    expect(buyer.get_by_text(re.compile("1500.00 CNY"))).to_be_visible()
    expect(buyer.get_by_text(re.compile("17 天交付"))).to_be_visible()
    buyer.get_by_label("比较侧重").select_option("cost")
    expect(buyer.get_by_text("提前 17 天交付", exact=True)).to_be_visible()
    capture(buyer, "A-comparison")
    click(buyer, "安排多个名额")
    room = buyer.get_by_role("dialog")
    click(room, "生成建议")
    expect(room).to_contain_text("建议安排 2 人")
    room.get_by_label("需要的人数").fill("1")
    click(room, "生成建议")
    expect(room).to_contain_text("建议安排 1 人")
    click(room, "关闭")
    assert all(not c.get("negotiationId") for c in refresh(buyer)["cards"])
    print("PASS three accounts, published quotes, cost vs time, advisory capacity without commitment", flush=True)


def exchange(buyer, seller):
    click(buyer, "交换介绍信")
    click(buyer, "获取我的公开接收码")
    audience = buyer.get_by_label("我的接收码", exact=True).input_value()
    click(buyer, "关闭")
    for mode, label, notice in [
            ("export", "介绍信", "仅本人可见，外部条件尚待确认。"),
            ("revokeExport", "撤销信", "介绍信已撤销。")]:
        click(seller, "交换介绍信")
        seller.get_by_role("dialog").get_by_label("操作").select_option(mode)
        seller.get_by_label("接收方接收码").fill(audience)
        click(seller, ("授权生成" if mode == "export" else "生成") + label)
        letter = seller.get_by_label(label, exact=True).input_value()
        issuer = seller.get_by_label("我的接收码", exact=True).input_value()
        click(seller, "关闭")
        click(buyer, "交换介绍信")
        buyer.get_by_label("发送方接收码").fill(issuer)
        buyer.get_by_label("收到的信件").fill(letter)
        click(buyer, "确认导入")
        expect(buyer.get_by_role("dialog")).to_contain_text(notice)
        click(buyer, "关闭")
        expect(button(buyer, "刷新智能匹配")).to_be_enabled()
        external = buyer.get_by_test_id("rank-candidate").filter(has_text="外部介绍")
        expect(external).to_have_count(1 if mode == "export" else 0)
        if mode == "export":
            expect(external).to_have_attribute("data-state", "UNKNOWN")
            expect(button(external, "发起协商")).to_have_count(0)
    print("PASS signed introduction and withdrawal between two accounts, no implicit consent", flush=True)


def private_circle(buyer, seller, outsider):
    name = "跨城保温杯供需圈"
    click(seller, "合作机会")
    seller.get_by_test_id("open-circle-hub").click()
    seller.get_by_test_id("hub-new-circle").click()
    editor = seller.get_by_role("dialog")
    editor.get_by_label("圈子名称").fill(name)
    editor.get_by_label("行业与主题标签").fill("外贸、保温杯")
    click(editor, "商业供需")
    editor.get_by_text("圈内智能匹配设置", exact=True).click()
    editor.get_by_label("允许成员自行签发或导入外部介绍信").uncheck()
    editor.get_by_label("贸易合作正式确认前，双方须核对寄样与收样").check()
    click(editor, "确认创建")
    expect(seller.get_by_role("heading", name=name)).to_be_visible()
    click(buyer, "合作机会")
    buyer.get_by_test_id("open-circle-hub").click()
    click(buyer, "查看圈子 " + name)
    expect(buyer.get_by_test_id("open-botrank")).to_have_count(0)
    click(buyer, "加入圈子")
    click(buyer.get_by_role("dialog"), "加入圈子")
    for page in (seller, buyer):
        page.get_by_test_id("open-botrank").click()
        expect(page.get_by_label("匹配需求", exact=True)).to_be_visible()
        expect(page.get_by_test_id("botrank-workspace")).to_contain_text("仅「" + name + "」成员")
    representation = "代表本圈组织提供服务"
    expect(buyer.get_by_label(representation)).to_have_count(0)
    publish(buyer, TRADE, "圈内买家", "上海采购保温杯")
    assert not refresh(buyer)["cards"], "Member-wide quotes leaked into a new circle"
    checkbox = seller.get_by_label(representation)
    expect(checkbox).not_to_be_checked()
    checkbox.check()
    domain = seller.get_by_label("组织服务类型")
    expect(domain.locator("option[value='agent']")).to_have_count(0)
    domain.select_option("trade")
    with seller.expect_response(lambda res: res.url.endswith("/v1/platform/botrank")
                                and res.request.post_data_json["kind"] == "preview") as preview:
        draft = extract(seller, "供应保温杯，22元/件，8天，支持定制")
    payload = preview.value.request.post_data_json
    assert payload["organization"] and payload["role"] == "supply"
    assert "agentId" not in payload and "capability" not in payload
    expect(draft).to_contain_text("代表组织 · " + name)
    expect(draft).to_contain_text("未核验法人资格")
    draft.get_by_label("展示昵称").fill("圈内卖家")
    draft.get_by_label("公开简介").fill("杭州供应保温杯")
    click(draft, "确认发布并匹配")
    expect(seller.get_by_test_id("rank-active")).to_contain_text("代表组织 · " + name)
    click(seller, "撤销介绍信")
    revoke = seller.get_by_role("dialog", name="撤销介绍信")
    expect(button(revoke, "获取我的公开接收码")).to_have_count(0)
    expect(revoke.locator("option[value='export']")).to_have_count(0)
    revoke.get_by_label("操作").select_option("revokeExport")
    expect(button(revoke, "生成撤销信")).to_be_visible()
    click(revoke, "关闭")
    buyer_view, seller_view = refresh(buyer), refresh(seller)
    assert buyer_view["circleId"] == seller_view["circleId"] and buyer_view["circleId"]
    assert [c["alias"] for c in buyer_view["cards"]] == ["圈内卖家"]
    assert buyer_view["cards"][0]["organizationName"] == name
    expect(buyer.get_by_test_id("rank-candidate")).to_contain_text("未核验法人资格")
    assert [c["alias"] for c in seller_view["cards"]] == ["圈内买家"]
    assert all("圈内" not in c["alias"] for c in refresh(outsider)["cards"])
    card = buyer.get_by_test_id("rank-candidate")
    expect(card).to_have_attribute("data-state", "SATISFIED")
    card.get_by_text("推荐反馈", exact=True).click()
    click(card, "希望继续协商")
    expect(card).to_contain_text("已记录「希望继续协商」")
    capture(buyer, "circle-match")
    scope = "500个保温杯，定制包装，8天内交付"
    sign_offer(buyer, seller, scope, "圈内买家", "圈内卖家", require_sample=True)
    print("PASS opt-in founder attribution, revocation-only exchange and mandatory sampling", flush=True)
    for page in (buyer, seller):
        click(page, "关闭")
        expect(button(page, "刷新智能匹配")).to_be_enabled()
    click(buyer, "圈内动态")
    click(buyer, "退出圈子")
    click(buyer.get_by_role("dialog"), "退出圈子")
    expect(button(buyer, "加入圈子")).to_be_visible()
    expect(buyer.get_by_test_id("open-botrank")).to_have_count(0)
    assert not refresh(seller)["cards"], "Departed member still recommended"
    print("PASS circle admission, separate member scopes, feedback, membership withdrawal", flush=True)
    # The agreement is still available to both signers after a member leaves.
    for page in (buyer, seller):
        if page is seller:
            click(page, "圈内动态")
        click(page, "返回圈子列表")
        click(page, "返回")
        page.get_by_test_id("open-botrank").click()
        click(page, "已确认的协议")
        page.get_by_role("dialog").get_by_text(scope, exact=True).click()
        click(page, "验收合作")
        click(page, "确认实际履约")
        expect(page.get_by_role("dialog", name="协议与履约")).to_contain_text("已记录本次验收")
    click(buyer, "刷新协议")
    detail = buyer.get_by_role("dialog", name="协议与履约")
    expect(detail).to_contain_text("双方已验收")
    detail.get_by_text("为对方出具合作证明", exact=True).click()
    detail.get_by_label("对方的能力").select_option(label="项目交付")
    detail.get_by_label("对方的实际分工").select_option("team")
    click(detail, "核对合作证明")
    click(buyer, "确认出具")
    expect(detail).to_contain_text("已为对方出具合作证明")
    capture(buyer, "after-leave")
    click(seller, "关闭")
    click(seller, "新需求")
    seller.get_by_text("附上工作经历", exact=False).first.click()
    click(seller, "查看收到的合作证明")
    seller.get_by_role("button").filter(has_text="项目交付 · 团队完成").click()
    expect(seller.get_by_text("合作方出具，已核对履约记录", exact=False)).to_be_visible()
    expect(seller.get_by_label("实际分工")).to_have_count(0)
    seller.get_by_role("checkbox", name="允许将以上经历", exact=False).check()
    publish(seller, "供应保温杯，19元/件，10天，支持定制", "春江", "团队参与的订单")
    click(detail, "撤销合作证明")
    click(buyer, "确认撤销证明")
    expect(detail).to_contain_text("合作证明已撤销")
    click(detail, "关闭")
    seller.reload()
    seller.get_by_test_id("open-botrank").click()
    expect(seller.get_by_test_id("rank-active")).to_be_visible()
    active = refresh(seller)
    assert all(item["alias"] != "春江" for item in active["intents"])
    print("PASS accept after leaving, issue credential, select for another listing, revoke it", flush=True)


def journeys(browser, origin):
    errors = []
    left = enroll(browser, origin, "rank_first", 390, errors)
    right = enroll(browser, origin, "rank_other", 1366, errors)
    third = enroll(browser, origin, "rank_third", 320, errors, dark=True)
    try:
        capture(left, "blank")
        expect(left.get_by_label("代表本圈组织提供服务")).to_have_count(0)
        for case, a, b, own, peer in OFFERS:
            publish(left, a, "青禾", own)
            publish(right, b, "松石", peer, profile=case == "B")
            results = refresh(left)
            assert len(results["cards"]) == 1, (case, results["cards"])
            assert b not in str(results) and PRIVATE not in str(results) and "rank_other" not in str(results)
            for page, summary in ((left, peer), (right, own)):
                card = page.get_by_test_id("rank-candidate")
                expect(card).to_have_count(1)
                expect(card).to_have_attribute("data-state", "SATISFIED")
                expect(card).to_contain_text(summary)
            card = left.get_by_test_id("rank-candidate")
            card.locator("summary").first.click()
            if case == "B":
                expect(card).to_contain_text("优化 KV Cache 访问路径")
                expect(card).to_contain_text("平台未核验")
            card.get_by_text("推荐反馈", exact=True).click()
            click(card, "很有用")
            expect(card).to_contain_text("已记录「很有用」")
            capture(left, case + "-mobile-feedback")
            click(card, "查看本次推荐记录")
            expect(card.get_by_label("本次推荐记录")).to_contain_text("本人反馈 · 很有用")
            if case == "A":
                negotiate(left, right)
            elif case == "E":
                delegated_trial(left, right)
            for page in (left, right):
                withdraw(page)
            print("PASS", case, "two-account matching and explicit feedback", flush=True)
        missing_info(left, right)
        compare(left, right, third)
        exchange(left, third)
        private_circle(left, right, third)
        assert not errors, errors
    except Exception:
        for page, label in ((left, "first"), (right, "other"), (third, "third")):
            print(label, page.locator("main").inner_text()[-720:], flush=True)
            if page.get_by_test_id("botrank-workspace").count():
                capture(page, "error-" + label)
        raise
    finally:
        left.close()
        right.close()
        third.close()


def run(home, storage):
    env = dict(PATH=os.environ["PATH"], HOME=home, NODE_ENV="production", PORT="0", HOST="127.0.0.1",
               BOTCAMP_PLATFORM_DB_PATH=str(Path(home) / "local.sqlite"), BOTCAMP_DISABLE_DEMO_SEED="true")
    if storage:
        env.pop("BOTCAMP_PLATFORM_DB_PATH")
        env.update(storage)
    proc = subprocess.Popen(["node", str(CLI)], cwd=home, env=env, stdout=subprocess.PIPE, text=True)
    try:
        if not select.select([proc.stdout], [], [], 20)[0]:
            raise TimeoutError("Local API failed to start")
        origin = json.loads(proc.stdout.readline())["url"]
        assert origin.startswith("http://127.0.0.1:")
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=shutil.which("chromium"))
            try:
                journeys(browser, origin)
            finally:
                browser.close()
    finally:
        proc.terminate()
        proc.wait(timeout=15)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="botrank-web-") as root:
        with test_storage(root) as storage:
            run(root, storage)
