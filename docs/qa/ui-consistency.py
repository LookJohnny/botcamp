"""Run after pnpm build with Playwright and Chromium. All data stays on loopback.

Set BOTCAMP_UI_IMAGES to a directory to keep screenshots for visual comparison.
"""
import json
import os
from pathlib import Path
import secrets
import select
import shutil
import subprocess
import tempfile

from playwright.sync_api import expect, sync_playwright
from postgres_web import test_storage

CLI = Path(__file__).resolve().parents[2] / "services/api/dist/cli.js"


def inspect_view(page, name, width, theme):
    # Nested content, such as a strip of file tabs, may scroll. Primary panes may not.
    panes = page.locator(".bc-shell, .bc-rail, .bc-stage, .bc-stage-scroll, .v55-scroll, "
                         ".bc-offline-banner, .v55-toolbar, "
                         ".bc-modal, .bc-cli-memory-modal, .bc-cli-memory-body, .bc-rail-settings-popover")
    overflow = panes.evaluate_all("""elements => elements.filter(el =>
        el.clientWidth && el.scrollWidth > el.clientWidth + 1
    ).map(el => [el.className, el.scrollWidth, el.clientWidth])""")
    assert not overflow, (width, theme, name, overflow)
    images = os.environ.get("BOTCAMP_UI_IMAGES")
    if images:
        Path(images).mkdir(parents=True, exist_ok=True)
        path = Path(images) / f"{width}-{theme}-{name}.png"
        page.screenshot(path=path, animations="disabled")


def exercise(browser, origin, width, height, theme):
    page = browser.new_page(viewport={"width": width, "height": height},
                            service_workers="block", reduced_motion="reduce")
    page.set_default_timeout(8500)
    page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(origin + "/") else r.abort())
    by_id = page.get_by_test_id

    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    def check(name):
        inspect_view(page, name, width, theme)

    try:
        page.goto(origin)
        button("注册新账号").click()
        by_id("register-handle-input").fill(f"sample{width}{theme}")
        by_id("register-name-input").fill("林夏")
        by_id("register-password-input").fill(secrets.token_hex(16))
        by_id("register-submit-btn").click()
        by_id("open-circle-hub").wait_for()
        if by_id("first-run-skip-btn").is_visible():
            by_id("first-run-skip-btn").click()
        if theme == "night":
            by_id("rail-settings-btn").click()
            by_id("theme-toggle").click()
            page.keyboard.press("Escape")
        expect(page.locator("html")).to_have_attribute("data-theme", theme)
        # Registration toasts expire on a timer, including between an actionability
        # check and a click. Check that the overlay has cleared before measuring.
        expect(by_id("toast-close-btn")).to_be_hidden(timeout=8500)

        # Use computed styles from the actual home, so matching source strings alone
        # cannot hide an old inline style or a higher-specificity override.
        home = by_id("opportunity-home")
        expect(home).to_be_visible()
        # On the narrowest screen the registration click can leave the mouse
        # over the home action. Compare like states, including a separate hover.
        page.mouse.move(0, 0)
        assert not button("起草目标").evaluate("e => e.matches(':hover')")
        canvas = home.evaluate("e => getComputedStyle(e).backgroundColor")
        primary, radius = button("起草目标").evaluate(
            "e => [getComputedStyle(e).backgroundColor, getComputedStyle(e).borderRadius]")
        active = button("合作机会").evaluate("e => getComputedStyle(e).backgroundColor")
        assert len({canvas, primary, active, "rgba(0, 0, 0, 0)"}) == 4
        assert radius == "9px"

        button("起草目标").hover()
        expect(button("起草目标")).not_to_have_css("background-color", primary)
        hover = button("起草目标").evaluate("e => getComputedStyle(e).backgroundColor")
        page.mouse.move(0, 0)
        expect(button("起草目标")).to_have_css("background-color", primary)

        def same_button(control):
            page.mouse.move(0, 0)
            expect(control).to_have_css("background-color", primary)
            expect(control).to_have_css("border-radius", radius)
            control.hover()
            # Disabled actions must remain in the resting state on hover.
            expect(control).to_have_css("background-color", primary if control.is_disabled() else hover)
            page.mouse.move(0, 0)
            expect(control).to_have_css("background-color", primary)

        def same_page():
            expect(page.get_by_role("main")).to_have_css("background-color", canvas)

        check("home")
        # A loopback-only host may stay offline even after Playwright clears its
        # network override. Exercise the browser events without changing API access.
        badge = by_id("offline-status-badge")
        toolbar = home.locator(".v55-toolbar")
        page.evaluate("window.dispatchEvent(new Event('online'))")
        expect(badge).to_have_count(0)
        top = toolbar.evaluate("e => e.getBoundingClientRect().top")
        page.evaluate("window.dispatchEvent(new Event('offline'))")
        expect(badge).to_be_visible()
        expect(badge).to_contain_text("网络恢复后自动重连")
        bottom = badge.evaluate("e => e.getBoundingClientRect().bottom")
        assert 0 < bottom <= toolbar.evaluate("e => e.getBoundingClientRect().top"), (width, theme)
        assert page.locator(".bc-rail").evaluate("e => e.getBoundingClientRect().bottom <= innerHeight")
        check("offline")
        page.evaluate("window.dispatchEvent(new Event('online'))")
        expect(badge).to_have_count(0)
        assert toolbar.evaluate("e => e.getBoundingClientRect().top") == top, (width, theme)

        by_id("open-circle-hub").click()
        same_button(by_id("hub-new-circle"))
        expect(button("发现圈子")).to_have_css("background-color", active)
        same_page()
        check("circles")
        button("返回").click()
        button("广场动态").click()
        same_button(by_id("plaza-publish-btn"))
        expect(button("全部动态")).to_have_css("background-color", active)
        same_page()
        check("plaza")

        by_id("rail-workspace").click()
        expect(button("对接中心")).to_have_css("background-color", active)
        same_page()
        check("workspace")
        button("任务成果").click()
        expect(button("任务成果")).to_have_css("background-color", active)
        check("tasks")

        by_id("rail-im").click()
        by_id("first-run-skip-btn").wait_for()
        check("welcome")
        by_id("first-run-skip-btn").click()
        by_id("home-composer-input").wait_for()
        same_page()
        check("new-task")
        if width <= 768:
            if width == 375:
                page.go_back()
            else:
                button("返回会话列表").click()
        same_button(by_id("sidebar-new-task-home-btn"))
        by_id("sidebar-saved-shortcut-btn").click()
        page.locator(".bc-im-stage").wait_for()
        same_page()
        check("saved")

        by_id("rail-settings-btn").click()
        menu = by_id("rail-settings-popover")
        expect(menu).to_be_visible()
        assert menu.evaluate("e => e.getBoundingClientRect().top >= 0")
        check("settings")
        by_id("rail-directory").click()
        page.locator(".bc-directory-stage").wait_for()
        check("directory")
        by_id("rail-cli-memory-btn").click()
        notes = page.get_by_role("dialog", name="我的小本本")
        expect(notes).to_be_visible()
        title = notes.get_by_role("heading", name="我的小本本", exact=True)
        assert title.evaluate("e => e.clientHeight <= 2 * parseFloat(getComputedStyle(e).lineHeight)")
        expect(notes.locator(".bc-cli-memory-body")).to_have_css("background-color", canvas)
        actions = notes.locator(".bc-cli-memory-header-actions button")
        assert actions.evaluate_all("""buttons => {
            const rects = buttons.map(b => b.getBoundingClientRect());
            return rects.length === 3 && rects.every((a, i) => rects.slice(i + 1).every(b =>
                a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top
            ));
        }"""), (width, theme, "Overlapping notebook actions")
        check("notes")
        for tab in ("schedule", "memory"):
            selector = by_id("cli-memory-tab-" + tab)
            selector.click()
            expect(selector).to_have_attribute("aria-selected", "true")
            check("notes-" + tab)
        button("关闭我的小本本").click()
        expect(notes).not_to_be_visible()
        print("PASS", width, height, theme, flush=True)
    finally:
        page.close()


def run(root, storage):
    env = dict(HOME=str(root), PATH=os.environ["PATH"], NODE_ENV="production",
               HOST="127.0.0.1", PORT="0", BOTCAMP_PLATFORM_DB_PATH=str(root / "test.sqlite"),
               BOTCAMP_DISABLE_DEMO_SEED="true")
    if storage:
        env.pop("BOTCAMP_PLATFORM_DB_PATH")
        env.update(storage)
    proc = subprocess.Popen(["node", str(CLI)], env=env, cwd=root, stdout=subprocess.PIPE, text=True)
    try:
        if not select.select([proc.stdout], [], [], 20)[0]:
            raise TimeoutError("Local BotCamp startup")
        origin = json.loads(proc.stdout.readline())["url"]
        assert origin.startswith("http://127.0.0.1:")
        with sync_playwright() as engine:
            browser = engine.chromium.launch(executable_path=shutil.which("chromium"))
            try:
                for width, height in [(1366, 854), (1024, 768), (768, 900), (667, 375),
                                      (390, 844), (375, 667), (320, 640)]:
                    for theme in ("daylight", "night"):
                        exercise(browser, origin, width, height, theme)
            finally:
                browser.close()
    finally:
        proc.terminate()
        proc.wait(timeout=15)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="botcamp-ui-") as tmp:
        with test_storage(tmp) as storage:
            run(Path(tmp), storage)
