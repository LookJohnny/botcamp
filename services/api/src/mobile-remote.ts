/**
 * Opt-in OAuth authorization code + S256 for pre-registered public clients.
 * The current deployment runs one gateway per site. Grants are deliberately
 * ephemeral: a restart or a registration change requires explicit consent again.
 */
import { createHash, randomBytes } from "node:crypto";
import type { ApiGatewayRequest, ApiGatewayResponse } from "./index.js";
import type { PlatformStore } from "./platform-store.js";
import { extractSessionCookieToken } from "./platform-routes.js";
import { isScope, remoteRpc, type Scope } from "./mobile-remote-tools.js";
import { targets, type Pins } from "./mobile-remote-targets.js";
import { approvalPage, managementPage, signInPage } from "./mobile-remote-view.js";

const base = "/v1/mcp/mobile";
const authorize = base + "/authorize";
const grants = base + "/grants";
const token = base + "/token";
const revoke = base + "/revoke";
const forms = [authorize, grants, token, revoke];
const issuerMeta = "/.well-known/oauth-authorization-server";
const resourceMeta = "/.well-known/oauth-protected-resource";
const paths = new Set([...forms, base, issuerMeta, resourceMeta, resourceMeta + base]);
const ttl = 600;
type Headers = Readonly<Record<string,string | undefined>>;

export function isMobileRemoteForm(path: string): boolean {
  return forms.includes(path.split("?", 1)[0] ?? "");
}

interface Client {
  clientId: string;
  name: string;
  redirectUri: string;
  scopes: Scope[];
}
interface Grant {
  pins: Pins;
  phase: "pending" | "code" | "access";
  id: string;
  client: Client;
  owner: string;
  session: string;
  expires: number;
  scopes: Scope[];
  state: string;
  challenge: string;
  circle: string | null;
  audience: string;
}
interface Site {
  origin: string;
  clients: Map<string, Client>;
  entries: Map<string, Grant>;
  config: string;
}
const sites = new WeakMap<PlatformStore, Site>();
const secret = () => randomBytes(32).toString("base64url");
const hash = (s: string) => createHash("sha256").update(s).digest("base64url");

function httpUrl(raw: string) {
  const u = new URL(raw);
  if (raw !== raw.trim() || raw.includes("#") || u.username || u.password ||
    (u.protocol !== "https:" && !(u.protocol === "http:" && ["localhost","127.0.0.1","[::1]"].includes(u.hostname))))
    throw Error("Expected HTTPS URL or explicit loopback");
  return u;
}
function readRegistration(store: PlatformStore): Site | undefined {
  const origin = process.env["BOTCAMP_REMOTE_MCP_ORIGIN"];
  const registration = process.env["BOTCAMP_REMOTE_MCP_CLIENTS"];
  const config = JSON.stringify([origin, registration]);
  const cached = sites.get(store);
  if (cached && cached.config === config) return cached;
  cached?.entries.clear();
  sites.delete(store);
  if (!origin || !registration || httpUrl(origin).origin !== origin) return;
  const array: unknown = JSON.parse(registration);
  if (!Array.isArray(array) || !array.length || array.length > 64) return;
  const clients = new Map<string, Client>();
  for (const item of array as Partial<Client>[]) {
    if (!item || typeof item.clientId !== "string" || !/^[A-Za-z0-9._-]{1,128}$/.test(item.clientId) ||
      typeof item.name !== "string" || !item.name.trim() || item.name.length > 100 ||
      typeof item.redirectUri !== "string" || item.redirectUri.length > 1024 ||
      !Array.isArray(item.scopes) || !item.scopes.length || !item.scopes.every(s => typeof s === "string" && isScope(s)) ||
      clients.has(item.clientId)) return;
    const uri = httpUrl(item.redirectUri);
    // Cookie scope ignores TCP port. Keep callbacks off this site's host.
    if (uri.hostname === new URL(origin).hostname || uri.href !== item.redirectUri || ["state","code","iss","error"].some(k => uri.searchParams.has(k))) return;
    clients.set(item.clientId, {clientId:item.clientId, name:item.name, redirectUri:uri.href, scopes:[...new Set(item.scopes)]});
  }
  const site = {origin, clients, entries:new Map<string, Grant>(), config};
  sites.set(store, site);
  return site;
}

function configure(store: PlatformStore) {
  try {return readRegistration(store);} catch {return undefined;}
}

export function mobileRemoteEnabled(store: PlatformStore): boolean {
  return !!configure(store);
}

function metadata(site: Site, path: string) {
  const {origin} = site;
  const scopes_supported = [...new Set([...site.clients.values()].flatMap(c => c.scopes))];
  return path === issuerMeta ? {
    issuer: origin, authorization_endpoint: origin + authorize, token_endpoint: origin + token,
    revocation_endpoint: origin + revoke, scopes_supported,
    response_types_supported: ["code"], grant_types_supported: ["authorization_code"],
    token_endpoint_auth_methods_supported: ["none"], revocation_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"], authorization_response_iss_parameter_supported: true,
  } : {
    resource: origin + base, resource_name: "BotCamp", authorization_servers:[origin],
    bearer_methods_supported:["header"], scopes_supported,
  };
}

function error(status: number, code = "invalid_request", headers?: Record<string,string>): ApiGatewayResponse {
  return {status, body:{error:code}, ...(headers ? {headers} : {})};
}
const notAllowed = (allow: string) => error(405, "method_not_allowed", {allow});
function redirect(location: string): ApiGatewayResponse {
  return {status:303, headers:{location}, body:"", contentType:"text/plain; charset=utf-8"};
}

function existing(site: Site, key: string) {
  const grant = site.entries.get(key);
  if (!grant) return;
  if (grant.expires > Date.now()) return grant;
  site.entries.delete(key);
}
function issue(site: Site, prefix: string, grant: Grant) {
  const value = prefix + secret();
  const key = hash(value);
  site.entries.set(key, grant);
  // Bound retention even when the process stays idle. The timer captures
  // neither the user session nor a strong reference to an inactive site.
  expire(new WeakRef(site), key, grant.expires - Date.now());
  return value;
}
function expire(site: WeakRef<Site>, key: string, ms: number) {
  setTimeout(() => site.deref()?.entries.delete(key), ms).unref();
}
function validSession(store: PlatformStore, g: Grant) {
  return store.resolveActorBySessionToken(g.session)?.actor_id === g.owner;
}

function browser(
  store: PlatformStore, site: Site, path: string, post: boolean, p: URLSearchParams, headers: Headers,
): ApiGatewayResponse {
  if (post && (headers.origin !== site.origin ||
    (headers["sec-fetch-site"] && headers["sec-fetch-site"] !== "same-origin")))
    return error(403, "access_denied");
  const session = extractSessionCookieToken(headers.cookie);
  const actor = session && store.resolveActorBySessionToken(session);
  if (!session || !actor || actor.kind !== "human")
    return post ? error(401, "access_denied") : signInPage();
  const owner = actor.actor_id;
  const all = [...site.entries.keys()].flatMap(key => {
    const g = existing(site, key);
    return g?.owner === owner ? [{key, g}] : [];
  });
  if (path === grants) {
    const approved = all.filter(({g}) => g.phase !== "pending");
    if (post) {
      const match = approved.find(({g}) => p.get("id") === g.id);
      if (!match || p.get("decision") !== "revoke") return error(400);
      site.entries.delete(match.key);
      return redirect(site.origin + grants);
    }
    return managementPage(actor.handle, approved.filter(({g}) => validSession(store, g)).map(({g}) => g));
  }
  const usesAudience = (s: Scope) => s === "botrank.list" || s === "botrank.preview" || s === "circle.suggest" || s === "personal.sync";
  const joined = () => store.circleHub(owner, {kind:"discover"}).circles.filter(c =>
    c.role && !c.archived && c.status === "joined");
  if (!post) {
    const client = site.clients.get(p.get("client_id") ?? "");
    const state = p.get("state") ?? "";
    const challenge = p.get("code_challenge") ?? "";
    if (!client || client.redirectUri !== p.get("redirect_uri") ||
      p.get("response_type") !== "code" || p.get("resource") !== site.origin + base ||
      !/^[!-~]{1,1024}$/.test(state) || p.get("code_challenge_method") !== "S256" ||
      !/^[\w-]{43}$/.test(challenge)) return error(400);
    // SEP-835 clients may request the entire discovery scope set, which
    // covers *all* registrations. Offer only this client's intersection.
    // The separate consent POST must still be a subset of this exact set.
    const requested = (p.get("scope") ?? client.scopes[0] ?? "").split(" ");
    if (!requested.every(isScope) || new Set(requested).size !== requested.length)
      return error(400, "invalid_scope");
    const scopes = requested.filter(scope => client.scopes.includes(scope));
    if (!scopes.length) return error(400, "invalid_scope");
    if (site.entries.size >= 4096 || all.length >= 32) return error(429,"temporarily_unavailable");
    const nonce = issue(site,"req_",{
      pins:{}, phase:"pending", id:secret(), owner, session, client, scopes, circle:null, audience:"",
      state, challenge, expires:Date.now() + 300_000,
    });
    const circles = scopes.some(usesAudience) ? joined() : [];
    return approvalPage({handle:actor.handle, client, scopes, nonce, circles, choices:targets(store,owner,scopes)});
  }
  const nonce = p.get("request") ?? "";
  const key = hash(nonce);
  const current = existing(site,key);
  if (current?.phase !== "pending" || current.owner !== owner || current.session !== session)
    return error(403, "access_denied");
  const next = new URL(current.client.redirectUri);
  next.searchParams.set("state",current.state);
  next.searchParams.set("iss",site.origin);
  if (p.get("decision") === "deny") {
    site.entries.delete(key);
    next.searchParams.set("error","access_denied");
    return redirect(next.href);
  }
  const retry = (status: number, notice: string) => ({
    ...approvalPage({handle:actor.handle, client:current.client, scopes:current.scopes, nonce, circles:joined(), choices:targets(store,owner,current.scopes), notice}),
    status,
  });
  const scopes = p.getAll("scope");
  if (!scopes.length) return retry(400,"请勾选至少一项操作，或选择拒绝并返回。");
  if (p.get("decision") !== "allow" || !scopes.every(isScope) ||
    !scopes.every(s => current.scopes.includes(s)) || new Set(scopes).size !== scopes.length)
    return error(400,"invalid_scope");
  const bound = scopes.some(usesAudience);
  const audience = bound ? p.get("audience") : "members";
  const circle = audience === "members" ? null : joined().find(c => c.id === audience);
  if (circle === undefined || (!circle && scopes.includes("circle.suggest")))
    return retry(403,"请选择仍是成员的圈子，或取消勾选按圈规拟稿。");
  const pins: Pins = {};
  const labels: string[] = [];
  const choices = targets(store,owner,scopes);
  for (const tool of ["project.review","botrank.delegate"] as const) {
    if (!scopes.includes(tool)) continue;
    const selected = choices.find(t => t.tool === tool && t.pin === p.get(tool));
    if (!selected) return retry(403,"授权对象不可用或版本已变化，请重新选择。");
    pins[tool] = selected.pin;
    labels.push(selected.label);
  }
  site.entries.delete(key);
  const code = issue(site,"code_",{
    ...current, pins, phase:"code", expires:Date.now()+60_000, state:"", scopes, circle:circle?.id ?? null,
    audience: [circle ? circle.name + " · " + circle.id.slice(-6) : bound ? "本站成员范围" : "指定工具", ...labels].join(" / "),
  });
  next.searchParams.set("code",code);
  return redirect(next.href);
}

function exchange(store: PlatformStore, site: Site, p: URLSearchParams): ApiGatewayResponse {
  if (p.get("grant_type") !== "authorization_code") return error(400,"unsupported_grant_type");
  if (p.get("resource") !== site.origin + base) return error(400,"invalid_target");
  const key = hash(p.get("code") ?? "");
  const grant = existing(site,key);
  const verifier = p.get("code_verifier") ?? "";
  if (grant?.phase !== "code" || grant.client.clientId !== p.get("client_id") ||
    grant.client.redirectUri !== p.get("redirect_uri") || !/^[\w.~-]{43,128}$/.test(verifier) ||
    grant.challenge !== hash(verifier) || !validSession(store,grant)) return error(400,"invalid_grant");
  // No asynchronous boundary between checking and consuming a one-use code.
  site.entries.delete(key);
  const access_token = issue(site,"bcrm_",{
    ...grant, phase:"access", expires:Date.now() + ttl*1000, challenge:"",
  });
  return {status:200,body:{access_token, token_type:"Bearer", scope:grant.scopes.join(" "), expires_in:ttl}};
}

async function route(
  store: PlatformStore, site: Site, req: ApiGatewayRequest, url: URL, headers: Headers,
): Promise<ApiGatewayResponse> {
  const path=url.pathname;
  const post = req.method === "POST";
  if (headers.host?.toLowerCase() !== new URL(site.origin).host ||
    (headers.origin && headers.origin !== site.origin)) return error(403,"access_denied");
  if (path.startsWith("/.well-known/")) {
    return req.method === "GET" ? {status:200,body:metadata(site,path)} : notAllowed("GET");
  }
  const type = headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
  if ((req.rawBody?.length ?? 0) > 32000 || url.search.length > 8192) return error(413);
  if (path === base) {
    const challenge = 'Bearer resource_metadata="' + site.origin + resourceMeta + base + '"';
    const unauthorized = () => error(401, "invalid_token", {"www-authenticate":challenge});
    const bearer = /^Bearer (bcrm_[\w-]{43})$/i.exec(headers.authorization ?? "")?.[1];
    if (!bearer) return unauthorized();
    const key = hash(bearer);
    const grant = existing(site,key);
    const alive = () => !!grant && existing(site,key) === grant && validSession(store,grant);
    if (grant?.phase !== "access" || !alive()) return unauthorized();
    if (!post) return notAllowed("POST");
    if (type !== "application/json") return error(415);
    if (url.search) return error(400);
    const result = await remoteRpc(store, req, {...grant, alive}, headers["mcp-protocol-version"]);
    return alive() ? result : unauthorized();
  }
  if (req.method !== "GET" && !post) return notAllowed("GET, POST");
  if (post && type !== "application/x-www-form-urlencoded") return error(415);
  if ((post && url.search) || headers.authorization) return error(400);
  const p = post ? new URLSearchParams(req.rawBody) : url.searchParams;
  if (p.size > 32) return error(400);
  const fields = new Set<string>();
  for (const key of p.keys()) {
    if (key === "scope" && post && path === authorize) continue;
    if (fields.has(key)) return error(400);
    fields.add(key);
  }
  if (path === authorize || path === grants) return browser(store,site,path,post,p,headers);
  if (!post) return notAllowed("POST");
  if (path === token) return exchange(store,site,p);
  if (!p.get("token") || !p.get("client_id")) return error(400);
  const key = hash(p.get("token") ?? "");
  const entry = existing(site,key);
  if (entry?.phase === "access" && entry.client.clientId === p.get("client_id"))
    site.entries.delete(key);
  return {status:200,body:"",contentType:"text/plain; charset=utf-8"};
}

export async function handleMobileRemote(
  store: PlatformStore, req: ApiGatewayRequest, url: URL, headers: Headers,
): Promise<ApiGatewayResponse | null> {
  if (!paths.has(url.pathname)) return null;
  let response: ApiGatewayResponse;
  try {
    const site = configure(store);
    response = site ? await route(store, site, req, url, headers) : error(404,"not_found");
  } catch {
    response = error(503,"temporarily_unavailable");
  }
  return {...response,headers:{"cache-control":"no-store","pragma":"no-cache",
    "referrer-policy":"no-referrer",...response.headers}};
}
