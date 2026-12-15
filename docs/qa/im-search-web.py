"""Two-user IM search on loopback Chromium. Build first, then run
python3 docs/qa/im-search-web.py [--postgres]. Uses only synthetic accounts
and real HTTP responses, including the intentionally delayed replies.
"""
from contextlib import contextmanager
from importlib import import_module
import json
import os
from pathlib import Path
import re
import secrets
import select
import shutil
import subprocess
import tempfile
import time

from playwright.sync_api import expect, sync_playwright
from postgres_web import test_storage

phone = import_module("mobile-personal-agent")
PREFIX = "/v1/platform/"


@contextmanager
def gateway(root, storage):
    env = dict(HOME=str(root), PATH=os.environ["PATH"], NODE_ENV="production", HOST="127.0.0.1",
               PORT="0", BOTCAMP_DISABLE_DEMO_SEED="true")
    env.update(storage or {"BOTCAMP_PLATFORM_DB_PATH": str(root / "test.sqlite")})
    proc = subprocess.Popen(["node", str(phone.CLI)], env=env, cwd=root, stdout=subprocess.PIPE, text=True)
    try:
        if not select.select([proc.stdout], [], [], 25)[0]:
            raise TimeoutError("IM gateway startup")
        origin = json.loads(proc.stdout.readline())["url"]
        assert origin.startswith("http://127.0.0.1:")
        yield origin
    finally:
        proc.terminate()
        proc.wait(timeout=20)


def post(api, endpoint, **data):
    response = api.post(PREFIX + endpoint, data=data)
    assert response.ok, (endpoint, response.status)
    return response.json()


def login(browser, origin, width, account, errors):
    page = browser.new_page(viewport=dict(width=width, height=840), reduced_motion="reduce",
                            is_mobile=width < 600, has_touch=width < 600, service_workers="block")
    page.set_default_timeout(12000)
    page.on("pageerror", lambda error: errors.append(str(error)))

    def local(route):
        if not route.request.url.startswith(origin + "/"):
            errors.append("Unexpected external request")
            route.abort()
        else:
            route.continue_()

    page.route("**/*", local)
    page.goto(origin)
    page.get_by_test_id("login-handle-input").fill(account["handle"])
    page.get_by_test_id("login-password-input").fill(account["password"])
    page.get_by_test_id("login-submit-btn").click()
    page.get_by_test_id("open-botrank").wait_for()
    page.get_by_test_id("rail-im").click()
    for key in ("first-run-skip-btn", "toast-close-btn"):
        button = page.get_by_test_id(key)
        if button.is_visible():
            button.click()
    assert page.evaluate("window.innerWidth") == width
    return page


def marker(n):
    return f"messageAnchor{n:04d}"


def locate(page, messages, n):
    search = page.get_by_test_id("global-search-input")
    if not search.is_visible():
        page.get_by_test_id("rail-im").click()
    search.fill(marker(n))
    page.get_by_test_id("search-hit-msg-" + messages[n]).click()


def row(page, messages, n):
    return page.get_by_test_id("msg-" + messages[n])


def highlighted(page, messages, n):
    target = row(page, messages, n)
    expect(target).to_have_class(re.compile(r"\bhighlighted\b"), timeout=9000)
    expect(target).to_contain_text(marker(n))
    expect(target).to_be_in_viewport(ratio=0.5)
    assert page.evaluate("document.body.scrollWidth <= window.innerWidth + 1")
    assert page.locator(".bc-message-pages").evaluate("el => el.scrollWidth <= el.clientWidth+1")


@contextmanager
def delayed_history(page, messages, n):
    """Pause after receipt of a real historical snapshot, before rendering."""
    held = []

    def pause(route):
        response = route.fetch()
        assert response.ok
        held.append((route, response))

    glob = "**/messages?*before_seq=*"
    page.route(glob, pause)
    try:
        locate(page, messages, n)
        deadline = time.monotonic() + 12
        while not held and time.monotonic() < deadline:
            page.wait_for_timeout(25)
        assert held, "Expected an indexed seek to the old target"
        page.unroute(glob, pause)
        yield
    finally:
        for route, response in held:
            with page.expect_request_finished(lambda request: request == route.request):
                route.fulfill(response=response)
        # A negative assertion right after fulfilling the route could pass
        # before the browser receives the body and React renders it.
        page.evaluate("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))")


def races(host, guest, api, path, messages):
    with delayed_history(guest, messages, 2):
        guest.wait_for_timeout(3600)
        expect(row(guest, messages, 2)).to_have_count(0)
    highlighted(guest, messages, 2)
    guest.get_by_test_id("im-page-after").click()
    expect(row(guest, messages, 63)).to_be_in_viewport()
    guest.get_by_test_id("im-page-before").click()
    expect(row(guest, messages, 62)).to_be_in_viewport()
    expect(row(guest, messages, 246)).to_have_count(0)
    messages[247] = post(api, path, body=marker(247))["message"]["message_id"]
    expect(guest.get_by_test_id("im-page-latest")).to_contain_text("(1)")
    expect(row(guest, messages, 247)).to_have_count(0)
    guest.get_by_test_id("im-page-latest").click()
    expect(row(guest, messages, 247)).to_be_in_viewport()
    with delayed_history(guest, messages, 3):
        locate(guest, messages, 246)
        highlighted(guest, messages, 246)
    expect(row(guest, messages, 3)).to_have_count(0)
    highlighted(guest, messages, 246)
    print("PASS delayed highlight, bidirectional paging, new arrivals, switching targets", flush=True)

    with delayed_history(guest, messages, 4):
        with guest.expect_response(lambda r: path in r.url and r.request.method == "GET"):
            result = post(api, "im/messages/" + messages[4] + "/retract")
            assert result["message"]["is_retracted"]
    expect(guest.get_by_test_id("im-message-list")).not_to_contain_text(marker(4))
    with delayed_history(host, messages, 5):
        phone.logout(host)
    expect(host.get_by_test_id("im-message-list")).to_have_count(0)
    with delayed_history(guest, messages, 6):
        guest.get_by_title("点击查看会话成员与资料").click()
        phone.click(guest, "拉黑屏蔽")
        expect(phone.button(guest, "解除拉黑")).to_be_visible()
    expect(guest.get_by_test_id("im-message-list")).not_to_contain_text(marker(6))
    expect(row(guest, messages, 247)).to_have_count(0)
    print("PASS retraction, sign-out and blocking during in-flight searches", flush=True)


def run(root, storage, engine, browser):
    accounts = [dict(handle=f"history_{name}", display_name=name, password=secrets.token_hex(16))
                for name in ("sender", "recipient")]
    errors, messages = [], {}
    for count in (120, 121, 125, 246):
        for restart in ([False, True] if count < 246 else [False]):
            with gateway(root, storage) as origin:
                api = engine.request.new_context(base_url=origin, extra_http_headers={"origin": origin})
                if not messages:
                    for account in reversed(accounts):
                        post(api, "auth/register", **account)
                    thread = post(api, "im/threads", thread_kind="direct", target_handle=accounts[1]["handle"])
                    path = "im/threads/" + thread["thread"]["thread_id"] + "/messages"
                elif not restart:
                    post(api, "auth/login", handle=accounts[0]["handle"], password=accounts[0]["password"])
                for n in range(len(messages) + 1, count + 1):
                    msg = post(api, path, body=marker(n))["message"]
                    assert msg["seq"] == n
                    messages[n] = msg["message_id"]
                pages = [login(browser, origin, width, account, errors)
                         for width, account in zip((1320, 360), accounts)]
                try:
                    if count == 246:
                        races(*pages, api, path, messages)
                    else:
                        for page in pages:
                            locate(page, messages, 1)
                            highlighted(page, messages, 1)
                            expect(row(page, messages, count)).to_have_count(1)
                            expect(page.locator("[data-msg-id]")).to_have_count(count)
                        print(f"PASS {count} rows, restart={restart}, both accounts @1320/360 px", flush=True)
                    assert not errors, errors
                except Exception:
                    for page in pages:
                        phone.capture(page, f"im-failure-{page.viewport_size['width']}")
                    raise
                finally:
                    for page in pages:
                        page.context.close()
                    api.dispose()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="im-search-qa-") as tmp:
        with test_storage(tmp) as storage, sync_playwright() as engine:
            browser = engine.chromium.launch(executable_path=shutil.which("chromium"))
            try:
                run(Path(tmp), storage, engine, browser)
            finally:
                browser.close()
