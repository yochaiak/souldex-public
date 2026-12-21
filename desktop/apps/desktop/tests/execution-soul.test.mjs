import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Script} from 'node:vm'
import {execFileSync} from 'node:child_process'
import {replayChannels} from '../src/chat/strategy.ts'
import {chooseRepair,repairOutcome,repairHistory,repairBlocked} from '../src/chat/executionSoul.ts'

const issue='script.js: Unexpected token }'
const candidates=['edit','rewrite','replan']
const request={mode:'auto',issue,candidates}
const noReplay=async()=>{throw Error('unexpected replay')}
const decide=(input={},replay=noReplay)=>chooseRepair({...request,...input},replay)
const event=(tactic,status='passed',kind='syntax')=>
  repairOutcome({kind,tactic,mode:'auto'},status)

// Exact contacts observed with the desktop's soul::tests::offline_replay.
// These fixed numerical cases test routing, not application success rates.
function bridge(t,expected,votes,nonlinear=0){
  const previous=globalThis.window
  const observed=[]
  globalThis.window={__TAURI_INTERNALS__:{invoke:(name,args)=>{
    observed.push({name,args})
    return {version:'weak.local.contact/1/context/1',ok:true,
      contacts:2*expected.flat().length,nonlinear,states:votes.map(vote=>({vote}))}
  }}}
  t.after(()=>{
    if(previous===undefined)delete globalThis.window
    else globalThis.window=previous
    assert.deepEqual(observed,[{name:'context_state',args:{observation:{channels:expected}}}])
  })
  return replayChannels
}

test('only a verified error class, tactic and outcome survive the project boundary',async t=>{
  const text='secret/inner/path.ts: Expected }'
  const a=await decide({issue:text+', got \'<eof>\'',candidates:['rewrite']})
  assert.equal(a.kind,'syntax')
  const e=repairOutcome(a,'passed')
  assert.deepEqual(Object.keys(e).sort(),['at','id','kind','status','tactic','v'])
  assert.equal(JSON.stringify([a,e]).includes('secret'),false)
  const d=await decide({issue:'unrelated.py:18: invalid syntax',history:[e]},bridge(t,[[8]],[3/32]))
  assert.equal(d.reason,'corroborated')
  assert.equal(d.tactic,'rewrite')
  assert.equal(d.contacts,2)
  assert.equal(d.ordinary,d.soul)
  assert.equal(d.linear,d.soul)
  assert.equal(d.tactic,d.recent)
})

test('newer transferred passes cannot erase a target-local checked failure',async()=>{
  for(const status of ['stalled','regressed']){
    const failure={...event('rewrite',status),at:1}
    for(const count of [2,16,96]){
      const transferred=Array.from({length:count},(_,i)=>({...event('rewrite'),at:i+2}))
      for(const mode of ['auto','recent','soul']){
        let replayed=false
        const decision=await decide({history:[failure],transferred,mode},async()=>{replayed=true;throw Error('unexpected')})
        assert.equal(decision.tactic,'edit')
        assert.equal(decision.observations,1)
        assert.equal(decision.contacts,0)
        assert.equal(replayed,false)
      }
    }
  }
})

test('only a later local pass restores transfer eligibility for that failure and tactic',async()=>{
  const stall={...event('rewrite','stalled'),at:3}
  const transferred=[{...event('rewrite'),at:4},{...event('rewrite'),at:5}]
  const sameTime={...event('rewrite'),at:3}
  const actualPass={...event('rewrite'),at:6}
  for(const local of [
    [{...event('rewrite','progress'),at:6}],
    [{...event('rewrite','passed','binding'),at:6}],
    [{...event('replan'),at:6}],
    [sameTime]
  ]){
    const decision=await decide({mode:'recent',history:[stall,...local],transferred})
    assert.equal(decision.observations,local[0].kind==='binding'?1:2)
  }
  const recovered=await decide({mode:'recent',history:[stall,actualPass],transferred})
  assert.equal(recovered.tactic,'rewrite')
  assert.equal(recovered.observations,4)
  const rotated=await decide({mode:'recent',run:[stall,{...event('edit','progress'),at:6}],transferred})
  assert.equal(rotated.tactic,'edit')
  assert.equal(rotated.observations,2)
  const baseline=await decide({history:[stall],transferred,candidates:['rewrite','edit']})
  assert.equal(baseline.tactic,'rewrite')
  assert.equal(baseline.reason,'withheld')
})

test('transferred duplicates cannot supersede local observations',async()=>{
  const local={...event('rewrite'),at:3}
  const duplicate={...local,status:'regressed',at:4}
  const decision=await decide({mode:'recent',history:[local],transferred:[duplicate]})
  assert.equal(decision.tactic,'rewrite')
  assert.equal(decision.observations,1)
})

test('installer output cannot teach program repairs and a manifest repair needs a complete pass',async()=>{
  const prefix='requirements.txt — '
  const line=prefix+'requirements.txt line 9 requires a supported public package and numeric versions'
  const d=await decide({issue:line,candidates:['edit','rewrite']})
  assert.equal(d.kind,'manifest')
  assert.equal(repairOutcome(d,'passed').kind,'manifest')
  for(const status of ['progress','stalled','regressed'])assert.equal(repairOutcome(d,status),undefined)
  for(const issue of [prefix+'TypeError: invalid arguments',prefix+'No module named client',line+'\nSyntaxError']){
    assert.equal((await decide({issue})).kind,undefined)
    assert.equal(repairOutcome(await decide(),'regressed',issue),undefined)
  }
  assert.equal((await decide({issue:'python main.py exited 1\n'+line})).kind,undefined)
})

test('deny impure, duplicate, future, forgotten, stale model and user-supplied events',()=>{
  const e={...event('rewrite'),at:4}
  const m={role:'assistant',model:'local',repairs:[e]}
  const old={...event('edit'),at:3}
  const input=[m,{...m,repairs:[e,old,{...event('edit'),at:9},null,
    {...event('edit'),at:5,code:'redacted'}, {...event('edit'),at:4,kind:'__proto__'},
    {...event('replan'),at:5,status:'toString'},{...event('edit'),at:5,v:1}]},
    {...m,role:'user',repairs:[{...event('edit'),at:5}]},
    {...m,model:'other',repairs:[{...event('edit'),at:5}]}]
  assert.deepEqual(repairHistory(input,'local',3,7),[e])
  assert.deepEqual(repairHistory(input,'local',0,7),[old,e])
  assert.deepEqual(repairHistory(input,'local',7,7),[])
  assert.deepEqual(repairHistory(input,'local',NaN,7),[])
})

test('an old conversation cannot evict fresher evidence in a newest-first chat list',()=>{
  const events=Array.from({length:100},(_,i)=>({...event('edit'),at:i+1}))
  const messages=events.toReversed().map(e=>({role:'assistant',model:'local',repairs:[e]}))
  assert.deepEqual(repairHistory(messages,'local'),events.slice(-96))
})

test('off does not read diagnostics or prior events and cannot record',async()=>{
  let called=false
  const d=await chooseRepair({mode:'off',candidates,get issue(){throw Error('issue')},
    get run(){throw Error('run')},get history(){throw Error('history')},get transferred(){throw Error('transferred')}},async()=>{called=true})
  assert.equal(d.tactic,'edit')
  assert.equal(called,false)
  assert.equal(repairOutcome(d,'passed'),undefined)
  for(const issue of ['unclassified','SyntaxError, permission_denied','approval required, missing local module']){
    const disabled=await decide({issue})
    assert.equal(disabled.reason,'unknown')
    assert.equal(repairOutcome(disabled,'passed'),undefined)
  }
})

test('measured repeated parse failures rotate only among viable operations',async()=>{
  const check=source=>{try{new Script(source);return ''}catch(e){return e.toString()}}
  const first=check('const level = ;')
  assert.match(first,/SyntaxError/)
  const d=await decide({issue:first})
  const after=check('const level = ;')
  assert.equal(after,first)
  const run=[repairOutcome(d,after===first?'stalled':'progress')]
  const retry=await decide({issue:after,run})
  assert.equal(retry.tactic,'rewrite')
  assert.deepEqual(retry.avoided,['edit'])
  run.push(repairOutcome(retry,'regressed'))
  const next=await decide({issue:after,run})
  assert.equal(next.tactic,'replan')
  run.push(repairOutcome(next,'stalled'),event('edit','stalled'))
  assert.equal((await decide({issue:after,run})).tactic,'rewrite')
  assert.equal((await decide({issue:after,run,candidates:['edit']})).tactic,'edit')
  assert.equal((await decide({issue:'No module named test',run})).tactic,'edit')
  await assert.rejects(decide({candidates:['grant']}),/invalid_repair_tactics/)
  await assert.rejects(decide({candidates:[]}),/invalid_repair_tactics/)
})

test('run vetoes remain within the actual unresolved transition while profiled outcomes retain their separate histories',async t=>{
  const prior={...event('edit','stalled'),at:1}
  // The executor supplies IDs for the current cause and target. A stall
  // elsewhere in the same diagnostic family is an observation, not an
  // absolute veto for this fresh target.
  const next=await decide({run:[prior],runScope:new Set()})
  assert.equal(next.baseline,'edit')
  assert.deepEqual(next.avoided,[])
  const same=await decide({run:[prior],runScope:new Set([prior.id])})
  assert.equal(same.baseline,'rewrite')
  assert.deepEqual(same.avoided,['edit'])

  const python={v:1,stage:'syntax',execution:'command',usesModel:false,language:'python',target:'complete'}
  const js={...python,language:'javascript'}
  const old={...event('rewrite'),at:2}
  const matched={...event('replan'),at:3}
  const verified=await decide({profile:python,history:[old,matched],profiles:[
    {id:old.id,profile:js},{id:matched.id,profile:python}
  ]},bridge(t,[[8]],[3/32]))
  assert.equal(verified.tactic,'replan')
  assert.equal(verified.profileExcluded,1)
  // A known local failure still blocks foreign evidence for that tactic
  // even when the foreign example has a matching profile.
  const localFailure={...event('rewrite','stalled'),at:4}
  const unavailable=await decide({profile:python,history:[localFailure],transferred:[old],profiles:[{id:old.id,profile:python}]})
  assert.equal(unavailable.tactic,'edit')
  assert.equal(unavailable.contacts,0)
})

test('a bounded predecessor handoff can change a threshold prediction while remaining shadow only',async()=>{
  const primitive={v:1,stage:'syntax',execution:'command',usesModel:false,language:'javascript',target:'complete'}
  const current={...primitive,stage:'program'}
  const origin={kind:'syntax',tactic:'edit',profile:primitive}
  const history=[],profiles=[],transitions=[]
  const record=(tactic,status,kind,profile)=>{
    const row={...event(tactic,status,kind),at:history.length+1}
    history.push(row);profiles.push({id:row.id,profile})
    return row
  }
  record('edit','passed','syntax',primitive)
  record('edit','passed','syntax',primitive)
  for(const status of ['regressed','passed','regressed','passed','passed']){
    const observed=record('rewrite',status,'binding',current)
    const complete=status==='passed'?observed:record('edit','passed','binding',current)
    transitions.push({v:1,event:observed.id,completion:complete.id,origin})
  }
  const channels=[[-8,8,-8,8,8]],prepared=[[5,-8,8,-8,8,8]]
  const expected=[channels,[[8,8]],prepared,channels]
  const values=[921/8192,21/64,34035/131072,921/8192]
  let calls=0
  const replay=async rows=>{
    assert.deepEqual(rows,expected[calls])
    const vote=values[calls++]
    const binary=process.env.SOULDEX_REPAIR_TEST_BINARY
    if(binary){
      const raw=execFileSync(binary,['--ignored','--exact','soul::tests::offline_replay','--nocapture','--test-threads=1'],{
        input:JSON.stringify({op:'context',observation:{channels:rows}})+'\n',encoding:'utf8',timeout:15000})
      const result=JSON.parse(raw.match(/SOUL_RESULT=(\{[^\n]+\})/)[1])
      assert.equal(result.states[0].vote,vote)
      return result
    }
    return {states:[{vote}],contacts:2*rows.flat().length,nonlinear:0}
  }
  const choice=await decide({issue:'ReferenceError: value is not defined',candidates:['replan','rewrite'],
    profile:current,origin,history,profiles,transitions},replay)
  assert.equal(calls,4)
  assert.equal(choice.transition.shadow.predecessorVote,21/64)
  assert.equal(choice.transition.shadow.pulse,5)
  assert.equal(choice.transition.shadow.linearPulse,5)
  assert.equal(choice.transition.shadow.uncoupled,undefined)
  assert.equal(choice.transition.shadow.seeded,'rewrite')
  assert.equal(choice.transition.shadow.linear,undefined)
  // The actual decision still comes from the ordinary flat fallback.
  assert.equal(choice.contacts,10)
  assert.equal(choice.transition.contacts,10)
  assert.equal(choice.transition.shadow.contacts,16)
  assert.equal(choice.soul,'rewrite')
})

test('structural classes distinguish load, export, binding, UI and edit failures',async()=>{
  for(const [issue,kind] of [
    ['ModuleNotFoundError: no module named helper','module'],
    ['not ok 1 - Module does not provide an export named viewer','export'],
    ['ReferenceError: counter is not defined','binding'],
    ["Cannot read properties of null (reading 'onclick')",'element'],
    ['violates the following Content Security Policy directive','assets'],
    ['GET /info returned 404\nStep 3 failed: see Amount','route'],
    ['Step 4 failed: click Save\nVisible controls ["SyntaxError"]','click'],
    ['Already exists. Use replace.','collision'],
    ['Read before editing.','visibility'],
    ['No files changed. Produce the requested change.','anchor']
  ]){
    const d=await decide({issue,history:[event('replan')]})
    assert.equal(d.kind,kind)
    assert.equal(d.reason,'cold')
  }
})

test('separates failed interactions, ignoring labels and text displayed by the page',async t=>{
  const d=await decide({issue:'Step 1 failed: fill #field\nThe requested interaction did not reach its expected visible result.',
    candidates:['rewrite']})
  assert.equal(d.kind,'fill')
  const success=repairOutcome(d,'passed','')
  assert.equal(success.v,2)
  const history=repairHistory([{model:'local',role:'assistant',repairs:[success]}],'local')
  for(const [action,kind] of [['click','click'],['press','press'],['select','select'],['reload','reload'],['see','expectation']]){
    const issue='Step 3 failed: '+action+' SyntaxError permission denied\nVisible controls ["Operation not permitted"]'
    const other=await decide({issue,history})
    assert.equal(other.kind,kind)
    assert.equal(other.observations,0)
    assert.equal(other.tactic,'edit')
  }
  const repeated=await decide({issue:'Step 7 failed: fill Other label',history},bridge(t,[[8]],[3/32]))
  assert.equal(repeated.reason,'corroborated')
  assert.equal(repeated.observations,1)
  assert.equal(repeated.tactic,'rewrite')
  assert.equal(repeated.tactic,repeated.recent)
  assert.equal(repeated.tactic,repeated.ordinary)
  assert.equal(repeated.tactic,repeated.linear)
  assert.equal(repeated.tactic,repeated.soul)
  assert.equal(repeated.nonlinear,0)
})

test('a refusal on either side of the check invalidates the entire observation',async()=>{
  const d=await decide({issue:'Step 1 failed: fill #value'})
  for(const issue of [
    'python start.py exited 1\nOperation not permitted\nExited before opening the local port',
    'Blocked form submission to [blocked URL] because the frame is sandboxed and permission is not set\nStep 3 failed: see Result',
    'Error: EACCES\nStep 5 failed: click Reset',
    'unsupported command in this execution profile\nSyntaxError',
    'Command memory limit exceeded\nExited before opening the local port',
    'permission_invalid\nStep 2 failed: select Option'
  ]){
    assert.equal(repairBlocked(issue),true)
    const prior=await decide({issue})
    assert.equal(prior.kind,undefined)
    assert.equal(repairOutcome(prior,'stalled',''),undefined)
    for(const status of ['passed','progress','stalled','regressed'])
      assert.equal(repairOutcome(d,status,issue),undefined)
  }
  assert.equal(repairOutcome(d,'passed','Step 3 failed: see text'),undefined)
  assert.equal(repairOutcome(d,'progress','Step 3 failed: see text').status,'progress')
})

test('HTTP faults outrank generic interaction failure without leaking request paths',async()=>{
  for(const [status,kind] of [[404,'route'],[405,'route'],[422,'request'],[500,'server'],[301,'redirect']]){
    const issue='POST /private/SyntaxError returned '+status+'\nStep 5 failed: see Private label'
    const d=await decide({issue})
    assert.equal(d.kind,kind)
    assert.equal(JSON.stringify(d).includes('private'),false)
  }
  for(const status of [401,403,408,429,503,504]){
    const issue='GET /private returned '+status+'\nStep 2 failed: see Reply'
    assert.equal((await decide({issue})).kind,undefined)
    assert.equal(repairOutcome(await decide(),'progress',issue),undefined)
  }
})

test('successful access logs cannot trigger a learned repair or conceal the observed failure',async()=>{
  for(const access of [
    'INFO:     127.0.0.1:982 - "GET /SyntaxError.js HTTP/1.1" 200 OK',
    '127.0.0.1 - - [17/Dec/2026 12:18:00] "GET /permission_denied HTTP/1.1" 200 -',
    '[::1]:51511 - "GET /ReferenceError.js HTTP/1.1" 304 Not Modified'
  ]){
    assert.equal((await decide({issue:access})).kind,undefined)
    const issue='Step 1 failed: click Run\nServer output\n'+access
    assert.equal(repairBlocked(issue),false)
    assert.equal((await decide({issue})).kind,'click')
    assert.equal(repairBlocked(issue+'\nOperation not permitted'),true)
  }
  const failed='INFO:     127.0.0.1:45123 - "GET /SyntaxError.js HTTP/1.1" 404 Not Found'
  assert.equal((await decide({issue:failed})).kind,'route')
  assert.equal((await decide({issue:failed.replace('404 Not Found','403 Forbidden')})).kind,undefined)
  assert.equal(repairBlocked(failed.replace('404 Not Found','200 Operation not permitted')),true)
})

test('separates launch fallback from import errors and keeps repairable asset errors',async()=>{
  const prefix='node helper.mjs exited 1\n'
  const end='Exited before opening the local port'
  assert.equal((await decide({issue:prefix+end})).kind,'launch')
  assert.equal((await decide({issue:prefix+'Cannot find module submodule\n'+end})).kind,'module')
  assert.equal((await decide({issue:prefix+'Error loading ASGI app\n'+end})).kind,'entry')
  assert.equal((await decide({issue:prefix+'Command timed out\n'+end})).kind,undefined)
  const issue="Loading the stylesheet '[blocked URL] violates the following Content Security Policy directive."
  assert.equal(repairBlocked(issue),false)
  assert.equal((await decide({issue})).kind,'assets')
})

test('terminal exceptions outrank wrappers and quoted diagnostics never enter a lesson',async()=>{
  const stack='GET /hidden returned 500\nServer output\n  File "./private.py", line 82, in compute\n'+
    '    raise SyntaxError(message)\n'
  const d=await decide({issue:stack+'TypeError: expected a map'})
  assert.equal(d.kind,'type')
  const event=repairOutcome(d,'stalled',stack+'TypeError: expected a map')
  assert.doesNotMatch(JSON.stringify([d,event]),/hidden|private|compute|expected a map/)
  assert.equal((await decide({issue:stack+'UnknownError: failure'})).kind,undefined)
  assert.equal((await decide({issue:stack+'PermissionError: blocked'})).kind,undefined)
  assert.equal((await decide({issue:stack+'AttributeError: object has no attribute size'})).kind,'interface')
})

test('partial achievements inform the next decision without posing as a pass',async t=>{
  const history=[event('rewrite','progress')]
  const d=await decide({history})
  assert.equal(d.reason,'withheld')
  assert.equal(d.tactic,'edit')
  const failed=await decide({history:[event('rewrite'),event('rewrite','stalled')]})
  assert.equal(failed.tactic,'edit')
  assert.equal(failed.contacts,0)
  const vote=await decide({history:[...history,event('rewrite','regressed'),event('rewrite')]},
    bridge(t,[[4,-8,8]],[75/1024],2))
  assert.equal(vote.linear,'edit')
  assert.equal(vote.ordinary,'rewrite')
  assert.equal(vote.soul,'rewrite')
  assert.equal(vote.tactic,'rewrite')
  assert.equal(vote.nonlinear,2)
})

test('the protected path does not act on speculative differences',async t=>{
  const history=[event('rewrite'),event('replan','regressed'),event('replan'),event('replan')]
  const d=await decide({history},bridge(t,[[8],[-8,8,8]],[3/32,57/512],1))
  assert.equal(d.ordinary,'rewrite')
  assert.equal(d.soul,'replan')
  assert.equal(d.reason,'withheld')
  assert.equal(d.tactic,'edit')
  assert.equal((await decide({history})).reason,'unavailable')
  assert.equal((await decide({history,mode:'recent'})).tactic,'replan')
})

test('channels are bounded and equal sequences are replayed only once',async t=>{
  const history=Array.from({length:100},()=>event('rewrite'))
  const saved=repairHistory([{model:'local',role:'assistant',repairs:history}],'local')
  assert.equal(saved.length,96)
  const run=Array.from({length:16},()=>event('edit'))
  const d=await decide({history:saved,run},bridge(t,[Array(16).fill(8)],[0.4999999956926331]))
  assert.equal(d.contacts,32)
  assert.equal(d.observations,32)
  assert.equal(d.tactic,'edit')
  assert.equal(d.recent,'edit')
})

test('unconfirmed responses and client timeouts remain repairable but do not train on transient failures',async()=>{
  for(const text of ['Local model generated a reply but delivery to the application was unconfirmed.',
    'Read timed out. (read timeout=30)','requests.exceptions.ReadTimeout: slow service','TimeoutError: timed out']){
    const issue='Step 2 failed: see Answer\nServer output\n'+text
    assert.equal(repairBlocked(issue),false)
    assert.equal((await decide({issue})).kind,undefined)
    assert.equal(repairOutcome(await decide({issue:'Step 2 failed: see Answer'}),'stalled',issue),undefined)
    assert.equal((await decide({issue:'Step 2 failed: see Answer\nVisible controls '+text})).kind,'expectation')
  }
})

test('a later partial observation cannot hide a verified repair from another task',async t=>{
  const win=event('rewrite','passed','expectation')
  const partial=event('rewrite','progress','expectation')
  const messages=[{role:'assistant',model:'local',repairs:[win,partial]}]
  const history=repairHistory(messages,'local')
  assert.deepEqual(history,[win])
  assert.equal(messages[0].repairs.length,2)
  const routed=await decide({issue:'Step 3 failed: see Result',history},bridge(t,[[8]],[3/32]))
  assert.equal(routed.tactic,'rewrite')
})

test('local recovery protects both tactic orders and retains all target failures',async()=>{
  for(const [first,other] of [['edit','rewrite'],['rewrite','edit']]){
    for(const status of ['stalled','regressed']){
      const history=[{...event(first,status),at:1},{...event(other),at:2},
        {...event(first,status),at:3},{...event(other),at:4}]
      const transferred=[{...event(other,status),at:5},{...event(first),at:6}]
      const input={candidates:[first,other],history,transferred}
      const decision=await decide(input,async rows=>{
        const failed=status==='stalled'?-4:-8
        assert.deepEqual(rows,[[failed,failed],[8,8]])
        return {contacts:8,nonlinear:0,states:[{vote:failed*21/512},{vote:21/64}]}
      })
      assert.equal(decision.baseline,first)
      assert.equal(decision.reason,'corroborated')
      assert.equal(decision.observations,4)
      for(const field of ['tactic','recent','ordinary','linear','soul'])assert.equal(decision[field],other)
      const offline=await decide(input)
      assert.equal(offline.reason,'unavailable')
      assert.equal(offline.tactic,first)
      const failedAgain=await decide({...input,run:[{...event(other,status),at:7}]})
      assert.equal(failedAgain.tactic,first)
      assert.deepEqual(failedAgain.avoided,[other])
    }
  }
})

test('recovery requires two independent local passes, a failed default and no supported alternative',async()=>{
  const fail={...event('edit','stalled'),at:1}
  const a={...event('rewrite'),at:2},b={...event('rewrite'),at:3}
  const transferred=[{...event('rewrite','regressed'),at:5},{...event('edit'),at:6}]
  for(const history of [
    [a,b], [fail,b], [fail,a,a], [fail,a,{...b,at:2}],
    [fail,{...event('rewrite','regressed'),at:2},a,b],
    [fail,a,{...b,kind:'binding'}], [fail,a,{...b,status:'progress'}],
    [fail,a,b,{...event('rewrite','stalled'),at:4}],
    [fail,a,b,{...event('edit','stalled'),at:4}]
  ]){
    const d=await decide({history,transferred,mode:'recent'})
    assert.equal(d.tactic,'edit')
  }
  const other={...event('replan'),at:1}
  assert.equal((await decide({history:[other,fail,a,b],transferred,mode:'recent'})).tactic,'replan')
  const cleared=repairHistory([{role:'assistant',model:'local',repairs:[fail,a,b]}],'local',2)
  assert.deepEqual(cleared,[b])
  const fromElsewhere={...event('replan'),at:7}
  const reset=await decide({history:cleared,transferred:[...transferred,fromElsewhere],mode:'recent'})
  assert.equal(reset.tactic,'replan')
})
