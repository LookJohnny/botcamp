import { createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { BotRankDomain, BotRankFacts, BotRankRole } from "@botcamp/contracts";
import { clean, invalid } from "../circle-rules.js";
import { validField } from "./constraints.js";

export interface Introduction {
  id:string;
  issuer:string;
  audience:string;
  alias:string;
  summary:string;
  domain:BotRankDomain;
  role:BotRankRole;
  facts:BotRankFacts;
  expiresAt:number;
  issuedAt:number;
  revoked:boolean;
}
const maxAge=86_400_000;
const prefix="botrank.introduction.v1.";
function key(value:string) {
  try {
    const publicKey=createPublicKey({key:Buffer.from(clean(value,80,"接收方公钥"),"base64url"),format:"der",type:"spki"});
    if(publicKey.asymmetricKeyType==="ed25519" && publicKey.export({format:"der",type:"spki"}).toString("base64url")===value) return publicKey;
  }catch{ /* malformed key */ }
  return invalid("请检查对方提供的公开接收码。");
}

/** A per-principal, per-scope key. No directory, owner ID, raw text or private bounds travel with the card. */
export function identity(db:DatabaseSync,owner:string,scope:string) {
  let r=db.prepare("SELECT pub,priv FROM br_identity WHERE owner=? AND scope=?").get(owner,scope);
  if(!r){
    const pair=generateKeyPairSync("ed25519");
    const pub=pair.publicKey.export({format:"der",type:"spki"}).toString("base64url");
    const priv=pair.privateKey.export({format:"pem",type:"pkcs8"}).toString();
    db.prepare("INSERT INTO br_identity(owner,scope,pub,priv) VALUES(?,?,?,?)").run(owner,scope,pub,priv);
    r={pub,priv};
  }
  return {issuer:String(r.pub),privateKey:String(r.priv)};
}
export function issue(identity:{issuer:string;privateKey:string},audience:string,
  card:Pick<Introduction,"alias"|"summary"|"domain"|"role"|"facts"|"expiresAt">,revokes?:string) {
  key(audience);
  if(identity.issuer===audience)invalid("需要不同的接收方。");
  const issuedAt=Date.now();
  const doc:Introduction={issuer:identity.issuer,audience,id:revokes??randomUUID(),issuedAt,
    revoked:!!revokes,expiresAt:Math.min(issuedAt+maxAge,card.expiresAt),alias:card.alias,summary:card.summary,
    domain:card.domain,role:card.role,facts:card.facts};
  const payload=Buffer.from(JSON.stringify(doc)).toString("base64url");
  return {id:doc.id,envelope:payload+"."+sign(null,Buffer.from(prefix+payload),identity.privateKey).toString("base64url")};
}
export function receive(audience:string,issuer:string,envelope:string):Introduction {
  const [payload,signature,...rest]=clean(envelope,32000,"介绍信").split(".");
  if(!payload || !signature || rest.length || !verify(null,Buffer.from(prefix+payload),key(issuer),Buffer.from(signature,"base64url")))
    invalid("介绍信签名不匹配。");
  let d:Introduction;
  try {d=JSON.parse(Buffer.from(payload,"base64url").toString()) as Introduction;}
  catch {return invalid("无效的介绍信。");}
  if(!d || d.audience!==audience || d.issuer!==issuer || typeof d.id!=="string" || !/^[a-z0-9-]{36}$/i.test(d.id) ||
    typeof d.revoked!=="boolean" || !Number.isSafeInteger(d.issuedAt) || d.issuedAt>Date.now()+60_000 ||
    !Number.isSafeInteger(d.expiresAt) || d.expiresAt<=Date.now() || d.expiresAt-d.issuedAt>maxAge ||
    !["sport","talent","agent","trade","investment","custom"].includes(d.domain) ||
    !["supply","demand","buddy"].includes(d.role) || !d.facts || Array.isArray(d.facts) ||
    typeof d.facts!=="object" || Object.keys(d.facts).length>48)invalid("接收范围、格式或有效期不符。");
  clean(d.alias,32,"化名");clean(d.summary,180,"简介");
  for(const [k,v] of Object.entries(d.facts)) {
    if(!validField(k)||!(typeof v==="boolean" || Number.isFinite(v) || (typeof v==="string" && v.length<=160)))invalid("无效的对外字段。");
  }
  delete d.facts.verified;
  return d;
}
