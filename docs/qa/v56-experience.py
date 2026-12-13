"""Called only by v56-experience.mjs with its ephemeral CN/US accounts."""

import json
import math
from pathlib import Path
import re
import shutil
import sys
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright


def button(page, label):
    return page.get_by_role("button", name=label, exact=True)


def open_project_area(page, user):
    url = user["url"]
    if not re.fullmatch(r"http://127\.0\.0\.1:\d+", url):
        raise ValueError("Local fixtures only")
    page.set_default_timeout(12000)
    page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(url + "/") else r.abort())
    page.goto(url)
    page.wait_for_function("navigator.serviceWorker.controller !== null")
    page.evaluate("""({token,handle}) => {
      sessionStorage.setItem("botcamp_v08_session_token",token);
      sessionStorage.setItem("botcamp_v08_actor_handle",handle);
    }""", user)
    page.reload()
    button(page, "跨区协作").wait_for()
    if page.get_by_test_id("first-run-onboarding-modal").is_visible():
        button(page, "跳过").click()
    button(page, "跨区协作").click()
    expect(page.get_by_label("搜索词")).to_be_visible()


def keyboard_search(page):
    session = page.context.new_cdp_session(page)
    search = page.get_by_label("搜索词")
    traffic = []
    page.on("request", lambda r: traffic.append(1)
            if r.method == "POST" and "/v1/platform/region" in r.url else None)
    search.focus()
    search.evaluate("""el => {
      window.compositionEvents = [];
      for (const type of ['compositionstart','compositionend']) {
        el.addEventListener(type,e=>window.compositionEvents.push(e.type));
      }
    }""")
    session.send("Input.imeSetComposition", {"text": "taoci", "selectionStart": 5, "selectionEnd": 5})
    session.send("Input.insertText", {"text": "陶瓷"})
    assert page.evaluate("window.compositionEvents") == ["compositionstart", "compositionend"]
    expect(search).to_have_value("陶瓷")
    page.keyboard.press("Tab")
    trigger = button(page, "搜索公开名片")
    expect(trigger).to_be_focused()
    page.keyboard.press("Enter")
    dialog = page.get_by_role("dialog", name="向对方地区查询？")
    expect(dialog).to_be_visible()
    expect(dialog).to_contain_text("中国大陆 → 美国")
    expect(dialog).to_contain_text("陶瓷")
    close = dialog.get_by_role("button", name="关闭")
    confirm = dialog.get_by_role("button", name="同意查询")
    expect(close).to_be_focused()
    page.keyboard.press("Tab")
    expect(confirm).to_be_focused()
    page.keyboard.press("Shift+Tab")
    expect(close).to_be_focused()
    page.keyboard.press("Escape")
    expect(dialog).to_have_count(0)
    expect(trigger).to_be_focused()
    assert not traffic
    page.keyboard.press("Enter")
    expect(close).to_be_focused()
    page.keyboard.press("Tab")
    expect(confirm).to_be_focused()
    page.keyboard.press("Enter")
    expect(page.get_by_role("heading", name="陶瓷伙伴")).to_be_visible()
    assert len(traffic) == 1
    session.detach()
    print("PASS E1 Chromium native 200% zoom, Chinese composition, focus and disclosure", flush=True)


def require_offline(page):
    assert not page.evaluate("navigator.onLine"), "Offline emulation lost"
    assert page.evaluate("""async () => {
      try { await fetch('/v1/regions/info'); return false; } catch { return true; }
    }""")


def reconnect(cn, us):
    field = cn.get_by_placeholder("发送前会显示完整内容供你确认")
    expect(field).to_be_visible()
    text = "断网期间的新消息"
    saved = "仅本地待审草稿"
    field.fill(saved)
    cn.context.set_offline(True)
    cn.wait_for_function("!navigator.onLine")
    require_offline(cn)
    session = us.context.new_cdp_session(us)
    session.send("Network.enable")
    session.send("Network.emulateNetworkConditions", {
        "offline": False, "latency": 250, "downloadThroughput": 125_000,
        "uploadThroughput": 62_500, "connectionType": "cellular3g",
    })
    us.get_by_placeholder("发送前会显示完整内容供你确认").fill(text)
    button(us, "预览消息").tap()
    expect(us.get_by_role("dialog", name="发送跨区消息？")).to_contain_text(text)
    button(us, "同意并发送").tap()
    expect(us.get_by_role("log").get_by_text("已送达对方地区", exact=False)).to_be_visible(timeout=12000)
    session.send("Network.emulateNetworkConditions", {
        "offline": False, "latency": 0, "downloadThroughput": -1, "uploadThroughput": -1,
    })
    session.detach()
    incoming = cn.get_by_role("log").get_by_text(text, exact=True)
    expect(incoming).to_have_count(0)
    cn.context.set_offline(False)
    cn.wait_for_function("navigator.onLine")
    expect(incoming).to_have_count(1, timeout=12000)
    expect(field).to_have_value(saved)
    expect(us.get_by_role("log").get_by_text(saved)).to_have_count(0)
    print("PASS E3 throttled mobile write while desktop offline, one visible copy on reconnect, draft intact", flush=True)


def offline_reload(page):
    manifest = page.evaluate("""async () => {
      const url=document.querySelector('link[rel="manifest"]').href;
      return (await fetch(url)).json();
    }""")
    assert manifest["display"] == "standalone" and manifest["start_url"] == "/"
    paths = page.evaluate("""async () => {
      const urls=[];
      for (const name of await caches.keys()) {
        const entries = await (await caches.open(name)).keys();
        urls.push(...entries.map(e=>new URL(e.url).pathname));
      }
      return urls;
    }""")
    assert {"/", "/index.html", "/manifest.webmanifest"}.issubset(paths)
    assert any(p.startswith("/assets/") and p.endswith(".js") for p in paths)
    assert not any(p.startswith("/v1/") for p in paths)
    page.context.set_offline(True)
    page.wait_for_function("!navigator.onLine")
    response = page.reload()
    assert response.status == 200 and response.from_service_worker
    # Detach all custom CDP sessions before the offline reload. A second
    # debugger can reset Chromium's navigator.onLine on navigation.
    require_offline(page)
    expect(page.get_by_text("当前处于离线状态")).to_be_visible()
    expect(button(page, "重试连接")).to_be_visible()
    page.context.set_offline(False)
    button(page, "跨区协作").wait_for()
    button(page, "跨区协作").tap()
    page.get_by_text("浏览器测试项目", exact=True).tap()
    expect(page.get_by_role("log").get_by_text("断网期间的新消息")).to_have_count(1)
    print("PASS E4 standalone manifest, shell entries", len(paths),
          "no API cache, offline reload served by worker, automatic recovery", flush=True)


def main():
    if not __debug__:
        raise RuntimeError("Assertions required")
    users = json.load(sys.stdin)
    with TemporaryDirectory(prefix="zoom-", dir=".") as profile, sync_playwright() as p:
        # Chromium uses a logarithmic zoom level, read from a disposable profile.
        settings = Path(profile) / "Default"
        settings.mkdir()
        zoom = math.log(2) / math.log(1.2)
        (settings / "Preferences").write_text(json.dumps({"partition": {"default_zoom_level": {"x": zoom}}}))
        binary = shutil.which("chromium")
        desktop = p.chromium.launch_persistent_context(
            user_data_dir=profile, executable_path=binary, viewport={"width": 1440, "height": 900})
        mobile = p.chromium.launch_persistent_context(
            user_data_dir="", executable_path=binary, viewport={"width": 375, "height": 790},
            is_mobile=True, has_touch=True, device_scale_factor=2)
        cn, us = desktop.pages[0], mobile.pages[0]
        open_project_area(cn, users[0])
        open_project_area(us, users[1])
        assert cn.evaluate("[innerWidth,innerHeight,devicePixelRatio,visualViewport.scale]") == [720, 450, 2, 1]
        assert us.evaluate("innerWidth===375 && navigator.maxTouchPoints>0")
        session = mobile.new_cdp_session(us)
        print(session.send("Browser.getVersion")["product"], flush=True)
        manifest_errors = session.send("Page.getAppManifest")["errors"]
        assert not manifest_errors, manifest_errors
        install_errors = session.send("Page.getInstallabilityErrors")["installabilityErrors"]
        assert not install_errors, install_errors
        assert session.send("Page.getManifestIcons").get("primaryIcon")
        session.detach()
        print("PASS E0 manifest parsed, primary icon available, no Chromium installability errors", flush=True)
        us.get_by_label("公开别名").fill("陶瓷伙伴")
        button(us, "公开名片").tap()
        button(us, "同意公开").tap()
        expect(us.get_by_text("中国大陆可查")).to_be_visible()
        keyboard_search(cn)
        button(cn, "邀请合作").click()
        cn.get_by_label("项目名称").fill("浏览器测试项目")
        button(cn, "预览邀请").click()
        button(cn, "同意并邀请").click()
        us.get_by_text("浏览器测试项目", exact=True).tap()
        button(us, "接受邀请").tap()
        expect(us.get_by_role("dialog", name="加入双人项目？")).to_contain_text("美国 → 中国大陆")
        button(us, "同意并加入").tap()
        expect(us.get_by_role("log", name="项目消息")).to_be_visible()
        assert us.evaluate("document.documentElement.scrollWidth <= innerWidth")
        print("PASS E2 375x790 touch, card, invitation, accessible log and viewport", flush=True)
        reconnect(cn, us)
        offline_reload(us)
        desktop.close()
        mobile.close()


if __name__ == "__main__":
    main()
