import {Buffer} from 'node:buffer'
import console from 'node:console'
import {randomUUID, createHash} from 'node:crypto'
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import process from 'node:process'
import {performance} from 'node:perf_hooks'
import {BotCampApiGateway} from '../../services/api/dist/index.js'

// M2. Local OpenAI-compatible streaming, no vendor account or external endpoint.
const [, , port] = process.argv
if (!/^[1-9]\d{0,4}$/.test(port) || +port>65535 || process.argv.length!==3)
  throw Error('Usage: node docs/qa/v56-sales.mjs LOCAL_LLAMA_PORT')
const base='http://127.0.0.1:'+port
const props=await globalThis.fetch(base+'/props',{redirect:'error',signal:globalThis.AbortSignal.timeout(5000)})
if (!props.ok) throw Error('Local llama-server unavailable')
const {model_alias:model, build_info:server,default_generation_settings:{params:{seed,temperature}}}=await props.json()
if(!model || seed!==55 || temperature!==0) throw Error('Expected model, seed 55 and temperature 0')
process.umask(0o077)
mkdirSync('out/qa',{recursive:true})
const out=mkdtempSync(join(process.cwd(),'out/qa/m2-'))
console.log('Evidence',out)
process.chdir(out)
process.env.BOTCAMP_ALLOW_LOOPBACK_LLM_BASE_URL='true'
const requests=[],results=[],inputs=[],sha=x=>createHash('sha256').update(x).digest('hex')
const gateway=new BotCampApiGateway({platformDbPath:':memory:',cleanWorkspaceBootstrap:true,autoSeedPlatform:false,
 allowDevImpersonation:false,defaultBrowserPrincipalId:null,
 cloudLlmFetch:async (url,init)=>{
   if(String(url)!==base+'/v1/chat/completions'||init.redirect!=='error')throw Error('Unexpected destination')
   const {messages,model:requested,stream}=JSON.parse(init.body)
   if(requested!==model||stream!==true)throw Error('Unexpected protocol')
   const entry={model,stream,messages}
   requests.push(entry)
   const response=await globalThis.fetch(url,init)
   entry.http=response.status
   return response
 }})
const save=()=>writeFileSync(join(out,'m2.json'),JSON.stringify({model,server,seed,temperature,route:'single cloud_api, local OpenAI-compatible streaming only',results,requests},null,2),{mode:0o600})
try {
 const {session_token,actor}=gateway.platformStore.registerHumanAccount({handle:'m2_owner',display_name:'合成门店',password:randomUUID()})
 async function call(path,body){
   const r=await gateway.dispatch({path:'/v1/platform/'+path,method:body?'POST':'GET',headers:{authorization:'Bearer '+session_token},...(body?{body}:{})})
   if(r.status<200||r.status>=300)throw Error(path+' HTTP '+r.status+' '+r.body?.error?.code)
   return r.body
 }
 // Local server has no authentication. App requires a nonempty value, confined to in-memory synthetic fixture.
 const {provider}=await call('ai/providers',{display_name:'本机 Qwen',protocol:'openai_compatible',base_url:base+'/v1',default_model:model,api_key:randomUUID()})
 const {bot}=await call('bots',{handle:'m2_local',display_name:'销量核对',bot_engine:'cloud_api',cloud_provider_id:provider.provider_id,cloud_model:model,
   system_prompt:'只依据当前任务资料计算。将用户要求的单行正文放入唯一的 ```artifact:result.txt 代码块，下一行写正文，另起一行用 ``` 结束。不写其他文字。修订时交付修改后的完整正文。'})
 const cases=[[136,74,115],[3,5,6],[3,5,7],[7,3,5]]
 const sales=values=>values.map((v,i)=>'门店'+(i+1)+' 销量 '+v+' 台').join('\n')
 const data=cases.map(sales)
 const question='@'+bot.handle+' /task 根据附件里的门店数据计算总销量。仅输出「合计：X 台」。'
 const readTasks=async()=> (await call('workspace/tasks')).items
 const readMessages=async tid=>(await call('im/threads/'+tid+'/messages')).messages
 for(let i=0;i<=cases.length;i++){
   const revision=i===cases.length,k=revision?1:i,start=performance.now(),before=requests.length
   const r={id:'M2-'+(i+1),values:cases[k],expected:(revision?'总销量：':'合计：')+cases[k].reduce((a,b)=>a+b,0)+' 台'}
   results.push(r)
   try{
     if(!revision){
       const {thread}=await call('im/threads',{thread_kind:'group',title:'整理门店销量',member_handles:[bot.handle]})
       const thread_id=thread.thread_id
       const {upload}=await call('uploads',{thread_id,filename:'sales.txt',mime_type:'text/plain',content_base64:Buffer.from(data[k]).toString('base64')})
       inputs[k]={thread_id,id:upload.upload_id}
       await call('im/threads/'+thread_id+'/messages',{body:question,collab_execution_mode:'single',client_message_id:randomUUID(),attachments:[{kind:'file',title:'sales.txt',upload_id:upload.upload_id}]})
     }else{
       r.feedback='保留原来的数字和单位，仅将“合计”改为“总销量”。只交付修改后的单行正文。'
       await call('workspace/tasks/'+results[k].taskId+'/revise',{feedback:r.feedback})
     }
     await gateway.botOrchestrator.waitForIdle()
     const {thread_id,id}=inputs[k], tasks=await readTasks()
     const selected=tasks.filter(t=>t.thread_id===thread_id)
     const task=selected[0], history=await readMessages(thread_id)
     const replies=history.filter(m=>m.sender.handle===bot.handle&&m.streaming_state==='final')
     r.replies=replies.map(m=>m.body)
     r.taskId=task?.task_id;r.title=task?.title;r.revision=task?.revision;r.status=task?.status
     r.artifacts=task?.artifacts.map(a=>a.content)
     r.fileSha=sha(gateway.platformStore.getUploadRawForActor(id,actor.actor_id).data)
     r.originalPreserved=r.fileSha===sha(data[k])&&history.some(m=>m.body===question&&m.attachments.some(a=>a.upload_id===id))
     const messages=requests[before]?.messages?.map(m=>m.content).join('\n')||''
     r.inference=requests.length===before+1&&requests[before]?.http===200
     const included=d=>messages.includes(d)||messages.includes(JSON.stringify({只读内容:d}))
     r.correctContext=(!revision?included(data[k]):messages.includes(r.feedback)&&messages.includes(results[k].expected))&&data.every((d,j)=>j===k||!included(d))
     r.sameTask=revision?task?.task_id===results[k].taskId&&task?.revision===results[k].revision+1&&results[k].replies.some(t=>r.replies.includes(t)):results.slice(0,i).every(prev=>prev.taskId!==r.taskId&&prev.title===r.title)
     r.exactArtifact=r.artifacts?.length===1&&task.artifacts[0].filename==='result.txt'&&r.artifacts[0].trim()===r.expected
     r.exactMessage=r.replies.at(-1)?.trim()===r.expected
     r.pass=Boolean(selected.length===1&&r.inference&&r.originalPreserved&&r.sameTask&&r.correctContext&&r.status==='delivered'&&r.exactArtifact)
   }catch(e){r.error=e.message;r.pass=false}
   r.ms=Math.round(performance.now()-start)
   save();console.log(JSON.stringify(r))
 }
 const passed=results.filter(x=>x.pass).length
 console.log({passed,total:results.length,requests:requests.length})
 if(passed!==5||requests.length!==5)process.exitCode=1
}finally{save();gateway.close()}
