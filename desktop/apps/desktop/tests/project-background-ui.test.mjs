import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {execFileSync,spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {access,mkdtemp,readFile,rm,stat,writeFile,readdir} from 'node:fs/promises'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {build} from 'vite'

const binary=process.env.SOULDEX_PROJECT_JOBS_TEST_BINARY
const owner='a'.repeat(32),version='c'.repeat(32)
const hash=files=>createHash('sha256').update(JSON.stringify(Object.keys(files).sort().map(name=>[name,files[name]]))).digest('hex')
const source={
  'arith.py':'def double(n):\n    return n*2\n',
  'test_arith.py':"from unittest import TestCase\nfrom arith import double\nclass Verify(TestCase):\n    def test_double(self):\n        self.assertEqual(double(9),18)\n"
}
const slow={...source,'test_arith.py':source['test_arith.py'].replace('from arith import double','from arith import double\nfrom time import sleep').replace('self.assertEqual','sleep(3)\n        self.assertEqual')}
let browser,assets
before(async()=>{
  if(!binary)return
  const result=await build({configFile:false,logLevel:'error',build:{write:false,minify:false}})
  assets=new Map(result.output.map(item=>['/'+item.fileName,item.code??item.source]))
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'})})
})
after(async()=>{await browser?.close()})
function bridge(home){
  const child=spawn(binary,['--ignored','--exact','studio::watch::project_jobs::tests::offline_project_jobs_bridge','--nocapture','--test-threads=1'],{stdio:['pipe','pipe','pipe'],env:{...process.env,SOULDEX_PROJECT_JOB_TEST_HOME:home}})
  const lines=createInterface({input:child.stdout})
  let waiting,chain=Promise.resolve(),stderr=''
  child.stderr.on('data',chunk=>{stderr+=chunk})
  lines.on('line',line=>{
    if(!line.startsWith('PROJECT_JOBS_RESULT='))return
    const result=JSON.parse(line.slice('PROJECT_JOBS_RESULT='.length))
    const {resolve,reject}=waiting;waiting=undefined
    if(result.error)reject(Error(result.error));else resolve(result.reply)
  })
  const closed=new Promise(resolve=>child.once('close',(code,signal)=>{waiting?.reject(Error(stderr||signal||'Closed'));resolve({code,signal})}))
  return {request:message=>{
    const promise=chain.then(()=>new Promise((resolve,reject)=>{
      waiting={resolve,reject};child.stdin.write(JSON.stringify(message)+'\n')
    }));chain=promise.catch(()=>{});return promise
  },close:async()=>{await chain;child.stdin.end();const result=await closed;assert.equal(result.code,0,stderr);lines.close()},
    crash:async()=>{child.kill('SIGKILL');assert.equal((await closed).signal,'SIGKILL');lines.close()}}
}
async function seed(native,files){
  const committed=await native.request({op:'commit',id:owner,version,files})
  const saved={id:owner,title:'Local arithmetic',updated:1,selected:version,project:true,policy:'off',versions:[{
    id:version,owner,hash:hash(files),files,path:committed.path,created:1,title:'Local arithmetic',project:true,checks:[]
  }],messages:[{id:'b'.repeat(32),role:'assistant',state:'done',version,content:'Ready'}]}
  await native.request({op:'save',id:owner,rev:0,chat:saved})
  return committed.path
}
const request=(action,extra={})=>({op:'project_jobs',owner,action,...extra})
const status=native=>native.request(request('status'))
async function waitFor(predicate,limit=100){
  for(let i=0;i<limit;i++){const value=await predicate();if(value)return value;await new Promise(r=>setTimeout(r,50))}
  throw Error('Condition not observed')
}
async function openPage(native,he,calls,errors){
  const page=await browser.newPage({offline:true,viewport:{width:he?430:1250,height:850},locale:he?'he-IL':'en-US'})
  page.setDefaultTimeout(12000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),path=url.pathname==='/'?'/index.html':url.pathname
    if(url.origin!=='http://localhost'||!assets.has(path)){errors.push(path);return route.abort()}
    return route.fulfill({body:Buffer.from(assets.get(path)),contentType:path.endsWith('.js')?'application/javascript':path.endsWith('.css')?'text/css':path.endsWith('.html')?'text/html':'application/octet-stream'})
  })
  await page.exposeFunction('jobRequest',async(command,m)=>{
    calls.push({command,...m})
    if(m.op==='models')return {models:[],localOnly:true}
    if(m.op==='capabilities')return {version:'fixture',platform:'test',tools:{backgroundChecks:true,project:true,python:true,node:true}}
    if(m.op==='project_jobs'&&m.action==='reveal_report')return native.request({op:'fixture_report_file',owner:m.owner,job:m.job})
    assert.ok(['list','save','verify','permissions','watch','project_jobs'].includes(m.op),m.op)
    return native.request(m)
  })
  await page.addInitScript(({owner,he})=>{
    localStorage.setItem('conversation',owner);localStorage.setItem('ui_language',he?'he':'en')
    window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(command,{message})=>window.jobRequest(command,message)}
  },{owner,he})
  await page.goto('http://localhost/')
  // Send stays off until the saved conversation opens.
  await page.locator('.sdBarEnd').getByRole('button',{name:he?'פרויקט':'Project',exact:true}).waitFor()
  return page
}

for(const he of [false,true])test('Bilingual background project review closes and reopens with native check receipt '+(he?'Hebrew':'English'),{skip:!binary,timeout:60000},async t=>{
  const home=await mkdtemp('/private/tmp/souldex-project-jobs-'),calls=[],errors=[]
  t.after(async()=>{await rm(home,{recursive:true,force:true});assert.deepEqual(errors,[])})
  let native=bridge(home)
  const path=await seed(native,source)
  let page=await openPage(native,he,calls,errors)
  const ask=async()=>{
    const input=page.locator('.sdComposer textarea');await input.fill(he?'הרץ את בדיקות הפרויקט ברקע':'Run project checks in background')
    await page.getByRole('button',{name:he?'שליחת הודעה':'Send message',exact:true}).click()
    const review=page.locator('dialog[open] .sdProjectJobReview')
    await review.waitFor();assert.match(await review.innerText(),new RegExp(hash(source)))
    return review
  }
  let review=await ask()
  assert.equal((await status(native)).jobs.length,0)
  await review.getByRole('button',{name:he?'ביטול':'Cancel',exact:true}).click()
  assert.equal((await status(native)).jobs.length,0)
  await page.locator('dialog[open]').getByRole('button',{name:he?'סגירה':'Close',exact:true}).click()
  review=await ask()
  await review.getByRole('button',{name:he?'הפעלת שירות הרקע בכניסה למחשב':'Enable background service at login',exact:true}).click()
  assert.equal((await status(native)).jobs.length,0)
  await review.getByRole('button',{name:he?'הכנסת הבדיקה לתור':'Queue this check',exact:true}).click()
  await page.getByText(he?'בתור':'Queued',{exact:true}).waitFor()
  const queued=(await status(native)).jobs[0]
  assert.equal(queued.hash,hash(source));assert.equal(queued.version,version)
  const queueCall=calls.find(m=>m.op==='project_jobs'&&m.action==='queue')
  assert.deepEqual(Object.keys(queueCall).sort(),['action','command','hash','op','owner','ticket','version'])
  assert.equal(calls.some(m=>m.op==='generate'),false)
  await page.close();await native.close()
  const helper=bridge(home)
  // A separate native process uses the same journal, without any renderer.
  await helper.request({op:'fixture_tick',budget:'memory'})
  assert.equal((await status(helper)).jobs[0].state,'deferred')
  await helper.request({op:'fixture_expire'})
  await helper.request({op:'fixture_tick'})
  const complete=(await status(helper)).jobs[0]
  assert.equal(complete.job,queued.job);assert.equal(complete.state,'passed');assert.equal(complete.report.pythonTests.passed,1)
  await helper.close()
  native=bridge(home);page=await openPage(native,he,calls,errors)
  await page.locator('.sdBarEnd').getByRole('button',{name:he?'פרויקט':'Project',exact:true}).click()
  await page.locator('.sdRepository').getByRole('button',{name:he?'בדיקות':'Checks',exact:true}).click()
  const job=page.locator('.sdProjectJob')
  await job.getByText(he?'הבדיקה עברה':'Check passed',{exact:true}).waitFor()
  assert.match(await job.innerText(),/Python unittest/)
  assert.equal(await readFile(join(path,'arith.py'),'utf8'),source['arith.py'])
  assert.equal(await readFile(join(path,'test_arith.py'),'utf8'),source['test_arith.py'])
  await page.close();await native.close()
})

test('Native worker cancellation and stale child recovery after an actual supervisor crash',{skip:!binary,timeout:60000},async t=>{
  const home=await mkdtemp('/private/tmp/souldex-project-jobs-')
  t.after(()=>rm(home,{recursive:true,force:true}))
  const native=bridge(home),path=await seed(native,slow)
  await native.request({op:'watch',action:'enable',he:false})
  async function queue(){
    const scope={version,hash:hash(slow)}
    const review=await native.request(request('preview',scope))
    return (await native.request(request('queue',{...scope,ticket:review.ticket}))).jobs[0]
  }
  async function liveChild(){
    return waitFor(async()=>{
      const first=await native.request({op:'fixture_child'})
      if(!first?.alive)return false
      await new Promise(r=>setTimeout(r,150))
      const next=await native.request({op:'fixture_child'})
      return next?.alive&&next.pid===first.pid?next:false
    })
  }
  let job=await queue(),worker=bridge(home)
  let executing=worker.request({op:'fixture_tick'})
  const cancelledChild=await liveChild()
  const cancelledWorkspace=join('/private/tmp','.souldex-project-check-'+job.job)
  await access(cancelledWorkspace)
  await native.request(request('cancel',{job:job.job}))
  await executing;await worker.close()
  let result=(await status(native)).jobs.find(j=>j.job===job.job)
  assert.equal(result.state,'cancelled');assert.equal(result.report,null)
  await assert.rejects(access(cancelledWorkspace),{code:'ENOENT'})
  await waitFor(async()=>!await native.request({op:'fixture_alive',pid:cancelledChild.pid,identity:cancelledChild.identity}))
  job=await queue();worker=bridge(home)
  executing=worker.request({op:'fixture_tick'});const crashed=executing.catch(()=>true)
  const lostChild=await liveChild()
  const crashedWorkspace=join('/private/tmp','.souldex-project-check-'+job.job)
  await access(crashedWorkspace)
  await worker.crash();assert.equal(await crashed,true)
  assert.equal((await status(native)).jobs.find(j=>j.job===job.job).state,'checking')
  await native.request({op:'fixture_expire'})
  const recovery=bridge(home)
  await recovery.request({op:'fixture_tick'});await recovery.close()
  result=(await status(native)).jobs.find(j=>j.job===job.job)
  assert.equal(result.state,'passed');assert.equal(result.report.pythonTests.passed,1)
  await assert.rejects(access(crashedWorkspace),{code:'ENOENT'})
  await waitFor(async()=>!await native.request({op:'fixture_alive',pid:lostChild.pid,identity:lostChild.identity}))
  assert.equal(await readFile(join(path,'test_arith.py'),'utf8'),slow['test_arith.py'])
  await native.close()
})

const reportFile=(native,job)=>native.request({op:'fixture_report_file',owner,job})
async function verifyPdf(native,job,files){
  const artifact=await reportFile(native,job)
  assert.ok(artifact?.path)
  const data=await readFile(artifact.path)
  assert.equal(data.subarray(0,5).toString(),'%PDF-')
  assert.equal(createHash('sha256').update(data).digest('hex'),artifact.receipt.hash)
  const text=execFileSync('/opt/homebrew/bin/pdftotext',[artifact.path,'-'],{encoding:'utf8'})
  assert.ok(text.replace(/\s+/gu,'').includes(hash(files)),text)
  assert.ok(text.replace(/\s+/gu,'').includes(version),text)
  assert.match(text,/Python unittest/u)
  return {...artifact,text}
}

for(const he of [false,true])test('Reviewed background check and PDF survive closing and reopening '+(he?'Hebrew failed check':'English passing check'),{skip:!binary,timeout:60000},async t=>{
  const home=await mkdtemp('/private/tmp/souldex-project-jobs-'),calls=[],errors=[]
  t.after(async()=>{await rm(home,{recursive:true,force:true});assert.deepEqual(errors,[])})
  const files=he?{...source,'test_arith.py':source['test_arith.py'].replace('double(9),18','double(9),17')}:source
  let native=bridge(home)
  const path=await seed(native,files)
  let page=await openPage(native,he,calls,errors)
  const input=page.locator('.sdComposer textarea')
  await page.locator('.sdBarEnd').getByRole('button',{name:he?'פרויקט':'Project',exact:true}).waitFor()
  await input.fill(he?'הרץ את בדיקות הפרויקט ברקע ושמור דוח PDF':'Run project checks in background and save a PDF report')
  await page.getByRole('button',{name:he?'שליחת הודעה':'Send message',exact:true}).click()
  const review=page.locator('dialog[open] .sdProjectJobReview')
  await review.waitFor()
  assert.match(await review.innerText(),/PDF/u)
  assert.match(await review.innerText(),new RegExp(hash(files)))
  await review.getByRole('button',{name:he?'הפעלת שירות הרקע בכניסה למחשב':'Enable background service at login',exact:true}).click()
  assert.equal((await status(native)).jobs.length,0)
  await review.getByRole('button',{name:he?'הכנסת הבדיקה והדוח לתור':'Queue check and report',exact:true}).click()
  await page.getByText(he?'בהמתנה לבדיקת הפרויקט':'Waiting for project check',{exact:true}).waitFor()
  const queued=(await status(native)).jobs[0]
  assert.equal(queued.output.format,'pdf');assert.equal(queued.output.language,he?'he':'en')
  const q=calls.find(m=>m.op==='project_jobs'&&m.action==='queue')
  assert.equal(q.format,'pdf');assert.equal(q.language,he?'he':'en');assert.equal(q.hash,hash(files))
  assert.equal(calls.some(m=>m.op==='generate'),false)
  await page.close();await native.close()
  let helper=bridge(home)
  await helper.request({op:'fixture_tick'})
  const checked=(await status(helper)).jobs[0]
  assert.equal(checked.state,he?'failed':'passed',JSON.stringify(checked))
  assert.equal(checked.report.pythonTests[he?'failures':'passed'],1)
  assert.equal(checked.output.state,'queued');assert.equal(checked.output.receipt,null)
  await helper.close()
  helper=bridge(home)
  await helper.request({op:'fixture_tick'})
  const completed=(await status(helper)).jobs[0]
  assert.equal(completed.output.state,'complete',JSON.stringify(completed))
  assert.deepEqual(completed.report,checked.report);assert.equal(completed.finished,checked.finished)
  const artifact=await verifyPdf(helper,completed.job,files)
  assert.deepEqual(artifact.receipt,completed.output.receipt)
  if(he)assert.match(artifact.text,/AssertionError|test_double/u)
  else assert.match(artifact.text,/Selected local checks passed/u)
  await helper.close()
  native=bridge(home);page=await openPage(native,he,calls,errors)
  await page.locator('.sdBarEnd').getByRole('button',{name:he?'פרויקט':'Project',exact:true}).click()
  await page.locator('.sdRepository').getByRole('button',{name:he?'בדיקות':'Checks',exact:true}).click()
  await page.getByText(he?'דוח PDF נשמר':'PDF report saved',{exact:true}).waitFor()
  await page.getByRole('button',{name:he?'הצגת PDF ב־Finder':'Show PDF in Finder',exact:true}).click()
  assert.ok(calls.some(m=>m.action==='reveal_report'&&m.owner===owner&&m.job===completed.job))
  assert.equal(await readFile(join(path,'arith.py'),'utf8'),files['arith.py'])
  await page.close();await native.close()
})

test('Compound check preserves its receipt through report cancellation and actual post-publication supervisor death',{skip:!binary,timeout:90000},async t=>{
  const home=await mkdtemp('/private/tmp/souldex-project-jobs-')
  t.after(()=>rm(home,{recursive:true,force:true}))
  const native=bridge(home),path=await seed(native,source)
  await native.request({op:'watch',action:'enable',he:false})
  const scope={version,hash:hash(source),format:'pdf',language:'en'}
  let preview=await native.request(request('preview',scope))
  await assert.rejects(native.request(request('queue',{...scope,language:'he',ticket:preview.ticket})))
  assert.equal((await status(native)).jobs.length,0)
  async function queue(){
    const ticket=await native.request(request('preview',scope))
    return (await native.request(request('queue',{...scope,ticket:ticket.ticket}))).jobs[0]
  }
  const get=async job=>{
    let page=await status(native)
    for(;;){const row=page.jobs.find(item=>item.job===job);if(row||!page.more)return row;page=await native.request(request('older',{job:page.more}))}
  }
  let job=await queue()
  let helper=bridge(home);await helper.request({op:'fixture_tick'});await helper.close()
  const checked=await get(job.job);assert.equal(checked.state,'passed');assert.equal(checked.output.state,'queued')
  helper=bridge(home);await helper.request({op:'fixture_tick',budget:'memory'});await helper.close()
  assert.equal((await get(job.job)).output.state,'deferred')
  await native.request({op:'fixture_expire'})
  helper=bridge(home)
  await assert.rejects(helper.request({op:'fixture_tick',crashReport:true}))
  await helper.crash()
  const partial=await get(job.job)
  assert.equal(partial.output.state,'rendering');assert.equal(partial.output.receipt,null)
  const published=await verifyPdf(native,job.job,source),beforeStat=await stat(published.path)
  await native.request({op:'fixture_expire'})
  helper=bridge(home);await helper.request({op:'fixture_tick'});await helper.close()
  const recovered=await get(job.job)
  assert.equal(recovered.output.state,'complete');assert.deepEqual(recovered.output.receipt,published.receipt)
  assert.equal(recovered.finished,checked.finished);assert.deepEqual(recovered.report,checked.report)
  const afterStat=await stat(published.path);assert.equal(afterStat.ino,beforeStat.ino);assert.equal(afterStat.mtimeMs,beforeStat.mtimeMs)
  assert.equal((await readdir(join(home,'documents',owner))).length,1)
  assert.equal(await readFile(join(path,'arith.py'),'utf8'),source['arith.py'])
  assert.equal(await readFile(join(path,'test_arith.py'),'utf8'),source['test_arith.py'])
  const earlierReport=job.job
  await native.request({op:'fixture_history',job:earlierReport})
  // Cancel after a second genuine render but before its guarded publication.
  job=await queue();helper=bridge(home);await helper.request({op:'fixture_tick'});await helper.close()
  const recent=await status(native)
  assert.ok(recent.more)
  const earlier=await native.request(request('older',{job:recent.more}))
  assert.deepEqual(earlier.jobs.find(row=>row.job===earlierReport)?.output.receipt,published.receipt)
  const secondCheck=await get(job.job)
  helper=bridge(home);const active=helper.request({op:'fixture_tick',holdReport:true})
  await waitFor(async()=>{const current=await get(job.job);return current.output.reason==='fixture_hold'},200)
  const rendering=await native.request({op:'fixture_output_worker',job:job.job})
  assert.equal(rendering.state,'rendering');assert.equal(rendering.work,true);assert.equal(rendering.pid,0)
  await native.request(request('cancel',{job:job.job}));await active;await helper.close()
  const stopped=await get(job.job);assert.equal(stopped.output.state,'cancelled');assert.equal(stopped.state,'passed')
  assert.deepEqual(stopped.report,secondCheck.report);assert.equal(await reportFile(native,job.job),null)
  await assert.rejects(access(join('/private/tmp','.souldex-project-report-'+job.job)),{code:'ENOENT'})
  await native.request(request('resume_report',{job:job.job}));helper=bridge(home);await helper.request({op:'fixture_tick'});await helper.close()
  const resumed=await get(job.job);assert.equal(resumed.output.state,'complete');assert.equal(resumed.finished,secondCheck.finished);assert.deepEqual(resumed.report,secondCheck.report)
  await verifyPdf(native,job.job,source)
  // The check remains visible, but a modified snapshot cannot authorize a report.
  job=await queue();helper=bridge(home);await helper.request({op:'fixture_tick'});await helper.close()
  await writeFile(join(path,'arith.py'),'def double(n):\n    return 0\n')
  helper=bridge(home);await helper.request({op:'fixture_tick'});await helper.close()
  const stale=await get(job.job);assert.equal(stale.state,'passed');assert.equal(stale.output.state,'failed');assert.equal(stale.output.reason,'stale')
  assert.equal(await reportFile(native,job.job),null)
  await native.close()
})
