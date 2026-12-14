"""Mobile personal-agent and two-phone project journeys, no paid or remote calls.

Build first (pnpm build), then run python3 docs/qa/mobile-personal-agent.py
with Playwright and Chromium installed. --postgres uses the same temporary
schema as the other web journeys. Set MOBILE_QA_IMAGES for local screenshots.
Synthetic pasted responses exercise user-assisted operation, not a phone SDK,
native share extension, ChatGPT, Doubao, or another third-party service.
For a separate, real no-charge test, explicitly set MOBILE_QA_LOCAL_MODEL
and MOBILE_QA_LOCAL_PORT for a local OpenAI-compatible model on 127.0.0.1.
This selects managed mode instead of the default manual/import scenarios.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import select
import shutil
import subprocess
import tempfile
from urllib.parse import quote, unquote

from playwright.sync_api import expect, sync_playwright
from postgres_web import test_storage

CLI = Path(__file__).resolve().parents[2] / "services/api/dist/cli.js"
PRIVATE = "本机草稿不应上传QA"
GOAL = "杭州周六上午找网球搭子，3.5级，只打单打，水平差0.5以内"
PLAN = "青禾写试用任务，海星写报名流程。"
HOST_DRAFT = "邀请团队分组试用协作工具，并收集回访反馈。参考编号 " + "BC" * 80
GUEST_DRAFT = "开放报名并按场次招募五支团队。"
DELIVERY = "工作坊方案\n\n" + HOST_DRAFT + "\n\n" + GUEST_DRAFT
REVIEW = "双方负责内容齐全，建议先开放下周六的报名。"


def button(scope, name):
    return scope.get_by_role("button", name=name, exact=True)


def click(scope, *labels):
    for label in labels:
        button(scope, label).click()


def capture(page, name):
    if "MOBILE_QA_IMAGES" in os.environ:
        directory = Path(os.environ["MOBILE_QA_IMAGES"])
        directory.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=directory / (name + ".png"), animations="disabled")
    overflow = page.locator("body, .v55-home, .v55-scroll, .v55-sheet, .v55-panel").evaluate_all(
        """els => els.filter(e=>e.clientWidth && e.scrollWidth > e.clientWidth+1)
        .map(e=>[e.className,e.clientWidth,e.scrollWidth])""")
    assert not overflow, (name, overflow)


def enroll(browser, origin, name, width, errors, password):
    page = browser.new_page(viewport={"width": width, "height": 844},
                            reduced_motion="reduce", is_mobile=True, has_touch=True,
                            service_workers="block")
    page.set_default_timeout(8500)
    page.on("pageerror", lambda err: errors.append(str(err)))

    def local_only(route):
        request = route.request
        if not request.url.startswith(origin + "/"):
            errors.append("Unexpected remote request")
            route.abort()
            return
        if PRIVATE in unquote(request.url + (request.post_data or "")):
            errors.append("Unselected notes reached a network request")
            route.abort()
            return
        route.continue_()

    page.route("**/*", local_only)
    page.goto(origin)
    click(page, "注册新账号")
    page.get_by_test_id("register-handle-input").fill(name)
    page.get_by_test_id("register-name-input").fill(name)
    page.get_by_test_id("register-password-input").fill(password)
    page.get_by_test_id("register-submit-btn").click()
    page.get_by_test_id("open-botrank").wait_for()
    if page.get_by_test_id("first-run-skip-btn").is_visible():
        page.get_by_test_id("first-run-skip-btn").click()
    if page.get_by_test_id("toast-close-btn").is_visible():
        page.get_by_test_id("toast-close-btn").click()
    assert page.evaluate("window.innerWidth") == width
    return page


def watch(page, name, kind):
    return page.expect_response(lambda res: res.request.method == "POST"
                                and res.url.endswith("/v1/platform/" + name)
                                and res.request.post_data_json.get("kind") == kind)


def list_memories(page):
    with watch(page, "personal-agent", "list") as response:
        page.get_by_test_id("open-personal-agent").click()
    assert response.value.ok
    expect(page.get_by_test_id("personal-agent")).to_be_visible()
    return response.value.json()["items"]


def remember(page):
    # Construct a real share URL like the native extensions. Only the two
    # editable statements are useful. The foreign scope is never permission.
    summary = json.dumps({"items": [
        {"kind": "need", "text": GOAL + "。", "basis": "explicit", "scope": "matching"},
        {"kind": "interest", "text": PRIVATE + " & + # % 🚲", "basis": "inferred"},
    ]}, ensure_ascii=False)
    text = page.get_by_role("textbox", name="AI 摘要", exact=True)
    origin = page.url.split("#", 1)[0].rstrip("/")
    shared = origin + "/#bc-share=" + quote(summary, safe="")
    premature = []

    def guard(request):
        if GOAL in unquote(request.url + (request.post_data or "")):
            premature.append("Shared text left the browser before selection")
        if request.url.endswith("/v1/platform/personal-agent") and request.post_data_json["kind"] != "list":
            premature.append("The importer tried to write before confirmation")

    page.on("request", guard)
    # Begin with an existing synthetic login and a cold document.
    page.goto("about:blank")
    with watch(page, "personal-agent", "list") as initial:
        page.goto(shared)
    assert initial.value.ok and not initial.value.json()["items"]
    expect(page).to_have_url(origin + "/")
    expect(text).to_have_value(summary)
    expect(page.get_by_label("来源助手")).to_have_value("手机分享")
    page.get_by_label("来源助手").select_option("豆包")
    click(page, "复制提示词")
    expect(page.get_by_label("提示词", exact=True)).to_have_value(re.compile("来源为 豆包"))
    capture(page, "import")
    click(page, "在本机整理")
    expect(page.get_by_label("保存第 1 条")).not_to_be_checked()
    expect(page.get_by_label("保存第 2 条")).not_to_be_checked()
    expect(button(page, "保存到私有档案")).to_be_disabled()
    expect(page.get_by_label("第 2 条内容")).to_have_value(re.compile(re.escape(PRIVATE)))
    expect(page.get_by_text("待核对", exact=True)).to_be_visible()
    page.get_by_label("第 1 条内容").fill(GOAL)
    page.get_by_label("保存第 1 条").check()
    capture(page, "review")
    page.remove_listener("request", guard)
    assert not premature, premature
    with watch(page, "personal-agent", "save") as save:
        click(page, "保存到私有档案")
    assert save.value.ok
    assert "no-store" in save.value.headers.get("cache-control", "")
    saved = save.value.request.post_data_json
    assert saved["confirmed"] and len(saved["items"]) == 1
    assert saved["items"][0] == dict(text=GOAL, scope="private", kind="need", source="豆包",
                                      basis="explicit", days=30)
    expect(page.get_by_test_id("personal-memory")).to_have_count(1)
    expect(button(page, "去匹配")).not_to_be_visible()
    expect(page.get_by_test_id("personal-memory")).to_contain_text("未经平台核验")
    capture(page, "private")
    print("PASS cold share, UTF-8 fragment removed, edited selection saved privately")
    return save.value.json()["items"][0]


def memories(origin, host, guest):
    record = remember(host)
    assert not list_memories(guest)
    expect(guest.get_by_role("textbox", name="AI 摘要", exact=True)).to_have_value("")
    click(guest, "合作机会")
    click(host, "合作机会")
    assert list_memories(host) == [record]
    with watch(host, "personal-agent", "replace") as grant:
        confirm(host, "允许匹配", "确认允许匹配")
    assert grant.value.ok
    approved = grant.value.json()["items"][0]
    assert approved["scope"] == "matching" and approved["version"] > record["version"]
    assert approved["id"] == record["id"]
    click(host, "去匹配")
    expect(host.get_by_label("匹配需求", exact=True)).to_have_value(GOAL)
    with watch(host, "botrank", "preview") as preview:
        click(host, "整理匹配条件")
    assert preview.value.ok
    ref = preview.value.request.post_data_json["personalRef"]
    assert ref == dict(id=approved["id"], version=approved["version"])
    draft = host.get_by_test_id("rank-preview")
    expect(draft).to_be_visible()
    expect(draft.locator("input[type=checkbox]:checked")).to_have_count(0)
    draft.get_by_label("展示昵称").fill("杭城单打")
    draft.get_by_label("公开简介").fill("周六网球练习")
    with watch(host, "botrank", "publish") as deployed:
        click(draft, "确认发布并匹配")
    assert deployed.value.ok and len(deployed.value.json()["intents"]) == 1
    expect(host.get_by_test_id("rank-active")).to_contain_text("周六网球练习")
    capture(host, "rank")
    click(host, "AI 档案")
    with watch(host, "personal-agent", "replace") as revoke:
        confirm(host, "撤回授权", "确认撤回")
    assert revoke.value.ok and revoke.value.json()["items"][0]["scope"] == "private"
    expect(button(host, "去匹配")).not_to_be_visible()
    click(host, "合作机会")
    with watch(host, "botrank", "list") as response:
        host.get_by_test_id("open-botrank").click()
    assert response.value.ok and response.value.json()["intents"] == []
    expect(host.get_by_label("匹配需求", exact=True)).to_have_value("")
    click(host, "合作机会")
    print("PASS cross-account isolation, explicit matching grant, version binding, publication and withdrawal")

    more = "我负责 KV Cache 优化，使用 vLLM，显存占用降低 18%。"
    with watch(host, "personal-agent", "list") as same_page:
        host.goto(origin + "/#bc-share=" + quote(more, safe=""))
    assert same_page.value.ok
    expect(host).to_have_url(origin + "/")
    expect(host.get_by_role("textbox", name="AI 摘要", exact=True)).to_have_value(more)
    click(host, "在本机整理")
    host.get_by_label("保存第 1 条").check()
    click(host, "保存到私有档案")
    cards = host.get_by_test_id("personal-memory")
    expect(cards).to_have_count(2)
    added = cards.filter(has_text=more)
    expect(added).to_contain_text("工作经历")
    expect(added).to_contain_text("助手推断")
    click(added, "编辑")
    edit = host.get_by_role("dialog")
    edit.get_by_label("有效天数").fill("7")
    edit.get_by_label("依据").select_option("explicit")
    with watch(host, "personal-agent", "replace") as edited:
        click(edit, "保存修改")
    assert edited.value.ok
    item = next(i for i in edited.value.json()["items"] if i["text"] == more)
    assert item["basis"] == "explicit" and item["days"] == 7
    expect(added).to_contain_text("本人表达")
    click(added, "删除")
    click(host.get_by_role("dialog"), "确认删除")
    expect(cards).to_have_count(1)
    confirm(host, "清空档案", "确认清空")
    expect(cards).to_have_count(0)
    click(host, "合作机会")
    assert not list_memories(host)
    expect(host.get_by_role("textbox", name="AI 摘要", exact=True)).to_have_value("")
    click(host, "合作机会")
    print("PASS second share, incremental import, correction, deletion and durable clearing")


def publish(page, host):
    click(page, "起草目标")
    dialog = page.get_by_role("dialog")
    dialog.get_by_placeholder("一起完成什么？").fill("产品增长" if host else "组织实操课")
    dialog.get_by_label("我能提供").fill("试用产品" if host else "社群成员")
    dialog.get_by_label("我希望得到").fill("试用团队" if host else "实操课题")
    dialog.get_by_label("可投入时间").fill("本周")
    dialog.get_by_label("项目化名").fill("产品方" if host else "活动方")
    click(dialog, "活动共创", "设置分享")
    dialog.get_by_label("接收范围").select_option("members")
    dialog.get_by_label("允许双方助手用规则预先核对合作条件").check()
    click(dialog, "预览分享")
    dialog.get_by_label("我同意按以上范围和期限分享").check()
    click(dialog, "确认发布")
    expect(dialog).not_to_be_visible()


def refresh(page):
    with page.expect_response(lambda res: res.request.method == "GET"
                              and "/v1/platform/collaboration" in res.url) as response:
        click(page, "刷新合作机会")
    assert response.value.ok
    expect(button(page, "刷新合作机会")).to_be_enabled()
    return response.value.json()


def confirm(page, action, label):
    dialog = page.get_by_role("dialog")
    click(page, action)
    click(dialog, label)
    expect(dialog).not_to_be_visible()


def begin(host, guest):
    publish(host, True)
    publish(guest, False)
    for page in (host, guest):
        view = refresh(page)
        assert not view["devices"] and not view["bots"]
        expect(page.get_by_test_id("opportunity-card")).to_contain_text("规则核对通过")
    click(host, "邀请一起做")
    click(host.get_by_role("dialog"), "发出邀请")
    expect(button(host, "撤回邀请")).to_be_visible()
    refresh(guest)
    guest.get_by_role("button", name=re.compile("^邀请与项目")).click()
    guest.locator(".v55-list-item").filter(has_text="待回应").click()
    confirm(guest, "接受邀请", "接受邀请")
    refresh(host)
    print("PASS unpaired accounts matched, invitation sent and accepted")


def grant(page):
    click(page, "授权我的助手")
    dialog = page.get_by_role("dialog")
    dialog.get_by_label("手机手动回传").check()
    dialog.get_by_label("仅授权我方助手在以上范围执行").check()
    click(dialog, "确认本轮授权")
    expect(dialog).not_to_be_visible()


def propose(host, guest):
    host.get_by_label("群聊", exact=True).fill("@青禾 @海星 一起制定实操活动的试用和报名方案。")
    click(host, "发到群里")
    grant(host)
    current = refresh(guest)["projects"][0]
    assert current["phase"] == "proposal" and not current.get("manualStep")
    grant(guest)
    refresh(host)


def submit(page, text, *requirements):
    prompt = page.get_by_label("本步提示词")
    expect(prompt).to_be_visible()
    for requirement in requirements:
        assert json.dumps(requirement, ensure_ascii=False)[1:-1] in prompt.input_value(), requirement
    page.get_by_label("本步正文").fill(text)
    with page.expect_response(lambda res: res.request.method == "POST"
                              and "/v1/platform/collaboration" in res.url
                              and res.request.post_data_json["kind"] == "submit-step") as response:
        click(page, "确认提交本步")
    assert response.value.ok, response.value.status
    return response.value.json()["projects"][0]


def projects(host, guest):
    begin(host, guest)
    propose(host, guest)
    expect(host.get_by_label("本步提示词")).to_be_visible()
    confirm(guest, "撤回授权", "撤回授权")
    for page in (host, guest):
        project = refresh(page)["projects"][0]
        assert project["phase"] == "stopped" and not project.get("manualStep")
        expect(page.get_by_label("本步正文")).not_to_be_visible()
    print("PASS withdrawal stopped both phones before execution")
    propose(host, guest)
    submit(host, PLAN, "实操活动")
    capture(host, "manual-step")
    submit(host, HOST_DRAFT, PLAN)
    early = refresh(guest)["projects"][0]
    assert HOST_DRAFT not in json.dumps(early, ensure_ascii=False)
    submit(guest, GUEST_DRAFT, PLAN)
    refresh(host)
    submit(host, DELIVERY, HOST_DRAFT, GUEST_DRAFT)
    refresh(guest)
    submit(guest, REVIEW, DELIVERY)
    digest = hashlib.sha256(DELIVERY.encode()).hexdigest()
    for page in (host, guest):
        project = refresh(page)["projects"][0]
        assert project["phase"] == "review"
        assert project["artifact"]["hash"] == digest
        assert project["artifact"]["review"] == REVIEW
        expect(button(page, "下载成果")).not_to_be_visible()
    confirm(host, "我确认这一版", "确认 v1")
    assert refresh(guest)["projects"][0]["phase"] == "review"
    expect(button(guest, "下载成果")).not_to_be_visible()
    confirm(guest, "我确认这一版", "确认 v1")
    for page in (host, guest):
        project = refresh(page)["projects"][0]
        assert project["phase"] == "delivered"
        assert not project.get("manualStep") and not project.get("myGrant")
        expect(page.locator(".v55-artifact")).to_contain_text("双方已确认同一版本")
        with page.expect_download() as download:
            click(page, "下载成果")
        assert download.value.path().read_bytes() == DELIVERY.encode()
    guest.locator(".v55-artifact").scroll_into_view_if_needed()
    capture(guest, "manual-delivery")
    print("PASS five steps, private draft, dual approval, byte-identical downloads", digest)


def managed_project(host, guest):
    """Exercise the site model only when the test operator opted into a loopback port."""
    begin(host, guest)
    host.get_by_label("群聊", exact=True).fill(
        "@青禾 @海星 周六线上实操活动，青禾负责试用，海星负责报名。"
        "完成一条30字左右的活动通知，必须有周六、试用和报名。每步不超过160字。")
    click(host, "发到群里")
    for who, limit in ((host, 3), (guest, 2)):
        refresh(who)
        click(who, "授权我的助手")
        dialog = who.get_by_role("dialog")
        dialog.get_by_label("由站点模型自动处理").check()
        expect(dialog).to_contain_text("最多 " + str(limit) + " 次")
        expect(dialog).to_contain_text(os.environ["MOBILE_QA_LOCAL_MODEL"])
        expect(button(dialog, "确认本轮授权")).to_be_disabled()
        dialog.get_by_label("仅授权我方助手在以上范围执行").check()
        click(dialog, "确认本轮授权")
        expect(dialog).not_to_be_visible()
    # Both phones leave the site. A read-only local observer uses the synthetic
    # host's browser context to check the project, without an active Web app.
    origin = host.url.split("#", 1)[0].rstrip("/")
    for page in (host, guest):
        page.goto("about:blank")
    seen = []
    for _ in range(105):
        host.wait_for_timeout(5000)
        response = host.request.get(origin + "/v1/platform/collaboration", max_redirects=0)
        assert response.ok, response.status
        project = response.json()["projects"][0]
        if not seen or seen[-1] != project["phase"]:
            seen.append(project["phase"])
            print("Managed project", seen[-1], flush=True)
        if project["phase"] in ("review", "stopped"):
            break
    assert project["phase"] == "review", (seen, project["messages"][-1]["text"])
    artifact = project["artifact"]
    assert len(artifact["contributions"]) == 2
    assert all(c["method"] == "managed" and c["text"] for c in artifact["contributions"])
    assert artifact["review"] and all(w in artifact["text"] for w in ("周六", "试用", "报名")), artifact["text"]
    assert artifact["hash"] == hashlib.sha256(artifact["text"].encode()).hexdigest()
    assert 18 <= len(artifact["text"]) <= 42, artifact["text"]
    assert not re.search(r"https?://|www\.|example\.", artifact["text"], re.I), artifact["text"]
    print("Local model generated", len(artifact["text"]), "characters", artifact["text"])
    for page in (host, guest):
        page.goto(origin)
        expect(page.get_by_test_id("opportunity-card")).to_be_visible()
        click(page, "打开项目群")
        expect(page.locator(".v55-artifact .v55-report")).to_have_text(artifact["text"])
        confirm(page, "我确认这一版", "确认 v1")
    for page in (host, guest):
        project = refresh(page)["projects"][0]
        assert project["phase"] == "delivered" and project["artifact"]["hash"] == artifact["hash"]
        with page.expect_download() as download:
            click(page, "下载成果")
        assert download.value.path().read_bytes() == artifact["text"].encode()
    guest.locator(".v55-artifact").scroll_into_view_if_needed()
    capture(guest, "site-model-delivery")
    print("PASS local site model, five steps, no paired device, both approvals and downloads", artifact["hash"])


def logout(page):
    page.get_by_test_id("rail-settings-btn").click()
    page.get_by_test_id("open-account-security-btn").click()
    with page.expect_response(lambda r: r.url.endswith("/v1/platform/auth/logout")) as response:
        page.get_by_test_id("security-logout-btn").click()
    assert response.value.ok and response.value.json()["revoked"]
    expect(button(page, "注册新账号")).to_be_visible()


def login_handoff(page, origin, password):
    # Accept a fresh share while logged out, then discard it. Nothing from the
    # previous principal may be restored after logging in as a different person.
    initial = "我的新需求，寻找杭州活动资源。"
    page.goto(origin + "/#bc-share=" + quote(initial))
    expect(page).to_have_url(origin + "/")
    expect(page.get_by_test_id("personal-agent")).not_to_be_visible()
    page.get_by_test_id("login-handle-input").fill("phone_partner")
    page.get_by_test_id("login-password-input").fill(password)
    with watch(page, "personal-agent", "list") as current:
        page.get_by_test_id("login-submit-btn").click()
    assert current.value.ok and not current.value.json()["items"]
    expect(page.get_by_role("textbox", name="AI 摘要", exact=True)).to_have_value(initial)
    expect(page.get_by_test_id("personal-agent")).to_contain_text("phone_partner")
    confirm(page, "合作机会", "放弃导入")
    assert not list_memories(page)
    expect(page.get_by_role("textbox", name="AI 摘要", exact=True)).to_have_value("")
    click(page, "合作机会")
    page.goto(origin + "/#bc-share=%zz")
    expect(page).to_have_url(origin + "/")
    expect(page.get_by_text(re.compile("未收到有效的分享文本"))).to_be_visible()
    expect(page.get_by_test_id("personal-agent")).not_to_be_visible()
    print("PASS pre-login handoff, account switch, discard and invalid fragment rejection")


def run(root, storage, *, journey=None):
    env = dict(HOME=str(root), PATH=os.environ["PATH"], NODE_ENV="production",
               HOST="127.0.0.1", PORT="0", BOTCAMP_DISABLE_DEMO_SEED="true")
    env.update(storage or {"BOTCAMP_PLATFORM_DB_PATH": str(root / "test.sqlite")})
    managed = journey is None and bool(os.getenv("MOBILE_QA_LOCAL_MODEL") or os.getenv("MOBILE_QA_LOCAL_PORT"))
    if managed:
        env["BOTCAMP_PROJECT_LOCAL_MODEL"] = os.environ["MOBILE_QA_LOCAL_MODEL"]
        env["BOTCAMP_PROJECT_LOCAL_PORT"] = os.environ["MOBILE_QA_LOCAL_PORT"]
    proc = subprocess.Popen(["node", str(CLI)], env=env, cwd=root, stdout=subprocess.PIPE, text=True)
    try:
        if not select.select([proc.stdout], [], [], 20)[0]:
            raise TimeoutError("Test gateway startup")
        origin = json.loads(proc.stdout.readline())["url"]
        assert origin.startswith("http://127.0.0.1:")
        with sync_playwright() as engine:
            browser = engine.chromium.launch(executable_path=shutil.which("chromium"))
            errors = []
            try:
                guest_password = secrets.token_hex(16)
                host = enroll(browser, origin, "phone_creator", 390, errors, secrets.token_hex(16))
                guest = enroll(browser, origin, "phone_partner", 360, errors, guest_password)
                if journey is not None:
                    journey(origin, host, guest)
                elif managed:
                    managed_project(host, guest)
                else:
                    memories(origin, host, guest)
                    projects(host, guest)
                logout(host)
                if journey is None and not managed:
                    login_handoff(host, origin, guest_password)
                assert not errors, errors
                print("PASS zero page errors, no external requests or raw notes detected")
            except Exception:
                if errors:
                    print("Browser errors", errors)
                for i, ctx in enumerate(browser.contexts):
                    if ctx.pages:
                        capture(ctx.pages[0], f"failed-{i}")
                raise
            finally:
                browser.close()
    finally:
        proc.terminate()
        proc.wait(timeout=15)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="mobile-agent-qa-") as tmp:
        with test_storage(tmp) as storage:
            run(Path(tmp), storage)
