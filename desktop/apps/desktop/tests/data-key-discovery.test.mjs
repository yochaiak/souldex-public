import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync,appendFileSync,existsSync,readFileSync,readdirSync,linkSync,symlinkSync,lstatSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {createHash} from 'node:crypto'
import {rolldown} from 'rolldown'
import {build} from 'vite'
import {chromium} from 'playwright'
import {affineControl} from './cycle5-affine-control.mjs'
import {roleControl} from './cycle6-role-control.mjs'
import {equivalenceControl} from './cycle7-equivalence-control.mjs'
import {revalidationControl} from './cycle8-equivalence-control.mjs'

const root=fileURLToPath(new URL('../../../',import.meta.url)),native=process.env.SOULDEX_DATA_TEST_BINARY
const officePython='/opt/homebrew/bin/python3.11',officeLibrary=join(root,'.private/office-1')
const uid=()=>crypto.randomUUID().replaceAll('-','')
const bundle=await rolldown({input:'relations',platform:'node',plugins:[{
  name:'native-transport',resolveId:id=>id==='relations'?'\0app':id==='@tauri-apps/api/core'?'\0ipc':undefined,
  load(id){if(id==='\0app')return ['agent','dataKeyDiscovery','dataReport','dataResume','journal','officeSourcePreview','writingRun'].map(name=>'export * from '+JSON.stringify(join(root,'apps/desktop/src/chat',name+'.ts'))).join('\n')
    if(id==='\0ipc')return 'export class Channel{}; export const invoke=(cmd,args)=>globalThis.relationIPC(cmd,args)'}
}]})
const {output}=await bundle.generate({format:'es'});await bundle.close()
const runtimeUrl='data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64')
const {execute,relationRequest,verifiedForeignKeys,verifiedForeignReconciliation,foreignReconciliationExportRequest,compact,expand,verifyWriting,readOfficeSource,sourceWorksheet,usesSourceOfficePreview,dataResumeTarget,stagedReportRejected,stagedReportFailure}=await import(runtimeUrl)
const isolatedRuntime=()=>import(runtimeUrl+'#'+uid())
const discover='Discover how the two tables relate across all rows'
const reconcile='Reconcile "BilledMinor" with "PaidMinor" using the discovered key in USD minor units; currency fields "Currency" and "CCY"'
const heDiscover='גלה את הקשר בין שתי הטבלאות בכל השורות'
const heReconcile='התאם "BilledMinor" מול "PaidMinor" לפי המפתח שנלמד ב USD ביחידות משנה; עמודות מטבע "Currency" ו "CCY"'
const discoverForeign='Discover foreign-key relationships between the two selected tables across all rows'
const heForeign='גלה מפתחות זרים בין שתי הטבלאות בכל השורות'
const foreignReconcileEn='Reconcile child "Payments.csv" key "InvoiceRef" amount "PaidMinor" currency field "Currency" with parent "Invoices.csv" key "InvoiceId" expected amount "ExpectedMinor" currency field "CCY" using the discovered foreign key in USD minor units across all rows'
const foreignReconcileHe='התאם ילד "Payments.csv" מפתח "InvoiceRef" סכום "PaidMinor" עמודת מטבע "Currency" מול אב "Invoices.csv" מפתח "InvoiceId" סכום צפוי "ExpectedMinor" עמודת מטבע "CCY" לפי המפתח הזר שנמצא ב USD ביחידות משנה בכל השורות'

test('authored relation discovery and reconciliation preserve measure and currency direction in both languages',()=>{
  for(const text of [discover,heDiscover])assert.deepEqual(relationRequest(text),{kind:'discover',fullTable:true})
  for(const text of [discoverForeign,heForeign])assert.deepEqual(relationRequest(text),{kind:'foreign_key',fullTable:true})
  for(const text of [reconcile,heReconcile])assert.deepEqual(relationRequest(text),{kind:'reconcile',amounts:['"BilledMinor"','"PaidMinor"'],currencies:['"Currency"','"CCY"'],currency:'USD',valid:true})
  assert.equal(relationRequest('Reconcile amounts using the discovered key').valid,false)
  const foreignRoles=[{table:'Payments.csv',key:'"InvoiceRef"',amount:'"PaidMinor"',currencyField:'"Currency"'},
    {table:'Invoices.csv',key:'"InvoiceId"',amount:'"ExpectedMinor"',currencyField:'"CCY"'}]
  for(const text of [foreignReconcileEn,foreignReconcileHe])assert.deepEqual(relationRequest(text),{kind:'foreign_reconcile',currency:'USD',roles:foreignRoles})
  assert.deepEqual(relationRequest(foreignReconcileEn+' where payment is over 100'),{kind:'foreign_reconcile',currency:''})
  assert.equal(relationRequest(foreignReconcileEn.replace('"PaidMinor"','"Paid""Minor"')).roles[0].amount,'"Paid""Minor"')
  assert.equal(foreignReconciliationExportRequest('Export this grouped reconciliation as Excel'),'xlsx')
  assert.equal(foreignReconciliationExportRequest('Export this reconciliation as Excel'),undefined)
  assert.equal(foreignReconciliationExportRequest('Save the verified grouped reconciliation as editable Word'),'docx')
  assert.equal(foreignReconciliationExportRequest('ייצא את ההתאמה המקובצת לוורד'),'docx')
  assert.equal(foreignReconciliationExportRequest('שמור את ההתאמה הכספית המקובצת המאומתת ל־Excel'),'xlsx')
  assert.equal(foreignReconciliationExportRequest('Export this grouped reconciliation as Excel and remove the unused parents'),undefined)
  assert.equal(relationRequest('What is the sum of amount?'),undefined)
})

async function run(files,questions,locale='en',options={}){
  const base=realpathSync(mkdtempSync(join(tmpdir(),'souldex-relation-'))),corpus=join(base,'files'),work=join(base,'scratch')
  mkdirSync(corpus,{mode:0o700});mkdirSync(work,{mode:0o700})
  const originalDigests={}
  for(const [name,content] of Object.entries(files)){
    assert.ok(!/[\\/]/u.test(name)&&name!=='.'&&name!=='..')
    const buffer=content?.kind==='xlsx'?execFileSync(officePython,['-IBS','-c',`import io,json,sys
sys.path.append(sys.argv[1]);from openpyxl import Workbook
payload=json.load(sys.stdin);book=Workbook();sheet=book.active;sheet.title=payload.get('sheet','Source')
for row in payload['rows']: sheet.append(row)
output=io.BytesIO();book.save(output);sys.stdout.buffer.write(output.getvalue())`,officeLibrary],{input:JSON.stringify(content),timeout:10000,maxBuffer:16*1024*1024}):content
    writeFileSync(join(corpus,name),buffer)
    originalDigests[name]=createHash('sha256').update(buffer).digest('hex')
  }
  const session=options.exportReport?join(work,'.souldex-qa-collection-'+uid()):undefined
  if(session){mkdirSync(session,{mode:0o700});writeFileSync(join(session,'QA_COLLECTION_SESSION'),'souldex-qa-collection-session-v1\n',{mode:0o600,flag:'wx'})}
  let broker,closed,frames
  function start(mode='create'){
    const env={...process.env,SOULDEX_LOCAL_ONLY:'1',SOULDEX_TEST_DOCUMENT_DIR:corpus,SOULDEX_TEST_DOCUMENT_WORK:work}
    for(const key of ['SOULDEX_TEST_DOCUMENT_SESSION','SOULDEX_TEST_DOCUMENT_SESSION_MODE','SOULDEX_TEST_DOCUMENT_SESSION_HOME',
      'SOULDEX_TEST_OPERAND_JOURNAL','SOULDEX_TEST_MIXED_INVESTIGATION'])delete env[key]
    if(session)Object.assign(env,{SOULDEX_TEST_DOCUMENT_SESSION:session,SOULDEX_TEST_DOCUMENT_SESSION_MODE:mode,
      SOULDEX_TEST_OPERAND_JOURNAL:'1',SOULDEX_TEST_MIXED_INVESTIGATION:'1'})
    broker=spawn(native,['--ignored','--exact','studio::data::tests::local_collection_session','--nocapture','--test-threads=1'],{env,stdio:['pipe','pipe','inherit']})
    closed=once(broker,'close');frames=createInterface({input:broker.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
  }
  async function stop(){if(broker){broker.stdin.end();const [status]=await closed;assert.equal(status,0);broker=undefined}}
  start()
  async function receive(){for(;;){const {done,value}=await frames.next();assert.ok(!done);const raw=value.match(/SD_RESULT=(.*)/)?.[1];if(raw)return JSON.parse(raw)}}
  async function request(m){broker.stdin.write(JSON.stringify(m)+'\n');return await receive()}
  try{
    const {owner,grant,checkpoint}=await receive(),calls=[],packets=[]
    const logicalOwner=options.logicalOwner??owner
    let revoked=false,rejectedSquares=0,verifyFault=false,rev=0
    const stagedWrites=[],documentRoot=session&&join(session,'home','documents',owner)
    const scope={owner,sources:[grant.id],versions:[grant.version]}
    globalThis.relationIPC=async(cmd,{message:m,observation})=>{
      if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
      if(cmd==='studio'&&m.op==='capabilities')return {version:'1',tools:{data:true,soul:true}}
      if(cmd==='infer'&&m.op==='models')return {models:[]}
      if(session&&cmd==='studio'&&['write_document','write_staged_report','recover_staged_report','verify_document','read_saved_office'].includes(m.op)){
        assert.equal(m.id,owner)
        const frame=await request({...scope,op:'fixture_document',message:m})
        calls.push({op:m.op,version:m.version,binding:m.binding,format:m.format,receipt:frame.answer,error:frame.error,blocks:m.blocks})
        if(frame.error)throw Error(frame.error)
        if(m.op==='write_staged_report'){
          stagedWrites.push({id:m.version,binding:m.binding,...frame.answer})
          if(options.revokeAfterWrite){
          const revoked=await request({...scope,op:'revoke'});assert.equal(revoked.answer?.ok,true);calls.push({op:'revoke',result:true})
          }
          if(options.loseStageReceipt){
            // The transport observed native completion, but the renderer has
            // not received a receipt. Kill only the synthetic native child.
            broker.kill('SIGKILL')
            const [status,signal]=await closed
            assert.equal(status,null);assert.equal(signal,'SIGKILL');broker=undefined
            start('attach')
            const attached=await receive();assert.deepEqual(attached.grant,grant)
            assert.equal(attached.checkpoint.binding,checkpoint.binding)
            calls.push({op:'fixture_restart_before_receipt',stage:m.version})
            throw Error('fixture_transport_interrupted')
          }
        }
        if(m.op==='verify_document'&&!verifyFault&&(options.failReportVerification||
          options.failReportVerificationAt===stagedWrites.length&&stagedWrites.some(w=>w.id===m.version))){verifyFault=true;assert.equal(frame.answer.matches,true);return {matches:false}}
        return frame.answer
      }
      if(cmd==='relation_state'){
        packets.push(structuredClone(observation));const started=performance.now()
        const raw=execFileSync(native,['--ignored','--exact','soul::tests::offline_replay','--nocapture','--test-threads=1'],{
          input:JSON.stringify({op:'relation',observation})+'\n',encoding:'utf8',timeout:5000})
        const answer=JSON.parse(raw.match(/SOUL_RESULT=(.*)/)[1])
        if(options.tamper&&answer.status==='unique')answer.selected=[1,1]
        calls.push({op:'relation',status:answer.status,ms:performance.now()-started,bytes:Buffer.byteLength(JSON.stringify(observation))})
        return answer
      }
      assert.equal(cmd,'data','no model or external operation permitted')
      assert.equal(m.owner,logicalOwner);assert.deepEqual(m.sources,[grant.id]);assert.deepEqual(m.versions,[grant.version])
      // The isolated collection replay permits only read operations. Native
      // grant revocation is separately tested by the Rust broker suite.
      if(revoked&&m.op==='list'){calls.push({op:'list',ms:0,error:'data_expired'});throw Error('data_expired')}
      if(options.forceGroupedSplit&&m.op==='query'&&m.plan?.sql.startsWith('WITH joined_money AS MATERIALIZED')){
        calls.push({op:'query',ms:0,sql:m.plan.sql,error:'data_sql_complex'})
        throw Error('data_sql_complex')
      }
      if(options.noSquaredAggregate&&m.op==='query'&&m.plan?.sql.includes('sum(k0 * k0)')&&m.plan.sql.includes(' AS v1,')&&
        (options.noSquaredAggregate===true||rejectedSquares++<options.noSquaredAggregate)){
        calls.push({op:'query',ms:0,sql:m.plan.sql,error:'data_sql'});throw Error('data_sql')
      }
      // A distinct logical conversation per synthetic instance maps only its
      // own grant into the isolated native QA session. Every physical native
      // home and grant remains independent; the QA owner constant is fixed.
      const started=performance.now(),frame=await request({...m,owner}),d=frame.answer
      calls.push({op:m.op,ms:performance.now()-started,nativeMs:frame.nativeMs,bytes:d?.rows?Buffer.byteLength(JSON.stringify(d.rows)):0,
        peak:d?.peakBytes,cached:d?.cached,sql:m.plan?.sql,rows:d?.rows,error:frame.error,
        program:m.plan?.program,programMode:d?.programMode,inputRows:d?.inputRows,
        catalog:m.op==='inspect'?{tables:d?.tables,total:d?.total,partial:d?.partial,skipped:d?.skipped}:undefined})
      if(frame.error)throw Error(frame.error)
      if((options.tamperAliases==='joined'&&d?.columns?.[0]==='joined_rows')||(options.tamperAliases==='totals'&&d?.columns?.[0]==='side')){
        const [x,y]=options.tamperAliases==='joined'?[6,7]:[1,2]
        ;[d.columns[x],d.columns[y]]=[d.columns[y],d.columns[x]]
        for(const row of d.rows)[row[x],row[y]]=[row[y],row[x]]
      }
      if(options.tamperForeign&&d?.columns?.[0]==='child_side'){
        if(options.tamperForeign==='alias')d.columns[3]='changed_rows'
        else d.rows[0][3]=String(BigInt(d.rows[0][3])+1n)
      }
      if(options.tamperForeignMoney&&['parent_joined','row_kind'].includes(d?.columns?.[0])){
        const i=d.columns.indexOf('child_total_minor')
        d.rows[0][i]=String(BigInt(d.rows[0][i])+1n)
      }
      return d
    }
    let c={id:logicalOwner,title:'Relationship',policy:options.policy??'auto',datasets:[grant],versions:[],messages:options.history??[]}
    async function persist(chat,allowFailure=false){
      if(!session)return
      const frame=await request({...scope,op:'journal_save',rev,chat:compact({...chat,updated:Date.now()})})
      if(allowFailure&&frame.error)return frame.error
      assert.ok(!frame.error,frame.error);rev=frame.answer.rev
    }
    const stagedSnapshot=async()=>{
      const snapshots=[]
      for(const w of stagedWrites){
        const frame=await request({...scope,op:'fixture_report_stage_status',version:w.id})
        assert.ok(frame.answer&&!frame.error,frame.error)
        const folder=join(documentRoot,w.id),artifact=join(folder,w.name)
        const meta=existsSync(artifact)?lstatSync(artifact):undefined
        snapshots.push({...w,...frame.answer,exists:existsSync(artifact),folderExists:existsSync(folder),
          actual:existsSync(artifact)?createHash('sha256').update(readFileSync(artifact)).digest('hex'):undefined,
          ...(meta?{links:meta.nlink,symlink:meta.isSymbolicLink()}:{}),
          entries:existsSync(folder)?readdirSync(folder).sort():[]})
      }
      return snapshots
    }
    let ordinary
    if(options.ordinaryArtifact){
      const id=uid(),frame=await request({...scope,op:'fixture_document',message:{op:'write_document',id:owner,version:id,
        format:'docx',title:'Unrelated editable note',blocks:[{kind:'paragraph',text:'Preserve this unrelated file'}]}})
      assert.ok(frame.answer&&!frame.error,frame.error)
      ordinary={id,...frame.answer}
    }
    async function reopen(){
      assert.ok(session)
      await stop()
      start('attach')
      const attached=await receive();assert.deepEqual(attached.grant,grant);assert.equal(attached.checkpoint.binding,checkpoint.binding)
      const frame=await request({...scope,op:'journal_load'});assert.ok(!frame.error,frame.error)
      assert.equal(frame.answer.length,1);c=expand(frame.answer[0]);rev=c.rev
    }
    const turns=[],started=performance.now()
    const controlInput={version:grant.version,policy:c.policy,request:async m=>{
      const d=await globalThis.relationIPC('data',{message:{...m,owner:logicalOwner,sources:[grant.id],versions:[grant.version]}})
      if(m.op==='list')assert.ok(Array.isArray(d)&&d.length===1&&d[0].id===grant.id&&d[0].version===grant.version&&!d[0].live)
      return d
    }}
    const control=options.revalidationMemory?revalidationControl(controlInput,options.revalidationMemory,!!options.scopedReuse):
      options.equivalenceControl?equivalenceControl(controlInput,options.equivalenceControl,options.equivalenceMemory):
      options.roleControl?roleControl(controlInput,options.roleControl,options.roleMemory):
      options.control&&affineControl(controlInput,options.control==='squares'?'squares':options.control==='moment')
    const queue=Array.isArray(questions)?questions.slice():[questions]
    for(let itemIndex=0;itemIndex<queue.length;itemIndex++){
      const item=queue[itemIndex],content=typeof item==='function'?item(turns):typeof item==='string'?item:item.ask
      if(turns.length===1){
        if(options.restore)c=JSON.parse(JSON.stringify(c))
        if(options.forge)c.messages[1].data.verification.relation.left.key='RangeDecoy'
        if(options.forgeForeign)c.messages[1].data.verification.foreignKey.checked[0][3]='99999'
        if(options.foreign)c.messages[0].datasets[0].id='other-grant'
        if(options.revoked)revoked=true
        if(options.change)appendFileSync(join(corpus,Object.keys(files)[0]),'new,999,999,USD\n')
      }
      if(turns.length===options.restoreAt)c=JSON.parse(JSON.stringify(c))
      if(turns.length===options.reopenAt)await reopen()
      if(turns.length===options.tamperStageAt){
        const w=stagedWrites.at(-1),folder=join(documentRoot,w.id),artifact=join(folder,w.name)
        assert.equal(createHash('sha256').update(readFileSync(artifact)).digest('hex'),w.hash)
        if(options.tamperStage==='extra')writeFileSync(join(folder,'unrelated.txt'),'preserve extra')
        else if(options.tamperStage==='marker')execFileSync('/usr/bin/xattr',['-w','com.souldex.document.grouped-stage.v1','0'.repeat(64),folder])
        else if(options.tamperStage==='hardlink')linkSync(artifact,join(base,'alias.xlsx'))
        else if(options.tamperStage==='symlink'){
          const target=join(base,'unrelated.xlsx')
          writeFileSync(target,readFileSync(artifact));rmSync(artifact);symlinkSync(target,artifact)
        }
        else{
          appendFileSync(artifact,'changed synthetic artifact')
          const forged=createHash('sha256').update(readFileSync(artifact)).digest('hex')
          // Even a matching forged ordinary receipt cannot replace the native
          // registry's independently pinned output digest.
          execFileSync('/usr/bin/xattr',['-w','com.souldex.document.v1',owner+w.id+forged+w.name,folder])
        }
      }
      if(turns.length===options.changeAt)appendFileSync(join(corpus,Object.keys(files)[0]),'new,999,999,USD\n')
      if(turns.length===options.revokeAt){
        if(session){const frame=await request({...scope,op:'revoke'});assert.ok(frame.answer?.ok,frame.error)}else revoked=true
      }
      if(turns.length===options.forgeTotalAt)c.messages.at(-1).data.rows[0][3]='123'
      if(turns.length===options.forgeGroupedAt)c.messages.at(-1).data.investigation.steps[2].rows[0][5]='123'
      if(turns.length===options.detachAt)c={...c,datasets:undefined}
      const before=calls.length,clock=performance.now(),q={id:uid(),role:'user',content,localOnly:true,...(c.datasets?{datasets:[{...grant}]}:{})}
      c={...c,messages:[...c.messages,q]}
      const answer={id:uid(),role:'assistant',state:'done'}
      if(session)await persist({...c,messages:[...c.messages,{...answer,state:'streaming',content:''}]})
      if(control)Object.assign(answer,{inputTokens:0,outputTokens:0},await control(content,options.scopedReuse?q.id:undefined))
      else Object.assign(answer,await (options.runtime?.execute??execute)(c,locale,{installed:[],signal:new AbortController().signal,phase(){},delta(){},evidence:d=>Object.assign(answer,d),
        ...(session?{savePlan:()=>persist({...c,messages:[...c.messages,{...answer,state:'stopped'}]})}:{})}))
      assert.equal(answer.inputTokens+answer.outputTokens,0)
      c={...c,messages:[...c.messages,answer]}
      if(options.revokeBeforeCommit&&answer.writing){
        const frame=await request({...scope,op:'revoke'});assert.equal(frame.answer?.ok,true)
        const error=await persist(c,true)
        assert.equal(error,'studio_document_abandoned');assert.equal(stagedReportRejected(error),true)
        calls.push({op:'revoke_before_commit',error})
        Object.assign(answer,{data:undefined,writing:undefined,reportAbandoned:true,state:'error',content:stagedReportFailure(locale)})
      }
      if(options.forgeFinalVersion&&answer.writing){
        answer.data.verification.foreignReconciliation.version=1
        const error=await persist(c,true)
        assert.equal(error,'studio_document_abandoned')
        calls.push({op:'forge_final_version',error})
        Object.assign(answer,{data:undefined,writing:undefined,reportAbandoned:true,state:'error',content:stagedReportFailure(locale)})
      }
      if(session)await persist(c)
      turns.push({answer,questionId:q.id,calls:calls.slice(before),elapsedMs:performance.now()-clock,authored:content,intervention:item?.intervention===true,
        ...(session?{stages:await stagedSnapshot(),resume:dataResumeTarget(c)?.kind}:{} )})
      if(typeof item?.clarification==='string'&&answer.content.startsWith('No unique previously verified financial field recipe matches these tables.'))
        queue.splice(itemIndex+1,0,{ask:item.clarification,intervention:true})
    }
    const inspection=options.inspectWriting?await (async()=>{
      await reopen()
      const writing=c.messages.at(-1).writing
      assert.ok(writing);assert.equal(await verifyWriting(writing),true)
      const artifact=join(session,'home','documents',owner,writing.id,writing.name)
      for(const name of Object.keys(files))assert.equal(createHash('sha256').update(readFileSync(join(corpus,name))).digest('hex'),originalDigests[name])
      return await options.inspectWriting(writing,artifact,c)
    })():undefined
    if(options.stageReplay){
      await reopen()
      const replay=await stagedSnapshot()
      assert.deepEqual(replay,turns.at(-1).stages)
    }
    if(ordinary){
      const data=readFileSync(join(documentRoot,ordinary.id,ordinary.name))
      ordinary.actual=createHash('sha256').update(data).digest('hex')
      assert.equal(ordinary.actual,ordinary.hash)
    }
    return {turns,answer:turns.at(-1).answer,calls,packets,messages:c.messages,grant:{id:grant.id,version:grant.version,files:grant.files},elapsedMs:performance.now()-started,inspection,ordinary}
  }finally{
    delete globalThis.relationIPC
    await stop()
    rmSync(base,{recursive:true,force:true})
  }
}
function fixture(n=128,variant='correct'){
  const left=Array.from({length:n},(_,i)=>['INV'+String(i).padStart(4,'0'),2*i,10000+(i%7)*137,'USD'])
  const right=left.map(([key,decoy,amount,currency],i)=>[key,i===0||i===n-1?decoy:decoy-1,amount+(i%9===0?-17:i%13===0?25:0),currency]).reverse()
  if(variant==='ambiguous')for(let i=0;i<n;i++)right[i][1]=left[n-i-1][1]
  if(variant==='missing')right[0][0]='MISSING'
  if(variant==='duplicate')right[0][0]=right[1][0]
  if(variant==='blank')right[0][0]=''
  if(variant==='fractional')right[0][2]+=.5
  if(variant==='currency')right[0][3]='EUR'
  if(variant==='short')right.pop()
  if(variant==='large'){left[0][2]=9007199254740993n;right[n-1][2]=9007199254740976n}
  const files={'01-invoices.csv':'InvoiceToken,RangeDecoy,BilledMinor,Currency\n'+left.map(row=>row.join(',')).join('\n')+'\n',
    '02-settlements.csv':'SettlementReference,CurrentDecoy,PaidMinor,CCY\n'+right.map(row=>row.join(',')).join('\n')+'\n'}
  return {files,left,right}
}
function reference(left,right){
  const r=new Map(right.map(row=>[row[0],BigInt(row[2])]))
  let a=0n,b=0n,mismatch=0n,absolute=0n,firstExcess=0n,secondExcess=0n
  for(const [key,,amount] of left){const x=BigInt(amount),y=r.get(key),d=x-y;a+=x;b+=y;if(d!==0n)mismatch++;absolute+=d<0n?-d:d;if(d>0n)firstExcess+=d;else secondExcess-=d}
  return [BigInt(left.length),BigInt(left.length),BigInt(left.length),a,b,a-b,BigInt(left.length)-mismatch,mismatch,absolute,firstExcess,secondExcess].map(String)
}
// Conventional exact planner, supplied the two schemas and authored monetary
// roles. It receives only its own native profile and proof results. It
// computes candidate equality independently without invoking the core.
function conventional(leftFields,rightFields){
  const fields=[leftFields,rightFields],q=name=>'"'+name.replaceAll('"','""')+'"'
  const isText=[true,false,false,true]
  const profile=side=>{
    const terms=['count(*)',...fields[side].flatMap((column,i)=>{
      const c=q(column),present=c+' IS NOT NULL'+(isText[i]?` AND trim(${c}) <> ''`:'')
      return ['count(*)',`count(DISTINCT ${c})`,`min(${c})`,`max(${c})`].map(e=>`${e} FILTER (WHERE ${present})`)
    })]
    return `SELECT ${terms.map((v,i)=>`${v} AS v${i+1}`).join(', ')} FROM t${side}`
  }
  function candidates(turns){
    const [[n,...l],[m,...r]]=turns.slice(0,2).map(turn=>turn.answer.data.rows[0])
    if(n!==m)return []
    const pairs=[]
    for(let i=0;i<leftFields.length;i++)for(let j=0;j<rightFields.length;j++){
      const [a,b,c,d]=l.slice(i*4,i*4+4),[e,f,g,h]=r.slice(j*4,j*4+4)
      if(a===n&&b===n&&e===m&&f===m&&isText[i]===isText[j]&&c===g&&d===h)pairs.push([i,j])
    }
    return pairs
  }
  const amount=(side,alias='')=>`CAST(${alias}${q(fields[side][2])} AS HUGEINT)`
  const valid=(side,alias='')=>`${alias}${q(fields[side][2])} = ${amount(side,alias)} AND ${alias}${q(fields[side][3])} = 'USD'`
  return [profile(0),profile(1),turns=>candidates(turns).map(([i,j])=>{
    const l=`l.${q(leftFields[i])}`,r=`r.${q(rightFields[j])}`
    return `SELECT ${i} AS left_column, ${j} AS right_column, count(*) AS left_rows, count(${r}) AS matched_rows FROM t0 l LEFT JOIN t1 r ON ${l} = ${r}`
  }).join(' UNION ALL '),
  ()=>fields.map((_,i)=>`SELECT ${i} AS side, count(*) AS population, count(*) FILTER (WHERE ${valid(i)}) AS valid_rows, sum(${amount(i)}) FILTER (WHERE ${valid(i)}) AS total_minor FROM t${i}`).join(' UNION ALL '),
  turns=>{
    const matches=turns[2].answer.data.rows.filter(row=>row[2]===row[3]);assert.equal(matches.length,1)
    const [i,j]=matches[0].map(Number),l=`l.${q(leftFields[i])}`,r=`r.${q(rightFields[j])}`,a=amount(0,'l.'),b=amount(1,'r.')
    return `SELECT count(*) AS joined_rows, count(${r}) AS matched_rows, count(*) FILTER (WHERE ${valid(0,'l.')} AND ${valid(1,'r.')}) AS valid_rows, sum(${a}) AS left_total_minor, sum(${b}) AS right_total_minor, sum(${a} - ${b}) AS difference_minor, count(*) FILTER (WHERE ${a} = ${b}) AS equal_rows, count(*) FILTER (WHERE ${a} <> ${b}) AS different_rows, sum(abs(${a} - ${b})) AS absolute_difference_minor, sum(CASE WHEN ${a} > ${b} THEN ${a} - ${b} ELSE 0 END) AS first_excess_minor, sum(CASE WHEN ${b} > ${a} THEN ${b} - ${a} ELSE 0 END) AS second_excess_minor FROM t0 l LEFT JOIN t1 r ON ${l} = ${r}`
  }]
}
const queries=calls=>calls.filter(c=>c.op==='query')
const report=turn=>({queries:queries(turn.calls).length,rowBytes:queries(turn.calls).reduce((n,c)=>n+c.bytes,0),
  nativeMs:queries(turn.calls).reduce((n,c)=>n+(c.nativeMs??0),0),
  allCallsMs:Math.round(turn.calls.reduce((n,c)=>n+c.ms,0)),elapsedMs:Math.round(turn.elapsedMs),
  grants:turn.calls.filter(c=>c.op==='list').length,core:turn.calls.filter(c=>c.op==='relation').length,
  coreBytes:turn.calls.filter(c=>c.op==='relation').reduce((n,c)=>n+c.bytes,0),
  inspections:turn.calls.filter(c=>c.op==='inspect').length,
  catalogBytes:turn.calls.filter(c=>c.catalog).reduce((n,c)=>n+Buffer.byteLength(JSON.stringify(c.catalog)),0),
  peakQueryBytes:queries(turn.calls).reduce((n,c)=>Math.max(n,c.peak??0),0)})

const contained={
  'Child.csv':'ParentRef,ChildId,Amount,Currency\nP1,C1,10,USD\nP1,C2,20,EUR\nP2,C3,30,USD\nP2,C4,40,EUR\n',
  'Parent.csv':'ParentId,Label,Currency\nP1,NorthRegion,USD\nP2,SouthRegion,EUR\nP3,EastRegion,USD\n'
}
const facts=match=>[match.childField.key,match.parentField.key,match.child.rows,match.childField.distinct,match.parent.rows,match.unusedParentKeys]

async function foreignKeyPreview(receipt,invalid,financial,content){
  const desktop=join(root,'apps/desktop'),entry=join(desktop,'foreign-key-preview-fixture.tsx')
  const code=`
import './src/styles.css'
import './src/chat/Chat.css'
import {createRoot} from 'react-dom/client'
import {DataAnswer,DataView} from './src/chat/DataView'
import {readableAnswer} from './src/chat/documentContext'
const root=createRoot(document.getElementById('root'))
window.show=(d,locale,text)=>root.render(<div className="sdChat" dir={locale==='he'?'rtl':'ltr'}>
  <DataAnswer d={d} text={text} locale={locale}/>
  <DataView d={d} locale={locale} sources={[]}/>
</div>)
window.copyOutput=(data,locale,content)=>readableAnswer([], {id:'fixture',role:'assistant',content,data},locale)
`
  const {output}=await build({root:desktop,configFile:false,logLevel:'error',build:{write:false,minify:false,rollupOptions:{input:entry}},
    plugins:[{name:'memory-only-foreign-key',resolveId:id=>id===entry?entry:undefined,load:id=>id===entry?code:undefined}]})
  const files=new Map(output.map(item=>['/'+item.fileName,item.code??item.source]))
  const css=output.find(item=>item.fileName.endsWith('.css')).fileName,js=output.find(item=>item.isEntry).fileName
  files.set('/','<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/'+css+'"><div id="root"></div><script type="module" src="/'+js+'"></script>')
  const browser=await chromium.launch({headless:true,chromiumSandbox:true,
    ...(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'})})
  try{
    for(const locale of ['en','he']){
      const page=await browser.newPage({offline:true,serviceWorkers:'block',locale:locale==='he'?'he-IL':'en-US',viewport:{width:locale==='he'?390:1180,height:760}})
      const errors=[]
      page.on('pageerror',error=>errors.push(error.message))
      await page.route('**/*',route=>{
        const {origin,pathname}=new URL(route.request().url())
        if(origin!=='http://localhost'||!files.has(pathname)){errors.push('Unexpected request '+pathname);return route.abort()}
        return route.fulfill({body:Buffer.from(files.get(pathname)),contentType:pathname==='/'?'text/html':pathname.endsWith('.js')?'application/javascript':
          pathname.endsWith('.css')?'text/css':'application/octet-stream'})
      })
      await page.goto('http://localhost/')
      await page.evaluate(({d,locale,content})=>window.show(d,locale,content),{d:receipt,locale,content})
      await page.locator('.sdDataAnswer').waitFor()
      const copied=await page.evaluate(({d,locale,content})=>window.copyOutput(d,locale,content),{d:receipt,locale,content})
      assert.ok(copied.startsWith(content+'\n\n'))
      assert.ok(copied.includes('| '))
      assert.equal(await page.evaluate(locale=>window.copyOutput(undefined,locale,'Plain conversation.'),locale),'Plain conversation.')
      if(financial){
        const label=locale==='he'?'התאמה כספית מקובצת מלאה':'Complete grouped reconciliation'
        await page.getByText(label,{exact:false}).waitFor()
        const tables=page.locator('.sdDataResult > .sdDataTable')
        assert.equal(await tables.count(),2)
        const values=await tables.nth(0).locator('tbody tr td:nth-child(2)').allInnerTexts()
        assert.deepEqual(values,[financial.childRows,'0',financial.joined,financial.used,financial.unused,financial.actual,financial.expected,
          financial.unusedExpected,financial.difference,financial.absolute,financial.childExcess,financial.parentExcess,financial.equal,financial.different])
        const cells=await tables.nth(1).locator('tbody tr').evaluateAll(rows=>rows.map(row=>[...row.querySelectorAll('td')].map(cell=>cell.textContent)))
        assert.deepEqual(cells,financial.detail)
        assert.match(await page.locator('.sdDataResult > header').nth(1).innerText(),new RegExp(`32.*${financial.detailCount}`))
      }else{
        const label=locale==='he'?'התאמות מפתחות זרים שנצפו':'Observed foreign-key matches'
        await page.getByText(label,{exact:true}).waitFor()
        const row=page.locator('.sdDataResult > .sdDataTable tbody tr')
        const cells=await row.locator('td').allInnerTexts()
        assert.equal(cells.length,8)
        assert.match(cells[0],/Child/)
        assert.match(cells[2],/Parent/)
        assert.deepEqual([cells[1],cells[3],...cells.slice(4)],['ParentRef','ParentId','4','2','3','1'])
      }
      await page.evaluate(({d,locale,content})=>window.show(d,locale,content),{d:invalid,locale,content})
      const warning=financial?locale==='he'?'ראיות ההתאמה הכספית השמורות אינן זמינות להצגה.':'Saved financial reconciliation evidence is unavailable for display.':
        locale==='he'?'ראיות המפתחות הזרים השמורות אינן זמינות להצגה.':'Saved foreign-key evidence is unavailable for display.'
      await page.getByText(warning,{exact:true}).waitFor()
      assert.equal(await page.getByText(warning,{exact:true}).count(),1)
      assert.equal(await page.locator('.sdDataAnswer').count(),0)
      assert.equal(await page.locator('.sdDataResult > .sdDataTable').count(),0)
      assert.equal(await page.evaluate(({d,locale,content})=>window.copyOutput(d,locale,content),{d:invalid,locale,content}),warning)
      assert.deepEqual(errors,[])
      await page.close()
    }
  }finally{await browser.close()}
}

test('foreign-key discovery verifies every child row, unused parent keys, mixed currencies and a safe saved proof on the actual broker',
  {skip:!native,timeout:120000},async()=>{
    const runResult=await run(contained,[discoverForeign,reconcile],'en',{restoreAt:1})
    const result=runResult.turns[0].answer,d=result.data,observed=verifiedForeignKeys(d)
    assert.ok(observed,result.content)
    assert.deepEqual(observed.matches.map(facts),[['ParentRef','ParentId','4','2','3','1']])
    assert.match(result.content,/4 of 4 child rows/)
    assert.match(result.content,/1 unused parent keys/)
    assert.equal(d.verification.relation,undefined)
    assert.ok(queries(runResult.turns[0].calls).every(c=>!(/\b(?:min|max|sum)\s*\(/iu.test(c.sql))))
    assert.equal(runResult.turns[0].calls.filter(c=>c.op==='relation').length,0)
    assert.equal(runResult.turns[1].answer.data,undefined)
    assert.equal(queries(runResult.turns[1].calls).length,0)
    assert.match(runResult.turns[1].answer.content,/After discovering a unique key correspondence/)
    const restored=expand(JSON.parse(JSON.stringify(compact({id:uid(),title:'Observed containment',updated:1,
      messages:runResult.messages,versions:[]})))).messages[1].data
    assert.deepEqual(verifiedForeignKeys(restored),observed)
    const invalid=structuredClone(restored)
    invalid.verification.foreignKey.checked[0][3]='9999'
    assert.equal(verifiedForeignKeys(invalid),undefined)
    const changedName=structuredClone(restored)
    changedName.verification.foreignKey.tables[0].fields[0].key='UnprovenLabel'
    assert.equal(verifiedForeignKeys(changedName),undefined)
    const changedStep=structuredClone(restored)
    changedStep.investigation.steps[2].rows[0][3]='9999'
    assert.equal(verifiedForeignKeys(changedStep),undefined)
    await foreignKeyPreview(restored,changedStep,undefined,result.content)
  })

test('foreign-key candidates work in the reverse physical table order and Hebrew, with ambiguity and no invented business role',
  {skip:!native,timeout:120000},async()=>{
    const reversed=await run({'A-Parent.csv':contained['Parent.csv'],'Z-Child.csv':contained['Child.csv']},heForeign,'he')
    const reverse=verifiedForeignKeys(reversed.answer.data)
    assert.deepEqual(reverse.matches.map(facts),[['ParentRef','ParentId','4','2','3','1']])
    assert.match(reversed.answer.content,/הכלה מבנית/)
    assert.match(reverse.matches[0].child.name,/Z-Child/)
    const constant=await run({'Child.csv':'Ref\nX\nX\nX\n','Parent.csv':'Id,Alias\nX,X\nY,Y\nZ,Z\n'},discoverForeign)
    const matches=verifiedForeignKeys(constant.answer.data).matches
    assert.deepEqual(matches.map(facts),[['Ref','Id','3','1','3','2'],['Ref','Alias','3','1','3','2']])
    assert.match(constant.answer.content,/More than one candidate direction/)
    const equal=await run({'First.csv':'Key\nA\nB\nC\n','Second.csv':'Code\nC\nA\nB\n'},discoverForeign)
    assert.deepEqual(verifiedForeignKeys(equal.answer.data).matches.map(facts),
      [['Key','Code','3','3','3','0'],['Code','Key','3','3','3','0']])
  })

test('foreign-key discovery excludes partial overlap, blank or duplicate parent keys and coercion; failed checks publish no proof',
  {skip:!native,timeout:120000},async()=>{
    for(const files of [
      {'Child.csv':'Ref\nA\nB\nQ\n','Parent.csv':'Key\nA\nB\nC\n'},
      {'Child.csv':'Ref\nX\n" "\nX\n','Parent.csv':'Key\nX\nY\n'},
      {'Child.csv':'Ref\nX\nX\n','Parent.csv':'Key\nX\nX\nY\n'},
      {'Child.csv':'Ref\nX\nX\n','Parent.csv':'Key,Label\nX,one\n,empty\nY,two\n'},
      {'Child.xlsx':{kind:'xlsx',rows:[['Ref'],[1],[1],[2]]},
        'Parent.xlsx':{kind:'xlsx',rows:[['Key'],['001'],['002'],['003']]}}
    ]){
      const result=await run(files,discoverForeign)
      assert.ok(result.answer.data,result.answer.content)
      assert.deepEqual(verifiedForeignKeys(result.answer.data).matches,[])
    }
    for(const tamperForeign of ['alias','count']){
      const altered=await run(contained,discoverForeign,'en',{tamperForeign})
      assert.equal(altered.answer.data?.verification?.foreignKey,undefined)
    }
    for(const options of [{changeAt:1},{revoked:true}]){
      const ended=await run(contained,[discoverForeign,discoverForeign],'en',options)
      assert.ok(ended.turns[0].answer.data?.verification?.foreignKey)
      assert.equal(ended.answer.data?.verification?.foreignKey,undefined)
    }
  })

test('complete bounded foreign-key discovery checks all 128 eligible directions rather than stopping after 64',
  {skip:!native,timeout:120000},async()=>{
    const rows='\n'+Array(8).fill('one').join(',')+'\n'+Array(8).fill('two').join(',')+'\n'
    const make=prefix=>Array.from({length:8},(_,i)=>prefix+i).join(',')+rows
    const result=await run({'Left.csv':make('L'),'Right.csv':make('R')},discoverForeign)
    const observed=verifiedForeignKeys(result.answer.data)
    assert.ok(observed,result.answer.content)
    assert.equal(observed.candidates,128)
    assert.equal(observed.matches.length,128)
    const proof=result.answer.data.verification.foreignKey,operations=queries(result.calls)
    assert.equal(proof.version,3)
    assert.equal(proof.checked.length,128)
    assert.equal(operations.length,3)
    const streamed=operations.filter(c=>!!c.program)
    assert.equal(streamed.length,1)
    assert.equal(streamed[0].programMode,'stream')
    assert.equal(streamed[0].inputRows,'4')
    assert.equal(operations.filter(c=>c.sql?.startsWith('WITH pooled_domain AS MATERIALIZED')).length,0)
    assert.equal(operations.filter(c=>/ LEFT JOIN /u.test(c.sql)).length,0)
    assert.match(result.answer.content,/128 complete foreign-key containments/)
  })

function groupedFinanceFixture(variant='correct',parentCount=45){
  const parents=Array.from({length:parentCount},(_,i)=>({key:`INV-${String(i).padStart(3,'0')}`,
    expected:i===0?9007199254740993n:i===1||i===5?0n:BigInt(100+i*3)*(i%13===0?-1n:1n)}))
  if(variant==='export'){
    parents[0].key='1.0';parents[3].key='  prefixed | key  ';parents[4].key='=1+2';parents[5].key='0005';parents[6].key='A$|*[x]'
  }
  const children=parents.flatMap(({key,expected},i)=>{
    if(i>0&&i%5===0)return []
    const total=i===1?0n:i===2?expected:expected+BigInt(i%2?13:-9)
    return [{key,amount:total+7n,currency:'USD',id:`TR-${i}-A`},{key,amount:-7n,currency:'USD',id:`TR-${i}-B`}]
  })
  if(variant==='orphan')children[0].key='MISSING'
  if(variant==='duplicate')parents.push({...parents[0]})
  if(variant==='currency')children[0].currency='EUR'
  if(variant==='overflow')for(const payment of children.slice(0,3))payment.amount=90000000000000000000000000000000000000n
  const line=values=>values.map(value=>{
    const raw=String(value)
    return /[",\r\n]|^\s|\s$/u.test(raw)?'"'+raw.replaceAll('"','""')+'"':raw
  }).join(',')
  const files={'A-Expected obligations.csv':'InvoiceId,AliasKey,ExpectedMinor,CCY\n'+parents.map(p=>line([p.key,p.key,p.expected,'USD'])).join('\n')+'\n',
    'Z-Received payments.csv':'InvoiceRef,ReceiptId,PaidMinor,Currency\n'+children.map((p,i)=>line([p.key,p.id,i===0&&variant==='fractional'?'1.5':i===0&&variant==='null'?'':p.amount,p.currency])).join('\n')+'\n'}
  return {files,parents,children}
}

function groupedFinanceReference({parents,children}){
  const groups=new Map()
  for(const payment of children){
    const prior=groups.get(payment.key)??{rows:0n,sum:0n}
    groups.set(payment.key,{rows:prior.rows+1n,sum:prior.sum+payment.amount})
  }
  const result={joined:BigInt(parents.length),childRows:BigInt(children.length),used:0n,unused:0n,actual:0n,expected:0n,unusedExpected:0n,
    difference:0n,equal:0n,different:0n,absolute:0n,childExcess:0n,parentExcess:0n,detailCount:0n}
  const detail=[]
  for(const parent of parents){
    const group=groups.get(parent.key)??{rows:0n,sum:0n},delta=group.sum-parent.expected
    result.actual+=group.sum;result.expected+=parent.expected;result.difference+=delta
    if(group.rows===0n){result.unused++;result.unusedExpected+=parent.expected}else result.used++
    if(delta===0n)result.equal++;else result.different++
    if(delta>0n)result.childExcess+=delta;else result.parentExcess-=delta
    result.absolute+=delta<0n?-delta:delta
    if(delta!==0n||group.rows===0n)detail.push([parent.key,...[group.rows,group.sum,parent.expected,delta].map(String)])
  }
  result.detailCount=BigInt(detail.length)
  return {...Object.fromEntries(Object.entries(result).map(([k,v])=>[k,String(v)])),detail:detail.sort((a,b)=>Buffer.compare(Buffer.from(a[0]),Buffer.from(b[0]))).slice(0,32)}
}

function groupedFinanceCommand(locale='en',variant='correct'){
  return turns=>{
    const matches=verifiedForeignKeys(turns[0].answer.data)?.matches??[]
    const match=matches.find(m=>m.childField.key==='InvoiceRef'&&m.parentField.key==='InvoiceId')
    const child=match?.child.name??'Z-Received payments.csv',parent=match?.parent.name??'A-Expected obligations.csv'
    const key=variant==='wrong-key'?'ReceiptId':'InvoiceRef'
    if(variant==='wrong-direction')return `Reconcile child ${JSON.stringify(parent)} key "InvoiceId" amount "ExpectedMinor" currency field "CCY" with parent ${JSON.stringify(child)} key "InvoiceRef" expected amount "PaidMinor" currency field "Currency" using the discovered foreign key in USD minor units across all rows`
    const template=locale==='he'?foreignReconcileHe:foreignReconcileEn
    return template.replace('"Payments.csv"',JSON.stringify(child)).replace('"Invoices.csv"',JSON.stringify(parent)).replace('"InvoiceRef"',JSON.stringify(key))
  }
}

test('grouped foreign-key reconciliation counts each parent once, verifies signed totals and bounded detail after restoration on the actual broker',
  {skip:!native,timeout:120000},async()=>{
    const fixture=groupedFinanceFixture(),reference=groupedFinanceReference(fixture)
    const result=await run(fixture.files,[discoverForeign,groupedFinanceCommand()],'en',{restoreAt:1}),d=result.answer.data
    assert.ok(d,result.answer.content)
    const observed=verifiedForeignReconciliation(d)
    assert.ok(observed,result.answer.content)
    const {proof,...values}=observed
    assert.deepEqual(values,reference)
    assert.equal(proof.acquiredTurn,result.turns[0].questionId)
    assert.equal(proof.child.key,'InvoiceRef');assert.equal(proof.parent.key,'InvoiceId')
    assert.equal(verifiedForeignKeys(result.turns[0].answer.data).matches.filter(m=>m.childField.key==='InvoiceRef').length,2)
    assert.equal(d.verification.relation,undefined);assert.equal(d.verification.foreignKey,undefined)
    const operations=queries(result.turns[1].calls)
    assert.equal(proof.version,2)
    assert.equal(operations.length,3)
    assert.match(operations[1].sql,/LEFT JOIN.*InvoiceRef.*InvoiceId/u)
    assert.match(operations[2].sql,/LEFT JOIN \(SELECT .*GROUP BY/u)
    assert.match(operations[2].sql,/WITH joined_money AS MATERIALIZED/u)
    assert.match(operations[2].sql,/ORDER BY parent_key LIMIT 32/u)
    assert.ok(BigInt(reference.actual)>2n**53n)
    assert.ok(BigInt(reference.detailCount)>32n)
    assert.ok(reference.detail.some(row=>row[1]==='0'&&row[3]==='0'))
    assert.ok(reference.detail.some(row=>row[1]==='0'&&row[3]!=='0'))
    assert.match(result.answer.content,/0 unmatched/)
    assert.match(result.answer.content,/including|included/u)
    assert.equal(result.turns[1].calls.filter(c=>c.op==='relation').length,0)
    const restored=expand(JSON.parse(JSON.stringify(compact({id:uid(),title:'Grouped source reconciliation',updated:1,
      messages:result.messages,versions:[]})))).messages[3].data
    assert.deepEqual(verifiedForeignReconciliation(restored),observed)
    const reordered=JSON.parse(JSON.stringify(restored,(_,value)=>value&&typeof value==='object'&&!Array.isArray(value)?
      Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]])):value))
    assert.deepEqual(verifiedForeignReconciliation(reordered),observed)
    assert.deepEqual(reordered.investigation.steps.map(step=>step.operationKey),restored.investigation.steps.map(step=>step.operationKey))
    assert.equal(reordered.investigation.steps[0].operationKey,JSON.stringify(['foreign_reconciliation','profile',proof]))
    const changedReordered=structuredClone(reordered)
    changedReordered.verification.foreignReconciliation.child.amount='Other amount'
    assert.equal(verifiedForeignReconciliation(changedReordered),undefined)
    const forged=structuredClone(restored)
    forged.investigation.steps[2].rows[0][5]='123'
    assert.equal(verifiedForeignReconciliation(forged),undefined)
    const forgedDetail=structuredClone(restored)
    forgedDetail.rows[1][20]='999999'
    assert.equal(verifiedForeignReconciliation(forgedDetail),undefined)
    await foreignKeyPreview(restored,forged,reference,result.answer.content)
  })

test('grouped foreign-key reconciliation handles Hebrew reverse physical ordering and verifies a short complete mismatch report',
  {skip:!native,timeout:120000},async()=>{
    const fixture=groupedFinanceFixture('correct',8),reference=groupedFinanceReference(fixture)
    const result=await run(fixture.files,[heForeign,groupedFinanceCommand('he')],'he',{restoreAt:1})
    assert.ok(result.answer.data,result.answer.content)
    const {proof,...values}=verifiedForeignReconciliation(result.answer.data)
    assert.deepEqual(values,reference)
    assert.match(proof.child.name,/Z-Received/u);assert.match(proof.parent.name,/A-Expected/u)
    assert.match(result.answer.content,/0 שורות ללא התאמה/)
    assert.equal(values.detail.length,Number(values.detailCount))
    const exact={'Parent.csv':'InvoiceId,ExpectedMinor,CCY\nI1,0,USD\nI2,10,USD\n',
      'Child.csv':'InvoiceRef,PaidMinor,Currency\nI1,-2,USD\nI1,2,USD\nI2,3,USD\nI2,7,USD\n'}
    const noDetail=await run(exact,[discoverForeign,turns=>{
      const match=verifiedForeignKeys(turns[0].answer.data).matches.find(m=>m.childField.key==='InvoiceRef'&&m.parentField.key==='InvoiceId')
      return foreignReconcileEn.replace('"Payments.csv"',JSON.stringify(match.child.name)).replace('"Invoices.csv"',JSON.stringify(match.parent.name))
    }])
    assert.ok(noDetail.answer.data,noDetail.answer.content)
    const cleared=verifiedForeignReconciliation(noDetail.answer.data)
    assert.equal(cleared.detailCount,'0');assert.equal(cleared.different,'0');assert.equal(cleared.unused,'0')
    assert.equal(queries(noDetail.turns[1].calls).length,3)
  })

test('grouped foreign-key reconciliation withholds invalid roles, amounts, containment, stale or forged source authority and inconsistent evidence',
  {skip:!native,timeout:120000},async()=>{
    const fixture=groupedFinanceFixture('correct',8)
    for(const variant of ['wrong-key','wrong-direction']){
      const result=await run(fixture.files,[discoverForeign,groupedFinanceCommand('en',variant)])
      assert.equal(result.answer.data,undefined,result.answer.content)
      assert.equal(queries(result.turns[1].calls).length,0)
    }
    for(const variant of ['orphan','duplicate','currency','fractional','null','overflow']){
      const files=groupedFinanceFixture(variant,8).files,result=await run(files,[discoverForeign,groupedFinanceCommand()])
      assert.ok(result.turns[0].answer.data,result.turns[0].answer.content)
      assert.equal(result.answer.data,undefined,result.answer.content)
    }
    for(const options of [{changeAt:1},{revoked:true},{forgeForeign:true},{foreign:true},{tamperForeignMoney:true}]){
      const result=await run(fixture.files,[discoverForeign,groupedFinanceCommand()],'en',options)
      assert.equal(result.answer.data,undefined,result.answer.content)
    }
    const noPrior=await run(fixture.files,foreignReconcileEn)
    assert.equal(noPrior.answer.data,undefined)
    assert.equal(queries(noPrior.calls).length,0)
  })

function typedHugeIntFinanceFixture(variant){
  const maximum=(1n<<127n)-1n
  const obligations=variant==='huge-source-overflow'?[0n,0n]:variant==='huge-delta-overflow'?[-1n,1n]:[maximum-3n,0n]
  const amounts=variant==='huge-source-overflow'?[maximum,1n,0n]:variant==='huge-delta-overflow'?[maximum,0n,-maximum]:[maximum-2n,0n,1n]
  const parents=obligations.map((expected,i)=>({key:`I${i+1}`,expected})),children=amounts.map((amount,i)=>({key:i<2?'I1':'I2',amount}))
  const temp=realpathSync(mkdtempSync(join(tmpdir(),'souldex-relation-huge-'))),path=join(temp,'exact-ledger.duckdb')
  try{
    execFileSync(officePython,['-IBS','-c',`import json,sys
sys.path.append(sys.argv[1]);import duckdb
data=json.load(sys.stdin); db=duckdb.connect(sys.argv[2]); db.execute("CREATE TABLE obligations(InvoiceId VARCHAR, ExpectedMinor HUGEINT, CCY VARCHAR)")
db.execute("CREATE TABLE payments(InvoiceRef VARCHAR, PaidMinor HUGEINT, Currency VARCHAR)")
db.executemany("INSERT INTO obligations VALUES (?,CAST(? AS HUGEINT),'USD')",data['parents'])
db.executemany("INSERT INTO payments VALUES (?,CAST(? AS HUGEINT),'USD')",data['children'])
db.close()`,join(root,'.private/data-1'),path],{input:JSON.stringify({parents:parents.map(row=>[row.key,String(row.expected)]),
      children:children.map(row=>[row.key,String(row.amount)])}),timeout:10000})
    return {files:{'exact-ledger.duckdb':readFileSync(path)},parents,children}
  }finally{rmSync(temp,{recursive:true,force:true})}
}

test('grouped foreign-key reconciliation admits exact native HUGEINT boundaries and refuses source or per-parent arithmetic overflow',
  {skip:!native,timeout:120000},async()=>{
    for(const variant of ['huge-safe','huge-source-overflow','huge-delta-overflow']){
      const fixture=typedHugeIntFinanceFixture(variant),reference=groupedFinanceReference(fixture)
      const result=await run(fixture.files,[discoverForeign,groupedFinanceCommand()])
      assert.ok(verifiedForeignKeys(result.turns[0].answer.data)?.matches.some(m=>m.childField.key==='InvoiceRef'&&m.parentField.key==='InvoiceId'))
      const catalog=result.turns[1].calls.find(c=>c.op==='inspect').catalog.tables
      assert.equal(catalog.find(t=>t.name.includes('payments')).columns.find(c=>c.name==='PaidMinor').type,'HUGEINT')
      assert.equal(catalog.find(t=>t.name.includes('obligations')).columns.find(c=>c.name==='ExpectedMinor').type,'HUGEINT')
      const measured=queries(result.turns[1].calls)
      if(variant==='huge-safe'){
        assert.ok(result.answer.data,result.answer.content)
        const {proof,...values}=verifiedForeignReconciliation(result.answer.data)
        assert.deepEqual(values,reference)
        assert.equal(proof.child.amountType,'HUGEINT');assert.equal(proof.parent.amountType,'HUGEINT')
        assert.equal(measured.length,3)
      }else{
        assert.equal(result.answer.data,undefined,result.answer.content)
        const failed=measured.at(-1)
        assert.match(failed.error,/^data_(?:types|numeric|sql_type)$/u)
        if(variant==='huge-source-overflow')assert.equal(measured.length,1)
        else{
          assert.equal(measured.length,3)
          assert.deepEqual(measured[0].rows.map(row=>row[5]),['0','0'])
          assert.deepEqual(measured[1].rows,[['3','3']])
          assert.match(failed.sql,/parent_joined/u)
        }
      }
    }
  })

async function exactWorkbookPreview(writing,source,reference,fallback){
  const desktop=join(root,'apps/desktop'),entry=join(desktop,'grouped-export-preview-fixture.tsx')
  const code=`
import './src/styles.css'
import './src/chat/Chat.css'
import {createRoot} from 'react-dom/client'
import {WritingPane} from './src/chat/Writing'
const root=createRoot(document.getElementById('root'))
window.calls=[];window.actions=[]
window.__TAURI_INTERNALS__={invoke:(command,{message})=>{
  window.calls.push([command,message]);const d=window.doc
  if(command!=='studio'||message.op!=='read_saved_office'||message.id!==d.owner||message.version!==d.id||message.hash!==d.hash||message.format!==d.format||!window.source)return Promise.reject(Error('studio_office_source'))
  return Promise.resolve({...window.source,bytes:d.bytes})
}}
window.show=(doc,locale,source)=>{
  window.doc=doc;window.source=source
  const controller={active:{messages:[{role:'assistant',state:'done',writing:doc}]},busy:false,revealWriting:async d=>{window.actions.push([d.id,d.hash]);return true}}
  root.render(<div className="sdChat" dir={locale==='he'?'rtl':'ltr'}><WritingPane doc={doc} controller={controller} locale={locale}/></div>)
}
`
  const {output}=await build({root:desktop,configFile:false,logLevel:'error',build:{write:false,minify:false,rollupOptions:{input:entry}},
    plugins:[{name:'memory-only-grouped-export',resolveId:id=>id===entry?entry:undefined,load:id=>id===entry?code:undefined}]})
  const files=new Map(output.map(item=>['/'+item.fileName,item.code??item.source]))
  const css=output.find(item=>item.fileName.endsWith('.css')).fileName,js=output.find(item=>item.isEntry).fileName
  files.set('/','<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/'+css+'"><div id="root"></div><script type="module" src="/'+js+'"></script>')
  const browser=await chromium.launch({headless:true,chromiumSandbox:true,
    ...(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'})})
  try{
    for(const locale of ['en','he']){
      const page=await browser.newPage({offline:true,serviceWorkers:'block',locale:locale==='he'?'he-IL':'en-US',viewport:{width:locale==='he'?390:1180,height:760}})
      const errors=[];page.on('pageerror',error=>errors.push(error.message))
      await page.route('**/*',route=>{
        const {origin,pathname}=new URL(route.request().url())
        if(origin!=='http://localhost'||!files.has(pathname)){errors.push(pathname);return route.abort()}
        return route.fulfill({body:Buffer.from(files.get(pathname)),contentType:pathname==='/'?'text/html':pathname.endsWith('.js')?'application/javascript':
          pathname.endsWith('.css')?'text/css':'application/octet-stream'})
      })
      await page.goto('http://localhost/')
      await page.evaluate(({doc,locale,source})=>window.show(doc,locale,source),{doc:locale==='he'?fallback:writing,locale,source})
      const verified=page.locator('.sdOfficeSourceCells');await verified.waitFor()
      assert.equal(await page.locator('.sdWorkbook').count(),0)
      assert.ok((await verified.locator('td').allTextContents()).includes(reference.actual))
      const picker=page.getByRole('combobox',{name:locale==='he'?'גיליון':'Worksheet'})
      await picker.selectOption('1')
      const cells=await verified.locator('td').allTextContents()
      for(const key of ['1.0','  prefixed | key  ','=1+2','0005','A$|*[x]'])assert.ok(cells.includes(key),`Missing extracted key ${key}`)
      assert.equal(await verified.locator('[data-calculated="true"]').count(),0)
      await page.getByRole('button',{name:locale==='he'?'הצגה ב־Finder':'Show in Finder'}).click()
      assert.deepEqual(await page.evaluate(()=>window.actions),[[writing.id,writing.hash]])
      assert.deepEqual(await page.evaluate(()=>window.calls),[['studio',{op:'read_saved_office',id:writing.owner,version:writing.id,hash:writing.hash,format:'xlsx'}]])
      await page.evaluate(({doc,locale})=>window.show({...doc,hash:'0'.repeat(64)},locale,undefined),{doc:writing,locale})
      await page.getByRole('alert').waitFor()
      assert.equal(await verified.count(),0);assert.deepEqual(errors,[])
      await page.close()
    }
  }finally{await browser.close()}
}

async function inspectGroupedExport(writing,artifact,chat,reference,locale,format){
  const observed=verifiedForeignReconciliation(chat.messages.at(-1).data),{proof,...actual}=observed
  assert.deepEqual(actual,reference)
  assert.equal(writing.format,format);assert.equal(writing.owner,chat.id)
  assert.equal(chat.messages.at(-1).data.pendingReport,undefined)
  const xml=JSON.parse(execFileSync(officePython,['-IBS',join(root,'apps/desktop/tests/fixtures/grouped-reconciliation-report.py'),artifact],{encoding:'utf8',timeout:5000}))
  assert.equal(xml.sha256,writing.hash);assert.equal(xml.bytes,writing.bytes)
  const expectedValues=[proof.currency,chat.messages.at(-1).data.version,proof.child.name,proof.child.key,proof.child.amount,proof.child.currencyField,
    proof.parent.name,proof.parent.key,proof.parent.amount,proof.parent.currencyField,reference.childRows,'0',reference.joined,reference.used,reference.unused,
    reference.actual,reference.expected,reference.unusedExpected,reference.difference,reference.absolute,reference.childExcess,reference.parentExcess,
    reference.equal,reference.different,reference.detailCount,String(reference.detail.length)]
  if(format==='docx'){
    assert.equal(xml.tables.length,2)
    assert.deepEqual(xml.tables[0].slice(1).map(row=>row[1]),expectedValues)
    assert.deepEqual(xml.tables[1].slice(1),reference.detail)
    assert.equal(xml.rtl_tables,locale==='he'?2:0)
    assert.ok(xml.paragraphs.some(text=>text.includes(String(reference.detail.length))&&text.includes(reference.detailCount)))
    return {xml,actual,restored:true}
  }
  assert.equal(writing.officePreview,'exact');assert.equal(usesSourceOfficePreview(writing),true)
  assert.equal(xml.sheets.length,3);assert.equal(xml.formula_count,0);assert.deepEqual(xml.charts,[])
  const [summary,detail,notes]=xml.sheets
  for(const sheet of xml.sheets)assert.ok(Object.values(sheet.cells).every(cell=>cell.kind==='s'&&cell.formula===null))
  assert.deepEqual(expectedValues.map((_,i)=>summary.cells['B'+(i+4)].value),expectedValues)
  assert.deepEqual(reference.detail.map((_,i)=>['A','B','C','D','E'].map(col=>detail.cells[col+(i+4)].value)),reference.detail)
  assert.ok(Object.values(notes.cells).some(cell=>cell.value.includes(String(reference.detail.length))&&cell.value.includes(reference.detailCount)))
  const read=await readOfficeSource(writing)
  assert.equal(read.sections.length,3)
  for(const [i,section] of read.sections.entries()){
    const extracted=sourceWorksheet(section)
    assert.deepEqual(extracted.cells.map(({address,value,calculated})=>[address,value,calculated]),
      Object.entries(xml.sheets[i].cells).map(([address,cell])=>[address,cell.value,false]))
  }
  await assert.rejects(readOfficeSource({...writing,hash:'0'.repeat(64)}),/writing_office_saved/u)
  const altered=structuredClone(chat);altered.messages.at(-1).writing.officePreview='generated'
  const fallback=expand(altered).messages.at(-1).writing
  assert.equal(fallback.officePreview,undefined);assert.equal(usesSourceOfficePreview(fallback),true)
  assert.deepEqual(await readOfficeSource(fallback),read)
  delete altered.messages.at(-1).data
  const ordinary=expand(altered).messages.at(-1).writing
  assert.equal(ordinary.officePreview,'generated');assert.equal(usesSourceOfficePreview(ordinary),false)
  await exactWorkbookPreview(writing,read,reference,fallback)
  return {xml,actual,restored:true,extracted:read,forgedMarkerUsedVerifiedSource:true}
}

test('grouped reconciliation exports an exact editable native workbook with full summary, literal keys and verified restored source preview',
  {skip:!native,timeout:120000},async()=>{
    const fixture=groupedFinanceFixture('export'),reference=groupedFinanceReference(fixture)
    const result=await run(fixture.files,[discoverForeign,groupedFinanceCommand(),'Export this grouped reconciliation as Excel'],'en',{
      exportReport:true,reopenAt:2,inspectWriting:(writing,artifact,c)=>inspectGroupedExport(writing,artifact,c,reference,'en','xlsx')})
    assert.ok(result.answer.writing,result.answer.content)
    assert.equal(result.answer.data.verification.foreignReconciliation.version,2)
    assert.match(result.turns[1].answer.content,/Export this grouped reconciliation as Excel/u)
    const exportCalls=result.turns[2].calls
    assert.ok(exportCalls.some(call=>call.op==='list')&&exportCalls.some(call=>call.op==='write_staged_report'))
    assert.equal(queries(exportCalls).length,0);assert.equal(exportCalls.filter(c=>c.op==='relation').length,0)
    const write=exportCalls.find(c=>c.op==='write_staged_report')
    assert.ok(write.blocks.filter(b=>b.kind==='table').every(b=>b.exactText===true))
    assert.equal(result.turns[2].stages[0].state,'committed')
    assert.equal(result.turns[2].stages[0].proofVersion,2)
    assert.equal(result.turns[2].stages[0].actual,result.answer.writing.hash)
    assert.ok(result.inspection.restored)
  })

test('grouped reconciliation resumes a verified editable Hebrew Word export after native save and journal restart without repeating analysis or writing',
  {skip:!native,timeout:120000},async()=>{
    const fixture=groupedFinanceFixture('export'),reference=groupedFinanceReference(fixture)
    const result=await run(fixture.files,[heForeign,groupedFinanceCommand('he'),'ייצא את ההתאמה המקובצת לוורד','המשך'],'he',{
      exportReport:true,failReportVerification:true,reopenAt:3,inspectWriting:(writing,artifact,c)=>inspectGroupedExport(writing,artifact,c,reference,'he','docx')})
    const pending=result.turns[2].answer.data?.pendingReport
    assert.match(result.turns[1].answer.content,/ייצא את ההתאמה המקובצת לוורד/u)
    assert.ok(pending?.artifact,result.turns[2].answer.content);assert.equal(result.turns[2].answer.writing,undefined)
    assert.ok(result.answer.writing,result.answer.content)
    assert.equal(result.answer.writing.id,pending.artifact.id);assert.equal(result.answer.writing.hash,pending.artifact.hash)
    assert.equal(result.turns[2].calls.filter(c=>c.op==='write_staged_report').length,1)
    assert.equal(result.turns[3].calls.filter(c=>c.op==='write_staged_report').length,0)
    assert.equal(result.turns[3].calls.filter(c=>c.op==='recover_staged_report').length,1)
    assert.equal(result.turns[2].stages[0].state,'active')
    assert.equal(result.turns[3].stages[0].state,'committed')
    assert.equal(result.turns[2].stages[0].proofVersion,2);assert.equal(result.turns[3].stages[0].proofVersion,2)
    assert.equal(queries(result.turns[2].calls).length+queries(result.turns[3].calls).length,0)
    assert.ok(result.inspection.restored)
  })

test('grouped report accepts the exact v2 split receipt after an explicit native combined-query capability refusal',
  {skip:!native,timeout:120000},async()=>{
    const fixture=groupedFinanceFixture('correct',8),reference=groupedFinanceReference(fixture)
    const result=await run(fixture.files,[discoverForeign,groupedFinanceCommand(),'Save the verified grouped reconciliation as editable Word'],'en',{
      exportReport:true,forceGroupedSplit:true,inspectWriting:(writing,artifact,c)=>inspectGroupedExport(writing,artifact,c,reference,'en','docx')})
    const receipt=result.turns[1].answer.data
    assert.equal(receipt?.verification.foreignReconciliation.version,2)
    assert.equal(receipt.investigation.steps.length,4)
    assert.equal(queries(result.turns[1].calls).find(q=>q.error)?.error,'data_sql_complex')
    assert.ok(result.answer.writing,result.answer.content)
    assert.equal(result.turns[2].stages[0].proofVersion,2);assert.equal(result.turns[2].stages[0].state,'committed')
    assert.equal(queries(result.turns[2].calls).length,0);assert.ok(result.inspection.restored)
  })

test('grouped reconciliation export refuses absent, detached, changed, revoked or corrupted authority and withholds a file when revocation races publication',
  {skip:!native,timeout:120000},async()=>{
    const fixture=groupedFinanceFixture('correct',8),exportCommand='Export this grouped reconciliation as Excel'
    for(const options of [{detachAt:2},{changeAt:2},{revokeAt:2},{forgeGroupedAt:2},{revokeAfterWrite:true},{revokeBeforeCommit:true},{forgeFinalVersion:true}]){
      const result=await run(fixture.files,[discoverForeign,groupedFinanceCommand(),exportCommand],'en',{exportReport:true,...options})
      assert.equal(result.answer.writing,undefined,result.answer.content)
      assert.equal(result.answer.data,undefined,result.answer.content)
      const exportCalls=result.turns[2].calls
      assert.equal(queries(exportCalls).length,0)
      assert.equal(exportCalls.filter(c=>c.op==='write_staged_report').length,options.revokeAfterWrite||options.revokeBeforeCommit||options.forgeFinalVersion?1:0)
      if(options.revokeAt||options.revokeAfterWrite)assert.ok(exportCalls.some(c=>c.op==='list'&&c.error==='data_expired'))
      if(options.revokeAfterWrite||options.revokeBeforeCommit||options.forgeFinalVersion){
        assert.equal(result.answer.reportAbandoned,true)
        assert.equal(result.turns[2].resume,undefined)
        const [stage]=result.turns[2].stages
        assert.equal(stage.state,'retired');assert.equal(stage.attempts,1);assert.equal(stage.exists,false);assert.equal(stage.folderExists,false)
        assert.equal(stage.proofVersion,2)
      }
    }
    const missing=await run(fixture.files,exportCommand,'en',{exportReport:true})
    assert.equal(missing.answer.writing,undefined);assert.equal(missing.answer.data,undefined)
    assert.equal(queries(missing.calls).length,0);assert.equal(missing.calls.filter(c=>c.op==='write_staged_report').length,0)
  })

test('grouped report recovers the exact native file after restart when the original write receipt never reached the renderer',
  {skip:!native,timeout:120000},async()=>{
    const fixture=groupedFinanceFixture('export'),reference=groupedFinanceReference(fixture)
    const result=await run(fixture.files,[discoverForeign,groupedFinanceCommand(),'Export this grouped reconciliation as Excel','Continue'],'en',{
      exportReport:true,loseStageReceipt:true,reopenAt:3,stageReplay:true,
      inspectWriting:(writing,artifact,c)=>inspectGroupedExport(writing,artifact,c,reference,'en','xlsx')})
    const paused=result.turns[2],finished=result.turns[3],stage=paused.answer.data?.pendingReport?.stage
    assert.ok(stage,paused.answer.content);assert.equal(paused.answer.data.pendingReport.artifact,undefined)
    assert.equal(paused.answer.writing,undefined);assert.equal(paused.resume,'report')
    assert.equal(paused.stages[0].state,'active');assert.equal(paused.stages[0].actual,paused.stages[0].hash)
    assert.equal(stage.id,paused.stages[0].id)
    assert.equal(finished.calls.filter(c=>c.op==='write_staged_report').length,0)
    assert.equal(finished.calls.filter(c=>c.op==='recover_staged_report').length,1)
    assert.equal(queries(finished.calls).length,0)
    assert.equal(finished.answer.writing?.id,stage.id);assert.equal(finished.answer.writing?.hash,paused.stages[0].hash)
    assert.equal(finished.stages[0].state,'committed');assert.equal(finished.stages[0].actual,paused.stages[0].actual)
  })

test('grouped report abandonment removes only its marked unpublished file while committed and ordinary editable files survive restart',
  {skip:!native,timeout:120000},async()=>{
    const fixture=groupedFinanceFixture('correct',8),command='Export this grouped reconciliation as Excel'
    const result=await run(fixture.files,[discoverForeign,groupedFinanceCommand(),command,discoverForeign,groupedFinanceCommand(),command,discoverForeign],
      'en',{exportReport:true,failReportVerificationAt:2,ordinaryArtifact:true,stageReplay:true})
    const committed=result.turns[2].stages[0],pending=result.turns[5].stages[1],final=result.turns[6]
    assert.equal(committed.state,'committed');assert.equal(committed.actual,committed.hash)
    assert.equal(pending.state,'active');assert.equal(pending.actual,pending.hash)
    assert.equal(result.turns[5].resume,'report');assert.equal(final.resume,undefined)
    assert.deepEqual(final.stages[0],committed)
    assert.equal(final.stages[1].state,'retired');assert.equal(final.stages[1].attempts,1)
    assert.equal(final.stages[1].exists,false);assert.equal(final.stages[1].folderExists,false)
    assert.equal(result.ordinary.actual,result.ordinary.hash)
  })

test('grouped report abandonment retains changed bytes, forged receipts, invalid markers and extra file contents',
  {skip:!native,timeout:120000},async()=>{
    const fixture=groupedFinanceFixture('correct',8)
    for(const variant of ['bytes','marker','extra','hardlink','symlink']){
      const result=await run(fixture.files,[discoverForeign,groupedFinanceCommand(),'Export this grouped reconciliation as Excel',discoverForeign],
        'en',{exportReport:true,failReportVerification:true,tamperStageAt:3,tamperStage:variant,stageReplay:!['hardlink','symlink'].includes(variant)})
      const pending=result.turns[2].stages[0],blocked=result.turns[3].stages[0]
      assert.equal(pending.state,'active');assert.equal(blocked.state,'blocked')
      assert.equal(blocked.attempts,1);assert.equal(blocked.exists,true);assert.equal(blocked.folderExists,true)
      assert.equal(blocked.error,'studio_document_changed')
      if(variant==='bytes')assert.notEqual(blocked.actual,pending.hash)
      else assert.equal(blocked.actual,pending.hash)
      if(variant==='extra')assert.ok(blocked.entries.includes('unrelated.txt'))
      if(variant==='hardlink')assert.equal(blocked.links,2)
      if(variant==='symlink')assert.equal(blocked.symlink,true)
      assert.equal(result.answer.writing,undefined)
    }
  })

test('discovers unfamiliar exact key domains and reconciles all rows beyond the bounded preview on the real local broker',
  {skip:!native,timeout:120000},async t=>{
    const population=8192,{files,left,right}=fixture(population,'large'),a=await run(files,[discover,reconcile,'What did SOUL do here?'])
    const proof=a.turns[0].answer.data?.verification?.relation
    assert.ok(proof,a.turns[0].answer.content+' '+JSON.stringify(a.calls))
    assert.equal(proof.left.key,'InvoiceToken');assert.equal(proof.right.key,'SettlementReference')
    assert.equal(proof.population,String(population));assert.equal(proof.candidates,2)
    assert.equal(a.turns[0].calls.filter(c=>c.op==='relation').length,2)
    const d=a.turns[1].answer.data
    assert.ok(d?.verification?.relation?.reused,a.turns[1].answer.content+' '+JSON.stringify(a.calls))
    assert.equal(d.verification.relation.reconciliation.currency,'USD')
    assert.deepEqual(d.rows,[reference(left,right)])
    assert.ok(BigInt(d.rows[0][3])>BigInt(Number.MAX_SAFE_INTEGER))
    assert.equal(queries(a.turns[1].calls).length,2)
    assert.equal(a.turns[1].calls.filter(c=>['inspect','relation'].includes(c.op)).length,0)
    assert.match(a.answer.content,/reused the exact verified key correspondence/u)
    assert.match(a.answer.content,/signed and absolute difference identities/u)
    assert.equal(queries(a.turns[2].calls).length,0)
    // Independent full raw-value set reference establishes key selection.
    const truePairs=[]
    for(let i=0;i<4;i++)for(let j=0;j<4;j++){
      const l=new Set(left.map(row=>row[i])),r=new Set(right.map(row=>row[j]))
      if(l.size===left.length&&r.size===right.length&&[...l].every(v=>r.has(v)))truePairs.push([i,j])
    }
    assert.deepEqual(truePairs,[[0,0]])
    // An equivalent conventional SQL path can use the same profiles,
    // complete domain checks, independently summed amounts and join proof.
    // Its candidates and selected key are derived from its own native
    // profile/overlap receipts, without using the SOUL plan or result.
    const headers=Object.values(files).map(content=>content.split('\n')[0].split(','))
    const baseline=await run(files,conventional(...headers))
    for(const [i,turn] of baseline.turns.entries())assert.deepEqual(turn.answer.data?.rows,queries(a.calls)[i].rows,turn.answer.content)
    const raw=await run(files,['SELECT "InvoiceToken", "BilledMinor" FROM t0','SELECT "SettlementReference", "PaidMinor" FROM t1'])
    assert.ok(raw.turns.every(turn=>turn.answer.data?.limited&&turn.answer.data.rows.length===100),'raw transfer exceeds bounded preview')
    t.diagnostic(JSON.stringify({discover:report(a.turns[0]),reconcile:report(a.turns[1]),sameInfoSQL:report(baseline),
      rawPreview:report(raw),population,modelCalls:0,allAmountsIndependentlyVerified:true}))
  })

test('withholds ambiguous, nonmatching or incomplete key domains and never pretends a decoy is a verified correspondence',
  {skip:!native,timeout:90000},async()=>{
    const variants=[['ambiguous',/More than one complete exact key correspondence.*2/u],['missing',/No unique complete/u],
      ['duplicate',/No unique complete/u],['blank',/No unique complete/u],['short',/No unique complete/u]]
    for(const [variant,reason] of variants){
      const result=await run(fixture(16,variant).files,discover)
      assert.ok(!result.answer.data?.verification?.relation,result.answer.content)
      assert.match(result.answer.content,reason,variant+' '+JSON.stringify(result.calls))
      if(variant==='ambiguous')assert.match(result.answer.content,/InvoiceToken.*SettlementReference.*RangeDecoy.*CurrentDecoy/u)
      if(variant==='short')assert.equal(queries(result.calls).length,2)
    }
    const corrupt=await run(fixture(16).files,discover,'en',{tamper:true})
    assert.ok(!corrupt.answer.data?.verification?.relation)
    assert.match(corrupt.answer.content,/consistency checks/u)
  })

test('reconciliation verifies integer amount and authored currency, handles source changes, edited history, restored state and opt-out',
  {skip:!native,timeout:120000},async()=>{
    const {files,left,right}=fixture(24),he=await run(files,[heDiscover,heReconcile],'he')
    assert.equal(he.answer.data?.verification?.relation?.reused,true,he.answer.content+' '+JSON.stringify(he.calls))
    assert.deepEqual(he.answer.data?.rows,[reference(left,right)])
    assert.match(he.answer.content,/יחידות משנה/u)
    for(const opt of [{restore:true},{policy:'off'}]){
      const a=await run(files,[discover,reconcile],'en',opt)
      assert.deepEqual(a.answer.data?.rows,[reference(left,right)],a.answer.content)
      assert.equal(a.answer.data?.verification?.relation?.reused,undefined)
      assert.equal(queries(a.turns[1].calls).length,5)
      assert.equal(a.turns[1].calls.filter(c=>c.op==='relation').length,2)
    }
    for(const [opt,reason] of [[{forge:true},/could not be authenticated/u],[{foreign:true},/After discovering a unique key/u],
      [{change:true},/source changed/u],[{revoked:true},/access|expired|no longer/iu]]){
      const a=await run(files,[discover,reconcile],'en',opt)
      assert.ok(!a.answer.data?.verification?.relation,a.answer.content)
      assert.match(a.answer.content,reason)
    }
    for(const tamperAliases of ['totals','joined']){
      const a=await run(files,[discover,reconcile],'en',{tamperAliases})
      assert.ok(!a.answer.data?.verification?.relation,a.answer.content)
      assert.match(a.answer.content,/consistency checks/u)
    }
    const fractional=await run(fixture(24,'fractional').files,[discover,reconcile])
    assert.ok(fractional.turns[0].answer.data?.verification?.relation,fractional.turns[0].answer.content)
    assert.ok(!fractional.answer.data?.verification?.relation,fractional.answer.content)
    assert.match(fractional.answer.content,/noninteger amounts/u)
    const wrong=await run(files,[discover,reconcile.replace('USD','EUR')])
    assert.ok(!wrong.answer.data?.verification?.relation)
    assert.match(wrong.answer.content,/currency different/u)
    const mixed=await run(fixture(24,'currency').files,discover)
    assert.ok(!mixed.answer.data?.verification?.relation)
    assert.match(mixed.answer.content,/could not be verified/u)
    const scoped=await run(files,['SELECT count(*) AS filtered FROM t0 WHERE "BilledMinor" > 10100',discover.replace(' across all rows',''),discover])
    assert.ok(scoped.turns[0].answer.data?.plan.sql,scoped.turns[0].answer.content)
    assert.match(scoped.turns[1].answer.content,/earlier analysis may be restricted/u)
    assert.ok(scoped.answer.data?.verification?.relation,scoped.answer.content)
  })

test('discovers and reconciles exact key domains across an actual Excel workbook and CSV in a selected collection',
  {skip:!native||!existsSync(officePython)||!existsSync(join(officeLibrary,'openpyxl')),timeout:90000},async t=>{
    const {files,left,right}=fixture(137)
    // An ordinary Office writer creates a real worksheet with explicit text
    // identifiers and numeric minor-unit cells. The native data broker must
    // independently parse it and the CSV from the current collection grant.
    const workbook=execFileSync(officePython,['-IBS','-c',`
import io, json, sys
sys.path.append(sys.argv[1])
from openpyxl import Workbook
book = Workbook()
sheet = book.active
sheet.title = 'Invoice Register'
for row in json.load(sys.stdin):
    sheet.append(row)
output = io.BytesIO()
book.save(output)
sys.stdout.buffer.write(output.getvalue())
`,officeLibrary],{input:JSON.stringify([['InvoiceToken','RangeDecoy','BilledMinor','Currency'],...left]),timeout:10000,maxBuffer:4*1024*1024})
    const input={'01-invoices.xlsx':workbook,'02-settlements.csv':files['02-settlements.csv']}
    const a=await run(input,[discover,reconcile])
    const proof=a.turns[0].answer.data?.verification?.relation
    assert.ok(proof,a.turns[0].answer.content+' '+JSON.stringify(a.calls))
    assert.match(proof.left.name,/01-invoices\.xlsx.*Invoice Register/u)
    assert.match(proof.right.name,/02-settlements\.csv/u)
    assert.equal(proof.left.key,'InvoiceToken');assert.equal(proof.right.key,'SettlementReference')
    assert.equal(proof.population,'137');assert.equal(proof.candidates,1)
    const [sheet,csv]=a.calls.find(call=>call.op==='inspect').catalog.tables
    // The numeric decoys have different declared storage types. The
    // discovery family intentionally avoids implicit cross-type coercion.
    assert.notEqual(sheet.columns.find(c=>c.name==='RangeDecoy').type,csv.columns.find(c=>c.name==='CurrentDecoy').type)
    const data=a.answer.data
    assert.ok(data?.verification?.relation?.reused,a.answer.content+' '+JSON.stringify(a.calls))
    assert.deepEqual(data.rows,[reference(left,right)])
    assert.equal(queries(a.turns[1].calls).length,2)
    assert.equal(a.turns[1].calls.filter(c=>['inspect','relation'].includes(c.op)).length,0)
    assert.deepEqual(data.counts?.map(row=>row.rows),['137','137'])
    assert.equal(a.turns[1].calls.filter(c=>c.op==='list').length,2)
    t.diagnostic(JSON.stringify({formats:['xlsx','csv'],populationPerSource:137,discovery:report(a.turns[0]),reconciliation:report(a.turns[1]),modelCalls:0}))
  })

function compoundFixture(groups=128,variant='correct'){
  const left=[],right=[]
  for(let i=0;i<groups*64;i++){
    const group=Math.floor(i/64),region='R'+String(group).padStart(3,'0'),shift='R'+String((group+1)%groups).padStart(3,'0')
    const serial=(i%64+group)%128,billed=i===0?9007199254740993n:BigInt(10000+i%17*137),credit=BigInt(8000+i%19*203)
    left.push([region,serial,billed,credit,'USD'])
    right.push([serial,shift,region,billed+BigInt(i%11-5),credit+BigInt(i%13-6),'USD'])
  }
  if(variant==='ambiguous')for(const row of right)row[1]=row[2]
  if(variant==='duplicate')right[0][2]=right[64][2]
  if(variant==='unrelated')for(const row of right)row[2]='Z'+row[2].slice(1)
  if(variant==='blank')right[0][2]=''
  if(variant==='currency')right[0][5]='EUR'
  if(variant==='fractional')right[0][4]='0.5'
  right.reverse()
  const headers=[['OfficeCode','LocalSequence','BilledMinor','CreditMinor','Currency'],['ReceiptOrdinal','ShuffledOffice','PaidOffice','PaidMinor','RefundMinor','CCY']]
  const files=Object.fromEntries(['01-ledger.csv','02-clearing.csv'].map((file,i)=>[file,headers[i].join(',')+'\n'+[left,right][i].map(row=>row.join(',')).join('\n')+'\n']))
  return {files,left,right,headers}
}
function pairReference(left,right,li,ri){
  const key=(a,b)=>JSON.stringify([a,b]),map=new Map(right.map(row=>[key(row[2],row[0]),BigInt(row[ri])]))
  let a=0n,b=0n,unequal=0n,absolute=0n,first=0n,second=0n
  for(const row of left){
    const x=BigInt(row[li]),y=map.get(key(row[0],row[1])),delta=x-y
    a+=x;b+=y;if(delta!==0n)unequal++
    absolute+=delta<0n?-delta:delta
    if(delta>0n)first+=delta;else second-=delta
  }
  return [BigInt(left.length),BigInt(left.length),BigInt(left.length),a,b,a-b,BigInt(left.length)-unequal,unequal,absolute,first,second].map(String)
}
const compositeRequests=[['BilledMinor','PaidMinor'],['BilledMinor','RefundMinor'],['CreditMinor','RefundMinor'],['CreditMinor','PaidMinor'],['BilledMinor','PaidMinor']]
  .map(([left,right])=>`Reconcile "${left}" with "${right}" using the discovered key in USD minor units; currency fields "Currency" and "CCY"`)

// Conventional exact SQL planner operates on its own native receipts.
// It uses ordinary profile predicates, grouped tuple uniqueness, native
// overlaps and optional verified subtotal caching, with no SOUL calls.
function compoundSQL(headers,adaptive){
  const q=field=>'"'+field.replaceAll('"','""')+'"'
  const text=[[true,false,false,false,true],[false,true,true,false,false,true]]
  const columns=headers.map(side=>side.map(q))
  const profile=side=>{
    const terms=['count(*)',...columns[side].flatMap((field,i)=>{
      const present=field+' IS NOT NULL'+(text[side][i]?` AND trim(${field}) <> ''`:'')
      return ['count(*)',`count(DISTINCT ${field})`,`min(${field})`,`max(${field})`].map(term=>term+' FILTER (WHERE '+present+')')
    })]
    return `SELECT ${terms.map((term,i)=>term+' AS v'+(i+1)).join(', ')} FROM t${side}`
  }
  const options=turns=>{
    const profile=turns.slice(0,2).map(turn=>turn.answer.data.rows[0])
    const n=BigInt(profile[0][0]);assert.equal(profile[0][0],profile[1][0])
    const compatible=(i,j)=>{
      const a=profile[0].slice(i*4+1,i*4+5),b=profile[1].slice(j*4+1,j*4+5)
      return a[0]===String(n)&&b[0]===String(n)&&a[1]===b[1]&&BigInt(a[1])>1n&&BigInt(a[1])<n&&a[2]===b[2]&&a[3]===b[3]&&text[0][i]===text[1][j]
    }
    const possible=[]
    for(let i=0;i<columns[0].length;i++)for(let j=i+1;j<columns[0].length;j++)for(let p=0;p<columns[1].length;p++)for(let q=0;q<columns[1].length;q++){
      if(p===q||!compatible(i,p)||!compatible(j,q))continue
      if(BigInt(profile[0][4*i+2])*BigInt(profile[0][4*j+2])>=n)possible.push([i,j,p,q])
    }
    return possible
  }
  const tupleCounts=side=>turns=>{
    const pairs=options(turns).map(m=>m.slice(2*side,2*side+2).sort((a,b)=>a-b))
    const unique=[...new Map(pairs.map(pair=>[JSON.stringify(pair),pair])).values()].sort((a,b)=>a[0]-b[0]||a[1]-b[1])
    return unique.map(([i,j])=>{
      const keys=[columns[side][i],columns[side][j]].join(', ')
      return `SELECT ${i} AS first_column, ${j} AS second_column, count(*) AS distinct_keys FROM (SELECT ${keys} FROM t${side} GROUP BY ${keys}) AS key_group`
    }).join(' UNION ALL ')
  }
  const candidateProof=turns=>{
    const n=turns[0].answer.data.rows[0][0]
    const unique=turns.slice(2,4).map(turn=>new Set(turn.answer.data.rows.filter(row=>row[2]===n).map(row=>row.slice(0,2).join(','))))
    const mappings=options(turns).filter(m=>unique[0].has(m.slice(0,2).join(','))&&unique[1].has(m.slice(2).sort((a,b)=>a-b).join(',')))
    return mappings.map(([i,j,p,q])=>{
      const [a,b]=columns
      return `SELECT ${i} AS left_first, ${j} AS left_second, ${p} AS right_first, ${q} AS right_second, count(*) AS left_rows, count(r.${b[p]}) AS matched_rows FROM t0 l LEFT JOIN t1 r ON l.${a[i]} = r.${b[p]} AND l.${a[j]} = r.${b[q]}`
    }).join(' UNION ALL ')
  }
  const plan=[profile(0),profile(1),tupleCounts(0),tupleCounts(1),candidateProof]
  const pairs=[[2,3],[2,4],[3,4],[3,3],[2,3]]
  const currency=['"Currency"','"CCY"']
  const amount=(side,i,alias='')=>`CAST(${alias}${columns[side][i]} AS HUGEINT)`
  const valid=(side,i,alias='')=>`${alias}${columns[side][i]} = ${amount(side,i,alias)} AND ${alias}${currency[side]} = 'USD'`
  const cache=new Map(),scheduled=new Set(),results=[]
  for(const indexes of pairs){
    const keys=indexes.map((i,side)=>side+':'+i)
    const missing=[0,1].filter(side=>!adaptive||!scheduled.has(keys[side]))
    if(missing.length){
      const totalSQL=missing.map(side=>{
        const i=indexes[side],v=valid(side,i),a=amount(side,i)
        return `SELECT ${side} AS side, count(*) AS population, count(*) FILTER (WHERE ${v}) AS valid_rows, sum(${a}) FILTER (WHERE ${v}) AS total_minor FROM t${side}`
      }).join(' UNION ALL ')
      plan.push(totalSQL)
      missing.forEach(side=>scheduled.add(keys[side]))
    }
    const index=plan.length
    plan.push(turns=>{
      const n=turns[0].answer.data.rows[0][0]
      if(missing.length){
        const rows=turns.at(-1).answer.data.rows
        assert.equal(rows.length,missing.length)
        for(const row of rows){assert.equal(row[1],n);assert.equal(row[2],n);cache.set(keys[Number(row[0])],row[3])}
      }
      const matches=turns[4].answer.data.rows.filter(row=>row[4]===row[5]&&row[4]===n)
      assert.equal(matches.length,1)
      const [i,j,p,q]=matches[0].map(Number),[l,r]=columns
      const a=amount(0,indexes[0],'l.'),b=amount(1,indexes[1],'r.')
      const condition=valid(0,indexes[0],'l.')+' AND '+valid(1,indexes[1],'r.')
      results.push({index,totals:keys.map(key=>cache.get(key))})
      return `SELECT count(*) AS joined_rows, count(r.${r[p]}) AS matched_rows, count(*) FILTER (WHERE ${condition}) AS valid_rows, sum(${a}) AS left_total_minor, sum(${b}) AS right_total_minor, sum(${a} - ${b}) AS difference_minor, count(*) FILTER (WHERE ${a} = ${b}) AS equal_rows, count(*) FILTER (WHERE ${a} <> ${b}) AS different_rows, sum(abs(${a} - ${b})) AS absolute_difference_minor, sum(CASE WHEN ${a} > ${b} THEN ${a} - ${b} ELSE 0 END) AS first_excess_minor, sum(CASE WHEN ${b} > ${a} THEN ${b} - ${a} ELSE 0 END) AS second_excess_minor FROM t0 l LEFT JOIN t1 r ON l.${l[i]} = r.${r[p]} AND l.${l[j]} = r.${r[q]}`
    })
  }
  return {plan,results,cache}
}

test('learns a unique minimal two-column key from complete native observations and reuses independently verified monetary operands across new pairings',
  {skip:!native,timeout:120000},async t=>{
    const {files,left,right,headers}=compoundFixture(),a=await run(files,[discover,...compositeRequests])
    const proof=a.turns[0].answer.data?.verification?.relation
    assert.ok(proof,a.turns[0].answer.content+' '+JSON.stringify(a.calls))
    assert.equal(proof.version,2)
    assert.deepEqual([proof.left.key,proof.left.second?.key,proof.right.key,proof.right.second?.key],['OfficeCode','LocalSequence','PaidOffice','ReceiptOrdinal'])
    assert.equal(proof.candidates,2)
    assert.equal(proof.population,String(left.length))
    const expected=[[2,3],[2,4],[3,4],[3,3],[2,3]].map(([l,r])=>pairReference(left,right,l,r))
    const checks=a.turns.slice(1)
    for(const [i,turn] of checks.entries()){
      assert.deepEqual(turn.answer.data?.rows,[expected[i]],turn.answer.content)
      assert.equal(turn.answer.data.verification.relation.reused,true)
      assert.equal(queries(turn.calls).length,[2,2,2,1,1][i])
      assert.equal(turn.answer.data.verification.relation.reconciliation.reusedTotals?.length??0,[0,1,1,2,2][i])
      assert.equal(turn.calls.filter(c=>c.op==='list').length,2)
      assert.ok(!turn.calls.some(c=>['relation','inspect'].includes(c.op)))
    }
    // Independent brute-force tuple-domain equality establishes both the
    // absence of a scalar key and the unique complete two-component mapping.
    const tuples=(rows,cols)=>new Set(rows.map(row=>JSON.stringify(cols.map(i=>typeof row[i]==='bigint'?String(row[i]):row[i]))))
    const domains=[left,right].map((rows,side)=>headers[side].map((_,i)=>tuples(rows,[i])))
    assert.ok(domains.every(side=>side.every(set=>set.size<left.length)),'no unique scalar column')
    const matching=[]
    for(let i=0;i<headers[0].length;i++)for(let j=i+1;j<headers[0].length;j++){
      const l=tuples(left,[i,j]);if(l.size!==left.length)continue
      for(let p=0;p<headers[1].length;p++)for(let q=0;q<headers[1].length;q++){
        if(p===q)continue
        const r=tuples(right,[p,q]);if(r.size===right.length&&[...l].every(v=>r.has(v)))matching.push([i,j,p,q])
      }
    }
    assert.deepEqual(matching,[[0,1,2,0]])
    // Reconstruct the exact retained subtotal record payload used by the
    // implementation; allocator and object overhead are separate quantities.
    const acquiredFields=new Map()
    for(const [i,turn] of checks.entries()){
      const indexes=[[2,3],[2,4],[3,4],[3,3],[2,3]][i]
      for(const [side,column] of indexes.entries()){
        const key=side+':'+column,retained=turn.answer.data.verification.relation.reconciliation.reusedTotals?.find(v=>v.side===side)
        if(acquiredFields.has(key))assert.equal(retained?.fromTurn,acquiredFields.get(key).fromTurn)
        else acquiredFields.set(key,{side,amount:headers[side][column],currencyField:side?'CCY':'Currency',currency:'USD',
          total:expected[i][3+side],fromTurn:turn.questionId})
      }
    }
    const retainedSubtotalRecordBytes=Buffer.byteLength(JSON.stringify([...acquiredFields.values()]))
    const controls=[]
    for(const adaptive of [false,true]){
      const planner=compoundSQL(headers,adaptive),baseline=await run(files,planner.plan)
      for(const [i,turn] of baseline.turns.slice(0,5).entries())assert.deepEqual(turn.answer.data?.rows,queries(a.turns[0].calls)[i].rows,turn.answer.content)
      for(const [i,{index,totals}] of planner.results.entries()){
        const data=baseline.turns[index].answer.data
        assert.deepEqual(data?.rows,[expected[i]],baseline.turns[index].answer.content)
        assert.deepEqual(data.rows[0].slice(3,5),totals)
      }
      assert.equal(baseline.calls.filter(c=>c.op==='relation').length,0)
      controls.push({adaptive,lifetime:report(baseline),retainedOperandValuePayloadBytes:adaptive?Buffer.byteLength(JSON.stringify([...planner.cache])):0})
    }
    assert.equal(controls[0].lifetime.queries,15)
    assert.equal(controls[1].lifetime.queries,13)
    assert.equal(controls[1].lifetime.rowBytes,report(a).rowBytes)
    assert.ok(controls[0].lifetime.rowBytes>report(a).rowBytes)
    t.diagnostic(JSON.stringify({populationPerTable:left.length,discovery:report(a.turns[0]),reconciliations:checks.map(report),lifetime:report(a),retainedSubtotalRecordBytes,controls,allAmountsIndependentlyVerified:true,modelCalls:0}))
  })

test('two-column proof withholds ambiguous and missing relationships and requires fresh evidence after lost authority',
  {skip:!native,timeout:120000},async()=>{
    for(const variant of ['ambiguous','unrelated','blank','duplicate']){
      const result=await run(compoundFixture(4,variant).files,[discover])
      assert.ok(!result.answer.data?.verification?.relation,result.answer.content)
      assert.match(result.answer.content,variant==='ambiguous'?/More than one complete/u:/No unique complete/u)
    }
    const {files,left,right}=compoundFixture(4)
    const restored=await run(files,[discover,compositeRequests[0],compositeRequests[1]],'en',{restore:true})
    // The restored renderer had to rediscover its correspondence on the
    // first financial turn; the next financial turn may retain only the
    // source totals actually acquired in that fresh validity scope.
    assert.deepEqual(restored.turns[1].answer.data?.rows,[pairReference(left,right,2,3)],restored.turns[1].answer.content)
    assert.equal(restored.turns[1].answer.data.verification.relation.reused,undefined)
    assert.equal(restored.turns[2].answer.data.verification.relation.reconciliation.reusedTotals?.length,1)
    for(const option of [{restoreAt:2},{forgeTotalAt:2}]){
      const refreshed=await run(files,[discover,compositeRequests[0],compositeRequests[0]],'en',option)
      assert.deepEqual(refreshed.answer.data?.rows,[pairReference(left,right,2,3)],refreshed.answer.content)
      assert.equal(refreshed.answer.data.verification.relation.reused,undefined)
      assert.equal(refreshed.answer.data.verification.relation.reconciliation.reusedTotals,undefined)
      assert.equal(queries(refreshed.turns[2].calls).length,7)
    }
    const off=await run(files,[discover,compositeRequests[0],compositeRequests[0]],'en',{policy:'off'})
    assert.deepEqual(off.answer.data?.rows,[pairReference(left,right,2,3)],off.answer.content)
    assert.equal(off.answer.data.verification.relation.reconciliation.reusedTotals,undefined)
    for(const opt of [{revoked:true},{forge:true},{change:true}]){
      const failed=await run(files,[discover,compositeRequests[0]],'en',opt)
      assert.ok(!failed.answer.data?.verification?.relation,failed.answer.content)
    }
  })

const transformed='Discover an exact transformed key between the two selected tables'
const transformedFinance='Reconcile "Charges" with "Settled" using the discovered key in USD minor units; currency fields "Curr" and "Unit"'
const learnedFinance='Reconcile using the learned fields and the discovered key'
const roleClarification=/^No unique previously verified financial field recipe matches these tables\./u
function affineKeyFixture(n=256,variant='correct'){
  const left=Array.from({length:n},(_,i)=>[2*(i*i+7*i),BigInt(10_000+(i%19)*137),'USD'])
  const right=left.map(([key,amount,currency],i)=>[400000-key/2,400000-key/2,amount+BigInt(i%11-5),currency])
  // Same extrema and first moment but a different exact domain.
  if(variant!=='ambiguous'){right[4][1]+=1;right[7][1]-=1}
  if(variant==='unrelated'){right[5][0]+=1;right[8][0]-=1}
  if(variant==='duplicate')left[4][0]=left[3][0]
  if(variant==='currency')right[0][3]='EUR'
  if(variant==='fractional')right[0][2]='0.5'
  const files={'01-assessment.csv':'SourceCode,Charges,Curr\n'+left.map(row=>row.join(',')).join('\n')+'\n',
    '02-clearing.csv':'SettlementRef,RangeDecoy,Settled,Unit\n'+right.slice().reverse().map(row=>row.join(',')).join('\n')+'\n'}
  const differences=left.map((row,i)=>BigInt(row[1])-BigInt(variant==='fractional'?0:right[i][2]))
  const lt=left.reduce((s,row)=>s+BigInt(row[1]),0n),rt=right.reduce((s,row)=>s+BigInt(variant==='fractional'?0:row[2]),0n)
  const first=differences.reduce((s,x)=>s+(x>0n?x:0n),0n),second=differences.reduce((s,x)=>s+(x<0n?-x:0n),0n),equal=differences.filter(x=>x===0n).length
  return {files,expected:[n,n,n,lt,rt,lt-rt,equal,n-equal,first+second,first,second].map(String)}
}

test('transformed discovery grammar is explicitly scoped to integer identifiers',()=>{
  for(const q of [transformed,'גלה מפתח מותמר מדויק בין שתי הטבלאות'])assert.deepEqual(relationRequest(q),{kind:'discover',fullTable:true,transformed:true})
  assert.equal(relationRequest('Convert these currencies'),undefined)
})

test('learns a rational reverse key transform and rejects a same-moment decoy before exact financial computation',
  {skip:!native,timeout:60000},async t=>{
    const {files,expected}=affineKeyFixture(512),result=await run(files,[transformed,transformedFinance,transformedFinance])
    const proof=result.turns[0].answer.data?.verification?.relation
    assert.ok(proof,result.turns[0].answer.content+' '+JSON.stringify(result.calls))
    assert.equal(proof.version,3)
    assert.deepEqual(proof.transform,['-1','800000','2'])
    assert.deepEqual([proof.left.key,proof.right.key],['SourceCode','SettlementRef'])
    assert.equal(proof.population,'512');assert.equal(proof.candidates,1);assert.equal(proof.squaredPruned,1)
    for(const turn of result.turns.slice(1))assert.deepEqual(turn.answer.data?.rows,[expected],turn.answer.content)
    assert.equal(result.turns[2].answer.data.verification.relation.reconciliation.reusedTotals.length,2)
    assert.equal(queries(result.turns[2].calls).length,1)
    t.diagnostic(JSON.stringify({lifetime:report(result),population:512,candidates:proof.candidates,modelCalls:0}))
  })

// Shared extrema, count and sums; these interior alternatives also share
// exact squares. No moment argument may publish without full overlap.
function squaredFixture(variant='second',extreme=false){
  const unit=extreme?100_000_000_000n:12n,origin=extreme?-600_000_000_000n:100n
  const source=[-3n,0n,3n,5n,6n,9n].map(v=>origin+unit*v)
  const decoy=[-3n,1n,2n,4n,7n,9n].map(v=>origin+unit*v)
  const real=source.map(x=>-x/2n+3n)
  const falseSq=decoy.map(x=>-x/2n+3n)
  const falseFirst=real.slice();falseFirst[1]+=1n;falseFirst[3]-=1n
  const wrong=variant==='none'?falseSq:real
  const alternatives=variant==='ambiguous'?real:variant==='second'?falseSq:falseFirst
  return {'01-local.csv':'SourceCode,Charges,Curr\n'+source.map((v,i)=>[v,100n+BigInt(i%2),'USD'].join(',')).join('\n')+'\n',
    '02-local.csv':'SettlementRef,RangeDecoy,Settled,Unit\n'+wrong.map((v,i)=>[v,alternatives[i],101n+BigInt(i%2),'USD'].join(',')).reverse().join('\n')+'\n'}
}

test('second moments do not prove equal domains or resolve genuinely ambiguous keys',
  {skip:!native,timeout:120000},async()=>{
    for(const extreme of [false,true]){
      const result=await run(squaredFixture('second',extreme),[transformed,transformedFinance])
      const proof=result.turns[0].answer.data?.verification?.relation
      assert.ok(proof,result.turns[0].answer.content)
      assert.deepEqual(proof.transform,['-1','6','2'])
      assert.equal(proof.candidates,2);assert.equal(proof.squaredPruned,0)
      assert.ok(result.answer.data?.verification?.relation?.reconciliation,result.answer.content)
      const unrelated=await run(squaredFixture('none',extreme),[transformed])
      assert.ok(!unrelated.answer.data?.verification?.relation,unrelated.answer.content)
      assert.match(unrelated.answer.content,/No unique complete/u)
      const ambiguous=await run(squaredFixture('ambiguous',extreme),[transformed])
      assert.ok(!ambiguous.answer.data?.verification?.relation,ambiguous.answer.content)
      assert.match(ambiguous.answer.content,/More than one complete/u)
    }
  })

test('unavailable squared moments fall back to first-moment overlap and authenticate old receipts',
  {skip:!native,timeout:120000},async()=>{
    const {files,expected}=affineKeyFixture(32)
    const old=await run(files,[transformed,transformedFinance],'en',{noSquaredAggregate:true})
    assert.deepEqual(old.answer.data?.rows,[expected],old.answer.content)
    assert.equal(old.turns[0].answer.data.verification.relation.candidates,2)
    assert.equal(old.turns[0].answer.data.verification.relation.squaredPruned,undefined)
    // A restored first-moment proof must still reproduce its exact recorded
    // identity when independently rebuilt in the new runtime.
    const restored=await run(files,[transformed,transformedFinance],'en',{noSquaredAggregate:2,restore:true})
    assert.deepEqual(restored.answer.data?.rows,[expected],restored.answer.content)
    assert.equal(restored.answer.data.verification.relation.reused,undefined)
  })

test('squared profiling only multiplies admitted exact bounded integers',
  {skip:!native,timeout:60000},async()=>{
    const {files,expected}=affineKeyFixture(32)
    const wide=Object.fromEntries(Object.entries(files).map(([name,value])=>[name,
      value.trim().split('\n').map((line,i)=>i?line+','+(i===4?'99999999999999999999.0':String(i+13)+'.0')+','+(i===7?'0.125':String(i+21)):
        line+',HugeDecoy,FractionDecoy').join('\n')+'\n']))
    const result=await run(wide,[transformed,transformedFinance])
    assert.deepEqual(result.answer.data?.rows,[expected],result.answer.content)
    assert.equal(result.turns[0].answer.data.verification.relation.candidates,1)
    assert.equal(result.turns[0].answer.data.verification.relation.squaredPruned,1)
    const profiles=queries(result.turns[0].calls).filter(q=>q.sql?.includes('sum(k0 * k0)'))
    assert.equal(profiles.length,2,result.turns[0].answer.content)
    assert.ok(profiles.every(q=>q.sql.includes('"HugeDecoy"')&&q.sql.includes('"FractionDecoy"')),JSON.stringify({catalog:result.calls.find(q=>q.op==='inspect')?.catalog,sql:profiles.map(p=>p.sql)}))
    assert.equal(profiles[0].rows[0][1+6*2],'31')
    assert.equal(profiles[0].rows[0][1+6*3],'31')
  })

test('moment elimination safely resolves otherwise over-budget structural candidates',
  {skip:!native,timeout:60000},async()=>{
    const left=Array.from({length:8},(_,k)=>[0,5+k,40-k,65,90,100])
    const right=[left[0],...Array.from({length:7},(_,k)=>[0,30+k,20-k,65,85,100])]
    const table=(columns,side)=>Array.from({length:7},(_,i)=>i?columns.map(c=>c[i-1]).join(','):
      columns.map((_,k)=>side+k).join(',')).join('\n')+'\n'
    const files={'01-keys.csv':table(left,'Left'),'02-keys.csv':table(right,'Right')}
    const previous=await run(files,[transformed],'en',{control:'moment'})
    assert.match(previous.answer.content,/verification_budget|data_sql_complex/u)
    assert.ok(!previous.answer.data?.verification?.relation)
    for(const control of ['squares',undefined]){
      const current=await run(files,[transformed],'en',{control})
      const proof=current.answer.data?.verification?.relation
      assert.ok(proof,current.answer.content)
      assert.equal(proof.left.key,'Left0');assert.equal(proof.right.key,'Right0')
      assert.equal(proof.candidates,2);assert.equal(proof.squaredPruned,126)
      assert.deepEqual(proof.transform,['1','0','1'])
      const join=queries(current.turns[0].calls).filter(p=>p.sql?.includes(' AS matched_rows'))
      assert.equal(join.length,1)
      assert.equal(join[0].rows.length,2)
    }
  })

test('ordinary exact squared-distance control and SOUL agree',
  {skip:!native,timeout:60000},async()=>{
    const files=affineKeyFixture(64).files
    const older=await run(files,[transformed,transformedFinance],'en',{control:'moment'})
    const ordinary=await run(files,[transformed,transformedFinance],'en',{control:'squares'})
    const result=await run(files,[transformed,transformedFinance])
    assert.deepEqual(ordinary.answer.data?.rows,older.answer.data?.rows)
    assert.deepEqual(result.answer.data?.rows,ordinary.answer.data?.rows)
    assert.equal(older.turns[0].answer.data.verification.relation.candidates,2)
    for(const current of [ordinary,result]){
      const proof=current.turns[0].answer.data.verification.relation
      assert.equal(proof.candidates,1)
      assert.equal(proof.squaredPruned,1)
      assert.deepEqual(proof.transform,['-1','800000','2'])
    }
  })

test('transformed correspondence requires complete unique overlap and preserves fresh monetary authorization',
  {skip:!native,timeout:120000},async()=>{
    for(const variant of ['ambiguous','duplicate','unrelated']){
      const result=await run(affineKeyFixture(32,variant).files,[transformed])
      assert.ok(!result.answer.data?.verification?.relation,result.answer.content)
      assert.match(result.answer.content,variant==='ambiguous'?/More than one complete/u:/No unique complete/u)
    }
    for(const variant of ['currency','fractional']){
      const result=await run(affineKeyFixture(32,variant).files,[transformed,transformedFinance])
      assert.equal(result.turns[0].answer.data?.verification?.relation?.version,3)
      assert.ok(!result.answer.data?.verification?.relation?.reconciliation,result.answer.content)
    }
    const {files,expected}=affineKeyFixture(32)
    const restored=await run(files,[transformed,transformedFinance], 'en',{restore:true})
    assert.deepEqual(restored.answer.data?.rows,[expected],restored.answer.content)
    assert.equal(restored.answer.data.verification.relation.reused,undefined)
    for(const options of [{revoked:true},{forge:true},{change:true}]){
      const result=await run(files,[transformed,transformedFinance],'en',options)
      assert.ok(!result.answer.data?.verification?.relation?.reconciliation,result.answer.content)
    }
  })

test('ordinary endpoint and first-moment controls independently discover transformed keys',
  {skip:!native,timeout:60000},async()=>{
    const {files,expected}=affineKeyFixture(32)
    for(const control of ['endpoint','moment']){
      const r=await run(files,[transformed,transformedFinance,transformedFinance],'en',{control})
      assert.deepEqual(r.turns[0].answer.data?.verification?.relation?.transform,['-1','800000','2'],r.turns[0].answer.content+' '+JSON.stringify(r.calls))
      assert.deepEqual(r.answer.data?.rows,[expected],r.answer.content)
      assert.equal(queries(r.turns[2].calls).length,control==='moment'?1:2)
    }
  })

test('live verified role recipes specialize to a conversation and recheck new authorized source versions',
  {skip:!native,timeout:120000},async()=>{
    const logicalOwner=uid(),runtime=await isolatedRuntime(),first=affineKeyFixture(32),next=affineKeyFixture(33)
    const trained=await run(first.files,[transformed,transformedFinance],'en',{logicalOwner,runtime})
    assert.deepEqual(trained.answer.data?.rows,[first.expected],trained.answer.content)
    const files=Object.fromEntries(Object.entries(next.files).map(([file,body])=>{
      const renamed=file.replace('assessment','new-office').replace('clearing','new-counterparty')
      return [renamed,body.replace('SourceCode','OtherRef').replace('SettlementRef','NewRef')]
    }))
    const remembered=await run(files,[transformed,learnedFinance],'en',{history:trained.messages,logicalOwner,runtime})
    assert.notEqual(remembered.grant.id,trained.grant.id)
    assert.deepEqual(remembered.answer.data?.rows,[next.expected],remembered.answer.content)
    assert.equal(remembered.answer.data.verification.relation.reconciliation.learnedFieldsFrom,trained.turns[1].questionId)
    assert.equal(remembered.answer.data.verification.relation.reconciliation.reusedTotals,undefined)
    assert.equal(queries(remembered.turns[1].calls).length,2)
    const foreign=await run(files,[transformed,learnedFinance],'en',{history:trained.messages,logicalOwner:uid(),runtime})
    assert.match(foreign.answer.content,roleClarification)
    const restored=await run(files,[transformed,learnedFinance],'en',{history:JSON.parse(JSON.stringify(trained.messages)),logicalOwner,runtime})
    assert.match(restored.answer.content,roleClarification)
    const separate=await run(files,[transformed,learnedFinance],'en',{history:trained.messages,logicalOwner,runtime:await isolatedRuntime()})
    assert.match(separate.answer.content,roleClarification)
    const invalid=await run(affineKeyFixture(32,'currency').files,[transformed,learnedFinance],'en',{history:trained.messages,logicalOwner,runtime})
    assert.match(invalid.answer.content,/currency different/u)
    assert.ok(!invalid.answer.data?.verification?.relation?.reconciliation)
    const off=await run(files,[transformed,learnedFinance],'en',{history:trained.messages,logicalOwner,runtime,policy:'off'})
    assert.match(off.answer.content,roleClarification)
    assert.equal(off.turns[1].calls.filter(call=>call.op==='query').length,0)
    const again=await run(files,[transformed,learnedFinance],'en',{history:trained.messages,logicalOwner,runtime})
    assert.match(again.answer.content,roleClarification)
  })

test('unlearned field requests ask for one explicit instruction, then recognize the new labels',
  {skip:!native,timeout:120000},async()=>{
    const logicalOwner=uid(),runtime=await isolatedRuntime(),{files,expected}=affineKeyFixture(32)
    for(const control of [undefined,'adaptive','fixed']){
      const roleMemory=[]
      const trained=await run(files,[transformed,{ask:learnedFinance,clarification:transformedFinance}],'en',{
        logicalOwner,runtime,...(control?{roleControl:control,roleMemory}:{})})
      assert.equal(trained.turns.length,3)
      assert.match(trained.turns[1].answer.content,roleClarification)
      assert.ok(trained.turns[2].intervention)
      assert.deepEqual(trained.answer.data?.rows,[expected],trained.answer.content)
      const current=await run(files,[transformed,{ask:learnedFinance,clarification:transformedFinance}],'en',{
        logicalOwner,runtime,history:trained.messages,...(control?{roleControl:control,roleMemory}:{})})
      assert.equal(current.turns.length,control==='fixed'?3:2)
      assert.deepEqual(current.answer.data?.rows,[expected],current.answer.content)
    }
  })

test('multiple compatible verified role recipes require clarification rather than selecting a measure',
  {skip:!native,timeout:120000},async()=>{
    const runtime=await isolatedRuntime(),logicalOwner=uid(),{files}=affineKeyFixture(32)
    const more=Object.fromEntries(Object.entries(files).map(([file,body],i)=>{
      const [heading,...rows]=body.trim().split('\n')
      return [file,[heading+','+(i?'TaxSettled':'TaxCharges'),...rows.map((row,j)=>row+','+(50+(j%3)))].join('\n')+'\n']
    }))
    const tax='Reconcile "TaxCharges" with "TaxSettled" using the discovered key in USD minor units; currency fields "Curr" and "Unit"'
    const trained=await run(more,[transformed,transformedFinance,tax,learnedFinance],'en',{logicalOwner,runtime})
    assert.ok(trained.turns[1].answer.data?.verification?.relation?.reconciliation)
    assert.ok(trained.turns[2].answer.data?.verification?.relation?.reconciliation)
    assert.match(trained.answer.content,roleClarification)
    const corrected=await run(more,[transformed,{ask:learnedFinance,clarification:tax}],'en',{logicalOwner,runtime,history:trained.messages})
    assert.equal(corrected.turns.length,3)
    assert.ok(corrected.answer.data?.verification?.relation?.reconciliation)
  })

const equivalenceFinance='Reconcile using the learned equivalent fields and the discovered key'
const teachingFinance=transformedFinance+'; learn equivalent field names'
const aliasExplicit='Reconcile "AssessmentValue" with "SettlementValue" using the discovered key in USD minor units; currency fields "ReportUnit" and "TransferUnit"'
function equivalentFixture(n,mode,variant='correct'){
  const {files,expected}=affineKeyFixture(n,variant)
  const rows=Object.entries(files).map(([file,body],side)=>{
    const [heading,...data]=body.trim().split('\n'),alias=side?['SettlementValue','TransferUnit']:['AssessmentValue','ReportUnit']
    const original=heading.split(','),keyColumns=original.slice(0,-2)
    const choose=mode!=='renamed'&&!(mode==='mixed'&&side===1)
    const header=[...keyColumns,...(choose?original.slice(-2):[]),...alias,...(mode==='train'?['AmountDecoy','CurrencyDecoy']:[])]
    return [file,[header.join(','),...data.map((row,i)=>{
      const values=row.split(','),amount=values.at(-2),currency=values.at(-1)
      return [...values.slice(0,-2),...(choose?[amount,currency]:[]),mode==='ambiguous'&&i===2?String(BigInt(amount)+11n):mode==='null'&&i===2?'':mode==='type'&&i===2?'n/a':amount,mode==='currency-conflict'&&i===3?'EUR':currency,
        ...(mode==='train'?[i===2?'':amount,i===4?'EUR':currency]:[])].join(',')
    })].join('\n')+'\n']
  })
  return {files:Object.fromEntries(rows),expected}
}

test('equivalent field requests explicitly authorize bounded observed aliases in English and Hebrew',()=>{
  assert.equal(relationRequest(teachingFinance).learnEquivalences,true)
  assert.deepEqual(relationRequest(teachingFinance).currencies,['"Curr"','"Unit"'])
  assert.equal(relationRequest(heReconcile+'; למד שמות עמודות שקולים').learnEquivalences,true)
  assert.equal(relationRequest(equivalenceFinance).useEquivalences,true)
  assert.equal(relationRequest('התאם לפי העמודות השקולות שנלמדו ולפי המפתח שנלמד').useEquivalences,true)
})

test('verified full-row role equivalents transfer to changed grants, with ambiguity, provenance and policy safeguards',
  {skip:!native,timeout:180000},async()=>{
    const first=equivalentFixture(64,'train'),next=equivalentFixture(65,'renamed'),runtime=await isolatedRuntime(),logicalOwner=uid()
    const trained=await run(first.files,[transformed,teachingFinance],'en',{runtime,logicalOwner})
    assert.deepEqual(trained.answer.data?.rows,[first.expected],trained.answer.content)
    assert.deepEqual(trained.answer.data.verification.relation.reconciliation.fieldEquivalences,
      {amounts:[['Charges','AssessmentValue'],['Settled','SettlementValue']],currencies:[['Curr','ReportUnit'],['Unit','TransferUnit']]})
    assert.equal(queries(trained.turns[1].calls).length,2)
    const transferred=await run(next.files,[transformed,equivalenceFinance],'en',{runtime,logicalOwner,history:trained.messages})
    assert.deepEqual(transferred.answer.data?.rows,[next.expected],transferred.answer.content)
    assert.equal(transferred.answer.data.verification.relation.reconciliation.usedEquivalentFields,true)
    assert.equal(transferred.answer.data.verification.relation.reconciliation.learnedFieldsFrom,trained.turns[1].questionId)
    assert.equal(transferred.answer.data.verification.relation.reconciliation.reusedTotals,undefined)
    assert.notEqual(transferred.grant.id,trained.grant.id)
    assert.equal(queries(transferred.turns[1].calls).length,2)
    const oldShorthand=await run(next.files,[transformed,learnedFinance],'en',{runtime,logicalOwner,history:trained.messages})
    assert.match(oldShorthand.answer.content,roleClarification)
    const ambiguous=await run(equivalentFixture(64,'ambiguous').files,[transformed,equivalenceFinance],'en',{runtime,logicalOwner,history:trained.messages})
    assert.match(ambiguous.answer.content,roleClarification)
    const foreign=await run(next.files,[transformed,equivalenceFinance],'en',{runtime,logicalOwner:uid(),history:trained.messages})
    assert.match(foreign.answer.content,roleClarification)
    const restored=await run(next.files,[transformed,equivalenceFinance],'en',{runtime,logicalOwner,history:structuredClone(trained.messages)})
    assert.match(restored.answer.content,roleClarification)
    const tampered=trained.messages.map((m,i)=>i===3?{...m,data:structuredClone(m.data)}:m)
    tampered[3].data.verification.relation.reconciliation.fieldEquivalences.amounts[0].push('FakeLabel')
    const forged=await run(next.files,[transformed,equivalenceFinance],'en',{runtime,logicalOwner,history:tampered})
    assert.match(forged.answer.content,roleClarification)
    const invalid=await run(equivalentFixture(65,'renamed','currency').files,[transformed,equivalenceFinance],'en',{runtime,logicalOwner,history:trained.messages})
    assert.match(invalid.answer.content,/currency different/u)
    assert.ok(!invalid.answer.data?.verification?.relation?.reconciliation)
    const off=await run(next.files,[transformed,equivalenceFinance],'en',{runtime,logicalOwner,history:trained.messages,policy:'off'})
    assert.match(off.answer.content,roleClarification)
    assert.equal(queries(off.turns[1].calls).length,0)
    const again=await run(next.files,[transformed,equivalenceFinance],'en',{runtime,logicalOwner,history:trained.messages})
    assert.match(again.answer.content,roleClarification)
  })

test('strong ordinary adaptive control uses the same independent equivalence evidence and exact monetary checks',
  {skip:!native,timeout:120000},async()=>{
    const first=equivalentFixture(64,'train'),next=equivalentFixture(65,'renamed')
    for(const mode of ['fixed','prior-labels','adaptive']){
      const equivalenceMemory={recipes:[]}
      const options={equivalenceControl:mode,equivalenceMemory}
      const start=await run(first.files,[transformed,teachingFinance],'en',options)
      assert.deepEqual(start.answer.data?.rows,[first.expected],start.answer.content)
      if(mode==='adaptive')assert.deepEqual(start.answer.data.verification.relation.reconciliation.fieldEquivalences,
        {amounts:[['Charges','AssessmentValue'],['Settled','SettlementValue']],currencies:[['Curr','ReportUnit'],['Unit','TransferUnit']]})
      const test=await run(next.files,[transformed,{ask:equivalenceFinance,clarification:aliasExplicit}],'en',options)
      assert.deepEqual(test.answer.data?.rows,[next.expected],test.answer.content)
      assert.equal(test.turns.length,mode==='adaptive'?2:3)
      assert.equal(!!test.answer.data.verification.relation.reconciliation.usedEquivalentFields,mode==='adaptive')
    }
  })

test('co-present authorized alternatives are revalidated in the source-total scan and only equal groups resolve',
  {skip:!native,timeout:180000},async()=>{
    const runtime=await isolatedRuntime(),logicalOwner=uid()
    const first=equivalentFixture(38,'train')
    const trained=await run(first.files,[transformed,teachingFinance],'en',{runtime,logicalOwner})
    assert.deepEqual(trained.answer.data?.rows,[first.expected],trained.answer.content)
    assert.equal(queries(trained.turns[1].calls).length,2)
    assert.equal(queries(trained.turns[1].calls)[0].sql.includes('equivalent_'),true)
    const expectedGroups={amounts:[['Charges','AssessmentValue'],['Settled','SettlementValue']],currencies:[['Curr','ReportUnit'],['Unit','TransferUnit']]}
    const options={runtime,logicalOwner,history:trained.messages}
    const current=equivalentFixture(40,'equal')
    const accepted=await run(current.files,[transformed,equivalenceFinance],'en',options)
    assert.deepEqual(accepted.answer.data?.rows,[current.expected],accepted.answer.content)
    assert.deepEqual(accepted.answer.data.verification.relation.reconciliation.revalidatedFieldEquivalences,expectedGroups)
    assert.equal(queries(accepted.turns[1].calls).length,2)
    assert.match(accepted.answer.content,/every current source row/u)
    assert.match(queries(accepted.turns[1].calls)[0].sql,/equivalent_3|equivalent_1/u)
    const mixed=equivalentFixture(41,'mixed')
    const mixedResult=await run(mixed.files,[transformed,equivalenceFinance],'en',options)
    assert.deepEqual(mixedResult.answer.data?.rows,[mixed.expected],mixedResult.answer.content)
    assert.deepEqual(mixedResult.answer.data.verification.relation.reconciliation.revalidatedFieldEquivalences,
      {amounts:[['Charges','AssessmentValue'],['SettlementValue']],currencies:[['Curr','ReportUnit'],['TransferUnit']]})
    assert.equal(queries(mixedResult.turns[1].calls).length,2)
    for(const mode of ['ambiguous','null','type','currency-conflict']){
      const adverse=equivalentFixture(42,mode)
      const rejected=await run(adverse.files,[transformed,{ask:equivalenceFinance,clarification:transformedFinance}],'en',options)
      assert.match(rejected.turns[1].answer.content,roleClarification,mode+' '+rejected.turns[1].answer.content)
      assert.equal(rejected.turns[1].answer.data,undefined)
      assert.equal(queries(rejected.turns[1].calls).length,mode==='type'?0:1)
      assert.equal(rejected.turns.length,3)
      assert.deepEqual(rejected.answer.data?.rows,[adverse.expected],mode+' '+rejected.answer.content)
    }
    const wrongCurrency=await run(equivalentFixture(40,'equal','currency').files,[transformed,equivalenceFinance],'en',options)
    assert.match(wrongCurrency.answer.content,/currency different/u)
    assert.ok(!wrongCurrency.answer.data?.verification?.relation?.reconciliation)
    const legacy=await run(current.files,[transformed,learnedFinance],'en',options)
    assert.deepEqual(legacy.answer.data?.rows,[current.expected])
    assert.equal(legacy.answer.data.verification.relation.reconciliation.revalidatedFieldEquivalences,undefined)
    assert.equal(queries(legacy.turns[1].calls)[0].sql.includes('equivalent_'),false)
    for(const isolated of [
      {logicalOwner:uid(),history:trained.messages},
      {history:structuredClone(trained.messages)}
    ]){
      const rejected=await run(current.files,[transformed,equivalenceFinance],'en',{...options,...isolated})
      assert.match(rejected.answer.content,roleClarification)
      assert.equal(queries(rejected.turns[1].calls).length,0)
    }
    const repeated=await run(current.files,[transformed,equivalenceFinance,equivalenceFinance],'en',options)
    assert.deepEqual(repeated.answer.data?.rows,[current.expected],repeated.answer.content)
    assert.equal(queries(repeated.turns[2].calls).length,1)
    assert.equal(repeated.answer.data.verification.relation.reconciliation.reusedTotals.length,2)
    assert.equal(repeated.answer.data.verification.relation.reconciliation.reusedFieldEqualities.length,4)
  })

test('competing instruction without historical authority to group all candidates still requires explicit clarification',
  {skip:!native,timeout:120000},async()=>{
    const runtime=await isolatedRuntime(),logicalOwner=uid(),first=equivalentFixture(40,'train')
    const trained=await run(first.files,[transformed,teachingFinance],'en',{runtime,logicalOwner})
    const more=Object.fromEntries(Object.entries(equivalentFixture(41,'equal').files).map(([file,body],i)=>{
      const [header,...rows]=body.trim().split('\n')
      return [file,[header+','+(i?'TaxPaid':'TaxBilled'),...rows.map((row,j)=>row+','+(90+j%5))].join('\n')+'\n']
    }))
    const tax='Reconcile "TaxBilled" with "TaxPaid" using the discovered key in USD minor units; currency fields "Curr" and "Unit"'
    const replay=await run(more,[transformed,tax,equivalenceFinance],'en',{runtime,logicalOwner,history:trained.messages})
    assert.ok(replay.turns[1].answer.data?.verification?.relation?.reconciliation)
    assert.match(replay.answer.content,roleClarification)
    assert.equal(queries(replay.turns[2].calls).length,0)
  })

test('ordinary adaptive fused equality control accepts verified co-present groups and refuses contradictory groups',
  {skip:!native,timeout:120000},async()=>{
    const memory={recipes:[]}
    const first=equivalentFixture(35,'train'),current=equivalentFixture(36,'mixed')
    const trained=await run(first.files,[transformed,teachingFinance],'en',{revalidationMemory:memory})
    assert.deepEqual(trained.answer.data?.rows,[first.expected],trained.answer.content)
    assert.equal(queries(trained.turns[1].calls).length,2)
    const next=await run(current.files,[transformed,equivalenceFinance],'en',{revalidationMemory:memory})
    assert.deepEqual(next.answer.data?.rows,[current.expected],next.answer.content)
    assert.deepEqual(next.answer.data.verification.relation.reconciliation.revalidatedFieldEquivalences,
      {amounts:[['Charges','AssessmentValue'],['SettlementValue']],currencies:[['Curr','ReportUnit'],['TransferUnit']]})
    assert.equal(queries(next.turns[1].calls).length,2)
    const broken=equivalentFixture(37,'ambiguous')
    const refused=await run(broken.files,[transformed,{ask:equivalenceFinance,clarification:transformedFinance}],'en',{revalidationMemory:memory})
    assert.match(refused.turns[1].answer.content,roleClarification)
    assert.deepEqual(refused.answer.data?.rows,[broken.expected],refused.answer.content)
  })

test('cycle 8 frozen independent organization revalidated field panel',
  {skip:!native||!process.env.SOULDEX_CYCLE8_ORGANIZATIONS,timeout:900_000},async()=>{
    const input=JSON.parse(readFileSync(process.env.SOULDEX_CYCLE8_ORGANIZATIONS,'utf8'))
    assert.ok(Array.isArray(input.organizations)&&input.organizations.length===3&&new Set(input.organizations.map(o=>o.id)).size===3)
    const result={schemaVersion:1,methods:{}},grants=new Set()
    for(const method of ['cycle7','adaptive','soul']){
      const instances=[]
      for(const organization of input.organizations){
        assert.ok(Array.isArray(organization.scopes)&&organization.scopes.length)
        const logicalOwner=uid(),runtime=await isolatedRuntime(),memory={recipes:[]},scopes=[]
        let history=[]
        for(const scenario of organization.scopes){
          assert.ok(scenario.id&&scenario.files&&Object.keys(scenario.files).length===2&&Array.isArray(scenario.turns))
          assert.ok(scenario.turns.every(v=>typeof v==='string'||typeof v.ask==='string'&&
            (v.clarification===undefined||typeof v.clarification==='string')))
          const replay=await run(scenario.files,scenario.turns,'en',{policy:scenario.policy??'auto',history,logicalOwner,runtime,
            ...(method==='cycle7'?{equivalenceControl:'adaptive',equivalenceMemory:memory}:method==='adaptive'?{revalidationMemory:memory}:{})})
          assert.ok(!grants.has(replay.grant.id));grants.add(replay.grant.id)
          history=replay.messages
          const turns=replay.turns.map(turn=>({authored:turn.authored,questionId:turn.questionId,intervention:turn.intervention,
            content:turn.answer.content,proof:turn.answer.data?.verification?.relation,
            rows:turn.answer.data?.verification?.relation?.reconciliation?turn.answer.data.rows:undefined,
            statistics:report(turn),calls:turn.calls,modelCalls:0}))
          scopes.push({id:scenario.id,policy:scenario.policy??'auto',explicitPolicySetting:scenario.policy!==undefined,
            grant:replay.grant,fileFormats:Object.keys(scenario.files).map(f=>f.split('.').at(-1)),turns,lifetime:report(replay)})
        }
        instances.push({id:organization.id,logicalOwner,scopes})
      }
      result.methods[method]=instances
    }
    writeFileSync(process.env.SOULDEX_CYCLE8_OUTPUT,JSON.stringify(result,null,2)+'\n',{flag:'wx'})
  })


test('verified same-source equality supports genuine alternative-name totals and transitive teaching proofs',
  {skip:!native,timeout:120000},async()=>{
    const current=equivalentFixture(42,'equal')
    const files=Object.fromEntries(Object.entries(current.files).map(([file,body],side)=>{
      const [head,...rows]=body.trim().split('\n'),names=head.split(','),position=names.indexOf(side?'Settled':'Charges')
      return [file,[head+','+(side?'ThirdPaid':'ThirdBilled'),...rows.map(row=>row+','+row.split(',')[position])].join('\n')+'\n']
    }))
    const questions=[transformed,teachingFinance,aliasExplicit,equivalenceFinance,aliasExplicit+'; learn equivalent field names']
    const replay=await run(files,questions)
    for(const turn of replay.turns.slice(1))assert.deepEqual(turn.answer.data?.rows,[current.expected],turn.answer.content)
    assert.equal(queries(replay.turns[1].calls).length,2)
    assert.equal(queries(replay.turns[2].calls).length,1)
    const alternate=replay.turns[2].answer.data.verification.relation.reconciliation
    assert.equal(alternate.reusedTotals.length,2)
    assert.deepEqual(alternate.reusedTotals.map(v=>v.fromFields),[{amount:'Charges',currencyField:'Curr'},{amount:'Settled',currencyField:'Unit'}])
    assert.ok(alternate.reusedTotals.every(v=>v.fromTurn===replay.turns[1].questionId))
    assert.equal(alternate.reusedFieldEqualities.length,4)
    assert.equal(queries(replay.turns[3].calls).length,1)
    const taught=replay.answer.data.verification.relation.reconciliation
    assert.deepEqual(taught.fieldEquivalences.amounts,[['AssessmentValue','Charges','ThirdBilled'],['SettlementValue','Settled','ThirdPaid']])
    for(const side of [0,1]){
      const transitive=taught.reusedFieldEqualities.find(v=>v.side===side&&v.candidate===(side?'ThirdPaid':'ThirdBilled'))
      assert.equal(transitive.witnesses.length,2)
      assert.ok(transitive.witnesses.every(v=>v.fromTurn===replay.turns[1].questionId))
    }
    // Third names were authorized and exactly compared. A missing candidate
    // still forces a real scan; a fresh grant can never inherit these facts.
    const changed=equivalentFixture(43,'equal')
    const fresh=await run(changed.files,[transformed,aliasExplicit])
    assert.deepEqual(fresh.answer.data?.rows,[changed.expected])
    assert.equal(fresh.answer.data.verification.relation.reconciliation.reusedTotals,undefined)
    assert.equal(fresh.answer.data.verification.relation.reconciliation.reusedFieldEqualities,undefined)
  })

test('equality and alternative totals are lost when live evidence or source authorization changes',
  {skip:!native,timeout:180000},async()=>{
    const first=equivalentFixture(38,'equal')
    for(const options of [{restoreAt:2},{forgeTotalAt:2},{policy:'off'}]){
      const result=await run(first.files,[transformed,teachingFinance,aliasExplicit],'en',options)
      assert.deepEqual(result.answer.data?.rows,[first.expected],result.answer.content)
      const proof=result.answer.data.verification.relation.reconciliation
      assert.equal(proof.reusedFieldEqualities,undefined)
      assert.equal(proof.reusedTotals,undefined)
      assert.ok(queries(result.turns[2].calls).some(v=>v.sql.includes('total_minor')))
    }
    for(const options of [{changeAt:2},{revokeAt:2}]){
      const result=await run(first.files,[transformed,teachingFinance,aliasExplicit],'en',options)
      assert.ok(!result.answer.data?.verification?.relation?.reconciliation,result.answer.content)
    }
  })

test('matched ordinary context cache reuses exactly the verified alternative evidence and preserves every joined row',
  {skip:!native,timeout:180000},async()=>{
    const training=equivalentFixture(37,'train'),fresh=equivalentFixture(39,'equal')
    for(const scopedReuse of [false,true]){
      const memory={recipes:[]},options={revalidationMemory:memory,scopedReuse}
      const historical=await run(training.files,[transformed,teachingFinance],'en',options)
      assert.equal(queries(historical.turns[1].calls).length,2)
      const current=await run(fresh.files,[transformed,equivalenceFinance,equivalenceFinance,aliasExplicit],'en',options)
      for(const turn of current.turns.slice(1))assert.deepEqual(turn.answer.data?.rows,[fresh.expected],turn.answer.content)
      assert.equal(queries(current.turns[1].calls).length,2)
      assert.equal(queries(current.turns[2].calls).length,scopedReuse?1:2)
      assert.equal(queries(current.turns[3].calls).length,scopedReuse?1:2)
      if(scopedReuse){
        const proof=current.answer.data.verification.relation.reconciliation
        assert.equal(proof.reusedTotals.length,2)
        assert.equal(proof.reusedFieldEqualities.length,4)
        assert.ok(proof.reusedFieldEqualities.every(v=>v.witnesses[0].fromTurn===current.turns[1].questionId))
      }
      const broken=equivalentFixture(40,'ambiguous')
      const rejected=await run(broken.files,[transformed,{ask:equivalenceFinance,clarification:transformedFinance}],'en',options)
      assert.match(rejected.turns[1].answer.content,roleClarification)
      assert.deepEqual(rejected.answer.data?.rows,[broken.expected],rejected.answer.content)
      assert.equal(queries(rejected.turns[1].calls).length,1)
    }
  })

test('cycle 10 frozen independent transformed-domain moment panel',
  {skip:!native||!process.env.SOULDEX_CYCLE10_ORGANIZATIONS,timeout:900_000},async()=>{
    const input=JSON.parse(readFileSync(process.env.SOULDEX_CYCLE10_ORGANIZATIONS,'utf8'))
    assert.ok(Array.isArray(input.organizations)&&input.organizations.length===3&&new Set(input.organizations.map(o=>o.id)).size===3)
    const result={schemaVersion:1,methods:{}},grants=new Set()
    for(const method of ['cycle9','adaptive','soul']){
      const instances=[]
      for(const organization of input.organizations){
        assert.ok(Array.isArray(organization.scopes)&&organization.scopes.length)
        const logicalOwner=uid(),runtime=await isolatedRuntime(),scopes=[]
        for(const scenario of organization.scopes){
          assert.ok(scenario.id&&scenario.files&&Object.keys(scenario.files).length===2&&Array.isArray(scenario.turns))
          assert.ok(scenario.turns.every(v=>typeof v==='string'))
          const replay=await run(scenario.files,scenario.turns,'en',{policy:scenario.policy??'auto',logicalOwner,runtime,
            ...(method==='soul'?{}:{control:method==='adaptive'?'squares':'moment'})})
          assert.ok(!grants.has(replay.grant.id));grants.add(replay.grant.id)
          const turns=replay.turns.map(turn=>({authored:turn.authored,questionId:turn.questionId,intervention:turn.intervention,
            content:turn.answer.content,proof:turn.answer.data?.verification?.relation,
            rows:turn.answer.data?.verification?.relation?.reconciliation?turn.answer.data.rows:undefined,
            statistics:report(turn),calls:turn.calls,modelCalls:0}))
          scopes.push({id:scenario.id,policy:scenario.policy??'auto',explicitPolicySetting:scenario.policy!==undefined,
            grant:replay.grant,fileFormats:Object.keys(scenario.files).map(f=>f.split('.').at(-1)),turns,lifetime:report(replay)})
        }
        instances.push({id:organization.id,logicalOwner,scopes})
      }
      result.methods[method]=instances
    }
    writeFileSync(process.env.SOULDEX_CYCLE10_OUTPUT,JSON.stringify(result,null,2)+'\n',{flag:'wx'})
  })

test('cycle 9 frozen independent organization scoped equality panel',
  {skip:!native||!process.env.SOULDEX_CYCLE9_ORGANIZATIONS,timeout:900_000},async()=>{
    const input=JSON.parse(readFileSync(process.env.SOULDEX_CYCLE9_ORGANIZATIONS,'utf8'))
    assert.ok(Array.isArray(input.organizations)&&input.organizations.length===3&&new Set(input.organizations.map(o=>o.id)).size===3)
    const result={schemaVersion:1,methods:{}},grants=new Set()
    for(const method of ['cycle8','adaptive','soul']){
      const instances=[]
      for(const organization of input.organizations){
        assert.ok(Array.isArray(organization.scopes)&&organization.scopes.length)
        const logicalOwner=uid(),runtime=await isolatedRuntime(),memory={recipes:[]},scopes=[]
        let history=[]
        for(const scenario of organization.scopes){
          assert.ok(scenario.id&&scenario.files&&Object.keys(scenario.files).length===2&&Array.isArray(scenario.turns))
          assert.ok(scenario.turns.every(v=>typeof v==='string'||typeof v.ask==='string'&&
            (v.clarification===undefined||typeof v.clarification==='string')))
          const replay=await run(scenario.files,scenario.turns,'en',{policy:scenario.policy??'auto',history,logicalOwner,runtime,
            ...(method==='soul'?{}:{revalidationMemory:memory,scopedReuse:method==='adaptive'})})
          assert.ok(!grants.has(replay.grant.id));grants.add(replay.grant.id)
          history=replay.messages
          const turns=replay.turns.map(turn=>({authored:turn.authored,questionId:turn.questionId,intervention:turn.intervention,
            content:turn.answer.content,proof:turn.answer.data?.verification?.relation,
            rows:turn.answer.data?.verification?.relation?.reconciliation?turn.answer.data.rows:undefined,
            statistics:report(turn),calls:turn.calls,modelCalls:0}))
          scopes.push({id:scenario.id,policy:scenario.policy??'auto',explicitPolicySetting:scenario.policy!==undefined,
            grant:replay.grant,fileFormats:Object.keys(scenario.files).map(f=>f.split('.').at(-1)),turns,lifetime:report(replay)})
        }
        instances.push({id:organization.id,logicalOwner,scopes})
      }
      result.methods[method]=instances
    }
    writeFileSync(process.env.SOULDEX_CYCLE9_OUTPUT,JSON.stringify(result,null,2)+'\n',{flag:'wx'})
  })

// Freeze product and ordinary controls before an independent operator creates
// the public scenarios. Only the evaluator holds the expected results.
test('cycle 7 frozen independent organization equivalent field panel',
  {skip:!native||!process.env.SOULDEX_CYCLE7_ORGANIZATIONS,timeout:900_000},async()=>{
    const input=JSON.parse(readFileSync(process.env.SOULDEX_CYCLE7_ORGANIZATIONS,'utf8'))
    assert.ok(Array.isArray(input.organizations)&&input.organizations.length===3&&new Set(input.organizations.map(o=>o.id)).size===3)
    const result={schemaVersion:1,methods:{}}
    const grants=new Set()
    for(const method of ['fixed','prior-labels','adaptive','soul']){
      const instances=[]
      for(const organization of input.organizations){
        assert.ok(Array.isArray(organization.scopes)&&organization.scopes.length)
        const logicalOwner=uid(),runtime=await isolatedRuntime(),equivalenceMemory={recipes:[]},scopes=[]
        let history=[]
        for(const scenario of organization.scopes){
          assert.ok(scenario.id&&scenario.files&&Object.keys(scenario.files).length===2&&Array.isArray(scenario.turns))
          assert.ok(scenario.turns.every(v=>typeof v==='string'||typeof v.ask==='string'&&
            (v.clarification===undefined||typeof v.clarification==='string')))
          const replay=await run(scenario.files,scenario.turns,'en',{policy:scenario.policy??'auto',history,logicalOwner,runtime,
            ...(method==='soul'?{}:{equivalenceControl:method,equivalenceMemory})})
          assert.ok(!grants.has(replay.grant.id));grants.add(replay.grant.id)
          history=replay.messages
          const turns=replay.turns.map(turn=>({authored:turn.authored,questionId:turn.questionId,intervention:turn.intervention,
            content:turn.answer.content,proof:turn.answer.data?.verification?.relation,
            rows:turn.answer.data?.verification?.relation?.reconciliation?turn.answer.data.rows:undefined,
            statistics:report(turn),calls:turn.calls,modelCalls:0}))
          scopes.push({id:scenario.id,policy:scenario.policy??'auto',explicitPolicySetting:scenario.policy!==undefined,
            grant:replay.grant,fileFormats:Object.keys(scenario.files).map(f=>f.split('.').at(-1)),turns,lifetime:report(replay)})
        }
        instances.push({id:organization.id,logicalOwner,scopes})
      }
      result.methods[method]=instances
    }
    writeFileSync(process.env.SOULDEX_CYCLE7_OUTPUT,JSON.stringify(result,null,2)+'\n',{flag:'wx'})
  })

// The exact same frozen renderer/runtime and conventional control run in
// separate instance scopes. Each chronological snapshot has an independently
// opened local native grant in a fresh home, even inside an instance.
test('cycle 6 frozen independent three-organization specialization panel',
  {skip:!native||!process.env.SOULDEX_CYCLE6_ORGANIZATIONS,timeout:900_000},async()=>{
    const input=JSON.parse(readFileSync(process.env.SOULDEX_CYCLE6_ORGANIZATIONS,'utf8'))
    assert.ok(Array.isArray(input.organizations)&&input.organizations.length===3&&
      new Set(input.organizations.map(o=>o.id)).size===3)
    const result={schemaVersion:1,methods:{}}
    const grants=new Set()
    for(const method of ['fixed','adaptive','soul']){
      const instances=[]
      for(const organization of input.organizations){
        assert.ok(Array.isArray(organization.scopes)&&organization.scopes.length)
        let history=[]
        const logicalOwner=uid(),runtime=await isolatedRuntime(),roleMemory=[],scopes=[]
        for(const scenario of organization.scopes){
          assert.ok(scenario.id&&scenario.files&&Object.keys(scenario.files).length===2&&Array.isArray(scenario.turns))
          assert.ok(scenario.turns.every(v=>typeof v==='string'||typeof v.ask==='string'&&
            (v.clarification===undefined||typeof v.clarification==='string')))
          const replay=await run(scenario.files,scenario.turns,'en',{policy:scenario.policy??'auto',history,logicalOwner,runtime,
            ...(method==='soul'?{}:{roleControl:method,roleMemory})})
          assert.ok(!grants.has(replay.grant.id));grants.add(replay.grant.id)
          history=replay.messages
          const turns=replay.turns.map(turn=>({authored:turn.authored,questionId:turn.questionId,intervention:turn.intervention,
            content:turn.answer.content,proof:turn.answer.data?.verification?.relation,
            rows:turn.answer.data?.verification?.relation?.reconciliation?turn.answer.data.rows:undefined,
            statistics:report(turn),calls:turn.calls,modelCalls:0}))
          scopes.push({id:scenario.id,policy:scenario.policy??'auto',explicitPolicySetting:scenario.policy!==undefined,
            grant:replay.grant,fileFormats:Object.keys(scenario.files).map(f=>f.split('.').at(-1)),
            turns,lifetime:report(replay)})
        }
        instances.push({id:organization.id,logicalOwner,scopes})
      }
      result.methods[method]=instances
    }
    writeFileSync(process.env.SOULDEX_CYCLE6_OUTPUT,JSON.stringify(result,null,2)+'\n',{flag:'wx'})
  })

// An explicitly selected, externally frozen scenario batch. No expected
// answer or task label is read by the learner or controls. Each version is
// newly granted by the isolated native test session. Prior messages remain
// visible to the renderer but may not authorize or certify a different grant.
test('cycle 5 frozen independently supplied evolving organization',
  {skip:!native||!process.env.SOULDEX_CYCLE5_ORGANIZATION,timeout:900_000},async()=>{
    const input=JSON.parse(readFileSync(process.env.SOULDEX_CYCLE5_ORGANIZATION,'utf8'))
    assert.ok(Array.isArray(input.cases)&&input.cases.length)
    const result={methods:{},schemaVersion:1}
    for(const method of ['existing','endpoint','moment','soul']){
      let history=[]
      const cases=[]
      for(const scenario of input.cases){
        assert.ok(scenario.id&&scenario.files&&Array.isArray(scenario.questions)&&scenario.questions.every(q=>typeof q==='string'))
        const questions=scenario.questions.map(q=>method==='existing'&&relationRequest(q)?.transformed?discover:q)
        const runResult=await run(scenario.files,questions,'en',{policy:scenario.policy??'auto',history,...((method==='endpoint'||method==='moment')?{control:method}:{})})
        history=runResult.messages
        const turns=runResult.turns.map((turn,i)=>({authored:scenario.questions[i],executed:questions[i],content:turn.answer.content,
          proof:turn.answer.data?.verification?.relation,rows:turn.answer.data?.verification?.relation?.reconciliation?turn.answer.data.rows:undefined,
          statistics:report(turn),calls:turn.calls}))
        cases.push({id:scenario.id,policy:scenario.policy??'auto',explicitPolicySetting:scenario.policy!==undefined,grant:runResult.grant,
          fileFormats:Object.keys(scenario.files).map(f=>f.split('.').at(-1)),turns,lifetime:report(runResult)})
      }
      result.methods[method]=cases
    }
    writeFileSync(process.env.SOULDEX_CYCLE5_OUTPUT,JSON.stringify(result,null,2)+'\n',{flag:'wx'})
  })

test('public reconciliation walkthrough and changed sources', {skip:!native,timeout:120000}, async()=>{
  const triggers=[discover+'.',reconcile.replace('BilledMinor','InvoiceCents')+'.']
  const transcript=[]
  for(const dataset of ['baseline','changed','mixed','ambiguous']){
    const files=Object.fromEntries(['01-invoices.csv','02-settlements.csv'].map(name=>
     [name,readFileSync(join(root,'examples/reconcile',dataset,name),'utf8')]))
    const result=await run(files,triggers)
    for(const {answer,authored} of result.turns){
      const item={dataset,question:authored,answer:answer.content,rows:answer.data?.rows}
      transcript.push(JSON.stringify(item))
    }
    if(dataset==='mixed'||dataset==='ambiguous'){
      assert.ok(!result.answer.data?.verification?.relation?.reconciliation)
    } else {
      assert.equal(result.answer.data?.verification?.relation?.reconciliation?.currency,'USD',result.answer.content)
      assert.deepEqual(result.answer.data.rows[0].slice(3,6),dataset==='baseline'?['5000','4975','25']:['5000','5000','0'])
    }
  }
  assert.equal(transcript.join('\n')+'\n',readFileSync(join(root,'examples/reconcile/receipt.jsonl'),'utf8'))
})
