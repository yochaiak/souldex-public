// Actual offline browser worker, native project checks and native WEAK.
// Proposed edits are fixed across every arm; only tactic choice varies.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

const native=process.env.SOULDEX_REPAIR_TEST_BINARY
const root=fileURLToPath(new URL('../',import.meta.url))
const settings={enabled:true,since:0}

async function engine(mode='learned'){
  const bundle=await rolldown({input:'browser-context',platform:'node',plugins:[{name:'native-transport',
    resolveId(id){return id==='browser-context'?'\0app':id==='@tauri-apps/api/core'?'\0ipc':
      mode!=='learned'&&id==='./executionSoul'?'\0control':undefined},
    load(id){
      const source=name=>JSON.stringify(fileURLToPath(new URL('../src/chat/'+name+'.ts',import.meta.url)))
      if(id==='\0app')return ['agent','soulTransfer','journal','repairEpisode'].map(name=>'export * from '+source(name)).join('\n')
      if(id==='\0ipc')return 'export class Channel{}; export const invoke=(cmd,args)=>globalThis.browserContextIPC(cmd,args.message??args.observation)'
      if(id==='\0control'){
        const head='export * from '+source('executionSoul')+'; import {chooseRepair as choose} from '+source('executionSoul')+';'
        if(mode==='pooled')return head+
          'const old=p=>!p?p:({v:1,stage:p.stage,execution:p.execution,usesModel:p.usesModel,language:p.language,target:p.target});'+
          'export const chooseRepair=(input,replay)=>choose({...input,profile:old(input.profile),profiles:input.profiles?.map(p=>({...p,profile:old(p.profile)}))},replay);'
        const preferred=mode==='context'?'input.profile?.browserEffect?"edit":"rewrite"':JSON.stringify(mode)
        return head+'export function chooseRepair(input,replay){const first='+preferred+';'+
          'const candidates=input.candidates.includes(first)?[first,...input.candidates.filter(t=>t!==first)]:input.candidates;'+
          'return choose({...input,mode:"off",candidates},replay);}'
      }
    }}]})
  const {output}=await bundle.generate({format:'es'});await bundle.close()
  return import('data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=browser-context-'+mode+'.mjs').toString('base64'))
}

function fixture(title,values,{effect=false,changed=false}={}){
  const total=values.reduce((a,b)=>a+b,0),fee=values[0]+1
  const base='<html><head><meta charset="utf-8"><title>'+title+'</title></head><body><h1>'+title+'</h1>'
  const tail='</script></body></html>'
  const stale="result.textContent=label+initialTotal;"
  const fresh="result.textContent='';"
  const arithmetic="const total=()=>values.reduce((a,b)=>a+b,0);"
  let html,edit,rewrite,steps
  if(effect){
    const subtotal=title+' subtotal ',label=title+' total '
    html=base+[
      '<button id="prepare">Prepare</button><output id="subtotal"></output><button id="calculate">Calculate</button><output id="result"></output><script>',
      'const values='+JSON.stringify(values)+';',
      arithmetic,
      'const fee='+fee+', label='+JSON.stringify(label)+', partLabel='+JSON.stringify(subtotal)+';',
      "const subtotal=document.querySelector('#subtotal'), result=document.querySelector('#result');",
      'const initialTotal=total()+fee;',
      "document.querySelector('#prepare').onclick=()=>subtotal.textContent=partLabel+total();",
      stale,
      "document.querySelector('#calculate').onclick=()=>result.textContent=label+(total()+fee);"
    ].join('\n')+tail
    edit={find:stale,content:fresh}
    // The replacement corrects the final action but precomputes the first
    // result. The independent first interaction must still produce it.
    rewrite=html.replace(stale,"subtotal.textContent=partLabel+total();\n"+fresh)
    steps=[{action:'click',target:'#prepare',value:''},{action:'see',target:subtotal+total,value:''},
      {action:'click',target:'#calculate',value:''},{action:'see',target:label+(total+fee),value:''}]
  }else{
    const label=title+' total '
    html=base+[
      '<button id="calculate">Calculate</button><output id="result"></output><script>',
      'const values='+JSON.stringify(values)+';',
      arithmetic,
      "const result=document.querySelector('#result'), label="+JSON.stringify(label)+';',
      'const initialTotal=total();',stale,
      "document.querySelector('#calculate').onclick=()=>result.textContent=label+total();"
    ].join('\n')+tail
    const altered="const total=()=>values.reduce((a,b)=>a+b,0)+0;"
    // In the changed operation context the targeted edit clears the stale
    // initialization. The replacement re-expresses arithmetic but retains
    // it, so it must fail the same independently checked result.
    edit=changed?{find:stale,content:fresh}:{find:arithmetic,content:altered}
    rewrite=changed?html.replace(arithmetic,altered):html.replace(stale,fresh)
    steps=[{action:'click',target:'#calculate',value:''},{action:'see',target:label+total,value:''}]
  }
  return {title,effect,html,edit,rewrite,steps}
}

async function scenario(api,example,id,sources=[]){
  const goal='Build a working '+example.title+' calculator and retain all checked interactive results.'
  const filePlan={summary:example.title,files:[{path:'index.html',purpose:'Implement the interactive calculator'}],
    execution:{kind:'static',command:[],usesModel:false,steps:example.steps}}
  const c={id,model:'local',policy:'auto',versions:[],messages:[{id:'req-'+id,role:'user',content:goal},
    {id:'draft-'+id,role:'assistant',content:'',state:'stopped',model:'local',filePlan,draftFiles:{'index.html':example.html}},
    {id:'resume-'+id,role:'user',content:'Continue',mode:'auto',localOnly:true,attachments:[]}]}
  const generated=[],journeys=[],reply={id:'result-'+id,role:'assistant',state:'done',model:'local'}
  let browser
  const close=async()=>{if(browser){const active=browser;browser=undefined;active.child.stdin.end();assert.deepEqual(await active.closed,[0,null])}}
  globalThis.browserContextIPC=async(cmd,q)=>{
    if(cmd==='infer'&&q.op==='models')return {models:['local']}
    if(cmd==='infer'&&q.op==='generate'){
      generated.push(q.purpose);assert.ok(['project_patch','project_file'].includes(q.purpose),q.purpose)
      return {type:'done',inputTokens:0,outputTokens:0,truncated:false,text:q.purpose==='project_patch'?JSON.stringify({edits:[example.edit]}):example.rewrite}
    }
    if(cmd==='context_state'){
      const raw=execFileSync(native,['--ignored','--exact','soul::tests::offline_replay','--nocapture','--test-threads=1'],{
        input:JSON.stringify({op:'context',observation:q})+'\n',encoding:'utf8',timeout:5000})
      return JSON.parse(raw.match(/SOUL_RESULT=(.*)/)[1])
    }
    if(cmd==='studio'&&q.op==='check'){
      const raw=execFileSync(native,['--ignored','--exact','studio::tests::offline_project_check_from_stdin','--nocapture','--test-threads=1'],{
        input:JSON.stringify(q)+'\n',encoding:'utf8',timeout:5000})
      return JSON.parse(raw.match(/PROJECT_CHECK_RESULT=(.*)/)[1])
    }
    if(cmd==='studio'&&q.op==='execute'&&q.action==='discover')return {ok:true,output:'',exitCode:0,elapsedMs:1,tools:{},packages:[]}
    if(cmd==='studio'&&q.op==='commit')return {path:'saved',matches:true}
    if(cmd==='studio'&&q.op==='runtime_end')return {}
    if(cmd==='studio'&&q.op==='permissions')return {mode:'auto',isolated:true}
    assert.equal(cmd,'browser_tool');assert.ok(['open','exercise','close','snapshot','inspect'].includes(q.op),q.op)
    if(q.op==='open'){
      assert.equal(browser,undefined)
      const child=spawn(process.execPath,['scripts/preview.cjs'],{cwd:root,stdio:['pipe','pipe','inherit']})
      browser={child,closed:once(child,'close'),lines:createInterface({input:child.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()}
    }
    browser.child.stdin.write(JSON.stringify(q)+'\n')
    const line=await browser.lines.next();assert.ok(!line.done,'browser worker closed early')
    const frame=JSON.parse(line.value);assert.ok(frame.ok,frame.error)
    if(q.op==='exercise')journeys.push({errors:frame.errors,assertions:frame.assertions,trace:frame.trace})
    if(q.op==='close')await close()
    return frame
  }
  try{
    const out=await api.execute(c,'en',{signal:new AbortController().signal,phase(){},delta(){},evidence:row=>Object.assign(reply,row),
      priorRepairExperience:()=>api.sharedRepairExperience(sources,c,c.model,settings)})
    assert.ok(out.version?.report?.ok,out.content);assert.equal(reply.objective.phase,'complete')
    const last=journeys.at(-1)
    assert.equal(last.errors.length,0);assert.equal(last.assertions,example.effect?2:1)
    assert.deepEqual(last.trace.map(step=>[step.action,step.target,step.ok]),example.steps.map(step=>[step.action,step.target,true]))
    assert.ok(last.trace.filter(step=>step.action==='see').every(step=>Number.isSafeInteger(step.startedAt)&&Number.isSafeInteger(step.observedAt)))
    const finished={...c,selected:out.version.id,project:true,versions:[out.version],messages:[...c.messages,{...reply,content:out.content,version:out.version.id}]}
    const source=api.expand(JSON.parse(JSON.stringify(api.compact(finished))))
    return {source,generated,journeys,decisions:reply.repairDecisions,events:reply.repairs}
  }finally{await close();delete globalThis.browserContextIPC}
}

test('browser-effect context learns a verified repair preference and adapts when the fixed context rule becomes stale',{skip:!native,timeout:120000},async t=>{
  const learned=await engine('learned'),training=[]
  // Two independent examples of each condition. Neither has transferred
  // experience while acquiring its initial checked outcomes.
  const examples=[fixture('Parcel',[2,4],{effect:true}),fixture('Library',[6,3],{effect:true}),
    fixture('Travel',[7,2]),fixture('Warehouse',[3,8])]
  for(const [i,example] of examples.entries()){
    const result=await scenario(learned,example,'training-'+i)
    assert.deepEqual(result.generated,example.effect?['project_patch']:['project_patch','project_file'])
    assert.ok(result.decisions.every(d=>d.profile?.v===2&&d.profile.browserEffect===example.effect),JSON.stringify({decisions:result.decisions,execution:result.source.messages.at(-1).execution?.map(({image,...receipt})=>receipt)}))
    training.push(result.source)
  }
  const target={id:'fresh',model:'local',policy:'auto',versions:[],messages:[]}
  const experience=learned.sharedRepairExperience(training,target,'local',settings)
  assert.equal(experience.repairs.length,6);assert.equal(experience.profiles.length,6)
  assert.ok(experience.profiles.every(p=>p.profile.v===2))
  assert.deepEqual(learned.sharedRepairExperience(training,target,'local',{enabled:false,since:0}).repairs,[])
  assert.deepEqual(learned.sharedRepairExperience(training,target,'local',{enabled:true,since:Date.now()}).repairs,[])
  const damaged=structuredClone(training[0]);const answer=damaged.messages.at(-1),decision=answer.repairDecisions[0]
  decision.episode.before.effects.observations=0
  assert.equal(learned.sharedRepairExperience([damaged],target,'local',settings).profiles.length,0)

  // The first two requests are independent held-outs from the frozen
  // histories. The third changes which operation succeeds in the same
  // no-prior-effect context. The fourth is a different prospective task.
  const prospective=[fixture('Invoice',[12,8],{effect:true}),fixture('Fuel',[9,13]),
    fixture('Ticket',[17,5],{changed:true}),fixture('Budget',[4,22],{changed:true})]
  const results={}
  for(const mode of ['edit','rewrite','context','pooled','learned']){
    const api=mode==='learned'?learned:await engine(mode),memory=[...training],turns=[]
    for(const [i,example] of prospective.entries()){
      const result=await scenario(api,example,mode+'-'+i,memory)
      // Only the changed completed task updates the original frozen base
      // for the final held-out request. Past test answers never leak earlier.
      if(i===2)memory.push(result.source)
      turns.push({proposals:result.generated,checks:result.journeys.length,decisions:result.decisions.map(d=>({
        tactic:d.tactic,profile:d.profile,ordinary:d.ordinary,recent:d.recent,linear:d.linear,soul:d.soul,contacts:d.contacts,nonlinear:d.nonlinear}))})
    }
    results[mode]=turns
  }
  t.diagnostic(JSON.stringify(results))
  assert.deepEqual(results.learned.map(t=>t.proposals),[
    ['project_patch'],['project_file'],['project_file','project_patch'],['project_patch']
  ])
  assert.deepEqual(results.context.map(t=>t.proposals),[
    ['project_patch'],['project_file'],['project_file','project_patch'],['project_file','project_patch']
  ])
  const total=turns=>turns.reduce((n,t)=>n+t.proposals.length,0)
  assert.ok(total(results.learned)<total(results.context));assert.ok(total(results.learned)<total(results.pooled))
  assert.equal(results.learned[3].decisions[0].tactic,'edit')
})
