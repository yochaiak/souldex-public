// Actual loopback OAuth + managed workspace acceptance using synthetic data.
// node crates/enterprise/tests/workspace_browser.mjs --binary <gateway> [--managed-spill] [--directory-memberships] [--schema-discovery] [--investigations] [--source-acl-snapshot] [--reconciliations] [--record-reconciliations] [--document-search]
// Use --finance-report-navigation to exercise a report reopened after a page reload.
// Investigations also exercise live directory membership revocation.
import assert from 'node:assert/strict'
import {spawn,spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {once} from 'node:events'
import {mkdirSync,mkdtempSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {basename,dirname,join,resolve} from 'node:path'
import {createInterface} from 'node:readline'
import {chromium} from 'playwright'

const root=fileURLToPath(new URL('../../../',import.meta.url))
const arg=(name,fallback)=>{
  const index=process.argv.indexOf(name)
  return index>=0?process.argv[index+1]:fallback
}
const binary=resolve(arg('--binary',join(root,'target/debug/souldex-enterprise')))
const workerPath=arg('--runtime')
if(!workerPath || workerPath.startsWith('--'))throw Error('Supply the approved test worker using --runtime')
const runtime=resolve(workerPath)
const standaloneDigest=arg('--standalone-digest')
const managedSpill=process.argv.includes('--managed-spill')
const activityLayout=process.argv.includes('--activity-layout')
const investigations=process.argv.includes('--investigations')
const sourceAclSnapshot=process.argv.includes('--source-acl-snapshot')
const groupedReportRecovery=process.argv.includes('--grouped-report-recovery')
const groupedReportExports=process.argv.includes('--grouped-report-exports')||groupedReportRecovery
const groupedReconciliations=process.argv.includes('--grouped-reconciliations')||groupedReportExports
const recordReconciliations=process.argv.includes('--record-reconciliations')||groupedReconciliations
const reconciliations=process.argv.includes('--reconciliations')||recordReconciliations
const documentReportReopen=process.argv.includes('--document-report-reopen')
const documentReportExports=process.argv.includes('--document-report-exports')||documentReportReopen
const documentFormatDetection=process.argv.includes('--document-format-detection')
const documentComparisonExports=process.argv.includes('--document-comparison-exports')
const documentComparison=process.argv.includes('--document-comparison')||documentComparisonExports
const mixedDocumentSearch=process.argv.includes('--mixed-document-search')||documentReportExports||documentFormatDetection||documentComparison
const documentSearch=process.argv.includes('--document-search')||mixedDocumentSearch
const pdfSearch=process.argv.includes('--pdf-search')||mixedDocumentSearch
const documentSearchReopen=process.argv.includes('--document-search-reopen')||documentComparison
const financeReportNavigation=process.argv.includes('--finance-report-navigation')
const singleReportRecovery=process.argv.includes('--single-report-recovery')||financeReportNavigation
const financeExport=process.argv.includes('--finance-export')||singleReportRecovery
const directoryMemberships=process.argv.includes('--directory-memberships')||investigations||sourceAclSnapshot||reconciliations||documentSearch||pdfSearch||financeExport
const jsonlSchemaComparison=process.argv.includes('--jsonl-schema-comparison')
const jsonlSchemaDiscovery=process.argv.includes('--jsonl-schema-discovery')||jsonlSchemaComparison
const jsonlSourceIds=[...(jsonlSchemaDiscovery?['schema-jsonl-demo']:[]),...(jsonlSchemaComparison?['schema-jsonl-revised']:[])]
const schemaDiscovery=process.argv.includes('--schema-discovery')||jsonlSchemaDiscovery
const referenceSources=process.argv.includes('--reference-sources')
const spillBudget=1024**3
const screenshotPath=arg('--screenshots')
const screenshots=screenshotPath ? resolve(screenshotPath) : mkdtempSync(join(tmpdir(),'workspace-browser-'))
if(!screenshotPath) console.error('Temporary screenshots',screenshots)
mkdirSync(screenshots,{recursive:true})

function waitForOrigin(child) {
  const reader=createInterface({input:child.stdout})
  return new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(Error('Synthetic identity provider startup timed out')),15000)
    child.once('exit',code=>{clearTimeout(timeout);reject(Error('Fixture exited '+code))})
    reader.once('line',line=>{
      clearTimeout(timeout)
      try {
        const configuration=JSON.parse(line)
        assert.equal(new URL(configuration.origin).hostname,'127.0.0.1')
        resolve(configuration)
      }catch(error){reject(error)}
    })
  })
}
const fixture=spawn('python3.14',['-IBS',join(root,'crates/enterprise/tests/browser_http.py'),
  '--binary',binary,'--runtime',runtime,'--serve-browser-fixture','--choose-account',
  ...(standaloneDigest?['--standalone-digest',standaloneDigest]:[]),
  ...(managedSpill?['--managed-spill']:[]),...(directoryMemberships?['--directory-memberships']:[]),
  ...(referenceSources?['--reference-sources']:[]),...(reconciliations?['--reconciliations']:[]),...(groupedReconciliations?['--grouped-reconciliations']:[]),...(documentSearch?['--document-search']:[]),...(pdfSearch?['--pdf-search']:[]),...(jsonlSchemaDiscovery?['--jsonl-schema']:[]),...(jsonlSchemaComparison?['--jsonl-schema-comparison']:[])],
  {cwd:root,stdio:['ignore','pipe','inherit']})
let browser
const pageErrors=[]
const apiRequests=new WeakMap()
try {
  const {origin,workspace_url:workspace,directory_fixture:directory}=await waitForOrigin(fixture)
  assert.equal(!!directory,directoryMemberships)
  browser=await chromium.launch(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN,headless:true}:
    {channel:'chrome',headless:true,args:['--disable-background-networking']})
  async function newContext() {
    const context=await browser.newContext({viewport:{width:1280,height:900},acceptDownloads:true})
    await context.route('**/*',route=>{
      const url=new URL(route.request().url())
      if(url.hostname!=='127.0.0.1')return route.abort()
      return route.continue()
    })
    return context
  }
  function observe(page) {
    if(investigations)apiRequests.set(page,[])
    page.setDefaultTimeout(10000)
    page.on('pageerror',error=>pageErrors.push(error.message))
    page.on('dialog',dialog=>dialog.accept())
    page.on('request',request=>{
      const url=new URL(request.url())
      if(url.origin===origin&&url.pathname.startsWith('/v1/')&&request.method()==='POST'){
        if(investigations)apiRequests.get(page).push({path:url.pathname,body:request.postDataJSON()})
        const headers=request.headers()
        if(headers.authorization||!headers['x-souldex-csrf'])pageErrors.push('Incorrect browser authentication boundary')
      }
    })
    return page
  }
  const visible=async(locator)=>{await locator.waitFor({state:'visible'});return locator}
  const exactButton=(page,name)=>page.getByRole('button',{name,exact:true})
  async function post(page,route,click) {
    const [response]=await Promise.all([page.waitForResponse(r=>r.url()===origin+route&&r.request().method()==='POST'),click()])
    assert.equal(response.status(),200,'Unexpected response from '+route)
    return response.json()
  }
  async function loseCommittedResponse(page,path,click) {
    const url=origin+path
    let resolveFetch,rejectFetch
    const intercepted=new Promise((resolve,reject)=>{resolveFetch=resolve;rejectFetch=reject})
    const lose=async route=>{
      try {
        const response=await route.fetch({timeout:15000})
        assert.equal(response.status(),200)
        const value=await response.json()
        await route.abort()
        resolveFetch(value)
      }catch(error){rejectFetch(error)}
    }
    await page.route(url,lose)
    try {await click();return await intercepted}
    finally {await page.unroute(url,lose)}
  }
  async function evidenceRow(block,label) {
    const term=block.locator('dt').filter({hasText:label})
    await visible(term)
    assert.equal(await term.count(),1,'ambiguous resource evidence label '+label)
    return term.locator('xpath=following-sibling::dd[1]')
  }
  async function exactBytes(block,label,value,he=false) {
    const row=await evidenceRow(block,label)
    const expected=value.toLocaleString(he?'he-IL':'en-US')+' '+(he?'בתים':'bytes')
    assert.ok((await row.innerText()).includes(expected),'exact byte value omitted: '+label)
  }
  async function spillOverview(page,capabilities,he=false) {
    assert.equal(capabilities.finance_spill_configured,true)
    assert.equal(capabilities.finance_spill_max_job_bytes,spillBudget)
    assert.ok(Number.isSafeInteger(capabilities.finance_spill_memory_bytes)&&capabilities.finance_spill_memory_bytes>0)
    const service=page.locator('section.card').filter({has:page.getByRole('heading',{name:he?'יכולות השירות':'Service capabilities',exact:true})})
    const configured=await evidenceRow(service,he?'אחסון זמני בדיסק לחישובים כספיים':'Finance temporary disk storage')
    assert.equal((await configured.innerText()).trim(),he?'מוגדר':'Configured')
    await exactBytes(service,he?'תקציב אחסון זמני למשימת חישוב כספי':'Finance temporary storage budget per job',spillBudget,he)
    await exactBytes(service,he?'תקציב זיכרון למנוע החישוב הכספי':'Finance engine memory budget',capabilities.finance_spill_memory_bytes,he)
  }
  async function spillEvidence(page,resources,he=false) {
    const result=page.locator('section.card').filter({has:page.getByRole('heading',{name:he?'תוצאה כספית מאומתת':'Verified financial result',exact:true})})
    const disclosure=result.locator('details').filter({has:page.getByText(he?'משאבי הרצה':'Execution resources',{exact:true})})
    await visible(disclosure.locator('summary'))
    if(!await disclosure.evaluate(node=>node.open))await disclosure.locator('summary').click()
    await exactBytes(disclosure,he?'תקציב זיכרון למנוע החישוב':'Engine memory budget',resources.engine_memory_bytes,he)
    await exactBytes(disclosure,he?'תקציב אחסון זמני':'Temporary storage budget',resources.spill_budget_bytes,he)
    await exactBytes(disclosure,he?'שיא הגודל הלוגי הכולל של הקבצים הזמניים שנמדד בדגימות':'Peak sampled total temporary-file size',resources.sampled_peak_spill_logical_bytes,he)
    await exactBytes(disclosure,he?'שיא סך שטח הדיסק שהוקצה ונמדד בדגימות':'Peak sampled total allocated disk space',resources.sampled_peak_spill_allocated_bytes,he)
    await visible(disclosure.getByText(he?'אלה הערכים המרביים שנצפו בדגימות במהלך ההרצה.':'These are the largest observed samples during execution.',{exact:true}))
  }
  function checkMembership(page,who,revision) {
    assert.equal(page.memberships.length,1)
    const membership=page.memberships[0]
    assert.equal(membership.tenant,directory.tenant)
    assert.equal(membership.workspace,directory.workspace)
    assert.equal(membership.policy_revision,revision)
    assert.deepEqual([...membership.roles].sort(),who==='member'?['auditor','member']:['approver','metric_reviewer'])
    return membership
  }
  async function directoryEvidence(page,who,memberships,sources,he) {
    const membership=checkMembership(memberships,who,directory.policy_revision)
    const deadline=directory.snapshot.valid_until
    assert.equal(membership.valid_until,deadline,'membership must be bounded by the directory snapshot')
    assert.equal(sources.valid_until,deadline)
    assert.equal(sources.policy_revision,membership.policy_revision)
    assert.deepEqual(sources.sources.map(source=>source.source.id),[...(reconciliations?['budget']:[]),...(groupedReconciliations?['child-entries']:[]),...(documentSearch?['knowledge-note','knowledge-policy']:[]),'ledger',...(pdfSearch?['pdf-note','pdf-policy']:[]),...jsonlSourceIds,'supplies'])
    const expectedActions=who==='member'?['analyze','export','read','submit_job']:['approve_metric','approve_operation']
    for(const source of sources.sources){
      assert.equal(source.valid_until,deadline)
      assert.deepEqual([...source.actions].sort(),expectedActions)
    }
    await selectSource(page,'ledger')
    const scope=page.locator('section.card').filter({has:page.getByRole('heading',{name:he?'היקף העבודה הנוכחי':'Current scope',exact:true})})
    const expected=await page.evaluate(({deadline,he})=>new Intl.DateTimeFormat(he?'he-IL':'en',
      {dateStyle:'medium',timeStyle:'short'}).format(new Date(deadline*1000)),{deadline,he})
    for(const label of he?['הרשאה בתוקף עד','גישת מקור בתוקף עד']:['Membership valid until','Source access valid until']){
      const value=await evidenceRow(scope,label)
      assert.equal((await value.innerText()).trim(),expected,'directory access deadline was not rendered')
    }
    await screenshot(page,he?'directory-access-he.png':'directory-access-en.png')
  }
  function revokeDirectoryMember() {
    // The fixture supplies a disposable operator directory to this process,
    // never to browser JavaScript or an HTTP endpoint.
    assert.equal(basename(directory.service_dir),'service')
    assert.ok(basename(dirname(directory.service_dir)).startsWith('souldex-browser-'))
    const original=directory.snapshot
    const now=Math.floor(Date.now()/1000)
    const snapshot={...original,generation:original.generation+1,observed_at:now,valid_until:now+300,
      members:original.members.filter(member=>member.subject==='synthetic-browser-reviewer')}
    assert.equal(snapshot.members.length,1)
    const command=spawnSync(binary,['admin',directory.service_dir],{encoding:'utf-8',timeout:15000,
      input:JSON.stringify({operation:'directory_snapshot',tenant:directory.tenant,snapshot})})
    assert.ifError(command.error)
    assert.equal(command.status,0,'disposable directory update failed')
    const result=JSON.parse(command.stdout)
    assert.equal(result.directory.generation,snapshot.generation)
    assert.equal(result.directory.subjects,1)
    assert.equal(result.directory.memberships,1)
    assert.equal(result.directory.valid_until,snapshot.valid_until)
    assert.equal(result.directory.active,true)
    assert.equal(result.removed,1)
    assert.equal(result.added,0)
    assert.equal(result.replayed,false)
    assert.ok(result.directory.policy_revision>directory.policy_revision)
    return result.directory
  }
  async function login(page,who,he=false) {
    let loginOrigin='not observed'
    page.on('request',request=>{
      if(request.url()===origin+'/auth/login'&&request.method()==='POST'){
        void request.headerValue('origin').then(value=>{loginOrigin=value??'missing'})
      }
    })
    await page.goto(workspace)
    await visible(exactButton(page,'Sign in with your organization'))
    if(he)await exactButton(page,'עברית').click()
    await exactButton(page,he?'כניסה באמצעות הארגון':'Sign in with your organization').click()
    const chooser=exactButton(page,who==='member'?'Sign in as member':'Sign in as reviewer')
    try{await visible(chooser)}catch{
      throw Error('Login form did not reach the synthetic IdP (Origin '+loginOrigin+'): '+new URL(page.url()).pathname+' '+(await page.locator('body').innerText()).slice(0,220))
    }
    const discovery=managedSpill||directoryMemberships?page.waitForResponse(r=>r.url()===origin+'/v1/session/workspaces'&&r.request().method()==='POST'):null
    const sources=directoryMemberships?page.waitForResponse(r=>r.url()===origin+'/v1/session/sources'&&r.request().method()==='POST'):null
    await chooser.click()
    await page.waitForURL(origin+'/workspace')
    await visible(page.locator('#workspace-selector'))
    await page.locator('#source-selector option').filter({hasText:'ledger'}).waitFor({state:'attached'})
    assert.equal(await page.locator('html').getAttribute('dir'),he?'rtl':'ltr')
    assert.deepEqual(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k!=='souldex-workspace-language')),[])
    assert.equal(await page.evaluate(()=>sessionStorage.length),0)
    if(discovery){
      const response=await discovery
      assert.equal(response.status(),200)
      const memberships=await response.json()
      if(directoryMemberships){
        const sourceResponse=await sources
        assert.equal(sourceResponse.status(),200)
        await directoryEvidence(page,who,memberships,await sourceResponse.json(),he)
      }
      if(managedSpill)await spillOverview(page,memberships.capabilities,he)
      return memberships.capabilities
    }
  }
  async function selectSource(page,name) {
    await visible(page.locator('#source-selector'))
    await page.locator('#source-selector').selectOption({label:name})
    await page.waitForFunction(expected=>{
      const selector=document.getElementById('source-selector')
      return selector?.selectedOptions[0]?.textContent===expected&&!selector.disabled
    },name)
  }
  async function screenshot(page,name) {
    await page.screenshot({path:join(screenshots,name),fullPage:true,animations:'disabled'})
  }

  async function captureDocumentReopenCode(page,view) {
    await visible(page.locator('#document-search-copy-code'))
    await page.locator('#document-search-copy-code').click()
    const code=await page.locator('#document-search-reopen-code').inputValue(),lookup=JSON.parse(code)
    assert.deepEqual(Object.keys(lookup).sort(),['documents','job_id','limit','policy_revision','receipt_sha256','search_id','tenant','workspace'])
    assert.equal(lookup.job_id,view.job_id)
    assert.equal(lookup.receipt_sha256,view.receipt_sha256)
    assert.equal(lookup.search_id,view.search_id)
    assert.equal(lookup.policy_revision,view.policy_revision)
    for(const doc of lookup.documents){
      assert.deepEqual(Object.keys(doc).sort(),['format','source'])
      assert.deepEqual(Object.keys(doc.source).sort(),['acl_revision','id','version'])
    }
    assert.ok(!code.includes(view.result.query),'reopen code contains the original query')
    assert.deepEqual(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k!=='souldex-workspace-language')),[])
    assert.equal(await page.evaluate(()=>sessionStorage.length),0)
    return code
  }
  async function verifyDocumentReopen(page,code,original,resultId) {
    await page.locator('#document-search-reopen-code').fill(code)
    const request=page.waitForRequest(r=>r.url()===origin+'/v1/document-search/reopen'&&r.method()==='POST')
    const reopened=await post(page,'/v1/document-search/reopen',()=>page.locator('#document-search-reopen').click())
    assert.deepEqual((await request).postDataJSON(),JSON.parse(code))
    const {job_id,receipt_sha256,...plan}=JSON.parse(code)
    assert.deepEqual(reopened.plan,{...plan,query:original.result.query})
    assert.equal(reopened.view.job_id,job_id)
    assert.equal(reopened.view.receipt_sha256,receipt_sha256)
    assert.deepEqual(reopened.view,original)
    await visible(page.locator(resultId))
    assert.equal(await page.locator('#document-search-query').inputValue(),original.result.query)
    assert.equal(await page.locator('#document-search-id').inputValue(),original.search_id)
  }
  async function reloadAndReopenDocument(page,original,resultId) {
    const code=await captureDocumentReopenCode(page,original)
    const selected=await page.locator('#source-selector').inputValue()
    await page.reload({waitUntil:'domcontentloaded'})
    await visible(page.locator('#nav-document-search'))
    if(selected){await page.locator('#source-selector').selectOption(selected)}
    await page.locator('#nav-document-search').click()
    assert.equal(await page.locator('#document-search-query').inputValue(),'')
    assert.equal(await page.locator('#document-search-reopen-code').inputValue(),'')
    assert.equal(await page.locator(resultId).count(),0)
    await verifyDocumentReopen(page,code,original,resultId)
    return code
  }
  async function verifyDocumentReopenAfterSignIn(code,original,resultId) {
    const context=await newContext()
    try{
      const page=observe(await context.newPage())
      await page.goto(workspace)
      await visible(exactButton(page,'Sign in with your organization'))
      await exactButton(page,'Sign in with your organization').click()
      await visible(exactButton(page,'Sign in as member'))
      await exactButton(page,'Sign in as member').click()
      await page.waitForURL(origin+'/workspace')
      await visible(page.locator('#nav-document-search'))
      await page.locator('#nav-document-search').click()
      assert.equal(await page.locator('#document-search-query').inputValue(),'')
      assert.equal(await page.locator('#document-search-reopen-code').inputValue(),'')
      await verifyDocumentReopen(page,code,original,resultId)
      await exactButton(page,'Sign out').click()
      await visible(exactButton(page,'Sign in with your organization'))
    }finally{await context.close()}
  }
  async function rawDocumentApproval(page,path,body) {
    return page.evaluate(async ({path,body})=>{
      const session=await (await fetch('/v1/browser/session',{credentials:'same-origin',cache:'no-store'})).json()
      const response=await fetch('/v1/approvals/'+path,{method:'POST',credentials:'same-origin',cache:'no-store',
        headers:{'Content-Type':'application/json','X-SOULDEX-CSRF':session.csrf_token},body:JSON.stringify(body)})
      return {status:response.status,body:await response.json()}
    },{path,body})
  }
  async function releaseVerifiedDocumentReport(member,reviewer,original,lose=false) {
    const requested=await post(member,'/v1/approvals/request-document',()=>member.locator('#document-export-request').click())
    assert.equal(requested.document_receipt_sha256,original.receipt_sha256)
    assert.deepEqual(requested.files.map(file=>file.filename),['document-search-citations.csv','document-search-evidence.json'])
    await visible(member.locator('#document-export-review-code'))
    const code=await member.locator('#document-export-review-code').inputValue(),expected=JSON.parse(code),lookup=expected.lookup
    assert.deepEqual(Object.keys(expected).sort(),['action_sha256','artifact_sha256','lookup'])
    assert.equal(expected.action_sha256,requested.approval.action_sha256)
    assert.equal(expected.artifact_sha256,requested.approval.operation.artifact_sha256)
    assert.deepEqual(Object.keys(lookup).sort(),['approval_id','expected_document_receipt_sha256','sources','tenant','workspace'])
    assert.equal(lookup.approval_id,requested.approval.id)
    assert.equal(lookup.expected_document_receipt_sha256,original.receipt_sha256)
    assert.ok(!code.includes(original.result.query),'Approval locator includes search wording')
    for(const source of lookup.sources)assert.deepEqual(Object.keys(source).sort(),['acl_revision','id','version'])
    assert.deepEqual(await member.evaluate(()=>Object.keys(localStorage).filter(k=>k!=='souldex-workspace-language')),[])
    assert.equal(await member.evaluate(()=>sessionStorage.length),0)
    // The requester cannot review its own release; the separately authenticated
    // reviewer supplies the exact ordered scope copied from the requester.
    const selfReview=await rawDocumentApproval(member,'review-document',lookup)
    assert.equal(selfReview.status,403)
    assert.ok(!selfReview.body.artifact_json)
    await reviewer.bringToFront()
    await visible(reviewer.locator('#nav-review'))
    await reviewer.locator('#nav-review').click()
    await visible(reviewer.locator('#document-review-code'))
    const reordered=await rawDocumentApproval(reviewer,'review-document',{...lookup,sources:[...lookup.sources].reverse()})
    assert.ok([403,409].includes(reordered.status),'Wrong ordered approval scope received artifact')
    assert.ok(!reordered.body.artifact_json)
    await reviewer.locator('#document-review-code').fill(code)
    if(lose){
      // The handoff pins the approval identity and artifact hash independently
      // of the review response. Even a changed artifact with a matching new
      // checksum must be withheld before the reviewer can approve anything.
      const url=origin+'/v1/approvals/review-document'
      const altered=async route=>{
        const response=await route.fetch()
        assert.equal(response.status(),200)
        const body=await response.json()
        body.artifact_json+='\n'
        body.approval.operation.artifact_sha256=createHash('sha256').update(body.artifact_json).digest('hex')
        await route.fulfill({response,json:body})
      }
      await reviewer.route(url,altered)
      try{
        const tampered=await post(reviewer,'/v1/approvals/review-document',()=>reviewer.locator('#document-review-open').click())
        assert.equal(tampered.approval.action_sha256,expected.action_sha256)
        assert.notEqual(tampered.approval.operation.artifact_sha256,expected.artifact_sha256)
        assert.equal(createHash('sha256').update(tampered.artifact_json).digest('hex'),tampered.approval.operation.artifact_sha256)
        await reviewer.waitForFunction(()=>!document.getElementById('document-review-open')?.disabled)
        assert.equal(await reviewer.locator('#document-review-result,#document-review-approve').count(),0)
      }finally{await reviewer.unroute(url,altered)}
    }
    const reviewed=await post(reviewer,'/v1/approvals/review-document',()=>reviewer.locator('#document-review-open').click())
    assert.equal(reviewed.approval.action_sha256,requested.approval.action_sha256)
    const artifact=JSON.parse(reviewed.artifact_json),evidence=JSON.parse(artifact.files[1].content)
    assert.equal(artifact.kind,'document-search-report-export-v1')
    assert.equal(createHash('sha256').update(reviewed.artifact_json).digest('hex'),requested.approval.operation.artifact_sha256)
    assert.equal(evidence.locator.job_id,original.job_id)
    assert.equal(evidence.locator.receipt_sha256,original.receipt_sha256)
    assert.equal(evidence.plan.query,original.result.query)
    assert.deepEqual(evidence.locator.documents.map(doc=>doc.source),lookup.sources)
    assert.deepEqual(evidence.result,original.result)
    for(const [i,file] of artifact.files.entries()){
      assert.equal(createHash('sha256').update(file.content).digest('hex'),requested.files[i].sha256)
      assert.equal(Buffer.byteLength(file.content),requested.files[i].bytes)
    }
    const csv=artifact.files[0].content
    assert.ok(csv.startsWith('"record_type","source_id","format","source_version","page","line","line_start_byte","quote_start_byte","match_start_byte","matching_lines","occurrences","returned_passages","pages_without_text","exact_quote"\r\n'))
    assert.ok(csv.includes('"text:'+original.result.query+'"'))
    for(const source of lookup.sources)assert.ok(csv.includes('"source","text:'+source.id+'"'))
    for(const p of original.result.text.passages)assert.ok(csv.includes('"text:'+p.quote.replaceAll('"','""')+'"'))
    for(const w of original.result.pdf.passages)assert.ok(csv.includes('"text:'+w.passage.quote.replaceAll('"','""')+'"'))
    await visible(reviewer.locator('#document-review-result'))
    assert.equal(await reviewer.locator('#document-export-release').count(),0)
    if(lose)await screenshot(reviewer,'document-report-review-he.png')
    const approved=await post(reviewer,'/v1/approvals/approve-document',()=>reviewer.locator('#document-review-approve').click())
    assert.equal(approved.action_sha256,requested.approval.action_sha256)
    assert.equal(approved.operation.artifact_sha256,requested.approval.operation.artifact_sha256)
    await member.bringToFront()
    await visible(member.locator('#document-export-check'))
    await post(member,'/v1/approvals/status-document',()=>member.locator('#document-export-check').click())
    let released;
    if(lose){
      const committed=await loseCommittedResponse(member,'/v1/approvals/release-document',()=>member.locator('#document-export-release').click())
      assert.equal(committed.artifact_json,reviewed.artifact_json)
      await visible(member.getByText('The request could not be completed. Check the local service.',{exact:true}))
      assert.equal(await member.locator('#document-export-released,#document-export-download-csv,#document-export-download-json').count(),0)
      const checked=await post(member,'/v1/approvals/status-document',()=>member.locator('#document-export-check').click())
      assert.deepEqual(checked.consumption,committed.consumption)
      released=await post(member,'/v1/approvals/recover-document',()=>member.locator('#document-export-recover').click())
      assert.deepEqual(released,committed)
    }else released=await post(member,'/v1/approvals/release-document',()=>member.locator('#document-export-release').click())
    assert.equal(released.artifact_json,reviewed.artifact_json)
    await visible(member.locator('#document-export-released'))
    for(const [index,suffix] of ['csv','json'].entries()){
      const pending=member.waitForEvent('download')
      await member.locator('#document-export-download-'+suffix).click()
      const download=await pending
      assert.equal(download.suggestedFilename(),artifact.files[index].filename)
      assert.equal(readFileSync(await download.path(),'utf8'),artifact.files[index].content)
    }
    if(lose&&documentReportReopen){
      await member.locator('#document-export-copy-reopen').click()
      const code=await member.locator('#document-search-reopen-code').inputValue(),envelope=JSON.parse(code)
      assert.deepEqual(Object.keys(envelope).sort(),['action_sha256','approval_id','artifact_sha256','kind','locator'])
      assert.equal(envelope.kind,'document-report-reopen-v1')
      assert.equal(envelope.approval_id,lookup.approval_id)
      assert.equal(envelope.action_sha256,requested.approval.action_sha256)
      assert.equal(envelope.artifact_sha256,requested.approval.operation.artifact_sha256)
      assert.equal(envelope.locator.receipt_sha256,original.receipt_sha256)
      assert.equal(Object.hasOwn(envelope.locator,'query'),false)
      assert.equal(await member.evaluate(()=>sessionStorage.length),0)
      const selected=await member.locator('#source-selector').inputValue()
      await member.reload({waitUntil:'domcontentloaded'})
      await visible(member.locator('#nav-document-search'))
      if(selected)await member.locator('#source-selector').selectOption(selected)
      await member.locator('#nav-document-search').click()
      assert.equal(await member.locator('#document-search-query').inputValue(),'')
      const forged=JSON.stringify({...envelope,artifact_sha256:'0'.repeat(64)})
      await member.locator('#document-search-reopen-code').fill(forged)
      await post(member,'/v1/document-search/reopen',()=>member.locator('#document-search-reopen').click())
      await visible(member.getByText('The original search was verified. The earlier report approval could not be reopened.',{exact:true}))
      assert.equal(await member.locator('#document-export-recover,#document-export-released').count(),0)
      assert.equal(await member.locator('#document-export-id').inputValue(),'')
      await member.locator('#document-search-reopen-code').fill(code)
      const statusResponse=member.waitForResponse(r=>r.url()===origin+'/v1/approvals/status-document'&&r.request().method()==='POST')
      const opened=await post(member,'/v1/document-search/reopen',()=>member.locator('#document-search-reopen').click())
      assert.deepEqual(opened.view,original)
      const status=await statusResponse
      assert.equal(status.status(),200);assert.deepEqual((await status.json()).consumption,released.consumption)
      await visible(member.locator('#document-export-recover'))
      assert.equal(await member.locator('#document-export-id').inputValue(),lookup.approval_id)
      assert.equal(await member.locator('#document-export-released').count(),0)
      const recovered=await post(member,'/v1/approvals/recover-document',()=>member.locator('#document-export-recover').click())
      assert.deepEqual(recovered,released)
      await visible(member.locator('#document-export-released'))
      console.log('Verified owner report reopen code after real page reload, altered artifact pin withheld and same exact consumed files recovered.')
    }
    if(lose)await screenshot(member,'document-report-release-en.png')
    console.log('Document report exact approval '+JSON.stringify({approval:lookup.approval_id,receipt:original.receipt_sha256,
      artifact:requested.approval.operation.artifact_sha256,consumption:released.consumption.receipt_sha256,files:requested.files}))
    return {lookup,consumption:released.consumption}
  }
  async function refuseInvalidDocumentReopen(page,code,wrongScope=false) {
    let requests=0
    const observeRequest=r=>{if(r.url()===origin+'/v1/document-search/reopen'&&r.method()==='POST')requests++}
    page.on('request',observeRequest)
    try{
      await page.locator('#document-search-reopen-code').fill(code)
      await page.locator('#document-search-reopen').click()
      await visible(page.getByText(wrongScope?'The code belongs to a different workspace or an earlier policy revision. Check your current access.':
        'Check the entered identifiers, fields and values.',{exact:true}))
      assert.equal(await page.locator('#document-search-result,#pdf-search-result,#mixed-document-search-result,.document-passage-quote').count(),0)
      assert.equal(await page.locator('#document-search-query').inputValue(),'')
      assert.equal(requests,0,'invalid code must be withheld locally')
    }finally{page.off('request',observeRequest)}
  }

  async function openInvestigation(page) {
    await post(page,'/v1/metrics/list',()=>page.locator('#nav-investigation').click())
    await visible(page.locator('#investigation-question'))
  }
  async function localInvestigationAction(page,action) {
    const before=apiRequests.get(page).length
    await action()
    // Observe a bounded period after local composition/preview to catch any
    // unexpected deferred API dispatch, including sending the question itself.
    await page.waitForTimeout(200)
    assert.equal(apiRequests.get(page).length,before,'unconfirmed conversation sent an API request')
  }
  async function askInvestigation(page,question) {
    await localInvestigationAction(page,async()=>{
      await page.locator('#investigation-question').fill(question)
      await page.locator('#investigation-prepare').click()
    })
  }
  async function confirmInvestigation(page,plan,he=false) {
    const scope=JSON.parse(await page.locator('#workspace-selector').inputValue())
    const [id,version,acl_revision]=JSON.parse(await page.locator('#source-selector').inputValue())
    const request=page.waitForRequest(r=>r.url()===origin+'/v1/investigations/run'&&r.method()==='POST')
    const view=await post(page,'/v1/investigations/run',()=>page.locator('#investigation-run').click())
    const body=(await request).postDataJSON()
    assert.match(body.investigation_id,/^[a-f0-9]{32}$/)
    assert.deepEqual(body,{tenant:scope[0],workspace:scope[1],source:{id,version,acl_revision},
      policy_revision:directory.policy_revision,investigation_id:body.investigation_id,plan})
    assert.equal(view.investigation_id,body.investigation_id)
    assert.equal(view.policy_revision,body.policy_revision)
    assert.deepEqual(view.source,body.source)
    assert.equal(view.kind,plan.kind)
    assert.equal(view.state,'completed')
    const result=await visible(page.locator('#investigation-result'))
    await visible(result.getByText(he?'החקירה אומתה':'Investigation verified',{exact:true}))
    await visible(result.getByText(view.investigation_id,{exact:true}))
    assert.equal(await page.locator('#investigation-run').count(),0)
    return {view,result}
  }
  async function verifyInvestigationReceipt(details,receipt,view,kind) {
    assert.equal(receipt.kind,kind+'_job')
    assert.equal(receipt.state,'completed')
    assert.equal(receipt.policy_revision,view.policy_revision)
    assert.equal(receipt.result.version,view.source.version)
    assert.match(receipt.job_id,/^inv-[a-f0-9]{64}$/)
    assert.match(receipt.receipt_sha256,/^[a-f0-9]{64}$/)
    await details.locator(':scope > summary').click()
    await visible(details.getByText(receipt.job_id,{exact:true}))
    await visible(details.getByText(receipt.receipt_sha256,{exact:true}))
    await visible(details.getByText(view.source.version,{exact:true}))
  }
  async function profileSource(page,expectedFields,expectedRows,expectedMissing) {
    await askInvestigation(page,'Profile this source and show missing values.')
    const preview=await visible(page.locator('#investigation-plan'))
    await visible(preview.getByRole('heading',{name:'Confirm this investigation plan',exact:true}))
    assert.equal(await page.locator('#investigation-result').count(),0)
    const {view,result}=await confirmInvestigation(page,{kind:'profile'})
    assert.equal(view.schema.result.exact_header,true)
    assert.deepEqual(view.schema.result.fields,expectedFields)
    assert.equal(view.quality.result.rows,String(expectedRows))
    const expectedQuality=expectedFields.map(({name},i)=>({name,present:String(expectedRows-expectedMissing[i]),missing:String(expectedMissing[i])}))
    assert.deepEqual(view.quality.result.fields,expectedQuality)
    assert.notEqual(view.schema.job_id,view.quality.job_id)
    await visible(result.getByRole('heading',{name:'Detected source schema',exact:true}))
    await visible(result.getByRole('heading',{name:'Verified quality report',exact:true}))
    const tables=result.locator('table')
    assert.equal(await tables.count(),2)
    assert.deepEqual(await tables.nth(0).locator('tbody tr').allInnerTexts(),expectedFields.map(({name,kind})=>name+'\t'+(kind==='decimal'?'DECIMAL(38,12)':'Text')))
    assert.deepEqual(await tables.nth(1).locator('tbody tr').allInnerTexts(),expectedQuality.map(({name,present,missing})=>[name,present,missing].join('\t')))
    const receipts=result.locator('details')
    assert.equal(await receipts.count(),2)
    await verifyInvestigationReceipt(receipts.nth(0),view.schema,view,'schema')
    await verifyInvestigationReceipt(receipts.nth(1),view.quality,view,'quality')
    return view
  }
  async function cancelPendingInvestigation(page) {
    await askInvestigation(page,'Profile the source.')
    // Preserve the real authenticated gateway response while the browser
    // is waiting, so cancellation wins even with the very small fixture CSV.
    // No replacement result or cancellation response is manufactured.
    let releaseResponse,finished,resolveResponse,rejectResponse
    const responseGate=new Promise(resolve=>{releaseResponse=resolve})
    const done=new Promise(resolve=>{finished=resolve})
    const fetched=new Promise((resolve,reject)=>{resolveResponse=resolve;rejectResponse=reject})
    const url=origin+'/v1/investigations/run'
    const hold=async route=>{
      try {
        const response=await route.fetch({timeout:15000})
        resolveResponse(response.status())
        await responseGate
        // The application deliberately aborts the pending fetch on cancel.
        await route.fulfill({response}).catch(()=>{})
      }catch(error){rejectResponse(error)}finally{finished()}
    }
    await page.route(url,hold)
    try {
      const request=page.waitForRequest(r=>r.url()===url&&r.method()==='POST')
      await page.locator('#investigation-run').click()
      await visible(page.locator('#investigation-cancel'))
      assert.equal(await fetched,200)
      assert.equal(await page.locator('#source-selector').isDisabled(),true)
      assert.equal(await page.locator('#nav-investigation').isDisabled(),true)
      const body=(await request).postDataJSON()
      const cancel=await post(page,'/v1/investigations/cancel',()=>page.locator('#investigation-cancel').click())
      assert.deepEqual(apiRequests.get(page).findLast(item=>item.path==='/v1/investigations/cancel').body,body)
      assert.deepEqual(cancel,{investigation_id:body.investigation_id,policy_revision:body.policy_revision,state:'cancelled'})
      await visible(page.getByText('Investigation cancelled.',{exact:true}))
      releaseResponse()
      await done
      assert.equal(await page.locator('#investigation-result,#investigation-run,#investigation-cancel').count(),0)
      await screenshot(page,'investigation-cancelled-en.png')
    }finally{
      releaseResponse()
      await page.unroute(url,hold)
    }
  }

  const memberContext=await newContext()
  const member=observe(await memberContext.newPage())
  const memberCapabilities=await login(member,'member')
  if(!directoryMemberships)await selectSource(member,'ledger')
  let observedJsonlLookup=null;
  let observedJsonlComparison=null;
  if(jsonlSchemaDiscovery){
    assert.equal(memberCapabilities.jsonl_schema_discovery,true);
    await selectSource(member,'schema-jsonl-demo');
    await member.locator('#nav-schema').click();
    const url=origin+'/v1/jobs/schema-jsonl',request=member.waitForRequest(r=>r.url()===url&&r.method()==='POST');
    const verified=await post(member,'/v1/jobs/schema-jsonl',()=>member.locator('#jsonl-schema-run').click());
    const {idempotency_key,...lookup}=(await request).postDataJSON();
    assert.equal(idempotency_key,lookup.job_id);
    observedJsonlLookup=lookup;
    assert.equal(verified.kind,'jsonl_schema_job');
    assert.equal(verified.result.complete,true);
    assert.deepEqual([verified.result.rows,verified.result.physical_lines,verified.result.blank_lines],[3,4,1]);
    const counts=Object.fromEntries(verified.result.fields.map(field=>[JSON.stringify(field.path),field]));
    function expected(path,present,types){
      const field=counts[JSON.stringify(path)];
      assert.ok(field);
      assert.equal(field.present,present);
      assert.equal(field.missing,3-present);
      assert.deepEqual(Object.fromEntries(Object.entries(field.types).filter(([,count])=>count!==0)),types);
    }
    expected([''],1,{number:1});
    expected(['a'],3,{boolean:1,object:2});
    expected(['a','b'],2,{null:1,number:1});
    expected(['a.b'],2,{null:1,string:1});
    expected(['a/b'],1,{object:1});
    expected(['a/b','~key'],1,{string:1});
    expected(['active'],2,{null:1,boolean:1});
    expected(['id'],3,{number:1,string:2});
    expected(['tags'],2,{array:2});
    expected(['שם'],1,{string:1});
    assert.equal(Object.keys(counts).length,10);
    await visible(member.locator('#jsonl-schema-result'));
    const rows=await member.locator('#jsonl-schema-fields tbody tr').evaluateAll(rows=>
      rows.map(row=>Array.from(row.cells).map(cell=>cell.textContent)));
    assert.ok(rows.some(row=>JSON.stringify(row)===JSON.stringify(['["a","b"]','2','1','1','0','1','0','0','0'])));
    assert.ok(rows.some(row=>JSON.stringify(row)===JSON.stringify(['["a.b"]','2','1','1','0','0','1','0','0'])));
    assert.equal(rows.length,10);
    await screenshot(member,'jsonl-structure-en.png');
    await exactButton(member,'עברית').click();
    await member.setViewportSize({width:390,height:844});
    await visible(member.getByRole('heading',{name:'מבנה JSON Lines מאומת',exact:true}));
    assert.ok(await member.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await screenshot(member,'jsonl-structure-he-mobile.png');
    await member.setViewportSize({width:1280,height:900});
    await exactButton(member,'English').click();
    await member.reload({waitUntil:'domcontentloaded'});
    await selectSource(member,'schema-jsonl-demo');
    await member.locator('#nav-schema').click();
    const statusUrl=origin+'/v1/jobs/schema-jsonl/status';
    const prepareStatus=async()=>{
      const field=member.locator('#jsonl-schema-job-id');
      if(!await field.isVisible())await member.getByText('Check an existing JSON Lines inspection',{exact:true}).click();
      await field.fill(lookup.job_id);
    };
    await prepareStatus();
    assert.deepEqual(await post(member,'/v1/jobs/schema-jsonl/status',()=>member.locator('#jsonl-schema-status').click()),verified);
    await visible(member.locator('#jsonl-schema-result'));
    const altered=async route=>{
      const response=await route.fetch();assert.equal(response.status(),200);
      const body=await response.json();body.result.fields[0].missing+=1;
      await route.fulfill({response,json:body});
    };
    await member.route(statusUrl,altered);
    try{
      await prepareStatus();
      await post(member,'/v1/jobs/schema-jsonl/status',()=>member.locator('#jsonl-schema-status').click());
      await visible(member.getByText('The local service or analytical worker is temporarily unavailable.',{exact:true}));
      assert.equal(await member.locator('#jsonl-schema-result').count(),0);
    }finally{await member.unroute(statusUrl,altered);}
    const trackedStatus=()=>member.getByRole('region',{name:'Current job',exact:true}).getByRole('button',{name:'Check status',exact:true}).click();
    assert.deepEqual(await post(member,'/v1/jobs/schema-jsonl/status',trackedStatus),verified);
    await visible(member.locator('#jsonl-schema-result'));
    await member.route(statusUrl,altered);
    try{
      await post(member,'/v1/jobs/schema-jsonl/status',trackedStatus);
      await visible(member.getByText('The local service or analytical worker is temporarily unavailable.',{exact:true}));
      assert.equal(await member.locator('#jsonl-schema-result').count(),0);
    }finally{await member.unroute(statusUrl,altered);}
    assert.deepEqual(await post(member,'/v1/jobs/schema-jsonl/status',trackedStatus),verified);
    await visible(member.locator('#jsonl-schema-result'));
    if(jsonlSchemaComparison){
      assert.equal(memberCapabilities.jsonl_schema_comparison,true);
      const baseline=await member.locator('#jsonl-schema-comparison-code').textContent();
      assert.deepEqual(JSON.parse(baseline),{lookup,receipt_sha256:verified.receipt_sha256});
      await selectSource(member,'schema-jsonl-revised');
      await member.locator('#nav-schema').click();
      const changed=await post(member,'/v1/jobs/schema-jsonl',()=>member.locator('#jsonl-schema-run').click());
      await visible(member.locator('#jsonl-schema-result'));
      assert.deepEqual([changed.result.rows,changed.result.physical_lines,changed.result.blank_lines],[2,2,0]);
      const second=await member.locator('#jsonl-schema-comparison-code').textContent();
      observedJsonlComparison={baseline:JSON.parse(baseline),comparison:JSON.parse(second)};
      assert.equal(observedJsonlComparison.comparison.lookup.source.id,'schema-jsonl-revised');
      assert.equal(observedJsonlComparison.comparison.receipt_sha256,changed.receipt_sha256);
      await member.reload({waitUntil:'domcontentloaded'});
      await selectSource(member,'schema-jsonl-revised');
      await member.locator('#nav-schema').click();
      const comparePath='/v1/jobs/schema-jsonl/compare',compareUrl=origin+comparePath;
      const firstCode=member.locator('#jsonl-comparison-code-0'),secondCode=member.locator('#jsonl-comparison-code-1');
      await firstCode.fill(baseline);await secondCode.fill(second);
      const observed=[];
      const onRequest=request=>{if(request.method()==='POST'&&request.url().startsWith(origin+'/v1/jobs/'))observed.push(new URL(request.url()).pathname);};
      member.on('request',onRequest);
      const compare=()=>post(member,comparePath,()=>member.locator('#jsonl-comparison-verify').click());
      const compared=await compare();
      member.off('request',onRequest);
      assert.deepEqual(observed,[comparePath]);
      assert.deepEqual(compared.baseline,verified);assert.deepEqual(compared.comparison,changed);
      await visible(member.locator('#jsonl-comparison-result'));
      const actual=await member.locator('#jsonl-comparison-table tbody tr').evaluateAll(rows=>Object.fromEntries(rows.map(row=>{
        const [path,...cells]=Array.from(row.cells).map(cell=>cell.textContent);return [path,cells];
      })));
      assert.equal(Object.keys(actual).length,12);
      assert.deepEqual(actual['["a","b"]'],['Both','2 / 1','Null 1Number 1','1 / 1','String 1']);
      assert.deepEqual(actual['["a.b"]'],['Both','2 / 1','Null 1String 1','1 / 1','Number 1']);
      assert.deepEqual(actual['["active"]'],['Baseline only','2 / 1','Null 1Boolean 1','0 / 2','—']);
      assert.deepEqual(actual['["new"]'],['Comparison only','0 / 3','—','2 / 0','Boolean 1Array 1']);
      assert.deepEqual(actual['[""]'],['Baseline only','1 / 2','Number 1','0 / 2','—']);
      await screenshot(member,'jsonl-comparison-en.png');
      await exactButton(member,'עברית').click();
      await member.setViewportSize({width:390,height:844});
      await visible(member.getByRole('heading',{name:'השוואת סכמות מאומתת',exact:true}));
      assert.ok(await member.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await screenshot(member,'jsonl-comparison-he-mobile.png');
      await member.setViewportSize({width:1280,height:900});await exactButton(member,'English').click();
      const damaged=async route=>{
        const response=await route.fetch();assert.equal(response.status(),200);
        const body=await response.json();body.comparison.result.fields[0].missing+=1;
        await route.fulfill({response,json:body});
      };
      await member.route(compareUrl,damaged);
      try{
        await compare();
        await visible(member.getByText('The local service or analytical worker is temporarily unavailable.',{exact:true}));
        assert.equal(await member.locator('#jsonl-comparison-result').count(),0);
      }finally{await member.unroute(compareUrl,damaged);}
      assert.deepEqual(await compare(),compared);
      await visible(member.locator('#jsonl-comparison-result'));
      let release;
      const gated=new Promise(resolve=>{release=resolve;});
      const hold=async route=>{
        const response=await route.fetch();assert.equal(response.status(),200);
        await gated;await route.fulfill({response});
      };
      await member.route(compareUrl,hold);
      try{
        const waiting=member.waitForRequest(request=>request.url()===compareUrl&&request.method()==='POST');
        await member.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
        await waiting;
        assert.equal(await member.locator('#jsonl-comparison-result').count(),0);
        release();await visible(member.locator('#jsonl-comparison-result'));
      }finally{release();await member.unroute(compareUrl,hold);}
      await secondCode.fill(baseline);
      assert.equal(await member.locator('#jsonl-comparison-result').count(),0);
      await member.locator('#jsonl-comparison-verify').click();
      await visible(member.getByText('Check the entered identifiers, fields and values.',{exact:true}));
      await secondCode.fill(second);assert.deepEqual(await compare(),compared);
      await visible(member.locator('#jsonl-comparison-result'));
      console.log('Verified actual pair of current JSON Lines schemas after reload, exact twelve-path type and coverage differences, both languages, no new job, corrupted result withheld and resumed pair revalidated.');
    }
    await selectSource(member,'ledger');
    await member.locator('#nav-schema').click();
    assert.equal(await member.locator('#jsonl-schema-result').count(),0);
    console.log('Verified actual full JSON Lines nested schema, distinct dotted and nested keys, null vs missing, atomic arrays, EN/HE typed paths, reload exact receipt and malformed status withholding.');
  }
  if(schemaDiscovery){
    assert.equal(memberCapabilities.csv_schema_discovery,true)
    await member.locator('#nav-schema').click()
    const schema=await post(member,'/v1/jobs/schema-csv',()=>exactButton(member,'Inspect fields').click())
    assert.equal(schema.result.exact_header,true)
    assert.deepEqual(schema.result.fields,[{name:'Entry',kind:'text'},{name:'Amount',kind:'decimal'},
      {name:'Currency',kind:'text'},{name:'Period',kind:'decimal'}])
    await visible(member.getByRole('heading',{name:'Detected source schema',exact:true}))
    await screenshot(member,'schema-ledger-en.png')
    await exactButton(member,'Use detected schema in metric draft').click()
    for(const [i,field] of schema.result.fields.entries()){
      assert.equal(await member.locator('#schema-name-'+i).inputValue(),field.name)
      assert.equal(await member.locator('#schema-type-'+i).inputValue(),field.kind)
    }
  }else await member.locator('#nav-metrics').click()
  await visible(member.locator('#draft-id'))
  await member.locator('#draft-id').fill('pilot-spend')
  await member.locator('#draft-name').fill('Approved ledger spend')
  if(!schemaDiscovery)for(const [i,name] of ['Entry','Amount','Currency','Period'].entries())
      await member.locator('#schema-name-'+i).fill(name)
  await member.locator('#draft-amount').fill('Amount')
  await member.locator('#draft-currency').fill('Currency')
  await member.locator('#draft-code').fill('ILS')
  await member.locator('#draft-period').fill('Period')
  await member.locator('#draft-key').fill('Entry')
  const draft=await post(member,'/v1/metrics/propose',()=>exactButton(member,'Submit draft for review').click())
  assert.equal(draft.version,1)
  assert.equal(draft.active,false)
  await visible(member.locator('#selected-details').getByText('Awaiting review',{exact:true}))
  assert.equal(await member.locator('#nav-review').count(),0,'member must not receive reviewer controls')
  if(investigations){
    assert.equal(memberCapabilities.investigations,true)
    assert.equal(memberCapabilities.model_inference,false)
    await openInvestigation(member)
    await askInvestigation(member,'Compare Approved ledger spend across 2025 and 2024.')
    await visible(member.getByText('No verified active metrics are available for this source.',{exact:true}))
    assert.deepEqual(await member.locator('#investigation-metric option').allTextContents(),['Choose a metric…'])
    assert.equal(await member.locator('#investigation-preview').isDisabled(),true)
    assert.equal(await member.locator('#investigation-run').count(),0,'draft metric could be executed before approval')
    await screenshot(member,'investigation-unapproved-metric-en.png')
    await post(member,'/v1/metrics/list',()=>member.locator('#nav-metrics').click())
  }

  const reviewerContext=await newContext()
  const reviewer=observe(await reviewerContext.newPage())
  await login(reviewer,'reviewer',true)
  if(!directoryMemberships)await selectSource(reviewer,'ledger')
  if(observedJsonlLookup){
    const denied=await reviewer.evaluate(async lookup=>{
      const session=await (await fetch('/v1/browser/session',{credentials:'same-origin',cache:'no-store'})).json();
      const response=await fetch('/v1/jobs/schema-jsonl/status',{method:'POST',credentials:'same-origin',cache:'no-store',
        headers:{'Content-Type':'application/json','X-SOULDEX-CSRF':session.csrf_token},body:JSON.stringify(lookup)});
      return {status:response.status,body:await response.json()};
    },observedJsonlLookup);
    assert.equal(denied.status,403);
    assert.ok(!denied.body.result);
  }
  if(observedJsonlComparison){
    const denied=await reviewer.evaluate(async request=>{
      const session=await (await fetch('/v1/browser/session',{credentials:'same-origin',cache:'no-store'})).json();
      const response=await fetch('/v1/jobs/schema-jsonl/compare',{method:'POST',credentials:'same-origin',cache:'no-store',
        headers:{'Content-Type':'application/json','X-SOULDEX-CSRF':session.csrf_token},body:JSON.stringify(request)});
      return {status:response.status,body:await response.json()};
    },observedJsonlComparison);
    assert.equal(denied.status,403);assert.ok(!denied.body.baseline&&!denied.body.comparison);
  }
  await reviewer.locator('#nav-review').click()
  await visible(reviewer.getByText('Approved ledger spend',{exact:true}))
  await screenshot(reviewer,'review-inbox-he.png')
  await post(reviewer,'/v1/metrics/review',()=>exactButton(reviewer,'בדיקה').click())
  await visible(reviewer.locator('#selected-details').getByText('Amount',{exact:true}).first())
  const approved=await post(reviewer,'/v1/metrics/approve',()=>exactButton(reviewer,'אישור ההגדרה המדויקת').click())
  assert.equal(approved.active,true)
  assert.equal(approved.definition_sha256,draft.definition_sha256)
  await visible(reviewer.getByText('אין פריטים ממתינים למקור זה.',{exact:true}).first())
  assert.equal(await reviewer.locator('#nav-quality').count(),0,'read-only reviewer must not receive calculation controls')
  if(investigations)assert.equal(await reviewer.locator('#nav-investigation').count(),0,'reviewer must not receive investigation controls')

  await member.bringToFront()
  await visible(member.getByRole('heading',{name:'Active approved metrics',exact:true}))
  const metricCard=member.locator('section.card').filter({has:member.getByRole('heading',{name:'Active approved metrics',exact:true})})
  await post(member,'/v1/metrics/list',()=>metricCard.getByRole('button',{name:'Refresh',exact:true}).click())
  await visible(metricCard.getByText('Approved ledger spend',{exact:true}))
  const ownerDrafts=member.locator('section.card').filter({has:member.getByRole('heading',{name:'My drafts',exact:true})})
  assert.equal(await ownerDrafts.getByText('Approved ledger spend',{exact:true}).count(),0,'approved definition remained listed as draft')
  assert.equal(await member.locator('#selected-details').getByText('Awaiting review',{exact:true}).count(),0,'approved definition retained stale review status')
  await metricCard.getByRole('button',{name:'Select',exact:true}).click()
  await member.locator('#metric-period').fill('2025')
  const finance=await post(member,'/v1/metrics/run',()=>exactButton(member,'Calculate metric').click())
  assert.equal(finance.result.sum,'12.750000000000')
  assert.equal(finance.result.matched,'2')
  assert.equal(finance.result.total,'4')
  await visible(member.getByText('12.750000000000',{exact:true}))
  const status=await post(member,'/v1/metrics/status',()=>exactButton(member,'Check status').click())
  if(financeExport){
    assert.equal(memberCapabilities.finance_exports,true)
    const requested=await post(member,'/v1/approvals/request-finance',()=>member.locator('#finance-export-request').click())
    assert.equal(requested.finance_receipt_sha256,finance.receipt_sha256)
    assert.equal(requested.approval.decision,null)
    assert.deepEqual(requested.files.map(f=>[f.filename,f.media_type]),
      [['finance-report.csv','text/csv; charset=utf-8'],['finance-evidence.json','application/json']])
    assert.equal(await member.locator('#finance-export-download-csv').count(),0)
    await visible(member.locator('#finance-export-approval').getByText('Pending review',{exact:true}))
    await screenshot(member,'finance-export-request-en.png')

    await reviewer.bringToFront()
    await selectSource(reviewer,'ledger')
    if(financeReportNavigation)assert.equal(await reviewer.locator('#nav-finance-reports').count(),0)
    await reviewer.locator('#nav-review').click()
    const inbox=reviewer.locator('section.card').filter({has:reviewer.getByRole('heading',{name:'בקשות שחרור דוחות ממתינות',exact:true})})
    const item=inbox.locator('article').filter({hasText:'שחרור דוח כספי'})
    await visible(item)
    const reviewed=await post(reviewer,'/v1/approvals/review-finance',()=>item.getByRole('button',{name:'בדיקה',exact:true}).click())
    assert.equal(reviewed.approval.action_sha256,requested.approval.action_sha256)
    assert.equal(createHash('sha256').update(reviewed.artifact_json).digest('hex'),requested.approval.operation.artifact_sha256)
    const artifact=JSON.parse(reviewed.artifact_json)
    const evidence=JSON.parse(artifact.files[1].content)
    assert.deepEqual(evidence.report,finance.result)
    assert.equal(evidence.finance_receipt_sha256,finance.receipt_sha256)
    await visible(reviewer.locator('#selected-details').getByText('12.750000000000',{exact:true}))
    await reviewer.setViewportSize({width:390,height:844})
    await reviewer.locator('#selected-details summary').filter({hasText:'finance-report.csv'}).click()
    await visible(reviewer.locator('#selected-details pre').filter({hasText:'decimal:12.750000000000'}))
    assert.ok(await reviewer.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'RTL finance export preview overflow')
    await screenshot(reviewer,'finance-export-review-he-mobile.png')
    const decision=await post(reviewer,'/v1/approvals/approve-finance',()=>exactButton(reviewer,'אישור הקבצים הכספיים המדויקים').click())
    assert.equal(decision.action_sha256,requested.approval.action_sha256)
    await reviewer.setViewportSize({width:1280,height:900})

    await member.bringToFront()
    const approval=await post(member,'/v1/approvals/status-finance',()=>member.locator('#finance-export-check').click())
    assert.ok(approval.decision)
    let release
    if(singleReportRecovery){
      release=await loseCommittedResponse(member,'/v1/approvals/release-finance',()=>member.locator('#finance-export-release').click())
      assert.equal(await member.locator('#finance-export-released').count(),0)
      if(financeReportNavigation){
        const work=[]
        const track=request=>{
          if(request.method()==='POST'&&request.url().startsWith(origin+'/v1/metrics/'))work.push(request.url())
        }
        member.on('request',track)
        try{
          await member.reload()
          await selectSource(member,'supplies')
          await member.locator('#nav-finance-reports').click()
          await visible(member.getByRole('heading',{name:'Financial reports',exact:true}))
          await member.locator('#finance-export-id').fill(approval.id)
          const [wrongSource]=await Promise.all([
            member.waitForResponse(r=>r.url()===origin+'/v1/approvals/status-finance'&&r.request().method()==='POST'),
            member.locator('#finance-export-check').click()
          ])
          assert.equal(wrongSource.status(),403,'report approval must stay bound to its original source')
          assert.deepEqual(await wrongSource.json(),{error:'authorization_denied'})
          await visible(member.getByText('Access or the requested version is unavailable. Refresh your authorized scope.',{exact:true}))
          assert.equal(await member.locator('#finance-export-approval,#finance-export-recover,#finance-export-released').count(),0)
          await post(member,'/v1/session/workspaces',()=>exactButton(member,'Refresh access').click())
          await selectSource(member,'ledger')
          await member.locator('#nav-finance-reports').click()
          assert.equal(await member.locator('#finance-export-id').inputValue(),'')
          assert.equal(await member.locator('#finance-export-request,#finance-export-recover,#finance-export-released').count(),0)
          await member.locator('#finance-export-id').fill(approval.id)
          assert.deepEqual(work,[],'report navigation must not load or recalculate metrics')
          await screenshot(member,'finance-report-reopen-en.png')
        }finally{member.off('request',track)}
      }
      const checked=await post(member,'/v1/approvals/status-finance',()=>member.locator('#finance-export-check').click())
      assert.equal(checked.consumption.receipt_sha256,release.consumption.receipt_sha256)
      const recovered=await post(member,'/v1/approvals/recover-finance',()=>member.locator('#finance-export-recover').click())
      assert.deepEqual(recovered,release)
      console.log('Recovered actual interrupted finance release '+JSON.stringify({approval:approval.id,consumption:recovered.consumption.receipt_sha256,artifact_sha256:approval.operation.artifact_sha256}))
    }else release=await post(member,'/v1/approvals/release-finance',()=>member.locator('#finance-export-release').click())
    assert.equal(release.artifact_json,reviewed.artifact_json)
    assert.equal(release.consumption.action_sha256,approval.action_sha256)
    await visible(member.locator('#finance-export-released'))
    assert.equal(await member.locator('#finance-export-release').count(),0)
    await screenshot(member,'finance-export-release-en.png')
    const downloaded=[]
    for(const [index,selector] of ['#finance-export-download-csv','#finance-export-download-json'].entries()){
      const [download]=await Promise.all([member.waitForEvent('download'),member.locator(selector).click()])
      assert.equal(download.suggestedFilename(),artifact.files[index].filename)
      const bytes=readFileSync(await download.path())
      assert.equal(bytes.toString('utf-8'),artifact.files[index].content)
      assert.equal(createHash('sha256').update(bytes).digest('hex'),requested.files[index].sha256)
      downloaded.push(bytes)
    }
    const parsed=spawnSync('python3.14',['-IBS','-c','import csv,json,sys; print(json.dumps(dict(list(csv.reader(sys.stdin))[1:])))'],
      {input:downloaded[0],encoding:'utf-8',timeout:10000})
    assert.ifError(parsed.error);assert.equal(parsed.status,0)
    const table=JSON.parse(parsed.stdout)
    assert.deepEqual([table.sum,table.total_records,table.matched_records,table.excluded_records,table.currency,table.source_units],
      ['decimal:12.750000000000','integer:4','integer:2','integer:2','text:ILS','text:major'])
    assert.deepEqual(JSON.parse(downloaded[1].toString('utf-8')),evidence)
    await exactButton(member,'עברית').click()
    await member.setViewportSize({width:390,height:844})
    await visible(exactButton(member,'הורדת CSV עריך'))
    assert.ok(await member.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'RTL released finance files overflow')
    await screenshot(member,'finance-export-release-he-mobile.png')
    await member.setViewportSize({width:1280,height:900})
    await exactButton(member,'English').click()
    console.log('Verified exact independently approved finance CSV and JSON browser downloads, their SHA-256s and Hebrew mobile review/release.')
    if(!managedSpill&&!investigations&&!reconciliations&&!sourceAclSnapshot&&!documentSearch&&!pdfSearch){
      // Remove only the member's export authority; the authorized source
      // and analysis remain available for other tasks in this fixture.
      const changed=spawnSync(binary,['admin',directory.service_dir],{encoding:'utf-8',timeout:15000,
        input:JSON.stringify({operation:'grant',scope:approval.scope,source:evidence.lookup.source,read:true,analyze:true,export:false})})
      assert.ifError(changed.error);assert.equal(changed.status,0)
      const refreshed=member.waitForResponse(r=>r.url()===origin+'/v1/session/sources'&&r.request().method()==='POST')
      assert.ok(await member.evaluate(()=>{
        window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))
        return !document.getElementById('finance-export-released')&&!document.getElementById('finance-export-download-csv')
      }))
      assert.equal((await refreshed).status(),409)
      await visible(member.getByText('Authorization could not be refreshed. Select Refresh access before continuing.',{exact:true}))
      const refreshedPage=await post(member,'/v1/session/workspaces',()=>exactButton(member,'Refresh access').click())
      assert.ok(refreshedPage.memberships[0].policy_revision>approval.policy_revision)
      await selectSource(member,'ledger')
      assert.equal(await member.locator('#nav-finance-reports').count(),0)
      await member.locator('#nav-metrics').click()
      assert.equal(await member.locator('#finance-export-check,#finance-export-released').count(),0)
      await screenshot(member,'finance-export-revoked-en.png')
      await reviewer.bringToFront()
      await visible(exactButton(reviewer,'רענון הרשאות'))
      await post(reviewer,'/v1/session/workspaces',()=>exactButton(reviewer,'רענון הרשאות').click())
      await member.bringToFront()
      console.log('Verified the released finance report and download controls disappear after export grant revocation.')
    }
  }
  if(managedSpill){
    const resources=finance.resources
    assert.ok(resources,'completed managed-spill run lacked measured resource evidence')
    assert.deepEqual(Object.keys(resources).sort(),['engine_memory_bytes','sampled_peak_spill_allocated_bytes','sampled_peak_spill_logical_bytes','spill_budget_bytes'])
    assert.equal(resources.engine_memory_bytes,memberCapabilities.finance_spill_memory_bytes)
    assert.equal(resources.spill_budget_bytes,spillBudget)
    for(const bytes of [resources.sampled_peak_spill_logical_bytes,resources.sampled_peak_spill_allocated_bytes]){
      assert.ok(Number.isSafeInteger(bytes)&&bytes>=0&&bytes<=spillBudget,'invalid sampled spill size')
    }
    // The four-row ledger can correctly require no spill. Both observed zero
    // and observed nonzero usage must appear exactly, never inferred from budget.
    assert.deepEqual(status.resources,resources,'durable replay changed measured resources')
    await spillEvidence(member,resources)
    await screenshot(member,'spill-finance-en.png')
    await exactButton(member,'עברית').click()
    await member.setViewportSize({width:390,height:844})
    await spillEvidence(member,resources,true)
    assert.equal(await member.locator('html').getAttribute('dir'),'rtl')
    assert.ok(await member.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'RTL resource evidence overflowed')
    await screenshot(member,'spill-finance-he-mobile.png')
    await member.setViewportSize({width:1280,height:900})
    await exactButton(member,'English').click()
    await visible(member.getByText('12.750000000000',{exact:true}))
    console.log('Verified managed spill capability and sampled resource evidence: '+JSON.stringify(resources))
  }
  assert.equal(await member.locator('#skip').evaluate(e=>getComputedStyle(e).clipPath),'inset(50%)','unfocused skip link was visible')
  await screenshot(member,'member-metric-en.png')

  if(investigations){
    await exactButton(member,'Close job tracking').click()
    await openInvestigation(member)
    await askInvestigation(member,'Predict the weather tomorrow.')
    await visible(member.getByText('Choose a source profile or a comparison of an approved metric across periods. Rephrase your question or select an example.',{exact:true}))
    assert.equal(await member.locator('#investigation-plan,#investigation-run,#investigation-result').count(),0)
    await screenshot(member,'investigation-unsupported-en.png')

    await profileSource(member,[{name:'Entry',kind:'text'},{name:'Amount',kind:'decimal'},
      {name:'Currency',kind:'text'},{name:'Period',kind:'decimal'}],4,[0,0,0,0])
    await screenshot(member,'investigation-profile-ledger-en.png')

    await askInvestigation(member,'Compare Approved ledger spend across 2025 and 2024.')
    assert.equal(await member.locator('#investigation-metric').inputValue(),'pilot-spend')
    assert.equal(await member.locator('#investigation-periods').inputValue(),'2025\n2024')
    await localInvestigationAction(member,async()=>{
      await member.locator('#investigation-periods').fill('2025\n2025')
      await member.locator('#investigation-preview').click()
    })
    await visible(member.getByText('Enter 2–12 distinct, exact stored period values, one per line.',{exact:true}))
    assert.equal(await member.locator('#investigation-run').count(),0)
    await localInvestigationAction(member,async()=>{
      await member.locator('#investigation-periods').fill('2025\n2024')
      await member.locator('#investigation-preview').click()
    })
    await visible(member.locator('#investigation-run'))
    await localInvestigationAction(member,()=>member.locator('#investigation-periods').fill('2024\n2025\n2026'))
    assert.equal(await member.locator('#investigation-plan,#investigation-run,#investigation-result').count(),0,'editing exact periods kept a stale confirmation')
    await localInvestigationAction(member,()=>member.locator('#investigation-preview').click())
    const preview=await visible(member.locator('#investigation-plan'))
    await visible(preview.getByRole('heading',{name:'Confirm this investigation plan',exact:true}))
    assert.deepEqual(await preview.locator('.investigation-periods li').allTextContents(),['2024','2025','2026'])
    await preview.getByText('Scope details',{exact:true}).click()
    await visible(preview.getByText(approved.definition_sha256,{exact:true}))
    await screenshot(member,'investigation-comparison-plan-en.png')
    const comparison=await confirmInvestigation(member,{kind:'compare_metric',metric_id:approved.id,
      metric_version:approved.version,periods:['2024','2025','2026']})
    const expectedSums=['90.000000000000','12.750000000000',null]
    const expectedMatches=['1','2','0']
    const {view,result}=comparison
    assert.deepEqual(view.finance.map(receipt=>receipt.result.period),['2024','2025','2026'])
    assert.deepEqual(view.finance.map(receipt=>receipt.result.sum),expectedSums)
    assert.deepEqual(view.finance.map(receipt=>receipt.result.matched),expectedMatches)
    assert.deepEqual(view.finance.map(receipt=>receipt.result.total),['4','4','4'])
    assert.equal(new Set(view.finance.map(receipt=>receipt.job_id)).size,1)
    assert.equal(new Set(view.finance.map(receipt=>receipt.receipt_sha256)).size,1)
    assert.ok(view.finance.every(receipt=>receipt.kind==='finance_comparison_job'))
    assert.ok(view.finance[0].resources&&view.finance.slice(1).every(receipt=>receipt.resources==null))
    await visible(result.getByRole('heading',{name:'Verified metric comparison',exact:true}))
    assert.deepEqual(await result.locator('tbody tr').allInnerTexts(),[
      '2024\t90.000000000000\tBaseline\t1\t4','2025\t12.750000000000\t-77.250000000000\t2\t4',
      '2026\tNo matching records\t—\t0\t4'])
    const shared=result.getByText('Shared comparison receipt',{exact:true}).locator('xpath=parent::details')
    await verifyInvestigationReceipt(shared,view.finance[0],view,'finance_comparison')
    await visible(shared.getByText(approved.definition_sha256,{exact:true}))
    for(const receipt of view.finance){
      const details=result.getByText('Evidence for period '+receipt.result.period,{exact:true}).locator('xpath=parent::details')
      assert.equal(receipt.definition_sha256,approved.definition_sha256)
      await details.locator(':scope > summary').click()
      await visible(details.getByText('Present amounts',{exact:true}))
      await visible(details.getByText('Missing amounts',{exact:true}))
    }
    await screenshot(member,'investigation-comparison-en.png')
    await localInvestigationAction(member,()=>exactButton(member,'עברית').click())
    await member.setViewportSize({width:390,height:844})
    assert.equal(await member.locator('html').getAttribute('dir'),'rtl')
    await visible(result.getByRole('heading',{name:'השוואת מדד מאומתת',exact:true}))
    await visible(result.getByText('-77.250000000000',{exact:true}))
    await visible(result.getByText('אין רשומות תואמות',{exact:true}))
    assert.equal(await result.getByText('-77.250000000000',{exact:true}).evaluate(element=>getComputedStyle(element).whiteSpace),'nowrap','exact financial change wrapped across lines')
    assert.ok(await member.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'RTL investigation overflowed the mobile viewport')
    await screenshot(member,'investigation-comparison-he-mobile-no-records.png')

    await askInvestigation(member,'השוו Approved ledger spend בתקופות 2025 ו-2024 וגם 2026.')
    assert.equal(await member.locator('#investigation-metric').inputValue(),'pilot-spend')
    assert.equal(await member.locator('#investigation-periods').inputValue(),'','ambiguous dates were silently reduced to a pair')
    assert.equal(await member.locator('#investigation-plan,#investigation-run,#investigation-result').count(),0)
    await askInvestigation(member,'השוו Approved ledger spend בין 2025 ו-2024.')
    assert.equal(await member.locator('#investigation-metric').inputValue(),'pilot-spend')
    assert.equal(await member.locator('#investigation-periods').inputValue(),'2025\n2024')
    await localInvestigationAction(member,()=>member.locator('#investigation-preview').click())
    await visible(member.getByRole('heading',{name:'אישור תוכנית החקירה',exact:true}))
    const rtlComparison=await confirmInvestigation(member,{kind:'compare_metric',metric_id:approved.id,
      metric_version:approved.version,periods:['2025','2024']},true)
    assert.deepEqual(rtlComparison.view.finance.map(receipt=>receipt.result.sum),['12.750000000000','90.000000000000'])
    const rtlChange=await visible(rtlComparison.result.getByText('+77.250000000000',{exact:true}))
    await rtlChange.scrollIntoViewIfNeeded()
    assert.ok(await rtlChange.evaluate(element=>{
      const value=element.getBoundingClientRect()
      const scroller=element.closest('.table-scroll').getBoundingClientRect()
      return value.left>=scroller.left&&value.right<=scroller.right
    }),'exact change could not be fully viewed inside the RTL table scroller')
    assert.ok(await member.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Hebrew investigation overflowed the mobile viewport')
    await screenshot(member,'investigation-comparison-he-mobile.png')
    await member.setViewportSize({width:1280,height:900})
    await exactButton(member,'English').click()

    await post(member,'/v1/metrics/list',()=>selectSource(member,'supplies'))
    assert.equal(await member.locator('#investigation-plan,#investigation-result').count(),0,'source change left a previous investigation visible')
    await visible(member.locator('#investigation-question'))
    await askInvestigation(member,'Compare Approved ledger spend across 2025 and 2024.')
    await visible(member.getByText('No verified active metrics are available for this source.',{exact:true}))
    assert.equal(await member.locator('#investigation-preview').isDisabled(),true)
    await cancelPendingInvestigation(member)

    // Sign out in an independent tab while a verified investigation remains
    // visible in this tab. All previous source and receipt data must disappear.
    await profileSource(member,[{name:'Item',kind:'text'},{name:'Quantity',kind:'decimal'}],3,[0,1])
    await screenshot(member,'investigation-profile-supplies-en.png')
    const investigatorSibling=observe(await memberContext.newPage())
    await investigatorSibling.goto(workspace)
    await visible(investigatorSibling.locator('#workspace-selector'))
    await exactButton(investigatorSibling,'Sign out').click()
    await visible(exactButton(investigatorSibling,'Sign in with your organization'))
    await visible(exactButton(member,'Sign in with your organization'))
    assert.equal(await member.locator('#investigation-result,#investigation-plan,#investigation-question,#nav-investigation,#source-selector').count(),0)
    await screenshot(member,'investigation-signed-out-en.png')
    await investigatorSibling.close()
    await login(member,'member')
    console.log('Verified guided investigations: no API before confirmation, exact approved version and period changes, schema and quality receipts, RTL, scope reset, cancellation and cross-tab logout.')
  }

  if(reconciliations){
    assert.equal(memberCapabilities.reconciliations,true)
    assert.equal(await reviewer.locator('#nav-reconciliation').count(),0)
    await member.bringToFront()
    await selectSource(member,'budget')
    await member.locator('#nav-metrics').click()
    await visible(member.locator('#draft-id'))
    await member.locator('#draft-id').fill('pilot-budget')
    await member.locator('#draft-name').fill('Approved budget')
    for(const [i,name] of ['Entry','Amount','Currency','Period'].entries())await member.locator('#schema-name-'+i).fill(name)
    await member.locator('#draft-amount').fill('Amount')
    await member.locator('#draft-currency').fill('Currency')
    await member.locator('#draft-code').fill('ILS')
    await member.locator('#draft-period').fill('Period')
    await member.locator('#draft-key').fill('Entry')
    const budgetDraft=await post(member,'/v1/metrics/propose',()=>exactButton(member,'Submit draft for review').click())
    assert.equal(budgetDraft.active,false)

    await member.locator('#nav-reconciliation').click()
    const sourceChoice=(side,name)=>post(member,'/v1/metrics/list',()=>member.locator('#reconciliation-'+side+'-source').selectOption({label:name}))
    assert.deepEqual(await sourceChoice('baseline','budget'),[])
    await visible(member.getByText('No approved metrics for this source.',{exact:true}))
    assert.equal(await member.locator('#reconciliation-run').count(),0)
    await screenshot(member,'reconciliation-unapproved-en.png')

    await reviewer.bringToFront()
    await selectSource(reviewer,'budget')
    await reviewer.locator('#nav-review').click()
    await visible(reviewer.getByText('Approved budget',{exact:true}))
    await post(reviewer,'/v1/metrics/review',()=>exactButton(reviewer,'בדיקה').click())
    const budgetApproved=await post(reviewer,'/v1/metrics/approve',()=>exactButton(reviewer,'אישור ההגדרה המדויקת').click())
    assert.equal(budgetApproved.definition_sha256,budgetDraft.definition_sha256)

    await member.bringToFront()
    // Reselect the source to update the independently approved catalog.
    await member.locator('#reconciliation-baseline-source').selectOption({label:'Select source…'})
    assert.equal((await sourceChoice('baseline','budget'))[0].id,'pilot-budget')
    assert.equal((await sourceChoice('comparison','ledger'))[0].id,'pilot-spend')
    assert.equal(await member.locator('#reconciliation-baseline-metric').inputValue(),'pilot-budget')
    assert.equal(await member.locator('#reconciliation-comparison-metric').inputValue(),'pilot-spend')
    await member.locator('#reconciliation-period').fill('2025')
    await member.locator('#reconciliation-preview').click()
    const previousId=await member.locator('#reconciliation-id').inputValue()
    const comparison=await post(member,'/v1/reconciliations/run',()=>member.locator('#reconciliation-run').click())
    assert.equal(comparison.state,'completed')
    assert.equal(comparison.baseline.source.id,'budget')
    assert.equal(comparison.baseline.receipt.result.sum,'30.000000000000')
    assert.equal(comparison.comparison.source.id,'ledger')
    assert.equal(comparison.comparison.receipt.result.sum,'12.750000000000')
    assert.equal(comparison.difference,'-17.250000000000')
    assert.notEqual(comparison.children[0].job_id,comparison.children[1].job_id)
    await visible(member.locator('#reconciliation-result').getByText('-17.250000000000',{exact:true}))
    await screenshot(member,'reconciliation-en.png')
    await exactButton(member,'עברית').click()
    await member.setViewportSize({width:390,height:844})
    await visible(member.getByRole('heading',{name:'השוואת סכומים מאומתת',exact:true}))
    assert.ok(await member.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'RTL reconciliation overflowed viewport')
    assert.deepEqual(await post(member,'/v1/reconciliations/status',()=>member.locator('#reconciliation-check').click()),comparison)
    await screenshot(member,'reconciliation-he-mobile.png')
    await member.setViewportSize({width:1280,height:900})
    await exactButton(member,'English').click()

    await member.locator('#reconciliation-period').fill('2024')
    await member.locator('#reconciliation-preview').click()
    const notStarted=await post(member,'/v1/reconciliations/status',()=>member.locator('#reconciliation-check').click())
    assert.equal(notStarted.state,'not_started')
    const cancelled=await post(member,'/v1/reconciliations/cancel',()=>member.locator('#reconciliation-cancel').click())
    assert.equal(cancelled.state,'cancelled')
    assert.equal(await member.locator('#reconciliation-result').count(),0)
    await member.locator('#reconciliation-period').fill('2025')
    await member.locator('#reconciliation-id').fill(previousId)
    await member.locator('#reconciliation-preview').click()
    assert.deepEqual(await post(member,'/v1/reconciliations/status',()=>member.locator('#reconciliation-check').click()),comparison)

    if(recordReconciliations){
      assert.equal(memberCapabilities.record_reconciliations,true)
      await member.locator('#reconciliation-mode').selectOption('records')
      await visible(member.getByText('Approved unique record key',{exact:true}).first())
      await member.locator('#reconciliation-preview').click()
      const records=await post(member,'/v1/record-reconciliations/run',()=>member.locator('#reconciliation-run').click())
      assert.equal(records.state,'completed')
      assert.equal(records.baseline.source.id,'budget')
      assert.equal(records.comparison.source.id,'ledger')
      assert.equal(records.result.baseline.sum,'30.000000000000')
      assert.equal(records.result.comparison.sum,'12.750000000000')
      assert.equal(records.difference,'-17.250000000000')
      assert.equal(records.result.matched_keys,'1')
      assert.equal(records.result.equal_amount_keys,'0')
      assert.equal(records.result.mismatched_amount_keys,'1')
      assert.equal(records.result.baseline_only_keys,'1')
      assert.equal(records.result.comparison_only_keys,'1')
      assert.equal(records.result.union_keys,'3')
      assert.ok(/^[a-f0-9]{64}$/.test(records.receipt_sha256))
      await visible(member.getByRole('heading',{name:'Verified record reconciliation',exact:true}))
      for(const [index,value] of ['1','0','1','1','1','3'].entries())assert.equal((await member.locator('#record-count-'+index).innerText()).trim(),value)
      await screenshot(member,'record-reconciliation-en.png')
      await exactButton(member,'עברית').click()
      await member.setViewportSize({width:390,height:844})
      await visible(member.getByRole('heading',{name:'התאמת רשומות מאומתת',exact:true}))
      assert.ok(await member.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'RTL record reconciliation overflowed viewport')
      assert.deepEqual(await post(member,'/v1/record-reconciliations/status',()=>member.locator('#reconciliation-check').click()),records)
      await screenshot(member,'record-reconciliation-he-mobile.png')
      await member.setViewportSize({width:1280,height:900})
      await exactButton(member,'English').click()

    }

    if(groupedReconciliations){
      assert.equal(memberCapabilities.grouped_record_reconciliations,true)
      await selectSource(member,'child-entries')
      await member.locator('#nav-metrics').click()
      await visible(member.locator('#draft-id'))
      await member.locator('#draft-id').fill('pilot-grouped-ledger')
      await member.locator('#draft-name').fill('Approved child entries')
      for(const [i,name] of ['Entry','Amount','Currency','Period'].entries())await member.locator('#schema-name-'+i).fill(name)
      await exactButton(member,'Add column').click()
      await member.locator('#schema-name-4').fill('Parent')
      await member.locator('#draft-amount').fill('Amount')
      await member.locator('#draft-currency').fill('Currency')
      await member.locator('#draft-code').fill('ILS')
      await member.locator('#draft-period').fill('Period')
      await member.locator('#draft-key').fill('Entry')
      const childDraft=await post(member,'/v1/metrics/propose',()=>exactButton(member,'Submit draft for review').click())
      await reviewer.bringToFront()
      await selectSource(reviewer,'child-entries')
      await reviewer.locator('#nav-review').click()
      await visible(reviewer.getByText('Approved child entries',{exact:true}))
      await post(reviewer,'/v1/metrics/review',()=>exactButton(reviewer,'בדיקה').click())
      const childApproved=await post(reviewer,'/v1/metrics/approve',()=>exactButton(reviewer,'אישור ההגדרה המדויקת').click())
      assert.equal(childApproved.definition_sha256,childDraft.definition_sha256)
      await member.bringToFront()
      await member.locator('#nav-reconciliation').click()
      await member.locator('#reconciliation-mode').selectOption('grouped')
      if(!await member.locator('#reconciliation-baseline-source').inputValue())await sourceChoice('baseline','budget')
      await sourceChoice('comparison','child-entries')
      await member.locator('#reconciliation-period').fill('2025')
      await member.locator('#reconciliation-group-key').selectOption('Parent')
      await member.locator('#reconciliation-preview').click()
      await visible(member.getByText('Confirm grouped parent-key reconciliation',{exact:true}))
      const grouped=await post(member,'/v1/record-reconciliations/run',()=>member.locator('#reconciliation-run').click())
      assert.equal(grouped.state,'completed')
      assert.equal(grouped.comparison_group_key,'Parent')
      assert.equal(grouped.result.baseline.sum,'30.000000000000')
      assert.equal(grouped.result.comparison.sum,'22.000000000000')
      assert.equal(grouped.difference,'-8.000000000000')
      assert.deepEqual(grouped.result.grouping,{comparison_group_key:'Parent',distinct_selected_groups:'2',joined_child_rows:'4',matched_child_rows:'2',unmatched_child_rows:'2',independent_matched_child_rows:'2'})
      await visible(member.getByRole('heading',{name:'Verified grouped reconciliation',exact:true}))
      for(const [index,value] of ['1','1','0','1','1','3'].entries())assert.equal((await member.locator('#record-count-'+index).innerText()).trim(),value)
      await screenshot(member,'grouped-reconciliation-en.png')
      await exactButton(member,'עברית').click()
      await member.setViewportSize({width:390,height:844})
      await visible(member.getByRole('heading',{name:'התאמה מקובצת מאומתת',exact:true}))
      assert.ok(await member.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'RTL grouped reconciliation overflowed viewport')
      assert.deepEqual(await post(member,'/v1/record-reconciliations/status',()=>member.locator('#reconciliation-check').click()),grouped)
      await screenshot(member,'grouped-reconciliation-he-mobile.png')
      console.log('Grouped browser proof '+JSON.stringify({receipt_sha256:grouped.receipt_sha256,parents:grouped.result.baseline.matched,selectedChildren:grouped.result.comparison.matched,grouping:grouped.result.grouping,baseline:grouped.result.baseline.sum,comparison:grouped.result.comparison.sum,difference:grouped.difference}))
      await member.setViewportSize({width:1280,height:900})
      await exactButton(member,'English').click()
      if(groupedReportExports){
        assert.equal(memberCapabilities.grouped_report_exports,true)
        const requested=await post(member,'/v1/approvals/request-grouped',()=>member.locator('#grouped-export-request').click())
        assert.equal(requested.record_receipt_sha256,grouped.receipt_sha256)
        const approvalId=requested.approval.id
        await reviewer.bringToFront()
        await reviewer.locator('#nav-review').click()
        await reviewer.locator('#group-review-left').selectOption({label:'budget'})
        await reviewer.locator('#group-review-right').selectOption({label:'child-entries'})
        const inbox=await post(reviewer,'/v1/approvals/pending-grouped',()=>reviewer.locator('#group-review-find').click())
        assert.ok(inbox.items.some(item=>item.id===approvalId&&item.kind==='grouped_export'))
        await reviewer.locator('#group-review-id').fill(approvalId)
        const review=await post(reviewer,'/v1/approvals/review-grouped',()=>reviewer.locator('#group-review-open').click())
        const artifact=JSON.parse(review.artifact_json)
        assert.equal(createHash('sha256').update(review.artifact_json).digest('hex'),requested.approval.operation.artifact_sha256)
        assert.deepEqual(JSON.parse(artifact.files[1].content).report,grouped.result)
        await visible(reviewer.locator('#group-review-result'))
        await screenshot(reviewer,'grouped-report-review-he.png')
        const approved=await post(reviewer,'/v1/approvals/approve-grouped',()=>reviewer.locator('#group-review-approve').click())
        assert.equal(approved.action_sha256,requested.approval.action_sha256)
        await member.bringToFront()
        await post(member,'/v1/approvals/status-grouped',()=>member.locator('#grouped-export-check').click())
        let released
        if(groupedReportRecovery){
          // Allow the real HTTPS server to commit consumption, then simulate
          // losing the response before the requester browser receives it.
          const url=origin+'/v1/approvals/release-grouped'
          let resolveFetch,rejectFetch
          const intercepted=new Promise((resolve,reject)=>{resolveFetch=resolve;rejectFetch=reject})
          const loseDelivery=async route=>{
            try{
              const response=await route.fetch({timeout:15000})
              assert.equal(response.status(),200)
              const actual=await response.json()
              await route.abort()
              resolveFetch(actual)
            }catch(error){rejectFetch(error)}
          }
          await member.route(url,loseDelivery)
          try{
            await member.locator('#grouped-export-release').click()
            released=await intercepted
          }finally{await member.unroute(url,loseDelivery)}
          assert.equal(await member.locator('#grouped-export-released').count(),0)
          const consumed=await post(member,'/v1/approvals/status-grouped',()=>member.locator('#grouped-export-check').click())
          assert.equal(consumed.consumption.receipt_sha256,released.consumption.receipt_sha256)
          const recoverUrl=origin+'/v1/approvals/recover-grouped'
          let permitResponse,resolveRecovery,rejectRecovery
          const recoveryGate=new Promise(resolve=>{permitResponse=resolve})
          const recoveryFetched=new Promise((resolve,reject)=>{resolveRecovery=resolve;rejectRecovery=reject})
          const holdRecovery=async route=>{
            try{
              const response=await route.fetch({timeout:15000})
              resolveRecovery(response.status())
              await recoveryGate
              await route.fulfill({response})
            }catch(error){rejectRecovery(error)}
          }
          await member.route(recoverUrl,holdRecovery)
          let recovered
          try{
            const recoveryResponse=member.waitForResponse(response=>response.url()===recoverUrl&&response.request().method()==='POST')
            await member.locator('#grouped-export-recover').click()
            assert.equal(await recoveryFetched,200)
            assert.equal(await member.locator('#grouped-export-id').isDisabled(),true)
            assert.equal(await member.locator('#workspace-selector').isDisabled(),true)
            assert.equal(await member.locator('#source-selector').isDisabled(),true)
            permitResponse()
            recovered=await (await recoveryResponse).json()
          }finally{permitResponse();await member.unroute(recoverUrl,holdRecovery)}
          assert.deepEqual(recovered,released)
          console.log('Recovered actual interrupted grouped release '+JSON.stringify({approval:approvalId,consumption:recovered.consumption.receipt_sha256,artifact_sha256:requested.approval.operation.artifact_sha256}))
        }else{
          released=await post(member,'/v1/approvals/release-grouped',()=>member.locator('#grouped-export-release').click())
        }
        assert.equal(released.artifact_json,review.artifact_json)
        await visible(member.locator('#grouped-export-released'))
        for(const [i,selector] of ['#grouped-export-download-csv','#grouped-export-download-json'].entries()){
          const [download]=await Promise.all([member.waitForEvent('download'),member.locator(selector).click()]);
          assert.equal(download.suggestedFilename(),artifact.files[i].filename)
          const bytes=readFileSync(await download.path());assert.equal(createHash('sha256').update(bytes).digest('hex'),requested.files[i].sha256)
        }
        await screenshot(member,'grouped-report-release-en.png')
        console.log('Grouped report release '+JSON.stringify({approval:approvalId,artifact_sha256:requested.approval.operation.artifact_sha256,consumption:released.consumption.receipt_sha256,files:requested.files}))
      }
    }

    // A live source ACL observation makes one side inaccessible. The restored
    // browser must hide the completed aggregate before checking current access.
    const operator=(operation,fields)=>{
      const command=spawnSync(binary,['admin',directory.service_dir],{encoding:'utf-8',timeout:15000,
        input:JSON.stringify({operation,tenant:directory.tenant,workspace:directory.workspace,...fields})})
      assert.ifError(command.error);assert.equal(command.status,0,'disposable source ACL operation failed')
      return JSON.parse(command.stdout)
    }
    const old=operator('source_acl_status',{source_id:'budget'}),now=Math.floor(Date.now()/1000)
    const receipt=operator('source_acl_snapshot',{snapshot:{expected_source:old.source,expected_policy_revision:old.policy_revision,
      observed_at:now,valid_until:now+300,complete:true,grants:[]}})
    assert.equal(receipt.removed,2)
    const refreshedAccess=member.waitForResponse(r=>r.url()===origin+'/v1/session/sources'&&r.request().method()==='POST')
    assert.ok(await member.evaluate(()=>{
      window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))
      return !document.getElementById('reconciliation-result')&&!document.getElementById('record-reconciliation-result')
    }))
    assert.equal((await refreshedAccess).status(),409)
    await visible(member.getByText('Authorization could not be refreshed. Select Refresh access before continuing.',{exact:true}))
    const sourceResponse=member.waitForResponse(r=>r.url()===origin+'/v1/session/sources'&&r.request().method()==='POST')
    const latest=await post(member,'/v1/session/workspaces',()=>exactButton(member,'Refresh access').click())
    checkMembership(latest,'member',receipt.status.policy_revision)
    assert.deepEqual((await (await sourceResponse).json()).sources.map(item=>item.source.id),[...(groupedReconciliations?['child-entries']:[]),...(documentSearch?['knowledge-note','knowledge-policy']:[]),'ledger',...(pdfSearch?['pdf-note','pdf-policy']:[]),...jsonlSourceIds,'supplies'])
    assert.equal(await member.locator('#reconciliation-result,#record-reconciliation-result,#grouped-export-released').count(),0)
    assert.equal(await member.locator('#source-selector option').filter({hasText:'budget'}).count(),0)
    await screenshot(member,'reconciliation-revoked-en.png')
    await reviewer.bringToFront()
    // Refresh the independent reviewer before selecting an unaffected source.
    await visible(exactButton(reviewer,'רענון הרשאות'))
    await post(reviewer,'/v1/session/workspaces',()=>exactButton(reviewer,'רענון הרשאות').click())
    await member.bringToFront()
    console.log('Verified real two-source approved total comparison, exact delta, Hebrew mobile, durable status/cancellation and source ACL revocation.')
  }

  let comparedDocumentCodes=null,comparedRelease=null;
  if(mixedDocumentSearch){
    assert.equal(memberCapabilities.mixed_document_search,true)
    if(documentReportExports)assert.equal(memberCapabilities.document_report_exports,true)
    if(documentSearchReopen)assert.equal(memberCapabilities.document_search_reopen,true)
    if(documentFormatDetection)assert.equal(memberCapabilities.document_format_detection,true)
    assert.equal(await reviewer.locator('#nav-document-search').count(),0)
    await member.bringToFront()
    await member.locator('#nav-document-search').click()
    const format=name=>member.locator('label').filter({hasText:name}).locator('select[id^=document-search-format-]')
    await format('knowledge-note').selectOption(documentFormatDetection?'auto':'text')
    await format('knowledge-policy').selectOption('markdown')
    await format('pdf-note').selectOption(documentFormatDetection?'auto':'pdf')
    await member.locator('#document-search-query').fill('budget')
    await member.locator('#document-search-limit').fill('5')
    if(documentFormatDetection){
      const path='/v1/document-search/detect-formats',url=origin+path,runRequests=[]
      const watchRun=request=>{
        if(request.method()==='POST'&&/\/v1\/(?:document-search|pdf-search|mixed-document-search)\/run$/.test(request.url()))runRequests.push(request.url())
      }
      member.on('request',watchRun)
      try{
        // A successful service response with the wrong source binding must
        // produce neither format changes nor a confirmation to execute.
        const wrongScope=async route=>{
          const response=await route.fetch()
          assert.equal(response.status(),200)
          const body=await response.json()
          body.documents[0].source.id='ledger'
          await route.fulfill({response,json:body})
        }
        await member.route(url,wrongScope)
        try{
          await post(member,path,()=>member.locator('#document-search-preview').click())
          await visible(member.getByText('The local service or analytical worker is temporarily unavailable.',{exact:true}))
          assert.equal(await format('knowledge-note').inputValue(),'auto')
          assert.equal(await format('pdf-note').inputValue(),'auto')
          assert.equal(await format('knowledge-policy').inputValue(),'markdown')
          assert.equal(await member.locator('#document-search-run').count(),0)
        }finally{await member.unroute(url,wrongScope)}

        // Model the server's legitimate unknown-candidate contract at the
        // response boundary. Native unsupported bytes are tested separately.
        const unknown=async route=>{
          const response=await route.fetch()
          assert.equal(response.status(),200)
          const body=await response.json()
          body.documents[0].candidate=null
          body.documents[0].reason='unsupported_prefix'
          await route.fulfill({response,json:body})
        }
        await member.route(url,unknown)
        try{
          await post(member,path,()=>member.locator('#document-search-preview').click())
          await visible(member.getByText('Could not suggest a supported format for knowledge-note. Choose a format or remove those sources before previewing the search.',{exact:true}))
          assert.equal(await format('knowledge-note').inputValue(),'auto')
          assert.equal(await format('pdf-note').inputValue(),'pdf')
          assert.equal(await format('knowledge-policy').inputValue(),'markdown')
          assert.equal(await member.locator('#document-search-run').count(),0)
        }finally{await member.unroute(url,unknown)}
        await format('pdf-note').selectOption('auto')

        const pending=member.waitForRequest(request=>request.url()===url&&request.method()==='POST')
        const detected=await post(member,path,()=>member.locator('#document-search-preview').click())
        const request=(await pending).postDataJSON()
        assert.deepEqual(Object.keys(request).sort(),['policy_revision','sources','tenant','workspace'])
        assert.deepEqual(request.sources.map(source=>source.id),['knowledge-note','pdf-note'])
        const originalNote=Buffer.from('budget review\r\nbudget budget\nOther wording\n','utf8')
        assert.equal(request.sources[0].version,createHash('sha256').update(originalNote).digest('hex'))
        assert.equal(detected.tenant,request.tenant)
        assert.equal(detected.workspace,request.workspace)
        assert.equal(detected.policy_revision,request.policy_revision)
        assert.deepEqual(detected.documents.map(hint=>hint.source),request.sources)
        assert.deepEqual(detected.documents.map(hint=>[hint.candidate,hint.reason]),[['text','utf8_prefix'],['pdf','pdf_header']])
        assert.equal(detected.documents[0].total_bytes,originalNote.length)
        for(const hint of detected.documents){
          assert.deepEqual(Object.keys(hint).sort(),['candidate','inspected_bytes','reason','source','total_bytes'])
          assert.equal(hint.inspected_bytes,Math.min(hint.total_bytes,8192))
        }
        const confirmation=member.locator('section.card').filter({has:member.getByRole('heading',{name:'Confirm exact document search',exact:true})})
        await visible(confirmation)
        assert.deepEqual(await confirmation.locator('li').allTextContents(),['knowledge-note · UTF-8 text','knowledge-policy · Markdown','pdf-note · PDF text layer'])
        assert.equal(await format('knowledge-note').inputValue(),'text')
        assert.equal(await format('knowledge-policy').inputValue(),'markdown')
        assert.equal(await format('pdf-note').inputValue(),'pdf')
        assert.equal(await member.locator('#mixed-document-search-result').count(),0)
        assert.equal(runRequests.length,0,'Format detection must not submit document search')
        const denied=await reviewer.evaluate(async request=>{
          const session=await (await fetch('/v1/browser/session',{credentials:'same-origin',cache:'no-store'})).json()
          const response=await fetch('/v1/document-search/detect-formats',{method:'POST',credentials:'same-origin',cache:'no-store',
            headers:{'Content-Type':'application/json','X-SOULDEX-CSRF':session.csrf_token},body:JSON.stringify(request)})
          return {status:response.status,body:await response.json()}
        },request)
        assert.equal(denied.status,403)
        assert.ok(!denied.body.documents)
        console.log('Verified actual selected-auto-only format detection, exact text/PDF hints, manual Markdown preservation, wrong-scope and unknown response withholding, and explicit search confirmation.')
      }finally{member.off('request',watchRun)}
    }else await member.locator('#document-search-preview').click()
    const search=await post(member,'/v1/mixed-document-search/run',()=>member.locator('#document-search-run').click())
    assert.equal(search.state,'completed')
    const result=search.result
    assert.deepEqual([result.matching_lines,result.occurrences,result.text.passages.length,result.pdf.passages.length],[6,8,4,1])
    assert.equal(result.complete,true)
    assert.equal(result.truncated,true)
    assert.equal(result.pdf.pages_without_text,1)
    await visible(member.getByRole('heading',{name:'Verified mixed document passages',exact:true}))
    assert.equal(await member.locator('#mixed-passage-0 blockquote').innerText(),'budget review')
    assert.equal(await member.locator('#mixed-passage-4 blockquote').innerText(),'budget review')
    assert.match(await member.locator('#mixed-passage-4 h4').innerText(),/pdf-note · Page 1 · Extracted line 1/)
    await visible(member.getByText('Some PDF pages have no extracted text. Their exact wording could not be checked.',{exact:true}))
    await screenshot(member,'mixed-document-search-en.png')
    let englishComparisonCode=null;
    if(documentComparison){
      await member.locator('#document-search-copy-code').click();
      englishComparisonCode=await member.locator('#document-search-reopen-code').inputValue();
      assert.equal(JSON.parse(englishComparisonCode).receipt_sha256,search.receipt_sha256);
    }

    await exactButton(member,'עברית').click()
    await member.setViewportSize({width:390,height:844})
    await member.locator('#document-search-query').fill('תקציב')
    await member.locator('#document-search-preview').click()
    const priorId=await member.locator('#document-search-id').inputValue()
    const hebrew=await post(member,'/v1/mixed-document-search/run',()=>member.locator('#document-search-run').click())
    assert.deepEqual(hebrew.result.text.passages.map(p=>[p.source_index,p.line,p.quote]),[[1,2,'תקציב budget']])
    assert.deepEqual(hebrew.result.pdf.passages.map(w=>[w.source_index,w.passage.page,w.passage.line,w.passage.quote]),[[0,3,1,'תקציב']])
    await visible(member.getByRole('heading',{name:'קטעים מאומתים ממסמכים משולבים',exact:true}))
    assert.ok(await member.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'RTL mixed passages overflowed viewport')
    await screenshot(member,'mixed-document-search-he-mobile.png')
    assert.deepEqual(await post(member,'/v1/mixed-document-search/status',()=>member.locator('#document-search-check').click()),hebrew)
    const reopenCode=documentSearchReopen?await reloadAndReopenDocument(member,hebrew,'#mixed-document-search-result'):null
    await member.setViewportSize({width:1280,height:900})
    await exactButton(member,'English').click()
    if(reopenCode){
      await refuseInvalidDocumentReopen(member,'{invalid')
      await verifyDocumentReopen(member,reopenCode,hebrew,'#mixed-document-search-result')
      const wrong={...JSON.parse(reopenCode),workspace:'different-workspace'}
      await refuseInvalidDocumentReopen(member,JSON.stringify(wrong),true)
      await verifyDocumentReopen(member,reopenCode,hebrew,'#mixed-document-search-result')
      // The browser must also reject a response whose receipt differs from
      // the requested one, even if its actual verified content is correct.
      const url=origin+'/v1/document-search/reopen'
      const mismatch=async route=>{
        const response=await route.fetch()
        assert.equal(response.status(),200)
        const body=await response.json()
        body.view.receipt_sha256='0'.repeat(64)
        await route.fulfill({response,json:body})
      }
      await member.route(url,mismatch)
      try{
        await member.locator('#document-search-reopen-code').fill(reopenCode)
        await member.locator('#document-search-reopen').click()
        await visible(member.getByText('The local service or analytical worker is temporarily unavailable.',{exact:true}))
        assert.equal(await member.locator('#mixed-document-search-result,.document-passage-quote').count(),0)
      }finally{await member.unroute(url,mismatch)}
      await verifyDocumentReopen(member,reopenCode,hebrew,'#mixed-document-search-result')
      await verifyDocumentReopenAfterSignIn(reopenCode,hebrew,'#mixed-document-search-result')
      const denied=await reviewer.evaluate(async lookup=>{
        const session=await (await fetch('/v1/browser/session',{credentials:'same-origin',cache:'no-store'})).json()
        const response=await fetch('/v1/document-search/reopen',{method:'POST',credentials:'same-origin',cache:'no-store',
          headers:{'Content-Type':'application/json','X-SOULDEX-CSRF':session.csrf_token},body:JSON.stringify(lookup)})
        return {status:response.status,body:await response.json()}
      },JSON.parse(reopenCode))
      assert.equal(denied.status,403)
      assert.ok(!denied.body.plan&&!denied.body.view)
      await member.bringToFront()
      console.log('Verified actual mixed document reopening after reload, metadata-only code, malformed/cross-workspace withholding and mismatched service receipt rejection.')
    }
    if(documentComparison){
      comparedDocumentCodes=[englishComparisonCode,reopenCode];
      assert.ok(comparedDocumentCodes.every(Boolean));
      const url=origin+'/v1/document-search/reopen',requests=[];
      const observe=request=>{if(request.method()==='POST'&&request.url().startsWith(origin+'/v1/'))requests.push(request.url());};
      member.on('request',observe);
      try{
        const input=i=>member.locator('#document-comparison-code-'+i);
        const submit=()=>member.locator('#document-comparison-verify').click();
        await input(0).fill(englishComparisonCode);
        const wrong=JSON.parse(reopenCode);
        wrong.documents=wrong.documents.slice(1);
        await input(1).fill(JSON.stringify(wrong));
        await submit();
        await visible(member.getByText('Choose two different searches of the same authorized document versions and formats.',{exact:true}));
        assert.equal(requests.length,0);
        assert.equal(await member.locator('#document-comparison-result').count(),0);
        await input(1).fill(reopenCode);
        let observed=0;
        const tamper=async route=>{
          const response=await route.fetch();
          assert.equal(response.status(),200);
          if(++observed===2){
            const body=await response.json();body.view.receipt_sha256='0'.repeat(64);
            await route.fulfill({response,json:body});
          }else await route.fulfill({response});
        };
        await member.route(url,tamper);
        try{
          await submit();
          await visible(member.getByText('The local service or analytical worker is temporarily unavailable.',{exact:true}));
          assert.equal(observed,2);
          assert.equal(await member.locator('#document-comparison-result').count(),0);
        }finally{await member.unroute(url,tamper);}
        requests.length=0;
        await submit();
        await visible(member.locator('#document-comparison-result'));
        assert.deepEqual(requests,[url,url]);
        const rows=await member.locator('#document-comparison-table tbody tr').evaluateAll(rows=>
          rows.map(row=>Array.from(row.cells).map(cell=>cell.textContent)));
        assert.deepEqual(rows,[['knowledge-note · UTF-8 text','2 / 3','0 / 0','—'],
          ['knowledge-policy · Markdown','2 / 2','1 / 1','—'],['pdf-note · PDF text layer','2 / 3','1 / 1','1']]);
        assert.equal(await member.locator('#comparison-0-passage-0 blockquote').innerText(),'budget review');
        assert.equal(await member.locator('#comparison-1-passage-1 blockquote').innerText(),'תקציב');
        assert.equal(await member.locator('#document-comparison-result .document-passage').count(),7);
        await screenshot(member,'document-comparison-en.png');
        await exactButton(member,'עברית').click();
        await member.setViewportSize({width:390,height:844});
        await visible(member.getByRole('heading',{name:'השוואה מילולית מאומתת',exact:true}));
        assert.ok(await member.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
        await screenshot(member,'document-comparison-he-mobile.png');
        await member.setViewportSize({width:1280,height:900});
        await exactButton(member,'English').click();
        assert.ok(await member.evaluate(()=>{
          window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
          return !document.getElementById('document-comparison-result');
        }));
        await visible(member.locator('#document-comparison-result'));
        assert.deepEqual(await member.locator('#document-comparison-table tbody tr').evaluateAll(rows=>
          rows.map(row=>Array.from(row.cells).map(cell=>cell.textContent))),rows);
        console.log('Verified exact two-search literal comparison under current identical source coverage, no new native job, mismatched locator and second receipt withheld, visible English/Hebrew and resumed result rechecked.');
      }finally{member.off('request',observe);}
    }
    if(documentComparisonExports){
      assert.equal(memberCapabilities.document_comparison_exports,true);
      const requested=await post(member,'/v1/approvals/request-document-comparison',()=>member.locator('#comparison-export-request').click());
      assert.deepEqual(requested.document_receipt_sha256,[search.receipt_sha256,hebrew.receipt_sha256]);
      assert.deepEqual(requested.files.map(file=>file.filename),['document-search-comparison.csv','document-search-comparison-evidence.json']);
      const code=await member.locator('#comparison-export-review-code').inputValue(),expected=JSON.parse(code),lookup=expected.lookup;
      assert.equal(expected.kind,'document-search-comparison-export-v1');
      assert.deepEqual(lookup.expected_document_receipt_sha256,[search.receipt_sha256,hebrew.receipt_sha256]);
      assert.equal((await rawDocumentApproval(member,'review-document-comparison',lookup)).status,403);
      await reviewer.bringToFront();
      await reviewer.locator('#nav-review').click();
      await reviewer.locator('#document-review-code').fill(code);
      const url=origin+'/v1/approvals/review-document-comparison';
      const tamper=async route=>{
        const response=await route.fetch();assert.equal(response.status(),200);
        const body=await response.json();body.artifact_json+='\n';
        body.approval.operation.artifact_sha256=createHash('sha256').update(body.artifact_json).digest('hex');
        await route.fulfill({response,json:body});
      };
      await reviewer.route(url,tamper);
      try{
        const altered=await post(reviewer,'/v1/approvals/review-document-comparison',()=>reviewer.locator('#document-review-open').click());
        assert.notEqual(altered.approval.operation.artifact_sha256,expected.artifact_sha256);
        await reviewer.waitForFunction(()=>!document.getElementById('document-review-open')?.disabled);
        assert.equal(await reviewer.locator('#document-review-result,#document-review-approve').count(),0);
      }finally{await reviewer.unroute(url,tamper);}
      const reviewed=await post(reviewer,'/v1/approvals/review-document-comparison',()=>reviewer.locator('#document-review-open').click());
      const artifact=JSON.parse(reviewed.artifact_json),evidence=JSON.parse(artifact.files[1].content);
      assert.equal(artifact.kind,expected.kind);
      assert.equal(createHash('sha256').update(reviewed.artifact_json).digest('hex'),expected.artifact_sha256);
      assert.deepEqual(evidence.searches.map(x=>x.locator.receipt_sha256),lookup.expected_document_receipt_sha256);
      assert.deepEqual(evidence.searches.map(x=>x.result),[search.result,hebrew.result]);
      assert.deepEqual(evidence.rows.map(r=>[r.source.id,r.first_matching_lines,r.first_occurrences,r.second_matching_lines,r.second_occurrences,r.pdf_pages_without_text]),
        [['knowledge-note',2,3,0,0,null],['knowledge-policy',2,2,1,1,null],['pdf-note',2,3,1,1,1]]);
      assert.ok(artifact.files[0].content.includes('"text:knowledge-note","text","sha256:'));
      for(const [index,file] of artifact.files.entries()){
        assert.equal(createHash('sha256').update(file.content).digest('hex'),requested.files[index].sha256);
        assert.equal(Buffer.byteLength(file.content),requested.files[index].bytes);
      }
      await visible(reviewer.locator('#document-review-result'));
      const approved=await post(reviewer,'/v1/approvals/approve-document-comparison',()=>reviewer.locator('#document-review-approve').click());
      assert.equal(approved.action_sha256,expected.action_sha256);
      await reviewer.waitForFunction(()=>!document.getElementById('document-review-open')?.disabled);
      await member.bringToFront();
      await visible(member.locator('#comparison-export-check'));
      await post(member,'/v1/approvals/status-document-comparison',()=>member.locator('#comparison-export-check').click());
      const committed=await loseCommittedResponse(member,'/v1/approvals/release-document-comparison',()=>member.locator('#comparison-export-release').click());
      assert.equal(committed.artifact_json,reviewed.artifact_json);
      await visible(member.getByText('The request could not be completed. Check the local service.',{exact:true}));
      assert.equal(await member.locator('#comparison-export-released,#comparison-export-download-csv,#comparison-export-download-json').count(),0);
      const checked=await post(member,'/v1/approvals/status-document-comparison',()=>member.locator('#comparison-export-check').click());
      assert.deepEqual(checked.consumption,committed.consumption);
      const released=await post(member,'/v1/approvals/recover-document-comparison',()=>member.locator('#comparison-export-recover').click());
      assert.deepEqual(released,committed);
      await visible(member.locator('#comparison-export-released'));
      for(const [index,suffix] of ['csv','json'].entries()){
        const pending=member.waitForEvent('download');
        await member.locator('#comparison-export-download-'+suffix).click();
        const download=await pending;
        assert.equal(download.suggestedFilename(),artifact.files[index].filename);
        assert.equal(readFileSync(await download.path(),'utf8'),artifact.files[index].content);
      }
      comparedRelease={lookup,consumption:released.consumption};
      await screenshot(member,'document-comparison-release-en.png');
      // Rebuild the transient comparison from the original pair and attach
      // the same exact approval ID. This must recover without another release.
      await member.locator('#document-comparison-verify').click();
      await visible(member.locator('#comparison-export-id'));
      assert.equal(await member.locator('#comparison-export-id').inputValue(),'');
      await member.locator('#comparison-export-id').fill(lookup.approval_id);
      await post(member,'/v1/approvals/status-document-comparison',()=>member.locator('#comparison-export-check').click());
      assert.deepEqual(await post(member,'/v1/approvals/recover-document-comparison',()=>member.locator('#comparison-export-recover').click()),released);
      console.log('Verified actual independent approval of two original search receipts, exact comparison CSV/JSON, coherently altered artifact withheld, lost committed release recovered and same approval recovered from rebuilt comparison.');
      console.log('Document comparison exact approval '+JSON.stringify({approval:lookup.approval_id,receipts:lookup.expected_document_receipt_sha256,
        artifact:expected.artifact_sha256,consumption:released.consumption.receipt_sha256,files:requested.files}));
    }
    if(documentReportExports)await releaseVerifiedDocumentReport(member,reviewer,hebrew,true)
    await member.locator('#document-search-query').fill('unsubmitted mixed query')
    await member.locator('#document-search-preview').click()
    assert.equal((await post(member,'/v1/mixed-document-search/status',()=>member.locator('#document-search-check').click())).state,'not_started')
    assert.equal((await post(member,'/v1/mixed-document-search/cancel',()=>member.locator('#document-search-cancel').click())).state,'cancelled')
    assert.equal(await member.locator('#mixed-document-search-result').count(),0)
    await member.locator('#document-search-query').fill('תקציב')
    await member.locator('#document-search-id').fill(priorId)
    await member.locator('#document-search-preview').click()
    assert.deepEqual(await post(member,'/v1/mixed-document-search/status',()=>member.locator('#document-search-check').click()),hebrew)
    for(const name of ['knowledge-note','knowledge-policy','pdf-note'])await format(name).selectOption('')
    console.log('Verified actual mixed document selection, one shared quotation cap, exact physical/page evidence, Hebrew mobile, durable reopen and cancellation.')
  }

  if(documentSearch){
    assert.equal(memberCapabilities.document_search,true)
    if(documentSearchReopen)assert.equal(memberCapabilities.document_search_reopen,true)
    assert.equal(await reviewer.locator('#nav-document-search').count(),0)
    await member.bringToFront()
    await member.locator('#nav-document-search').click()
    const noteFormat=await visible(member.locator('#document-search-format-0'))
    const policyFormat=await visible(member.locator('#document-search-format-1'))
    assert.ok((await noteFormat.locator('..').innerText()).includes('knowledge-note'))
    assert.ok((await policyFormat.locator('..').innerText()).includes('knowledge-policy'))
    await noteFormat.selectOption('text')
    await policyFormat.selectOption('markdown')
    await member.locator('#document-search-query').fill('budget')
    await member.locator('#document-search-limit').fill('2')
    await member.locator('#document-search-preview').click()
    const search=await post(member,'/v1/document-search/run',()=>member.locator('#document-search-run').click())
    assert.equal(search.state,'completed')
    assert.equal(search.result.complete,true)
    assert.equal(search.result.truncated,true)
    assert.equal(search.result.total_lines,7)
    assert.equal(search.result.matching_lines,4)
    assert.equal(search.result.occurrences,5)
    assert.deepEqual(search.result.passages.map(p=>[p.line,p.quote,p.line_occurrences]),[[1,'budget review',1],[2,'budget budget',2]])
    await visible(member.getByRole('heading',{name:'Verified passages',exact:true}))
    assert.equal(await member.locator('#document-passage-0 blockquote').innerText(),'budget review')
    assert.equal(await member.locator('#document-passage-1 blockquote').innerText(),'budget budget')
    await visible(member.getByText('Showing 2 of 4 matching lines. The counts cover every selected document.',{exact:true}))
    await screenshot(member,'document-search-en.png')

    await exactButton(member,'עברית').click()
    await member.setViewportSize({width:390,height:844})
    await member.locator('#document-search-query').fill('תקציב')
    await member.locator('#document-search-preview').click()
    const previousId=await member.locator('#document-search-id').inputValue()
    const hebrew=await post(member,'/v1/document-search/run',()=>member.locator('#document-search-run').click())
    assert.equal(hebrew.result.matching_lines,1)
    assert.equal(hebrew.result.passages[0].source_index,1)
    assert.equal(hebrew.result.passages[0].line,2)
    assert.equal(hebrew.result.passages[0].quote,'תקציב budget')
    await visible(member.getByRole('heading',{name:'קטעים מאומתים',exact:true}))
    assert.ok(await member.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'RTL document passages overflowed viewport')
    await screenshot(member,'document-search-he-mobile.png')
    assert.deepEqual(await post(member,'/v1/document-search/status',()=>member.locator('#document-search-check').click()),hebrew)
    const reopenCode=documentSearchReopen?await reloadAndReopenDocument(member,hebrew,'#document-search-result'):null
    await member.setViewportSize({width:1280,height:900})
    await exactButton(member,'English').click()

    await member.locator('#document-search-query').fill('unsubmitted query')
    await member.locator('#document-search-preview').click()
    const notStarted=await post(member,'/v1/document-search/status',()=>member.locator('#document-search-check').click())
    assert.equal(notStarted.state,'not_started')
    const cancelled=await post(member,'/v1/document-search/cancel',()=>member.locator('#document-search-cancel').click())
    assert.equal(cancelled.state,'cancelled')
    assert.equal(await member.locator('#document-search-result').count(),0)
    await member.locator('#document-search-query').fill('תקציב')
    await member.locator('#document-search-id').fill(previousId)
    await member.locator('#document-search-preview').click()
    assert.deepEqual(await post(member,'/v1/document-search/status',()=>member.locator('#document-search-check').click()),hebrew)

    const operator=(operation,fields)=>{
      const command=spawnSync(binary,['admin',directory.service_dir],{encoding:'utf-8',timeout:15000,
        input:JSON.stringify({operation,tenant:directory.tenant,workspace:directory.workspace,...fields})})
      assert.ifError(command.error);assert.equal(command.status,0,'disposable document ACL operation failed')
      return JSON.parse(command.stdout)
    }
    const old=operator('source_acl_status',{source_id:'knowledge-policy'}),now=Math.floor(Date.now()/1000)
    const receipt=operator('source_acl_snapshot',{snapshot:{expected_source:old.source,expected_policy_revision:old.policy_revision,
      observed_at:now,valid_until:now+300,complete:true,grants:[]}})
    assert.equal(receipt.removed,2)
    const refreshedAccess=member.waitForResponse(r=>r.url()===origin+'/v1/session/sources'&&r.request().method()==='POST')
    assert.ok(await member.evaluate(()=>{
      window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))
      return !document.getElementById('document-search-result')&&!document.querySelector('.document-passage-quote')
    }))
    assert.equal((await refreshedAccess).status(),409)
    await visible(member.getByText('Authorization could not be refreshed. Select Refresh access before continuing.',{exact:true}))
    const sources=member.waitForResponse(r=>r.url()===origin+'/v1/session/sources'&&r.request().method()==='POST')
    const latest=await post(member,'/v1/session/workspaces',()=>exactButton(member,'Refresh access').click())
    checkMembership(latest,'member',receipt.status.policy_revision)
    assert.deepEqual((await (await sources).json()).sources.map(item=>item.source.id),['knowledge-note','ledger',...(pdfSearch?['pdf-note','pdf-policy']:[]),...jsonlSourceIds,'supplies'])
    assert.equal(await member.locator('#document-search-result,.document-passage-quote').count(),0)
    await screenshot(member,'document-search-revoked-en.png')
    if(reopenCode){
      await member.locator('#nav-document-search').click()
      await refuseInvalidDocumentReopen(member,reopenCode,true)
      if(comparedDocumentCodes){
        await member.locator('#document-comparison-code-0').fill(comparedDocumentCodes[0]);
        await member.locator('#document-comparison-code-1').fill(comparedDocumentCodes[1]);
        let calls=0;
        const observe=request=>{if(request.url()===origin+'/v1/document-search/reopen'&&request.method()==='POST')calls++;};
        member.on('request',observe);
        try{
          await member.locator('#document-comparison-verify').click();
          await visible(member.getByText('The code belongs to a different workspace or an earlier policy revision. Check your current access.',{exact:true}));
          assert.equal(await member.locator('#document-comparison-result').count(),0);
          assert.equal(calls,0);
        }finally{member.off('request',observe);}
        console.log('Verified comparison withheld after actual selected source grant revocation.');
        if(comparedRelease){
          const denied=await rawDocumentApproval(member,'status-document-comparison',comparedRelease.lookup);
          assert.ok([403,409].includes(denied.status));
          const recovered=await rawDocumentApproval(member,'recover-document-comparison',{lookup:comparedRelease.lookup,
            expected_consumption_receipt_sha256:comparedRelease.consumption.receipt_sha256});
          assert.ok([403,409].includes(recovered.status));
          assert.ok(!recovered.body.artifact_json);
          console.log('Verified paired comparison approval and recovery denied after actual source withdrawal.');
        }

      }
      console.log('Verified actual text reopening after reload and withholding after source revocation.')
    }
    await reviewer.bringToFront()
    await visible(exactButton(reviewer,'רענון הרשאות'))
    await post(reviewer,'/v1/session/workspaces',()=>exactButton(reviewer,'רענון הרשאות').click())
    await member.bringToFront()
    console.log('Verified actual multi-document literal search, exact lines, Hebrew mobile, bounded excerpts, durable reopen/cancellation and source ACL revocation.')
  }

  if(pdfSearch){
    assert.equal(memberCapabilities.pdf_search,true)
    if(documentSearchReopen)assert.equal(memberCapabilities.document_search_reopen,true)
    assert.equal(await reviewer.locator('#nav-document-search').count(),0)
    await member.bringToFront()
    await member.locator('#nav-document-search').click()
    const format=(name)=>member.locator('label').filter({hasText:name}).locator('select[id^=document-search-format-]')
    await visible(format('pdf-note'))
    await format('pdf-note').selectOption('pdf')
    await format('pdf-policy').selectOption('pdf')
    await member.locator('#document-search-query').fill('budget')
    await member.locator('#document-search-limit').fill('2')
    await member.locator('#document-search-preview').click()
    const search=await post(member,'/v1/pdf-search/run',()=>member.locator('#document-search-run').click())
    assert.equal(search.state,'completed')
    const result=search.result
    assert.equal(result.complete,true)
    assert.equal(result.truncated,true)
    assert.deepEqual([result.total_pages,result.text_pages,result.pages_without_text,result.matching_lines,result.occurrences],[5,4,1,4,5])
    assert.deepEqual(result.passages.map(w=>[w.source_index,w.passage.page,w.passage.line,w.passage.quote,w.passage.line_occurrences]),
      [[0,1,1,'budget review',1],[0,1,2,'budget budget',2]])
    await visible(member.getByRole('heading',{name:'Verified PDF text-layer passages',exact:true}))
    await visible(member.getByText('Some pages have no extracted text. Exact wording on those pages could not be checked.',{exact:true}))
    assert.equal(await member.locator('#pdf-passage-0 blockquote').innerText(),'budget review')
    assert.equal(await member.locator('#pdf-passage-1 blockquote').innerText(),'budget budget')
    await screenshot(member,'pdf-search-en.png')

    await exactButton(member,'עברית').click()
    await member.setViewportSize({width:390,height:844})
    await member.locator('#document-search-query').fill('תקציב')
    await member.locator('#document-search-preview').click()
    const previousId=await member.locator('#document-search-id').inputValue()
    const hebrew=await post(member,'/v1/pdf-search/run',()=>member.locator('#document-search-run').click())
    assert.deepEqual(hebrew.result.passages.map(w=>[w.source_index,w.passage.page,w.passage.line,w.passage.quote]),
      [[0,3,1,'תקציב'],[1,2,1,'תקציב']])
    await visible(member.getByRole('heading',{name:'קטעי שכבת טקסט PDF מאומתים',exact:true}))
    assert.ok(await member.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'RTL PDF passages overflowed viewport')
    await screenshot(member,'pdf-search-he-mobile.png')
    assert.deepEqual(await post(member,'/v1/pdf-search/status',()=>member.locator('#document-search-check').click()),hebrew)
    let reopenCode=documentSearchReopen?await reloadAndReopenDocument(member,hebrew,'#pdf-search-result'):null
    await member.setViewportSize({width:1280,height:900})
    await exactButton(member,'English').click()
    await member.locator('#document-search-query').fill('unsubmitted query')
    await member.locator('#document-search-preview').click()
    assert.equal((await post(member,'/v1/pdf-search/status',()=>member.locator('#document-search-check').click())).state,'not_started')
    assert.equal((await post(member,'/v1/pdf-search/cancel',()=>member.locator('#document-search-cancel').click())).state,'cancelled')
    assert.equal(await member.locator('#pdf-search-result').count(),0)
    await member.locator('#document-search-query').fill('תקציב')
    await member.locator('#document-search-id').fill(previousId)
    await member.locator('#document-search-preview').click()
    assert.deepEqual(await post(member,'/v1/pdf-search/status',()=>member.locator('#document-search-check').click()),hebrew)

    let unquotedDocumentRelease=null,revokedFormatRequest=null;
    if(mixedDocumentSearch){
      // Use the same selected PDF that will be revoked below, but let the
      // earlier text document consume the whole quotation quota.
      await format('knowledge-note').selectOption('text')
      if(documentFormatDetection)await format('pdf-policy').selectOption('auto')
      await member.locator('#document-search-query').fill('budget')
      await member.locator('#document-search-limit').fill('2')
      if(documentFormatDetection){
        const path='/v1/document-search/detect-formats'
        const pending=member.waitForRequest(request=>request.url()===origin+path&&request.method()==='POST')
        const detected=await post(member,path,()=>member.locator('#document-search-preview').click())
        revokedFormatRequest=(await pending).postDataJSON()
        assert.deepEqual(revokedFormatRequest.sources.map(source=>source.id),['pdf-policy'])
        assert.deepEqual(detected.documents.map(hint=>hint.candidate),['pdf'])
        await visible(member.locator('#document-search-run'))
      }else await member.locator('#document-search-preview').click()
      const mixed=await post(member,'/v1/mixed-document-search/run',()=>member.locator('#document-search-run').click())
      assert.equal(mixed.result.text.passages.length,2)
      assert.equal(mixed.result.pdf.passages.length,0)
      assert.equal(mixed.result.pdf.sources.length,2)
      await visible(member.locator('#mixed-document-search-result'))
      if(documentSearchReopen)reopenCode=await captureDocumentReopenCode(member,mixed)
      if(documentReportExports)unquotedDocumentRelease=await releaseVerifiedDocumentReport(member,reviewer,mixed)
    }
    const operator=(operation,fields)=>{
      const command=spawnSync(binary,['admin',directory.service_dir],{encoding:'utf-8',timeout:15000,
        input:JSON.stringify({operation,tenant:directory.tenant,workspace:directory.workspace,...fields})})
      assert.ifError(command.error);assert.equal(command.status,0,'disposable PDF ACL operation failed')
      return JSON.parse(command.stdout)
    }
    const old=operator('source_acl_status',{source_id:'pdf-policy'}),now=Math.floor(Date.now()/1000)
    const receipt=operator('source_acl_snapshot',{snapshot:{expected_source:old.source,expected_policy_revision:old.policy_revision,
      observed_at:now,valid_until:now+300,complete:true,grants:[]}})
    assert.equal(receipt.removed,2)
    const refreshedAccess=member.waitForResponse(r=>r.url()===origin+'/v1/session/sources'&&r.request().method()==='POST')
    assert.ok(await member.evaluate(()=>{
      window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))
      return !document.getElementById('pdf-search-result')&&!document.getElementById('mixed-document-search-result')&&!document.querySelector('.document-passage-quote')&&!document.getElementById('document-export-released')
    }))
    assert.equal((await refreshedAccess).status(),409)
    await visible(member.getByText('Authorization could not be refreshed. Select Refresh access before continuing.',{exact:true}))
    const sources=member.waitForResponse(r=>r.url()===origin+'/v1/session/sources'&&r.request().method()==='POST')
    const latest=await post(member,'/v1/session/workspaces',()=>exactButton(member,'Refresh access').click())
    checkMembership(latest,'member',receipt.status.policy_revision)
    assert.deepEqual((await (await sources).json()).sources.map(item=>item.source.id),[...(documentSearch?['knowledge-note']:[]),'ledger','pdf-note',...jsonlSourceIds,'supplies'])
    assert.equal(await member.locator('#pdf-search-result,#mixed-document-search-result,.document-passage-quote').count(),0)
    await screenshot(member,'pdf-search-revoked-en.png')
    if(revokedFormatRequest){
      const denied=await member.evaluate(async request=>{
        const session=await (await fetch('/v1/browser/session',{credentials:'same-origin',cache:'no-store'})).json()
        const response=await fetch('/v1/document-search/detect-formats',{method:'POST',credentials:'same-origin',cache:'no-store',
          headers:{'Content-Type':'application/json','X-SOULDEX-CSRF':session.csrf_token},body:JSON.stringify(request)})
        return {status:response.status,body:await response.json()}
      },revokedFormatRequest)
      assert.ok([403,409].includes(denied.status),'Revoked format-probe source remained readable')
      assert.ok(!denied.body.documents)
      await member.locator('#nav-document-search').click()
      assert.equal(await format('pdf-policy').count(),0)
      assert.equal(await member.locator('#document-search-run').count(),0)
      console.log('Verified stale format-probe request and selected PDF are withheld following actual ACL revocation.')
    }
    if(unquotedDocumentRelease){
      assert.equal(await member.locator('#document-export-released,#document-export-download-csv,#document-export-download-json').count(),0)
      const {lookup,consumption}=unquotedDocumentRelease
      const status=await rawDocumentApproval(member,'status-document',lookup)
      const recovered=await rawDocumentApproval(member,'recover-document',{lookup,expected_consumption_receipt_sha256:consumption.receipt_sha256})
      for(const response of [status,recovered]){
        assert.ok([403,409].includes(response.status),'Revoked unquoted source permitted document release access')
        assert.ok(!response.body.artifact_json)
      }
      console.log('Verified exact document report release and interrupted recovery, including withdrawal after revocation of an unquoted selected PDF.')
    }
    if(reopenCode){
      await member.locator('#nav-document-search').click()
      await refuseInvalidDocumentReopen(member,reopenCode,true)
      console.log('Verified actual PDF reopening after reload and withholding after source revocation, including unquoted mixed PDF scope.')
    }
    await reviewer.bringToFront()
    await visible(exactButton(reviewer,'רענון הרשאות'))
    await post(reviewer,'/v1/session/workspaces',()=>exactButton(reviewer,'רענון הרשאות').click())
    await member.bringToFront()
    console.log('Verified bilingual PDF text-layer search, complete page coverage and blank-page disclosure, exact page witnesses, reopen/cancellation and source ACL revocation.')
  }

  await selectSource(member,'supplies')
  if(schemaDiscovery){
    await member.locator('#nav-schema').click()
    const result=await post(member,'/v1/jobs/schema-csv',()=>exactButton(member,'Inspect fields').click())
    assert.deepEqual(result.result.fields,[{name:'Item',kind:'text'},{name:'Quantity',kind:'decimal'}])
    await exactButton(member,'עברית').click()
    await member.setViewportSize({width:390,height:844})
    await visible(member.getByRole('heading',{name:'סכמת המקור שזוהתה',exact:true}))
    assert.equal(await member.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true)
    await screenshot(member,'schema-supplies-he-mobile.png')
    await exactButton(member,'שימוש בעמודות שזוהו לבדיקת איכות').click()
    assert.equal(await member.locator('#quality-fields').inputValue(),'Item\nQuantity')
    await exactButton(member,'English').click()
    await member.setViewportSize({width:1280,height:900})
  }else{
    await member.locator('#nav-quality').click()
    await member.locator('#quality-fields').fill('Item\nQuantity')
  }
  let quality
  if(activityLayout){
    const url=origin+'/v1/jobs/quality-csv'
    let releaseResponse,resolveFetch,rejectFetch
    const responseGate=new Promise(resolve=>{releaseResponse=resolve})
    const fetched=new Promise((resolve,reject)=>{resolveFetch=resolve;rejectFetch=reject})
    const hold=async route=>{
      try {
        const response=await route.fetch({timeout:15000})
        resolveFetch(response.status())
        await responseGate
        await route.fulfill({response})
      }catch(error){rejectFetch(error)}
    }
    await member.route(url,hold)
    try{
      const result=member.waitForResponse(response=>response.url()===url&&response.request().method()==='POST')
      await exactButton(member,'Run quality check').click()
      assert.equal(await fetched,200)
      const running=await visible(member.locator('.activity'))
      assert.equal(await running.evaluate(node=>getComputedStyle(node).position),'sticky')
      releaseResponse()
      quality=await (await result).json()
    }finally{releaseResponse();await member.unroute(url,hold)}
  }else quality=await post(member,'/v1/jobs/quality-csv',()=>exactButton(member,'Run quality check').click())
  assert.equal(quality.result.rows,'3')
  assert.deepEqual(quality.result.fields,[{name:'Item',present:'3',missing:'0'},{name:'Quantity',present:'2',missing:'1'}])
  await visible(member.getByRole('heading',{name:'Verified quality report',exact:true}))
  if(activityLayout){
    await member.setViewportSize({width:390,height:844})
    const completed=await visible(member.locator('.activity.activity-terminal'))
    assert.equal(await completed.evaluate(node=>getComputedStyle(node).position),'static')
    assert.equal(await member.locator('#approval-lookup').evaluate(field=>{
      field.scrollIntoView({block:'center'});const tracker=document.querySelector('.activity');
      return tracker.getBoundingClientRect().bottom<=field.getBoundingClientRect().top
    }),true,'completed tracking overlay intersects the approval form')
    await screenshot(member,'terminal-tracking-mobile.png')
    await member.setViewportSize({width:1280,height:900})
  }
  const requested=await post(member,'/v1/approvals/request-quality',()=>exactButton(member,'Request release approval').click())
  assert.equal(requested.approval.decision,null)
  await visible(member.getByText('Pending review',{exact:true}))

  await reviewer.bringToFront()
  await selectSource(reviewer,'supplies')
  await reviewer.locator('#nav-review').click()
  await visible(reviewer.getByText('בקשת שחרור דוח',{exact:true}))
  await post(reviewer,'/v1/approvals/review-quality',()=>exactButton(reviewer,'בדיקה').click())
  await visible(reviewer.locator('#selected-details').getByText('Quantity',{exact:true}))
  await reviewer.setViewportSize({width:390,height:844})
  assert.equal(await reviewer.locator('html').getAttribute('dir'),'rtl')
  const widths=await reviewer.evaluate(()=>({scroll:document.documentElement.scrollWidth,viewport:innerWidth}))
  assert.ok(widths.scroll<=widths.viewport+1,'RTL page overflowed the narrow viewport')
  const navFits=await reviewer.locator('.sidebar nav button').evaluateAll(items=>items.every(item=>{
    const box=item.getBoundingClientRect();return box.left>=0&&box.right<=innerWidth+1
  }))
  assert.ok(navFits,'RTL navigation items clipped on narrow viewport')
  await screenshot(reviewer,'report-review-he-mobile.png')
  const decision=await post(reviewer,'/v1/approvals/approve-quality',()=>exactButton(reviewer,'אישור שחרור הדוח').click())
  assert.equal(decision.action_sha256,requested.approval.action_sha256)

  await member.bringToFront()
  await visible(exactButton(member,'Check approval status'))
  const approval=await post(member,'/v1/approvals/status-quality',()=>exactButton(member,'Check approval status').click())
  assert.ok(approval.decision)
  let released
  if(singleReportRecovery){
    released=await loseCommittedResponse(member,'/v1/approvals/release-quality',()=>exactButton(member,'Release approved report').click())
    assert.equal(await exactButton(member,'Download released JSON').count(),0)
    const checked=await post(member,'/v1/approvals/status-quality',()=>exactButton(member,'Check approval status').click())
    assert.equal(checked.consumption.receipt_sha256,released.consumption.receipt_sha256)
    const recovered=await post(member,'/v1/approvals/recover-quality',()=>member.locator('#quality-export-recover').click())
    assert.deepEqual(recovered,released)
    console.log('Recovered actual interrupted quality release '+JSON.stringify({approval:approval.id,consumption:recovered.consumption.receipt_sha256,artifact_sha256:approval.operation.artifact_sha256}))
  }else released=await post(member,'/v1/approvals/release-quality',()=>exactButton(member,'Release approved report').click())
  assert.deepEqual(released.report,quality.result)
  await visible(exactButton(member,'Download released JSON'))
  await screenshot(member,'member-quality-release-en.png')
  const [download]=await Promise.all([member.waitForEvent('download'),exactButton(member,'Download released JSON').click()])
  assert.equal(download.suggestedFilename(),'quality-report.json')
  assert.deepEqual(JSON.parse(readFileSync(await download.path(),'utf-8')),quality.result)
  if(activityLayout){
    await member.locator('#approval-ttl').fill('10')
    const short=await post(member,'/v1/approvals/request-quality',()=>exactButton(member,'Request release approval').click())
    await reviewer.bringToFront()
    await reviewer.locator('#nav-review').click()
    const pending=reviewer.locator('article').filter({hasText:short.approval.id})
    await post(reviewer,'/v1/approvals/review-quality',()=>pending.getByRole('button',{name:'בדיקה',exact:true}).click())
    await post(reviewer,'/v1/approvals/approve-quality',()=>exactButton(reviewer,'אישור שחרור הדוח').click())
    await member.bringToFront()
    const current=await post(member,'/v1/approvals/status-quality',()=>exactButton(member,'Check approval status').click())
    assert.equal(current.id,short.approval.id)
    await post(member,'/v1/approvals/release-quality',()=>exactButton(member,'Release approved report').click())
    await visible(exactButton(member,'Download released JSON'))
    // The local expiration timer must hide this scoped artifact while leaving
    // the authorized workspace and current independently verified job visible.
    await exactButton(member,'Download released JSON').waitFor({state:'hidden',timeout:15000})
    assert.ok(await member.getByText('The independent approval expired. Request a new approval.',{exact:true}).isVisible())
    await visible(member.locator('#source-selector'))
    await visible(member.getByRole('heading',{name:'Verified quality report',exact:true}))
    await member.locator('#approval-lookup').fill(approval.id)
    await post(member,'/v1/approvals/status-quality',()=>exactButton(member,'Check approval status').click())
    const recovered=await post(member,'/v1/approvals/recover-quality',()=>member.locator('#quality-export-recover').click())
    assert.deepEqual(recovered,released)
    await visible(exactButton(member,'Download released JSON'))
  }

  await member.locator('#nav-audit').click()
  await visible(member.getByRole('heading',{name:'Workspace audit log',exact:true}))
  await member.locator('.audit-table tbody tr').first().waitFor()
  const firstCount=await member.locator('.audit-table tbody tr').count()
  if(await exactButton(member,'Load more events').isVisible()) {
    await post(member,'/v1/audit/events',()=>exactButton(member,'Load more events').click())
    assert.ok(await member.locator('.audit-table tbody tr').count()>firstCount)
  }
  await screenshot(member,'member-audit-en.png')

  if(directoryMemberships){
    await member.locator('#nav-quality').click()
    await visible(member.getByRole('heading',{name:'Verified quality report',exact:true}))
    await visible(exactButton(member,'Download released JSON'))
    if(investigations){
      await openInvestigation(member)
      await profileSource(member,[{name:'Item',kind:'text'},{name:'Quantity',kind:'decimal'}],3,[0,1])
    }
    const current=revokeDirectoryMember()
    // Exercise the real restored-page handler with live session and policy
    // checks. Supplying a persisted pageshow event is deterministic even in
    // headless Chromium when back/forward cache is disabled.
    const revalidation=member.waitForResponse(r=>r.url()===origin+'/v1/session/sources'&&r.request().method()==='POST')
    const hidden=await member.evaluate(()=>{
      window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))
      return !document.getElementById('source-selector')&&!document.querySelector('.hero-value,#investigation-result')
    })
    assert.ok(hidden,'restored page displayed scoped data while authorization was being rechecked')
    const denied=await revalidation
    assert.ok([403,409].includes(denied.status()),'revoked directory scope remained authorized')
    await visible(member.getByText('Authorization could not be refreshed. Select Refresh access before continuing.',{exact:true}))
    assert.equal(await member.getByRole('heading',{name:'Verified quality report',exact:true}).count(),0)
    assert.equal(await exactButton(member,'Download released JSON').count(),0)
    if(investigations)assert.equal(await member.locator('#investigation-result,#investigation-plan,#investigation-question,#nav-investigation').count(),0)
    const refreshed=await post(member,'/v1/session/workspaces',()=>exactButton(member,'Refresh access').click())
    assert.deepEqual(refreshed.memberships,[])
    await visible(member.getByText('No authorized workspaces are currently available.',{exact:true}))
    assert.equal(await member.locator('#source-selector,#nav-metrics,#nav-quality,#nav-audit,#nav-investigation,#investigation-result,.hero-value').count(),0)
    await screenshot(member,'directory-revoked-en.png')

    // The same complete replacement preserves the independent reviewer.
    await reviewer.bringToFront()
    await visible(exactButton(reviewer,'רענון הרשאות'))
    const reviewerRefreshed=await post(reviewer,'/v1/session/workspaces',()=>exactButton(reviewer,'רענון הרשאות').click())
    const remaining=checkMembership(reviewerRefreshed,'reviewer',current.policy_revision)
    assert.ok(remaining.valid_until>Math.floor(Date.now()/1000)&&remaining.valid_until<=current.valid_until)
    await selectSource(reviewer,'supplies')
    await visible(reviewer.locator('#nav-review'))
    await screenshot(reviewer,'directory-reviewer-retained-he.png')

    if(sourceAclSnapshot){
      // A separate complete source ACL observation revokes access even while
      // the reviewer's independent directory role remains unchanged.
      const operator=(operation,fields)=>{
        const command=spawnSync(binary,['admin',directory.service_dir],{encoding:'utf-8',timeout:15000,
          input:JSON.stringify({operation,tenant:directory.tenant,workspace:directory.workspace,...fields})})
        assert.ifError(command.error)
        assert.equal(command.status,0,'disposable source ACL operation failed')
        return JSON.parse(command.stdout)
      }
      const previous=operator('source_acl_status',{source_id:'supplies'})
      assert.equal(previous.policy_revision,current.policy_revision)
      assert.equal(previous.grants,2)
      assert.equal(previous.source.id,'supplies')
      const now=Math.floor(Date.now()/1000)
      const receipt=operator('source_acl_snapshot',{snapshot:{expected_source:previous.source,
        expected_policy_revision:previous.policy_revision,observed_at:now,valid_until:now+300,complete:true,grants:[]}})
      assert.equal(receipt.removed,2)
      assert.equal(receipt.status.grants,0)
      assert.equal(receipt.status.policy_revision,previous.policy_revision+1)
      assert.equal(receipt.status.source.acl_revision,previous.source.acl_revision+1)
      const revalidation=reviewer.waitForResponse(r=>r.url()===origin+'/v1/session/sources'&&r.request().method()==='POST')
      const hidden=await reviewer.evaluate(()=>{
        window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))
        return !document.getElementById('source-selector')&&!document.querySelector('#selected-details')
      })
      assert.ok(hidden,'restored reviewer scope remained visible before its source ACL was rechecked')
      assert.equal((await revalidation).status(),409)
      await visible(reviewer.getByText('לא ניתן לרענן את ההרשאות. רעננו גישה לפני המשך העבודה.',{exact:true}))
      const sourcePage=reviewer.waitForResponse(r=>r.url()===origin+'/v1/session/sources'&&r.request().method()==='POST')
      const latest=await post(reviewer,'/v1/session/workspaces',()=>exactButton(reviewer,'רענון הרשאות').click())
      checkMembership(latest,'reviewer',receipt.status.policy_revision)
      const available=await sourcePage
      assert.equal(available.status(),200)
      assert.deepEqual((await available.json()).sources.map(item=>item.source.id),[...(documentSearch?['knowledge-note']:[]),'ledger',...(pdfSearch?['pdf-note']:[]),...jsonlSourceIds])
      await selectSource(reviewer,'ledger')
      await visible(reviewer.locator('#nav-review'))
      assert.equal(await reviewer.locator('#source-selector option').filter({hasText:'supplies'}).count(),0)
      await screenshot(reviewer,'source-acl-revoked-he.png')
      console.log('Verified authoritative source ACL replacement hides stale reviewer data and retains independent workspace access in Hebrew.')
    }
    await member.bringToFront()
    console.log('Verified directory-derived authorization, bounded access shown in both languages, live member removal and retained reviewer access.')
  }

  // Logout elsewhere, then restore a prior page via history. No previous
  // authorized view or CSRF-bearing session may remain visible.
  await member.goto(origin+'/workspace?history=second')
  await visible(member.locator('#workspace-selector'))
  const sibling=observe(await memberContext.newPage())
  await sibling.goto(workspace)
  await visible(sibling.locator('#workspace-selector'))
  await exactButton(sibling,'Sign out').click()
  await visible(exactButton(sibling,'Sign in with your organization'))
  await member.goBack()
  await visible(exactButton(member,'Sign in with your organization'))
  assert.equal(await member.locator('.hero-value').count(),0)
  assert.equal(await member.locator('#workspace-selector').count(),0)
  if(investigations)assert.equal(await member.locator('#investigation-result,#investigation-plan,#investigation-question,#nav-investigation').count(),0)

  assert.deepEqual(pageErrors,[])
  console.log('Passed actual browser: OAuth member/reviewer, metric draft and approval, exact finance, RTL review, quality and single release, audit and logout/history.')
} finally {
  await browser?.close()
  fixture.kill('SIGTERM')
  if(fixture.exitCode===null)await Promise.race([once(fixture,'exit'),new Promise(resolve=>setTimeout(resolve,3000))])
}
