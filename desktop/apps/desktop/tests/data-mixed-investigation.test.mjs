import assert from 'node:assert/strict'
import {test} from 'node:test'
import {execFileSync,spawn} from 'node:child_process'
import {createHash,randomBytes} from 'node:crypto'
import {appendFileSync,chmodSync,constants,copyFileSync,existsSync,lstatSync,mkdtempSync,mkdirSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'
import {chromium} from 'playwright'
import {build} from 'vite'

const root=fileURLToPath(new URL('../../../',import.meta.url)),native=process.env.SOULDEX_DATA_TEST_BINARY
const python='/opt/homebrew/bin/python3.11',office=join(root,'.private/office-1'),data=join(root,'.private/data-1')
const helper=join(root,'apps/desktop/tests/fixtures/mixed-investigation.py')
const uid=()=>randomBytes(16).toString('hex')
const N=12000
const expectedFormats={csv:1,xlsx:1,txt:14,md:12,docx:1,pdf:1}
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')

// Independent integer oracle for the two complete authored source domains.
let billed=0n,paid=0n,absolute=0n,different=0n
for(let i=1;i<=N;i++){
  const value=10000n+BigInt((i*17)%90000)+BigInt(i%11)
  const change=BigInt(i%13-6)
  billed+=value;paid+=value+change;absolute+=change<0n?-change:change
  if(change!==0n)different++
}
const financial=[String(N),String(billed),String(paid),String(billed-paid),String(absolute),String(different)]

async function engine(){
  const bundle=await rolldown({input:'mixed-investigation',platform:'node',plugins:[{
    name:'isolated-native-transport',resolveId:id=>id==='mixed-investigation'?'\0fixture':id==='@tauri-apps/api/core'?'\0ipc':undefined,
    load(id){
      if(id==='\0fixture')return ['dataTurn','writingRun'].map(name=>'export * from '+JSON.stringify(join(root,'apps/desktop/src/chat',name+'.ts'))).join('\n')
      if(id==='\0ipc')return 'export class Channel{};export const invoke=(cmd,args)=>globalThis.mixedInvestigationIPC(cmd,args)'
    }
  }]})
  const {output}=await bundle.generate({format:'es'});await bundle.close()
  return import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))
}

function broker(corpus,work,session,mode){
  const env={...process.env,SOULDEX_LOCAL_ONLY:'1',SOULDEX_TEST_DOCUMENT_DIR:corpus,SOULDEX_TEST_DOCUMENT_WORK:work,
    SOULDEX_TEST_DOCUMENT_INDEX_WORKSPACE:'0'}
  for(const key of ['SOULDEX_TEST_DOCUMENT_SESSION','SOULDEX_TEST_DOCUMENT_SESSION_MODE','SOULDEX_TEST_DOCUMENT_SESSION_HOME',
    'SOULDEX_TEST_OPERAND_JOURNAL','SOULDEX_TEST_MIXED_INVESTIGATION'])delete env[key]
  if(session){Object.assign(env,{SOULDEX_TEST_DOCUMENT_SESSION:session,SOULDEX_TEST_DOCUMENT_SESSION_MODE:mode,
    SOULDEX_TEST_OPERAND_JOURNAL:'1',SOULDEX_TEST_MIXED_INVESTIGATION:'1'})}
  if(mode==='revoke')delete env.SOULDEX_TEST_DOCUMENT_DIR
  const child=spawn(native,['--ignored','--exact','studio::data::tests::local_collection_session','--nocapture','--test-threads=1'],
    {env,stdio:['pipe','pipe','pipe']})
  child.stdin.on('error',()=>{})
  let stderr='',closed=false
  child.stderr.on('data',data=>{stderr+=data})
  const exited=new Promise(resolve=>{child.once('error',()=>resolve(-1));child.once('close',code=>resolve(code))})
  const frames=createInterface({input:child.stdout})[Symbol.asyncIterator]()
  async function read(){
    for(;;){
      const {value,done}=await frames.next();assert.ok(!done,stderr||'Native collection session ended')
      const index=value.indexOf('SD_RESULT=');if(index<0)continue
      const frame=JSON.parse(value.slice(index+10))
      if(frame.error)throw Error(frame.error)
      return frame
    }
  }
  return {read,async invoke(request){
    child.stdin.write(JSON.stringify(request)+'\n')
    const frame=await read();assert.ok(Object.hasOwn(frame,'answer'))
    return frame
  },async close(){if(!closed){closed=true;child.stdin.end();assert.equal(await exited,0,stderr)}}}
}

async function renderReopenedJournal(session,scope,owner,writing){
  const bundle=await build({root:join(root,'apps/desktop'),configFile:false,logLevel:'error',build:{write:false,minify:false}})
  const assets=new Map(bundle.output.map(item=>['/'+item.fileName,item.code??item.source]))
  const browser=await chromium.launch({headless:true,chromiumSandbox:true,
    ...(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'})})
  const errors=[],commands=[]
  try{
    const page=await browser.newPage({offline:true,serviceWorkers:'block',viewport:{width:1360,height:900},locale:'en-US'})
    page.setDefaultTimeout(12000)
    page.on('pageerror',error=>errors.push(error.message))
    await page.route('**/*',route=>{
      const url=new URL(route.request().url()),path=url.pathname==='/'?'/index.html':url.pathname
      if(url.origin!=='http://localhost'||!assets.has(path)){errors.push(path);return route.abort()}
      return route.fulfill({body:Buffer.from(assets.get(path)),contentType:path.endsWith('.js')?'application/javascript':
        path.endsWith('.css')?'text/css':path.endsWith('.html')?'text/html':'application/octet-stream'})
    })
    await page.exposeFunction('readMixedJournal',async(cmd,message)=>{
      commands.push(cmd+'.'+message.op)
      if(cmd==='studio'&&message.op==='list')return (await session.invoke({...scope,op:'journal_load'})).answer
      if(cmd==='infer'&&message.op==='models')return {models:[],localOnly:true}
      if(cmd==='studio'&&message.op==='capabilities')return {version:'fixture',platform:'test',tools:{data:true,office:true,publicWeb:false}}
      if(cmd==='studio'&&message.op==='permissions')return {mode:'auto',isolated:true}
      if(cmd==='studio'&&message.op==='watch')return {enabled:false,paused:false,tasks:0,changes:0,state:'disabled',jobs:[]}
      if(cmd==='studio'&&message.op==='project_jobs')return {enabled:false,paused:false,jobs:[],more:null}
      if(cmd==='data'&&message.op==='list')return (await session.invoke({...message,...scope})).answer
      errors.push('Unexpected renderer command '+cmd+'.'+message.op);throw Error('Unexpected renderer command')
    })
    await page.addInitScript(owner=>{
      localStorage.setItem('conversation',owner)
      localStorage.setItem('ui_language','en')
      window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(cmd,args)=>window.readMixedJournal(cmd,args.message)}
    },owner)
    await page.goto('http://localhost/')
    const card=page.locator('.sdWritingCard .sdWritingOpen').filter({hasText:writing.title})
    await card.waitFor()
    assert.equal(await card.getAttribute('title'),writing.name)
    const report=page.locator('.sdDataResult').last()
    for(const [name,text] of [['north-east.txt','North depot processed 120 orders.'],['north-central.txt','North depot processed 130 orders.'],
      ['hebrew-raster.pdf','בדיקת מלאי']]){
      const details=report.locator('details[data-evidence^="S"]').filter({hasText:name})
      await details.waitFor()
      if(name.endsWith('.pdf'))assert.match(await details.locator('summary').innerText(),/OCR/u)
      await details.locator('summary').click()
      await details.locator('p').filter({hasText:text}).waitFor()
    }
    assert.ok(commands.includes('studio.list')&&commands.includes('infer.models'))
    assert.ok(!commands.some(command=>command==='infer.generate'))
    await page.close()
    assert.deepEqual(errors,[])
    return {actualNativeJournal:true,wordCardVisible:true,expandedOriginalCitations:3,ocrBadgeVisible:true,commands}
  }finally{await browser.close()}
}

const transcript=(owner,grant)=>({id:owner,title:'Mixed local investigation',updated:1,policy:'off',datasets:[grant],versions:[],messages:[]})
const scoped=(grant,owner)=>({owner,sources:[grant.id],versions:[grant.version]})
const sourceName=(citation,path)=>citation.name.endsWith(path)
const exactTable=(catalog,name)=>{
  const tables=catalog.tables.filter(table=>table.kind==='table'&&table.name.includes(name))
  assert.equal(tables.length,1,JSON.stringify(catalog.tables.map(t=>[t.name,t.id,t.kind])))
  assert.match(tables[0].id,/^t\d+(?:_\d+)?$/u)
  return tables[0].id
}

test('Native offline mixed investigation, contradictory reports, ambiguous keys, editable Word report and durable scope',
  {skip:!native&&'requires isolated native data broker binary',timeout:240000},async t=>{
    const fixture=realpathSync(mkdtempSync(join(tmpdir(),'souldex-mixed-finance-')))
    const corpus=join(fixture,'corpus'),work=join(fixture,'work')
    mkdirSync(corpus,{mode:0o700});mkdirSync(work,{mode:0o700})
    const sessions=[]
    t.after(async()=>{
      try{for(const session of sessions.reverse())await session.close()}
      finally{delete globalThis.mixedInvestigationIPC;rmSync(fixture,{recursive:true,force:true})}
    })
    const generated=JSON.parse(execFileSync(python,['-IBS',helper,'create',corpus,office,data,String(N)],{encoding:'utf8',timeout:30000}))
    assert.deepEqual({rowsPerTable:generated.rowsPerTable,rasterPages:generated.rasterPages,rasterHasSelectableText:generated.rasterHasSelectableText},
      {rowsPerTable:N,rasterPages:1,rasterHasSelectableText:false})
    const sourcePaths=['00-financial/invoices.csv','00-financial/payments.xlsx','01-reports/north-east.txt','01-reports/north-central.txt','02-notes/hebrew-raster.pdf']
    const sourceDigests=Object.fromEntries(sourcePaths.map(path=>[path,hash(readFileSync(join(corpus,path)))]))
    const {analyzeData,verifyWriting}=await engine()
    const sessionDir=join(work,'.souldex-qa-collection-'+uid())
    mkdirSync(sessionDir,{mode:0o700});writeFileSync(join(sessionDir,'QA_COLLECTION_SESSION'),'souldex-qa-collection-session-v1\n',{mode:0o600,flag:'wx'})
    let main=broker(corpus,work,sessionDir,'create');sessions.push(main)
    const ready=await main.read(),{grant,owner,checkpoint}=ready
    assert.equal(grant.files,30);assert.deepEqual(grant.formats,expectedFormats);assert.equal(grant.skipped??0,0)
    assert.match(checkpoint.binding,/^[a-f0-9]{64}$/u)
    assert.deepEqual(checkpoint.sources,[grant.id]);assert.deepEqual(checkpoint.versions,[grant.version])
    let c=transcript(owner,grant),rev=0
    const mainScope=scoped(grant,owner),trace=[],stubCalls=[],unavailableNarration=[],phases=[]
    let decisions=[],latestLedger
    const fetchBefore=globalThis.fetch
    globalThis.fetch=()=>{throw Error('External request forbidden in the offline fixture')}
    t.after(()=>{globalThis.fetch=fetchBefore})

    function connect(session,ref,logicalOwner,{journal=false,relation=false}={}){
      const scope=scoped(ref,logicalOwner)
      globalThis.mixedInvestigationIPC=async(cmd,{message:m,observation})=>{
        if(relation&&cmd==='relation_state'){
          const raw=execFileSync(native,['--ignored','--exact','soul::tests::offline_replay','--nocapture','--test-threads=1'],
            {input:JSON.stringify({op:'relation',observation})+'\n',encoding:'utf8',timeout:8000})
          const answer=JSON.parse(raw.match(/SOUL_RESULT=(.*)/u)[1])
          trace.push({op:'relation',status:answer.status});return answer
        }
        if(cmd==='studio'&&journal&&['write_document','verify_document'].includes(m.op)){
          assert.equal(m.id,logicalOwner)
          const frame=await session.invoke({...scope,op:'fixture_document',message:m})
          trace.push({op:m.op,format:m.format,receipt:frame.answer})
          return frame.answer
        }
        if(cmd==='studio'&&m.op==='data_pressure')return {memoryPressure:'unknown'}
        assert.equal(cmd,'data',`Unexpected transport ${cmd}.${m?.op}`)
        assert.equal(m.owner,logicalOwner);assert.deepEqual(m.sources,[ref.id]);assert.deepEqual(m.versions,[ref.version])
        assert.ok(['query','inspect','list','verify_operands'].includes(m.op),m.op)
        const frame=await session.invoke(m),receipt=frame.answer
        trace.push({op:m.op,plan:m.plan,nativeMs:frame.nativeMs,scope:ref.id,receipt:m.op==='query'?receipt:undefined})
        if(m.op==='query'&&m.plan.sql&&receipt.columns?.includes('billed_total_minor'))latestLedger=receipt
        return receipt
      }
    }
    async function persist(chat){
      const result=await main.invoke({...mainScope,op:'journal_save',rev,chat})
      rev=result.answer.rev;assert.ok(Number.isSafeInteger(rev)&&rev>0)
    }
    async function ask(chat,question,locale='en',{scripted=false,save=false}={}){
      const user={id:uid(),role:'user',content:question,localOnly:true,datasets:structuredClone(chat.datasets)}
      const pending={...chat,messages:[...chat.messages,user]}
      const assistant={id:uid(),role:'assistant',state:'done'}
      const start=performance.now()
      const result=await analyzeData(pending,locale,{signal:new AbortController().signal,phase:text=>phases.push(text),ui:(en,he)=>locale==='he'?he:en,
        hasModel:scripted,checkpoint:save?async receipt=>{await persist({...pending,messages:[...pending.messages,{...assistant,state:'stopped',data:receipt}],updated:Date.now()})}:undefined,
        call:(purpose,prompt)=>{
          if(!scripted){unavailableNarration.push(purpose);throw Error('data_model_unavailable')}
          stubCalls.push(purpose)
          if(purpose==='data_plan')return Promise.resolve(JSON.stringify({kind:'investigate',format:'docx',table:'',join:'',left:'',right:'',
            filters:[],group:[],metrics:[],descending:false,limit:0,sort:'',terms:'',explain:true}))
          if(purpose==='data_step'){
            const next=decisions.shift();assert.ok(next,prompt.at(-1).content)
            return Promise.resolve(JSON.stringify(next))
          }
          if(purpose==='data_conclude'){
            // Use the actual native ledger receipt, never the independent
            // oracle. The production claim verifier still gates publication.
            assert.ok(latestLedger?.rows?.length===1)
            const row=latestLedger.rows[0],column=latestLedger.columns.indexOf('billed_total_minor')
            return Promise.resolve(JSON.stringify({findings:[{text:`The billed total was ${row[column]}.`,steps:[1],ids:[]}]}))
          }
          if(purpose==='data_select')return Promise.resolve(JSON.stringify({ids:[]}))
          assert.fail('Unexpected scripted operation '+purpose)
        }})
      Object.assign(assistant,result);chat.messages=[...pending.messages,assistant];chat.updated=Date.now()
      if(save)await persist(chat)
      return {answer:assistant,ms:performance.now()-start}
    }
    connect(main,grant,owner,{journal:true})
    const start=performance.now()
    const overview=await ask(c,'What does this data show?','en',{save:true})
    assert.equal(overview.answer.data.collectionOverview.files,30)
    assert.equal(overview.answer.data.collectionOverview.tables,2)
    assert.ok(overview.answer.data.rows.filter(row=>row.includes(String(N))).length>=2,JSON.stringify(overview.answer.data.rows))
    const inventory=await ask(c,'כמה קבצים צירפתי?','he',{save:true})
    assert.equal(inventory.answer.data.total,'30')
    const english=await ask(c,'How many documents mention "Cedar intake"?','en',{save:true})
    assert.equal(english.answer.data.coverage.matchedDocuments,6,english.answer.content)
    assert.equal(english.answer.data.coverage.documents,28)
    const hebrew=await ask(c,'כמה מסמכים מזכירים "ביקורת רשומה"?','he',{save:true})
    assert.equal(hebrew.answer.data.coverage.matchedDocuments,2,hebrew.answer.content)
    assert.ok(hebrew.answer.data.citations.every(citation=>citation.text.includes('ביקורת רשומה')&&citation.location))
    const scan=await ask(c,'כמה מסמכים מזכירים "בדיקת מלאי"?','he',{save:true})
    const ocr=scan.answer.data?.citations?.filter(citation=>citation.ocr)||[]
    // OCR must stay visibly qualified and use the actual recognition, even
    // if the local engine produces a different spelling or cannot read it.
    console.log(JSON.stringify({phase:'actual-hebrew-ocr',fixture:generated,complete:scan.answer.data?.complete,
      warnings:scan.answer.data?.warnings,matched:scan.answer.data?.coverage?.matchedDocuments,ocr:ocr.map(({name,location,text})=>({name,location,text}))}))
    assert.equal(scan.answer.data.coverage.matchedDocuments,1,scan.answer.content)
    assert.ok(ocr.some(citation=>sourceName(citation,'hebrew-raster.pdf')&&citation.location==='page 1'&&citation.text.includes('בדיקת מלאי')))
    assert.ok(scan.answer.data.ocrDocuments>=1)

    // The explicit authorized source subfolder is the only scope for an
    // exact two-report comparison; the broad collection remains separate.
    const pair=broker(join(corpus,'01-reports'),work);sessions.push(pair)
    const paired=await pair.read(),pairChat=transcript(paired.owner,paired.grant)
    assert.equal(paired.grant.files,2)
    connect(pair,paired.grant,paired.owner)
    const conflict=await ask(pairChat,'Do the two reports agree about North depot orders?')
    assert.match(conflict.answer.content,/two excerpts report different figures/u)
    assert.ok(conflict.answer.data.citations.some(citation=>sourceName(citation,'north-east.txt')&&citation.text==='North depot processed 120 orders.'))
    assert.ok(conflict.answer.data.citations.some(citation=>sourceName(citation,'north-central.txt')&&citation.text==='North depot processed 130 orders.'))
    assert.ok(conflict.answer.data.verification.review.bindings.every(binding=>binding.kind==='passage'))
    assert.equal(conflict.answer.data.verification.review.bindings.length,2)
    await pair.close()

    const tables=broker(join(corpus,'00-financial'),work);sessions.push(tables)
    const tableGrant=await tables.read(),tableChat=transcript(tableGrant.owner,tableGrant.grant)
    assert.equal(tableGrant.grant.files,2)
    connect(tables,tableGrant.grant,tableGrant.owner,{relation:true})
    const ambiguity=await ask(tableChat,'Discover how the two tables relate across all rows')
    assert.match(ambiguity.answer.content,/More than one complete exact key correspondence/u)
    assert.ok(!ambiguity.answer.data?.verification?.relation,'Ambiguous key must not be admitted')
    assert.match(ambiguity.answer.content,/InvoiceToken.*SettlementReference|SettlementReference.*InvoiceToken/u)
    assert.match(ambiguity.answer.content,/RangeDecoy.*CurrentDecoy|CurrentDecoy.*RangeDecoy/u)
    assert.ok(trace.some(item=>item.op==='relation'&&item.status==='ambiguous'))
    await tables.close()

    // Return to the original mixed grant. The explicit choice of the
    // invoice-to-settlement key is made by the author, not by the engine.
    connect(main,grant,owner,{journal:true})
    const catalog=(await main.invoke({...mainScope,op:'inspect',id:uid()})).answer
    const invoices=exactTable(catalog,'invoices.csv'),payments=exactTable(catalog,'payments.xlsx')
    const delta='CAST(i."BilledMinor" AS HUGEINT)-CAST(p."PaidMinor" AS HUGEINT)'
    const sql=`SELECT count(*) AS matched_rows, sum(CAST(i."BilledMinor" AS HUGEINT)) AS billed_total_minor, sum(CAST(p."PaidMinor" AS HUGEINT)) AS paid_total_minor, sum(${delta}) AS difference_minor, sum(abs(${delta})) AS absolute_difference_minor, count(*) FILTER (WHERE ${delta}<>0) AS differing_amounts FROM ${invoices} i JOIN ${payments} p ON i."InvoiceToken"=p."SettlementReference"`
    const exact=await ask(c,sql,'en',{save:true})
    assert.deepEqual(exact.answer.data.rows,[financial],exact.answer.content)
    assert.ok(exact.answer.data.complete&&!exact.answer.data.approximate&&!exact.answer.data.limited)
    assert.deepEqual(exact.answer.data.counts.map(row=>row.rows),[String(N),String(N)])

    decisions=[
      {action:'explore',title:'Exact ledger reconciliation using the invoice key',sql,program:'',terms:''},
      {action:'explore',title:'Original conflicting North depot reports',sql:'',program:'',terms:'North depot'},
      {action:'finish',title:'Hebrew scan evidence',sql:'',program:'',terms:'בדיקת מלאי'}
    ]
    const report=await ask(c,'Investigate these local sources and prepare an editable Word document. Run these separately, in order:\n1. Reconcile BilledMinor and PaidMinor using InvoiceToken and SettlementReference, and show exact totals, difference, total absolute difference and number of differing amounts.\n2. Find the conflicting North depot reports and retain their source citations.\n3. Find the Hebrew scan for "בדיקת מלאי" and preserve its OCR provenance.',
      'en',{scripted:true,save:true})
    assert.equal(decisions.length,0)
    assert.ok(report.answer.data.complete&&report.answer.data.investigation.steps.length===3,report.answer.content)
    assert.deepEqual(report.answer.data.investigation.steps[0].rows,[financial])
    assert.ok(report.answer.data.citations.some(citation=>sourceName(citation,'north-east.txt')&&citation.text.includes('120 orders')))
    assert.ok(report.answer.data.citations.some(citation=>sourceName(citation,'north-central.txt')&&citation.text.includes('130 orders')))
    assert.ok(report.answer.data.citations.some(citation=>citation.ocr&&sourceName(citation,'hebrew-raster.pdf')))
    const writing=report.answer.writing
    assert.ok(writing&&writing.format==='docx',report.answer.content)
    assert.equal(writing.owner,owner)
    const artifact=join(sessionDir,'home','documents',owner,writing.id,writing.name)
    assert.equal(hash(readFileSync(artifact)),writing.hash)
    const xml=JSON.parse(execFileSync(python,['-IBS',helper,'inspect-docx',artifact],{encoding:'utf8',timeout:5000}))
    assert.equal(xml.sha256,writing.hash);assert.equal(xml.bytes,writing.bytes)
    assert.ok(xml.tables.some(table=>table.some(row=>JSON.stringify(row)===JSON.stringify(financial))),JSON.stringify(xml.tables))
    const reportText=xml.paragraphs.join('\n')
    for(const phrase of ['north-east.txt','north-central.txt','120 orders','130 orders','hebrew-raster.pdf','בדיקת מלאי','OCR','S1','S2'])
      assert.ok(reportText.includes(phrase),`Missing report source evidence ${phrase}`)
    const initialReportMs=performance.now()-start
    assert.ok(stubCalls.length>0&&stubCalls.every(purpose=>['data_plan','data_step','data_select','data_conclude'].includes(purpose)))
    await main.close()

    // Reopen the real persistent journal, not a reconstructed client state.
    main=broker(corpus,work,sessionDir,'attach');sessions.push(main)
    const attached=await main.read()
    assert.deepEqual(attached.grant,grant);assert.equal(attached.checkpoint.binding,checkpoint.binding)
    const restored=(await main.invoke({...mainScope,op:'journal_load'})).answer
    assert.equal(restored.length,1);c=restored[0];rev=c.rev
    assert.equal(c.messages.at(-1).writing.hash,writing.hash)
    connect(main,grant,owner,{journal:true})
    assert.equal(await verifyWriting(c.messages.at(-1).writing),true)
    const browserReceipt=await renderReopenedJournal(main,mainScope,owner,writing)
    const cached=await ask(c,'How many documents mention "Cedar intake"?','en',{save:true})
    assert.equal(cached.answer.data.coverage.matchedDocuments,6)
    assert.equal(cached.answer.data.cached,true)
    assert.deepEqual(cached.answer.data.citations,english.answer.data.citations)
    const follow=await ask(c,'How many documents mention "Dock safety"?','en',{save:true})
    assert.equal(follow.answer.data.coverage.matchedDocuments,9)
    assert.equal(follow.answer.data.indexedFiles,0)
    assert.ok(follow.answer.data.citations.every(citation=>citation.text.includes('Dock safety')))

    // Changing an already granted source must reject the old calculation.
    appendFileSync(join(corpus,'00-financial','invoices.csv'),'INV99999,ALT99999,999999,USD,North\n')
    const changedInvoiceDigest=hash(readFileSync(join(corpus,'00-financial','invoices.csv')))
    assert.notEqual(changedInvoiceDigest,sourceDigests['00-financial/invoices.csv'])
    const originalQuery=trace.find(item=>item.op==='query'&&item.plan?.sql===sql)
    await assert.rejects(main.invoke({...mainScope,op:'query',id:uid(),plan:originalQuery.plan,threads:1,batch:8192}),/data_changed/u)
    const changed=await ask(c,sql)
    assert.equal(changed.answer.data,undefined)
    assert.match(changed.answer.content,/changed|refresh|access/iu)
    await main.close()
    const revoker=broker(corpus,work,sessionDir,'revoke');sessions.push(revoker)
    const revoked=await revoker.read()
    assert.equal(revoked.revoked,true);assert.deepEqual(revoked.sources,[grant.id]);assert.deepEqual(revoked.versions,[grant.version])
    assert.equal(revoked.checkpoint.binding,checkpoint.binding)
    await revoker.close()
    const evidence={phase:'verified-mixed-investigation',files:grant.files,formats:grant.formats,structuredRows:N*2,
      grantVersion:grant.version,sourceDigests,changedInvoiceDigest,
      exactFinancial:financial,EnglishDocuments:6,HebrewDocuments:2,ocrDocuments:1,conflictingFigures:['120','130'],ambiguousKeyWithheld:true,
      word:{bytes:writing.bytes,sha256:writing.hash,tables:xml.tables.length},workflowMs:Math.round(initialReportMs),reportMs:Math.round(report.ms),
      resumedCachedCitations:true,newFollowupDocuments:9,changedScopeRejected:true,revokedScopeRejected:true,
      nativeQueries:trace.filter(item=>item.op==='query').length,stubCalls,unavailableNarration,realModelCalls:0,browserReceipt}
    if(process.env.SOULDEX_MIXED_EVIDENCE_DIR){
      const destination=realpathSync(process.env.SOULDEX_MIXED_EVIDENCE_DIR),privateRoot=realpathSync(join(root,'.private'))
      assert.ok(destination.startsWith(privateRoot+'/qa-mixed-investigation-')&&destination.slice(privateRoot.length+1).split('/').length===1)
      assert.ok(lstatSync(destination).isDirectory()&&(lstatSync(destination).mode&0o077)===0)
      const saved=join(destination,'mixed-investigation.docx')
      copyFileSync(artifact,saved,constants.COPYFILE_EXCL);chmodSync(saved,0o600);assert.equal(hash(readFileSync(saved)),writing.hash)
      writeFileSync(join(destination,'result.json'),JSON.stringify({...evidence,actualOcr:ocr,actualConflictingEvidence:conflict.answer.data.citations,
        conflictAnswer:conflict.answer.content,ambiguityAnswer:ambiguity.answer.content,editableWordXml:xml},null,2)+'\n',{mode:0o600,flag:'wx'})
    }
    console.log(JSON.stringify(evidence))
  })
