import {test,before,after} from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'vite'
import {chromium} from 'playwright'
import {fileURLToPath} from 'node:url'

// Drive the same permission broker the conversation uses. Only this
// in-memory test bundle exposes it to the fixture. No command is executed.
let assets,browser
before(async()=>{
  const bundle=await build({
    root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,logLevel:'error',
    plugins:[{name:'permission-test',enforce:'pre',transform(code,id){
      if(id.endsWith('/src/main.tsx'))return code+`
        import {withApproval,permissionsSnapshot,syncPermissions,confirmLookup} from './chat/permissions'
        import {studio} from './chat/tools'
        import {runProgram} from './chat/execution'
        window.permissionTest={permissionsSnapshot,syncPermissions,lookup(topic){
          const controller=new AbortController()
          window.abort=()=>controller.abort()
          window.result=confirmLookup('photo',topic,controller.signal).catch(error=>error.name)
        },begin(job){
          const controller=new AbortController()
          window.abort=()=>controller.abort()
          window.result=withApproval(ticket=>studio(ticket?{...job,ticket}:job),controller.signal)
            .catch(error=>error.name==='AbortError'?'aborted':error.message)
        },program(usesModel){
          const controller=new AbortController()
          window.abort=()=>controller.abort()
          window.receipts=[]
          const files={'check.py':'print(42)'}
          if(!usesModel)files['requirements.txt']='click==8.2.1'
          const plan={kind:usesModel?'server':'command',command:['python3','check.py'],steps:[],usesModel}
          window.result=runProgram(files,plan,{
            signal:controller.signal,model:'local',phase(){},
            record:event=>window.receipts.push(event),onInference(){throw Error('unexpected inference')}
          }).catch(error=>error.name==='AbortError'?'aborted':error.message)
        }}
      `
    }}],build:{write:false,minify:false}
  })
  assets=new Map(bundle.output.map(item=>['/'+item.fileName,item.code??item.source]))
  browser=await chromium.launch(process.env.CHROMIUM_BIN?
    {executablePath:process.env.CHROMIUM_BIN,headless:true}:{channel:'chrome',headless:true})
})
after(async()=>{await browser?.close()})

async function open(t,he=false){
  const page=await browser.newPage({viewport:he?{width:320,height:480}:{width:1240,height:780}})
  const errors=[]
  t.after(async()=>{await page.close();assert.deepEqual(errors,[])})
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(4500)
  await page.route('**/*',route=>{
    const u=new URL(route.request().url())
    const key=u.pathname==='/'?'/index.html':u.pathname
    if(u.origin!=='http://localhost'||!assets.has(key)){
      errors.push(key)
      return route.abort()
    }
    const contentType=key.endsWith('.js')?'application/javascript':key.endsWith('.css')?'text/css':
      key.endsWith('.html')?'text/html':'application/octet-stream'
    return route.fulfill({contentType,body:Buffer.from(assets.get(key))})
  })
  await page.addInitScript(he=>{
    window.isTauri=true
    localStorage.setItem('ui_language',he?'he':'en')
    localStorage.setItem('permissions','full')
    window.actions=[]
    let mode='auto',num=0
    window.__TAURI_INTERNALS__={transformCallback:()=>1,async invoke(name,{message}){
      const {op}=message
      if(name==='infer'&&op==='models')return {models:['local']}
      if(name==='studio'&&op==='list')return []
      window.actions.push(message)
      if(name==='infer'&&op==='lend')return {type:'leased'}
      if(name==='infer'&&op==='release')return {type:'released',calls:[]}
      if(name!=='studio')throw Error('unexpected invocation')
      if(op==='permissions'){
        if(message.mode){
          if(window.denyChange)throw Error('not allowed')
          mode=message.mode
        }
        return {mode,isolated:true}
      }
      if(op==='execute'){
        if(message.action){
          if(message.ticket)return {ok:true,exitCode:0,output:'complete',elapsedMs:2}
          if(window.hold)await new Promise(resolve=>{window.resume=()=>resolve()})
          const install=message.action==='install'
          return {approval:{ticket:'job-'+(++num),reason:message.action,scope:install?'registry':'workspace',
            command:install?['uv','pip','install','-r','requirements.txt']:message.command,
            packages:install?['click==8.2.1']:undefined,model:message.action==='launch'?'local':undefined}}
        }
        if(message.ticket&&!window.challengesAgain||window.direct)return {ok:true}
        const {command,reason,scope,packages,model}=message
        return {approval:{ticket:'secret-'+(++num),reason,command,scope,packages,model}}
      }
      if(op==='revoke_approval'||op==='runtime_end')return {ok:true}
      throw Error('unexpected '+op)
    }}
  },he)
  await page.goto('http://localhost/')
  await page.locator('.sdAccessTrigger').waitFor()
  return page
}

test('the selector reflects native session scope and never grants on focus, arrow keys or a forged local preference',async t=>{
  const page=await open(t)
  const trigger=page.locator('.sdAccessTrigger')
  assert.equal(await trigger.innerText(),'Approve for me')
  await trigger.press('ArrowDown')
  const menu=page.getByRole('menu')
  assert.equal(await menu.getByRole('menuitemradio').count(),3)
  assert.equal(await menu.locator('[aria-checked=true]').getAttribute('data-mode'),'auto')
  await page.keyboard.press('End')
  assert.equal(await page.locator(':focus').getAttribute('data-mode'),'full')
  await page.keyboard.press('Escape')
  assert.equal(await page.evaluate(()=>window.actions.some(a=>a.mode)),false)
  assert.equal(await trigger.evaluate(b=>document.activeElement===b),true)
  await trigger.click()
  assert.match(await menu.innerText(),/Access stays inside the project/)
  await menu.locator('[data-mode=full]').click()
  await menu.waitFor({state:'hidden'})
  assert.equal(await trigger.innerText(),'Full access')
  await trigger.click()
  await menu.locator('[data-mode=ask]').click()
  await menu.waitFor({state:'hidden'})
  assert.equal(await trigger.innerText(),'Ask for approval')
  await page.evaluate(()=>window.denyChange=true)
  await trigger.click()
  await menu.locator('[data-mode=full]').click()
  await menu.getByRole('alert').waitFor()
  assert.equal(await trigger.innerText(),'Ask for approval')
  await page.locator('.sdComposer textarea').click()
  assert.equal(await menu.isVisible(),false)
})

const command={op:'execute',reason:'run',scope:'workspace',command:['python3','run tests.py','x\u202ey']}
async function start(page,job=command){
  await page.evaluate(job=>{window.permissionTest.begin(job)},job)
}
const result=page=>page.evaluate(()=>window.result)
const commands=page=>page.evaluate(()=>window.actions.filter(a=>a.op!=='permissions'))

test('a command pauses, shows exact argv, and resumes once with its original grant',async t=>{
  const page=await open(t)
  await start(page)
  const card=page.locator('.sdAccessCard')
  await card.waitFor()
  const code=await card.locator('code').textContent()
  assert.equal(code,'python3 "run tests.py" "x\\u{202e}y"')
  assert.doesNotMatch(await card.innerHTML(),/secret-1|\u202e/)
  assert.equal((await commands(page)).length,1)
  assert.equal(await page.locator('.sdAccessTrigger').isDisabled(),true)
  await page.evaluate(()=>{window.stale=window.permissionTest.permissionsSnapshot().review.decide})
  await card.getByRole('button',{name:'Allow once'}).click()
  assert.deepEqual(await result(page),{ok:true})
  assert.deepEqual(await commands(page),[command,{...command,ticket:'secret-1'}])
  await start(page)
  await card.waitFor()
  await page.evaluate(()=>window.stale(true))
  assert.equal((await commands(page)).length,3)
  await card.getByRole('button',{name:'Deny'}).click()
  assert.equal(await result(page),'permission_denied')
  assert.deepEqual((await commands(page)).at(-1),{op:'revoke_approval',ticket:'secret-2'})
  assert.equal(await card.isVisible(),false)
})

test('Hebrew approvals fit narrow windows, show dependencies and cancel without running',async t=>{
  const page=await open(t,true)
  await page.locator('.sdAccessTrigger').click()
  const menu=page.getByRole('menu')
  const rect=await menu.boundingBox()
  assert.ok(rect.x>=0&&rect.x+rect.width<=320&&rect.y>=0&&rect.y+rect.height<=480)
  await menu.locator('[data-mode=ask]').click()
  await menu.waitFor({state:'hidden'})
  await start(page,{op:'execute',reason:'install',scope:'registry',
    command:['uv','pip','install','-r','requirements.txt'],packages:['demo==1.0']})
  const card=page.locator('.sdAccessCard')
  await card.waitFor()
  assert.match(await card.innerText(),/להתקין את החבילות/)
  await card.locator('summary').click()
  assert.match(await card.innerText(),/demo==1\.0/)
  assert.equal(await card.locator('code').evaluate(e=>getComputedStyle(e).direction),'ltr')
  assert.deepEqual(await page.locator('.sdChat,.sdComposer,.sdToolbar,.sdAccessCard')
    .evaluateAll(nodes=>nodes.filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>n.className)),[])
  await page.evaluate(()=>window.abort())
  assert.equal(await result(page),'aborted')
  assert.deepEqual((await commands(page)).map(v=>v.op),['execute','revoke_approval'])
  assert.equal(await card.isVisible(),false)
})

test('automatic actions bypass the card and malformed or repeated requests fail closed',async t=>{
  const page=await open(t)
  await page.evaluate(()=>window.direct=true)
  await start(page)
  assert.deepEqual(await result(page),{ok:true})
  assert.equal(await page.locator('.sdAccessCard').count(),0)
  await page.evaluate(()=>window.direct=false)
  await start(page,{...command,scope:'registry'})
  assert.equal(await result(page),'permission_invalid')
  await page.evaluate(()=>window.challengesAgain=true)
  await start(page,{...command,reason:'launch',model:'local-vision'})
  await page.getByRole('heading',{name:'Start this app?'}).waitFor()
  assert.match(await page.locator('.sdAccessCard').innerText(),/send requests to the local model local-vision/)
  await page.getByRole('button',{name:'Allow once'}).click()
  assert.equal(await result(page),'permission_invalid')
  assert.deepEqual((await commands(page)).filter(v=>v.op==='revoke_approval').map(v=>v.ticket),
    ['secret-1','secret-3','secret-2'])
})

async function program(t,{model=false,hold=false}={}){
  const page=await open(t)
  await page.locator('.sdAccessTrigger').click()
  await page.getByRole('menu').locator('[data-mode=ask]').click()
  await page.getByRole('menu').waitFor({state:'hidden'})
  await page.evaluate(({model,hold})=>{
    window.hold=hold
    window.permissionTest.program(model)
  },{model,hold})
  return page
}

test('runProgram waits at each boundary and resumes the original project with distinct single-use approvals',async t=>{
  const page=await program(t)
  const approve=page.getByRole('button',{name:'Allow once'})
  await page.getByRole('heading',{name:'Install these packages?'}).waitFor()
  assert.equal((await commands(page)).length,1)
  await approve.click()
  await page.getByRole('heading',{name:'Allow this command?'}).waitFor()
  assert.deepEqual(await page.evaluate(()=>window.receipts.map(r=>r.action)),['install'])
  assert.equal((await commands(page)).length,3)
  await approve.click()
  assert.equal((await result(page)).ok,true)
  const actions=await commands(page)
  assert.equal(actions.length,5)
  const [install,installApproved,run,runApproved,end]=actions
  assert.equal(install.action,'install')
  assert.deepEqual(installApproved,{...install,ticket:'job-1'})
  assert.equal(run.action,'run')
  assert.equal(run.id,install.id)
  assert.deepEqual(run.files,install.files)
  assert.deepEqual(runApproved,{...run,ticket:'job-2'})
  assert.deepEqual(end,{op:'runtime_end',id:run.id})
  assert.deepEqual(await page.evaluate(()=>window.receipts.map(r=>r.action)),['install','run'])
})

test('denying package installation ends the workflow before any command or follow-up approval',async t=>{
  const page=await program(t)
  await page.getByRole('button',{name:'Deny'}).click()
  assert.equal(await result(page),'permission_denied')
  const calls=await commands(page)
  assert.deepEqual(calls.map(c=>c.op),['execute','revoke_approval','runtime_end'])
  assert.equal(calls[0].action,'install')
  assert.ok(!calls[0].ticket)
  assert.deepEqual(await page.evaluate(()=>window.receipts),[])
})

test('declining a local app returns its model lease without execution or browser interaction',async t=>{
  const page=await program(t,{model:true})
  await page.getByRole('heading',{name:'Start this app?'}).waitFor()
  await page.getByRole('button',{name:'Deny'}).click()
  assert.equal(await result(page),'permission_denied')
  const calls=await commands(page)
  assert.deepEqual(calls.map(c=>c.op),['lend','execute','revoke_approval','runtime_end','release'])
  assert.equal(calls[1].action,'launch')
  assert.ok(!calls[1].ticket)
  assert.equal(calls.at(-1).id,calls[0].id)
  assert.deepEqual(await page.evaluate(()=>window.receipts),[])
})

for(const hold of [true,false])test('cancellation wins over '+(hold?'a delayed native challenge':'approval before resubmission'),async t=>{
  const page=await program(t,{hold})
  if(hold){
    await page.waitForFunction(()=>typeof window.resume==='function')
    await page.evaluate(()=>{window.abort();window.resume()})
  }else{
    await page.locator('.sdAccessCard').waitFor()
    await page.evaluate(()=>{
      window.permissionTest.permissionsSnapshot().review.decide(true)
      window.abort()
    })
  }
  assert.equal(await result(page),'aborted')
  const calls=await commands(page)
  assert.equal(calls.filter(c=>c.op==='execute').length,1)
  assert.ok(!calls[0].ticket)
  assert.ok(calls.some(c=>c.op==='runtime_end'&&c.id===calls[0].id))
  assert.ok(calls.some(c=>c.op==='revoke_approval'&&c.ticket==='job-1'))
  assert.deepEqual(await page.evaluate(()=>window.receipts),[])
  assert.equal(await page.locator('.sdAccessCard').count(),0)
})

test('web topic review stays separate from native grants and clears on cancellation',async t=>{
  const page=await open(t,true)
  for(const action of ['deny','allow','abort']){
    await page.evaluate(()=>window.permissionTest.lookup('Mont Blanc'))
    await page.locator('.sdAccessCard').waitFor()
    assert.equal(await page.locator('.sdAccessCard pre').textContent(),'Mont Blanc')
    if(action==='abort')await page.evaluate(()=>window.abort())
    else await page.locator('.sdAccessActions button').nth(Number(action==='allow')).click()
    assert.equal(await page.evaluate(()=>window.result),action==='abort'?'AbortError':action==='allow')
    await page.locator('.sdAccessCard').waitFor({state:'detached'})
  }
  assert.equal(await page.evaluate(()=>window.actions.some(m=>m.op==='execute'||m.ticket)),false)
})
