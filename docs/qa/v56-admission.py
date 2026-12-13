"""Use a throwaway local gateway and a headless browser. No remote identities or cloud calls."""

import json
import os
from pathlib import Path
import secrets
import select
import shutil
import subprocess
import tempfile

from playwright.sync_api import expect, sync_playwright


CLI = str(Path(__file__).resolve().parents[2] / "services/api/dist/cli.js")


def smoke(root):
    key = root / "relay"
    key.write_text(secrets.token_hex(32))
    env = dict(HOME=str(root), PATH=os.environ["PATH"], NODE_ENV="production",
               HOST="127.0.0.1", PORT="0", BOTCAMP_PLATFORM_DB_PATH=str(root / "test.sqlite"),
               BOTCAMP_REGION="cn", BOTCAMP_REGION_ADMISSION="open",
               BOTCAMP_PEER_URL="https://127.0.0.1:1", BOTCAMP_RELAY_SECRET_FILE=str(key))
    cli = ["node", CLI]

    def operate(*args):
        output = subprocess.check_output(
            [*cli, "admission", *args], cwd=root, timeout=15,
            env={**env, "BOTCAMP_ADMISSION_OPERATOR": "1"})
        return json.loads(output)

    proc = subprocess.Popen(cli, cwd=root, env=env, stdout=subprocess.PIPE, text=True)
    try:
        if not select.select([proc.stdout], [], [], 20)[0]:
            raise TimeoutError("Regional gateway startup failed")
        origin = json.loads(proc.stdout.readline())["url"]
        if not origin.startswith("http://127.0.0.1:"):
            raise RuntimeError("Expected a loopback-only test gateway")
        operate("set", "invite")
        password = secrets.token_hex(16)
        with sync_playwright() as engine:
            browser = engine.chromium.launch(executable_path=shutil.which("chromium"))

            def fresh():
                page = browser.new_page(viewport={"width": 390, "height": 790}, service_workers="block")
                page.set_default_timeout(12000)
                page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(origin + "/") else r.abort())
                page.goto(origin)
                page.get_by_role("button", name="注册新账号").click()
                expect(page.get_by_test_id("region-notice")).to_contain_text("中国大陆")
                return page

            page = fresh()
            submit = page.get_by_test_id("register-submit-btn")
            invite = page.get_by_test_id("register-invite-input")
            page.get_by_test_id("register-handle-input").fill("join_test")
            page.get_by_test_id("register-name-input").fill("准入测试")
            page.get_by_test_id("register-password-input").fill(password)
            expect(invite).to_be_visible()
            expect(submit).to_be_disabled()
            # Deliver an incomplete response after a deliberate pause. Do not
            # let a transient absence of policy masquerade as a free signup.
            invite.fill("synthetic")
            expect(submit).to_be_enabled()
            pending = []
            page.route("**/v1/regions/info", lambda route: pending.append(route), times=1)
            with page.expect_request("**/v1/regions/info"):
                page.get_by_role("button", name="注册新账号").click()
            expect(page.get_by_text("正在核对站点和注册方式…")).to_be_visible()
            expect(submit).to_be_disabled()
            pending[0].fulfill(json={"region": "cn"})
            retry = page.get_by_role("button", name="重新核对")
            expect(retry).to_be_visible()
            expect(submit).to_be_disabled()
            retry.click()
            expect(invite).to_be_visible()
            invite.fill("invalid")
            with page.expect_response("**/auth/register") as denied:
                submit.click()
            if denied.value.status != 403 or denied.value.json()["error"]["code"] != "INVITATION_INVALID":
                raise AssertionError("Invalid invite should be refused")
            expect(invite).to_be_visible()
            invite.fill(operate("issue", "120", "1")["invitation_code"])
            with page.expect_response("**/auth/register") as accepted:
                submit.click()
            if accepted.value.status != 201 or accepted.value.json()["homeRegion"] != "cn":
                raise AssertionError("Regional registration failed")
            expect(page.get_by_test_id("register-modal")).not_to_be_visible()
            page.close()

            operate("set", "closed")
            page = fresh()
            expect(page.get_by_text("本站已暂停注册", exact=False)).to_be_visible()
            expect(page.get_by_test_id("register-submit-btn")).to_be_disabled()
            page.get_by_test_id("register-handle-input").fill("unused_draft")
            page.get_by_test_id("register-name-input").fill("未提交")
            page.get_by_test_id("register-password-input").fill(secrets.token_hex(12))
            page.locator("#bc-register-bio-input").fill("旧草稿")
            page.get_by_role("button", name="已有账号登录").click()
            page.get_by_test_id("login-handle-input").fill("join_test")
            page.get_by_test_id("login-password-input").fill(password)
            with page.expect_response("**/auth/login") as login:
                page.get_by_test_id("login-submit-btn").click()
            if login.value.status != 200:
                raise AssertionError("Existing user was unable to log in")
            expect(page.get_by_test_id("register-modal")).not_to_be_visible()
            page.set_viewport_size({"width": 1320, "height": 900})
            if page.get_by_test_id("first-run-onboarding-modal").is_visible():
                page.get_by_role("button", name="跳过", exact=True).click()
            page.get_by_test_id("account-switcher-btn").click()
            page.get_by_test_id("open-register-modal").click()
            for field in ("handle", "name", "password", "bio"):
                if page.locator(f"#bc-register-{field}-input").evaluate("el => el.value.length > 0"):
                    raise AssertionError("A previous actor's draft survived login")
            browser.close()
            print("PASS Chromium 390x790 + 1320x900: policy retry, invitations, pause, login, draft reset")
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="bc-web-admission-") as directory:
        smoke(Path(directory))
