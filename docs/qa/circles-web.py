"""Two synthetic accounts on an isolated, loopback-only BotCamp build. Requires Chromium and Playwright."""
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


def click(page, label):
    page.get_by_role("button", name=label, exact=True).click()


def confirm(page, label):
    click(page.get_by_role("dialog"), label)


def enroll(browser, origin, handle, width):
    page = browser.new_page(viewport={"width": width, "height": 860}, service_workers="block")
    page.set_default_timeout(6500)
    page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(origin + "/") else r.abort())
    page.goto(origin)
    click(page, "注册新账号")
    page.get_by_test_id("register-handle-input").fill(handle)
    page.get_by_test_id("register-name-input").fill(handle)
    page.get_by_test_id("register-password-input").fill(secrets.token_hex(16))
    page.get_by_test_id("register-submit-btn").click()
    expect(page.get_by_test_id("register-modal")).not_to_be_visible()
    page.get_by_test_id("open-circle-hub").wait_for()
    if page.get_by_test_id("first-run-onboarding-modal").is_visible():
        click(page, "跳过")
    page.get_by_test_id("open-circle-hub").click()
    page.get_by_test_id("hub-new-circle").wait_for()
    return page


def publish(page, text):
    page.locator(".ch-lead button").click()
    page.get_by_text("让守圈助手整理草稿", exact=False).click()
    page.get_by_label("一句话说说你的想法").fill(text)
    click(page, "整理成草稿")
    click(page, "用此草稿替换下方内容")
    expect(page.get_by_label("活动", exact=True)).to_have_value("网球")
    expect(page.get_by_label("时间", exact=True)).to_have_value("周六下午")
    click(page, "预览帖子")
    confirm(page, "确认发布")
    expect(page.get_by_role("dialog")).not_to_be_visible()
    expect(page.get_by_test_id("hub-listing").filter(has_text=text)).to_have_count(1)


def capture(page, name):
    if os.getenv("CIRCLE_QA_IMAGES"):
        page.screenshot(path=str(Path(os.environ["CIRCLE_QA_IMAGES"]) / (name + ".png")))
    box = page.get_by_test_id("circle-hub")
    assert box.evaluate("(e)=>e.scrollWidth<=e.clientWidth+1")


def trade_post(page, kind, city, title, quantity_field, quantity):
    page.locator(".ch-lead button").click()
    editor = page.get_by_role("dialog")
    click(editor, kind)
    editor.get_by_label("标题", exact=True).fill(title)
    editor.get_by_label("内容", exact=True).fill("产品为 500 毫升不锈钢保温杯，北美市场，支持定制包装。")
    editor.get_by_label("本次活动或业务所在城市").fill(city)
    editor.get_by_label("品类", exact=True).fill("保温杯")
    editor.get_by_label("目标市场").fill("北美")
    editor.get_by_label(quantity_field).fill(quantity)
    click(editor, "预览帖子")
    expect(editor).to_contain_text(kind + " " + city)
    expect(editor).to_contain_text(quantity)
    confirm(page, "确认发布")
    expect(editor).not_to_be_visible()
    expect(page.get_by_test_id("hub-listing").filter(has_text=title)).to_have_count(1)


def trade_match(page, other_title, other_city):
    nav = page.get_by_role("navigation", name="圈内栏目")
    nav.get_by_role("button", name=re.compile("^推荐")).click()
    listing = page.get_by_test_id("hub-listing")
    expect(listing).to_have_count(1)
    expect(listing.get_by_role("heading", name=other_title, exact=True)).to_be_visible()
    expect(listing).to_contain_text(other_city)
    for reason in ("供需互补", "品类相符", "达到起订量", "目标市场相符"):
        expect(listing).to_contain_text(reason)
    for unrelated in ("同城", "同圈约伴", "网球", "tennis_guest", "tennis_owner"):
        expect(listing).not_to_contain_text(unrelated)


def switch_circle(page, name, count):
    switcher = page.get_by_label("切换圈子", exact=True)
    option = switcher.locator("option").filter(has_text=re.compile("^" + re.escape(name) + " · #"))
    expect(option).to_have_count(1)
    suffix = f" · {count} 条推荐" if count else ""
    expect(option).to_have_text(re.compile("^" + re.escape(name) + " · #[0-9a-f]{6}" + suffix + "$"))
    switcher.select_option(value=option.get_attribute("value"))


def trade_journey(host, guest, tennis):
    name = "北美保温杯外贸圈"
    offer = "杭州工厂供应保温杯"
    order = "上海采购保温杯"
    click(host, "返回圈子列表")
    host.get_by_test_id("hub-new-circle").click()
    editor = host.get_by_role("dialog")
    editor.get_by_label("圈子名称").fill(name)
    editor.get_by_label("行业与主题标签").fill("外贸、家居用品")
    click(editor, "商业供需")
    expect(editor.get_by_role("button", name="不限地区")).to_have_attribute("aria-pressed", "true")
    expect(editor.get_by_label("城市", exact=True)).to_have_count(0)
    click(editor, "申请审核")
    click(editor, "确认创建")
    expect(host.get_by_role("heading", name=name)).to_be_visible()
    expect(host.get_by_test_id("hub-listing")).to_have_count(0)
    trade_post(host, "供应", "杭州", offer, "起订量", "500件")

    click(guest, "返回圈子列表")
    code = host.get_by_label("切换圈子", exact=True).input_value()[-6:]
    guest.get_by_label("搜索圈子", exact=True).fill("外贸 #" + code)
    expect(guest.get_by_role("button", name="查看圈子 " + tennis)).to_have_count(0)
    click(guest, "查看圈子 " + name)
    expect(guest.get_by_test_id("hub-listing")).to_have_count(0)
    click(guest, "申请加入")
    confirm(guest, "申请加入")
    expect(guest.get_by_role("button", name="撤回申请")).to_be_visible()
    expect(guest.get_by_test_id("circle-hub")).not_to_contain_text(offer)
    expect(guest.get_by_role("navigation", name="圈内栏目")).not_to_be_visible()
    capture(guest, "mobile-trade-request")
    click(host, "刷新圈子")
    host.get_by_role("navigation", name="圈内栏目").get_by_role("button", name=re.compile("^管理")).click()
    expect(host.get_by_test_id("circle-hub")).to_contain_text("@tennis_guest 申请加入")
    click(host, "通过申请")
    confirm(host, "通过申请")
    expect(host.get_by_role("dialog")).not_to_be_visible()
    click(guest, "刷新圈子")
    expect(guest.get_by_test_id("hub-listing")).to_contain_text(offer)
    print("PASS trade circle, no geographic restriction, pending member isolation and owner approval")

    trade_post(guest, "需求", "上海", order, "数量", "3000件")
    expect(guest.get_by_test_id("hub-listing")).to_have_count(2)
    trade_match(guest, offer, "杭州")
    guest.get_by_test_id("hub-listing").evaluate("(e) => e.scrollIntoView({block:'center', behavior:'instant'})")
    capture(guest, "mobile-trade-match")
    click(host, "刷新圈子")
    trade_match(host, order, "上海")
    capture(host, "desktop-trade-match")
    print("PASS two-way trade, Hangzhou supply and Shanghai demand, explicit quantity and MOQ")

    switch_circle(host, tennis, 0)
    expect(host.get_by_role("heading", name=tennis)).to_be_visible()
    expect(host.get_by_test_id("hub-listing")).to_have_count(1)
    expect(host.get_by_test_id("hub-listing")).to_contain_text("水平3.0")
    expect(host.get_by_test_id("hub-listing")).not_to_contain_text("保温杯")
    host.get_by_role("navigation", name="圈内栏目").get_by_role("button", name=re.compile("^推荐")).click()
    expect(host.get_by_test_id("hub-listing")).to_have_count(0)
    switch_circle(host, name, 1)
    expect(host.get_by_role("heading", name=name)).to_be_visible()
    expect(host.get_by_test_id("hub-listing")).to_have_count(2)
    trade_match(host, order, "上海")
    for page in (host, guest):
        page.get_by_role("navigation", name="圈内栏目").get_by_role("button", name=re.compile("^联系")).click()
        expect(page.get_by_test_id("circle-hub")).to_contain_text("还没有联系请求。")
    print("PASS switching circles separates listings, recommendations and previously accepted contacts")


def dating_post(page, text, age, preferred):
    page.locator(".ch-lead button").click()
    editor = page.get_by_role("dialog")
    editor.get_by_text("让守圈助手整理草稿", exact=False).click()
    editor.get_by_label("一句话说说你的想法").fill(text)
    click(editor, "整理成草稿")
    click(editor, "用此草稿替换下方内容")
    expect(editor.get_by_role("button", name="找搭子", exact=True)).to_have_attribute("aria-pressed", "true")
    expect(editor.get_by_label("本次活动或业务所在城市")).to_have_value(re.compile("^杭州市?$"))
    for label, value in (("交往目标", "长期交往"), ("本人年龄", age), ("期望年龄", preferred)):
        expect(editor.get_by_label(label, exact=True)).to_have_value(value)
    click(editor, "预览帖子")
    expect(editor).to_contain_text("找搭子 杭州")
    confirm(page, "确认发布")
    expect(editor).not_to_be_visible()
    expect(page.get_by_test_id("hub-listing").filter(has_text=text)).to_have_count(1)


def dating_journey(host, guest):
    name = "杭州相亲交友圈"
    original = "杭州相亲，我今年30岁，希望对方28-32岁，交往目标：长期交往"
    one_way = "杭州相亲，本人31岁，希望对方33-38岁，交往目标：长期交往"
    mutual = "杭州找相亲对象，我29岁，想找29-35岁，交往目标：长期交往"
    click(host, "返回圈子列表")
    host.get_by_test_id("hub-new-circle").click()
    editor = host.get_by_role("dialog")
    editor.get_by_label("圈子名称").fill(name)
    editor.get_by_label("匹配预设", exact=True).select_option("相亲交友")
    expect(editor.get_by_role("button", name="限定地区", exact=True)).to_have_attribute("aria-pressed", "true")
    expect(editor.get_by_label("行业与主题标签")).to_have_value("相亲交友")
    for field in ("本人年龄", "期望年龄"):
        expect(editor.get_by_label(field + "必填")).to_be_checked()
    editor.get_by_label("城市", exact=True).fill("杭州")
    click(editor, "确认创建")
    expect(host.get_by_role("heading", name=name)).to_be_visible()
    dating_post(host, original, "30岁", "28-32岁")

    click(guest, "返回圈子列表")
    click(guest, "查看圈子 " + name)
    click(guest, "加入圈子")
    confirm(guest, "加入圈子")
    expect(guest.get_by_test_id("hub-listing")).to_contain_text(original)
    dating_post(guest, one_way, "31岁", "33-38岁")
    click(host, "刷新圈子")
    for page in (host, guest):
        listings = page.get_by_test_id("hub-listing")
        expect(listings).to_have_count(2)
        nav = page.get_by_role("navigation", name="圈内栏目")
        nav.get_by_role("button", name=re.compile("^推荐")).click()
        expect(page.get_by_test_id("circle-hub")).to_contain_text("还没有相匹配的帖子。")
        expect(listings).to_have_count(0)
        click(nav, "圈内动态")
    print("PASS Hangzhou dating preset, assisted drafts and no recommendation for one-sided age preferences")

    dating_post(guest, mutual, "29岁", "29-35岁")
    click(host, "刷新圈子")
    for page, other, screen in ((host, mutual, "desktop"), (guest, original, "mobile")):
        listings = page.get_by_test_id("hub-listing")
        expect(listings).to_have_count(3)
        nav = page.get_by_role("navigation", name="圈内栏目")
        nav.get_by_role("button", name=re.compile("^推荐")).click()
        expect(listings).to_have_count(1)
        expect(listings).to_contain_text(other)
        expect(listings).not_to_contain_text(one_way)
        reason = listings.locator(".v55-quote")
        expect(reason).to_contain_text("本人年龄与期望年龄双向相符")
        listings.evaluate("(e) => e.scrollIntoView({block:'center', behavior:'instant'})")
        capture(page, screen + "-dating-match")
    print("PASS only the mutually compatible pair is recommended to both accounts with age reasoning")


def run(root, storage):
    env = dict(HOME=str(root), PATH=os.environ["PATH"], NODE_ENV="production", HOST="127.0.0.1",
               PORT="0", BOTCAMP_PLATFORM_DB_PATH=str(root / "test.sqlite"),
               BOTCAMP_DISABLE_DEMO_SEED="true")
    if storage:
        env.pop("BOTCAMP_PLATFORM_DB_PATH")
        env.update(storage)
    proc = subprocess.Popen(["node", str(CLI)], env=env, cwd=root, stdout=subprocess.PIPE, text=True)
    try:
        if not select.select([proc.stdout], [], [], 20)[0]:
            raise TimeoutError("Test gateway startup")
        origin = json.loads(proc.stdout.readline())["url"]
        assert origin.startswith("http://127.0.0.1:")
        with sync_playwright() as engine:
            browser = engine.chromium.launch(executable_path=shutil.which("chromium"))
            try:
                host = enroll(browser, origin, "tennis_owner", 1360)
                name = "杭州周末网球圈"
                host.get_by_test_id("hub-new-circle").click()
                host.get_by_label("圈子名称").fill(name)
                host.get_by_label("城市", exact=True).fill("杭州")
                host.get_by_label("行业与主题标签").fill("网球、双打")
                click(host, "确认创建")
                expect(host.get_by_role("heading", name=name)).to_be_visible()
                publish(host, "杭州周六下午找网球搭子，水平3.0")
                print("PASS create, draft, review, publish")
                guest = enroll(browser, origin, "tennis_guest", 390)
                capture(guest, "mobile-directory")
                click(guest, "查看圈子 " + name)
                expect(guest.get_by_test_id("hub-listing")).to_have_count(0)
                click(guest, "加入圈子")
                confirm(guest, "加入圈子")
                expect(guest.get_by_test_id("hub-listing")).to_have_count(1)
                publish(guest, "杭州周六下午找网球搭子，水平3.5")
                guest.get_by_role("navigation", name="圈内栏目").get_by_role("button", name=re.compile("^推荐")).click()
                expect(guest.get_by_test_id("hub-listing")).to_have_count(1)
                expect(guest.get_by_test_id("hub-listing")).to_contain_text("同圈约伴")
                capture(guest, "mobile-match")
                click(guest, "请求联系")
                confirm(guest, "请求联系")
                expect(guest.get_by_test_id("hub-listing")).to_contain_text("已请求联系")
                expect(guest.get_by_test_id("hub-listing")).not_to_contain_text("tennis_owner")
                click(host, "刷新圈子")
                host.get_by_role("navigation", name="圈内栏目").get_by_role("button", name=re.compile("^联系")).click()
                click(host, "同意")
                confirm(host, "同意交换账号")
                expect(host.get_by_test_id("circle-hub")).to_contain_text("@tennis_guest")
                click(guest, "刷新圈子")
                expect(guest.get_by_test_id("hub-listing")).to_contain_text("@tennis_owner")
                click(host, "运营数据")
                capture(host, "desktop-statistics")
                print("PASS mobile enrollment, recommendations, contact consent and statistics")
                click(guest, "退出圈子")
                confirm(guest, "退出圈子")
                expect(guest.get_by_role("button", name="加入圈子", exact=True)).to_be_visible()
                expect(guest.get_by_test_id("hub-listing")).to_have_count(0)
                print("PASS withdrawal")
                trade_journey(host, guest, name)
                dating_journey(host, guest)
            except Exception:
                for i, context in enumerate(browser.contexts):
                    if os.getenv("CIRCLE_QA_IMAGES"):
                        context.pages[0].screenshot(path=str(Path(os.environ["CIRCLE_QA_IMAGES"]) / f"last-{i}.png"))
                raise
            finally:
                browser.close()
    finally:
        proc.terminate()
        proc.wait(timeout=15)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="circle-qa-") as tmp:
        with test_storage(tmp) as storage:
            run(Path(tmp), storage)
