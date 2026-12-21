import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'vite'

const bundle=await build({configFile:false,logLevel:'error',resolve:{conditions:['node','module','production']},
  plugins:[{name:'scoped-credit',enforce:'pre',
    resolveId(name){
      if(name==='scoped-credit')return '\0scope'
      if(name==='@tauri-apps/api/core')return '\0native'
    },
    load(id){
      if(id==='\0scope')return 'export {execute} from "/src/chat/agent.ts"; export {digest} from "/src/chat/tools.ts"; export {decide} from "/src/chat/experience.ts"'
      if(id==='\0native')return 'export class Channel{}; export const invoke=(name,q)=>globalThis.scopeTest(name,q.message??q.observation)'
    }}],
  build:{write:false,minify:false,rollupOptions:{input:'scoped-credit',preserveEntrySignatures:'strict',output:{format:'es'}}}})
const {execute,digest,decide}=await import('data:text/javascript;base64,'+
  Buffer.from(bundle.output[0].code+'\n//# sourceURL=scoped-credit.mjs').toString('base64'))

async function attempt(t,first,recover){
  const files={'index.html':'<button>Open</button>','style.css':'button {color: teal}','app.js':'void 0'}
  const version={id:'v',model:'m',owner:'local',layer:'web-edit/1',created:1,files,hash:await digest(files),
    evidence:[{scope:'style',ok:true}],browser:{button:'Open',changed:true}}
  const c={policy:'auto',model:'m',id:'local',selected:'v',versions:[version],
    messages:[{role:'user',mode:'build',content:'Change the button color.'}]}
  let checks=0,rejected
  const attempts=[]
  globalThis.scopeTest=async(name,q)=>{
    if(name==='soul_state'){
      assert.deepEqual(q,{scope:'style',observations:[{scope:'style',ok:true}]})
      return {ok:true,active:true,version:'weak.local.contact/1/edit-scope/1',state:{scope:'style'}}
    }
    if(name==='studio'&&['verify','commit'].includes(q.op))return {matches:true,path:'fixture'}
    if(name==='infer'){
      const reply=(body,truncated=false)=>({type:'done',text:typeof body==='string'?body:JSON.stringify(body),truncated})
      if(q.purpose==='route')return reply({action:'build',scope:'style',goal:'Change the button color.'})
      attempts.push(q.purpose)
      if(q.purpose==='style'){
        if(first==='truncated')return reply('partial',true)
        if(first==='malformed')return reply('{')
        return reply({css:first==='unchanged'?files['style.css']:'button {color: navy}'})
      }
      assert.equal(q.purpose,'repair')
      return recover?reply({html:files['index.html'],css:'button {color: plum}',js:files['app.js']}):reply('{')
    }
    assert.equal(name,'browser_tool')
    if(q.op==='open')checks++
    return {ok:true,blank:false,styleLoaded:true,scriptLoaded:true,text:'',controls:[],
      errors:first==='regression'&&checks===1?['Broken preview']:[],inspection:{clicked:'Open',changed:true}}
  }
  t.after(()=>delete globalThis.scopeTest)
  const response=execute(c,'en',{signal:new AbortController().signal,phase(){},delta(){},reject:s=>{rejected=s}})
  if(!recover)await assert.rejects(response,/verification_failed/)
  const saved=recover?(await response).version:undefined
  assert.deepEqual(attempts,recover?['style','repair']:['style','repair','repair'])
  const next=saved?{...c,selected:saved.id,versions:[version,saved]}:c
  return {checks,rejected,saved,next}
}

test('unapplied scoped proposals cannot veto a previously verified scope',async t=>{
  for(const first of ['truncated','malformed','unchanged']){
    const {checks,rejected,next}=await attempt(t,first,false)
    assert.equal(checks,0)
    assert.equal(rejected,undefined)
    assert.equal((await decide(next,'style')).decision.route,'style')
  }
})

test('a verified broad retry cannot supply either sign for a rejected scoped proposal',async t=>{
  const {checks,saved,next}=await attempt(t,'truncated',true)
  assert.equal(checks,1)
  assert.equal(saved.files['style.css'],'button {color: plum}')
  assert.ok(saved.evidence.some(e=>e.scope==='logic'&&e.ok))
  assert.ok(!saved.evidence.some(e=>e.scope==='style'))
  assert.equal((await decide(next,'style')).decision.route,'structure')
})

test('a checked scoped regression still supplies a negative on fallback or a veto on exhaustion',async t=>{
  const recovered=await attempt(t,'regression',true)
  assert.equal(recovered.checks,2)
  assert.deepEqual(recovered.saved.evidence.find(e=>e.scope==='style'),{scope:'style',ok:false})
  assert.equal((await decide(recovered.next,'style')).decision.route,'structure')
  const failed=await attempt(t,'regression',false)
  assert.equal(failed.checks,1)
  assert.equal(failed.rejected,'style')
})
