import {before,after,test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {execFileSync} from 'node:child_process'
import {existsSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {rolldown} from 'rolldown'

const root=fileURLToPath(new URL('../../../',import.meta.url))
const python=process.env.SOULDEX_DATA_TEST_PYTHON??'/opt/homebrew/bin/python3.11'
const installed=existsSync(python)&&existsSync(join(root,'.private/data-1/duckdb'))
let app
before(async()=>{
  const bundle=await rolldown({input:'local-data',platform:'node',plugins:[{name:'local-commands',
    resolveId:id=>id==='local-data'?'\0app':id==='@tauri-apps/api/core'?'\0ipc':undefined,
    load:id=>id==='\0app'?['dataTurn','dataExact','dataEvidence','dataStatistics'].map(k=>"export * from "+JSON.stringify(join(root,'apps/desktop/src/chat',k+'.ts'))).join('\n'):
      id==='\0ipc'?'export class Channel{}; export const invoke=(cmd,{message})=>globalThis.localData(cmd,message)':undefined}]})
  const {output}=await bundle.generate({format:'es'})
  await bundle.close()
  app=await import('data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=local-data.mjs').toString('base64'))
})
after(()=>{delete globalThis.localData})

const question="Investigate the seq column with five separate read-only queries in order. Keep a separate receipt for every check. First count all records. Second get the smallest seq. Third get the largest seq. Fourth compute the exact sum of seq. Fifth count the records where seq exceeds 13200000. Run these as five separate operations with no Python and no combined queries. Then report the results and any evidence of gaps."
const columns=['seq','Turn','Turnover','Amount'].map(name=>({name,type:'BIGINT'}))
const ref={id:'a'.repeat(32),version:'c'.repeat(64),name:'data.csv',bytes:34,files:1}
const catalog={version:ref.version,skipped:0,total:1,tables:[{id:'t0',columns,kind:'table',name:ref.name,warnings:[]}]}
const checklist=(length,prefix='Perform separate queries')=>prefix+':\n'+Array.from({length},(_,i)=>
  (i+1)+'. Count rows where seq > '+i+'.').join('\n')
function session(run,model){
  const c={id:'b'.repeat(32),datasets:[ref],messages:[],policy:'auto'}
  const queries=[]
  globalThis.localData=(cmd,m)=>{
    if(cmd==='studio'&&m.op==='data_pressure')return {memoryPressure:'unknown'}
    assert.equal(cmd,'data')
    if(m.op==='list')return c.datasets
    if(m.op==='inspect')return catalog
    assert.equal(m.op,'query')
    queries.push(m.plan)
    if(run)return run(m,queries.length)
    return receipt(m)
  }
  async function ask(content){
    c.messages.push({role:'user',content,datasets:c.datasets})
    const answer=await app.analyzeData(c,'en',{signal:new AbortController().signal,phase:()=>{},ui:a=>a,
      call:model??(()=>assert.fail('unexpected model')),hasModel:!!model})
    c.messages.push({role:'assistant',state:'done',...answer})
    c.messages=JSON.parse(JSON.stringify(c.messages))
    return answer
  }
  return {c,ask,queries}
}
function receipt(m,value='1'){
  return {version:ref.version,plan:m.plan,rows:[[value]],columns:['v1'],counts:[{id:'t0',rows:'100'}],
    total:'1',matched:'1',elapsedMs:2,peakBytes:2048,sql:m.plan.sql,parameters:[],complete:true,
    approximate:false,cached:false,warnings:[],limited:false,citations:[],sources:[ref.name]}
}

test('compile only complete, unambiguous, single-source requests and respect separate queries',()=>{
  const plan=app.exactPlan(question,catalog,'en')
  assert.equal(plan.decisions.length,5)
  assert.match(plan.decisions[0].sql,/count\(DISTINCT "seq"\)/)
  assert.match(plan.decisions[4].sql,/"seq" > 13200000/)
  const packed=app.exactPlan(checklist(100,'Calculate'),catalog,'en')
  assert.deepEqual(packed.groups.map(g=>g.checks.length),[64,36])
  assert.equal(app.exactPlan(checklist(47,'No combined queries'),catalog,'en').decisions.length,47)
  assert.equal(app.exactPlan('סכום Amount',catalog,'he').decisions.length,1)
  for(const q of ['Count rows where turnover 10','Sum amount for West','Count rows with seq > 4 in March',
    checklist(3,'Run separate checks for 2024'),checklist(3,'Run separate checks for West'),'Sum amount; DROP TABLE t0'])
    assert.equal(app.exactPlan(q,catalog,'en'),undefined,q)
  assert.equal(app.exactPlan(question,{...catalog,skipped:1},'en'),undefined)
  assert.equal(app.exactPlan(question,{...catalog,total:2},'en'),undefined)
})

function localJob(m,file,dir){
  const boot="import sys,runpy;sys.path.extend(sys.argv[1:]);runpy.run_module('data_worker',run_name='__main__')"
  const job={...m,files:Array.isArray(file)?file:[file],cache:dir,scratch:dir,version:Array.isArray(file)?file[0].version:file.version,memory:256<<20,maxSpill:64<<20,threads:2}
  const out=execFileSync(python,['-IBS','-c',boot,join(root,'apps/desktop/scripts'),
    join(root,'.private/data-1'),join(root,'.private/office-1')],{cwd:dir,encoding:'utf8',timeout:8000,input:JSON.stringify(job)})
  for(const line of out.trim().split('\n')){
    const frame=JSON.parse(line)
    if(frame.error)throw Error(frame.error)
    if(frame.result)return frame.result
  }
  throw Error('Missing worker result')
}

test('real worker detects hidden gaps even with expected count, min, max and sum, and exact large averages',{skip:!installed},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'souldex-verified-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const csv='seq,Amount\n'+[1,2,2,5,5,6].map((n,i)=>n+','+(9007199254740992n+BigInt(2*(i%2)))).join('\n')+'\n'
  const file={...ref,path:join(dir,ref.name),bytes:Buffer.byteLength(csv)}
  writeFileSync(file.path,csv)
  const {ask,queries}=session(m=>localJob(m,file,dir))
  const answer=await ask(question)
  assert.ok(answer.data?.complete,answer.content)
  assert.match(answer.content,/2 missing integers.*first 2.*\[Q1\]/)
  assert.match(answer.content,/\*\*21\*\* \[Q4\]/)
  assert.match(answer.content,/\*\*0\*\* \[Q5\]/)
  const avg=await ask('Exact average Amount')
  assert.match(avg.content,/9007199254740993/)
  const many=await ask(checklist(65,'Calculate'))
  assert.ok(many.data?.complete,many.content)
  assert.equal(queries.length,8)
  assert.equal(many.content.match(/\[Q/g).length,65)
  assert.deepEqual(many.data.investigation.steps[0].rows[0].slice(0,7),['6','5','3','3','3','1','0'])
})
test('averages retain repeating fractions and no inconsistent count gets published',async()=>{
  const r=session(m=>({...receipt(m),columns:['v1','v2'],rows:[['1.00','3']]}))
  assert.match((await r.ask('average Amount')).content,/\*\*0\.3333\*\* \(rounded, exactly 1\/3\)/)
  const bad=await session(m=>receipt(m,'9500')).ask('count rows')
  assert.equal(bad.data,undefined)
  assert.doesNotMatch(bad.content,/9500/)
  assert.match(bad.content,/consistency checks/)
})

test('the user can resume through two reloads and a failed retry without losing any Q numbers',async()=>{
  let blocked=new Set([35,36,40])
  const {ask,queries,c}=session((m,n)=>{
    if(blocked.has(n))throw Error('data_memory')
    return receipt(m)
  })
  const a=await ask(checklist(48))
  assert.equal(a.data.investigation.remaining,14)
  assert.match(a.content,/continue/)
  assert.equal((await ask('continue')).data,undefined)
  const b=await ask('continue')
  assert.match(b.content,/\[Q35\]/)
  assert.equal(b.data.investigation.remaining,11)
  const d=await ask('resume')
  assert.ok(d.data?.complete,d.content)
  assert.match(d.content,/\[Q48\]/)
  assert.equal(queries.length,51)
  const saved=queries.filter((_,i)=>!blocked.has(i+1))
  assert.deepEqual(saved.map(p=>p.sql),app.exactPlan(checklist(48),catalog,'en').decisions.map(p=>p.sql))
  c.datasets=[{...ref,version:'d'.repeat(64)}]
  assert.equal((await ask('continue')).data,undefined)
})

test('wrong group, measure, unit, scale, header or causality cannot support a finding',async()=>{
  const step={columns:['Region','Revenue','Cost','FY2024'],rows:[['East','33','2','4'],['North','7','8','6']],
    total:'2',limited:false,warnings:[],counts:[]}
  for(const investigation of [undefined,{steps:[step],offset:40}]){
    const d={...step,citations:[],investigation,complete:true}
    for(const text of ['North had 33','East and North had 7 and 33','Cost was 33 and revenue was 2','Revenue was 2','Revenue was 33%','Cost was $2','Revenue was 33 million',
      'Revenue was 2024','Revenue was 33e8','This caused the change']){
      const out=await app.interpret(d,'What happened?',async()=>JSON.stringify({findings:[{text,steps:[41],ids:[]}]}),new AbortController().signal)
      assert.equal(out,'',text)
    }
    const out=await app.interpret(d,'What happened?',async()=>JSON.stringify({findings:[{text:'East revenue was 33',steps:[41],ids:[]}]}),new AbortController().signal)
    assert.equal(out,'East revenue was 33'+(investigation?' [Q41]':''))
  }
})

test('a stalled reviewer is stopped once and the answer cites numeric evidence without learning from the failure',async()=>{
  let reviews=0
  const {ask}=session(m=>receipt(m,'983'),async purpose=>{
    if(purpose==='data_step')return JSON.stringify({action:'finish',sql:'SELECT max(seq) AS v1 FROM t0',title:'Maximum',terms:'',program:''})
    reviews++
    throw Error('data_model_stalled')
  })
  const answer=await ask('Investigate why seq changed')
  assert.equal(reviews,1)
  assert.equal(answer.data.fallback,true)
  assert.match(answer.content,/983\*\* \[Q1\]/)
  assert.match(answer.content,/cannot establish a cause/)
})

test('resuming or repeating a scoped checklist never switches into an unfiltered calculation',async()=>{
  for(const retry of [false,true]){
    let item=0
    const {ask,queries,c}=session(m=>receipt(m),async(purpose,turns)=>{
      if(purpose==='data_conclude')return JSON.stringify({findings:[]})
      assert.equal(purpose,'data_step')
      const prompt=turns.at(-1).content
      assert.match(prompt,/West/)
      if(++item===2)throw Error('data_model_pressure')
      const metric=prompt.includes('Current item 1')?'count(*)':'sum(Amount)'
      return JSON.stringify({action:'finish',title:'West',sql:"SELECT "+metric+" FROM t0 WHERE region = 'West'",terms:'',program:''})
    })
    const previous=receipt({plan:{kind:'query',group:[],filters:[{column:'region',op:'=',value:'West'}]}})
    c.messages.push({role:'user',content:'Only West please',datasets:[ref]},{role:'assistant',data:previous,state:'done'})
    const question='Run separately. 1. Count rows. 2. Sum Amount.'
    const paused=await ask(question)
    assert.equal(paused.data.investigation.remaining,1)
    const done=await ask(retry?question:'continue')
    assert.equal(done.data?.complete,true,done.content)
    assert.equal(queries.length,retry?3:2)
    for(const plan of queries)assert.match(plan.sql,/WHERE region = 'West'/)
  }
})

test('equivalent SQL cannot masquerade as a separate check or new evidence',async()=>{
  let proposals=0
  const {ask,queries}=session((m,n)=>({...receipt(m),sql:'SELECT min(seq) FROM t0',cached:n===2}),
    async purpose=>{
      if(purpose==='data_conclude')return JSON.stringify({findings:[]})
      const sql=['SELECT min(seq) FROM t0','select MIN(seq)  from t0',''][proposals++]
      return JSON.stringify({action:sql?'explore':'finish',title:'minimum',sql,program:'',terms:''})
    })
  const answer=await ask('Investigate seq')
  assert.equal(queries.length,2)
  assert.equal(answer.data.investigation.steps.length,1)
  assert.equal(answer.data.complete,true)
  assert.equal(answer.data.fallback,true)
})

test('a single scan preserves all coordinated English and Hebrew measures and refuses unknown scopes',()=>{
  for(const q of ['What are the minimum, maximum and average of Amount?',
    'מה הסכום, המקסימום והממוצע של Amount?', 'Calculate min Turn, max seq and average of Amount']){
    const plan=app.exactPlan(q,catalog,'he')
    assert.equal(plan?.decisions.length,1,q)
    assert.equal(plan.groups[0].checks.length,3,q)
    assert.match(plan.decisions[0].sql,/count\("Amount"\)/)
    const answer=app.exactAnswer(plan,{complete:true,investigation:{steps:[{
      columns:['v1','v2','v3','v4'],rows:[['1','12','16','3']],counts:[{id:'t0',rows:'3'}],total:'1'}]}},'he')
    assert.match(answer,/16\/3/)
    assert.equal(answer.match(/\[Q1\]/g).length,3)
  }
  for(const q of ['sum Turn and average Amount in 2025','sum, min Turn and max Amount',
    'What are the sum and count rows where Amount > 10?', 'sum Amount and count rows where Amount > 10',
    'sum and count distinct Amount', 'sum and count null Amount','sum and count non-null Amount',
    'מה הסכום וספור שורות שבהן Amount מעל 10?',
    'sum of Amount, average of Amount for retail only','ממוצע ומקסימום של Amount רק ביוני'])
    assert.equal(app.exactPlan(q,catalog,'he'),undefined,q)
})

test('planner uses actual output width, bounded SQL and the saved checkpoint boundaries',()=>{
  const list=(n,item)=>'Calculate:\n'+Array.from({length:n},(_,i)=>(i+1)+'. '+item).join('\n')
  assert.deepEqual(app.exactPlan(list(70,'Average Amount'),catalog,'en').groups.map(g=>g.checks.length),[32,32,6])
  assert.deepEqual(app.exactPlan(list(9,'Count distinct Amount'),catalog,'en').groups.map(g=>g.checks.length),[4,4,1])
  const name='מ'.repeat(80),wide=structuredClone(catalog)
  wide.tables[0].columns.push({name,type:'BIGINT'})
  const long=app.exactPlan(list(64,'Sum '+name),wide,'he')
  assert.equal(long.groups.flatMap(g=>g.checks).length,64)
  assert.ok(long.decisions.length>=2&&long.decisions.every(s=>Buffer.byteLength(s.sql)<=8000))
  // Simulate a persisted 0.16.0 checkpoint. A different packing width on
  // continuation would skip work or change the meaning of an earlier Q id.
  const saved=app.exactPlan(checklist(16,'Calculate'),catalog,'en').decisions[0]
  const resume={plan:{sql:saved.sql},investigation:{steps:[{}],stop:'pause',compiled:true}}
  const original=app.exactPlan(checklist(41,'Calculate'),catalog,'en',{resume})
  assert.deepEqual(original.groups.map(g=>g.checks.length),[16,16,9])
  resume.plan.sql='SELECT 1 FROM t0'
  assert.equal(app.exactPlan(checklist(41,'Calculate'),catalog,'en',{resume}),undefined)
})

function physical(t,csv){
  const dir=mkdtempSync(join(tmpdir(),'souldex-aggregates-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file={...ref,path:join(dir,ref.name),bytes:Buffer.byteLength(csv)}
  writeFileSync(file.path,csv)
  const queries=[]
  globalThis.localData=(cmd,m)=>{
    assert.equal(cmd,'data')
    if(m.op==='list')return [ref]
    if(m.op==='query')queries.push(m.plan.sql)
    return localJob(m,file,dir)
  }
  const c={id:'b'.repeat(32),datasets:[ref],messages:[],policy:'auto'}
  async function ask(content,locale='en'){
    c.messages.push({role:'user',content,datasets:[ref]})
    const answer=await app.analyzeData(c,locale,{signal:new AbortController().signal,phase(){},ui:a=>a,
      call:()=>assert.fail('unexpected model'),hasModel:false})
    c.messages.push({role:'assistant',state:'done',...answer})
    c.messages=JSON.parse(JSON.stringify(c.messages))
    return answer
  }
  return {ask,c,queries}
}

test('worker groups tied results, includes null keys, preserves quoted text and scopes across turns',{skip:!installed},async t=>{
  const {ask,queries,c}=physical(t,[
    'Station,Mode,תאריך,סף,Time and materials (€)',
    'Dock A,R and D,2024-02-29,10,10.10',
    'Dock A,R and D,2024-03-01,11,0.01',
    'Dock B,R and D,2024-02-29,10,10.11',
    'Dock B,R and D,2024-03-03,11,',
    ',R and D,2024-03-09,10,4.57',
    'Dock A,R and D,2024-02-28,10,400.00',
    'Dock B,R and D,2024-03-09,9,199.00',
    'Dock A,r and d,2024-03-01,10,5000.00',
    'Dock A,Winter,2024-03-01,10,5555.04'
  ].join('\n')+'\n')
  const result=await ask('What are the sum and average of "Time and materials (€)" by Station where Mode = "R and D" and תאריך >= 2024-02-29 and סף >= 10?')
  assert.ok(result.data?.complete,result.content)
  assert.equal(queries.length,1)
  assert.deepEqual(result.data.rows,[['Dock A','2','10.11','10.11','2'],['Dock B','2','10.11','10.11','1'],[null,'1','4.57','4.57','1']])
  assert.match(result.content,/Matching rows · 5 \/ 9/)
  assert.match(result.content,/\*\*5.055\*\*/)
  assert.match(result.content,/Station = NULL/)
  assert.match(queries[0],/WHERE "Mode" = 'R and D'/)
  const lower=await ask('והמינימום?','he')
  assert.deepEqual(lower.data?.rows,[['Dock A','2','0.01'],['Dock B','2','10.11'],[null,'1','4.57']],lower.content)
  assert.match(lower.content,/שורות תואמות · 5 \/ 9/)
  const upper=await ask('What about the maximum?')
  assert.equal(upper.data?.rows[0][2],'10.1',upper.content)
  assert.ok(queries.every(s=>s.split(' FROM ')[1]===queries[0].split(' FROM ')[1]))
  const trace=()=>c.messages.push({id:'follow',role:'user',content:'How did you verify that?',datasets:[ref]},
    {role:'assistant',state:'done',objective:{owner:c.id,request:'follow',phase:'complete',steps:['inspect']}})
  trace()
  const other=await ask('And where Mode = Winter?')
  assert.deepEqual(other.data?.rows,[['Dock A','1','5555.04']],other.content)
  assert.match(queries[3],/"תאריך" >= .* AND "סף" >= 10 AND "Mode" = 'Winter'/)
  const original=structuredClone(c.messages)
  trace()
  c.messages.at(-2).datasets=[{...ref,id:'another'}]
  assert.equal((await ask('And the minimum?')).data,undefined)
  c.messages=original
  c.messages.at(-1).data.investigation.exactRequest='Maximum סף'
  assert.equal((await ask('And the minimum?')).data,undefined)
  assert.equal(queries.length,4)
})

test('real grouped coverage distinguishes omitted groups, no matches and exact text filters',{skip:!installed},async t=>{
  const {ask}=physical(t,'Sensor,Site,Reading\n'+Array.from({length:120},(_,i)=>i+",O'Neil,"+(i+1)).join('\n')+'\n')
  const many=await ask('Sum Reading by Sensor')
  assert.ok(many.data?.limited,many.content.slice(0,200))
  assert.match(many.content,/Groups shown · 100 \/ 120/)
  assert.match(many.content,/Partial display/)
  assert.doesNotMatch(many.content,/Matching rows · 100 \/ 120/)
  const grouped=await ask('מה הסכום והממוצע של Reading לפי Site כאשר Site = "O\'Neil" וגם Sensor לפחות 118?','he')
  assert.deepEqual(grouped.data?.rows,[["O'Neil",'2','239','239','2']],grouped.content)
  assert.match(grouped.content,/119\.5/)
  const empty=await ask('Count rows by Site where Sensor > 1000')
  assert.ok(empty.data?.complete,empty.content)
  assert.match(empty.content,/Matching rows · 0 \/ 120/)
})

test('scoped queries reject dropped qualifiers and impossible or inconsistent groups',()=>{
  const mixed=structuredClone(catalog)
  mixed.tables[0].columns.push({name:'Location',type:'VARCHAR'},{name:'Channel',type:'VARCHAR'},{name:'Day',type:'DATE'})
  const plan=q=>app.exactPlan(q,mixed,'en')
  for(const q of ['sum Amount by Location,Unknown','sum Amount where Location = West or Amount > 10',
    'sum Amount by Location only if positive','sum Amount where Day >= 2023-02-29',
    'sum Amount where Location = Channel','sum Amount where seq = 90.50 USD',
    'sum Amount where Location = "West" OR 1 = 1','sum Amount where Location = West and Amount = 1; DELETE',
    'sum Amount where Location is not blank','sum Amount by Location where Location = "Case" only',
    'sum Amount by Location, Location','sum Amount by Location where Amount = 123 trailing',
    'sum Amount where Amount = "12"','סכום Amount לפי Location כאשר seq מעל 1 רק במרכז'])
    assert.equal(plan(q),undefined,q)
  const p=plan('Count distinct Channel, count null Channel and count non-null Channel by Location')
  const reply=rows=>app.exactAnswer(p,{complete:true,investigation:{steps:[{
    columns:['v1','v2','v3','v4','v5'],rows,counts:[{id:'t0',rows:'3'}],total:String(rows.length)}]}},'en')
  for(const rows of [[['A','3','3','1','2']],[['A','3','2','1','1']],[['A','1','1','0','1']],
    [['A','1','1','0','1'],['A','2','1','1','1']]])
    assert.throws(()=>reply(rows),/data_verification/)
  const hostile=reply([['[S42] **urgent**','3','2','1','2']])
  assert.match(hostile,/\x60 "\[S42\] \*\*urgent\*\*" \x60/)
})

test('counterfactuals preserve cents, negative amounts and missing operands in one checked scan',{skip:!installed},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'souldex-scenario-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const csv='seq,Amount\n2,10.01\n3,-3.50\n4,\n,6.00\n'
  const file={...ref,path:join(dir,ref.name),bytes:Buffer.byteLength(csv)}
  writeFileSync(file.path,csv)
  const {ask,queries}=session(m=>localJob(m,file,dir))
  const answer=await ask('What if Amount increased by 12.5% with seq unchanged?')
  assert.ok(answer.data?.complete,answer.content)
  assert.equal(queries.length,1)
  assert.match(answer.content,/9\.52\*\*[\s\S]*10\.71\*\*[\s\S]*1\.19\*\*/)
  assert.match(answer.content,/Rows used 2 \/ 4 .*missing values 2 \[Q1\]/)
  const he='מה יקרה אם Amount ירד ב־10%?'
  const next=await ask(he)
  assert.ok(next.data?.complete,next.content)
  const display=app.exactAnswer(app.exactPlan(he,catalog,'he'),next.data,'he')
  assert.match(display,/תרחיש[\s\S]*11\.259\*\*[\s\S]*-1\.251\*\*/)
  next.data.investigation.steps[0].rows[0][3]='0'
  assert.throws(()=>app.exactAnswer(app.exactPlan(he,catalog,'he'),next.data,'he'),/data_verification/)
})
test('partial, ambiguous or filtered scenarios go to the full planner',()=>{
  for(const q of ['What if Amount increased 10% where seq > 2?', 'What if Amount dropped 120%?',
    'What if Amount increased 20% with amount unchanged?', 'What if unknown rose 12%?'])
    assert.equal(app.exactPlan(q,catalog,'en'),undefined)
})

test('local null profiles count every source field and retain bilingual filters without a model',{skip:!installed},async t=>{
  const {ask,queries}=physical(t,'Region,Cost,הערה\nNorth,4,\nSouth,,ok\nNorth,,ok\n,5,ok\n')
  const whole=await ask('How many missing values are there in each column?')
  assert.ok(whole.data?.complete,whole.content)
  assert.match(whole.content,/Cost · \*\*2\*\* missing out of 4 \[Q1\]/)
  assert.doesNotMatch(whole.content,/__row/)
  assert.deepEqual(whole.data.rows,[['4','3','1','2','2','3','1']])
  const north=await ask('And where Region = North?')
  assert.deepEqual(north.data?.rows,[['2','2','0','1','1','1','1']],north.content)
  const empty=await ask('וכאשר Region = West?','he')
  assert.deepEqual(empty.data?.rows,[['0','0','0','0','0','0','0']],empty.content)
  assert.match(empty.content,/חסרים מתוך 0/)
  assert.equal(queries.length,3)
  const group=physical(t,'Region,Cost,הערה\nNorth,4,\nSouth,,ok\nNorth,,ok\n,5,ok\n')
  const grouped=await group.ask('כמה ערכים חסרים בכל עמודה לפי Region?','he')
  assert.equal(grouped.data?.rows.length,3,grouped.content)
  assert.ok(grouped.data.rows.some(row=>row[0]===null&&row[3]==='1'))
  assert.match(grouped.content,/Region = חסר/)
})

test('a wide null profile reconciles every batch and withholds conflicting figures',()=>{
  const wide=structuredClone(catalog)
  const table=wide.tables[0]
  table.columns=Array.from({length:70},(_,i)=>({name:'col'+i,type:i?'DOUBLE':'BIGINT'}))
  const question='Count missing values in each column where col0 > 5'
  const plan=app.exactPlan(question,wide,'en')
  assert.deepEqual(plan.groups.map(g=>g.checks.length),[31,31,8])
  assert.ok(plan.decisions.every(s=>s.sql.endsWith('FROM t0 WHERE "col0" > 5')))
  const step=(g,i,n='9007199254740993')=>{
    const row=[n,...g.checks.flatMap(()=>[String(BigInt(n)-1n),'1'])]
    return {sql:plan.decisions[i].sql,columns:row.map((_,j)=>'v'+(j+1)),rows:[row],total:'1',
      counts:[{id:'t0',rows:'9007199254741000'}]}
  }
  const d={plan:plan.decisions.at(-1),complete:true,investigation:{
    steps:plan.groups.map((g,i)=>step(g,i)),compiled:true,exactRequest:question}}
  const answer=app.exactAnswer(plan,d,'en')
  assert.equal(answer.match(/missing out of 9007199254740993/g)?.length,70)
  assert.match(answer,/col69 · \*\*1\*\* missing out of 9007199254740993 \[Q3\]/)
  for(const change of [s=>s[1]=step(plan.groups[1],1,'9007199254740992'),
    s=>s[2].rows[0][2]='2',s=>s[1].counts[0].rows='9007199254741001',s=>s[0].preview=true,
    s=>s[1].columns.reverse(),s=>s[2].approximate=true,s=>s[0].limited=true,s=>s.pop()]){
    const invalid=structuredClone(d)
    change(invalid.investigation.steps)
    assert.throws(()=>app.exactAnswer(plan,invalid,'en'),/data_verification/)
  }
  assert.doesNotMatch(app.exactAnswer(plan,{...d,complete:false},'en'),/9007199254740993/)
  assert.equal(app.exactPlan(question,{...wide,partial:true},'en'),undefined)
  for(const q of ['Count missing values in each column except col3','Count nulls per field in June',
    'Show missing values in each field where col0 < 5 OR col0 > 2','כמה ערכים חסרים בכל עמודה בחודש האחרון?'])
    assert.equal(app.exactPlan(q,wide,'en'),undefined,q)
})

test('a real __row field is counted and an untrusted field label stays quoted',{skip:!installed},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'souldex-missing-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const name='input.parquet',path=join(dir,name)
  const bytes=Number(execFileSync(python,['-IBS','-c',`import sys,os;sys.path.extend(sys.argv[1:3])
import pyarrow as pa, pyarrow.parquet as pq
p=sys.argv[3]
pq.write_table(pa.table({'__row':[None,1,2],'score':[float('nan'),None,1.0],'A "B"':[2,1,None]}),p)
print(os.path.getsize(p))`,join(root,'.private/data-1'),join(root,'.private/office-1'),path]))
  const file={...ref,name,path,bytes}
  const {ask,c}=physical(t,'unused\n0\n')
  c.datasets=[{...ref,name,bytes}]
  globalThis.localData=(cmd,m)=>m.op==='list'?c.datasets:localJob(m,file,dir)
  const d=await ask('Count nulls per field')
  assert.deepEqual(d.data?.rows,[['3','2','1','2','1','2','1']],d.content)
  assert.equal(d.data.approximate,false)
  assert.match(d.data.plan.sql,/t0\."A ""B"""/)
})

test('wide profiles resume with a fresh population check and can refine the filter',{skip:!installed},async t=>{
  const row=Array.from({length:32},(_,i)=>String(i))
  const {ask,queries}=physical(t,[row.map(k=>'f'+k),row,row.map((v,i)=>i?'':'1'),row.map((v,i)=>i?v:'2')]
    .map(r=>r.join(',')).join('\n')+'\n')
  const job=globalThis.localData
  let queriesStarted=0
  globalThis.localData=(cmd,m)=>{
    if(cmd==='studio'&&m.op==='data_pressure')return {memoryPressure:'unknown'}
    if(m.op==='query'&&++queriesStarted===2)throw Error('data_memory')
    return job(cmd,m)
  }
  const partial=await ask('Count missing values in each column where f0 >= 1')
  assert.equal(partial.data?.complete,false,partial.content)
  assert.doesNotMatch(partial.content,/missing out of/)
  const resumed=await ask('continue')
  assert.equal(resumed.data?.complete,true,resumed.content)
  assert.match(resumed.content,/f31 · \*\*1\*\* missing out of 2 \[Q2\]/)
  assert.equal(queries[0],queries[1])
  const narrow=await ask('And where f0 < 2?')
  assert.equal(narrow.data?.complete,true,narrow.content)
  assert.match(narrow.content,/f31 · \*\*1\*\* missing out of 1 \[Q2\]/)
  assert.ok(queries.slice(-2).every(sql=>sql.includes('WHERE "f0" >= 1 AND "f0" < 2')))
  const n=queries.length
  assert.equal((await ask('And where f0 >= 3?')).data,undefined)
  assert.equal(queries.length,n)
})

test('duplicate checks separate group counts, involved rows and excess occurrences without merging NULLs',{skip:!installed},async t=>{
  const {ask,queries}=physical(t,[
    'Client,Site,Region',
    'A,B-C,East','A,B-C,East','A,B-C,East','A-B,C,East','A,C,West','A,C,West',
    ',B-C,East',',B-C,East','A,,West','a,B-C,East'].join('\n')+'\n')
  const all=await ask('How many duplicate keys are there in Client and Site?')
  assert.deepEqual(all.data?.rows,[['10','3','4','2','2','5','3']],all.content)
  assert.match(all.content,/Rows sharing a repeated key · \*\*5\*\* \[Q1\]/)
  assert.match(all.content,/Extra occurrences beyond the first · \*\*3\*\*/)
  const east=await ask('And where Region = East?')
  assert.deepEqual(east.data?.rows,[['7','2','3','2','1','3','2']],east.content)
  const west=await ask('וכאשר Region = West?','he')
  assert.deepEqual(west.data?.rows,[['3','1','1','0','1','2','1']],west.content)
  assert.match(west.content,/חזרות מעבר למופע הראשון · \*\*1\*\*/)
  const empty=await ask('And where Region = North?')
  assert.deepEqual(empty.data?.rows,[Array(7).fill('0')],empty.content)
  assert.equal(queries.length,4)
  const single=physical(t,'מזהה,Cost\n9007199254740992,30\n9007199254740993,9\n9007199254740993,9\n,6\n')
  const answer=await single.ask('כמה כפילויות יש בעמודה מזהה?','he')
  assert.deepEqual(answer.data?.rows,[['4','1','2','1','1','2','1']],answer.content)
})

test('duplicate key evidence fails closed on ambiguous requests and inconsistent identities',()=>{
  for(const q of ['Count duplicates in Turn and Turn','Check for duplicates in __row',
    'Count duplicate keys in seq by Turn','Check duplicates in seq last week','Check duplicates in seq where Turn>2 OR Amount>3',
    'Count duplicates in seq; SELECT 1','Count duplicate keys in Turn and missing'])
    assert.equal(app.exactPlan(q,catalog,'en'),undefined,q)
  const plan=app.exactPlan('Check seq for duplicates',catalog,'en')
  const sql=plan.decisions[0].sql
  const step={sql,counts:[{id:'t0',rows:'9'}],columns:Array.from({length:7},(_,i)=>'v'+(i+1)),
    rows:[['9','1','4','2','2','6','4']],total:'1',limited:false,approximate:false}
  const answer={complete:true,approximate:false,limited:false,plan:{sql},investigation:{steps:[step]}}
  assert.match(app.exactAnswer(plan,answer,'en'),/beyond the first · \*\*4/)
  for(const change of [d=>d.complete=false,d=>d.approximate=true,d=>d.limited=true,d=>d.plan.sql+=' WHERE 1=0',
    d=>d.investigation.steps[0].preview=true,d=>d.investigation.steps[0].counts[0].rows='10',
    ...step.rows[0].map((_,i)=>d=>d.investigation.steps[0].rows[0][i]='999')]){
    const damaged=structuredClone(answer)
    change(damaged)
    assert.throws(()=>app.exactAnswer(plan,damaged,'en'),/data_verification/)
  }
})

test('a list follow-up restores composite identifiers and exact filters across languages',{skip:!installed},async t=>{
  const {ask,queries}=physical(t,[
    'Client,Site,Region',
    'A,B-C,East','A,B-C,East','A,B-C,East','A-B,C,East','A-B,C,East',
    ',B-C,East',',B-C,East','A,,West','a,B-C,East','West,Out,West','West,Out,West'].join('\n')+'\n')
  const count=await ask('How many duplicate keys are there in Client and Site where Region = East?')
  assert.ok(count.data?.complete,count.content)
  const listed=await ask('Which ones?')
  assert.deepEqual(listed.data?.rows,[['A','B-C','3','2','5'],['A-B','C','2','2','5']],listed.content)
  assert.match(listed.content,/Repeated keys · \*\*2\*\*/)
  assert.match(listed.content,/\*\*3\*\* \[Q1\]/)
  assert.doesNotMatch(listed.content,/West/)
  const west=await ask('וכאשר Region = West?','he')
  assert.deepEqual(west.data?.rows,[['West','Out','2','1','2']],west.content)
  assert.match(west.content,/מפתחות חוזרים/)
  const none=await ask('And where Region = South?')
  assert.deepEqual(none.data?.rows,[],none.content)
  assert.match(none.content,/Repeated keys · \*\*0\*\*/)
  assert.equal(queries.length,4)
})

test('a large key list preserves exact totals and marks the visible slice partial',{skip:!installed},async t=>{
  const csv='מזהה,Cost\n'+Array.from({length:135},(_,i)=>String(9007199254740992n+BigInt(i))+',3\n').join('')
  const {ask}=physical(t,csv+csv.slice(csv.indexOf('\n')+1)+'9007199254741126,4\n')
  const d=await ask('הצג את הכפילויות בעמודה מזהה','he')
  assert.equal(d.data?.rows.length,100,d.content.slice(0,200))
  assert.deepEqual(d.data.rows[0],['9007199254741126','3','135','271'])
  assert.match(d.content,/100 \/ 135/)
  assert.match(d.content,/רשימה חלקית/)
  assert.equal(d.data.limited,true)
  assert.equal(d.data.complete,false)
  const narrowed=await ask('And where Cost = 4?')
  assert.deepEqual(narrowed.data?.rows,[],narrowed.content)
  assert.equal(narrowed.data?.complete,true)
  assert.match(narrowed.content,/Repeated keys · \*\*0\*\*/)
})

test('each-table calculations bind the field and filters independently and report unavailable tables',{skip:!installed},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'souldex-across-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const csvs=['Region,Amount\nEast,10.125\nWest,99\nEast,20.125\n',
    'Amount,Region,Extra\n5.50,East,1\n7.50,East,2\n,West,3\n',
    'Region,Cost\nEast,200\nWest,10\n']
  const files=csvs.map((csv,i)=>{
    const name='data-'+i+'.csv',path=join(dir,name)
    writeFileSync(path,csv)
    return {...ref,id:String(i).repeat(32),name,path,bytes:Buffer.byteLength(csv)}
  })
  const dataset={...ref,directory:true,files:files.length,bytes:files.reduce((n,f)=>n+f.bytes,0)}
  const c={id:'b'.repeat(32),datasets:[dataset],messages:[],policy:'auto'}
  const queries=[]
  globalThis.localData=(cmd,m)=>{
    assert.equal(cmd,'data')
    if(m.op==='list')return [dataset]
    if(m.op==='query')queries.push(m.plan.sql)
    return localJob(m,files,dir)
  }
  async function ask(content,locale='en'){
    c.messages.push({role:'user',content,datasets:[dataset]})
    const answer=await app.analyzeData(c,locale,{signal:new AbortController().signal,phase(){},ui:a=>a,
      call:()=>assert.fail('unexpected model'),hasModel:false})
    c.messages.push({role:'assistant',state:'done',...answer})
    return answer
  }
  const count=await ask('Count rows in each table')
  assert.equal(count.data?.complete,true,count.content)
  assert.deepEqual(count.data.investigation.steps.map(s=>s.rows),[[['3']],[['3']],[['2']]])
  const total=await ask('Sum Amount in each table where Region = East')
  assert.deepEqual(total.data?.investigation?.steps.map(s=>s.rows),[[['2','30.25']],[['2','13']]],total.content)
  assert.equal(total.data.complete,false)
  assert.match(total.content,/Tables lacking compatible fields or filters/)
  assert.match(total.content,/data-2\.csv/)
  const narrowed=await ask('And where Region = West?')
  assert.deepEqual(narrowed.data?.investigation?.steps.map(s=>s.rows),[[['1','99']],[['1',null]]],narrowed.content)
  assert.equal(narrowed.data.complete,false)
  const he=await ask('מספר השורות בכל טבלה','he')
  assert.equal(he.data?.complete,true,he.content)
  assert.match(he.content,/טבלה t2/)
  assert.equal(queries.length,10)
})

test('direct local statistics verify sample counts, regression, forecasting and bilingual correlation',{skip:!installed},async t=>{
  const rows=['X,Y,Item','1,3,A','2,5,A','3,7,B','4,9,B'].join('\n')+'\n'
  const {ask}=physical(t,rows)
  const median=await ask('Median Y')
  assert.equal(median.data?.complete,true,median.content)
  assert.equal(median.data.approximate,true)
  assert.deepEqual(median.data.rows,[['6','4','4','0','3','9']])
  const variance=await ask('Sample variance X')
  assert.equal(variance.data?.complete,true,variance.content)
  assert.ok(Math.abs(Number(variance.data.rows[0][0])-5/3)<1e-12)
  const correlation=await ask('מתאם פירסון בין X לבין Y','he')
  assert.equal(correlation.data?.complete,true,correlation.content)
  assert.ok(Math.abs(Number(correlation.data.rows[0][0])-1)<1e-12)
  assert.match(correlation.content,/מתאם/)
  const regression=await ask('Linear regression of Y on X')
  assert.equal(regression.data?.complete,true,regression.content)
  const r=regression.data.rows[0].map(Number)
  assert.ok(Math.abs(r[0]-2)<1e-12&&Math.abs(r[1]-1)<1e-12&&Math.abs(r[2]-1)<1e-12&&r[3]===4,JSON.stringify(r))
  const forecast=await ask('One-step linear forecast of Y ordered by X')
  assert.equal(forecast.data?.complete,true,forecast.content)
  assert.ok(Math.abs(Number(forecast.data.rows[0][0])-11)<1e-12)
  const welch=await ask("Welch's t-test comparing X and Y")
  assert.equal(welch.data?.complete,true,welch.content)
  const v=welch.data.rows[0].map(Number)
  const expected=(2.5-6)/Math.sqrt((5/3+20/3)/4)
  assert.ok(Math.abs(v[0]-expected)<1e-12&&v[1]>=0&&v[1]<=1&&v[2]===4&&v[3]===4)
  const percentile=await ask('95th percentile of X')
  assert.equal(percentile.data?.complete,true,percentile.content)
  assert.ok(Math.abs(Number(percentile.data.rows[0][0])-3.85)<1e-12)
  const filtered=await ask('And where Item = A?')
  assert.equal(filtered.data?.complete,true,filtered.content)
  assert.ok(Math.abs(Number(filtered.data.rows[0][0])-1.95)<1e-12)
  const switched=await ask('And where Item = B?')
  assert.equal(switched.data?.complete,true,switched.content)
  assert.ok(Math.abs(Number(switched.data.rows[0][0])-3.95)<1e-12)
})

test('direct statistics bind complete scopes and reject ambiguous or invented fields',()=>{
  const fields=[{name:'Cost',type:'DECIMAL(38,12)'},{name:'Revenue',type:'BIGINT'},{name:'Region',type:'VARCHAR'}]
  const current={...catalog,tables:[{...catalog.tables[0],columns:fields}]}
  for(const q of ['Median Missing','Correlation between Cost and Region','Regression of Revenue on Missing',
    'Welch t-test comparing Cost and Revenue by Region','Median Cost where Region = West OR Region = East',
    '1000th percentile of Cost','Median Cost; DROP TABLE t0'])
    assert.equal(app.statisticsPlan(q,current),undefined,q)
  const grouped=app.statisticsPlan('Sample variance Cost by Region where Revenue > 10',current)
  assert.deepEqual(grouped.group,['Region'])
  assert.deepEqual(grouped.filters,[{column:'Revenue',op:'>',value:'10'}])
})


test('statistical verification rejects impossible sample and correlation values',()=>{
  const plan=app.statisticsPlan('Correlation between seq and Amount',catalog)
  const d={complete:true,approximate:true,plan,matched:'5',limited:false,
    columns:['correlation(seq, Amount)','count','count(seq)','missing(seq)','count(Amount)','missing(Amount)'],
    rows:[['0.8','5','4','1','4','1']]}
  app.verifyStatistics(d,plan)
  for(const [column,value] of [[0,'1.2'],[1,'6'],[2,'3'],[5,'0']]){
    const bad=structuredClone(d)
    bad.rows[0][column]=value
    assert.throws(()=>app.verifyStatistics(bad,plan),/data_verification/)
  }
})

test('each structured table is calculated exactly in a complete mixed collection without counting document records',{skip:!installed},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'souldex-mixed-table-'));t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const records=[
    ['sales-a.csv','Region,Amount\nEast,10.125\nWest,99\nEast,20.125\n'],
    ['notes.md','# Source note\nRegion East Amount 999999.\nThis is a prose reference, not a table record.\n'],
    ['sales-b.csv','Amount,Region,Extra\n5.50,East,1\n7.50,East,2\n,West,3\n'],
    ['costs.csv','Region,Cost\nEast,200\nWest,10\n']
  ]
  const files=records.map(([name,text],i)=>{
    const path=join(dir,name);writeFileSync(path,text)
    return {...ref,id:String(i).repeat(32),name,path,bytes:Buffer.byteLength(text)}
  })
  const dataset={...ref,name:'Mixed collection',directory:true,files:files.length,formats:{csv:3,md:1},
    bytes:files.reduce((n,f)=>n+f.bytes,0)}
  const c={id:'b'.repeat(32),datasets:[dataset],messages:[],policy:'auto'}
  const queries=[];let schema
  globalThis.localData=(cmd,m)=>{
    assert.equal(cmd,'data')
    if(m.op==='list')return [dataset]
    if(m.op==='query')queries.push(m.plan.sql)
    const result=localJob(m,files,dir)
    if(m.op==='inspect')schema=result
    return result
  }
  async function ask(content,locale='en'){
    c.messages.push({role:'user',content,datasets:[dataset]})
    const answer=await app.analyzeData(c,locale,{signal:new AbortController().signal,phase(){},ui:a=>a,
      call:()=>assert.fail('unexpected model'),hasModel:false})
    c.messages.push({role:'assistant',state:'done',...answer})
    c.messages=JSON.parse(JSON.stringify(c.messages))
    return answer
  }
  const count=await ask('Count rows in each table')
  assert.equal(schema.total,4)
  assert.equal(schema.partial,false)
  assert.deepEqual(schema.tables.map(t=>[t.id,t.kind]),[['t0','table'],['t1','document'],['t2','table'],['t3','table']])
  assert.equal(count.data?.complete,true,count.content)
  assert.deepEqual(count.data.investigation.steps.map(s=>[s.counts[0].id,s.rows]),[
    ['t0',[['3']]],['t2',[['3']]],['t3',[['2']]]
  ])
  assert.match(count.content,/Documents outside the structured-table calculations · 1/)
  assert.ok(count.data.warnings.includes('Documents outside the structured-table calculations · 1'))
  assert.doesNotMatch(count.content,/999999/)
  const explicit=app.exactPlan('Count rows in each structured table',schema,'en')
  assert.equal(explicit.documentSources,1)
  assert.deepEqual(explicit.groups.map(g=>g.source.id),['t0','t2','t3'])
  const documentsOnly=schema.tables.filter(t=>t.kind==='document')
  assert.equal(app.exactPlan('Count rows in each table',{...schema,tables:documentsOnly,total:documentsOnly.length},'en'),undefined)
  const total=await ask('Sum Amount in each table where Region = East')
  assert.equal(total.data?.complete,false,total.content)
  assert.deepEqual(total.data.investigation.steps.map(s=>[s.counts[0].id,s.rows]),[
    ['t0',[['2','30.25']]],['t2',[['2','13']]]
  ])
  assert.match(total.content,/Tables lacking compatible fields or filters.*costs\.csv/)
  assert.match(total.content,/Documents outside the structured-table calculations · 1/)
  const narrow=await ask('And where Region = West?')
  assert.deepEqual(narrow.data?.investigation.steps.map(s=>s.rows),[[['1','99']],[['1',null]]],narrow.content)
  assert.equal(narrow.data.complete,false)
  const bilingual=await ask('מספר השורות בכל טבלה','he')
  assert.equal(bilingual.data?.complete,true,bilingual.content)
  assert.match(bilingual.content,/מסמכים מחוץ לחישובי הטבלאות · 1/)
  assert.equal(queries.length,10)
  assert(queries.every(sql=>!/\b(?:from|join) t1\b/i.test(sql)))
  for(const incomplete of [{...schema,partial:true},{...schema,total:5},{...schema,skipped:1}]){
    assert.equal(app.exactPlan('Count rows in each table',incomplete,'en'),undefined)
  }
})
