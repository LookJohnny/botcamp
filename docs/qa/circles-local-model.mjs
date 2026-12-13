// Run only with a dedicated local test model. No cloud fallback and no existing accounts.
import { strict as assert } from "node:assert";
import { log } from "node:console";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { PlatformStore } from "../../services/api/dist/platform-store.js";

const port = process.env.BOTCAMP_CIRCLE_LOCAL_PORT;
if (!port || !/^\d+$/.test(port) || !process.env.BOTCAMP_CIRCLE_LOCAL_MODEL) throw Error("Configure an isolated local test server.");
const store = new PlatformStore({dbPath:":memory:",autoSeed:false});
try {
  const owner = store.registerHumanAccount({handle:"factory_demo",display_name:"示例工厂",password:"OnlyForCircleTest-521!"}).actor.actor_id;
  const policy = {template:"trade",region:"any",city:"",admission:"review",tags:["环保餐具"],rules:"",
    fields:["材质","杯盖颜色","包装方式"].map(name=>({name,required:true,match:"exact"})),
    kinds:["supply","demand"],autoMatch:true,moderate:true};
  const circleId=store.circleHub(owner,{kind:"create",name:"餐具采购",policy,confirmed:true,description:""}).circle.id;
  const text="我们供应一批水杯，材质选用不锈钢，杯盖颜色是深绿色，包装方式为独立纸盒。";
  const input = {kind:"suggest",circleId,text};
  const rule=await store.circleHubRequest(owner,input);
  assert.equal(rule.suggestion.method,"local-rules");
  assert.deepEqual(rule.suggestion.draft.fields,{});
  const start=performance.now();
  const result=await store.circleHubRequest(owner,{...input,useModel:true,confirmed:true});
  const {method,draft,missing}=result.suggestion;
  log(JSON.stringify({model:process.env.BOTCAMP_CIRCLE_LOCAL_MODEL,method,fields:draft.fields,missing,ms:Math.round(performance.now()-start)}));
  assert.equal(method,"local-model");
  assert.deepEqual(draft.fields,{材质:"不锈钢",杯盖颜色:"深绿色",包装方式:"独立纸盒"});
  assert.equal(store.circleHub(owner,{kind:"view",circleId}).listings.length,0);
  log("PASS model-assisted draft, zero posts");
} finally {
  store.close();
}
