import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {mkdtempSync,mkdirSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {rolldown} from 'rolldown'

const root=fileURLToPath(new URL('../../../',import.meta.url))
const native=process.env.SOULDEX_DATA_TEST_BINARY,uid=()=>crypto.randomUUID().replaceAll('-','')
const bundle=await rolldown({input:'natural-aggregates',platform:'node',plugins:[{name:'native-transport',
  resolveId:id=>id==='natural-aggregates'?'\0app':id==='@tauri-apps/api/core'?'\0ipc':undefined,
  load(id){
    if(id==='\0app')return ['agent','dataExact'].map(name=>'export * from '+JSON.stringify(join(root,'apps/desktop/src/chat',name+'.ts'))).join('\n')
    if(id==='\0ipc')return 'export class Channel{}; export const invoke=(cmd,args)=>globalThis.naturalIPC(cmd,args)'
  }}]})
const {output}=await bundle.generate({format:'es'});await bundle.close()
const {execute,exactPlan}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=natural-aggregate.mjs').toString('base64'))

const observedFilter='How many bytes belong to Core subsystem modules collectively? Return just the calculated value.'
const observedGroup='For each subsystem, what combined byte total do its modules use? Show only the grouped totals.'
const columns=[{name:'Module',type:'VARCHAR'},{name:'Subsystem',type:'VARCHAR'},{name:'Bytes',type:'BIGINT'},{name:'Lines',type:'BIGINT'}]
const catalog={version:'version',total:1,skipped:0,partial:false,tables:[{id:'t0',name:'modules.csv',kind:'table',columns,columnCount:columns.length,warnings:[]}]}
test('natural aggregate grammar binds measure, category, grouping and the complete authored request',()=>{
  const plan=exactPlan(observedFilter,catalog,'en')
  assert.equal(plan.request,observedFilter)
  assert.equal(plan.decisions[0].sql,`SELECT count(*) AS v1, sum("Bytes") AS v2 FROM t0 WHERE "Subsystem" = 'Core'`)
  const grouped=exactPlan(observedGroup,catalog,'en')
  assert.equal(grouped.request,observedGroup)
  assert.equal(grouped.decisions[0].sql,`SELECT "Subsystem" AS v1, count(*) AS v2, sum("Bytes") AS v3 FROM t0 GROUP BY "Subsystem" ORDER BY "Subsystem"`)
  assert.match(exactPlan('How many "Bytes" belong to "User Interface" Subsystem records collectively?',catalog,'en').decisions[0].sql,/WHERE "Subsystem" = 'User Interface'$/u)
  assert.match(exactPlan('For each Subsystem, what is the total of Lines?',catalog,'en').decisions[0].sql,/sum\("Lines"\).*GROUP BY "Subsystem"/u)
  for(const q of [
    'How many Bytes belong to Core Subsystem active modules collectively?',
    'How many Bytes belong to Core Subsystem widgets collectively?',
    'How many Bytes belong to Core Subsystem modules collectively and only 2025?',
    'How many Bytes belong to Core Subsystem modules collectively? Show only the grouped totals.',
    'How many Bytes belong to Core Subsystem modules collectively? Return an exported spreadsheet.',
    'How many Bytes belong to Module Subsystem records collectively?',
    'For each Subsystem, what combined byte total do its modules use except Core?',
    'For each Subsystem, what is the total of Bytes where Lines > 10?',
    'For each Unknown, what is the total of Bytes?',
    'For each Subsystem, what is the total of price?',
    'For each Subsystem, what combined byte total do its modules use? Return just the calculated value.'
  ])assert.equal(exactPlan(q,catalog,'en'),undefined,q)
  const altered=change=>{const c=structuredClone(catalog);change(c);return c}
  for(const c of [altered(c=>c.partial=true),altered(c=>c.skipped=1),altered(c=>c.total=2),
    altered(c=>{c.tables[0].columns.push({name:'Byte',type:'BIGINT'});c.tables[0].columnCount++}),
    altered(c=>c.tables[0].name='inventory.csv'),
    altered(c=>c.tables[0].columns[2].type='DOUBLE'),altered(c=>c.tables[0].columns[0].name='Item')])
    assert.equal(exactPlan(observedGroup,c,'en'),undefined,JSON.stringify(c))
})

test('ordinary natural totals run fresh exact native calculations without an installed language model',{skip:!native,timeout:30000},async t=>{
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'souldex-natural-'))),corpus=join(dir,'files'),work=join(dir,'scratch')
  mkdirSync(corpus);mkdirSync(work)
  const names=['data_worker.py','data_readers.py','data_investigation.py','data_sql.py','data_program.py']
  const subsystems=['Core','Core','core','User Interface','User Interface']
  const sourceRows=names.map((name,i)=>{
    const data=readFileSync(join(root,'apps/desktop/scripts',name))
    return [name,subsystems[i],data.length,data.toString('utf8').split('\n').length]
  })
  writeFileSync(join(corpus,'modules.csv'),'Module,Subsystem,Bytes,Lines\n'+sourceRows.map(row=>row.join(',')).join('\n')+'\n')
  const broker=spawn(native,['--ignored','--exact','studio::data::tests::local_collection_session','--nocapture','--test-threads=1'],{
    env:{...process.env,SOULDEX_LOCAL_ONLY:'1',SOULDEX_TEST_DOCUMENT_DIR:corpus,SOULDEX_TEST_DOCUMENT_WORK:work},stdio:['pipe','pipe','inherit']})
  const closed=once(broker,'close'),frames=createInterface({input:broker.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
  async function receive(){for(;;){const {done,value}=await frames.next();assert.ok(!done);const raw=value.match(/SD_RESULT=(.*)/)?.[1];if(raw)return JSON.parse(raw)}}
  async function request(m){broker.stdin.write(JSON.stringify(m)+'\n');const frame=await receive();if(frame.error)throw Error(frame.error);return frame.answer}
  t.after(async()=>{delete globalThis.naturalIPC;broker.stdin.end();const [status]=await closed;assert.equal(status,0);rmSync(dir,{recursive:true,force:true})})
  const {owner,grant}=await receive(),contacts=[]
  globalThis.naturalIPC=async(cmd,{message:m})=>{
    if(cmd==='studio'&&m.op==='capabilities')return {version:'1',tools:{data:true,soul:true}}
    if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
    if(cmd==='infer'&&m.op==='models')return {models:[]}
    assert.equal(cmd,'data','the exact compiler needs no model proposal or generation')
    assert.equal(m.owner,owner);assert.deepEqual(m.sources,[grant.id]);assert.deepEqual(m.versions,[grant.version])
    const r=await request(m);contacts.push({op:m.op,cached:r.cached});return r
  }
  const empty=()=>({id:owner,title:'Module totals',policy:'auto',datasets:[grant],versions:[],messages:[]})
  const ask=async(c,question)=>{
    const user={id:uid(),role:'user',content:question,localOnly:true,datasets:[{...grant}]}
    c={...c,messages:[...c.messages,user]}
    const answer={id:uid(),role:'assistant',state:'done'}
    const count=contacts.length
    Object.assign(answer,await execute(c,'en',{installed:[],signal:new AbortController().signal,phase(){},delta(){},evidence:d=>Object.assign(answer,d)}))
    assert.ok(answer.data?.complete,answer.content);assert.ok(answer.objective?.phase==='complete')
    assert.equal(answer.inputTokens+answer.outputTokens,0);assert.equal(answer.data.investigation.compiled,true)
    assert.equal(answer.data.verification.operations,1)
    assert.equal(answer.data.counts[0].rows,String(sourceRows.length))
    assert.deepEqual(contacts.slice(count).filter(c=>c.op==='query'),[{op:'query',cached:false}])
    c.messages.push(answer);return {c,answer}
  }
  const checkScalar=(d,category,field)=>{
    const rows=sourceRows.filter(row=>row[1]===category)
    assert.deepEqual(d.rows[0],[String(rows.length),String(rows.reduce((n,row)=>n+row[field],0))])
  }
  const checkGroups=(d,field)=>{
    const groups=new Map()
    for(const row of sourceRows){const prior=groups.get(row[1])??[0,0];groups.set(row[1],[prior[0]+1,prior[1]+row[field]])}
    assert.deepEqual(new Map(d.rows.map(row=>[row[0],row.slice(1).map(Number)])),groups)
  }
  const first=await ask(empty(),observedFilter);checkScalar(first.answer.data,'Core',2)
  const next=await ask(first.c,'where Subsystem is core');checkScalar(next.answer.data,'core',2)
  const quoted=await ask(empty(),'How many "Bytes" belong to "User Interface" Subsystem records collectively?');checkScalar(quoted.answer.data,'User Interface',2)
  const grouped=await ask(empty(),observedGroup);checkGroups(grouped.answer.data,2)
  const lines=await ask(empty(),'For each Subsystem, what is the total of Lines?');checkGroups(lines.answer.data,3)
  t.diagnostic(JSON.stringify({freshQueries:contacts.filter(c=>c.op==='query'&&c.cached===false).length,sourceRows:sourceRows.length,modelCalls:0}))
})
