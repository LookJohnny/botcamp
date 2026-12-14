"""Exercise the opt-in OAuth form and MCP client over loopback only, after pnpm build.

Requires Chromium and Playwright for Python. Creates a new SQLite database and
a synthetic personal account. No API keys or external clients are involved.
"""
from base64 import urlsafe_b64encode
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import parse_qs, urlencode, urlparse
import json
import os
import secrets
import shutil
import subprocess
import tempfile

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
BOOT = """
import {BotCampApiGateway} from './services/api/dist/index.js';
const api = new BotCampApiGateway({
  deploymentMode:'saas', allowDevImpersonation:false, autoSeedPlatform:false,
  cleanWorkspaceBootstrap:true,
  ...(process.env.BOTCAMP_STORAGE_DRIVER==='postgres'
    ? {postgres:{url:process.env.BOTCAMP_POSTGRES_URL,schema:process.env.BOTCAMP_POSTGRES_SCHEMA,
       createSchema:false,blobDirectory:process.env.BOTCAMP_PG_BLOB_DIR}}
    : {platformDbPath:process.env.HOME+'/qa.db'})
});
const server=api.createNodeHttpServer();
server.listen(0, '127.0.0.1', () => {
  const origin='http://127.0.0.1:'+server.address().port;
  process.env.BOTCAMP_REMOTE_MCP_ORIGIN=origin;
  console.log(origin);
});
process.on('SIGTERM', () => {server.closeAllConnections(); server.close(); api.close();process.exit(0);});
"""


class Callback(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        url = urlparse(self.path)
        if url.path != "/callback" or self.headers.get("Cookie"):
            self.send_error(400)
            return
        self.server.result = parse_qs(url.query)
        self.send_response(200)
        self.send_header("content-type", "text/plain")
        self.send_header("referrer-policy", "no-referrer")
        self.end_headers()
        self.wfile.write(b"BotCamp callback received")


def check(browser, server, origin, client, width):
    resource = origin + "/v1/mcp/mobile"
    context = browser.new_context(viewport={"width": width, "height": 820})
    account = {"handle": "qa_oauth_" + str(width), "display_name": "测试", "password": secrets.token_hex(16) + "Aa!"}
    assert context.request.post(origin + "/v1/platform/auth/register", data=account, headers={"origin": origin}).status == 201
    page = context.new_page()
    page.set_default_timeout(5000)
    verifier = secrets.token_urlsafe(36)
    auth = {
        "client_id": client["clientId"], "redirect_uri": client["redirectUri"], "resource": resource,
        "scope": " ".join(client["scopes"]), "response_type": "code", "state": secrets.token_urlsafe(32),
        "code_challenge_method": "S256",
        "code_challenge": urlsafe_b64encode(sha256(verifier.encode()).digest()).decode().rstrip("="),
    }
    page.goto(resource + "/authorize?" + urlencode(auth))
    assert page.evaluate("document.body.scrollWidth<=innerWidth")
    assert page.locator("input:checked").count() == 0
    for name in ["project.review", "botrank.delegate", "circle.suggest"]:
        assert page.locator(f"input[value='{name}']").is_disabled()
    page.get_by_role("button", name="仅允许勾选的操作").click()
    assert "请勾选" in page.get_by_role("alert").inner_text()
    page.locator("input[value='botrank.preview']").check()
    page.get_by_role("button", name="仅允许勾选的操作").click()
    page.wait_for_url(client["redirectUri"] + "?*")
    assert page.locator("body").inner_text() == "BotCamp callback received"
    result = server.result
    assert result["state"] == [auth["state"]] and result["iss"] == [origin]
    # This separate client has no browser cookie or human session.
    with_api = browser.new_context()
    api = with_api.request
    grant = api.post(resource + "/token", form={
        "grant_type": "authorization_code", "code": result["code"][0], "client_id": client["clientId"],
        "redirect_uri": client["redirectUri"], "resource": resource, "code_verifier": verifier,
    }).json()
    assert grant["scope"] == "botrank.preview"

    def rpc(method, params):
        return api.post(resource, data={"jsonrpc": "2.0", "id": 1, "method": method, "params": params},
                        headers={"Authorization": "Bearer " + grant["access_token"],
                                 "accept": "application/json, text/event-stream"})

    initialized = rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                                     "clientInfo": {"name": "qa", "version": "1"}})
    assert initialized.json()["result"]["protocolVersion"] == "2025-06-18"
    assert [tool["name"] for tool in rpc("tools/list", {}).json()["result"]["tools"]] == ["botrank.preview"]
    preview = rpc("tools/call", {"name": "botrank.preview", "arguments": {"text": "杭州周六上午找网球搭子，只打单打"}})
    draft = preview.json()["result"]["structuredContent"]
    assert draft["status"] == "pending_owner_review" and draft["draft"]["facts"]["city"] == "杭州"
    page.goto(resource + "/grants")
    assert page.evaluate("document.body.scrollWidth<=innerWidth")
    page.get_by_role("button", name="撤回此授权").click()
    page.get_by_text("当前没有有效授权。").wait_for()
    assert rpc("tools/list", {}).status == 401
    print(f"PASS {width}px Chromium approval, browser callback, scoped preview, owner revocation")
    with_api.close()
    context.close()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, ThreadingHTTPServer(("127.0.0.1", 0), Callback) as callback:
        Thread(target=callback.serve_forever, daemon=True).start()
        client = {"clientId": "mobile_qa", "name": "测试助手", "scopes": ["botrank.preview", "botrank.list", "project.review", "botrank.delegate", "circle.suggest"],
                  "redirectUri": f"http://localhost:{callback.server_port}/callback"}
        env = {"PATH": os.environ["PATH"], "HOME": tmp, "BOTCAMP_REMOTE_MCP_CLIENTS": json.dumps([client])}
        gateway = subprocess.Popen(["node", "--input-type=module", "-e", BOOT], cwd=ROOT, env=env,
                                   stdout=subprocess.PIPE, text=True)
        try:
            base = gateway.stdout.readline().strip()
            assert base.startswith("http://127.0.0.1:")
            with sync_playwright() as p:
                chrome = p.chromium.launch(executable_path=shutil.which("chromium"), args=["--disable-background-networking"])
                try:
                    for size in (375, 1280):
                        check(chrome, callback, base, client, size)
                finally:
                    chrome.close()
        finally:
            gateway.terminate()
            gateway.wait(timeout=10)
            callback.shutdown()
