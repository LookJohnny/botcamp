import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import type { A2ANegotiationSessionView, CommercialDealMilestoneView } from "../packages/contracts/src/index.js";
import { BotCampApiGateway } from "../services/api/src/index.js";
import type {
  DraftCommercialProposalResponse, OwnerTaskClientAcceptanceView,
  PlatformSocialPostView, PublicClientAcceptanceLandingView, ScreeningSessionView,
} from "../services/api/src/platform-store.js";
import { extractStructuredLeadBudget } from "../services/api/src/screening-engine.js";

let gateway: BotCampApiGateway;
afterEach(() => gateway?.close());

function setup() {
  gateway = new BotCampApiGateway({
    platformDbPath:":memory:", autoSeedPlatform:true, cleanWorkspaceBootstrap:true,
    allowDevImpersonation:false, defaultBrowserPrincipalId:null,
  });
  const client = (token?:string) => async <T>(
    path:string, body?:unknown, status?:number, method:"GET" | "POST" | "PATCH"=body?"POST":"GET",
  ) => {
    const result = await gateway.dispatch({
      method, path:"/v1/platform/"+path,
      headers:token ? {authorization:"Bearer "+token} : {},
      ...(body ? {body} : {}),
    });
    expect(status ? result.status === status : result.status < 300, path+" HTTP "+String(result.status)).toBe(true);
    return result.body as T;
  };
  const guest = client();
  const register = async (handle:string) => {
    const {session_token} = await guest<{session_token:string}>("auth/register", {
      handle, display_name:handle, password:randomUUID(),
    });
    return client(session_token);
  };
  return {guest,register};
}

const sellerBody = "杭州工作室提供企业商城前端定制，开发周期至少30天，人民币5万元起。";
const questions = "你们的预算是多少？交付期限是哪天？";
const reject = "人民币不足5万元，或者要求交付时间少于30天的请婉拒。";
const brief = "请定制企业书城商城前端，具体计划包括商品列表、商品详情、订单页。";

async function pair() {
  const {guest,register}=setup();
  const seller=await register("seller_studio");
  const buyer=await register("buyer_studio");
  const publish=async (body=sellerBody, goal=body, rejectRules=reject) => {
    const hiring = body.startsWith("招聘");
    const result = await seller<{post:PlatformSocialPostView}>("social/posts",{
      title:"", body, post_category:hiring?"hiring":"service", allow_agent_assist:true,
      screening:{enabled:true,goal,questions:hiring?"你有几年 React 开发经验？什么时候能入职？":questions,reject_rules:rejectRules},
    });
    return result.post;
  };
  const inquire = async (post:PlatformSocialPostView, text:string) => {
    const {session}=await buyer<{session:ScreeningSessionView}>("social/posts/"+post.post_id+"/inquire",{});
    expect(session.reject_rules).toBe("");
    await buyer("im/threads/"+session.thread_id+"/messages",{body:text});
    await gateway.botOrchestrator.waitForIdle();
    return (await seller<{session:ScreeningSessionView}>("screening/sessions/"+session.session_id)).session;
  };
  const negotiate=async (post:PlatformSocialPostView, yuan:number, days:number) => {
    const result=await buyer<{session:A2ANegotiationSessionView}>("a2a/negotiations",{
      source_post_id:post.post_id, topic_title:post.title, public_brief:brief,
      public_initial_budget:{amount_minor:yuan*100,currency:"CNY"},
      target_delivery_days:days,max_turns:4,auto_run_to_conclusion:true,
    });
    return result.session;
  };
  return {guest,seller,buyer,publish,inquire,negotiate};
}

it.each([
  ["六万五千元",65000], ["六万零五百元",60500], ["8万，首付2万元",80000],
  ["8万元含首付款2万元",80000], ["3万元，竞品报价8万",30000], ["3万元，现有日活10万",30000],
  ["3万元，日活10万，实际总预算改为6万",60000], ["49,999元",49999],
  ["五点五万元",55000], ["4万9千元",49000], ["5万零1元",50001], ["5万5千元",55000],
  ["5万5千",55000], ["五万五千",55000], ["5万零500元",50500],
  ["4万元，含1万预付款",40000], ["8万，其中2万为首付",80000],
  ["4万元，已有10万注册用户",40000], ["3万元，上月营收10万元",30000],
  ["8万元，首付款2万元，更正后预算为5万2千元",52000],
  ["8万元首付2万元",80000], ["4万，注册用户10万",40000],
  ["调整后按销售额看板项目预算8万元",80000],
] as const)("isolates project budget in %s",(text,yuan)=>{
  expect(extractStructuredLeadBudget("项目预算"+text)?.amount_minor).toBe(yuan*100);
});

it("does not infer a client budget from a deposit, daily users or a rival bid alone",()=>{
  for(const text of ["首付款2万元","当前日活10万","竞品报价8万","其中2万为首付","已有10万注册用户","月营收10万元"]) {
    expect(extractStructuredLeadBudget(text)).toBeNull();
  }
});

it("uses the full project budget in direct screening and the scorecard", async () => {
  const {publish, inquire} = await pair();
  for (const [budget, expected, label] of [
    ["5万5千元","matched","5万5千元"],
    ["8万，其中2万为首付","matched","8万"],
    ["4万元，已有10万注册用户","mismatched","4万元"],
    ["3万元，上月营收10万元","mismatched","3万元"],
  ] as const) {
    const result = await inquire(await publish(), brief+"项目预算"+budget+"，要求35天交付。");
    expect(result.status, budget).toBe(expected);
    expect(result.scorecard?.original_budget_text).toBe(label);
  }
});

it.each([[49999,35,false],[50000,30,true],[50001,31,true],[80000,29,false],[1000,3,false]] as const)(
  "applies the same hard constraints for %i yuan and %i days",async (yuan,days,ok)=>{
    const {publish,inquire,negotiate}=await pair();
    const post=await publish();
    const direct=await inquire(post,brief+"预算为"+String(yuan)+"元，要求"+String(days)+"天交付。");
    const agent=await negotiate(post,yuan,days);
    const expected=ok?"matched":"mismatched";
    expect([direct.status,agent.terminal_outcome]).toEqual([expected,expected]);
    expect(direct.scorecard?.hard_disqualifier===null).toBe(ok);
    if(!ok)expect(agent.my_conclusion_card?.agreed_offer).toBeNull();
  },
);

it("updates derived post criteria only for new sessions and keeps custom rules",async()=>{
  const {seller,publish,inquire}=await pair();
  const text="招聘前端开发工程师，要求至少5年 React 开发经验，地点杭州。";
  const next=text.replace("5年","2年");
  const reply="我有3年 React 前端开发经验，在杭州工作生活，下周能入职。";
  const edit=async (post:PlatformSocialPostView) => (await seller<{post:PlatformSocialPostView}>(
    "social/posts/"+post.post_id,{body:next,title:"",tags:[]},200,"PATCH")).post;
  const automatic=await publish(text,text,"");
  const edited=await edit(automatic);
  expect((await inquire(edited,reply)).status).toBe("matched");
  const custom=await publish(text,"至少6年 React 开发经验","");
  const prev=await inquire(custom,reply);
  const customEdit=await edit(custom);
  expect(customEdit.screening?.goal).toBe("至少6年 React 开发经验");
  expect((await seller<{session:ScreeningSessionView}>("screening/sessions/"+prev.session_id)).session.criteria_summary).toBe(prev.criteria_summary);
});

async function draft(days:number) {
  const {seller,buyer,publish,negotiate,guest}=await pair();
  const session=await negotiate(await publish(),80000,days);
  expect(session.my_conclusion_card?.agreed_offer?.delivery_days).toBe(days);
  const url="a2a/negotiations/"+session.session_id+"/decision";
  const decision={decision:"accept",auto_draft_deal_proposal:true};
  await buyer(url,decision);
  const {drafted_proposal:proposal}=await seller<{drafted_proposal:DraftCommercialProposalResponse}>(url,decision);
  const path="workspace/tasks/"+proposal.task_id;
  const {acceptance}=await seller<{acceptance:OwnerTaskClientAcceptanceView}>(path+"/client-acceptance",{status:"active"});
  const publicPath="public-acceptance/"+acceptance.token;
  const read=()=>guest<PublicClientAcceptanceLandingView>(publicPath);
  const sign=async ()=>{
    const state=await read();
    await guest(publicPath+"/decision",{
      decision:"accept_scope",signer_name:"测试客户",signer_contact:"test@example.test",
      expected_revision:state.current_revision,expected_content_sha256:state.current_content_sha256,
    });
    return read();
  };
  return {path,publicPath,proposal,seller,guest,sign,read};
}

it.each([30,31,32,35])("keeps an agreed %i-day term through recompile, signature and schedule",async days=>{
  const {proposal,path,seller,sign}=await draft(days);
  expect(proposal.compilation?.delivery_weeks).toBe(days/7);
  const term=days%7===0?String(days/7)+" 周":String(days)+" 天";
  expect(proposal.task.checked_items?.[1]).toContain(term);
  await seller(path+"/recompile-proposal",{quoted_total_minor:8000000});
  const signed=await sign();
  expect(signed.delivery_weeks).toBe(days/7);
  expect(signed.latest_receipt?.locked_delivery_weeks).toBe(days/7);
  expect(signed.milestones?.at(-1)?.planned_week_range).toContain(term);
  expect(signed.milestones?.reduce((sum,m)=>sum+m.amount_minor,0)).toBe(8000000);
});

it("binds a stage receipt to nonblank content and rejects a stale confirmation",async()=>{
  const {sign,seller,path,guest,publicPath,read}=await draft(35);
  const m=(await sign()).milestones?.[0];
  if(!m)throw new Error("missing milestone");
  const suffix="/milestones/"+m.milestone_id;
  const send=(text:string,status?:number)=>seller(path+suffix,{delivery_status:"preview_submitted",preview_note_md:text},status);
  const accept=(hash?:string,status?:number)=>guest(publicPath+suffix+"/action",{
    action:"accept_stage_delivery",actor_name:"测试客户",expected_preview_sha256:hash,
  },status);
  const stage=async()=> (await read()).milestones?.[0] as CommercialDealMilestoneView;
  await send("   ",400);
  await send("A");
  await seller(path+suffix,{delivery_status:"client_accepted"},409);
  const hash=(await stage()).preview_sha256;
  expect(hash).toBeTruthy();
  await accept(hash);
  const a=await stage();
  expect(a.client_acceptance_receipt_code).toBeTruthy();
  await accept(hash);
  expect((await stage()).client_acceptance_receipt_code).toBe(a.client_acceptance_receipt_code);
  await send("B");
  const revised=await stage();
  expect(revised.client_accepted_at).toBeNull();
  expect(revised.client_acceptance_receipt_code).toBeNull();
  await accept(hash,409);
  await accept(revised.preview_sha256);
  expect((await stage()).client_acceptance_receipt_code).not.toBe(a.client_acceptance_receipt_code);
});
