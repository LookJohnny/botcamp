"""Run after pnpm build. Chromium + real API, simulated OS grant/broker. No public requests."""

import json
import os
from pathlib import Path
import runpy
import secrets
import select
import shutil
import subprocess
import tempfile

from playwright.sync_api import expect, sync_playwright
from postgres_web import test_storage

qa = runpy.run_path(str(Path(__file__).with_name("mobile-personal-agent.py")))
ENDPOINT = "https://web.push.apple.com/test_subscription_not_live"
BROWSER = """endpoint => {
  let active = null;
  const state = window.notifyTest = {requests: 0, subscribed: 0, removed: 0};
  Object.defineProperty(window, "Notification", {value:{
    requestPermission: async () => ++state.requests === 1 ? "denied" : "granted",
  }});
  Object.defineProperty(window, "PushManager", {value:class {}});
  Object.defineProperty(navigator, "serviceWorker", {value:{
    getRegistration: async () => ({active:true, pushManager: {
      getSubscription: async () => active,
      subscribe: async ({userVisibleOnly,applicationServerKey}) => {
        if (!userVisibleOnly || applicationServerKey.byteLength!==65) throw new Error("options");
        state.subscribed++;
        active = {endpoint, unsubscribe: async () => {state.removed++; active=null;return true;}};
        return active;
      }
    }})
  }});
}"""


def journey(browser, origin, width):
    errors = []
    page = qa["enroll"](browser, origin, f"notify_{width}", width, errors, secrets.token_hex(16))
    page.evaluate(BROWSER, ENDPOINT + str(width))
    qa["list_memories"](page)
    summary = page.locator("summary").filter(has_text="合作提醒")
    summary.click()
    enable = qa["button"](page, "开启本机通知")
    expect(enable).to_be_visible()
    assert page.evaluate("window.notifyTest.requests") == 0
    enable.click()
    expect(page.get_by_text("通知权限未开启", exact=False)).to_be_visible()
    assert page.evaluate("window.notifyTest.subscribed") == 0
    with qa["watch"](page, "mobile-notify", "subscribe") as accepted:
        enable.click()
    assert accepted.value.ok, accepted.value.status
    receipt = accepted.value.json()
    assert receipt["subscriptions"] == 1 and receipt["pendingCount"] == 0
    assert ENDPOINT not in accepted.value.text()
    expect(summary).to_contain_text("已开启")
    qa["capture"](page, f"notify-{width}")
    qa["click"](page, "合作机会")
    qa["list_memories"](page)
    expect(summary).to_contain_text("已开启")
    summary.click()
    with qa["watch"](page, "mobile-notify", "unsubscribe") as revoked:
        qa["click"](page, "关闭本次登录的通知")
    assert revoked.value.ok and revoked.value.json()["subscriptions"] == 0
    expect(enable).to_be_visible()
    expected = {"requests": 2, "subscribed": 1, "removed": 1}
    assert page.evaluate("window.notifyTest") == expected
    page.goto("about:blank")
    page.goto(origin + "/#bc-notifications")
    expect(page.get_by_test_id("open-personal-agent")).to_be_visible()
    expect(page).to_have_url(origin + "/")
    assert not errors, errors
    page.close()
    print("PASS", width, "denied / granted / reopened / revoked")


def run(root, storage):
    key = subprocess.check_output(["node", "-e",
        "const k=require('node:crypto').generateKeyPairSync('ec',{namedCurve:'prime256v1'});"
        "process.stdout.write(k.privateKey.export({format:'jwk'}).d)"], text=True)
    env = dict(HOME=str(root), PATH=os.environ["PATH"], NODE_ENV="production",
               HOST="127.0.0.1", PORT="0", BOTCAMP_DISABLE_DEMO_SEED="true",
               BOTCAMP_WEB_PUSH_PRIVATE_KEY=key,
               BOTCAMP_WEB_PUSH_SUBJECT="mailto:qa@example.invalid")
    env.update(storage or {"BOTCAMP_PLATFORM_DB_PATH": str(root / "test.sqlite")})
    offline = root / "offline.mjs"
    offline.write_text("globalThis.fetch=async()=>{throw new Error('Outbound requests disabled')};")
    proc = subprocess.Popen(["node", "--import", str(offline), str(qa["CLI"])], env=env,
                            cwd=root, stdout=subprocess.PIPE, text=True)
    try:
        if not select.select([proc.stdout], [], [], 25)[0]:
            raise TimeoutError("Test gateway startup")
        origin = json.loads(proc.stdout.readline())["url"]
        assert origin.startswith("http://127.0.0.1:")
        with sync_playwright() as engine:
            browser = engine.chromium.launch(executable_path=shutil.which("chromium"))
            try:
                for width in [390, 1280]:
                    journey(browser, origin, width)
            finally:
                browser.close()
    finally:
        proc.terminate()
        proc.wait(timeout=15)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="mobile-notify-qa-") as tmp:
        with test_storage(tmp) as configured:
            run(Path(tmp), configured)
