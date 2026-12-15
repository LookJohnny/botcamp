"""Real MCP OAuth transport against an isolated BotCamp HTTP gateway.

Use --sync to grant only personal.sync and verify the owner's private inbox.
Requires Python mcp, Playwright, Chromium and a built API. No external client
account, cloud model, production database, saved credentials or network service.
"""
from importlib.metadata import version
from pathlib import Path
from http.server import ThreadingHTTPServer
from threading import Thread
from urllib.parse import parse_qs, urlparse
import asyncio
import json
import logging
import os
import runpy
import secrets
import shutil
import subprocess
import tempfile
import sys

import httpx
from mcp import ClientSession
from mcp.client.auth import OAuthClientProvider
from mcp.client.streamable_http import streamable_http_client
from mcp.shared.auth import OAuthClientInformationFull, OAuthClientMetadata
from mcp.shared.exceptions import McpError
from playwright.async_api import async_playwright
from postgres_web import test_storage

FIXTURE = runpy.run_path(str(Path(__file__).with_name("mobile-remote.py")))
ROOT = FIXTURE["ROOT"]
NODE = "--node" in sys.argv
if NODE:
    sys.argv.remove("--node")
SYNC = "--sync" in sys.argv
if SYNC:
    sys.argv.remove("--sync")
logging.disable(logging.CRITICAL)


class Memory:
    """The SDK receives only the public client registration and its own short-lived result."""
    def __init__(self, client_info):
        self.info = client_info
        self.tokens = None

    async def get_tokens(self):
        return self.tokens

    async def set_tokens(self, tokens):
        self.tokens = tokens

    async def get_client_info(self):
        return self.info

    async def set_client_info(self, client_info):
        raise AssertionError("The static client must not re-register")


async def exercise(origin, callback, client, page):
    resource = origin + "/v1/mcp/mobile"
    selected = ["personal.sync"] if SYNC else ["botrank.preview", "personal.prompt"]
    packets = []
    if SYNC:
        for source, text in (("doubao", "周六上午想在杭州打网球。"), ("chatgpt", "我可以帮忙校对中英文文案。")):
            packets.append(json.dumps({
                "format": "botcamp.sync", "version": 1, "source": source, "coverage": "partial",
                "items": [{"op": "add", "kind": "need" if source == "doubao" else "offer",
                           "text": text, "quote": text, "basis": "explicit"}],
            }, ensure_ascii=False))
        packets.append(packets[0])  # Delivery retry must not create a second matching draft.
    meta = OAuthClientMetadata(redirect_uris=[client["redirectUri"]], token_endpoint_auth_method="none",
                               grant_types=["authorization_code"], scope=" ".join(client["scopes"]))
    storage = Memory(OAuthClientInformationFull(**meta.model_dump(), client_id=client["clientId"]))
    recorded = []

    async def only_loopback(request):
        assert str(request.url).startswith(origin + "/")

    async def observed(response):
        path = response.request.url.path
        recorded.append((response.request.method, path, response.status_code))
        print(response.request.method, path, response.status_code, flush=True)

    async def redirect(url):
        assert url.startswith(resource + "/authorize?")
        params = parse_qs(urlparse(url).query)
        assert params["code_challenge_method"] == ["S256"] and params["resource"] == [resource]
        print("PKCE S256 scope request", params["scope"][0], flush=True)
        response = await page.goto(url)
        print("Chromium GET authorize", response.status, flush=True)
        assert response.status == 200 and not storage.tokens
        assert await page.locator('input[value="project.review"]').count() == 0
        assert await page.locator('input[value="botrank.delegate"]').count() == 0
        assert await page.locator("input:checked").count() == 0
        assert await page.locator("input[type=checkbox]").count() == len(client["scopes"])
        assert await page.locator('input[value="botrank.list"]').count() == 1
        print("PASS only three registered permissions offered, none preselected")
        for tool in selected:
            await page.locator(f'input[value="{tool}"]').check()
        await page.get_by_role("button", name="仅允许勾选的操作").click()
        await page.wait_for_url(client["redirectUri"] + "?*")
        assert await page.locator("body").inner_text() == "BotCamp callback received"
        assert callback.result["iss"] == [origin]
        print("PASS owner consent and registered browser callback", flush=True)

    async def get_code():
        return callback.result["code"][0], callback.result["state"][0]

    if NODE:
        proc = await asyncio.create_subprocess_exec(
            "node", str(Path(__file__).with_name("mobile-sdk-client.mjs")),
            env={"PATH": os.environ["PATH"]}, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL)
        async def send(data):
            proc.stdin.write((json.dumps(data)+"\n").encode())
            await proc.stdin.drain()
        try:
            await send({"origin":origin, "client":client, "packets":packets})
            async for line in proc.stdout:
                event = json.loads(line)
                if "line" in event:
                    print(event["line"], flush=True)
                elif "authorize" in event:
                    await redirect(event["authorize"])
                    code, state = await get_code()
                    await send({"code":code, "state":state, "iss":origin})
                elif event.get("revoke"):
                    await page.goto(resource + "/grants")
                    await page.get_by_role("button", name="撤回此授权").click()
                    await page.get_by_text("当前没有有效授权。").wait_for()
                    await send({"revoked":True})
            assert (await proc.wait()) == 0
        finally:
            if proc.returncode is None:
                proc.terminate()
                await proc.wait()
        return

    provider = OAuthClientProvider(resource, meta, storage, redirect_handler=redirect, callback_handler=get_code)
    events = {"request": [only_loopback], "response": [observed]}
    async with httpx.AsyncClient(auth=provider, trust_env=False, event_hooks=events, timeout=20) as client_http:
        async with streamable_http_client(resource, http_client=client_http) as (reader, writer, _):
            async with ClientSession(reader, writer) as session:
                init = await session.initialize()
                assert init.serverInfo.name == "botcamp-mobile"
                print("PASS", init.serverInfo.name, "MCP", init.protocolVersion)
                tools = await session.list_tools()
                assert sorted(t.name for t in tools.tools) == selected
                print("PASS SDK list_tools", sorted(t.name for t in tools.tools))
                if SYNC:
                    for packet in packets:
                        result = await session.call_tool("personal.sync", {"packet": packet})
                        assert not result.isError and result.structuredContent == {"status": "pending_owner_review"}
                        assert len(result.content) == 1 and json.loads(result.content[0].text) == result.structuredContent
                    print("PASS SDK call_tool two sources, retry, minimal receipts")
                else:
                    prompt = await session.call_tool("personal.prompt", {"source": "测试助手"})
                    assert not prompt.isError and "测试助手" in prompt.structuredContent["template"]
                    preview = await session.call_tool("botrank.preview", {"text": "杭州周六上午找网球搭子，3.5级，只打单打"})
                    assert not preview.isError and preview.structuredContent["status"] == "pending_owner_review"
                    assert preview.structuredContent["draft"]["facts"]["city"] == "杭州"
                    print("PASS SDK call_tool prompt and private tennis preview")
                for blocked in ("botrank.list", "project.review", "botrank.publish", "personal.list", "personal.sync.decide"):
                    try:
                        await session.call_tool(blocked, {})
                    except McpError as err:
                        assert err.error.code == -32602
                    else:
                        raise AssertionError("Unauthorized tool accepted")
                print("PASS unselected, unregistered and unavailable tools rejected by gateway")
    assert ("GET", "/.well-known/oauth-authorization-server", 200) in recorded
    assert ("GET", "/.well-known/oauth-protected-resource/v1/mcp/mobile", 200) in recorded
    assert ("POST", "/v1/mcp/mobile/token", 200) in recorded
    assert storage.tokens and sorted(storage.tokens.scope.split()) == selected
    await page.goto(resource + "/grants")
    await page.get_by_role("button", name="撤回此授权").click()
    await page.get_by_text("当前没有有效授权。").wait_for()
    # An existing bearer must no longer initialize. No implicit OAuth retry.
    async with httpx.AsyncClient(headers={"Authorization": "Bearer " + storage.tokens.access_token},
                                 trust_env=False, event_hooks=events, timeout=10) as after:
        started = len(recorded)
        try:
            async with streamable_http_client(resource, http_client=after) as (reader, writer, _):
                async with ClientSession(reader, writer) as session:
                    await session.initialize()
        except Exception:
            assert recorded[started:] == [("POST", "/v1/mcp/mobile", 401)]
        else:
            raise AssertionError("revoked authority still works")
    print("PASS browser revocation rejected SDK initialization")


async def main():
    if not NODE:
        print("Python MCP SDK", version("mcp"))
    print("Playwright", version("playwright"), flush=True)
    with tempfile.TemporaryDirectory() as tmp, test_storage(tmp) as storage_env, ThreadingHTTPServer(("127.0.0.1", 0), FIXTURE["Callback"]) as callback:
        Thread(target=callback.serve_forever, daemon=True).start()
        client = {"clientId": "mobile_qa", "name": "测试助手",
                  "scopes": ["personal.prompt", "botrank.preview", "botrank.list"],
                  "redirectUri": f"http://localhost:{callback.server_port}/callback"}
        if SYNC:
            client["scopes"] = ["personal.prompt", "personal.sync", "botrank.list"]
        peer = {"clientId": "other", "name": "第二个客户端", "scopes": ["project.review", "botrank.delegate"],
                "redirectUri": f"http://localhost:{callback.server_port}/other"}
        print("database", storage_env.get("BOTCAMP_STORAGE_DRIVER","sqlite"), flush=True)
        env = {**storage_env, "PATH": os.environ["PATH"], "HOME": tmp, "BOTCAMP_REMOTE_MCP_CLIENTS": json.dumps([client, peer])}
        api = Path(os.environ.get("MOBILE_QA_API", ROOT / "services/api/dist/index.js")).resolve(strict=True)
        boot = FIXTURE["BOOT"].replace("./services/api/dist/index.js", api.as_uri())
        gateway = subprocess.Popen(["node", "--input-type=module", "-e", boot], cwd=ROOT, env=env,
                                   stdout=subprocess.PIPE, text=True)
        try:
            origin = gateway.stdout.readline().strip()
            assert origin.startswith("http://127.0.0.1:")
            async with async_playwright() as p:
                chrome = await p.chromium.launch(executable_path=shutil.which("chromium"),
                                                 args=["--disable-background-networking"])
                try:
                    print("Chromium", chrome.version, "390px", flush=True)
                    page = await chrome.new_page(viewport={"width": 390, "height": 844})
                    page.set_default_timeout(5000)
                    result = await page.request.post(origin + "/v1/platform/auth/register", headers={"origin": origin},
                        data={"handle": "sdk_owner", "display_name": "测试", "password": secrets.token_hex(16)+"Aa!"})
                    assert result.status == 201
                    await exercise(origin, callback, client, page)
                    if SYNC:
                        async def owner_list(path):
                            reply = await page.request.post(origin + "/v1/platform/" + path,
                                                            headers={"origin": origin}, data={"kind": "list"})
                            assert reply.status == 200
                            return await reply.json()

                        drafts = (await owner_list("memory-sync"))["pending"]
                        assert len(drafts) == 2 and all(d["channel"] == "mcp" for d in drafts)
                        assert {d["source"] for d in drafts} == {"chatgpt", "doubao"}
                        assert (await owner_list("personal-agent"))["items"] == []
                        print("PASS two private drafts after revocation, no archive edits")
                finally:
                    await chrome.close()
        finally:
            gateway.terminate()
            gateway.wait(timeout=10)
            callback.shutdown()


if __name__ == "__main__":
    asyncio.run(asyncio.wait_for(main(), timeout=45))
