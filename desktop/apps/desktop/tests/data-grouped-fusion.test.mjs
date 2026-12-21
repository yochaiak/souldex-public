import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync,appendFileSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {rolldown} from 'rolldown'

const root=fileURLToPath(new URL('../../../',import.meta.url)),native=process.env.SOULDEX_DATA_TEST_BINARY
const source=join(root,'apps/desktop/src/chat')
const uid=()=>crypto.randomUUID().replaceAll('-','')

async function runtime(){
  const bundle=await rolldown({input:'grouped_fusion',platform:'node',plugins:[{
    name:'grouped-fusion-qa',resolveId:id=>id==='grouped_fusion'?'\0app':id==='@tauri-apps/api/core'?'\0ipc':undefined,
    load(id){
      if(id==='\0app')return ['agent','dataKeyDiscovery'].map(name=>'export * from '+JSON.stringify(join(source,name+'.ts'))).join('\n')
      if(id==='\0ipc')return 'export class Channel{}; export const invoke=(cmd,args)=>globalThis.groupedFusionIPC(cmd,args)'
    }
  }]})
  const {output}=await bundle.generate({format:'es'});await bundle.close()
  return import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64')+'#'+uid())
}
const current=await runtime()
const discover='Discover foreign-key relationships between the two selected tables across all rows'
const reconcile='Reconcile child "Payments.csv" key "InvoiceRef" amount "PaidMinor" currency field "Currency" with parent "Invoices.csv" key "InvoiceId" expected amount "ExpectedMinor" currency field "CCY" using the discovered foreign key in USD minor units across all rows'

function fixture(noDetail=false){
  const parents=Array.from({length:noDetail?3:45},(_,i)=>({key:'INV-'+String(i).padStart(3,'0'),
    expected:i===0?9007199254740993n:i%5===0?0n:BigInt(20+i)*(i%3===0?-1n:1n)}))
  const children=parents.flatMap((p,i)=>{
    if(!noDetail&&i>0&&i%5===0)return []
    const target=p.expected+(noDetail?0n:BigInt(i%2?3:-4))
    return [{key:p.key,amount:target+7n},{key:p.key,amount:-7n}]
  })
  const files={'Invoices.csv':'InvoiceId,ExpectedMinor,CCY\n'+parents.map(p=>[p.key,p.expected,'USD'].join(',')).join('\n')+'\n',
               'Payments.csv':'InvoiceRef,ReceiptId,PaidMinor,Currency\n'+children.map((p,i)=>[p.key,'TX-'+i,p.amount,'USD'].join(',')).join('\n')+'\n'}
  const totals={joined:BigInt(parents.length),childRows:BigInt(children.length),used:0n,unused:0n,actual:0n,expected:0n,unusedExpected:0n,
    difference:0n,equal:0n,different:0n,absolute:0n,childExcess:0n,parentExcess:0n,detailCount:0n}
  const detail=[]
  for(const p of parents){
    const rows=children.filter(c=>c.key===p.key),actual=rows.reduce((a,c)=>a+c.amount,0n),delta=actual-p.expected
    totals.actual+=actual;totals.expected+=p.expected;totals.difference+=delta
    if(rows.length)totals.used++;else{totals.unused++;totals.unusedExpected+=p.expected}
    if(delta===0n)totals.equal++;else totals.different++
    if(delta>0n)totals.childExcess+=delta;else totals.parentExcess-=delta
    totals.absolute+=delta>=0n?delta:-delta
    if(delta!==0n||!rows.length)detail.push([p.key,String(rows.length),String(actual),String(p.expected),String(delta)])
  }
  totals.detailCount=BigInt(detail.length)
  return {files,reference:{...Object.fromEntries(Object.entries(totals).map(([k,v])=>[k,String(v)])),detail:detail.sort((a,b)=>Buffer.compare(Buffer.from(a[0]),Buffer.from(b[0]))).slice(0,32)}}
}

async function run(api,files,options={}){
  const base=realpathSync(mkdtempSync(join(tmpdir(),'souldex-grouped-fusion-'))),corpus=join(base,'files'),work=join(base,'scratch')
  mkdirSync(corpus,{mode:0o700});mkdirSync(work,{mode:0o700})
  for(const [name,content] of Object.entries(files))writeFileSync(join(corpus,name),content,{mode:0o600})
  const env={...process.env,SOULDEX_LOCAL_ONLY:'1',SOULDEX_TEST_DOCUMENT_DIR:corpus,SOULDEX_TEST_DOCUMENT_WORK:work}
  for(const key of ['SOULDEX_TEST_DOCUMENT_SESSION','SOULDEX_TEST_DOCUMENT_SESSION_MODE','SOULDEX_TEST_DOCUMENT_SESSION_HOME',
      'SOULDEX_TEST_OPERAND_JOURNAL','SOULDEX_TEST_MIXED_INVESTIGATION'])delete env[key]
  const broker=spawn(native,['--ignored','--exact','studio::data::tests::local_collection_session','--nocapture','--test-threads=1'],{env,stdio:['pipe','pipe','inherit']})
  const closed=once(broker,'close'),frames=createInterface({input:broker.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
  async function receive(){
    for(;;){
      const {done,value}=await frames.next();assert.ok(!done,'native broker stopped')
      const raw=value.match(/SD_RESULT=(.*)/)?.[1];if(raw)return JSON.parse(raw)
    }
  }
  try{
    const {owner,grant}=await receive(),calls=[]
    const request=async m=>{broker.stdin.write(JSON.stringify(m)+'\n');return receive()}
    globalThis.groupedFusionIPC=async(cmd,{message:m})=>{
      if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
      if(cmd==='studio'&&m.op==='capabilities')return {version:'1',tools:{data:true,soul:true}}
      if(cmd==='infer'&&m.op==='models')return {models:[]}
      assert.equal(cmd,'data','no model or external operation')
      assert.equal(m.owner,owner);assert.deepEqual(m.sources,[grant.id]);assert.deepEqual(m.versions,[grant.version])
      const fused=m.op==='query'&&m.plan?.sql.startsWith('WITH joined_money AS MATERIALIZED')
      if(fused&&options.capabilityRefusal){
        calls.push({op:'query',sql:m.plan.sql,error:options.capabilityRefusal,nativeMs:0,ms:0})
        throw Error(options.capabilityRefusal)
      }
      const started=performance.now(),frame=await request(m),d=frame.answer
      calls.push({op:m.op,sql:m.plan?.sql,error:frame.error,nativeMs:frame.nativeMs,ms:performance.now()-started,cached:d?.cached,rows:d?.rows})
      if(frame.error)throw Error(frame.error)
      if(fused&&options.changedAfterFusion)appendFileSync(join(corpus,'Payments.csv'),'INV-002,TX-new,1,USD\n')
      return d
    }
    let c={id:owner,title:'Verified grouped source',policy:'auto',datasets:[grant],versions:[],messages:[]}
    const turns=[]
    for(let i=0;i<2;i++){
      const match=i===1?api.verifiedForeignKeys(turns[0].answer.data)?.matches.find(m=>m.childField.key==='InvoiceRef'&&m.parentField.key==='InvoiceId'):undefined
      if(i===1)assert.ok(match,turns[0].answer.content)
      const content=i===0?discover:reconcile.replace('"Payments.csv"',JSON.stringify(match.child.name)).replace('"Invoices.csv"',JSON.stringify(match.parent.name))
      const before=calls.length,start=performance.now()
      c={...c,messages:[...c.messages,{id:uid(),role:'user',content,localOnly:true,datasets:[{...grant}]}]}
      const answer={id:uid(),role:'assistant',state:'done',...await api.execute(c,'en',{installed:[],signal:new AbortController().signal,phase(){},delta(){}})}
      assert.equal(answer.inputTokens+answer.outputTokens,0)
      turns.push({answer,calls:calls.slice(before),wallMs:performance.now()-start})
      c=JSON.parse(JSON.stringify({...c,messages:[...c.messages,answer]}))
    }
    assert.ok(api.verifiedForeignKeys(turns[0].answer.data),turns[0].answer.content)
    return turns[1]
  }finally{
    broker.stdin.end();const [status]=await closed;rmSync(base,{recursive:true,force:true})
    assert.equal(status,0)
  }
}

const queries=turn=>turn.calls.filter(c=>c.op==='query')
const figures=(api,turn)=>{
  const verified=api.verifiedForeignReconciliation(turn.answer.data)
  assert.ok(verified,turn.answer.content)
  const {proof,...amounts}=verified;return {proof,amounts}
}

test('fused grouped reconciliation checks complete exact summary and ordered bounded witnesses; rejects forged receipts',
  {skip:!native,timeout:120000},async()=>{
    const f=fixture(),turn=await run(current,f.files),v=figures(current,turn)
    assert.equal(v.proof.version,2);assert.deepEqual(v.amounts,f.reference)
    const q=queries(turn);assert.equal(q.length,3);assert.equal(q[2].cached,false)
    assert.match(q[2].sql,/^WITH joined_money AS MATERIALIZED /u)
    assert.equal((q[2].sql.match(/ GROUP BY /gu)??[]).length,1)
    assert.equal(turn.answer.data.rows.length,33)
    assert.deepEqual(current.verifiedForeignReconciliation(JSON.parse(JSON.stringify(turn.answer.data))),current.verifiedForeignReconciliation(turn.answer.data))
    for(const mutate of [
      d=>{d.investigation.steps[2].rows[0][16]='unlicensed detail padding';d.rows=d.investigation.steps[2].rows},
      d=>{d.investigation.steps[2].rows[1][1]='1';d.rows=d.investigation.steps[2].rows},
      d=>{d.investigation.steps[2].rows[1][0]='0';d.rows=d.investigation.steps[2].rows},
      d=>{d.investigation.steps[2].rows[1][20]='999';d.rows=d.investigation.steps[2].rows},
      d=>{d.investigation.steps[2].rows.pop();d.rows=d.investigation.steps[2].rows;d.investigation.steps[2].total=d.total=d.matched='32'},
      d=>{d.investigation.steps[2].operationKey=d.investigation.steps[2].operationKey.replace('"summary_detail"','"summary"')},
      d=>{d.verification.foreignReconciliation.version=1}
    ]){const forged=structuredClone(turn.answer.data);mutate(forged);assert.equal(current.verifiedForeignReconciliation(forged),undefined)}
  })

test('grouped fusion preserves exact no-detail case, allows only declared split capability recovery, and withholds changed or unsafe source',
  {skip:!native,timeout:120000},async()=>{
    const zero=fixture(true),empty=await run(current,zero.files)
    assert.deepEqual(figures(current,empty).amounts,zero.reference);assert.equal(queries(empty).length,3)
    assert.equal(empty.answer.data.rows.length,1)
    const f=fixture(),fallback=await run(current,f.files,{capabilityRefusal:'data_sql_complex'})
    assert.deepEqual(figures(current,fallback).amounts,f.reference)
    assert.equal(figures(current,fallback).proof.version,2)
    assert.equal(queries(fallback).length,5);assert.equal(queries(fallback)[2].error,'data_sql_complex')
    assert.equal(fallback.answer.data.investigation.steps.length,4)
    const unsafe=await run(current,f.files,{capabilityRefusal:'data_types'})
    assert.equal(unsafe.answer.data,undefined);assert.equal(queries(unsafe).length,3)
    const changed=await run(current,f.files,{changedAfterFusion:true})
    assert.equal(changed.answer.data,undefined);assert.equal(queries(changed).length,3)
  })

function typedMoneyFixture(kind){
  const max=(1n<<127n)-1n
  const expected=kind==='source-overflow'?[0n,0n]:kind==='delta-overflow'?[-1n,1n]:[max-3n,0n]
  const amounts=kind==='source-overflow'?[max,1n,0n]:kind==='delta-overflow'?[max,0n,-max]:[max-2n,0n,1n]
  const parents=expected.map((v,i)=>['I'+(i+1),String(v)]),children=amounts.map((v,i)=>[i<2?'I1':'I2',String(v)])
  const directory=realpathSync(mkdtempSync(join(tmpdir(),'souldex-grouped-fusion-huge-'))),file=join(directory,'ledger.duckdb')
  try{
    execFileSync('/opt/homebrew/bin/python3.11',['-IBS','-c',`import json,sys
sys.path.append(sys.argv[1]);import duckdb
d=json.load(sys.stdin);db=duckdb.connect(sys.argv[2])
db.execute("CREATE TABLE obligations(InvoiceId VARCHAR, ExpectedMinor HUGEINT, CCY VARCHAR)")
db.execute("CREATE TABLE payments(InvoiceRef VARCHAR, PaidMinor HUGEINT, Currency VARCHAR)")
db.executemany("INSERT INTO obligations VALUES (?,CAST(? AS HUGEINT),'USD')",d['parents'])
db.executemany("INSERT INTO payments VALUES (?,CAST(? AS HUGEINT),'USD')",d['children'])
db.close()`,join(root,'.private/data-1'),file],{input:JSON.stringify({parents,children}),timeout:10000})
    return {'ledger.duckdb':readFileSync(file)}
  }finally{rmSync(directory,{recursive:true,force:true})}
}

test('fused native HUGEINT calculations retain exact boundary values and withhold both actual overflow classes',
  {skip:!native,timeout:120000},async()=>{
    const max=(1n<<127n)-1n
    for(const kind of ['safe','source-overflow','delta-overflow']){
      const turn=await run(current,typedMoneyFixture(kind)),q=queries(turn)
      if(kind==='safe'){
        const {proof,amounts}=figures(current,turn)
        assert.equal(proof.child.amountType,'HUGEINT');assert.equal(proof.parent.amountType,'HUGEINT')
        assert.equal(amounts.actual,String(max-1n));assert.equal(amounts.expected,String(max-3n))
        assert.equal(amounts.difference,'2');assert.equal(amounts.absolute,'2');assert.equal(amounts.childExcess,'2');assert.equal(amounts.parentExcess,'0')
        assert.equal(q.length,3);assert.deepEqual(amounts.detail,[['I1','2',String(max-2n),String(max-3n),'1'],['I2','1','1','0','1']])
      }else{
        assert.equal(turn.answer.data,undefined,turn.answer.content)
        assert.match(q.at(-1).error,/^data_(?:types|numeric|sql_type)$/u)
        if(kind==='source-overflow')assert.equal(q.length,1)
        else{
          assert.equal(q.length,3);assert.deepEqual(q[0].rows.map(r=>r[5]),['0','0'])
          assert.deepEqual(q[1].rows,[['3','3']]);assert.match(q[2].sql,/^WITH joined_money AS MATERIALIZED /u)
        }
      }
    }
  })
