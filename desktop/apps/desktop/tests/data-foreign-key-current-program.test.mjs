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
const sha=b=>createHash('sha256').update(b).digest('hex'),uid=()=>crypto.randomUUID().replaceAll('-','')
const question='Discover foreign-key relationships between the two selected tables across all rows'
async function runtime(){
  const bundle=await rolldown({input:'c37_fk',platform:'node',plugins:[{
    name:'c37-current-fk',resolveId:id=>id==='c37_fk'?'\0app':id==='@tauri-apps/api/core'?'\0ipc':undefined,
    load(id){
      if(id==='\0app')return ['agent','dataKeyDiscovery','journal'].map(name=>'export * from '+JSON.stringify(join(source,name+'.ts'))).join('\n')
      if(id==='\0ipc')return 'export class Channel{}; export const invoke=(cmd,args)=>globalThis.c37IPC(cmd,args)'
    }
  }]})
  const {output}=await bundle.generate({format:'es'});await bundle.close()
  return import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64')+'#'+uid())
}
const current=await runtime()
const cols=(prefix,n=8)=>Array.from({length:n},(_,i)=>prefix+i)
function table(name,columns,rows,types=columns.map(()=> 'text')){return {name,columns,rows,types}}
const csvField=value=>value===null?'':/[",\r\n]|^ | $/u.test(value)?'"'+value.replaceAll('"','""')+'"':value
const csv=t=>t.columns.map(csvField).join(',')+'\n'+t.rows.map(r=>r.map(csvField).join(',')).join('\n')+'\n'
function fixture(kind){
  if(kind==='aliases')return [table('Left.csv',cols('L'),[Array(8).fill('one'),Array(8).fill('two')]),table('Right.csv',cols('R'),[Array(8).fill('one'),Array(8).fill('two')])]
  if(kind==='near-alias')return [table('Left.csv',cols('L'),[Array(8).fill('one'),cols('value')]),table('Right.csv',cols('R'),[Array(8).fill('one'),cols('value').reverse()])]
  if(kind==='multiplicity')return [table('Left.csv',cols('L',3),[['A','A','A'],['A','B','A'],['B','B','B']]),table('Right.csv',cols('R',3),[['A','A','A'],['C','D','E']])]
  if(kind==='unicode')return [table('Left.csv',cols('L',5),[['א','a','dup',null,'K'],['א ','A','dup','full','L'],['é','é','x',' ','M']]),
    table('Right.csv',cols('R',5),[['א','A','dup','q','M'],['א ','a','x',' ','N'],['é','é','z',null,'K']])]
  if(kind==='numeric'){
    const fields=cols('L',4),types=fields.map(()=> 'decimal'),left=['9007199254740993.125','-1.5','2.00'],right=['9007199254740993.1250','2.0','-1.500']
    return [table('Left.csv',fields,left.map(x=>Array(4).fill(x)),types),table('Right.csv',cols('R',4),right.map(x=>Array(4).fill(x)),types)]
  }
  if(kind==='currency')return [table('Left.csv',['Ref','Currency','Alias'],[['A','USD','x'],['B','EUR','y']]),table('Right.csv',['Key','CCY','Code'],[['B','USD','y'],['A','EUR','x']])]
  if(kind==='distinct-cap')return [table('Left.csv',cols('L',4),Array.from({length:40},(_,i)=>Array(4).fill('v'+i))),table('Right.csv',cols('R',4),Array.from({length:40},(_,i)=>Array(4).fill('v'+(39-i))))]
  if(kind==='byte-cap')return [table('Left.csv',cols('L',3),[Array(3).fill('a'.repeat(17000)),Array(3).fill('z')]),table('Right.csv',cols('R',3),[Array(3).fill('a'.repeat(17000)),Array(3).fill('z')])]
  if(kind==='row-cap')return [table('Left.csv',cols('L',3),Array.from({length:2049},()=>['A','A','A'])),table('Right.csv',cols('R',3),[['A','A','A'],['B','C','D']])]
  if(kind==='none')return [table('Left.csv',['Ref'],[['A'],['A']]),table('Right.csv',['Key'],[['B'],['B']])]
  if(kind==='finance'){
    const types=['text','text','decimal','text']
    return [table('Payments.csv',['InvoiceRef','ReceiptId','PaidMinor','ISOChild'],[['I1','TX1','5','USD'],['I1','TX2','5','USD'],['I2','TX3','5','USD']],types),
      table('Invoices.csv',['InvoiceId','OtherId','ExpectedMinor','ISOParent'],[['I1','TX1','5','USD'],['I2','TX2','5','USD'],['I3','TX3','5','USD']],types)]
  }
  throw Error('unknown test fixture')
}
function canonical(value,type){
  if(value===null||type==='text'&&!value.trim())return null
  if(type==='text')return value
  const m=/^(-?)(\d+)(?:\.(\d+))?$/u.exec(value);assert.ok(m,value)
  return String((m[1]?-1n:1n)*(BigInt(m[2])*1000000000000n+BigInt((m[3]??'').padEnd(12,'0'))))
}
// Independent explicit complete current source distributions; no runtime plan
// or acquired procedure is used to calculate the expected result.
function reference(proof,fixtures){
  const ordered=proof.tables.map(t=>fixtures.find(f=>f.name===t.name));assert.ok(ordered.every(Boolean))
  const distributions=ordered.map((t,side)=>{
    const actual=proof.tables[side];assert.equal(actual.rows,String(t.rows.length));assert.deepEqual(actual.fields.map(f=>f.key),t.columns)
    return t.columns.map((_,i)=>{
      const counts=new Map(),type=t.types[i]
      assert.equal(actual.fields[i].type,type==='text'?'VARCHAR':'DECIMAL(38,12)')
      for(const row of t.rows){const value=canonical(row[i],type);if(value!==null)counts.set(value,(counts.get(value)??0)+1)}
      const present=[...counts.values()].reduce((a,b)=>a+b,0)
      assert.equal(actual.fields[i].present,String(present));assert.equal(actual.fields[i].distinct,String(counts.size))
      return {counts,present,type}
    })
  })
  const result=[]
  for(const side of [0,1])for(const [i,from] of distributions[side].entries()){
    if(!from.present||from.present!==ordered[side].rows.length||from.counts.size>ordered[1-side].rows.length)continue
    for(const [j,to] of distributions[1-side].entries()){
      if(from.type!==to.type||!to.present||to.present!==ordered[1-side].rows.length||to.counts.size!==to.present)continue
      let matched=0;for(const [key,n] of from.counts)if(to.counts.has(key))matched+=n
      result.push([side,i,j,String(matched)])
    }
  }
  return result
}
async function run(api,kind,options={}){
  const tables=fixture(kind),base=realpathSync(mkdtempSync(join(tmpdir(),'souldex-c37-fk-'))),corpus=join(base,'files'),work=join(base,'scratch')
  mkdirSync(corpus,{mode:0o700});mkdirSync(work,{mode:0o700})
  const inputs={}
  for(const t of tables){const bytes=csv(t);writeFileSync(join(corpus,t.name),bytes,{mode:0o600});inputs[t.name]=sha(bytes)}
  const env={...process.env,SOULDEX_LOCAL_ONLY:'1',SOULDEX_TEST_DOCUMENT_DIR:corpus,SOULDEX_TEST_DOCUMENT_WORK:work}
  for(const key of ['SOULDEX_TEST_DOCUMENT_SESSION','SOULDEX_TEST_DOCUMENT_SESSION_MODE','SOULDEX_TEST_DOCUMENT_SESSION_HOME','SOULDEX_TEST_OPERAND_JOURNAL','SOULDEX_TEST_MIXED_INVESTIGATION'])delete env[key]
  if(options.revoke){const session=join(work,'.souldex-qa-collection-'+uid());mkdirSync(session,{mode:0o700});writeFileSync(join(session,'QA_COLLECTION_SESSION'),'souldex-qa-collection-session-v1\n',{mode:0o600,flag:'wx'});Object.assign(env,{SOULDEX_TEST_DOCUMENT_SESSION:session,SOULDEX_TEST_DOCUMENT_SESSION_MODE:'create',SOULDEX_TEST_MIXED_INVESTIGATION:'1'})}
  const broker=spawn(native,['--ignored','--exact','studio::data::tests::local_collection_session','--nocapture','--test-threads=1'],{env,stdio:['pipe','pipe','inherit']})
  const closed=once(broker,'close'),frames=createInterface({input:broker.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
  async function receive(){for(;;){const {done,value}=await frames.next();assert.ok(!done);const line=value.match(/SD_RESULT=(.*)/)?.[1];if(line)return JSON.parse(line)}}
  try{
    const {owner,grant}=await receive(),calls=[],phases=[],request=async m=>{broker.stdin.write(JSON.stringify(m)+'\n');return receive()}
    const start=performance.now(),cpu=process.cpuUsage(),rss=process.memoryUsage().rss
    globalThis.c37IPC=async(cmd,{message:m})=>{
      if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
      if(cmd==='studio'&&m.op==='capabilities')return {version:'1',tools:{data:true,soul:true}}
      if(cmd==='infer'&&m.op==='models')return {models:[]}
      assert.equal(cmd,'data','no model, SOUL or external call');assert.equal(m.owner,owner);assert.deepEqual(m.sources,[grant.id]);assert.deepEqual(m.versions,[grant.version])
      const isProgram=m.op==='query'&&!!m.plan?.program
      if(isProgram&&options.refusal){calls.push({op:'query',plan:m.plan,error:options.refusal,transportInjected:true});throw Error(options.refusal)}
      const before=performance.now(),frame=await request(m),d=frame.answer
      calls.push({op:m.op,plan:m.plan??null,nativeMs:frame.nativeMs??null,bridgeMs:performance.now()-before,atMs:before-start,error:frame.error??null,receipt:d??null})
      if(frame.error)throw Error(frame.error)
      if(isProgram){
        if(options.tamper){const altered=structuredClone(d);if(options.tamper==='coverage')altered.inputRows='1';else altered.rows[0][3]='0';return altered}
        if(options.changed)appendFileSync(join(corpus,tables[0].name),tables[0].rows[0].map(csvField).join(',')+'\n')
        if(options.revoke){const frame=await request({owner,sources:[grant.id],versions:[grant.version],op:'revoke'});assert.equal(frame.answer?.ok,true);calls.push({op:'revoke',receipt:frame.answer})}
      }
      return d
    }
    const chat={id:owner,title:'C37 exact current text keys',policy:'auto',datasets:[grant],versions:[],messages:[{id:uid(),role:'user',content:question,localOnly:true,datasets:[{...grant}]}]}
    const answer=await api.execute(chat,'en',{installed:[],signal:new AbortController().signal,phase(value){phases.push({value,ms:performance.now()-start})},delta(){}})
    const timing={wallMs:performance.now()-start,rendererCPUUs:process.cpuUsage(cpu),rssBefore:rss,rssAfter:process.memoryUsage().rss}
    assert.equal(answer.inputTokens+answer.outputTokens,0)
    const saved=api.expand(JSON.parse(JSON.stringify(api.compact({...chat,updated:Date.now(),messages:[...chat.messages,{id:uid(),role:'assistant',state:'done',...answer}]}))))
    const turn={kind,options,inputs,grant,answer,calls:calls.slice(),phases:phases.slice(),timing,saved:saved.messages[1].data??null}
    if(options.followUp){
      assert.equal(saved.messages[1].data.verification.foreignKey.version,3)
      if(options.forgePrior){
        const altered=structuredClone(saved.messages[1].data)
        if(options.forgePrior==='program')altered.investigation.steps[2].program+='\n# changed after restoration'
        else altered.verification.foreignKey.checked[0][3]=altered.verification.foreignKey.checked[0][3]==='0'?'1':'0'
        saved.messages[1].data=altered
      }
      const next={...saved,messages:[...saved.messages,{id:uid(),role:'user',content:options.followUp,localOnly:true,datasets:[{...grant}]}]}
      const nextAnswer=await api.execute(next,'en',{installed:[],signal:new AbortController().signal,phase(){},delta(){}})
      assert.equal(nextAnswer.inputTokens+nextAnswer.outputTokens,0)
      turn.followUp={answer:nextAnswer,calls:calls.slice(turn.calls.length),acquiredTurn:chat.messages[0].id}
    }
    return turn
  }finally{broker.stdin.end();const [status]=await closed;rmSync(base,{recursive:true,force:true});assert.equal(status,0)}
}
const queries=turn=>turn.calls.filter(c=>c.op==='query')
const program=turn=>queries(turn).filter(c=>!!c.plan.program)
const pools=turn=>queries(turn).filter(c=>c.plan?.sql?.startsWith('WITH pooled_domain AS MATERIALIZED'))
function grade(api,turn){
  const verified=api.verifiedForeignKeys(turn.answer.data);assert.ok(verified,turn.answer.content)
  const proof=turn.answer.data.verification.foreignKey,expected=reference(proof,fixture(turn.kind))
  assert.deepEqual(proof.checked,expected);assert.equal(verified.candidates,expected.length)
  assert.equal(verified.matches.length,expected.filter(([side,,,n])=>n===proof.tables[side].rows).length)
  assert.deepEqual(current.verifiedForeignKeys(turn.saved),verified)
  assert.ok(queries(turn).filter(q=>!q.error).every(q=>q.receipt.complete&&!q.receipt.cached&&!q.receipt.limited&&!q.receipt.approximate))
  if(proof.version===3){
    assert.equal(proof.sourceBytes,turn.grant.bytes)
    assert.equal(queries(turn).length,3);assert.equal(program(turn).length,1);assert.equal(pools(turn).length,0)
    const d=program(turn)[0].receipt;assert.equal(d.programMode,'stream');assert.equal(d.inputRows,String(proof.tables.reduce((n,t)=>n+Number(t.rows),0)))
    assert.equal(d.columns.length,14);assert.ok(d.rows.length<=16)
    assert.ok(d.rows.every(row=>row.every(v=>v===null||/^(?:0|[1-9]\d*)$/u.test(v))))
  }
  return {proof,verified}
}

test('one bounded current native program proves all independent alias and near-alias directions and rejects forged saved evidence',
  {skip:!native,timeout:120000},async()=>{
    for(const kind of ['aliases','near-alias']){
      const turn=await run(current,kind),{proof,verified}=grade(current,turn)
      assert.equal(proof.version,3);assert.equal(proof.checked.length,128);assert.equal(verified.matches.length,kind==='aliases'?128:16)
      for(const change of [
        d=>{d.verification.foreignKey.checked[0][3]='0'},d=>{d.verification.foreignKey.checked.pop()},
        d=>{d.verification.foreignKey.sourceBytes++},d=>{d.verification.foreignKey.version=2},
        d=>{d.investigation.steps[2].program+='\n# changed'},d=>{d.investigation.steps[2].operationKey='unbound'},
        d=>{d.investigation.steps[2].inputRows='1'},d=>{d.investigation.steps[2].rows[0][3]='0'},
        d=>{d.plan.program+='\n# changed'},d=>{d.plan.sql='SELECT 1'},d=>{d.batches=0}
      ]){const forged=structuredClone(turn.saved);change(forged);assert.equal(current.verifiedForeignKeys(forged),undefined)}
    }
  })

test('one bounded current program preserves text multiplicities and Unicode, while exact numeric/currency and cap controls keep C36 routes',
  {skip:!native,timeout:120000},async()=>{
    for(const kind of ['multiplicity','unicode','numeric','currency','distinct-cap','byte-cap','row-cap','none']){
      const turn=await run(current,kind),{proof,verified}=grade(current,turn)
      if(kind==='multiplicity'||kind==='unicode'){
        assert.equal(proof.version,3)
        if(kind==='multiplicity'){assert.deepEqual(proof.checked.map(c=>c[3]),['2','2','2','1','1','1','2','2','2']);assert.equal(verified.matches.length,0)}
      }else{
        assert.equal(program(turn).length,0)
        assert.equal(proof.version,kind==='currency'||kind==='none'?1:2)
        if(kind==='none')assert.equal(proof.checked.length,0)
      }
    }
  })

test('only explicit program capability refusal recovers exact C36 proof; unsafe, resource, scope and result failures withhold',
  {skip:!native,timeout:120000},async()=>{
    const recovered=await run(current,'near-alias',{refusal:'data_sql_function'}),{proof}=grade(current,recovered)
    assert.equal(proof.version,2);assert.equal(proof.pooled,9);assert.equal(program(recovered).length,1);assert.equal(queries(recovered).length,12)
    for(const options of [{refusal:'data_program_limit'},{refusal:'data_types'},{tamper:'coverage'},{tamper:'profile'},{changed:true},{revoke:true}]){
      const turn=await run(current,'near-alias',options)
      assert.equal(turn.answer.data?.verification?.foreignKey,undefined,turn.answer.content)
      assert.equal(program(turn).length,1);assert.equal(pools(turn).length,0);assert.equal(queries(turn).length,3)
      if(options.changed){
        assert.ok(turn.calls.some(c=>c.error==='data_changed'||c.op==='list'&&Array.isArray(c.receipt)&&
          c.receipt.some(ref=>ref.id===turn.grant.id&&ref.version!==turn.grant.version)))
        assert.match(turn.answer.content,/The source changed/u)
      }
      if(options.revoke)assert.ok(turn.calls.some(c=>c.op==='revoke'&&c.receipt.ok))
    }
  })

test('actual restored version3 FK uses independently measured current direction and exact grouped amounts',
  {skip:!native,timeout:120000},async()=>{
    const followUp='Reconcile child "Payments.csv" key "InvoiceRef" amount "PaidMinor" currency field "ISOChild" with parent "Invoices.csv" key "InvoiceId" expected amount "ExpectedMinor" currency field "ISOParent" using the discovered foreign key in USD minor units across all rows'
    const turn=await run(current,'finance',{followUp}),{proof,verified}=grade(current,turn)
    assert.equal(proof.version,3);assert.ok(verified.matches.some(m=>m.childField.key==='InvoiceRef'&&m.parentField.key==='InvoiceId'))
    const f=turn.followUp,r=current.verifiedForeignReconciliation(f.answer.data);assert.ok(r,f.answer.content)
    assert.equal(r.proof.acquiredTurn,f.acquiredTurn)
    assert.deepEqual([r.actual,r.expected,r.difference,r.absolute,r.childExcess,r.parentExcess,r.used,r.unused,r.equal,r.different,r.unusedExpected],['15','15','0','10','5','5','2','1','1','2','5'])
    assert.deepEqual(r.detail,[['I1','2','10','5','5'],['I3','0','0','5','-5']])
    const q=f.calls.filter(c=>c.op==='query');assert.equal(q.length,3);assert.deepEqual(q[1].receipt.rows,[['3','3']]);assert.equal(q[1].receipt.cached,false)
    for(const forgePrior of ['program','count']){
      const altered=await run(current,'finance',{followUp,forgePrior})
      assert.equal(altered.followUp.answer.data?.verification?.foreignReconciliation,undefined,altered.followUp.answer.content)
      assert.equal(altered.followUp.calls.filter(c=>c.op==='query').length,0)
    }
  })
