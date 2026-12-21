import assert from 'node:assert/strict'
import {test} from 'node:test'
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync,appendFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {createHash} from 'node:crypto'
import {rolldown} from 'rolldown'

const root=fileURLToPath(new URL('../../../',import.meta.url)),source=join(root,'apps/desktop/src/chat')
const native=process.env.SOULDEX_DATA_TEST_BINARY
const uid=()=>crypto.randomUUID().replaceAll('-',''),sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const question='Discover foreign-key relationships between the two selected tables across all rows'
async function runtime(){
  const bundle=await rolldown({input:'fk_pool',platform:'node',plugins:[{
    name:'exact-fk-pool-qa',resolveId:id=>id==='fk_pool'?'\0app':id==='@tauri-apps/api/core'?'\0ipc':undefined,
    load(id){
      if(id==='\0app')return ['agent','dataKeyDiscovery','journal'].map(name=>'export * from '+JSON.stringify(join(source,name+'.ts'))).join('\n')
      if(id==='\0ipc')return 'export class Channel{}; export const invoke=(cmd,args)=>globalThis.fkPoolIPC(cmd,args)'
    }
  }]})
  const {output}=await bundle.generate({format:'es'});await bundle.close()
  return import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64')+'#'+uid())
}
const current=await runtime()
function table(name,columns,rows,types=columns.map(()=> 'text')){return {name,columns,rows,types}}
const cols=(prefix,n=8)=>Array.from({length:n},(_,i)=>prefix+i)
const field=v=>v===null?'':/[",\r\n]|^ | $/u.test(v)?'"'+v.replaceAll('"','""')+'"':v
const csv=t=>t.columns.map(field).join(',')+'\n'+t.rows.map(r=>r.map(field).join(',')).join('\n')+'\n'
function fixture(kind){
  if(kind==='aliases')return [table('Left.csv',cols('L'),[Array(8).fill('one'),Array(8).fill('two')]),table('Right.csv',cols('R'),[Array(8).fill('one'),Array(8).fill('two')])]
  if(kind==='near-alias')return [table('Left.csv',cols('L'),[Array(8).fill('one'),cols('value')]),table('Right.csv',cols('R'),[Array(8).fill('one'),cols('value').reverse()])]
  if(kind==='multiplicity')return [table('Left.csv',cols('L',3),[['A','A','A'],['A','B','A'],['B','B','B']]),table('Right.csv',cols('R',3),[['A','A','A'],['C','D','E']])]
  if(kind==='typed'){
    const types=['text','text','text','decimal','decimal','decimal','text','text']
    return [table('Left.csv',cols('Left'),[
      ['א','a','A','9007199254740993.25','1.000','-4.25',null,'dup'],
      ['א ','b','a','9007199254740994.25','-1.50','0.125','full','dup'],
      ['é','c','é','9007199254740995.25','3.00','1.250',' ','x']],types),
    table('Right.csv',cols('Right'),[
      ['א','a','a','9007199254740993.250','1.00','-4.250','x','p'],
      ['א ','c','A','9007199254740995.25','-1.500','0.1250','y','p'],
      ['é','b','é','9007199254740994.25','3.0','2.50','z','p']],types)]
  }
  if(kind==='currency')return [table('Left.csv',['Ref','Currency','Code'],[['A','USD','L'],['B','EUR','M']]),table('Right.csv',['Key','CCY','Name'],[['B','USD','M'],['A','EUR','N']])]
  if(kind==='none')return [table('Left.csv',['Ref','Other'],[['A','Q'],['A','Q']]),table('Right.csv',['Key','Name'],[['A','X'],['A','X']])]
  if(kind==='empty')return [table('Left.csv',['Ref','Other'],[]),table('Right.csv',['Key','Name'],[['A','X'],['B','Y']])]
  throw Error('unknown fixture')
}
function canonical(value,type){
  if(value===null||type==='text'&&!value.trim())return null
  if(type==='text')return value
  const m=/^(-?)(\d+)(?:\.(\d+))?$/u.exec(value);assert.ok(m,value)
  return String((m[1]? -1n:1n)*(BigInt(m[2])*1000000000000n+BigInt((m[3]??'').padEnd(12,'0'))))
}
// Independent explicit typed current maps and all complete directional counts.
function reference(proof,fixtures){
  const tables=proof.tables.map(t=>fixtures.find(f=>f.name===t.name))
  assert.ok(tables.every(Boolean));assert.equal(new Set(tables).size,2)
  const populations=tables.map(t=>String(t.rows.length))
  const maps=tables.map((t,side)=>{
    const observed=proof.tables[side]
    assert.equal(observed.rows,populations[side]);assert.equal(observed.columns,t.columns.length)
    assert.deepEqual(observed.fields.map(f=>f.key),t.columns)
    return t.columns.map((_,i)=>{
      const type=t.types[i],counts=new Map()
      assert.equal(observed.fields[i].type,type==='text'?'VARCHAR':'DECIMAL(38,12)')
      for(const row of t.rows){const value=canonical(row[i],type);if(value!==null)counts.set(value,(counts.get(value)??0)+1)}
      const present=[...counts.values()].reduce((a,b)=>a+b,0)
      assert.equal(observed.fields[i].present,String(present));assert.equal(observed.fields[i].distinct,String(counts.size))
      return {counts,present,type}
    })
  })
  const checks=[]
  for(const side of [0,1])for(const [i,child] of maps[side].entries()){
    if(!child.present||String(child.present)!==populations[side]||child.counts.size>Number(populations[1-side]))continue
    for(const [j,parent] of maps[1-side].entries()){
      if(child.type!==parent.type||String(parent.present)!==populations[1-side]||parent.counts.size!==parent.present||!parent.present)continue
      let matched=0
      for(const [key,n] of child.counts)if(parent.counts.has(key))matched+=n
      checks.push([side,i,j,String(matched)])
    }
  }
  return checks
}

async function run(api,tables,options={}){
  const base=realpathSync(mkdtempSync(join(tmpdir(),'souldex-fk-pool-'))),corpus=join(base,'files'),work=join(base,'scratch')
  mkdirSync(corpus,{mode:0o700});mkdirSync(work,{mode:0o700})
  const inputDigests={}
  for(const t of tables){const bytes=csv(t);writeFileSync(join(corpus,t.name),bytes,{mode:0o600});inputDigests[t.name]=sha(bytes)}
  const env={...process.env,SOULDEX_LOCAL_ONLY:'1',SOULDEX_TEST_DOCUMENT_DIR:corpus,SOULDEX_TEST_DOCUMENT_WORK:work}
  for(const key of ['SOULDEX_TEST_DOCUMENT_SESSION','SOULDEX_TEST_DOCUMENT_SESSION_MODE','SOULDEX_TEST_DOCUMENT_SESSION_HOME',
    'SOULDEX_TEST_OPERAND_JOURNAL','SOULDEX_TEST_MIXED_INVESTIGATION'])delete env[key]
  if(options.revokeAfter){
    const session=join(work,'.souldex-qa-collection-'+uid());mkdirSync(session,{mode:0o700})
    writeFileSync(join(session,'QA_COLLECTION_SESSION'),'souldex-qa-collection-session-v1\n',{mode:0o600,flag:'wx'})
    Object.assign(env,{SOULDEX_TEST_DOCUMENT_SESSION:session,SOULDEX_TEST_DOCUMENT_SESSION_MODE:'create',SOULDEX_TEST_MIXED_INVESTIGATION:'1'})
  }
  const broker=spawn(native,['--ignored','--exact','studio::data::tests::local_collection_session','--nocapture','--test-threads=1'],{env,stdio:['pipe','pipe','inherit']})
  const closed=once(broker,'close'),frames=createInterface({input:broker.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
  async function receive(){
    for(;;){const {done,value}=await frames.next();assert.ok(!done,'native broker stopped');const raw=value.match(/SD_RESULT=(.*)/)?.[1];if(raw)return JSON.parse(raw)}
  }
  try{
    const {owner,grant}=await receive(),calls=[],phases=[]
    const request=async m=>{broker.stdin.write(JSON.stringify(m)+'\n');return receive()}
    let packed=0
    const start=performance.now(),cpu=process.cpuUsage(),rss=process.memoryUsage().rss
    globalThis.fkPoolIPC=async(cmd,{message:m})=>{
      if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
      if(cmd==='studio'&&m.op==='capabilities')return {version:'1',tools:{data:true,soul:true}}
      if(cmd==='infer'&&m.op==='models')return {models:[]}
      assert.equal(cmd,'data','no model, SOUL or external operation');assert.equal(m.owner,owner)
      assert.deepEqual(m.sources,[grant.id]);assert.deepEqual(m.versions,[grant.version])
      // These are the dedicated C36 v2 proof tests. The normal v3 route
      // is exercised by data-foreign-key-current-program.test.mjs.
      if(m.op==='query'&&m.plan?.program?.startsWith('def update(state, rows):')&&m.plan.sql?.startsWith('SELECT 0 AS source_side,')){
        calls.push({op:m.op,sql:m.plan.sql,error:'data_sql_function',transportInjected:true,programCapabilityBypass:true})
        throw Error('data_sql_function')
      }
      const isPool=m.op==='query'&&m.plan?.sql.startsWith('WITH pooled_domain AS MATERIALIZED')
      if(isPool){packed++
        if(options.refusal?.at===packed){calls.push({op:m.op,sql:m.plan.sql,error:options.refusal.code,transportInjected:true});throw Error(options.refusal.code)}
      }
      const before=performance.now(),frame=await request(m),d=frame.answer
      calls.push({op:m.op,sql:m.plan?.sql,error:frame.error??null,nativeMs:frame.nativeMs??null,ms:performance.now()-before,atMs:before-start,receipt:d??null})
      if(frame.error)throw Error(frame.error)
      if(isPool){
        if(options.tamper&&packed===1){const altered=structuredClone(d);altered.rows[0][0]='0';return altered}
        if(options.changeAfter===packed)appendFileSync(join(corpus,tables[0].name),tables[0].rows[0].map(field).join(',')+'\n')
        if(options.revokeAfter===packed){const frame=await request({owner,sources:[grant.id],versions:[grant.version],op:'revoke'});assert.equal(frame.answer?.ok,true);calls.push({op:'revoke',receipt:frame.answer})}
      }
      return d
    }
    const c={id:owner,title:'Complete typed foreign-key proof',policy:'auto',datasets:[grant],versions:[],
      messages:[{id:uid(),role:'user',content:question,localOnly:true,datasets:[{...grant}]}]}
    const answer=await api.execute(c,'en',{installed:[],signal:new AbortController().signal,phase(value){phases.push({value,ms:performance.now()-start})},delta(){}})
    const timing={wallMs:performance.now()-start,rendererCPUUs:process.cpuUsage(cpu),rssBefore:rss,rssAfter:process.memoryUsage().rss}
    assert.equal(answer.inputTokens+answer.outputTokens,0)
    const result={answer,calls:calls.slice(),phases:phases.slice(),grant,inputDigests,timing}
    if(options.followUp){
      const saved=api.expand(JSON.parse(JSON.stringify(api.compact({...c,updated:Date.now(),messages:[...c.messages,
        {id:uid(),role:'assistant',state:'done',...answer}]}))))
      assert.equal(saved.messages[1].data.verification.foreignKey.version,2)
      const next={...saved,messages:[...saved.messages,{id:uid(),role:'user',content:options.followUp,localOnly:true,datasets:[{...grant}]}]}
      const before=performance.now(),nextAnswer=await api.execute(next,'en',{installed:[],signal:new AbortController().signal,phase(){},delta(){}})
      assert.equal(nextAnswer.inputTokens+nextAnswer.outputTokens,0)
      result.followUp={answer:nextAnswer,calls:calls.slice(result.calls.length),wallMs:performance.now()-before,acquiredTurn:c.messages[0].id}
    }
    return result
  }finally{broker.stdin.end();const [status]=await closed;rmSync(base,{recursive:true,force:true});assert.equal(status,0)}
}
const queries=turn=>turn.calls.filter(c=>c.op==='query'&&!c.programCapabilityBypass)
const programBypasses=turn=>turn.calls.filter(c=>c.programCapabilityBypass)
const pooled=turn=>queries(turn).filter(c=>c.sql?.startsWith('WITH pooled_domain AS MATERIALIZED'))
const direct=turn=>queries(turn).filter(c=>c.sql?.includes(' LEFT JOIN '))
function grade(api,turn,tables){
  const verified=api.verifiedForeignKeys(turn.answer.data);assert.ok(verified,turn.answer.content)
  const proof=turn.answer.data.verification.foreignKey,expected=reference(proof,tables)
  assert.deepEqual(proof.checked,expected);assert.equal(verified.candidates,expected.length)
  assert.equal(verified.matches.length,expected.filter(([s,,,n])=>n===proof.tables[s].rows).length)
  assert.ok(queries(turn).filter(q=>!q.error).every(q=>q.receipt.complete&&!q.receipt.cached&&!q.receipt.limited&&!q.receipt.approximate))
  return {verified,proof}
}
function restored(turn){
  const chat={id:uid(),title:'Restored exact proof',updated:1,versions:[],messages:[
    {id:uid(),role:'user',content:question},{id:uid(),role:'assistant',state:'done',...turn.answer}]}
  return current.expand(JSON.parse(JSON.stringify(current.compact(chat)))).messages[1].data
}

test('current pooled proof checks every direction, all alias and near-alias counts, and refuses forged retained evidence',
  {skip:!native,timeout:120000},async()=>{
    for(const kind of ['aliases','near-alias']){
      const tables=fixture(kind),turn=await run(current,tables),{proof,verified}=grade(current,turn,tables)
      assert.equal(proof.version,2);assert.equal(proof.pooled,9);assert.equal(proof.checked.length,128)
      assert.equal(verified.matches.length,kind==='aliases'?128:16)
      assert.equal(pooled(turn).length,9);assert.equal(direct(turn).length,0);assert.equal(queries(turn).length,11)
      assert.equal(programBypasses(turn).length,1)
      const saved=restored(turn);assert.deepEqual(current.verifiedForeignKeys(saved),verified)
      for(const change of [
        d=>{d.verification.foreignKey.checked[0][3]='9999'},
        d=>{d.verification.foreignKey.checked[0][3]='0'},
        d=>{d.verification.foreignKey.checked.splice(0,1)},
        d=>{d.verification.foreignKey.pooled--},
        d=>{d.verification.foreignKey.version=1},
        d=>{d.investigation.steps[2].rows[0][0]='0'},
        d=>{d.investigation.steps[2].sql='SELECT 1'},
        d=>{d.investigation.steps[2].operationKey='unverified'},
        d=>{d.plan.sql='SELECT 1'}
      ]){const forged=structuredClone(saved);change(forged);assert.equal(current.verifiedForeignKeys(forged),undefined)}
    }
  })

test('pool verifies unequal multiplicity, typed exact Unicode/decimal and legacy currency/no-candidate controls',
  {skip:!native,timeout:120000},async()=>{
    for(const kind of ['multiplicity','typed','currency','none']){
      const tables=fixture(kind),turn=await run(current,tables),{proof,verified}=grade(current,turn,tables)
      assert.equal(programBypasses(turn).length,kind==='multiplicity'?1:0)
      if(kind==='multiplicity'){
        assert.equal(proof.version,2);assert.equal(proof.pooled,1);assert.equal(proof.checked.length,9)
        assert.deepEqual(proof.checked.map(c=>c[3]),['2','2','2','1','1','1','2','2','2']);assert.equal(verified.matches.length,0)
      }else if(kind==='typed'){
        assert.equal(proof.version,2);assert.ok(pooled(turn).length>0);assert.ok(proof.checked.some(c=>c[3]==='1'||c[3]==='2'))
        assert.ok(proof.tables.every(t=>t.fields.some(f=>f.type==='DECIMAL(38,12)')))
      }else{
        assert.equal(proof.version,1);assert.equal(pooled(turn).length,0)
        if(kind==='none')assert.equal(proof.checked.length,0)
      }
    }
    const empty=await run(current,fixture('empty'))
    assert.equal(pooled(empty).length,0);assert.equal(programBypasses(empty).length,0)
    if(empty.answer.data)assert.equal(current.verifiedForeignKeys(empty.answer.data)?.matches.length,0)
  })

test('capability fallback retains all exact candidates and failed source/permission/receipt publishes no proof',
  {skip:!native,timeout:120000},async()=>{
    const tables=fixture('near-alias')
    for(const at of [1,2]){
      const turn=await run(current,tables,{refusal:{at,code:at===1?'data_sql_complex':'data_sql_function'}}),{proof}=grade(current,turn,tables)
      assert.equal(programBypasses(turn).length,1)
      assert.equal(proof.version,at===1?1:2)
      if(at===2)assert.equal(proof.pooled,1)
      assert.ok(direct(turn).length>0);assert.equal(pooled(turn).length,at)
      assert.ok(pooled(turn).at(-1).transportInjected)
      assert.deepEqual(current.verifiedForeignKeys(restored(turn)),current.verifiedForeignKeys(turn.answer.data))
    }
    for(const options of [{refusal:{at:1,code:'data_types'}},{tamper:true},{changeAfter:1},{revokeAfter:1}]){
      const turn=await run(current,tables,options)
      assert.equal(programBypasses(turn).length,1)
      assert.equal(turn.answer.data?.verification?.foreignKey,undefined,turn.answer.content)
      assert.ok(pooled(turn).length>=1&&pooled(turn).length<=2)
      assert.equal(pooled(turn).filter(q=>!q.error).length,options.refusal?0:1);assert.equal(direct(turn).length,0)
      if(options.changeAfter)assert.ok(turn.calls.some(c=>c.error==='data_changed'))
      if(options.revokeAfter)assert.ok(turn.calls.some(c=>c.op==='revoke'&&c.receipt.ok))
    }
  })

test('a restored pooled foreign-key proof authorizes only the independently rechecked grouped finance direction on the actual broker',
  {skip:!native,timeout:120000},async()=>{
    // Explicit nonstandard currency labels avoid the native generic currency
    // aggregate guard. Grouped finance still verifies every currency value.
    const types=['text','text','text','decimal','text']
    const tables=[table('Payments.csv',['InvoiceRef','ReceiptId','Code','PaidMinor','ISOChild'],[
      ['I1','TX1','alpha','7','USD'],['I1','TX2','beta','4','USD'],['I2','TX3','gamma','20','USD']],types),
    table('Invoices.csv',['InvoiceId','OtherId','Name','ExpectedMinor','ISOParent'],[
      ['I1','TX1','alpha','10','USD'],['I2','TX2','gamma','20','USD'],['I3','TX3','zeta','0','USD']],types)]
    const followUp='Reconcile child "Payments.csv" key "InvoiceRef" amount "PaidMinor" currency field "ISOChild" with parent "Invoices.csv" key "InvoiceId" expected amount "ExpectedMinor" currency field "ISOParent" using the discovered foreign key in USD minor units across all rows'
    const turn=await run(current,tables,{followUp}),{proof,verified}=grade(current,turn,tables)
    assert.equal(proof.version,2)
    assert.equal(programBypasses(turn).length,0)
    assert.ok(verified.matches.some(m=>m.childField.key==='InvoiceRef'&&m.parentField.key==='InvoiceId'))
    const next=turn.followUp,reconciliation=current.verifiedForeignReconciliation(next.answer.data)
    assert.ok(reconciliation,next.answer.content)
    assert.equal(reconciliation.proof.acquiredTurn,next.acquiredTurn)
    assert.equal(reconciliation.proof.version,2)
    assert.deepEqual({actual:reconciliation.actual,expected:reconciliation.expected,difference:reconciliation.difference,
      absolute:reconciliation.absolute,childExcess:reconciliation.childExcess,parentExcess:reconciliation.parentExcess,
      used:reconciliation.used,unused:reconciliation.unused,equal:reconciliation.equal,different:reconciliation.different,
      unusedExpected:reconciliation.unusedExpected,detail:reconciliation.detail},
    {actual:'31',expected:'30',difference:'1',absolute:'1',childExcess:'1',parentExcess:'0',used:'2',unused:'1',equal:'2',different:'1',
      unusedExpected:'0',detail:[['I1','2','11','10','1'],['I3','0','0','0','0']]})
    const q=next.calls.filter(c=>c.op==='query')
    assert.equal(q.length,3)
    assert.deepEqual(q[1].receipt.rows,[['3','3']])
    assert.equal(q[1].receipt.cached,false)
    assert.match(q[2].sql,/^WITH joined_money AS MATERIALIZED /u)

  })
