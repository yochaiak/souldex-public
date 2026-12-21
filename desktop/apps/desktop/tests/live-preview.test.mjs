import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {build} from 'vite'

// The shipped client runs against an isolated RPC double. No app source
// is executed in the renderer. Native listener and browser forwarding are
// covered separately by studio::execution and preview-worker.test.mjs.
let browser,assets
before(async()=>{
  const bundle=await build({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,
    logLevel:'error',build:{write:false,minify:false}})
  assets=new Map(bundle.output.map(item=>['/'+item.fileName,item.code??item.source]))
  browser=await chromium.launch(process.env.CHROMIUM_BIN?
    {executablePath:process.env.CHROMIUM_BIN,headless:true}:{channel:'chrome',headless:true})
})
after(async()=>{await browser?.close()})

function saved({index=true,model=true,dependencies=false}){
  const files={'check.py':'print(42)'}
  if(index)files['web/index.html']='<p>Static copy</p>'
  if(dependencies)files['requirements.txt']='click==8.2.1'
  const hash=createHash('sha256').update(JSON.stringify(Object.keys(files).sort().map(k=>[k,files[k]]))).digest('hex')
  const executionPlan={kind:'server',usesModel:model,command:['python3','check.py','--port','45201'],
    steps:[{action:'click',target:'Change',value:''},{action:'see',target:'Changed',value:''}]}
  const first={id:'one',owner:'project',title:'First',files,hash,executionPlan,project:true,checks:[],model:'local'}
  return {id:'project',title:'Local project',policy:'auto',model:'local',selected:'two',project:true,messages:[],
    rev:1,versions:[first,{...first,id:'two',title:'Second',parent:'one'}]}
}

async function fixture(t,opts={}){
  const {mobile=false,stale=false,ask=false,delayed=false,corrupt=false}=opts
  const chat=saved(opts)
  if(opts.steps)chat.versions[1].executionPlan.steps=opts.steps
  if(corrupt)chat.versions[1].hash='0'.repeat(64)
  if(opts.recheck){
    chat.policy='off'
    chat.messages.push({id:'original',role:'assistant',content:'Draft',version:'two',state:'done',
      inputTokens:123,outputTokens:72,elapsedMs:900,calls:[{purpose:'project_file',status:'done',wallMs:900}]})
    chat.versions[1].report={ok:true,kind:'tests',syntax:1,tests:1,errors:[]}
    chat.versions[1].checks=['Previous workflow passed']
  }
  const page=await browser.newPage({viewport:mobile?{width:320,height:650}:{width:1280,height:810},
    locale:'en-US',offline:true})
  page.setDefaultTimeout(5000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  t.after(async()=>{await page.close();assert.deepEqual(errors,[])})
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    const path=url.pathname==='/'?'/index.html':url.pathname
    if(url.origin!=='http://localhost'||!assets.has(path)){
      errors.push(path)
      return route.abort()
    }
    const contentType=path.endsWith('.html')?'text/html':path.endsWith('.js')?'application/javascript':
      path.endsWith('.css')?'text/css':'application/octet-stream'
    return route.fulfill({contentType,body:Buffer.from(assets.get(path))})
  })
  await page.addInitScript(({chat,stale,ask,delayed})=>{
    localStorage.setItem('conversation',chat.id)
    window.calls=[]
    window.alive=true
    let first=true
    window.__TAURI_INTERNALS__={transformCallback:()=>1,async invoke(command,{message:m}){
      const kind=command+'.'+m.op
      window.calls.push({kind,...m})
      if(kind==='studio.list')return [chat]
      if(kind==='studio.save')return {rev:m.rev+1}
      if(kind==='infer.models')return {models:['local']}
      if(kind==='studio.verify')return {matches:!stale}
      if(kind==='studio.check')return {ok:true,kind:'syntax',syntax:1,tests:0,errors:[]}
      if(kind==='studio.execute'){
        if((ask||window.askNow)&&!m.ticket){
          const install=m.action==='install'
          return {approval:{reason:m.action,ticket:'grant-'+m.action,scope:install?'registry':'workspace',
            command:install?['uv','pip','install','-r','requirements.txt']:m.command}}
        }
        if(m.action==='launch'&&window.launchError)return {ok:false,output:'Startup failed',exitCode:1,elapsedMs:5}
        return {ok:true,output:'',exitCode:0,elapsedMs:5}
      }
      if(kind==='studio.runtime_diagnostics')return {ok:true,output:window.serverLog||''}
      if(kind==='studio.revoke_approval'||kind==='studio.runtime_end')return {ok:true}
      if(kind==='studio.runtime_alive')return {ok:window.alive}
      if(kind==='infer.lend'){
        if(delayed&&first){
          first=false
          await new Promise(r=>{window.finishLease=r})
        }
        return {type:'leased'}
      }
      if(kind==='infer.release')return {type:'released',calls:window.usage||[]}
      if(kind==='infer.generate'){
        await new Promise(r=>{window.finishTask=r})
        throw Error('test ended')
      }
      if(kind==='browser_tool.close')return {ok:true}
      if(kind==='browser_tool.exercise'){
        const trace=m.steps.map(({action,target})=>({action,target,ok:true,
          ...(action==='see'?{startedAt:100,observedAt:400,lastReplyAt:375}:{})}))
        if(window.wrongStep)trace[0].target='Different button'
        return {ok:true,blank:false,text:'Work done',controls:['Change'],errors:[],image:'test-image',
          assertions:window.noChange?0:1,trace,...window.exercise}
      }
      if(command==='browser_tool'&&['open_service','snapshot','click','text','key','scroll'].includes(m.op)){
        return {ok:true,blank:false,title:'Server response',width:800,height:460,
          image:'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="460"/>'),
          errors:[],text:'Local server',controls:['Action'],textEntry:true,...window.opening}
      }
      throw Error('Unexpected '+kind)
    }}
  },{chat,stale,ask,delayed})
  await page.goto('http://localhost/')
  await page.getByRole('button',{name:'Project',exact:true}).click()
  await page.locator('.sdPvTabs').waitFor()
  return page
}
const preview=page=>page.locator('.sdPvTabs').getByRole('button',{name:'Preview',exact:true}).click()
const calls=page=>page.evaluate(()=>window.calls)
const waitFor=(page,kind,n=1)=>page.waitForFunction(({kind,n})=>window.calls.filter(x=>x.kind===kind).length>=n,{kind,n})
const stop=page=>page.getByRole('button',{name:'Stop preview',exact:true}).click()

test('opening a saved project does not launch it, and explicit preview is interactive with no automated probes',async t=>{
  const page=await fixture(t)
  assert.deepEqual((await calls(page)).map(x=>x.kind).sort(),['infer.models','studio.list'])
  await preview(page)
  const viewport=page.locator('.sdPvFrame')
  await viewport.waitFor()
  await viewport.click()
  await viewport.press('Enter')
  await page.locator('.sdPvKeys input').fill('שלום')
  await page.getByRole('button',{name:'Insert',exact:true}).click()
  await waitFor(page,'browser_tool.text')
  await stop(page)
  await waitFor(page,'infer.release')
  const records=await calls(page)
  const job=records.find(x=>x.kind==='studio.execute')
  assert.equal(job.action,'launch')
  assert.equal(job.port,45201)
  assert.equal(job.files['check.py'],'print(42)')
  assert.ok(job.files['web/index.html'])
  assert.equal(records.find(x=>x.kind==='studio.verify').version,'two')
  assert.equal(records.find(x=>x.kind==='browser_tool.open_service').session,job.id)
  assert.equal(records.find(x=>x.kind==='browser_tool.text').text,'שלום')
  assert.equal(records.find(x=>x.kind==='browser_tool.key').key,'Enter')
  assert.equal(records.filter(x=>x.kind==='browser_tool.click').length,1)
  assert.equal(records.find(x=>x.kind==='studio.runtime_end').id,job.id)
  assert.equal(records.find(x=>x.kind==='infer.release').id,job.id)
  assert.deepEqual(records.slice(-3).map(x=>x.kind),['browser_tool.close','studio.runtime_end','infer.release'])
  assert.ok(!records.some(x=>['browser_tool.inspect','browser_tool.open','browser_tool.exercise','infer.generate'].includes(x.kind)))
})

test('a narrow screen can approve dependencies and resume launch without unmounting its preview',async t=>{
  const page=await fixture(t,{index:false,ask:true,mobile:true,model:false,dependencies:true})
  await preview(page)
  for(const title of ['Install these packages?','Start this app?']){
    const card=page.locator('.sdAccessCard')
    await card.getByRole('heading',{name:title}).waitFor()
    assert.equal(await page.locator('.sdPreview').isVisible(),false)
    await card.getByRole('button',{name:'Allow once'}).click()
  }
  await page.locator('.sdPvFrame').waitFor()
  assert.deepEqual(await page.locator('.sdPv,.sdPvTop,.sdPvTabs,.sdPvKeys').evaluateAll(
    nodes=>nodes.filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>n.className)),[])
  await stop(page)
  await waitFor(page,'studio.runtime_end')
  const records=await calls(page)
  assert.deepEqual(records.filter(c=>c.kind==='studio.execute').map(c=>[c.action,c.ticket]),
    [['install',undefined],['install','grant-install'],['launch',undefined],['launch','grant-launch']])
  assert.equal(records.filter(c=>c.kind==='studio.runtime_end').length,1)
  assert.ok(!records.some(x=>x.kind==='infer.lend'||x.kind==='studio.revoke_approval'))
})

for(const flag of ['stale','corrupt'])test('refuses to launch a '+flag+' saved snapshot',async t=>{
  const page=await fixture(t,{[flag]:true})
  await preview(page)
  await page.getByText('The files on disk differ from this saved version.').waitFor()
  assert.ok(!(await calls(page)).some(x=>x.kind==='studio.execute'||x.kind==='infer.lend'||x.kind.startsWith('browser_tool.')))
})

test('a declined action returns its lease without starting a browser or silently opening static files',async t=>{
  const page=await fixture(t,{ask:true})
  await preview(page)
  await page.getByRole('button',{name:'Deny',exact:true}).click()
  await waitFor(page,'infer.release')
  const records=await calls(page)
  assert.ok(records.some(c=>c.kind==='studio.revoke_approval'))
  assert.ok(!records.some(c=>c.kind.startsWith('browser_tool.')||c.kind==='studio.execute'&&c.ticket))
  await page.getByText('You declined this action. The app is stopped.').waitFor()
})

test('a late lease is released before the next preview starts and cannot close the newer browser',async t=>{
  const page=await fixture(t,{delayed:true})
  await preview(page)
  await page.waitForFunction(()=>typeof window.finishLease==='function')
  await page.getByRole('button',{name:'Restart preview',exact:true}).click()
  await page.evaluate(()=>window.finishLease())
  await page.locator('.sdPvFrame').waitFor()
  const records=await calls(page)
  const leases=records.filter(c=>['infer.lend','infer.release'].includes(c.kind))
  assert.deepEqual(leases.map(c=>c.kind),['infer.lend','infer.release','infer.lend'])
  assert.equal(leases[0].id,leases[1].id)
  assert.notEqual(leases[0].id,leases[2].id)
  assert.equal(records.find(c=>c.kind==='studio.execute').id,leases[2].id)
  assert.ok(!records.some(c=>c.kind==='browser_tool.close'))
  await page.locator('.sdPvTop select').selectOption('one')
  await waitFor(page,'infer.release',2)
  await page.locator('.sdPvTabs').getByText('Preview',{exact:true}).waitFor()
  assert.equal((await calls(page)).filter(c=>c.kind==='studio.execute').length,1)
})

test('losing the local server stops the live screen and releases its lease',async t=>{
  const page=await fixture(t)
  await preview(page)
  await page.locator('.sdPvFrame').waitFor()
  await page.evaluate(()=>window.alive=false)
  await waitFor(page,'infer.release')
  await page.getByText('The local preview stopped. Restart it to try again.').waitFor()
  assert.equal(await page.locator('.sdPvFrame,.sdPvLive').count(),0)
})

test('a new user request cannot race the previous preview or restart it when the task finishes',async t=>{
  const page=await fixture(t)
  await preview(page)
  await page.locator('.sdPvFrame').waitFor()
  const box=page.locator('.sdComposer textarea')
  await box.fill('Explain the existing project.')
  await box.press('Enter')
  await page.waitForFunction(()=>typeof window.finishTask==='function')
  const records=await calls(page)
  const released=records.findIndex(x=>x.kind==='infer.release')
  assert.ok(released>0&&released<records.findIndex(x=>x.kind==='infer.generate'))
  assert.equal(await page.locator('.sdPvTabs').getByText('Preview',{exact:true}).isDisabled(),true)
  await page.evaluate(()=>window.finishTask())
  await page.locator('.sdProgress').waitFor({state:'hidden'})
  assert.equal((await calls(page)).filter(c=>c.kind==='studio.execute').length,1)
  assert.equal(await page.locator('.sdPvFrame,.sdPvLive').count(),0)
})

async function checks(page){
  await page.locator('.sdPvTabs').getByRole('button',{name:'Checks',exact:true}).click()
  return page.locator('.sdReviewHeading h2')
}
async function recheck(page,n=1){
  await page.getByRole('button',{name:'Check again',exact:true}).click()
  await waitFor(page,'studio.save',n)
  await page.locator('.sdRepoStatus').waitFor({state:'hidden'})
  return (await calls(page)).filter(c=>c.kind==='studio.save').at(-1).chat
}
const usage={status:'done',inputTokens:41,outputTokens:13,truncated:false,delivered:true,
  startedAt:150,deliveredAt:350,wallMs:200}
test('recheck verifies real launch and planned interactions, separating usage from the original turn',async t=>{
  const page=await fixture(t,{recheck:true,dependencies:true})
  const title=await checks(page)
  assert.equal(await title.innerText(),'More review needed')
  assert.match(await page.locator('.sdWorkflowResult').innerText(),/no verified run/)
  await page.evaluate(row=>window.usage=[row],usage)
  const first=await recheck(page)
  const v=first.versions[1]
  assert.equal(await title.innerText(),'Run verified')
  assert.equal(v.report.staticOK,true)
  assert.equal(v.report.workflow.ok,true)
  assert.equal(v.report.workflow.modelCalls,1)
  assert.deepEqual(v.report.workflow.calls,[{...usage,purpose:'application'}])
  assert.deepEqual(v.report.workflow.receipts.map(r=>r.action),['install','launch','browser'])
  assert.equal(v.report.workflow.receipts.at(-1).assertions,1)
  assert.ok(!JSON.stringify(v.report.workflow).includes('test-image'))
  assert.deepEqual(v.recheckUsage,{runs:1,wallMs:v.report.workflow.recheck.wallMs,calls:1,inputTokens:41,
    outputTokens:13,unmeteredCalls:0})
  assert.equal(first.policy,'off')
  assert.equal(first.messages[0].inputTokens,123)
  assert.equal(first.messages[0].outputTokens,72)
  assert.ok(!first.messages[0].repairs)
  const rpc=await calls(page)
  assert.ok(!rpc.some(c=>c.kind==='infer.generate'||c.kind==='studio.commit'))
  assert.deepEqual(rpc.find(c=>c.kind==='browser_tool.exercise').steps,v.executionPlan.steps)
  await page.evaluate(()=>window.noChange=true)
  const second=await recheck(page,2)
  const latest=second.versions[1]
  assert.equal(await title.innerText(),'A check failed')
  assert.equal(latest.report.ok,false)
  assert.equal(latest.report.staticOK,true)
  assert.equal(latest.report.workflow.status,'failed')
  assert.equal(latest.recheckUsage.inputTokens,82)
  assert.equal(latest.recheckUsage.outputTokens,26)
  assert.deepEqual(first.messages,second.messages)
  assert.deepEqual(first.dictionary,second.dictionary)
  assert.equal(latest.checks.includes('Previous workflow passed'),false)
})

test('missing, truncated, undelivered or mismatched evidence cannot pass on static checks',async t=>{
  const page=await fixture(t,{recheck:true})
  const title=await checks(page)
  const attempts=[[],[{...usage,truncated:true}],[{...usage,delivered:false}],[usage],
    [{...usage,startedAt:90}],[{...usage,deliveredAt:401}],[{...usage,startedAt:351}],
    [{...usage,startedAt:undefined,deliveredAt:undefined}]]
  for(const [index,rows] of attempts.entries()){
    await page.evaluate(({rows,wrong})=>{window.usage=rows;window.wrongStep=wrong},{rows,wrong:index===3})
    const saved=await recheck(page,index+1)
    assert.equal(saved.versions[1].report.ok,false)
    assert.equal(saved.versions[1].report.workflow.ok,false)
    assert.equal(await title.innerText(),'A check failed')
  }
})

const svgLength='Error: <svg> attribute width: Expected length, "auto".'
const svgPath='Error: <path> attribute d: Expected number, "M 0 ff".'
test('an SVG error stays a hard failure even if the original workflow and model delivery succeed',async t=>{
  const page=await fixture(t,{recheck:true,dependencies:true})
  const title=await checks(page)
  await page.evaluate(({errors,row})=>{window.opening={errors};window.usage=[row]},
    {errors:[svgLength,svgPath],row:usage})
  const v=(await recheck(page)).versions[1]
  const {workflow}=v.report
  assert.equal(await title.innerText(),'A check failed')
  assert.equal(v.report.ok,false)
  assert.equal(workflow.status,'failed')
  assert.ok(workflow.issue.includes(svgLength)&&workflow.issue.includes(svgPath))
  assert.doesNotMatch(workflow.issue,/did not reach|never completed/)
  assert.equal(workflow.modelCalls,1)
  assert.equal(v.recheckUsage.calls,1)
  const receipt=workflow.receipts.at(-1)
  assert.equal(receipt.ok,false)
  assert.equal(receipt.assertions,0)
  assert.deepEqual(receipt.steps.map(s=>s.ok),[true,true])
  const rpc=await calls(page)
  assert.deepEqual(rpc.filter(c=>c.kind==='studio.execute').map(c=>c.action),['install','launch'])
  assert.deepEqual(rpc.filter(c=>c.kind==='browser_tool.exercise').map(c=>c.steps),[v.executionPlan.steps])
  assert.deepEqual(rpc.filter(c=>c.kind.startsWith('infer.')).map(c=>c.kind),['infer.models','infer.lend','infer.release'])
})

test('failed actions, controls, server diagnostics and incomplete inference survive an opening SVG error',async t=>{
  const page=await fixture(t,{recheck:true})
  await checks(page)
  await page.evaluate(({error,row})=>{
    window.opening={errors:[error]}
    window.usage=[row]
    window.serverLog='ValueError: Invalid response'
    window.exercise={controls:['Try again'],assertions:0,errors:[error,'POST /submit returned 500'],
      trace:[{action:'click',target:'Change',ok:true},{action:'see',target:'Changed',ok:false}]}
  },{error:svgPath,row:{...usage,delivered:false}})
  const {workflow}=(await recheck(page)).versions[1].report
  assert.equal(workflow.status,'failed')
  assert.equal(workflow.modelCalls,0)
  assert.equal(workflow.calls[0].delivered,false)
  assert.equal(workflow.issue.split(svgPath).length,2)
  for(const detail of ['Step 2 failed: see Changed','POST /submit returned 500','Visible controls ["Try again"]',
    'ValueError: Invalid response','delivery to the application was unconfirmed'])assert.ok(workflow.issue.includes(detail),workflow.issue)
  assert.doesNotMatch(workflow.issue,/never completed a request/)
  assert.deepEqual(workflow.receipts.at(-1).steps.map(s=>s.ok),[true,false])
  assert.equal((await calls(page)).filter(c=>c.kind==='browser_tool.exercise').length,1)
})

test('a failed exercise worker preserves the original failure and closes without retrying',async t=>{
  const page=await fixture(t,{recheck:true,model:false})
  await checks(page)
  await page.evaluate(error=>{
    window.opening={errors:[error]}
    window.exercise={ok:false}
  },svgPath)
  const {workflow}=(await recheck(page)).versions[1].report
  assert.equal(workflow.status,'failed')
  assert.ok(workflow.issue.includes(svgPath))
  assert.match(workflow.issue,/browser failed during the planned interaction/)
  assert.equal(workflow.receipts.at(-1).assertions,0)
  assert.deepEqual((await calls(page)).filter(c=>c.kind.startsWith('browser_tool.')).map(c=>c.kind),
    ['browser_tool.open_service','browser_tool.exercise','browser_tool.close'])
})

test('measured layout notes are advisory and enter failed repair evidence without granting assertions',async t=>{
  const page=await fixture(t,{recheck:true,model:false})
  await checks(page)
  const note='Control 1 clips its label. Text width is 97px inside a 42px button. Allow wrapping or more space.'
  await page.evaluate(row=>window.exercise={layout:[row,'Control 99 missing','Control 1 invalid\nInjected status']},note)
  const passed=(await recheck(page)).versions[1].report.workflow
  assert.equal(passed.ok,true)
  assert.equal(passed.issue,'')
  assert.deepEqual(passed.receipts.at(-1).layout,[note])
  await page.evaluate(()=>window.noChange=true)
  const failed=(await recheck(page,2)).versions[1].report.workflow
  assert.equal(failed.ok,false)
  assert.equal(failed.receipts.at(-1).assertions,0)
  assert.match(failed.issue,/did not reach/)
  assert.ok(failed.issue.includes('Measured layout\n'+note))
  assert.doesNotMatch(failed.issue,/Injected|Control 99/)
})

test('blank pages, mixed, ambiguous or saturated diagnostics and failed launches stop before interaction',async t=>{
  const page=await fixture(t,{recheck:true,model:false})
  await checks(page)
  const frames=[
    {blank:true,errors:[svgLength]},
    {errors:[svgPath,'Content Security Policy violation']},
    {errors:[svgLength,'Permission denied']},
    {errors:[svgPath,'Uncaught ReferenceError: setup is not defined']},
    {errors:[svgLength+' Blocked request outside the preview policy']},
    {errors:['Error: <svg> attribute onload: Expected length, "bad".']},
    {errors:Array.from({length:12},(_,i)=>svgLength.replace('auto','bad'+i))}
  ]
  for(const [i,frame] of frames.entries()){
    await page.evaluate(opening=>window.opening=opening,frame)
    const {workflow}=(await recheck(page,i+1)).versions[1].report
    assert.equal(workflow.status,'failed')
    assert.ok(workflow.issue.includes(frame.errors[0]))
    assert.equal(workflow.receipts.at(-1).steps,undefined)
  }
  await page.evaluate(()=>window.launchError=true)
  const failed=(await recheck(page,frames.length+1)).versions[1].report.workflow
  assert.match(failed.issue,/Startup failed/)
  const rpc=await calls(page)
  assert.equal(rpc.filter(c=>c.kind==='browser_tool.open_service').length,frames.length)
  assert.ok(!rpc.some(c=>c.kind==='browser_tool.exercise'||c.kind==='browser_tool.inspect'))
})

test('impossible saved checks cannot use installs, leases or launch permissions',async t=>{
  for(const step of [{action:'press',target:'Button',value:'Ctrl+Enter'},
    {action:'see',target:'#result',value:'x'},{action:'gone',target:'Never observed',value:''}]){
    const steps=[{action:'click',target:'Change',value:''},{action:'see',target:'Changed',value:''},step]
    const page=await fixture(t,{recheck:true,dependencies:true,steps})
    await checks(page)
    const {workflow}=(await recheck(page)).versions[1].report
    assert.equal(workflow.ok,false)
    assert.ok(!(await calls(page)).some(c=>['studio.execute','infer.lend','infer.generate'].includes(c.kind)||
      c.kind.startsWith('browser_tool.')))
  }
})

test('decline after a verified run invalidates current status and does not execute or charge a new model call',async t=>{
  const page=await fixture(t,{recheck:true,mobile:true})
  const title=await checks(page)
  await page.evaluate(row=>window.usage=[row],usage)
  await recheck(page)
  assert.equal(await title.innerText(),'Run verified')
  await page.evaluate(()=>{window.askNow=true;window.usage=[]})
  await page.getByRole('button',{name:'Check again',exact:true}).click()
  await page.getByRole('button',{name:'Deny',exact:true}).click()
  await waitFor(page,'studio.save',2)
  await page.locator('.sdRepoStatus').waitFor({state:'hidden'})
  const rpc=await calls(page)
  const latest=rpc.filter(c=>c.kind==='studio.save').at(-1).chat.versions[1]
  assert.equal(latest.report.ok,false)
  assert.equal(latest.report.workflow.status,'denied')
  assert.equal(latest.recheckUsage.calls,1)
  assert.equal(await title.innerText(),'More review needed')
  assert.match(await page.locator('.sdWorkflowResult summary').innerText(),/declined/)
  assert.equal(rpc.filter(c=>c.kind==='browser_tool.exercise').length,1)
  assert.ok(!rpc.some(c=>c.kind==='studio.execute'&&c.ticket))
})
