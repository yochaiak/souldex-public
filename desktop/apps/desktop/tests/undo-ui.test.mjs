import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {build} from 'vite'
import {compact} from './fixtures/journal.mjs'

let assets,browser
before(async()=>{
  const bundle=await build({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,
    logLevel:'error',build:{write:false,minify:false}})
  assets=new Map(bundle.output.map(a=>['/'+a.fileName,a.code??a.source]))
  browser=await chromium.launch(process.env.CHROMIUM_BIN?
    {executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'})
})
after(async()=>{await browser?.close()})

function fixture(project){
  const owner='a'.repeat(32)
  const revision=(title,value)=>{
    const files=project?{'src/name.ts':'export const name = "'+title+'"'}:
      {'index.html':'<h1>'+title+'</h1>','style.css':'h1 { color: green }','app.js':''}
    const source=JSON.stringify(Object.keys(files).sort().map(path=>[path,files[path]]))
    return {id:value.repeat(32),title,owner,project,files,created:Number(value),checks:[],
      hash:createHash('sha256').update(source).digest('hex')}
  }
  const first=revision('Original','1')
  const second={...revision('Changed','2'),parent:first.id,evidence:[{scope:'style',ok:true}]}
  return {id:owner,selected:second.id,project,title:'Name',policy:'auto',updated:10,rev:4,
    model:'removed-model',versions:[first,second],messages:[
      {id:'q1',role:'user',content:'Create the first version'},
      {id:'a1',role:'assistant',content:'Original version',state:'done',version:first.id},
      {id:'q2',role:'user',content:'Rename it',inputVersion:first.id},
      {id:'a2',role:'assistant',content:'Changed version',state:'done',version:second.id},
    ]}
}

// Exercise the actual composer, controller, persistence queue and version picker.
// The only native operations allowed are an empty inventory, in-memory history,
// snapshot comparisons and a display-only placeholder for the web preview.
async function open(t,{he=false,project=true,stale=false,forget=false}={}){
  const initial=fixture(project), [first,second]=initial.versions
  if(forget){
    const behavior={path:'src/name.ts',exportName:'current',cases:[{args:[1],expected:1}],
      before:{status:'fail',results:[{ok:false,actual:0}]},after:{status:'pass',results:[{ok:true,actual:1}]}}
    delete second.evidence
    second.report={ok:true,kind:'syntax',syntax:1,tests:0,errors:[],behavior,retained:[{...behavior,exportName:'older'}]}
    second.checks=['Syntax','The examples from an earlier edit still pass.']
  }
  const original=compact(initial)
  let saved=structuredClone(original),branch
  const calls=[],errors=[],verification=[],writes=[]
  const page=await browser.newPage({locale:he?'he-IL':'en-US',offline:true,
    viewport:{width:he?320:1300,height:790}})
  page.setDefaultTimeout(4500)
  page.on('pageerror',e=>errors.push(e.message))
  t.after(async()=>{
    await page.close()
    assert.deepEqual(errors,[])
    assert.deepEqual(calls.filter(op=>op.startsWith('infer.')),['infer.models','infer.models'])
  })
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
  await page.exposeFunction('localRequest',(op,m)=>{
    const key=op+'.'+m.op
    calls.push(key)
    if(key==='infer.models')return {models:[]}
    if(key==='studio.list')return branch?[branch,saved]:[saved]
    if(forget&&key==='studio.save'&&m.id!==initial.id&&m.rev===(branch?.rev??0)&&m.chat.origin===initial.id){
      branch={...m.chat,rev:m.rev+1}
      return {rev:branch.rev}
    }
    if(key==='studio.save'&&m.id===initial.id&&m.rev===saved.rev){
      writes.push(m.chat.selected)
      saved={...m.chat,rev:m.rev+1}
      return {rev:saved.rev}
    }
    if(key==='studio.verify'){
      verification.push(m)
      return {matches:!stale||m.version!==first.id}
    }
    if(!project&&op==='browser_tool'&&['open','snapshot','close'].includes(m.op)){
      if(m.op==='open'&&m.files['index.html']!==first.files['index.html'])errors.push('wrong preview source')
      return {ok:true,blank:true,text:'',controls:[],errors:[],image:'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='}
    }
    errors.push(key)
    throw Error('Unexpected '+key)
  })
  await page.addInitScript(({id,he})=>{
    if(!localStorage.getItem('conversation'))localStorage.setItem('conversation',id)
    localStorage.setItem('ui_language',he?'he':'en')
    window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(op,{message})=>window.localRequest(op,message)}
  },{id:initial.id,he})
  await page.goto('http://localhost/')
  await page.getByText('Changed version',{exact:true}).waitFor()
  if(forget){
    await page.getByRole('button',{name:'Conversation options'}).click()
    await page.getByRole('button',{name:'Forget past edits'}).click()
    await page.locator('dialog').getByRole('button',{name:'Forget past edits'}).click()
    await page.locator('.sdMore:enabled').waitFor()
    assert.equal(saved.editBoundary,4)
    assert.deepEqual(saved.messages,initial.messages)
    assert.deepEqual(saved.dictionary,original.dictionary)
    assert.equal(saved.versions[1].report.retained,undefined)
    assert.deepEqual(saved.versions[1].checks,['Syntax'])
    assert.deepEqual(saved.versions[1].report.behavior,second.report.behavior)
    await page.locator('.sdResponse').first().getByRole('button',{name:'Branch from here'}).click()
    await page.getByText('Changed version',{exact:true}).waitFor({state:'hidden'})
    await page.locator('.sdHistoryRow').nth(1).waitFor()
    assert.equal(branch.editBoundary,2)
    assert.equal(branch.cutoff,saved.cutoff)
    assert.equal(branch.selected,first.id)
    assert.deepEqual(branch.messages,initial.messages.slice(0,2))
    await page.reload()
    await page.getByText('Original version',{exact:true}).waitFor()
    assert.equal(await page.locator('.sdResponse').count(),1)
    await page.locator('.sdResponse .sdProject').click()
    await page.locator('.sdPvTop strong').waitFor()
    assert.equal(await page.locator('.sdPvTop strong').innerText(),first.title)
    assert.deepEqual(verification,[])
    return
  }
  const editor=page.locator('.sdComposer textarea')
  const send=page.locator('.sdSend')
  await editor.fill(he?'איך מבטלים את השינוי האחרון?':'How do I undo the change?')
  assert.ok(await send.isDisabled())
  const text=he?'בטל את השינוי האחרון':'Undo the last change'
  await editor.fill(text)
  assert.ok(await send.isEnabled())
  if(he)await editor.press('Enter')
  else await send.click()

  const selected=stale?second:first
  const feedback=stale?page.locator('.sdInterrupted'):page.locator('.sdPvTop select')
  await feedback.waitFor()
  await page.locator('.sdProgress').waitFor({state:'detached'})
  const retry=he?'יצירת תשובה מחדש':'Regenerate'
  assert.equal(await page.locator('.sdResponse').last().locator('button[aria-label="'+retry+'"]').count(),0)
  assert.deepEqual(verification,[second,first].map(v=>({op:'verify',id:initial.id,version:v.id,files:v.files})))
  assert.deepEqual(writes,[second.id,selected.id])
  assert.equal(saved.model,initial.model)
  assert.equal(saved.policy,initial.policy)
  assert.deepEqual(saved.versions,original.versions)
  assert.deepEqual(saved.dictionary,original.dictionary)
  assert.deepEqual(saved.messages.slice(0,4),initial.messages)
  assert.equal(saved.messages.length,6)
  const [question,answer]=saved.messages.slice(-2)
  assert.equal(question.content,text)
  assert.equal(question.inputVersion,second.id)
  assert.equal(question.undo,true)
  assert.equal(answer.undo,true)
  assert.equal(answer.state,stale?'error':'done')
  assert.equal(answer.version,stale?undefined:first.id)
  if(stale){
    assert.match(await page.locator('.sdAlert').innerText(),/saved folder has changed/)
    assert.equal(await page.locator('.sdPreview').count(),0)
  }else{
    assert.match(answer.content,he?/לגרסה 1/:/Restored version 1/)
    assert.equal(await feedback.inputValue(),first.id)
  }

  // Reopen the current selection via the toolbar, never via a version card.
  await page.reload()
  await page.getByText(text,{exact:true}).waitFor()
  assert.equal(await page.locator('.sdResponse').last().getByRole('button',{name:retry}).count(),0)
  await page.locator('.sdBarEnd button[aria-pressed]').click()
  const picker=page.locator('.sdPvTop select')
  assert.equal(await picker.inputValue(),selected.id)
  assert.deepEqual(await picker.locator('option').evaluateAll(items=>items.map(o=>o.value)),[first.id,second.id])
  assert.equal(await page.locator('.sdPvTop strong').innerText(),selected.title)
  if(!project){
    await page.locator('.sdPvTabs').getByText('Source',{exact:true}).click()
    assert.equal(await page.locator('.sdPvCode pre code').innerText(),first.files['index.html'])
  }
}

test('English web undo restores the saved source without a model and survives reload',t=>open(t,{project:false}))
test('Hebrew project undo through the narrow composer restores the compacted parent',t=>open(t,{he:true}))
test('a stale parent is refused and the original selection survives reload',t=>open(t,{stale:true}))
test('forgetting retained checks keeps the transcript and caps an earlier branch at its own length',t=>open(t,{forget:true}))

// A document keeps every version as its own file. Going back only selects one.
for(const he of [false,true])test('going back to an earlier document in words, '+(he?'Hebrew':'English'),async t=>{
  const owner='c'.repeat(32),doc=(id,body,parent)=>({id:id.repeat(32),owner,parent,format:'docx',name:'Letter.docx',title:'Letter',
    hash:id.repeat(64),bytes:900,body})
  const first=doc('1','The heater has been broken since Monday and the flat is cold.'),second=doc('2','The heater is broken.',first.id)
  let saved={id:owner,title:'Letter',policy:'auto',updated:10,rev:4,model:'removed-model',versions:[],writingId:second.id,messages:[
    {id:'q1',role:'user',content:'Write a letter about the heater'},{id:'a1',role:'assistant',content:'The document is ready.',state:'done',writing:first},
    {id:'q2',role:'user',content:'Make it shorter',inputWriting:first.id},{id:'a2',role:'assistant',content:'The revised document is ready.',state:'done',writing:second}]}
  let branch
  const original=structuredClone(saved),errors=[],checked=[]
  const page=await browser.newPage({locale:he?'he-IL':'en-US',offline:true,viewport:{width:1300,height:790}})
  page.setDefaultTimeout(8000)
  page.on('pageerror',error=>errors.push(error.message))
  t.after(async()=>{await page.close();assert.deepEqual(errors,[])})
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),path=url.pathname==='/'?'/index.html':url.pathname
    if(url.origin!=='http://localhost'||!assets.has(path)){errors.push(path);return route.abort()}
    return route.fulfill({body:Buffer.from(assets.get(path)),contentType:path.endsWith('.html')?'text/html':
      path.endsWith('.js')?'application/javascript':path.endsWith('.css')?'text/css':'application/octet-stream'})
  })
  await page.exposeFunction('localRequest',(op,m)=>{
    if(m.op==='models')return {models:[]}
    if(m.op==='list')return branch?[branch,saved]:[saved]
    if(m.op==='verify_document'){checked.push([m.id,m.version,m.hash]);return {matches:true}}
    if(m.op==='save'){
      const chat={...m.chat,rev:m.rev+1}
      if(m.id===owner)saved=chat
      else branch=chat
      return {rev:chat.rev}
    }
    errors.push(op+'.'+m.op)
    throw Error('Unexpected '+m.op)
  })
  await page.addInitScript(({id,he})=>{
    if(!localStorage.getItem('conversation'))localStorage.setItem('conversation',id)
    localStorage.setItem('ui_language',he?'he':'en')
    window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(op,{message})=>window.localRequest(op,message)}
  },{id:owner,he})
  await page.goto('http://localhost/')
  await page.getByText('The revised document is ready.',{exact:true}).waitFor()
  const editor=page.locator('.sdComposer textarea'),versions=page.locator('.sdWritingDrafts')
  await editor.fill(he?'תחזור לגרסה הקודמת.':'Undo that.')
  await editor.press('Enter')
  await versions.waitFor()
  await page.locator('.sdProgress').waitFor({state:'detached'})
  assert.equal(await versions.inputValue(),first.id)
  assert.ok((await page.locator('.sdWritingPaper').innerText()).includes(first.body))
  assert.deepEqual(await versions.locator('option').evaluateAll(items=>items.map(o=>o.value)),[first.id,second.id])
  assert.deepEqual(checked,[[owner,first.id,first.hash]])
  assert.equal(saved.writingId,first.id)
  assert.deepEqual(saved.messages.slice(0,4),original.messages)
  assert.match(saved.messages[5].content,he?/לגרסה 1/:/Restored version 1/)
  assert.equal(saved.messages[5].writing,undefined)
  // The choice survives a restart, and a branch from this point starts with it.
  await page.reload()
  await page.getByText(saved.messages[5].content,{exact:true}).waitFor()
  await page.locator('.sdResponse').last().getByRole('button',{name:he?'פתיחת שיחה מכאן':'Branch from here'}).click()
  await page.locator('.sdHistoryRow').nth(1).waitFor()
  assert.equal(branch.writingId,first.id)
  assert.equal(saved.writingId,first.id)
})
