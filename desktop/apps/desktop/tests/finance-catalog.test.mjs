import {test,after} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {execFileSync} from 'node:child_process'
import {existsSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {rolldown} from 'rolldown'

const root=fileURLToPath(new URL('../../../',import.meta.url))
const bundle=await rolldown({input:'finance-catalog',platform:'node',plugins:[{name:'finance-catalog',
  resolveId:id=>id==='finance-catalog'?'\0app':id==='@tauri-apps/api/core'?'\0ipc':undefined,
  load:id=>id==='\0app'?['financeCatalog','dataTurn','runtime'].map(k=>"export * from "+JSON.stringify(join(root,'apps/desktop/src/chat',k+'.ts'))).join('\n'):
    id==='\0ipc'?'export class Channel{}; export const invoke=(cmd,{message})=>globalThis.financeIpc(cmd,message)':undefined}]})
const {output}=await bundle.generate({format:'es'})
await bundle.close()
const app=await import('data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=finance-catalog.mjs').toString('base64'))
after(()=>{delete globalThis.financeIpc})

const define=['Define metric "Actual spend"','Table: t0','Sum: Amount','Unit: currency ILS','Currency field: Currency',
  'Period field: FiscalYear','Period grain: fiscal-year','Record key: EntryId','Group fields: t1.Department','Join: t1 | DeptId | Id'].join('\n')
const run=['Run metric "Actual spend"','Period: 2025','Group by: t1.Department'].join('\n')
const refs=['facts.csv','dimension.csv'].map((name,i)=>({id:String(i+1).repeat(32),version:String(i+2).repeat(64),name,bytes:128,files:1}))
const expected=refs.map(r=>r.version).join(':')
const catalog={version:expected,skipped:0,total:2,tables:[
  {id:'t0',name:refs[0].name,kind:'table',warnings:[],columns:[
    {name:'EntryId',type:'BIGINT'},{name:'Amount',type:'BIGINT'},{name:'Currency',type:'VARCHAR'},
    {name:'FiscalYear',type:'BIGINT'},{name:'DeptId',type:'BIGINT'}]},
  {id:'t1',name:refs[1].name,kind:'table',warnings:[],columns:[{name:'Id',type:'BIGINT'},{name:'Department',type:'VARCHAR'}]}
]}
function parsed(text=define){
  const result=app.financeMetricRequest(text)
  assert.equal(result.kind,'define')
  return result.definition
}
test('the discoverable bilingual templates are executable definitions and matching run commands',()=>{
  for(const locale of ['en','he']){
    const definition=app.financeMetricRequest(app.financeMetricTemplate(locale,'define'))
    const run=app.financeMetricRequest(app.financeMetricTemplate(locale,'run'))
    assert.equal(definition.kind,'define')
    assert.equal(run.kind,'run')
    assert.equal(run.request.name,definition.definition.name)
    assert.deepEqual(run.request.groups,definition.definition.groups)
    assert.match(app.financeMetricGuide(locale,'run'),locale==='he'?/גרסאות המקור/:/unchanged source versions/)
  }
  assert.match(app.catalog.data.detail,/Financial metric templates/)
  assert.match(app.catalog.data.detailHe,/תבניות למדדים כספיים/)
})
test('explicit bilingual definitions and runs bind only typed catalog fields and fixed read-only operators',()=>{
  const definition=parsed(),b=app.bindFinanceMetric(definition,catalog)
  const plan=app.metricPlan(b,app.financeMetricRequest(run).request)
  assert.deepEqual(plan.filters,[{column:'t0.FiscalYear',op:'=',value:'2025'},{column:'t0.Currency',op:'=',value:'ILS'}])
  assert.deepEqual(plan.group,['t1.Department'])
  assert.deepEqual(plan.metrics.map(x=>x.op),['sum','count','count','missing'])
  assert.equal(plan.left,'t0.DeptId')
  assert.equal(plan.right,'t1.Id')
  assert.equal(plan.sql,undefined)
  assert.equal(plan.program,undefined)
  const he=define.replace('Define metric "Actual spend"','הגדר מדד ״הוצאה״').replace('Table:','טבלה:')
    .replace('Sum:','סכום:').replace('Unit: currency','יחידה: מטבע').replace('Currency field:','עמודת מטבע:')
    .replace('Period field:','עמודת תקופה:').replace('Period grain: fiscal-year','רזולוציית תקופה: שנת כספים')
    .replace('Record key:','מפתח רשומה:').replace('Group fields:','עמודות קיבוץ:').replace('Join:','צירוף:')
  const hebrew=parsed(he)
  assert.equal(hebrew.unit.code,'ILS')
  const request=app.financeMetricRequest('הרץ מדד ״הוצאה״\nתקופה: 2025\nקיבוץ לפי: t1.Department\nסינון: t1.Department = Finance')
  assert.deepEqual(app.metricPlan(app.bindFinanceMetric(hebrew,catalog),request.request).filters.at(-1),
    {column:'t1.Department',op:'=',value:'Finance'})
  for(const value of [
    define+'\nSQL: SELECT 1',define.replace('t0','*'),define.replace('currency ILS','currency ils'),
    define.replace('Period grain: fiscal-year','Period grain: constructor'),define+'\nTable: t1',
    define.replace('Currency field: Currency','Currency field: Currency\nCurrency field: Other')
  ])assert.equal(app.financeMetricRequest(value).kind,'invalid',value)
  for(const changed of [
    {...catalog,skipped:1},
    {...catalog,tables:catalog.tables.map((t,i)=>i?t:{...t,columns:t.columns.map(c=>c.name==='Amount'?{...c,type:'DOUBLE'}:c)})},
    {...catalog,tables:catalog.tables.map((t,i)=>i?{...t,columnCount:t.columns.length+1}:t)}
  ])assert.throws(()=>app.bindFinanceMetric(definition,changed),/finance_metric_schema/)
  assert.throws(()=>app.metricPlan(b,app.financeMetricRequest(run.replace('2025','FY2025')).request),/finance_metric_run/)
  assert.throws(()=>app.metricPlan(b,app.financeMetricRequest(run.replace('t1.Department','t0.Currency')).request),/finance_metric_run/)
  assert.throws(()=>app.metricPlan(b,app.financeMetricRequest(run+'\nWhere: t0.EntryId = 1').request),/finance_metric_run/)
  assert.equal(app.requestKind([{role:'user',datasets:refs,content:define.replace('Actual spend','SOULDEX spend')}]),'data')
  assert.equal(app.requestKind([{role:'user',datasets:refs,content:'Define metric'}]),'data')
  const quantity=parsed(define.replace('Unit: currency ILS\nCurrency field: Currency','Unit: quantity hours'))
  const quantityPlan=app.metricPlan(app.bindFinanceMetric(quantity,catalog),app.financeMetricRequest(run).request)
  assert.deepEqual(quantityPlan.filters,[{column:'t0.FiscalYear',op:'=',value:'2025'}])
})

function receipt(m,overrides={}){
  const plan=m.plan,amount=plan.metrics[0].op==='sum'
  const labels=plan.metrics.map(x=>x.column==='*'?'count':x.op+'('+x.column+')')
  const columns=[...plan.group,...labels]
  const rows=amount?(plan.group.length?[['Finance','9007199254740993','1','1','0'],['Operations','7','1','1','0']]:
    [['9007199254741000','2','2','0']]):[['4','4','0','4']]
  return {version:expected,plan,columns,rows,total:'4',matched:amount?'2':'4',cached:false,complete:true,
    peakBytes:2048,elapsedMs:1,limited:false,warnings:[],citations:[],sql:'verified read-only fixture',
    parameters:[],sources:refs.map(r=>r.name),approximate:false,...overrides}
}
function session({native,modify}={}){
  let c={id:'b'.repeat(32),datasets:structuredClone(refs),messages:[],versions:[],policy:'off'}
  const events=[]
  let hook=modify
  globalThis.financeIpc=(cmd,m)=>{
    if(cmd==='studio')return {memoryPressure:'normal'}
    assert.equal(cmd,'data')
    events.push(m.op)
    const result=hook?.(m,events)
    if(result!==undefined)return result
    if(m.op==='list')return c.datasets
    if(native)return native(m)
    if(m.op==='inspect')return catalog
    if(m.op==='query')return receipt(m)
    assert.fail(m.op)
  }
  async function ask(content,locale='en'){
    c.messages.push({id:'user-'+c.messages.length,role:'user',content,datasets:structuredClone(c.datasets)})
    const answer=await app.analyzeData(c,locale,{signal:new AbortController().signal,phase(){},ui:(a,b)=>locale==='he'?b:a,
      call:async()=>assert.fail('model should not run'),hasModel:false})
    c.messages.push({id:'assistant-'+c.messages.length,role:'assistant',state:'done',...answer})
    c=JSON.parse(JSON.stringify(c))
    return answer
  }
  return {ask,events,chat:()=>c,modify:fn=>{hook=fn}}
}

test('metric fields inspects fresh authorized table IDs and types without sending data rows, including narrow requests',async()=>{
  const s=session({modify:m=>m.op==='inspect'?{...catalog,bundle:{sources:[{parts:[{text:'Private row content'}]}]}}:undefined})
  const all=await s.ask('Metric fields')
  assert.equal(all.schemaInspected,true)
  assert.equal(all.data,undefined)
  assert.match(all.content,/\*\*t0\*\*[\s\S]*Amount[\s\S]*BIGINT[\s\S]*\*\*t1\*\*[\s\S]*Department[\s\S]*VARCHAR/)
  assert.doesNotMatch(all.content,/Private row content/)
  assert.deepEqual(s.events,['list','inspect','list'])
  let hint
  s.modify(m=>{if(m.op==='inspect'){hint=m.hint;return catalog}})
  const narrow=await s.ask('עמודות למדד t1','he')
  assert.equal(narrow.schemaInspected,true)
  assert.match(narrow.content,/עמודות למדד מקומי/)
  assert.match(narrow.content,/\*\*t1\*\*/)
  assert.doesNotMatch(narrow.content,/\*\*t0\*\*/)
  assert.deepEqual(hint.relations,['t1'])
  const wide={...catalog,partial:true,tables:[{...catalog.tables[0],columnCount:40,
    columns:Array.from({length:40},(_,i)=>({name:'Column'+i,type:'VARCHAR'}))},catalog.tables[1]]}
  s.modify(m=>m.op==='inspect'?wide:undefined)
  const partial=await s.ask('Metric fields')
  assert.equal(partial.schemaInspected,true)
  assert.match(partial.content,/Fields shown · 24 \/ 40/)
  assert.match(partial.content,/incomplete/)
  assert.doesNotMatch(partial.content,/Column39/)
})

test('metric fields rejects revoked, stale, live or forked grants and does not mark an interrupted schema as inspected',async()=>{
  const denied=session({modify:m=>m.op==='list'?[]:undefined})
  const first=await denied.ask('Metric fields')
  assert.equal(first.schemaInspected,undefined)
  assert.deepEqual(denied.events,['list'])
  const stale=session({modify:m=>m.op==='inspect'?{...catalog,version:'old'}:undefined})
  const second=await stale.ask('Metric fields')
  assert.equal(second.schemaInspected,undefined)
  assert.doesNotMatch(second.content,/Amount/)
  assert.deepEqual(stale.events,['list','inspect'])
  let checks=0
  const postflight=session({modify:m=>m.op==='list'&&++checks===2?[]:undefined})
  const third=await postflight.ask('Metric fields')
  assert.equal(third.schemaInspected,undefined)
  assert.doesNotMatch(third.content,/Amount/)
  assert.deepEqual(postflight.events,['list','inspect','list'])
  const live=session()
  live.chat().datasets[0].live=true
  assert.equal((await live.ask('Metric fields')).schemaInspected,undefined)
  assert.deepEqual(live.events,[])
  const fork=session()
  fork.chat().origin='different owner'
  assert.equal((await fork.ask('Metric fields')).schemaInspected,undefined)
  assert.deepEqual(fork.events,[])
})

test('definition and execution survive a JSON journal reload and recheck grants, schema and grain without a model',async()=>{
  const s=session()
  const approved=await s.ask(define)
  assert.equal(approved.data?.financeMetric.kind,'definition',approved.content)
  assert.match(approved.content,/Verified unique, non-null record keys.*4/)
  assert.deepEqual(s.events,['list','inspect','query','list'])
  const answer=await s.ask(run)
  assert.equal(answer.data?.financeMetric.kind,'result',answer.content)
  assert.equal(answer.data.financeMetric.turn,approved.data.financeMetric.turn)
  assert.deepEqual(answer.data.rows,[['Finance','9007199254740993','1','1','0'],['Operations','7','1','1','0']])
  assert.deepEqual(s.events.slice(4),['list','inspect','query','query','list'])
  assert.equal(answer.data.verification.operations,2)
  const scalar=await s.ask('הרץ מדד ״Actual spend״\nתקופה: 2025','he')
  assert.match(scalar.content,/\*\*9007199254741000\*\* ILS/)
  assert.match(scalar.content,/תקופה שמורה/)
  assert.equal(scalar.data.verification.operations,2)
})

test('unapproved definitions, grant changes, branch history and failed replacement cannot silently execute an older metric',async()=>{
  const unapproved=session()
  assert.match((await unapproved.ask(run)).content,/No verified definition/)
  assert.deepEqual(unapproved.events,[])
  const changed=session()
  await changed.ask(define)
  changed.chat().datasets[0].version='9'.repeat(64)
  assert.match((await changed.ask(run)).content,/No verified definition/)
  assert.equal(changed.events.length,4)
  const branch=session()
  await branch.ask(define)
  branch.chat().origin='a different owner'
  assert.match((await branch.ask(run)).content,/original conversation/)
  const replacement=session()
  await replacement.ask(define)
  assert.match((await replacement.ask(define+'\nSQL: SELECT 2')).content,/Define a metric/)
  assert.match((await replacement.ask(run)).content,/No verified definition/)
  const tampered=session()
  await tampered.ask(define)
  tampered.chat().messages[1].data.financeMetric.owner='different owner'
  assert.match((await tampered.ask(run)).content,/No verified definition/)
})

test('blocked grants, nonunique keys, missing amounts, partial groups and postflight revocation publish no metric result',async()=>{
  const revoked=session({modify:m=>m.op==='list'?[]:undefined})
  assert.equal((await revoked.ask(define)).data,undefined)
  assert.deepEqual(revoked.events,['list'])
  const duplicate=session({modify:m=>m.op==='query'?receipt(m,{rows:[['4','4','0','3']]}):undefined})
  const bad=await duplicate.ask(define)
  assert.equal(bad.data,undefined)
  assert.match(bad.content,/record key/)
  for(const override of [
    {rows:[['Finance','90','1','0','1'],['Operations','7','1','1','0']]},
    {limited:true},{warnings:['Unmatched left rows: 1']},{rows:[['Finance','9007199254740993','1','1','0']]},
    {approximate:true},{rows:[['Finance','NaN','1','1','0'],['Operations','7','1','1','0']]}
  ]){
    const s=session()
    await s.ask(define)
    s.modify(m=>m.op==='query'&&m.plan.metrics[0].op==='sum'?receipt(m,override):undefined)
    const result=await s.ask(run)
    assert.equal(result.data,undefined,JSON.stringify(override))
    assert.doesNotMatch(result.content,/9007199254740993/)
  }
  const postflight=session()
  await postflight.ask(define)
  let lists=0
  postflight.modify(m=>m.op==='list'&&++lists===2?[]:undefined)
  const result=await postflight.ask(run)
  assert.equal(result.data,undefined)
  assert.doesNotMatch(result.content,/9007199254740993/)
  assert.deepEqual(postflight.events.slice(4),['list','inspect','query','query','list'])
})

const python=process.env.SOULDEX_DATA_TEST_PYTHON??'/opt/homebrew/bin/python3.11'
const installed=existsSync(python)&&existsSync(join(root,'.private/data-1/duckdb'))
function realWorker(m,files,dir){
  const boot="import sys,runpy;sys.path.extend(sys.argv[1:]);runpy.run_module('data_worker',run_name='__main__')"
  const job={...m,files,cache:dir,scratch:dir,version:expected,memory:256<<20,maxSpill:64<<20,threads:1}
  const output=execFileSync(python,['-IBS','-c',boot,join(root,'apps/desktop/scripts'),
    join(root,'.private/data-1'),join(root,'.private/office-1')],{cwd:dir,encoding:'utf8',timeout:10000,input:JSON.stringify(job)})
  for(const line of output.trim().split('\n')){
    const frame=JSON.parse(line)
    if(frame.error)throw Error(frame.error)
    if(frame.result)return frame.result
  }
  throw Error('Missing worker result')
}

test('real local worker preserves exact large fiscal amounts, excludes other currencies/periods, and verifies dimension keys',{skip:!installed},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'souldex-finance-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const input=[
    'EntryId,Amount,Currency,FiscalYear,DeptId\n1,9007199254740993,ILS,2025,10\n2,7,ILS,2025,20\n3,400,USD,2025,10\n4,999,ILS,2024,20\n',
    'Id,Department\n10,Finance\n20,Operations\n']
  const files=refs.map((r,i)=>({...r,path:join(dir,r.name),bytes:Buffer.byteLength(input[i])}))
  for(const [i,f] of files.entries())writeFileSync(f.path,input[i])
  const s=session({native:m=>realWorker(m,files,dir)})
  const approved=await s.ask(define)
  assert.equal(approved.data?.financeMetric.kind,'definition',approved.content)
  const answer=await s.ask(run)
  assert.equal(answer.data?.financeMetric.kind,'result',answer.content)
  assert.deepEqual(answer.data.rows,[['Finance','9007199254740993','1','1','0'],['Operations','7','1','1','0']])
  assert.equal(answer.data.total,'4')
  assert.equal(answer.data.matched,'2')
  assert.match(answer.data.sql,/LEFT JOIN/)
  assert.deepEqual(answer.data.parameters,['2025.000000000000','ILS'])
  const scalar=await s.ask('Run metric "Actual spend"\nPeriod: 2025')
  assert.match(scalar.content,/\*\*9007199254741000\*\* ILS/)
  // A new isolated fixture with a duplicate dimension key must fail in the
  // actual worker, before any aggregate can multiply fact records.
  const badDir=mkdtempSync(join(tmpdir(),'souldex-finance-duplicate-'))
  t.after(()=>rmSync(badDir,{recursive:true,force:true}))
  const duplicate=[input[0],input[1]+'10,Duplicate\n']
  const badFiles=refs.map((r,i)=>({...r,path:join(badDir,r.name),bytes:Buffer.byteLength(duplicate[i])}))
  for(const [i,f] of badFiles.entries())writeFileSync(f.path,duplicate[i])
  const bad=session({native:m=>realWorker(m,badFiles,badDir)})
  const rejected=await bad.ask(define)
  assert.equal(rejected.data,undefined)
  assert.match(rejected.content,/join key repeats/)
})
