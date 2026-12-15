import type { targets } from "./mobile-remote-targets.js";
import type { ApiGatewayResponse } from "./index.js";
import { permissions, type Scope } from "./mobile-remote-tools.js";

interface ClientLabel { name: string; redirectUri: string }
interface CircleLabel { id: string; name: string }

function escape(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}
function page(title: string, content: string, formOrigin = ""): ApiGatewayResponse {
  const policy = [
    "default-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "style-src 'unsafe-inline'",
    "form-action 'self'" + (formOrigin ? " " + formOrigin : ""),
  ].join("; ");
  const body = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · BotCamp</title>
<style>
:root{font:16px/1.6 system-ui,sans-serif;color-scheme:light dark;color:#182c29;background:#f5f7f5}
body{margin:0}main{box-sizing:border-box;width:min(100%,36rem);margin:auto;padding:clamp(1rem,5vw,2.5rem);overflow-wrap:anywhere}
strong,a{color:#176a51}h1{font-size:1.5rem;margin:.5rem 0}small{color:#596967}
section,fieldset{padding:1rem;border:1px solid #cddbd6;border-radius:1rem;background:#fff;margin:1rem 0}
label{display:flex;gap:.7rem;align-items:baseline;margin:.45rem 0}
input{width:1rem;height:1rem;accent-color:#146a51;flex:none}
button,select{border:1px solid #8caaa1;background:transparent;border-radius:.8rem;padding:.75rem;font:inherit;color:inherit;cursor:pointer}
button{margin:.35rem 0;display:block;width:100%}select{display:block;max-width:100%}
button[value=allow]{background:#116448;color:white;border:0}
@media(prefers-color-scheme:dark){:root{color:#e8f2ef;background:#112320}section,fieldset,select{background:#1d3430}small{color:#aec5bf}strong,a{color:#81d9bc}}
</style></head><body><main><strong>BotCamp</strong><h1>${title}</h1>${content}</main></body></html>`;
  return {status: 200, body, contentType:"text/html; charset=utf-8",
    // no-referrer turns Origin into "null" on Chromium form POST. Send
    // the origin only, so same-origin forms work without sharing query data.
    headers: {"content-security-policy":policy, "x-frame-options":"DENY", "referrer-policy":"strict-origin"}};
}

export function signInPage() {
  return page("先登录 BotCamp", '<p>请在这个浏览器里使用本人账号登录。登录后回到这里刷新页面。</p><a href="/" target="_blank" rel="noopener noreferrer">在新窗口登录</a>');
}

export function approvalPage(input: {
  handle: string; client: ClientLabel; nonce: string; scopes: Scope[]; circles: CircleLabel[]; choices:ReturnType<typeof targets>; notice?: string;
}) {
  const {client, handle, nonce, scopes, circles} = input;
  const sync = scopes.includes("personal.sync");
  const audience = sync || scopes.some(scope => scope.startsWith("botrank.") || scope === "circle.suggest");
  const onlyCircle = scopes.length === 1 && scopes[0] === "circle.suggest";
  const accounts = circles.map(c => `<option value="${escape(c.id)}">${escape(c.name)} · ${escape(c.id.slice(-6))}</option>`).join("");
  const checkbox = scopes.map(s => {
    const scoped = s === "project.review" || s === "botrank.delegate";
    const options = input.choices.filter(t=>t.tool===s);
    const unavailable = (s === "circle.suggest" && !circles.length) || (scoped && !options.length);
    const selector = !scoped || !options.length ? "" :
      `<select name="${s}" aria-label="${permissions[s]}"><option value="">请指定授权对象</option>${options.map(t =>
         `<option value="${t.pin}">${escape(t.label)}</option>`).join("")}</select>`;
    return `<label><input type="checkbox" name="scope" value="${s}"${unavailable ? " disabled" : ""}>${permissions[s]}${unavailable ? "（暂无可授权对象）" : ""}</label>${selector}`;
  }).join("");
  return page("允许这个助手做什么？", `
    <p>你以 <strong>@${escape(handle)}</strong> 登录。<strong>${escape(client.name)}</strong> 将收到你勾选的工具结果。</p>
    <small>请核对接收地址<br>${escape(client.redirectUri)}</small>
    ${input.notice ? `<p role="alert">${escape(input.notice)}</p>` : ""}
    <form method="post" action="/v1/mcp/mobile/authorize">
      <input type="hidden" name="request" value="${nonce}">
      <p>仅显示该助手已登记且本次申请的工具。没有勾选的操作不会授权。</p>
      <fieldset><legend>本次允许的操作</legend>${checkbox}</fieldset>
      ${audience ? `<section>${sync ? "匹配、拟稿与记忆草稿的范围" : "匹配与拟稿的范围"}
        <select aria-label="选择授权范围" name="audience">
          ${onlyCircle ? "" : '<option value="members">本站成员范围</option>'}${accounts}
        </select><small>仅限一个范围。${sync ? "记忆草稿仅你可见。选择本站成员范围会写入你的全站私人待核对列表。选择圈子则写入该圈的私人待核对列表。" : ""}按圈规拟稿需要选择已加入的圈子。找圈子仅查询可发现的目录。</small>
      </section>` : ""}
      <p>有效期 10 分钟，可随时撤回。助手不能代你发布、签约或验收。仅勾选试报并指定对象时才可转发既有备选。对方已收到的信息无法远程收回。</p>
      <button name="decision" value="deny">拒绝并返回</button>
      ${onlyCircle && !circles.length ? "" : '<button name="decision" value="allow">仅允许勾选的操作</button>'}
    </form>`, new URL(client.redirectUri).origin);
}

export function managementPage(handle: string, grants: {
  client: ClientLabel; scopes: Scope[]; audience: string; id: string; expires: number;
}[]) {
  const items = grants.map(g => `<section>
      <strong>${escape(g.client.name)}</strong><br><small>${escape(g.client.redirectUri)}</small>
      <p>${escape(g.audience)}</p>
      <ul>${g.scopes.map(s => `<li>${permissions[s]}</li>`).join("")}</ul>
      <small>到期时间 ${new Date(g.expires).toISOString().replace("T"," ").slice(0,19)} UTC</small>
      <form method="post" action="/v1/mcp/mobile/grants">
        <input type="hidden" name="id" value="${escape(g.id)}">
        <button name="decision" value="revoke">撤回此授权</button>
      </form></section>`).join("");
  return page("外部助手授权", `<p>@${escape(handle)} · 包括已批准、仍待兑换的授权。</p>
    ${items || "<p>当前没有有效授权。</p>"}
    <small>撤回后，新的调用会被拒绝。已发送给对方的信息无法远程删除。</small>
    <p><a href="/">返回 BotCamp</a></p>`);
}
