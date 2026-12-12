#!/usr/bin/env python3
"""
BotCamp V54 / Step G3-10 Zero-Dependency Python 3 A2A + Reverse MCP SDK.

Uses ONLY Python 3 standard library modules (`urllib.request`, `urllib.parse`,
`urllib.error`, `json`, `hmac`, `hashlib`, `uuid`, `argparse`).

Security invariants:
  - Credentials are NEVER accepted via CLI arguments (read only from
    `BOTCAMP_A2A_TOKEN` / `BOTCAMP_REVERSE_MCP_TOKEN` environment variables).
  - HTTP redirects are blocked (`_NoRedirectHandler`) so `Authorization`
    headers are never forwarded across origins.

Live end-to-end closed-loop CLI verification:
    python3 examples/sdk-python/a2a_client.py --self-test http://127.0.0.1:4100
"""

from __future__ import annotations

import argparse
import base64
import codecs
import hashlib
import hmac
import json
import os
import secrets
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass
from typing import Any, Dict, Iterable, Iterator, List, Mapping, Optional, Sequence

_ASCII_HEX_CHARS = frozenset("0123456789abcdefABCDEF")


class A2ASdkError(RuntimeError):
    """Structured error raised by BotCampA2AClient."""

    def __init__(
        self,
        message: str,
        status_code: int = 500,
        error_code: str = "A2A_SDK_ERROR",
        rpc_code: Optional[int] = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.error_code = error_code
        self.rpc_code = rpc_code


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Rejects all HTTP 3xx redirects so Authorization headers never cross origins."""

    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> Optional[urllib.request.Request]:
        raise urllib.error.HTTPError(
            req.full_url,
            code,
            f"Unexpected HTTP {code} redirect refused by A2A SDK",
            headers,
            fp,
        )


def _is_loopback_base_url(base_url: str) -> bool:
    try:
        host = (urllib.parse.urlsplit(base_url).hostname or "").lower()
    except ValueError:
        return False
    return host in ("127.0.0.1", "localhost", "::1")


def _build_no_redirect_opener(base_url: str = "") -> urllib.request.OpenerDirector:
    if _is_loopback_base_url(base_url):
        return urllib.request.build_opener(
            urllib.request.ProxyHandler({}),
            _NoRedirectHandler(),
        )
    return urllib.request.build_opener(_NoRedirectHandler())


@dataclass(frozen=True)
class SseFrame:
    event_id: Optional[str]
    event: str
    data: Dict[str, Any]
    raw_data: str


class _SseIncrementalParser:
    def __init__(self) -> None:
        self._last_event_id: Optional[str] = None
        self._event_name: str = "message"
        self._data_lines: List[str] = []

    def feed_line(self, raw_line: str) -> Optional[SseFrame]:
        line = raw_line[:-1] if raw_line.endswith("\r") else raw_line
        if line == "":
            return self.flush_event()
        if line.startswith(":"):
            return None
        if ":" in line:
            field, value = line.split(":", 1)
            if value.startswith(" "):
                value = value[1:]
        else:
            field = line
            value = ""

        if field == "id":
            if "\0" not in value:
                self._last_event_id = value if value else None
        elif field == "event":
            self._event_name = value or "message"
        elif field == "data":
            self._data_lines.append(value)
        return None

    def flush_event(self) -> Optional[SseFrame]:
        if not self._data_lines:
            self._event_name = "message"
            return None
        raw_data = "\n".join(self._data_lines)
        event_name = self._event_name
        self._data_lines = []
        self._event_name = "message"

        if raw_data == "[DONE]":
            return None

        parsed_obj: Dict[str, Any] = {"raw": raw_data}
        try:
            candidate = json.loads(raw_data)
            if isinstance(candidate, dict):
                if candidate.get("jsonrpc") == "2.0":
                    if candidate.get("error") is not None:
                        err = (
                            candidate["error"]
                            if isinstance(candidate["error"], dict)
                            else {}
                        )
                        raise A2ASdkError(
                            str(err.get("message", "SSE JSON-RPC error")),
                            status_code=400,
                            error_code="SSE_JSONRPC_ERROR",
                            rpc_code=(
                                int(err["code"])
                                if isinstance(err.get("code"), int)
                                else None
                            ),
                        )
                    if isinstance(candidate.get("result"), dict):
                        parsed_obj = dict(candidate["result"])
                    else:
                        parsed_obj = dict(candidate)
                else:
                    parsed_obj = dict(candidate)
        except ValueError:
            pass

        return SseFrame(
            event_id=self._last_event_id,
            event=event_name,
            data=parsed_obj,
            raw_data=raw_data,
        )


def parse_sse_frames(raw_stream_text: str) -> List[SseFrame]:
    """
    Parses W3C `text/event-stream` text into structured `SseFrame` objects.
    Preserves persistent `last_event_id` across events and ignores incomplete trailing lines.
    """
    normalized = raw_stream_text.replace("\r\n", "\n").replace("\r", "\n")
    lines = normalized.split("\n")
    complete_lines = lines[:-1]
    parser = _SseIncrementalParser()
    frames: List[SseFrame] = []

    for line in complete_lines:
        frame = parser.feed_line(line)
        if frame is not None:
            frames.append(frame)

    return frames


def iter_sse_byte_lines(
    byte_chunks: Iterable[bytes],
    *,
    stop_on_final: bool = True,
) -> Iterator[SseFrame]:
    """Incrementally yields `SseFrame` items from a live HTTP response stream (handling split UTF-8, CRLF & CR-only chunks)."""
    parser = _SseIncrementalParser()
    decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
    carry = ""

    def consume_text(chunk_text: str, is_eof: bool) -> List[SseFrame]:
        nonlocal carry
        out: List[SseFrame] = []
        merged = carry + chunk_text
        held_cr = False
        if not is_eof and merged.endswith("\r"):
            merged = merged[:-1]
            held_cr = True
        normalized = merged.replace("\r\n", "\n").replace("\r", "\n")
        parts = normalized.split("\n")
        carry = parts.pop() + ("\r" if held_cr else "")
        for line in parts:
            frame = parser.feed_line(line)
            if frame is not None:
                out.append(frame)
        return out

    for raw_bytes in byte_chunks:
        text = decoder.decode(raw_bytes, final=False)
        if not text:
            continue
        for frame in consume_text(text, False):
            yield frame
            if stop_on_final and frame.data.get("final") is True:
                return

    tail_text = decoder.decode(b"", final=True)
    if tail_text or carry.endswith("\r"):
        for frame in consume_text(tail_text, True):
            yield frame


def verify_a2a_webhook_signature(
    raw_body: bytes | str,
    signature_header: str,
    webhook_secret: str,
) -> bool:
    """Verifies `x-botcamp-a2a-signature` HMAC-SHA256 webhook signature in constant time."""
    clean_sig = signature_header.strip()
    if clean_sig.lower().startswith("sha256="):
        clean_sig = clean_sig[7:]
    if (
        len(clean_sig) != 64
        or not webhook_secret
        or not all(ch in _ASCII_HEX_CHARS for ch in clean_sig)
    ):
        return False
    body_bytes = (
        raw_body.encode("utf-8") if isinstance(raw_body, str) else raw_body
    )
    expected = hmac.new(
        webhook_secret.encode("utf-8"), body_bytes, hashlib.sha256
    ).hexdigest()
    return hmac.compare_digest(expected, clean_sig.lower())


class BotCampA2AClient:
    """Zero-dependency Python 3 client for BotCamp Forward A2A & Reverse MCP."""

    def __init__(
        self,
        base_url: str,
        *,
        bearer_token: str = "",
        obo_grant_jws: str = "",
        reverse_mcp_token: str = "",
        local_bridge_secret: str = "",
        lease_epoch: int = 0,
        trace_id: str = "",
        timeout_seconds: float = 15.0,
    ) -> None:
        self._base_url = base_url.strip().rstrip("/")
        self._bearer_token = bearer_token.strip()
        self._obo_grant_jws = obo_grant_jws.strip()
        self._reverse_mcp_token = reverse_mcp_token.strip()
        self._local_bridge_secret = local_bridge_secret.strip()
        self._lease_epoch = max(0, int(lease_epoch))
        self._trace_id = trace_id.strip()
        self._timeout_seconds = max(0.5, float(timeout_seconds))
        self._opener = _build_no_redirect_opener(self._base_url)
        self._task_context: Dict[str, Dict[str, str]] = {}
        self._known_secrets: set[str] = set()
        for s in (
            self._bearer_token,
            self._obo_grant_jws,
            self._reverse_mcp_token,
            self._local_bridge_secret,
        ):
            if len(s) >= 6:
                self._known_secrets.add(s)

    def set_bearer_token(self, token: str, obo_grant_jws: Optional[str] = None) -> None:
        self._bearer_token = token.strip()
        if len(self._bearer_token) >= 6:
            self._known_secrets.add(self._bearer_token)
        if obo_grant_jws is not None:
            self._obo_grant_jws = obo_grant_jws.strip()
            if len(self._obo_grant_jws) >= 6:
                self._known_secrets.add(self._obo_grant_jws)

    def set_reverse_mcp_grant(
        self, reverse_mcp_token: str, lease_epoch: Optional[int] = None
    ) -> None:
        self._reverse_mcp_token = reverse_mcp_token.strip()
        if len(self._reverse_mcp_token) >= 6:
            self._known_secrets.add(self._reverse_mcp_token)
        if lease_epoch is not None:
            self._lease_epoch = max(0, int(lease_epoch))

    def _remember_task_context(
        self, task: Dict[str, Any], fallback_bot_handle: Optional[str] = None
    ) -> Dict[str, Any]:
        task_id = str(task.get("id") or "")
        if task_id:
            prev = self._task_context.get(task_id, {})
            session_id = str(task.get("sessionId") or prev.get("session_id") or "")
            bot_handle = str(
                task.get("targetBotHandle")
                or fallback_bot_handle
                or prev.get("bot_handle")
                or ""
            )
            ctx: Dict[str, str] = {}
            if session_id:
                ctx["session_id"] = session_id
            if bot_handle:
                ctx["bot_handle"] = bot_handle
            self._task_context[task_id] = ctx
        return task

    def _redact(self, text: str) -> str:
        clean = text
        for secret in self._known_secrets:
            if len(secret) >= 6 and secret in clean:
                clean = clean.replace(secret, "[REDACTED_TOKEN]")
        return clean

    def _forward_headers(
        self,
        has_body: bool,
        extra: Optional[Mapping[str, str]] = None,
    ) -> Dict[str, str]:
        headers: Dict[str, str] = {}
        if has_body:
            headers["Content-Type"] = "application/json"
        if self._bearer_token:
            headers["Authorization"] = f"Bearer {self._bearer_token}"
        if self._obo_grant_jws:
            headers["x-a2a-obo-grant"] = self._obo_grant_jws
        if self._trace_id:
            headers["x-trace-id"] = self._trace_id
        if extra:
            headers.update(extra)
        return headers

    def _reverse_headers(self, has_body: bool) -> Dict[str, str]:
        if not self._reverse_mcp_token and not self._local_bridge_secret:
            raise A2ASdkError(
                "Reverse MCP calls require an explicit reverse_mcp_token or local_bridge_secret.",
                status_code=401,
                error_code="MISSING_REVERSE_MCP_GRANT",
            )
        headers: Dict[str, str] = {
            "x-lease-epoch": str(self._lease_epoch),
            "x-runner-lease-epoch": str(self._lease_epoch),
        }
        if has_body:
            headers["Content-Type"] = "application/json"
        if self._reverse_mcp_token:
            headers["Authorization"] = f"Bearer {self._reverse_mcp_token}"
        if self._local_bridge_secret:
            headers["x-botcamp-bridge-secret"] = self._local_bridge_secret
        if self._trace_id:
            headers["x-trace-id"] = self._trace_id
        return headers

    def _open_response(
        self,
        method: str,
        path: str,
        *,
        headers: Mapping[str, str],
        body: Optional[Dict[str, Any]] = None,
    ) -> Any:
        url = f"{self._base_url}{path}"
        data_bytes = (
            json.dumps(body).encode("utf-8") if body is not None else None
        )
        req = urllib.request.Request(
            url,
            data=data_bytes,
            headers=dict(headers),
            method=method.upper(),
        )
        try:
            return self._opener.open(req, timeout=self._timeout_seconds)
        except urllib.error.HTTPError as http_err:
            err_text = (
                http_err.read().decode("utf-8", errors="replace")
                if http_err.fp is not None
                else ""
            )
            err_code = f"HTTP_{http_err.code}"
            err_msg = (
                http_err.msg
                if "redirect refused" in str(http_err.msg)
                else f"Request {method} {path} failed with HTTP {http_err.code}."
            )
            try:
                parsed_err = json.loads(err_text)
                if isinstance(parsed_err, dict) and isinstance(
                    parsed_err.get("error"), dict
                ):
                    inner = parsed_err["error"]
                    if isinstance(inner.get("code"), str):
                        err_code = inner["code"]
                    if isinstance(inner.get("message"), str):
                        err_msg = inner["message"]
            except ValueError:
                pass
            raise A2ASdkError(
                self._redact(str(err_msg)),
                status_code=int(http_err.code),
                error_code=self._redact(str(err_code)),
            ) from None
        except urllib.error.URLError as url_err:
            raise A2ASdkError(
                self._redact(str(url_err.reason)),
                status_code=503,
                error_code="NETWORK_ERROR",
            ) from None

    def _request_json(
        self,
        method: str,
        path: str,
        *,
        headers: Mapping[str, str],
        body: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        with self._open_response(
            method, path, headers=headers, body=body
        ) as resp:
            text = resp.read().decode("utf-8", errors="replace")
        if not text.strip():
            raise A2ASdkError(
                f"Empty JSON response from {path}.",
                status_code=502,
                error_code="INVALID_JSON_RESPONSE",
            )
        try:
            parsed = json.loads(text)
        except ValueError:
            raise A2ASdkError(
                f"Malformed JSON response from {path}.",
                status_code=502,
                error_code="INVALID_JSON_RESPONSE",
            ) from None
        if not isinstance(parsed, dict):
            raise A2ASdkError(
                f"Expected JSON object from {path}.",
                status_code=502,
                error_code="INVALID_JSON_RESPONSE",
            )
        return parsed

    # ─── Pillar 2: Agent Card Discovery & Directory ───────────────────────────

    def discover_gateway_card(self) -> Dict[str, Any]:
        try:
            return self._request_json(
                "GET",
                "/.well-known/agent.json",
                headers=self._forward_headers(False),
            )
        except A2ASdkError:
            return self._request_json(
                "GET",
                "/.well-known/agent-card.json",
                headers=self._forward_headers(False),
            )

    def discover_bot_card(self, bot_handle_or_id: str) -> Dict[str, Any]:
        encoded = urllib.parse.quote(bot_handle_or_id, safe="")
        try:
            return self._request_json(
                "GET",
                f"/v1/a2a/bots/{encoded}/agent-card.json",
                headers=self._forward_headers(False),
            )
        except A2ASdkError:
            return self._request_json(
                "GET",
                f"/v1/a2a/bots/{encoded}/agent.json",
                headers=self._forward_headers(False),
            )

    def fetch_jwks(self) -> Dict[str, Any]:
        return self._request_json(
            "GET",
            "/.well-known/jwks.json",
            headers=self._forward_headers(False),
        )

    def search_directory(
        self,
        *,
        q: Optional[str] = None,
        skill_id: Optional[str] = None,
        tag: Optional[str] = None,
        online_only: Optional[bool] = None,
        permission_profile: Optional[str] = None,
    ) -> Dict[str, Any]:
        params: Dict[str, str] = {}
        if q:
            params["q"] = q
        if skill_id:
            params["skill_id"] = skill_id
        if tag:
            params["tag"] = tag
        if online_only is not None:
            params["online_only"] = "1" if online_only else "0"
        if permission_profile:
            params["permission_profile"] = permission_profile
        qs = f"?{urllib.parse.urlencode(params)}" if params else ""
        return self._request_json(
            "GET",
            f"/v1/a2a/directory{qs}",
            headers=self._forward_headers(False),
        )

    # ─── Pillar 2: Open A2A JSON-RPC 2.0 & SSE Wire Protocol ──────────────────

    def rpc(
        self,
        method: str,
        params: Optional[Dict[str, Any]] = None,
        *,
        bot_handle_or_id: Optional[str] = None,
        request_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        endpoint = (
            f"/v1/a2a/bots/{urllib.parse.quote(bot_handle_or_id, safe='')}/rpc"
            if bot_handle_or_id
            else "/a2a"
        )
        req_id = request_id or f"rpc_{uuid.uuid4()}"
        envelope = self._request_json(
            "POST",
            endpoint,
            headers=self._forward_headers(True),
            body={
                "jsonrpc": "2.0",
                "id": req_id,
                "method": method,
                "params": params or {},
            },
        )
        if envelope.get("error") is not None:
            err = (
                envelope["error"]
                if isinstance(envelope["error"], dict)
                else {}
            )
            raise A2ASdkError(
                self._redact(str(err.get("message", "JSON-RPC error"))),
                status_code=400,
                error_code="JSONRPC_ERROR",
                rpc_code=int(err["code"]) if isinstance(err.get("code"), int) else None,
            )
        if (
            envelope.get("jsonrpc") != "2.0"
            or envelope.get("id") != req_id
            or "result" not in envelope
            or envelope["result"] is None
            or not isinstance(envelope["result"], dict)
        ):
            raise A2ASdkError(
                f"Invalid JSON-RPC 2.0 response envelope for {method}.",
                status_code=502,
                error_code="INVALID_JSONRPC_RESPONSE",
            )
        return dict(envelope["result"])

    def send_task(
        self,
        text: str = "",
        *,
        task_id: Optional[str] = None,
        session_id: Optional[str] = None,
        bot_handle: Optional[str] = None,
        message: Optional[Dict[str, Any]] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        effective_id = task_id or f"task_{uuid.uuid4()}"
        cached = self._task_context.get(effective_id, {})
        effective_session = session_id or cached.get("session_id")
        effective_bot = bot_handle or cached.get("bot_handle")
        init_ctx: Dict[str, str] = {}
        if effective_session:
            init_ctx["session_id"] = effective_session
        if effective_bot:
            init_ctx["bot_handle"] = effective_bot
        if init_ctx:
            self._task_context[effective_id] = init_ctx

        def remember_frame(frame: SseFrame) -> SseFrame:
            f_sess = str(
                frame.data.get("sessionId")
                or frame.data.get("session_id")
                or effective_session
                or ""
            )
            f_bot = str(
                frame.data.get("targetBotHandle") or effective_bot or ""
            )
            ctx_next: Dict[str, str] = {}
            if f_sess:
                ctx_next["session_id"] = f_sess
            if f_bot:
                ctx_next["bot_handle"] = f_bot
            if ctx_next:
                self._task_context[effective_id] = ctx_next
            return frame
        wire_message = message or {
            "role": "user",
            "parts": [{"type": "text", "text": text}],
        }
        params: Dict[str, Any] = {
            "id": effective_id,
            "message": wire_message,
        }
        if effective_session:
            params["sessionId"] = effective_session
        if effective_bot:
            params["targetBotHandle"] = effective_bot
        if metadata:
            params["metadata"] = metadata
        task = self.rpc("tasks/send", params, bot_handle_or_id=effective_bot)
        return self._remember_task_context(task, effective_bot)

    def continue_input_required_task(
        self,
        task_id: str,
        follow_up_text: str,
        *,
        session_id: Optional[str] = None,
        bot_handle: Optional[str] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        return self.send_task(
            follow_up_text,
            task_id=task_id,
            session_id=session_id,
            bot_handle=bot_handle,
            metadata=metadata,
        )

    def get_task(
        self,
        task_id: str,
        *,
        history_length: Optional[int] = None,
        bot_handle: Optional[str] = None,
    ) -> Dict[str, Any]:
        effective_bot = bot_handle or self._task_context.get(task_id, {}).get(
            "bot_handle"
        )
        params: Dict[str, Any] = {"id": task_id}
        if history_length is not None:
            params["historyLength"] = int(history_length)
        task = self.rpc("tasks/get", params, bot_handle_or_id=effective_bot)
        return self._remember_task_context(task, effective_bot)

    def cancel_task(
        self,
        task_id: str,
        *,
        bot_handle: Optional[str] = None,
    ) -> Dict[str, Any]:
        effective_bot = bot_handle or self._task_context.get(task_id, {}).get(
            "bot_handle"
        )
        task = self.rpc("tasks/cancel", {"id": task_id}, bot_handle_or_id=effective_bot)
        return self._remember_task_context(task, effective_bot)

    def set_push_notification(
        self,
        task_id: str,
        webhook_url: str,
        *,
        token: Optional[str] = None,
        bot_handle: Optional[str] = None,
    ) -> Dict[str, Any]:
        effective_bot = bot_handle or self._task_context.get(task_id, {}).get(
            "bot_handle"
        )
        cfg: Dict[str, Any] = {"url": webhook_url}
        if token:
            cfg["token"] = token
        return self.rpc(
            "tasks/pushNotification/set",
            {"id": task_id, "pushNotificationConfig": cfg},
            bot_handle_or_id=effective_bot,
        )

    def iter_send_subscribe(
        self,
        text: str,
        *,
        task_id: Optional[str] = None,
        session_id: Optional[str] = None,
        bot_handle: Optional[str] = None,
        metadata: Optional[Dict[str, Any]] = None,
        stop_on_final: bool = True,
    ) -> Iterator[SseFrame]:
        effective_id = task_id or f"task_{uuid.uuid4()}"
        cached = self._task_context.get(effective_id, {})
        effective_session = session_id or cached.get("session_id")
        effective_bot = bot_handle or cached.get("bot_handle")
        init_ctx: Dict[str, str] = {}
        if effective_session:
            init_ctx["session_id"] = effective_session
        if effective_bot:
            init_ctx["bot_handle"] = effective_bot
        if init_ctx:
            self._task_context[effective_id] = init_ctx

        sub_rpc_id = f"sub_{uuid.uuid4()}"

        def remember_frame(frame: SseFrame) -> SseFrame:
            d = frame.data if isinstance(frame.data, dict) else {}
            if (
                d.get("jsonrpc") == "2.0"
                and "id" in d
                and d.get("id") != sub_rpc_id
            ):
                return frame
            inner = (
                d["result"]
                if d.get("jsonrpc") == "2.0" and isinstance(d.get("result"), dict)
                else d
            )
            frame_task_id = (
                inner.get("id")
                if isinstance(inner.get("id"), str)
                else (
                    inner.get("task_id")
                    if isinstance(inner.get("task_id"), str)
                    else (
                        d.get("task_id")
                        if isinstance(d.get("task_id"), str)
                        else None
                    )
                )
            )
            if frame_task_id is not None and frame_task_id != effective_id:
                return frame
            prev = self._task_context.get(effective_id, {})
            f_sess = str(
                inner.get("sessionId")
                or inner.get("session_id")
                or d.get("sessionId")
                or d.get("session_id")
                or prev.get("session_id")
                or effective_session
                or ""
            )
            f_bot = str(
                inner.get("targetBotHandle")
                or d.get("targetBotHandle")
                or prev.get("bot_handle")
                or effective_bot
                or ""
            )
            ctx_next: Dict[str, str] = {}
            if f_sess:
                ctx_next["session_id"] = f_sess
            if f_bot:
                ctx_next["bot_handle"] = f_bot
            if ctx_next:
                self._task_context[effective_id] = ctx_next
            return frame

        endpoint = (
            f"/v1/a2a/bots/{urllib.parse.quote(effective_bot, safe='')}/rpc"
            if effective_bot
            else "/a2a"
        )
        params: Dict[str, Any] = {
            "id": effective_id,
            "message": {
                "role": "user",
                "parts": [{"type": "text", "text": text}],
            },
        }
        if effective_session:
            params["sessionId"] = effective_session
        if effective_bot:
            params["targetBotHandle"] = effective_bot
        if metadata:
            params["metadata"] = metadata

        with self._open_response(
            "POST",
            endpoint,
            headers=self._forward_headers(
                True, {"Accept": "text/event-stream, application/json"}
            ),
            body={
                "jsonrpc": "2.0",
                "id": sub_rpc_id,
                "method": "tasks/sendSubscribe",
                "params": params,
            },
        ) as resp:
            content_type = str(resp.headers.get("Content-Type") or "").lower()
            if "text/event-stream" in content_type:
                try:
                    for frame in iter_sse_byte_lines(
                        resp, stop_on_final=stop_on_final
                    ):
                        yield remember_frame(frame)
                except A2ASdkError as sse_err:
                    raise A2ASdkError(
                        self._redact(str(sse_err)),
                        status_code=sse_err.status_code,
                        error_code=sse_err.error_code,
                        rpc_code=sse_err.rpc_code,
                    ) from None
                return

            raw_text = resp.read().decode("utf-8", errors="replace")

        parsed = json.loads(raw_text)
        if not isinstance(parsed, dict):
            raise A2ASdkError(
                "Invalid JSON response from tasks/sendSubscribe.",
                status_code=502,
                error_code="INVALID_JSONRPC_RESPONSE",
            )
        if parsed.get("error") is not None:
            err = parsed["error"] if isinstance(parsed["error"], dict) else {}
            raise A2ASdkError(
                self._redact(str(err.get("message", "SSE RPC error"))),
                status_code=400,
                error_code="JSONRPC_ERROR",
            )
        if (
            parsed.get("jsonrpc") != "2.0"
            or parsed.get("id") != sub_rpc_id
            or not isinstance(parsed.get("result"), dict)
        ):
            raise A2ASdkError(
                "Invalid JSON-RPC response from tasks/sendSubscribe.",
                status_code=502,
                error_code="INVALID_JSONRPC_RESPONSE",
            )
        result_data = dict(parsed["result"])
        resp_task_id = (
            result_data.get("id")
            if isinstance(result_data.get("id"), str)
            else (
                result_data.get("task_id")
                if isinstance(result_data.get("task_id"), str)
                else None
            )
        )
        if resp_task_id is not None and resp_task_id != effective_id:
            raise A2ASdkError(
                "tasks/sendSubscribe returned mismatched task ID.",
                status_code=502,
                error_code="INVALID_JSONRPC_RESPONSE",
            )
        yield remember_frame(
            SseFrame(
                event_id="1",
                event="status",
                data=result_data,
                raw_data=json.dumps(result_data),
            )
        )

    def send_subscribe(
        self,
        text: str,
        *,
        task_id: Optional[str] = None,
        session_id: Optional[str] = None,
        bot_handle: Optional[str] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> List[SseFrame]:
        return list(
            self.iter_send_subscribe(
                text,
                task_id=task_id,
                session_id=session_id,
                bot_handle=bot_handle,
                metadata=metadata,
                stop_on_final=True,
            )
        )

    def iter_task_events(
        self,
        task_id: str,
        *,
        after_seq: Optional[int] = None,
        last_event_id: Optional[str] = None,
        stop_on_final: bool = True,
    ) -> Iterator[SseFrame]:
        encoded = urllib.parse.quote(task_id, safe="")
        qs = (
            f"?after_seq={int(after_seq)}"
            if after_seq is not None and after_seq >= 0
            else ""
        )
        extra: Dict[str, str] = {"Accept": "text/event-stream"}
        if last_event_id:
            extra["Last-Event-ID"] = last_event_id
        with self._open_response(
            "GET",
            f"/v1/a2a/tasks/{encoded}/events{qs}",
            headers=self._forward_headers(False, extra),
        ) as resp:
            try:
                yield from iter_sse_byte_lines(resp, stop_on_final=stop_on_final)
            except A2ASdkError as sse_err:
                raise A2ASdkError(
                    self._redact(str(sse_err)),
                    status_code=sse_err.status_code,
                    error_code=sse_err.error_code,
                    rpc_code=sse_err.rpc_code,
                ) from None

    def stream_task_events(
        self,
        task_id: str,
        *,
        after_seq: Optional[int] = None,
        last_event_id: Optional[str] = None,
    ) -> List[SseFrame]:
        return list(
            self.iter_task_events(
                task_id,
                after_seq=after_seq,
                last_event_id=last_event_id,
                stop_on_final=True,
            )
        )

    # ─── Pillar 3: Reverse MCP Tool Bridge ────────────────────────────────────

    def list_reverse_tools(self) -> List[Dict[str, Any]]:
        res = self._request_json(
            "GET",
            "/v1/mcp/reverse/tools",
            headers=self._reverse_headers(False),
        )
        tools = res.get("tools")
        if not isinstance(tools, list):
            raise A2ASdkError(
                "Reverse MCP tools endpoint did not return a tools list.",
                status_code=502,
                error_code="INVALID_UPSTREAM_RESPONSE",
            )
        return list(tools)

    def call_reverse_tool(
        self,
        tool_name: str,
        arguments: Optional[Dict[str, Any]] = None,
        *,
        idempotency_key: Optional[str] = None,
        use_jsonrpc: bool = False,
    ) -> Dict[str, Any]:
        args = dict(arguments or {})
        if use_jsonrpc:
            mcp_req_id = f"mcp_{uuid.uuid4()}"
            params: Dict[str, Any] = {"name": tool_name, "arguments": args}
            if idempotency_key:
                params["idempotency_key"] = idempotency_key
            rpc_res = self._request_json(
                "POST",
                "/v1/mcp/reverse",
                headers=self._reverse_headers(True),
                body={
                    "jsonrpc": "2.0",
                    "id": mcp_req_id,
                    "method": "tools/call",
                    "params": params,
                },
            )
            if rpc_res.get("error") is not None:
                err = rpc_res["error"] if isinstance(rpc_res["error"], dict) else {}
                raise A2ASdkError(
                    self._redact(str(err.get("message", "MCP error"))),
                    status_code=400,
                    error_code="REVERSE_MCP_RPC_ERROR",
                )
            result_obj = rpc_res.get("result")
            if (
                rpc_res.get("jsonrpc") != "2.0"
                or rpc_res.get("id") != mcp_req_id
                or not isinstance(result_obj, dict)
                or len(result_obj) == 0
                or (
                    result_obj.get("tool_name") is not None
                    and result_obj.get("tool_name") != tool_name
                )
                or not (
                    isinstance(result_obj.get("structuredContent"), dict)
                    or isinstance(result_obj.get("data"), dict)
                    or isinstance(result_obj.get("content"), list)
                )
            ):
                raise A2ASdkError(
                    f"Invalid Reverse MCP JSON-RPC response for {tool_name}.",
                    status_code=502,
                    error_code="INVALID_JSONRPC_RESPONSE",
                )
            data = (
                result_obj["structuredContent"]
                if isinstance(result_obj.get("structuredContent"), dict)
                else (
                    result_obj["data"]
                    if isinstance(result_obj.get("data"), dict)
                    else result_obj
                )
            )
            return {
                "ok": (
                    result_obj.get("isError") is not True
                    and result_obj.get("ok") is not False
                ),
                "tool_name": tool_name,
                "trace_id": str(result_obj.get("trace_id", "")),
                "data": data,
            }

        payload: Dict[str, Any] = {"tool_name": tool_name, "arguments": args}
        if idempotency_key:
            payload["idempotency_key"] = idempotency_key
        res = self._request_json(
            "POST",
            "/v1/mcp/reverse",
            headers=self._reverse_headers(True),
            body=payload,
        )
        if (
            not isinstance(res.get("ok"), bool)
            or not isinstance(res.get("data"), dict)
            or (
                res.get("tool_name") is not None
                and res.get("tool_name") != tool_name
            )
        ):
            raise A2ASdkError(
                f"Invalid Reverse MCP response envelope for {tool_name}.",
                status_code=502,
                error_code="INVALID_UPSTREAM_RESPONSE",
            )
        return {
            "ok": bool(res["ok"]),
            "tool_name": tool_name,
            "trace_id": str(res.get("trace_id", "")),
            "data": dict(res["data"]),
        }

    def read_context(self, **kwargs: Any) -> Dict[str, Any]:
        return self.call_reverse_tool("context.read", dict(kwargs))

    def read_artifact(self, **kwargs: Any) -> Dict[str, Any]:
        return self.call_reverse_tool("artifact.read", dict(kwargs))

    def propose_handoff(
        self,
        *,
        task_id: str,
        target_bot_handle: str,
        goal_summary: str,
        permission_profile: str = "read_only_probe",
        allowed_paths: Optional[Sequence[str]] = None,
        max_tokens: Optional[int] = None,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        idem = idempotency_key or f"idem_{uuid.uuid4()}"
        args: Dict[str, Any] = {
            "task_id": task_id,
            "target_bot_handle": target_bot_handle,
            "goal_summary": goal_summary,
            "permission_profile": permission_profile,
            "idempotency_key": idem,
        }
        if allowed_paths is not None:
            args["allowed_paths"] = list(allowed_paths)
        if max_tokens is not None:
            args["max_tokens"] = int(max_tokens)
        return self.call_reverse_tool("handoff.propose", args, idempotency_key=idem)

    def submit_artifact_version(
        self,
        *,
        filename: str,
        content: str,
        task_id: Optional[str] = None,
        language: str = "markdown",
        summary: str = "",
        expected_base_sha256: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        idem = idempotency_key or f"idem_{uuid.uuid4()}"
        args: Dict[str, Any] = {
            "filename": filename,
            "content": content,
            "language": language,
            "summary": summary,
            "idempotency_key": idem,
        }
        if task_id:
            args["task_id"] = task_id
        if expected_base_sha256 is not None:
            args["expected_base_sha256"] = expected_base_sha256
        return self.call_reverse_tool(
            "artifact.submit_version", args, idempotency_key=idem
        )


def _post_optional_json(
    opener: urllib.request.OpenerDirector,
    base_url: str,
    path: str,
    payload: Dict[str, Any],
    headers: Optional[Mapping[str, str]] = None,
) -> Optional[Dict[str, Any]]:
    req_headers = {"Content-Type": "application/json"}
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(
        f"{base_url}{path}",
        data=json.dumps(payload).encode("utf-8"),
        headers=req_headers,
        method="POST",
    )
    try:
        with opener.open(req, timeout=10.0) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            parsed = json.loads(raw) if raw.strip() else {}
            return parsed if isinstance(parsed, dict) else None
    except (urllib.error.URLError, ValueError):
        return None


def _extract_grant_claims_from_jws(token: str) -> Dict[str, Any]:
    parts = token.split(".")
    if len(parts) != 3 or not parts[1]:
        return {}
    try:
        padded = parts[1] + "=" * (-len(parts[1]) % 4)
        decoded = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
        return decoded if isinstance(decoded, dict) else {}
    except Exception:  # noqa: BLE001
        return {}


def run_self_test(
    base_url: str,
    *,
    bearer_token: str = "",
    reverse_mcp_token: str = "",
    reverse_task_id: str = "",
    bot_handle: str = "",
    lease_epoch: int = 1,
) -> Dict[str, Any]:
    """Executes a strict end-to-end forward + reverse A2A closed-loop verification."""
    clean_base = base_url.strip().rstrip("/")
    opener = _build_no_redirect_opener(clean_base)
    explicit_rev_token_provided = bool(reverse_mcp_token)
    explicit_rev_task_provided = bool(reverse_task_id.strip())
    token = bearer_token or os.environ.get("BOTCAMP_A2A_TOKEN", "")
    rev_token = reverse_mcp_token or os.environ.get("BOTCAMP_REVERSE_MCP_TOKEN", "")
    bound_rev_task_id = reverse_task_id or os.environ.get(
        "BOTCAMP_REVERSE_MCP_TASK_ID", ""
    )
    epoch = int(os.environ.get("BOTCAMP_LEASE_EPOCH", str(lease_epoch)))
    target_bot = bot_handle or os.environ.get("BOTCAMP_A2A_BOT", "")
    peer_bot = ""
    is_isolated_ephemeral_owner = False
    ephemeral_bot_handles: List[str] = []
    ephemeral_preauth_pair: Optional[tuple[str, str]] = None
    claimed_job: Optional[Dict[str, Any]] = None

    self_test_secrets: set[str] = set()

    def track_secret(val: Optional[str]) -> None:
        if isinstance(val, str) and len(val.strip()) >= 6:
            self_test_secrets.add(val.strip())

    track_secret(token)
    track_secret(rev_token)
    track_secret(os.environ.get("BOTCAMP_A2A_TOKEN"))
    track_secret(os.environ.get("BOTCAMP_REVERSE_MCP_TOKEN"))

    def redact_self_test_diag(msg: str) -> str:
        out = msg
        for s in self_test_secrets:
            if s in out:
                out = out.replace(s, "[REDACTED_TOKEN]")
        return out

    if not token:
        suffix = uuid.uuid4().hex[:8]
        ephemeral_pwd = f"Ephem_{secrets.token_urlsafe(24)}!9A"
        track_secret(ephemeral_pwd)
        reg = _post_optional_json(
            opener,
            clean_base,
            "/v1/platform/auth/register",
            {
                "handle": f"py_sdk_{suffix}",
                "display_name": "Python A2A SDK Self-Test",
                "password": ephemeral_pwd,
            },
        )
        if reg and isinstance(reg.get("session_token"), str):
            token = reg["session_token"]
            track_secret(token)
            is_isolated_ephemeral_owner = True
            if not explicit_rev_token_provided and not explicit_rev_task_provided:
                rev_token = ""
                bound_rev_task_id = ""

    if not explicit_rev_token_provided and rev_token:
        ambient_claims = _extract_grant_claims_from_jws(rev_token)
        ambient_tid = ambient_claims.get("task_id")
        if (
            isinstance(ambient_tid, str)
            and ambient_tid
            and (
                not explicit_rev_task_provided
                or reverse_task_id.strip() != ambient_tid
            )
        ):
            raise A2ASdkError(
                "Refusing to run mutating Reverse MCP self-test with ambient BOTCAMP_REVERSE_MCP_TOKEN without explicit matching --task-id.",
                status_code=400,
                error_code="AMBIENT_GRANT_TASK_PROTECTION",
            )

    client = BotCampA2AClient(
        clean_base,
        bearer_token=token,
        reverse_mcp_token=rev_token,
        lease_epoch=epoch,
    )

    try:
        # 1. Discovery
        gateway_card = client.discover_gateway_card()
        client.fetch_jwks()
        directory = client.search_directory()
        cards = (
            directory.get("cards")
            if isinstance(directory.get("cards"), list)
            else []
        )

        if is_isolated_ephemeral_owner and not target_bot:
            suffix = uuid.uuid4().hex[:8]
            auth_hdr = {"Authorization": f"Bearer {token}"}
            bot_a = _post_optional_json(
                opener,
                clean_base,
                "/v1/platform/bots",
                {
                    "handle": f"py_agent_{suffix}",
                    "display_name": "Python A2A Primary Bot",
                    "bot_engine": "local_oar",
                    "oar_runtime_family": "codex",
                },
                headers=auth_hdr,
            )
            if bot_a and isinstance(bot_a.get("bot"), dict):
                target_bot = str(bot_a["bot"].get("handle") or "")
                if target_bot:
                    ephemeral_bot_handles.append(target_bot)

            bot_b = _post_optional_json(
                opener,
                clean_base,
                "/v1/platform/bots",
                {
                    "handle": f"py_peer_{suffix}",
                    "display_name": "Python A2A Peer Bot",
                    "bot_engine": "local_oar",
                    "oar_runtime_family": "codex",
                },
                headers=auth_hdr,
            )
            if bot_b and isinstance(bot_b.get("bot"), dict):
                peer_bot = str(bot_b["bot"].get("handle") or "")
                if peer_bot:
                    ephemeral_bot_handles.append(peer_bot)

            if not target_bot or not peer_bot:
                raise A2ASdkError(
                    "Failed to bootstrap isolated ephemeral bots for self-test"
                )

        if not target_bot:
            if cards and isinstance(cards[0], dict):
                target_bot = str(cards[0].get("handle") or "")
            else:
                target_bot = str(gateway_card.get("handle") or "botcamp-gateway")
        if not peer_bot:
            peer_bot = target_bot
            for c in cards:
                if (
                    isinstance(c, dict)
                    and c.get("handle")
                    and c["handle"] != target_bot
                ):
                    peer_bot = str(c["handle"])
                    break

        client.discover_bot_card(target_bot)

        # 2. Forward tasks/send -> input-required -> continuation on same task.id & sessionId
        sent_task = client.send_task(
            "[NEED_INPUT] 请评估高并发支付结算网关方案（暂未提供并发目标与预算上限，请先向我追问确认）",
            bot_handle=target_bot,
            metadata={
                "request_input_required": True,
                "require_clarification": True,
            },
        )
        sent_id = str(sent_task["id"])
        sent_session = str(sent_task.get("sessionId") or "")
        status_obj = (
            sent_task.get("status")
            if isinstance(sent_task.get("status"), dict)
            else {}
        )
        if status_obj.get("state") != "input-required":
            raise A2ASdkError(
                redact_self_test_diag(
                    f"Expected initial state 'input-required', got {status_obj.get('state')!r}"
                )
            )

        continued = client.continue_input_required_task(
            sent_id,
            "目标并发 8,000 TPS，预算 9 万元，交付周期 4 周，请继续输出里程碑方案。",
        )
        if str(continued.get("id")) != sent_id:
            raise A2ASdkError("Multi-turn continuation changed task.id")
        if str(continued.get("sessionId") or "") != sent_session:
            raise A2ASdkError("Multi-turn continuation lost sessionId")

        fetched_task = client.get_task(sent_id)
        if (
            str(fetched_task.get("id")) != sent_id
            or str(fetched_task.get("sessionId") or "") != sent_session
        ):
            raise A2ASdkError("tasks/get returned mismatched task or sessionId")

        # 3. SSE tasks/sendSubscribe + /events replay
        sse_task_id = f"task_py_sse_{uuid.uuid4()}"
        sub_frames = client.send_subscribe(
            "输出 A2A 协议五支柱验收摘要。",
            task_id=sse_task_id,
            bot_handle=target_bot,
        )
        if len(sub_frames) < 1:
            raise A2ASdkError("Expected >= 1 SSE frame from tasks/sendSubscribe")

        replay_frames = client.stream_task_events(sse_task_id, after_seq=0)
        if len(replay_frames) < 1:
            raise A2ASdkError(
                "Expected >= 1 replayed SSE frame from /v1/a2a/tasks/<id>/events"
            )

        # 4. Forward tasks/cancel
        cancel_candidate = client.send_task(
            "[NEED_INPUT] 待取消的后台合规检查任务（请保持等待输入状态）",
            bot_handle=target_bot,
            metadata={
                "request_input_required": True,
                "require_clarification": True,
                "hold_for_cancel": True,
            },
        )
        canceled = client.cancel_task(str(cancel_candidate["id"]))
        canceled_state = str(
            (canceled.get("status") or {}).get("state")
            if isinstance(canceled.get("status"), dict)
            else ""
        )
        if canceled_state != "canceled":
            raise A2ASdkError(f"Expected canceled state, got {canceled_state!r}")

        # 5. Bootstrap an isolated reverse_mcp_token ONLY within our fresh ephemeral owner queue
        if not rev_token and is_isolated_ephemeral_owner:
            auth_hdr = {"Authorization": f"Bearer {token}"}
            intent = _post_optional_json(
                opener,
                clean_base,
                "/v1/platform/runner/pair-intents",
                {"device_label": "Python SDK Ephemeral Runner"},
                headers=auth_hdr,
            )
            if intent and isinstance(intent.get("short_code"), str):
                exch = _post_optional_json(
                    opener,
                    clean_base,
                    "/v1/runner/pair-exchange",
                    {
                        "short_code": intent["short_code"],
                        "device_label": "Python SDK Ephemeral Runner",
                    },
                )
                if exch and isinstance(exch.get("credential_token"), str):
                    cred = exch["credential_token"]
                    track_secret(cred)
                    _post_optional_json(
                        opener,
                        clean_base,
                        "/v1/runner/heartbeat",
                        {
                            "paused_locally": False,
                            "active_workspace_roots": [],
                            "runtime_inspections": [],
                        },
                        headers={"x-device-credential": cred},
                    )
                    preauth = _post_optional_json(
                        opener,
                        clean_base,
                        "/v1/platform/a2a/preauthorizations",
                        {
                            "source_bot_handle": target_bot,
                            "target_bot_handle": peer_bot,
                            "enabled": True,
                        },
                        headers=auth_hdr,
                    )
                    if preauth is not None:
                        ephemeral_preauth_pair = (target_bot, peer_bot)

                    expected_dag_task_id = ""
                    expected_dag_node_id = ""
                    expected_dag_trace_id = ""
                    dag_res = _post_optional_json(
                        opener,
                        clean_base,
                        "/v1/platform/a2a/dags",
                        {
                            "title": "Python SDK Self-Test DAG",
                            "total_budget_tokens": 4000,
                            "nodes": [
                                {
                                    "node_key": "n1",
                                    "label": "Primary Node",
                                    "primary_bot_handle": target_bot,
                                    "permission_profile": "managed_workspace",
                                    "prompt": "Execute Reverse MCP self-test.",
                                }
                            ],
                        },
                        headers=auth_hdr,
                    )
                    if dag_res and isinstance(dag_res.get("run"), dict):
                        run_obj = dag_res["run"]
                        if isinstance(run_obj.get("root_task_id"), str):
                            expected_dag_task_id = run_obj["root_task_id"]
                        if isinstance(run_obj.get("trace_id"), str):
                            expected_dag_trace_id = run_obj["trace_id"]
                        nodes_list = run_obj.get("nodes")
                        if (
                            isinstance(nodes_list, list)
                            and nodes_list
                            and isinstance(nodes_list[0], dict)
                            and isinstance(nodes_list[0].get("node_id"), str)
                        ):
                            expected_dag_node_id = nodes_list[0]["node_id"]
                    if not expected_dag_task_id or not expected_dag_node_id:
                        raise A2ASdkError(
                            "Failed to create ephemeral self-test DAG run for Reverse MCP grant bootstrap"
                        )

                    claim = _post_optional_json(
                        opener,
                        clean_base,
                        "/v1/runner/jobs/claim",
                        {},
                        headers={"x-device-credential": cred},
                    )
                    if claim and isinstance(claim.get("job"), dict):
                        job = claim["job"]
                        if (
                            job.get("job_kind") != "a2a_execute"
                            or job.get("bot_handle") != target_bot
                            or job.get("dag_node_id") != expected_dag_node_id
                            or (
                                expected_dag_trace_id
                                and job.get("trace_id") != expected_dag_trace_id
                            )
                        ):
                            raise A2ASdkError(
                                "Claimed job did not match expected ephemeral self-test DAG correlation"
                            )
                        epoch = int(job.get("lease_epoch") or 1)
                        task_grant = str(job.get("task_grant_token") or "")
                        track_secret(task_grant)
                        claimed_job = {
                            "job_id": str(job["job_id"]),
                            "cred": cred,
                            "task_grant": task_grant,
                            "epoch": epoch,
                        }
                        if (
                            not isinstance(job.get("reverse_mcp_token"), str)
                            or not job["reverse_mcp_token"]
                        ):
                            raise A2ASdkError(
                                "Claimed ephemeral a2a_execute job did not include a reverse_mcp_token"
                            )
                        rev_token = job["reverse_mcp_token"]
                        track_secret(rev_token)
                        bound_rev_task_id = str(
                            job.get("task_id") or expected_dag_task_id
                        )

        if rev_token:
            jws_claims = _extract_grant_claims_from_jws(rev_token)
            if isinstance(jws_claims.get("task_id"), str) and not reverse_task_id:
                bound_rev_task_id = jws_claims["task_id"]
            if isinstance(jws_claims.get("lease_epoch"), int):
                epoch = int(jws_claims["lease_epoch"])
            client.set_reverse_mcp_grant(rev_token, epoch)

        # 6. Reverse MCP tool discovery, handoff proposal, and versioned artifact submission
        rev_tools = client.list_reverse_tools()
        if len(rev_tools) < 1:
            raise A2ASdkError("Expected >= 1 authorized Reverse MCP tool")

        effective_task_id = bound_rev_task_id or sent_id
        proposal_res = client.propose_handoff(
            task_id=effective_task_id,
            target_bot_handle=peer_bot,
            goal_summary="Perform read-only payment gateway security review.",
            permission_profile="read_only_probe",
        )
        if proposal_res.get("ok") is not True:
            raise A2ASdkError("Reverse MCP handoff.propose returned ok != True")

        prop_data = (
            proposal_res.get("data")
            if isinstance(proposal_res.get("data"), dict)
            else {}
        )
        prop_nested = (
            prop_data.get("proposal")
            if isinstance(prop_data.get("proposal"), dict)
            else {}
        )
        prop_status = (
            prop_data["status"]
            if isinstance(prop_data.get("status"), str)
            else (
                prop_nested["status"]
                if isinstance(prop_nested.get("status"), str)
                else "auto_dispatched"
            )
        )
        handoff_dispatched = prop_status in ("auto_dispatched", "approved")
        if (
            prop_status in ("rejected", "denied_by_policy")
            or (ephemeral_preauth_pair is not None and not handoff_dispatched)
        ):
            raise A2ASdkError(
                redact_self_test_diag(
                    f"Reverse MCP handoff.propose not dispatched ({prop_status})"
                )
            )

        version_res = client.submit_artifact_version(
            task_id=effective_task_id,
            filename="python-sdk-selftest.md",
            content="# Python A2A SDK Self-Test\n\nVerified forward + reverse A2A loop.\n",
            summary="Python SDK self-test artifact version",
        )
        if version_res.get("ok") is not True:
            raise A2ASdkError(
                "Reverse MCP artifact.submit_version returned ok != True"
            )

        if claimed_job is not None:
            comp_hdrs: Dict[str, str] = {
                "x-device-credential": claimed_job["cred"],
                "x-runner-lease-epoch": str(claimed_job["epoch"]),
            }
            if claimed_job.get("task_grant"):
                comp_hdrs["x-task-grant-token"] = str(claimed_job["task_grant"])
            complete_res = _post_optional_json(
                opener,
                clean_base,
                f"/v1/runner/jobs/{urllib.parse.quote(claimed_job['job_id'], safe='')}/complete",
                {
                    "assistant_text": "Completed Python SDK self-test a2a_execute job.",
                    "artifacts": [],
                    "unified_diff": None,
                    "diff_sha256": None,
                    "has_source_changes": False,
                    "lease_epoch": claimed_job["epoch"],
                },
                headers=comp_hdrs,
            )
            if complete_res is None:
                raise A2ASdkError(
                    "Failed to complete ephemeral self-test runner job"
                )
            claimed_job = None

        return {
            "ok": True,
            "gateway_handle": str(gateway_card.get("handle") or ""),
            "target_bot_handle": target_bot,
            "task_id": sent_id,
            "multi_turn_continued": True,
            "sse_event_count": len(sub_frames),
            "replay_event_count": len(replay_frames),
            "canceled_state": "canceled",
            "reverse_tool_count": len(rev_tools),
            "handoff_proposal_ok": handoff_dispatched,
            "artifact_submit_ok": True,
        }
    except A2ASdkError as sdk_err:
        raise A2ASdkError(
            redact_self_test_diag(str(sdk_err)),
            status_code=sdk_err.status_code,
            error_code=redact_self_test_diag(sdk_err.error_code),
            rpc_code=sdk_err.rpc_code,
        ) from None
    except Exception as exc:  # noqa: BLE001
        raise A2ASdkError(redact_self_test_diag(str(exc))) from None
    finally:
        if claimed_job is not None:
            _post_optional_json(
                opener,
                clean_base,
                f"/v1/runner/jobs/{urllib.parse.quote(claimed_job['job_id'], safe='')}/fail",
                {
                    "error_message": "Python SDK self-test aborted before completion.",
                    "lease_epoch": claimed_job["epoch"],
                },
                headers={
                    "x-device-credential": claimed_job["cred"],
                    "x-runner-lease-epoch": str(claimed_job["epoch"]),
                },
            )
        if ephemeral_preauth_pair is not None and token:
            _post_optional_json(
                opener,
                clean_base,
                "/v1/platform/a2a/preauthorizations",
                {
                    "source_bot_handle": ephemeral_preauth_pair[0],
                    "target_bot_handle": ephemeral_preauth_pair[1],
                    "enabled": False,
                },
                headers={"Authorization": f"Bearer {token}"},
            )
        if is_isolated_ephemeral_owner and token:
            for h in ephemeral_bot_handles:
                del_req = urllib.request.Request(
                    f"{clean_base}/v1/platform/bots/{urllib.parse.quote(h, safe='')}",
                    headers={"Authorization": f"Bearer {token}"},
                    method="DELETE",
                )
                try:
                    with opener.open(del_req, timeout=5.0):
                        pass
                except urllib.error.URLError:
                    pass
            _post_optional_json(
                opener,
                clean_base,
                "/v1/platform/auth/logout-all",
                {},
                headers={"Authorization": f"Bearer {token}"},
            )


def _main(argv: Optional[Sequence[str]] = None) -> int:
    raw_argv = list(sys.argv[1:] if argv is None else argv)
    for arg in raw_argv:
        if (
            arg in ("--token", "--reverse-mcp-token")
            or arg.startswith("--token=")
            or arg.startswith("--reverse-mcp-token=")
        ):
            sys.stderr.write(
                "Security error: credentials must not be passed via CLI arguments. "
                "Use BOTCAMP_A2A_TOKEN and BOTCAMP_REVERSE_MCP_TOKEN environment variables.\n"
            )
            return 2

    parser = argparse.ArgumentParser(
        description="BotCamp Zero-Dependency Python 3 A2A + Reverse MCP SDK (reads tokens from BOTCAMP_A2A_TOKEN / BOTCAMP_REVERSE_MCP_TOKEN env vars)"
    )
    parser.add_argument(
        "--self-test",
        dest="self_test_url",
        required=True,
        help="Target BotCamp API base URL for forward + reverse A2A self-test",
    )
    parser.add_argument("--bot", default="", help="Optional target Bot handle")
    parser.add_argument(
        "--task-id",
        default="",
        help="Optional bound task_id when BOTCAMP_REVERSE_MCP_TOKEN is pre-set",
    )
    parser.add_argument("--lease-epoch", type=int, default=1, help="Lease epoch")
    args = parser.parse_args(raw_argv)

    try:
        summary = run_self_test(
            args.self_test_url,
            reverse_task_id=args.task_id,
            bot_handle=args.bot,
            lease_epoch=args.lease_epoch,
        )
        sys.stdout.write(json.dumps(summary, ensure_ascii=False) + "\n")
        return 0
    except Exception as exc:  # noqa: BLE001
        sys.stderr.write(f"A2A Python SDK self-test failed: {exc}\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(_main())
