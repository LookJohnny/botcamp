"""Only invoked by the ephemeral site fixture in v56-web.mjs."""
import hashlib
import json
import shutil
import sys
from playwright.sync_api import sync_playwright, expect


def click(page, *names):
    for name in names:
        page.get_by_role("button", name=name, exact=True).click()


def setup(browser, user, width):
    page = browser.new_page(viewport={"width": width, "height": 900})
    page.set_default_timeout(8000)
    page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(user["url"] + "/") else route.abort())
    page.goto(user["url"])
    page.evaluate("""({token, handle})=>{
      sessionStorage.setItem("botcamp_v08_session_token",token);
      sessionStorage.setItem("botcamp_v08_actor_handle",handle);
    }""", user)
    page.reload()
    page.get_by_role("button", name="跨区协作", exact=True).wait_for()
    if page.get_by_test_id("first-run-onboarding-modal").is_visible():
        click(page, "跳过")
    click(page, "跨区协作")
    return page


def grant(page):
    for label in ["我的设备", "我的助手"]:
        page.get_by_label(label).select_option(index=1)
    click(page, "授权我的设备", "同意并授权")


def download(page):
    with page.expect_download() as event:
        click(page, "下载共同成果")
    data = event.value.path().read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    expect(page.get_by_text("版本校验值 " + digest)).to_be_visible()
    assert all(s in data.decode() for s in ["甲方测试正文", "乙方测试正文"])
    return data


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=shutil.which("chromium"))
    users = json.load(sys.stdin)
    cn, us = [setup(browser, u, w) for u, w in zip(users, [1440, 375])]
    us.get_by_label("公开别名").fill("演练伙伴")
    click(us, "公开名片", "同意公开")
    expect(us.get_by_text("中国大陆可查")).to_be_visible()
    cn.get_by_label("搜索词").fill("演练伙伴")
    click(cn, "搜索公开名片", "同意查询", "邀请合作")
    cn.get_by_label("项目名称").fill("演练项目")
    click(cn, "预览邀请", "同意并邀请")
    us.get_by_text("演练项目", exact=True).click()
    click(us, "接受邀请", "同意并加入")
    for sender, receiver, text in [(cn, us, "甲测试"), (us, cn, "乙测试")]:
        sender.get_by_placeholder("发送前会显示完整内容供你确认").fill(text)
        click(sender, "预览消息", "同意并发送")
        expect(receiver.get_by_role("log").get_by_text(text)).to_have_count(1)
    cn.get_by_label("共同目标").fill("暂停测试")
    click(cn, "提出共同目标", "同意发送目标")
    grant(cn)
    expect(us.get_by_text("我待授权 · 伙伴已授权", exact=False)).to_be_visible()
    click(us, "停止本轮", "确认停止")
    cn.get_by_label("共同目标").fill("甲乙各提供测试正文")
    click(cn, "提出新一轮", "同意发送目标")
    grant(cn)
    grant(us)
    for page, own, other in [(cn, "甲", "乙"), (us, "乙", "甲")]:
        expect(page.get_by_text(own + "方测试正文", exact=True)).to_be_visible(timeout=15000)
        expect(page.get_by_text(other + "方测试正文", exact=True)).to_have_count(0)
    click(cn, "预览发送给美国伙伴的内容", "同意共享全文")
    click(us, "预览发送给中国大陆伙伴的内容", "同意共享全文")
    for page in [cn, us]:
        click(page, "验收这一版", "确认验收此版")
    data = download(cn)
    assert data == download(us)
    for page, user in zip([cn, us], users):
        headers = {"Authorization": "Bearer " + user["token"]}
        region = user["url"] + "/v1/platform/region"
        work = page.request.get(region, headers=headers).json()["projects"][0]["work"]
        assert work["phase"] == "delivered" and work["round"] == 2
        assert work["artifact"]["text"].encode() == data
        assert work["artifact"]["hash"] == hashlib.sha256(data).hexdigest()
        assert page.request.post(user["url"] + "/v1/platform/auth/logout", headers=headers, data={}).ok
        assert page.request.get(region, headers=headers).status == 401
        page.evaluate('window.dispatchEvent(new Event("focus"))')
        expect(page.get_by_role("button", name="下载共同成果")).to_have_count(0)
        expect(page.get_by_text("演练项目", exact=True)).to_have_count(0)
    print(browser.version, len(data), hashlib.sha256(data).hexdigest())
    browser.close()
