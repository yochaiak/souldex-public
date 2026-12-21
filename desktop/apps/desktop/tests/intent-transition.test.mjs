import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {existsSync,readFileSync} from 'node:fs'
import {rolldown} from 'rolldown'

// The only scripted model outputs are routing and conversation text.
// The arithmetic case uses the fixed calculator. Project execution and file writes are forbidden.
const compiler=await rolldown({platform:'node',input:'intent-transition',plugins:[{
  name:'intro',
  resolveId(id){if(id==='intent-transition'||id==='@tauri-apps/api/core')return '\0'+id},
  load(id){
    if(id==='\0intent-transition')return ['agent','taskContinuity','projectWork'].map(name=>
      'export * from '+JSON.stringify(new URL('../src/chat/'+name+'.ts',import.meta.url).pathname)).join('\n')
    if(id==='\0@tauri-apps/api/core')return 'export class Channel{}; export const invoke=(name,{message})=>globalThis.intention(name,message)'
  }
}]})
const bundle=await compiler.generate({format:'es'});await compiler.close()
const {execute,canReportStatus,resumable}=await import('data:text/javascript;base64,'+
  Buffer.from(bundle.output[0].code+'\n//# sourceURL=transitions.bundle.mjs').toString('base64'))

function agent(t){
  const calls=[]
  globalThis.intention=async(name,msg)=>{
    calls.push({name,purpose:msg.purpose,messages:msg.messages})
    assert.equal(name,'infer')
    assert.equal(msg.op,'generate')
    assert.ok(['route','chat'].includes(msg.purpose),'Unexpected '+msg.purpose)
    return {type:'done',text:msg.purpose==='route'?'{"action":"chat"}':'An explanation.',inputTokens:2,outputTokens:3}
  }
  t.after(()=>delete globalThis.intention)
  const turn=async c=>execute(c,'en',{signal:new AbortController().signal,phase(){},delta(){}})
  return {turn,calls}
}

function thread(turns){
  const messages=turns.map((raw,i)=>({id:'m'+i,role:i%2?'assistant':'user',
    ...(i%2?{state:'done',model:'local'}:{mode:'auto'}),...(typeof raw==='string'?{content:raw}:raw)}))
  return {id:'owner',messages,versions:[],policy:'off',model:'local'}
}

const calculatorPython='/opt/homebrew/bin/python3.11'
const localCalculator=existsSync(calculatorPython)&&existsSync('/opt/homebrew/lib/python3.11/site-packages/sympy')
test('the offline conversation verifies the Hebrew inventory calculation without inference', {skip:!localCalculator},async t=>{
  const calculator=readFileSync(new URL('../scripts/calculate.py',import.meta.url),'utf8')
  let calculations=0
  globalThis.intention=async(name,message)=>{
    assert.equal(name,'studio')
    assert.equal(message.op,'math')
    assert.equal(message.request.action,'evaluate')
    calculations++
    const reply=execFileSync(calculatorPython,['-IBS','-c',calculator],{
      input:JSON.stringify(message.request),encoding:'utf8',cwd:'/',env:{HOME:'/nonexistent',LANG:'en_US.UTF-8'},timeout:7000
    })
    return JSON.parse(reply)
  }
  t.after(()=>delete globalThis.intention)
  const conversation=thread([{
    content:'יש לי שלוש מחברות וקניתי שתיים. כמה מחברות יש לי עכשיו? ענה בספרה אחת בלבד.',
    mode:'chat',localOnly:true
  }])
  delete conversation.model
  const result=await execute(conversation,'he',{installed:[],signal:new AbortController().signal,phase(){},delta(){}})
  assert.equal(calculations,1)
  assert.equal(result.content,'5')
  assert.equal(result.mathVerified,true)
  assert.deepEqual([result.inputTokens,result.outputTokens],[0,0])
})

function finished(){
  const c=thread(['Build a reading list.','Saved.'])
  const plan={kind:'static',steps:[{action:'click',target:'Add',value:''},
    {action:'see',target:'Book added',value:''}],usesModel:false,command:[]}
  c.selected='v';c.project=true
  Object.assign(c.messages[1],{version:'v',filePlan:{files:[{path:'index.html'}],execution:plan}})
  c.versions=[{id:'v',project:true,owner:'owner',files:{'index.html':'saved'},executionPlan:plan,
    report:{ok:true,workflow:{kind:'static',usesModel:false,status:'passed',ok:true,issue:'',calls:[],modelCalls:0,
      receipts:[{action:'browser',ok:true,assertions:1,steps:plan.steps.map(s=>({...s,ok:true}))}]}}}]
  return c
}

for(const [query,approval,proposal] of [
  ['Could we plan a reading list?','Go ahead.','I can describe a three-card layout. Should I explain it?'],
  ['נוכל לתכנן רשימת קריאה?','כן','אפשר להסביר תצוגה עם שלושה כרטיסים. להסביר אותה?']
]){
  for(const longer of [false,true])test('the last proposal reaches the approval router · '+approval+(longer?' long':' short'),async t=>{
    const {turn,calls}=agent(t)
    const earlier='Would you like me to build the original app?'
    const request=(longer?'Please consider the following detailed notes. '+('First consider the catalog in print. '.repeat(200)):'')+
      'Only discuss layout for now.'
    const c=thread([query,earlier,request,proposal,approval])
    await turn(c)
    const route=calls.find(m=>m.purpose==='route')
    assert.ok(route)
    assert.equal(route.messages.at(-1).content,approval)
    assert.equal(route.messages.at(-2)?.role,'assistant')
    assert.equal(route.messages.at(-2)?.content,proposal)
    assert.ok(route.messages.slice(1).reduce((n,v)=>n+Buffer.byteLength(v.content),0)<=4600)
    assert.deepEqual(calls.map(x=>x.purpose),['route','chat'])
  })
  test('an interrupted topic change cannot revive an older proposal · '+approval,async t=>{
    const {turn,calls}=agent(t)
    const earlier='Would you like me to build the original app?'
    const c=thread([query,earlier,'Cancel that. Explain a table instead.',
      {state:'stopped',content:'Should I publish the table?'},approval])
    const result=await turn(c)
    assert.ok(result.content)
    assert.ok(!JSON.stringify(calls).includes(earlier),'Stale proposal reached the model after a cancelled exchange')
    assert.ok(!JSON.stringify(calls).includes('publish the table'))
    assert.deepEqual(calls,[])
    assert.match(result.content,approval==='כן'?/נקטעה/:/interrupted/)
  })
}

test('repeating status on a completed project needs no model even when a recheck changed the outcome',async t=>{
  const {turn,calls}=agent(t)
  const c=finished()
  for(const [index,text] of ['Where are we?','מה הסטטוס?','Any progress?'].entries()){
    if(index===2)c.versions[0].report.workflow.receipts[0].assertions=0
    assert.equal(canReportStatus(c,text,[]),true,'offline status '+(index+1))
    c.messages.push({id:'q'+index,role:'user',content:text,mode:'auto',inputVersion:c.selected})
    const out=await turn(c)
    assert.match(out.content,index===0?/checks passed/:index===1?/עברו בהצלחה/:/cannot confirm/)
    assert.deepEqual([out.inputTokens,out.outputTokens],[0,0])
    c.messages.push({...out,id:'r'+index,role:'assistant',state:'done',calls:[],model:'local'})
    assert.equal(resumable({...c,messages:[...c.messages,{id:'more',role:'user',content:'Continue',inputVersion:'v'}]}),false)
  }
  assert.deepEqual(calls,[])
})

test('a stale status reference or edited exchange cannot establish offline continuity',async t=>{
  const {turn,calls}=agent(t)
  const c=finished()
  c.messages.push({id:'q',role:'user',content:'Progress?',mode:'auto',inputVersion:c.selected})
  const out=await turn(c)
  c.messages.push({...out,id:'r',role:'assistant',state:'done',model:'local',calls:[]})
  assert.ok(canReportStatus(c,'Status?',[]))
  for(const change of [
    x=>x.selected='other',
    x=>x.versions[0].owner='other',
    x=>x.messages[2].content='Change the title.',
    x=>x.messages[2].attachments=[{name:'note',text:'Update me'}],
    x=>x.messages[3].inputTokens=17,
    x=>x.messages[3].content='Now go ahead.',
    x=>x.messages[3].model='different',
    x=>x.messages[3].taskStatusOf='other',
    x=>x.messages[3].calls=[{purpose:'chat',status:'done'}],
    x=>x.messages[3].state='stopped'
  ]){
    const changed=structuredClone(c)
    change(changed)
    assert.equal(canReportStatus(changed,'Status?',[]),false,String(change))
  }
  assert.deepEqual(calls,[])
})

for (const boundary of ['select older version','undo','forget edits','status after interruption','branch at a user request']) {
  test('brief approval never approves an older proposal across '+boundary,async t=>{
    const {turn,calls}=agent(t)
    const proposal='Should I build a new checkout now?'
    const c=thread(['Could we outline the shop?',proposal])
    if(boundary==='status after interruption'){
      const interrupted={id:'stop',role:'assistant',state:'stopped',model:'local',content:'',filePlan:{files:[{path:'index.html'}]},draftFiles:{}}
      c.messages.push({id:'cancel',role:'user',content:'Cancel that. Build an inventory instead.'},interrupted,
        {id:'progress',role:'user',content:'Progress?'})
      const result=await turn(c)
      assert.equal(result.taskStatusOf,'stop')
      c.messages.push({...result,id:'status',role:'assistant',state:'done',model:'local'})
    }else if(boundary==='branch at a user request'){
      c.origin='older'
      c.messages.push({id:'branch',role:'user',content:'Do not add checkout.'})
    }else{
      c.selected='v1'
      c.versions=[{id:'v1',owner:c.id,files:{},checks:[]},{id:'v2',owner:c.id,parent:'v1',files:{},checks:[]}]
      c.messages.push({id:'a',role:'user',content:'Build a store without checkout.'},
        {id:'a1',role:'assistant',version:'v1',content:'Store ready.',model:'local',state:'done'},
        {id:'b',role:'user',inputVersion:'v1',content:'Add a store locator.'},
        {id:'b1',role:'assistant',version:'v2',content:'Should I add a map?',model:'local',state:'done'})
      if(boundary==='undo')c.messages.push({id:'u',role:'user',inputVersion:'v2',undo:true,content:'Undo'},
        {id:'u1',role:'assistant',version:'v1',state:'done',undo:true,content:'Restored version 1.'})
      if(boundary==='forget edits'){c.editBoundary=c.messages.length;c.cutoff=Date.now();c.selected='v2'}
    }
    c.messages.push({id:'yes',role:'user',mode:'auto',content:boundary==='undo'?'כן':'Yes',inputVersion:c.selected})
    const result=await turn(c)
    assert.ok(result.content)
    assert.deepEqual(calls.map(m=>m.purpose),[],JSON.stringify(calls[0]?.messages.slice(1).map(m=>m.content)))
  })
}
