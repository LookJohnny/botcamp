"""Two mobile Chromium accounts on an isolated local gateway.

Run after pnpm build: python3 docs/qa/memory-sync-web.py [--postgres].
ChatGPT/Doubao replies are fixtures. Browser edits, share handoff, API writes,
approval, key rotation/revocation and archive reads use real local services.
"""
from contextlib import contextmanager
from importlib import import_module
import json
from pathlib import Path
import tempfile
import time
from urllib.parse import quote, unquote

from playwright.sync_api import expect
from postgres_web import test_storage

m = import_module("mobile-personal-agent")
FIRST = "周六想在杭州找人打网球。🎾"
SECOND = "改成周日上午在杭州打网球。"
LAST = "取消本周的网球安排。"


def item(text, **extra):
    return dict({"op": "add", "kind": "need", "quote": text, "text": text, "basis": "explicit"}, **extra)


def packet(*rows, **extra):
    return dict({"format": "botcamp.sync", "version": 1, "source": "doubao",
                 "coverage": "current", "items": list(rows)}, **extra)


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def sync(scope, name):
    return scope.get_by_test_id("sync-" + name)


def response(info, expected=None):
    reply = info.value
    assert reply.ok, (reply.status, reply.url)
    if expected is not None:
        assert reply.request.post_data_json == expected
    return reply.json()


@contextmanager
def local(page, *notes):
    failures = []

    def inspect(request):
        if any(note in unquote(request.url + (request.post_data or "")) for note in notes):
            failures.append("Local text sent before selection")
        if request.url.endswith(("/v1/platform/memory-sync", "/v1/platform/personal-agent")):
            if request.post_data_json != {"kind": "list"}:
                failures.append("Premature mutation")

    page.on("request", inspect)
    try:
        yield
        assert not failures, failures
    finally:
        page.remove_listener("request", inspect)


def open_sync(page):
    with m.watch(page, "memory-sync", "list") as read:
        page.get_by_test_id("open-memory-sync").click()
    expect(page.get_by_test_id("memory-sync")).to_be_visible()
    return response(read, {"kind": "list"})


def prompt(page):
    source = sync(page, "source")
    mode = sync(page, "mode")
    text = sync(page, "prompt")
    expect(source).to_have_value("chatgpt")
    expect(mode).to_have_value("halfday")
    assert "12 小时" in text.input_value() and "ChatGPT" in text.input_value()
    source.select_option("doubao")
    mode.select_option("scheduled")
    assert all(word in text.input_value() for word in ("豆包", "09:00", "21:00", "12 小时"))
    mode.select_option("once")
    assert '"source":"doubao"' in text.input_value() and "12 小时" not in text.input_value()
    mode.select_option("halfday")
    m.capture(page, "sync-prompt")


def fallback(page):
    # A current withdrawal whose earlier evidence fell outside the window
    # must not disappear behind an ordinary empty-state message.
    change = item(LAST, op="retire", previous=FIRST, at="2026-04-03T09:30+08:00",
                  previousAt="2026-04-03T08:59+08:00")
    with local(page, LAST, FIRST):
        sync(page, "paste").fill(encode(packet(change, now="2026-04-03T21:00+08:00")))
        sync(page, "preview").click()
        expect(sync(page, "partial")).to_contain_text("未处理的修改或撤回")
        expect(sync(page, "clock")).to_contain_text("已排除 1 条")
        expect(sync(page, "preview-item")).to_have_count(0)
        m.click(page, "返回修改")
        assert json.loads(sync(page, "paste").input_value()) == packet(coverage="partial")
    sync(page, "paste").fill(encode(packet(coverage="none")))
    sync(page, "preview").click()
    sync(page, "use-original").click()
    expect(page.get_by_label("本人原话", exact=True)).to_have_value("")
    expect(page.get_by_test_id("personal-memory")).to_have_count(0)
    assert not open_sync(page)["pending"]


def recent(page):
    now = int(time.time())
    messages = [{"role": "user", "content": "过期的发言", "timestamp": now - 13 * 3600},
                {"role": "user", "content": FIRST, "timestamp": now - 120},
                {"role": "user", "content": "时间不明"},
                {"role": "assistant", "content": "助手代答", "timestamp": now - 60}]
    page.get_by_test_id("memory-recent").check()
    page.get_by_label("选择对话文件").set_input_files({
        "name": "chat.json", "mimeType": "application/json", "buffer": encode({"messages": messages}).encode()})
    expect(page.get_by_label("第 1 条内容")).to_have_value(FIRST)
    expect(page.get_by_label("第 2 条内容")).to_have_count(0)
    m.click(page, "返回原文")
    page.get_by_test_id("memory-recent").uncheck()


def overflow(page, label=None):
    # The emoji takes two UTF-16 units per occurrence. A 4,001-unit packet
    # is valid JSON even after adding the final space. Never trim and accept it.
    raw = encode(packet(item(FIRST)))
    valid = raw[:-1] + " " * (4000 - len(raw.encode("utf-16-le")) // 2) + "}"
    field = page.get_by_label(label, exact=True) if label else sync(page, "paste")
    inspect = m.button(page, "在本机整理") if label else sync(page, "preview")
    file = page.get_by_label("选择对话文件") if label else sync(page, "file")
    field.fill(valid)
    field.press("Control+End")
    field.press("Space")
    expect(field).to_have_value(valid + " ")
    inspect.click()
    expect(page.get_by_role("alert").first).to_contain_text("4000")
    expect(field).to_have_value(valid + " ")
    rejected = valid.replace("周六", "周三") + " "
    file.set_input_files({"name": "oversize.json", "mimeType": "application/json", "buffer": rejected.encode()})
    expect(field).to_be_editable()
    expect(page.get_by_role("alert").first).to_contain_text("4000")
    expect(field).to_have_value(valid + " ")
    field.press("Control+z")
    expect(field).to_have_value(valid)
    if label == "AI 摘要":
        field.fill("")
        return
    inspect.click()
    expect(sync(page, "preview-item")).to_have_count(1)
    expect(sync(page, "submit")).to_be_disabled()
    sync(page, "back").click()
    m.click(page.get_by_role("dialog"), "放弃同步")


def share(page, origin):
    reply = packet(item(FIRST, at="2026-04-03T16:00+08:00"),
                   item(m.PRIVATE, at="2026-04-03T07:00+08:00"),
                   item("时间过早的发言", at="2026-04-03T06:59+08:00"), now="2026-04-03T19:00+08:00")
    page.goto("about:blank")
    with m.watch(page, "memory-sync", "list") as inbox:
        page.goto(origin + "/#bc-share=" + quote(encode(reply), safe=""))
    assert not response(inbox)["pending"]
    expect(page).to_have_url(origin + "/")
    expect(sync(page, "clock")).to_contain_text("已排除 1 条")
    rows = sync(page, "preview-item")
    expect(rows).to_have_count(2)
    expect(rows.first).to_contain_text(FIRST)
    expect(rows.last).to_contain_text(m.PRIVATE)
    expect(sync(page, "submit")).to_be_disabled()
    check = rows.first.get_by_role("checkbox")
    check.check()
    original = sync(rows.first, "original")
    original.fill(m.PRIVATE)
    expect(check).not_to_be_checked()
    expect(check).to_be_disabled()
    original.fill(FIRST)
    expect(check).to_be_enabled()
    check.check()
    m.capture(page, "sync-shared")


def stage(page, expected):
    with m.watch(page, "memory-sync", "submit") as submit:
        sync(page, "submit").click()
    result = response(submit, {"kind": "submit", "packet": expected, "confirmed": True})
    assert len(result["pending"]) == 1
    draft = result["pending"][0]
    assert draft["item"] == expected["items"][0]
    expect(sync(page, "draft")).to_have_count(1)
    return draft


def accept(page, draft, previous=None):
    action = dict(kind="decide", id=draft["id"], decision="accept", confirmed=True)
    row = sync(page, "draft")
    button = sync(row, "accept")
    if previous:
        expect(button).to_be_disabled()
        sync(row, "target").select_option(previous["id"])
        action["target"] = {"id": previous["id"], "version": previous["version"]}
    retire = draft["item"]["op"] == "retire"
    if retire:
        with local(page):
            button.click()
            dialog = page.get_by_role("dialog")
            expect(dialog).to_contain_text(previous["text"])
            m.click(dialog, "取消")
            expect(row).to_be_visible()
            button.click()
            button = m.button(dialog, "确认撤回并删除")
            m.capture(page, "sync-confirm-delete")
    with m.watch(page, "memory-sync", "decide") as decision, m.watch(page, "personal-agent", "list") as profile:
        button.click()
    assert response(decision, action)["pending"] == []
    expect(row).to_have_count(0)
    changes = response(profile)["items"]
    sync(page, "back").click()
    saved = page.get_by_test_id("personal-memory")
    if retire:
        assert not changes
        expect(saved).to_have_count(0)
        return None
    assert len(changes) == 1 and changes[0]["scope"] == "private"
    assert changes[0]["text"] == draft["item"]["text"]
    if previous:
        assert changes[0]["id"] == previous["id"] and changes[0]["version"] > previous["version"]
    expect(saved).to_have_count(1)
    expect(saved).to_contain_text(changes[0]["text"])
    return changes[0]


def supplement(page):
    with local(page, SECOND):
        sync(page, "paste").fill(encode(packet(coverage="none")))
        sync(page, "preview").click()
        expect(sync(page, "use-original")).to_be_visible()
        sync(page, "recover").click()
        sync(page, "recover-op").select_option("update")
        sync(page, "recover-previous").fill(FIRST)
        sync(page, "recover-original").fill(FIRST)
        sync(page, "recover-add").click()
        expect(sync(page, "preview-item")).to_have_count(0)
        expect(sync(page, "submit")).to_be_disabled()
        sync(page, "recover-original").fill(SECOND)
        sync(page, "recover-add").click()
        expect(sync(page, "preview-item")).to_contain_text("本人补录")
        expect(sync(page, "submit")).to_be_disabled()
        sync(page, "preview-item").get_by_role("checkbox").check()
    return stage(page, packet(item(SECOND, op="update", previous=FIRST), coverage="partial"))


def correct(page):
    # A changed subject/negation must not prevent manual correction of the original
    # merely because the model copied the correct quote field.
    original = "本周五我不想打网球。"
    with local(page, original):
        sync(page, "paste").fill(encode(packet(item("本周五我想打网球。", quote=original))))
        sync(page, "preview").click()
        rows = sync(page, "preview-item")
        expect(rows.first.get_by_role("checkbox")).to_be_disabled()
        sync(page, "recover").click()
        sync(page, "recover-original").fill(original)
        sync(page, "recover-add").click()
        expect(rows).to_have_count(2)
        expect(rows.last.get_by_role("checkbox")).not_to_be_checked()
        rows.last.get_by_role("checkbox").check()
    draft = stage(page, packet(item(original), coverage="partial"))
    with m.watch(page, "memory-sync", "decide") as dismiss:
        sync(page, "dismiss").click()
    assert response(dismiss, dict(kind="decide", decision="dismiss", id=draft["id"], confirmed=True))["pending"] == []


def connector(page, origin):
    sync(page, "advanced").locator("summary").click()
    sync(page, "connector-source").select_option("doubao")
    sync(page, "days").fill("2")
    def issue():
        sync(page, "issue").click()
        with m.watch(page, "memory-sync", "issue") as issued:
            m.click(page.get_by_role("dialog"), "确认生成")
        issued_key = response(issued, dict(kind="issue", source="doubao", days=2, confirmed=True))["writeKey"]
        assert sync(page, "key").input_value() == issued_key
        return issued_key

    first = issue()
    m.click(page, "隐藏密钥")
    expect(sync(page, "key")).to_have_count(0)
    key = issue()
    assert key != first
    reply = page.request.post(origin + "/v1/memory-sync/inbox", headers={"Authorization": "Bearer " + key},
                              data=packet(item("想找人打台球。")))
    assert reply.status == 202 and reply.json() == {"status": "pending_owner_review"}
    with m.watch(page, "memory-sync", "list") as read:
        sync(page, "refresh").click()
    data = response(read)
    assert "writeKey" not in data and data["pending"][0]["channel"] == "connector"
    expect(sync(page, "key")).to_have_count(0)
    sync(page, "revoke").click()
    with m.watch(page, "memory-sync", "revoke") as revoked:
        m.click(page.get_by_role("dialog"), "确认撤销")
    data = response(revoked, dict(kind="revoke", source="doubao", confirmed=True))
    assert all("connectionExpiresAt" not in row for row in data["sources"])
    expect(sync(page, "revoke")).to_have_count(0)
    expect(sync(page, "draft")).to_have_count(1)
    m.click(page, "清空待核对箱")
    with m.watch(page, "memory-sync", "clear") as cleared:
        m.click(page.get_by_role("dialog"), "确认清空")
    assert not response(cleared)["pending"]
    expect(sync(page, "draft")).to_have_count(0)


def journey(origin, host, guest):
    assert not m.list_memories(host)
    with local(host, FIRST, m.PRIVATE):
        recent(host)
        overflow(host, "AI 摘要")
        m.click(host, "直接用原话")
        overflow(host, "本人原话")
        open_sync(host)
        prompt(host)
        fallback(host)
        overflow(host)
        share(host, origin)
    draft = stage(host, packet(item(FIRST), coverage="partial"))
    assert not m.list_memories(guest)
    assert not open_sync(guest)["pending"]
    m.capture(guest, "sync-guest")
    print("PASS UTF-16 overflow, native undo, prompt modes, clock, local-only review and account isolation")
    first = accept(host, draft)
    open_sync(host)
    second = accept(host, supplement(host), first)
    open_sync(host)
    correct(host)
    connector(host, origin)
    print("PASS private add/update, independent correction, connector submission, revoke and clear")
    retire = packet(item(LAST, op="retire", previous=SECOND))
    with local(host, LAST):
        raw = encode(retire)
        at_boundary = raw + " " * (3999 - len(raw.encode("utf-16-le")) // 2)
        sync(host, "file").set_input_files({
            "name": "retire.json", "mimeType": "application/json", "buffer": at_boundary.encode()})
        sync(host, "preview-item").get_by_role("checkbox").check()
    accept(host, stage(host, retire), second)
    m.click(host, "合作机会")
    assert not m.list_memories(host)
    with m.watch(guest, "memory-sync", "list") as read:
        sync(guest, "refresh").click()
    assert not response(read)["pending"]
    print("PASS explicit withdrawal, cancel, versioned delete, persistence and guest isolation")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="memory-sync-qa-") as tmp:
        with test_storage(tmp) as storage:
            m.run(Path(tmp), storage, journey=journey)
