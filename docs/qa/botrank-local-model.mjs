// Use a dedicated *loopback-only* chat-completions server. No real account,
// external API, network model discovery, persisted database or live order.
import { Buffer } from "node:buffer";
import assert from "node:assert/strict";
import { log } from "node:console";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { BotCampApiGateway } from "../../services/api/dist/index.js";

const upstream=Number(process.env.BOTCAMP_CIRCLE_LOCAL_PORT);
const model=process.env.BOTCAMP_CIRCLE_LOCAL_MODEL;
if(!Number.isInteger(upstream) || upstream<1 || upstream>65535 || !model) {
  throw new Error("Configure the isolated loopback server port and model name.");
}
async function listen(server) {
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  return server.address().port;
}
async function stop(server) {
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
const requests=[];
let fail=false;
const counter=createServer(async(req,res)=>{
  try {
    assert.equal(req.url,"/v1/chat/completions");
    const data=[];
    for await(const chunk of req) data.push(chunk);
    const body=Buffer.concat(data).toString();
    const prompt=JSON.parse(body).messages[0].content;
    const event={prompt};
    requests.push(event);
    if(fail){res.writeHead(503);res.end();return;}
    const reply=await globalThis.fetch("http://127.0.0.1:"+upstream+req.url,{
      method:"POST",body,headers:{"content-type":"application/json"},
      redirect:"error",signal:globalThis.AbortSignal.timeout(40_000),
    });
    const raw=await reply.text();
    const json=JSON.parse(raw);
    event.usage=json.usage;
    event.status=reply.status;
    event.proposal=json.choices?.[0]?.message?.content;
    res.writeHead(reply.status,{"content-type":"application/json"});
    res.end(raw);
  }catch{res.writeHead(502);res.end();}
});
const gateway=new BotCampApiGateway({
  platformDbPath:":memory:",deploymentMode:"saas",autoSeedPlatform:false,
  cleanWorkspaceBootstrap:true,allowDevImpersonation:false,
});
const server=gateway.createNodeHttpServer();
try{
  const base="http://127.0.0.1:"+await listen(server)+"/v1/platform/botrank";
  process.env.BOTCAMP_CIRCLE_LOCAL_PORT=String(await listen(counter));
  const owner=gateway.platformStore.registerHumanAccount({
    handle:"local_rank_test",display_name:"Private Name",password:randomBytes(18).toString("hex")+"!Aa",
  });
  const request=async(action,code=200,assistant=false)=>{
    const res=await globalThis.fetch(base+(assistant?"/assistant":""),{
      method:"POST",redirect:"error",signal:globalThis.AbortSignal.timeout(50_000),
      headers:{authorization:"Bearer "+owner.session_token,"content-type":"application/json"},
      body:JSON.stringify(action),
    });
    assert.equal(res.status,code);
    return res.json();
  };
  const examples=[
    {domain:"trade",role:"supply",text:"木柄软毛刷是我们店的主打，工坊位于昆明，主要销往南美。"},
    {domain:"agent",role:"supply",text:"团队的主业是音频转写，按次结算，单次收费2元。"},
    {domain:"trade",role:"demand",text:"采购500个保温杯，必须定制包装，常规单价20元以内，若10天交付可接受23元，最晚30天交货。"},
  ];
  let enriched=0;
  for(const sample of examples){
    const action={kind:"preview",...sample};
    const before=requests.length;
    const rules=await request(action);
    await request({...action,model:"local"},403);
    await request({...action,model:"local",confirmed:true},403,true);
    assert.equal(requests.length,before);
    const start=performance.now();
    const result=await request({...action,model:"local",confirmed:true});
    const ms=Math.round(performance.now()-start);
    assert.equal(requests.length,before+1);
    const event=requests.at(-1);
    assert.equal(event.status,200,"The local model must actually complete an inference");
    assert.ok(event.proposal,"The local model returned no content");
    assert.equal(JSON.parse(event.prompt).text,sample.text);
    for(const secret of [owner.actor.actor_id,owner.session_token,"local_rank_test","Private Name"]) assert.ok(!event.prompt.includes(secret));
    const facts=result.draft.facts;
    if(sample===examples[0]){
      assert.equal(facts.product,"木柄软毛刷");
      assert.equal(facts.city,"昆明");
      assert.equal(facts.market,"南美");
    }
    if(sample.domain==="agent"){
      assert.equal(facts.capability,"音频转写");
      assert.equal(facts.load,undefined);
    }
    if(sample.role==="demand")assert.deepEqual(facts,rules.draft.facts);
    const added=Object.keys(facts).filter(key=>!Object.hasOwn(rules.draft.facts,key));
    for(const [key,value] of Object.entries(rules.draft.facts))assert.deepEqual(facts[key],value);
    for(const e of result.draft.evidence.filter(e=>e.source==="agent")){
      assert.equal(sample.text.slice(e.offset,e.offset+e.quote.length),e.quote);
      assert.equal(e.confirmed,false);
    }
    const record={model,domain:sample.domain,ms,usage:event.usage,added,facts,pending:result.draft.missing,notice:result.notice};
    log(JSON.stringify(record));
    if(added.length)enriched++;
  }
  fail=true;
  const action={kind:"preview",...examples[0]};
  const baseDraft=(await request(action)).draft;
  const fallback=await request({...action,model:"local",confirmed:true});
  assert.deepEqual(fallback.draft,baseDraft);
  assert.ok(fallback.notice);
  assert.equal(requests.length,examples.length+1);
  const view=await request({kind:"list"});
  assert.deepEqual(view.intents,[]);
  assert.deepEqual(view.cards,[]);
  log(JSON.stringify({enriched,examples:examples.length,timeoutOrFailureFallback:"503",unauthorizedCalls:0,published:0}));
  assert.ok(enriched>0,"No sample received usable evidence from the local model");
}finally{
  await stop(server);
  await stop(counter);
  gateway.close();
}
