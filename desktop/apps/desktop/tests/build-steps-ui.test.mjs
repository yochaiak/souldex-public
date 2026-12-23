import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {build} from 'vite'
import {rolldown} from 'rolldown'
import {compact} from './fixtures/journal.mjs'

// Obtain pins from the real parser. The simulated planner supplies only
// the grouping. Approval, runtime and model operations remain unavailable.
const detailsBundle=await build({configFile:false,logLevel:'error',plugins:[{
  name:'step-details',resolveId:id=>id==='step-details'?'\0step-details':undefined,
  load:id=>id==='\0step-details'?[
    "export {planBuild} from '/src/chat/projectMilestones.ts'",
    "export {stepSource,stepDetails,checkDescription} from '/src/chat/stepDetails.ts'",
    "export {authoredResearch} from '/src/chat/taskContinuity.ts'",
  ].join('\n'):undefined
}],build:{write:false,minify:false,rollupOptions:{input:'step-details',preserveEntrySignatures:'strict',output:{format:'es'}}}})
const {planBuild,stepDetails,stepSource,checkDescription,authoredResearch}=await import('data:text/javascript;base64,'+
  Buffer.from(detailsBundle.output[0].code+'\n//# sourceURL=step-details-fixture.mjs').toString('base64'))

let browser,assets
before(async()=>{
  const result=await build({configFile:false,logLevel:'error',build:{write:false,minify:false}})
  assets=new Map(result.output.map(item=>['/'+item.fileName,item.code??item.source]))
  browser=await chromium.launch(process.env.CHROMIUM_BIN?
    {executablePath:process.env.CHROMIUM_BIN,headless:true}:{channel:'chrome',headless:true})
})
after(async()=>{await browser?.close()})
const button=(where,name)=>where.getByRole('button',{name,exact:true})

function fixture(he){
  const id='a'.repeat(32)
  const names=he?['עיון בספרייה','בחירת ספרים','יצירת רשימת קריאה']:['Browse the library','Choose books','Create a reading list']
  const goal=[he?'ספרייה מקומית':'Local library',...Array.from({length:10},(_,i)=>'- '+names[i%3]+' '+i)].join('\n')
  const roadmap={architecture:'Never show the internal plan',design:'not for chat',
    milestones:names.map((title,i)=>({title,objective:he?'שמירה של הבחירה להמשך הקריאה.':'Keep the selection for later reading.',
      proof:'private proof',requirements:i===2?[3,4,5,6,7,8,9,10]:[i+1]}))}
  const files={'index.html':'<p>Reading</p>'}
  const hash=createHash('sha256').update(JSON.stringify(Object.entries(files))).digest('hex')
  const execution={kind:'static',command:[],usesModel:false,steps:[
    {action:'click',target:'Browse',value:''},{action:'see',target:'Library open',value:''}]}
  const filePlan={summary:names[0],files:[{path:'index.html',purpose:'Serve'}],execution}
  const version={id:'b'.repeat(32),owner:id,project:true,title:names[0],files,hash,created:11,
    checks:[],pendingMilestones:2,executionPlan:execution}
  const messages=[{id:'brief',role:'user',content:goal},
    {id:'build',role:'assistant',state:'done',content:he?'שמרתי גרסה חלקית.':'I saved a partial version.',
      model:'local',version:version.id,filePlan,issues:['internal issue'],buildProgress:{
        roadmap,sourceMessage:'brief',passed:[execution],completedPaths:[],nextStage:true}}]
  return {id,model:'local',title:names[0],versions:[version],selected:version.id,policy:'off',rev:1,updated:11,project:true,messages}
}

// Load the actual client with an in-memory journal and a paused mock model.
// No native execution, disk writes, generated preview or network access.
async function open(t,he=false,edit=()=>{},images,data){
  const chat=fixture(he)
  await edit(chat)
  const single=chat.messages.find(message=>message.filePlan&&!message.buildProgress)
  let saved=compact(chat)
  const unexpected=[]
  const page=await browser.newPage({offline:true,viewport:{width:he?320:1400,height:820},locale:he?'he-IL':'en-US'})
  page.setDefaultTimeout(4500)
  page.on('pageerror',e=>unexpected.push(e.message))
  t.after(async()=>{await page.close();assert.deepEqual(unexpected,[])})
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    const path=url.pathname==='/'?'/index.html':url.pathname
    if(url.origin!=='http://localhost'||!assets.has(path)){unexpected.push(path);return route.abort()}
    const contentType=path.endsWith('.html')?'text/html':path.endsWith('.js')?'application/javascript':
      path.endsWith('.css')?'text/css':'application/octet-stream'
    return route.fulfill({contentType,body:Buffer.from(assets.get(path))})
  })
  await page.exposeFunction('localRequest',(command,m)=>{
    const op=command+'.'+m.op
    if(op==='studio.list')return [saved]
    if(op==='studio.save'){
      assert.equal(m.rev,saved.rev)
      saved={...m.chat,rev:m.rev+1}
      return {rev:saved.rev}
    }
    if(op==='infer.models')return {models:['local']}
    if(op==='studio.verify')return {matches:true}
    if(data&&op==='studio.capabilities')return {version:'1',platform:'fixture',tools:{data:true,office:true}}
    if(data&&op==='studio.permissions')return {mode:'auto',isolated:true}
    if(data&&op==='studio.data_pressure')return {memoryPressure:'unknown'}
    if(op==='studio.execute'&&m.action==='discover')return {ok:true,output:'',exitCode:0,tools:{},packages:[]}
    if(single&&op==='studio.check')return {ok:true,kind:'syntax',syntax:2,tests:0,errors:[]}
    if(single&&op==='studio.execute'&&m.action==='run'){
      assert.deepEqual(m.command,single.filePlan.execution.command)
      assert.deepEqual(m.files,chat.versions[0].files)
      return {ok:false,output:'NameError: name \'subtotal\' is not defined',exitCode:1,elapsedMs:1}
    }
    if(single&&op==='studio.runtime_end')return {}
    if(images&&op==='studio.write_image'){
      assert.equal(m.id,chat.id)
      assert.deepEqual(Object.keys(m).sort(),['id','op','png','title','version'])
      const png=Buffer.from(m.png,'base64')
      assert.equal(png.toString('base64'),m.png)
      assert.equal(png.subarray(1,4).toString(),'PNG')
      assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20),png[24],png[25]],[2800,1600,8,6])
      const hash=createHash('sha256').update(png).digest('hex')
      images.saved={id:m.id,version:m.version,hash}
      images.calls.push(m.op)
      return {name:'Design.png',bytes:png.length,hash}
    }
    if(images&&['studio.verify_image','studio.reveal_image'].includes(op)){
      const {op:action,...identity}=m
      assert.deepEqual(identity,images.saved)
      images.calls.push(action)
      return {matches:images.valid}
    }
    unexpected.push(op)
    throw Error('Unexpected '+op)
  })
  await page.addInitScript(({id,he,data})=>{
    localStorage.setItem('conversation',id)
    localStorage.setItem('ui_language',he?'he':'en')
    window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(command,{message})=>{
      if(data&&command==='data'&&message.op!=='stop'){
        window.dataPending=message
        return new Promise(()=>{})
      }
      if(command==='infer'&&message.op==='generate')return new Promise(resolve=>{
        window.pending=message
        window.answer=text=>{
          delete window.pending
          delete window.answer
          resolve({type:'done',text,inputTokens:1,outputTokens:1,truncated:false})
        }
      })
      if(command==='infer'&&message.op==='stop'){window.answer?.('');return Promise.resolve({ok:true})}
      return window.localRequest(command,message)
    }}
  },{id:chat.id,he,data:!!data})
  await page.goto('http://localhost/')
  if(chat.messages.length)await page.locator(chat.messages.some(m=>m.buildProgress)?'.sdBuildCard':'.sdResponse').first().waitFor()
  // Send stays off until the saved conversation opens.
  else await page.locator('.sdTitle[aria-current=true]').waitFor()
  return page
}

async function fit(page){
  const overflow=await page.locator('.sdThread,.sdBuildCard,.sdBuildActions,.sdPlanHeading,.sdStepFocus,.sdStepLine')
    .evaluateAll(nodes=>nodes.filter(n=>n.clientWidth&&n.scrollWidth>n.clientWidth+1).map(n=>n.className))
  assert.deepEqual(overflow,[])
}

for(const he of [false,true])test('the saved plan identifies unfinished work, opens the actual version and fits '+(he?'Hebrew':'English'),async t=>{
  const page=await open(t,he)
  const card=page.locator('.sdBuildCard')
  const summary=card.locator('summary')
  assert.match(await card.innerText(),he?/נבדקו 1 מתוך 3/:/1 of 3 checked/)
  assert.match(await summary.innerText(),he?/בחירת ספרים/:/Choose books/)
  assert.doesNotMatch(await card.innerText(),/private proof|internal|not for chat/)
  assert.equal(await card.locator('li[aria-current]').count(),0)
  await button(page,he?'הצגת הבקשה המלאה':'Show full request').click()
  assert.equal(await page.locator('.sdProjectRequest button').getAttribute('aria-expanded'),'true')
  await button(page,he?'הצגה מקוצרת':'Show less').click()
  await summary.focus()
  await page.keyboard.press('Enter')
  await card.locator('li[data-state=incomplete] p').waitFor()
  assert.equal(await card.locator('li[data-state=checked]').count(),1)
  for(const width of [320,390,810,1360]){
    await page.setViewportSize({width,height:820})
    await fit(page)
  }
  await button(card,he?'סקירת הגרסה':'Review version').click()
  await page.locator('.sdPreview').waitFor()
  await page.setViewportSize({width:810,height:720})
  await fit(page)
  await button(card,he?'הסתרת הפרויקט':'Hide project').click()
  await page.locator('.sdPreview').waitFor({state:'hidden'})
  assert.equal(await page.evaluate(()=>!!window.pending),false)
})

test('continue preserves composer text, resumes at the saved step and updates progress while collapsed',async t=>{
  const page=await open(t)
  const draft=page.locator('.sdComposer textarea')
  await draft.fill('Keep this unsent question')
  await button(page,'Continue building').click()
  await page.waitForFunction(()=>window.pending?.purpose==='project_blueprint')
  assert.equal(await draft.inputValue(),'Keep this unsent question')
  const card=page.locator('.sdBuildCard').last()
  assert.equal(await card.locator('li[aria-current=step] bdi').innerText(),'Choose books')
  await card.locator('summary').click()
  await card.locator('.sdStepFocus').waitFor()
  const plan={summary:'Library display',connections:[],files:['records.json','layout.css'].map(path=>({path,purpose:'Display'})),
    execution:{kind:'static',usesModel:false,command:[],steps:[{action:'click',target:'Choose'},{action:'see',expectedText:'Chosen title'}]}}
  await page.evaluate(text=>window.answer(text),JSON.stringify(plan))
  await page.waitForFunction(()=>window.pending?.purpose==='project_file')
  await page.evaluate(()=>window.answer('[]'))
  await card.getByText('1 of 2 files prepared',{exact:true}).first().waitFor()
  assert.match(await card.locator('summary').innerText(),/Choose books/)
  assert.equal(await card.locator('details').getAttribute('open'),null)
  await button(page,'Stop generating').click()
  await card.locator('.sdStepStatus').first().getByText('Stopped',{exact:true}).waitFor()
  assert.equal(await card.locator('li[aria-current]').count(),0)
  assert.equal(await button(page,'Continue building').count(),1)
  await fit(page)
})

test('a different selected version cannot resume an unrelated saved step',async t=>{
  const page=await open(t,false,chat=>{
    const v={...chat.versions[0],id:'c'.repeat(32)}
    chat.versions.push(v)
    chat.selected=v.id
  })
  assert.equal(await button(page,'Continue building').count(),0)
  assert.equal(await button(page,'Review version').count(),1)
})

for(const he of [true,false])test('a saved illustration renders only on a completed turn and needs verification before reveal · '+(he?'he':'en'),async t=>{
  const images={calls:[],valid:!he}
  const page=await open(t,he,chat=>{
    const illustration={title:'Design',description:'A geometric composition.',aspect:'wide',finish:'flat',
      background:'#FCF9EF',horizon:'#EFDFAB',labels:[],layers:[
        {shape:'ellipse',color:'#5A704F',opacity:85,data:[450,370,200,190]},
        {shape:'rect',color:'#112233',opacity:76,data:[550,150,280,460]},
        {shape:'polygon',color:'#A5595E',opacity:90,data:[800,500,1150,200,980,650]}]}
    for(const state of ['stopped','done'])chat.messages.push({id:'ask-'+state,role:'user',content:'Shapes'},
      {id:'reply-'+state,role:'assistant',state,content:'',illustration})
  },images)
  const art=page.locator('.sdArt')
  await art.waitFor()
  assert.equal(await art.count(),1)
  assert.deepEqual(images.calls,[])
  await art.locator('.sdArtOpen').click()
  await page.getByRole('dialog',{name:'Design'}).waitFor()
  await page.keyboard.press('Escape')
  await button(art,he?'שמירת התמונה':'Save image').click()
  if(he){
    await art.getByRole('alert').waitFor()
    assert.equal(await button(art,'הצגה ב־Finder').count(),0)
    assert.deepEqual(images.calls,['write_image','verify_image'])
  }else{
    await button(art,'Show in Finder').click()
    await art.locator('.sdArtSave[aria-busy="false"]').waitFor()
    assert.deepEqual(images.calls,['write_image','verify_image','reveal_image'])
  }
  await fit(page)
})

// Keep the existing in-memory journal across page reloads. The only
// difference in the offline case is an empty installed-model list.
async function statusPage(t,he,missing,edit){
  const page=await open(t,he,edit)
  await page.addInitScript(missing=>{
    window.generations=[]
    function observe(bridge){
      const invoke=bridge.invoke
      bridge.invoke=(command,args)=>{
        const m=args.message
        if(command==='infer'&&m.op==='models'&&missing)return Promise.resolve({models:[]})
        if(command==='infer'&&m.op==='generate')window.generations.push([m.model,m.purpose])
        return invoke(command,args)
      }
      return bridge
    }
    // Playwright does not guarantee the order of page initialization scripts.
    if(window.__TAURI_INTERNALS__)observe(window.__TAURI_INTERNALS__)
    else Object.defineProperty(window,'__TAURI_INTERNALS__',{configurable:true,set(value){
      Object.defineProperty(window,'__TAURI_INTERNALS__',{value:observe(value),configurable:true,writable:true})
    }})
  },missing)
  await page.reload()
  await page.locator('.sdBuildCard').first().waitFor()
  return page
}

async function checkStatus(page,he,missing){
  const prompt=he?'מה הסטטוס?':'Where are we?'
  const reply=page.locator('.sdResponse').filter({hasText:he?/אומתו 1 מתוך 3 שלבים/:/1 of 3 steps verified/})
  await reply.waitFor()
  assert.equal(await reply.count(),1)
  assert.equal(await page.locator('.sdResponse').count(),2)
  assert.equal(await page.locator('.sdQuestion').getByText(prompt,{exact:true}).count(),1)
  assert.equal(await page.locator('.sdBuildCard').count(),1)
  assert.deepEqual(await page.evaluate(()=>window.generations),[])
  assert.equal(await page.evaluate(()=>!!window.pending),false)
  const [saved]=await page.evaluate(()=>window.localRequest('studio',{op:'list'}))
  const original=compact(fixture(he))
  assert.equal(saved.messages.length,4)
  assert.equal(await button(page,he?'יצירת תשובה מחדש':'Regenerate').count(),0)
  assert.equal(saved.selected,original.selected)
  assert.equal(saved.model,original.model)
  assert.deepEqual(saved.versions,original.versions)
  assert.deepEqual(saved.dictionary,original.dictionary)
  const [brief,build,request,answer]=saved.messages
  assert.equal(brief.content,original.messages[0].content)
  assert.deepEqual(build.buildProgress,original.messages[1].buildProgress)
  assert.equal(request.content,prompt)
  assert.equal(answer.taskStatusOf,build.id)
  assert.equal(answer.state,'done')
  assert.equal(answer.model,'local')
  assert.deepEqual(answer.calls,[])
  assert.deepEqual([answer.inputTokens,answer.outputTokens],[0,0])
  assert.equal(await reply.getByText(answer.content,{exact:true}).count(),1)
  const resume=button(page.locator('.sdBuildCard'),he?'המשך העבודה':'Continue building')
  assert.equal(await resume.count(),missing?0:1)
  if(!missing)assert.ok(await resume.isEnabled())
  await fit(page)
  return {resume,answer,prompt}
}

test('a saved project can report its current verification status twice with no installed model',async t=>{
  const page=await statusPage(t,false,true,chat=>{
    // A saved version with no remaining planned increments, but no valid
    // workflow receipt. The UI must not invent a successful check.
    delete chat.versions[0].pendingMilestones
    chat.messages[1].content='The draft is saved.'
  })
  const draft=page.locator('.sdComposer textarea')
  const send=button(page,'Send message')
  for(const [i,prompt] of ['Any progress?','מה הסטטוס?'].entries()){
    await draft.fill(prompt)
    assert.ok(await send.isEnabled(),'offline question '+(i+1))
    await draft.press('Enter')
    await page.locator('.sdResponse').last().getByText(i?/אין אישור/:/cannot confirm/).waitFor()
    const [saved]=await page.evaluate(()=>window.localRequest('studio',{op:'list'}))
    assert.equal(saved.messages.length,4+i*2)
    assert.equal(saved.messages.at(-1).state,'done')
    assert.deepEqual(saved.messages.at(-1).calls,[])
    assert.equal(saved.messages.at(-1).outputTokens,0)
    assert.equal(saved.messages.at(-1).inputTokens,0)
    assert.deepEqual(await page.evaluate(()=>window.generations),[])
    assert.equal(await button(page,'Continue building').count(),0)
    if(!i){await page.reload();await page.locator('.sdBuildCard').waitFor()}
  }
  const longer='Status? Then implement the new section.'
  await draft.fill(longer)
  await draft.press('Enter')
  assert.equal(await draft.inputValue(),longer)
  assert.deepEqual(await page.evaluate(()=>window.generations),[])
})

for(const [he,missing] of [[false,false],[true,false],[false,true]]){
  test('idle status survives a journal restore without inference · '+(missing?'no model':he?'Hebrew':'English'),async t=>{
    const page=await statusPage(t,he,missing)
    const draft=page.locator('.sdComposer textarea')
    await draft.fill(he?'מה הסטטוס?':'Where are we?')
    await draft.press('Enter')
    const first=await checkStatus(page,he,missing)
    await page.reload()
    const {resume,answer,prompt}=await checkStatus(page,he,missing)
    assert.deepEqual(answer,first.answer)
    if(missing){
      await draft.fill('Continue')
      assert.ok(await button(page,'Send message').isDisabled())
      assert.deepEqual(await page.evaluate(()=>window.generations),[])
      return
    }
    await resume.click()
    await page.waitForFunction(()=>window.pending?.purpose==='project_blueprint')
    assert.deepEqual(await page.evaluate(()=>window.generations),[['local','project_blueprint']])
    const plan=await page.evaluate(()=>JSON.stringify(window.pending.messages))
    assert.ok(!plan.includes(answer.content)&&!plan.includes(prompt))
    const card=page.locator('.sdBuildCard').last()
    assert.equal(await card.locator('li[aria-current=step] bdi').innerText(),he?'בחירת ספרים':'Choose books')
    await button(page,he?'עצירת התשובה':'Stop generating').click()
    await page.locator('.sdProgress').waitFor({state:'detached'})
    const [saved]=await page.evaluate(()=>window.localRequest('studio',{op:'list'}))
    assert.equal(saved.messages.filter(m=>m.taskStatusOf).length,1)
    assert.equal(saved.messages.at(-1).state,'stopped')
  })
}

for(const he of [true,false])test('keyboard project review and stop restore usable focus · '+(he?'he':'en'),async t=>{
  const page=await open(t,he)
  const review=button(page,he?'סקירת הגרסה':'Review version')
  await review.press('Enter')
  const back=button(page,he?'חזרה לשיחה':'Back to chat')
  await back.waitFor()
  if(he)assert.ok(await back.evaluate(el=>document.activeElement===el))
  await back.press('Enter')
  await page.waitForFunction(()=>document.activeElement?.classList.contains('sdBuildReview'))
  assert.ok(await review.evaluate(el=>document.activeElement===el))
  await button(page,he?'המשך העבודה':'Continue building').press('Enter')
  await page.waitForFunction(()=>window.pending?.purpose==='project_blueprint')
  const field=page.locator('.sdComposer textarea')
  await field.fill(he?'טיוטה לשמירה':'Unsent draft')
  await button(page,he?'עצירת התשובה':'Stop generating').press('Enter')
  await page.locator('.sdProgress').waitFor({state:'detached'})
  assert.ok(await field.evaluate(el=>el===document.activeElement))
  assert.equal(await field.inputValue(),he?'טיוטה לשמירה':'Unsent draft')
  await fit(page)
})

async function pinnedFixture(he=false,groups=[[2,1],[3],[4]]){
  const chat=fixture(he)
  const [request,answer]=chat.messages
  const version=chat.versions[0]
  const original=he?['ספרייה מקומית','- הצגת הספרים שנשמרו.','- מיון לפי המחבר.\n  לשמור על הסינון הקיים.',
    '- בחירת ספרים לקריאה.','- שיתוף רשימת הקריאה.']:
    ['Local library','- Show my saved books.','- Sort by author.\n  Preserve my filters.',
      '- Select books for later.','- Share my reading list.']
  request.content=original.join('\n')
  const roadmap=answer.buildProgress.roadmap
  roadmap.milestones.forEach((m,i)=>{m.requirements=groups[i]})
  const planned=await planBuild(request.content,'local',new AbortController().signal,async()=>JSON.stringify(roadmap))
  const execution=version.executionPlan
  execution.steps[0].target='hidden target'
  execution.steps[1].target='hidden result'
  answer.buildProgress={...planned,sourceMessage:request.id,passed:[execution],nextStage:true}
  const steps=execution.steps.map(({action,target})=>({action,target,ok:true}))
  const workflow={status:'passed',ok:true,kind:'static',usesModel:false,calls:[],issue:'',modelCalls:0,
    receipts:[{action:'browser',command:[],ok:true,elapsedMs:8,assertions:1,steps,output:'hidden output'}]}
  version.report={ok:false,staticOK:true,kind:'syntax',syntax:1,tests:0,errors:[],workflow}
  return {chat,original}
}

function details(chat){
  const version=chat.versions[0],message=chat.messages.find(m=>m.id==='build')
  return stepDetails(stepSource(chat,message,version),message.buildProgress,version)
}

test('only the owned, pinned, unambiguous earlier request can supply wording',async()=>{
  const {chat,original}=await pinnedFixture()
  assert.deepEqual(details(chat).groups,[original.slice(1,3),[original[3]],[original[4]]])
  assert.equal(details(chat).checks.length,1)
  for(const mutate of [
    c=>c.id='other',c=>c.origin='other',c=>delete c.versions[0].owner,c=>c.versions.push(c.versions[0]),
    c=>c.messages[0].role='assistant',c=>c.messages[0].content=c.messages[0].content.replace('saved','shown'),
    c=>c.messages.push(c.messages[0]),c=>c.messages.reverse(),c=>c.messages[1].version='other',
    c=>c.messages[1].buildProgress.sourceMessage='absent',
    c=>delete c.messages[1].buildProgress.requirementPin,
    c=>c.messages[1].buildProgress.roadmap.milestones[0].requirements.reverse(),
    c=>c.messages[1].buildProgress.roadmap.milestones[0].proof='changed',
    c=>c.versions[0].pendingMilestones=0,
  ]){
    const copy=structuredClone(chat)
    mutate(copy)
    assert.equal(details(copy),undefined,String(mutate))
  }
  const overlap=await pinnedFixture(false,[[1,2],[2,3],[4]])
  assert.equal(details(overlap.chat),undefined)
  // A continuation may follow a status turn. Never substitute the latest
  // question or the current selection for this card's exact source.
  const copy=structuredClone(chat)
  copy.messages.splice(1,0,{id:'first',role:'assistant',content:'Partial'},
    {id:'continue',role:'user',content:'Continue'})
  copy.selected='other'
  assert.deepEqual(details(copy).groups,details(chat).groups)
})

test('earlier checks survive a later failure, but a claimed pass never replaces matching recorded steps',async()=>{
  const {chat}=await pinnedFixture()
  const v=chat.versions[0],w=v.report.workflow
  for(const change of [
    x=>x.status='denied',x=>x.status='cancelled',x=>x.status='unavailable',x=>x.issue='failure',
    x=>x.receipts[0].steps[1].target='different',x=>x.receipts[0].assertions=0,
    x=>x.receipts[0].steps[0].ok=false,x=>x.receipts=[]
  ]){
    const c=structuredClone(chat)
    change(c.versions[0].report.workflow)
    assert.equal(details(c).checks.length,0,String(change))
  }
  const refresh=structuredClone(chat)
  Object.assign(refresh.versions[0].report.workflow,{status:'unavailable',ok:false,
    issue:'Planned milestones remain unfinished.',recheck:{wallMs:5}})
  assert.equal(details(refresh).checks.length,1)
  refresh.versions[0].report.workflow.receipts[0].steps=[]
  assert.equal(details(refresh).checks.length,0)
  const second=structuredClone(v.executionPlan)
  second.steps[1].target='another result'
  v.executionSuite=[v.executionPlan,second]
  v.executionPlan=second
  chat.messages[1].buildProgress.passed=v.executionSuite
  v.pendingMilestones=1
  const fail={...w,status:'failed',ok:false,issue:'failure'}
  v.report.workflows=[w,fail]
  v.report.workflow=fail
  assert.equal(details(chat).checks.length,1)
  const pass=structuredClone(w)
  pass.receipts[0].steps[1].target=second.steps[1].target
  v.report.workflows=[w,pass]
  v.report.workflow=pass
  assert.equal(details(chat).checks.length,2)
  v.report.workflows.reverse()
  assert.equal(details(chat).checks.length,0)
  assert.doesNotMatch(checkDescription(w,false,'en'),/hidden|selector|browser|workflow/)
})

for(const he of [false,true])test('milestone review reveals only its own requested wording and observed checks · '+(he?'he':'en'),async t=>{
  const {chat,original}=await pinnedFixture(he)
  const page=await open(t,he,c=>Object.assign(c,chat))
  const card=page.locator('.sdBuildCard')
  const heading=card.locator('summary')
  const inspect=card.locator('.sdStepInspect')
  const body=card.locator('.sdStepDetail')
  assert.equal(await body.count(),0)
  assert.ok(!(await card.textContent()).includes(original[1]))
  await heading.press('Enter')
  assert.equal(await inspect.count(),3)
  await inspect.first().press('Space')
  await body.waitFor()
  assert.equal(await inspect.first().getAttribute('aria-expanded'),'true')
  assert.deepEqual(await body.locator('p').allTextContents(),original.slice(1,3))
  assert.match(await body.innerText(),he?/אומתה תוצאה אחת במסך/:/1 on-screen result confirmed/)
  assert.doesNotMatch(await card.textContent(),/private proof|hidden|internal|prompt|not for chat|fnv1a/)
  for(const width of [320,390,810,1360]){
    await page.setViewportSize({width,height:820})
    await fit(page)
    assert.deepEqual(await card.locator('.sdStepInspect,.sdStepDetail,.sdStepFinding').evaluateAll(nodes=>
      nodes.filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>n.className)),[])
    if(process.env.REVIEW_DIR&&(width===320||width===1360)){
      await card.screenshot({path:process.env.REVIEW_DIR+'/'+(he?'he':'en')+'-'+width+'.png',animations:'disabled'})
    }
  }
  await inspect.nth(1).press('Enter')
  assert.equal(await body.count(),1)
  assert.deepEqual(await body.locator('p').allTextContents(),[original[3]])
  assert.match(await body.innerText(),he?/עדיין לא אומת/:/hasn’t been verified/)
  await page.keyboard.press('Escape')
  assert.equal(await body.count(),0)
  assert.ok(await inspect.nth(1).evaluate(el=>el===document.activeElement))
  await inspect.last().click()
  await heading.press('Enter')
  await body.waitFor({state:'detached'})
  await heading.press('Enter')
  assert.equal(await body.count(),0)
  assert.equal(await page.evaluate(()=>!!window.pending),false)
})

for(const he of [true,false])test('jumping to the latest message cannot cover review or continue · '+(he?'he':'en'),async t=>{
  const {chat}=await pinnedFixture(he)
  const page=await open(t,he,c=>Object.assign(c,chat))
  await page.setViewportSize({width:320,height:520})
  const card=page.locator('.sdBuildCard'),actions=card.locator('.sdBuildActions')
  const review=button(card,he?'סקירת הגרסה':'Review version')
  const resume=button(card,he?'המשך העבודה':'Continue building')
  await card.locator('summary').press('Enter')
  await card.locator('.sdStepInspect').first().press('Enter')
  await card.locator('.sdStepDetail').waitFor()
  const jump=page.locator('.sdLatest')
  await page.locator('.sdScroller').evaluate(node=>{node.scrollTop=0})
  await jump.waitFor()
  // Align the action row with the bottom of the reading area, precisely
  // where a floating control could intercept a tap near either edge.
  await actions.evaluate(el=>{
    const scroller=el.closest('.sdScroller')
    scroller.scrollTop+=el.getBoundingClientRect().bottom-scroller.getBoundingClientRect().bottom+2
  })
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
  await jump.waitFor()
  assert.ok(await actions.evaluate(el=>{
    const circle=document.querySelector('.sdLatest').getBoundingClientRect()
    const buttons=[...el.querySelectorAll('button')]
    return buttons.length===2&&buttons.every(b=>{
      const r=b.getBoundingClientRect()
      return r.bottom<=circle.top&&b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))
    })
  }))
  await review.focus()
  await page.keyboard.press('Tab')
  assert.ok(await resume.evaluate(el=>el===document.activeElement))
  await jump.press('Enter')
  await jump.waitFor({state:'detached'})
  await page.waitForFunction(()=>{
    const el=document.querySelector('.sdScroller')
    return el.scrollHeight-el.scrollTop-el.clientHeight<=1
  })
  assert.equal(await card.locator('.sdStepDetail').count(),1)
  assert.equal(await page.evaluate(()=>!!window.pending),false)
})

test('two pre-file reloads retain the same roadmap and file plan without executing a command',async t=>{
  const p=await open(t,false,c=>{
    c.versions=[];c.messages=[];delete c.selected;delete c.project
  })
  const goal=['Build a command line tool for a library.','- List titles','- Search by tag',
    '- Show new books','- Keep bookmarks'].join('\n')
  const roadmap=fixture(false).messages[1].buildProgress.roadmap
  roadmap.milestones[2].requirements=[3,4]
  const input=p.getByRole('textbox',{name:'Message SOULDEX'})
  const send=async text=>{await input.fill(text);await input.press('Enter')}
  const at=async purpose=>{
    await p.waitForFunction(()=>!!window.pending)
    assert.equal(await p.evaluate(()=>window.pending.purpose),purpose)
  }
  const answer=async value=>p.evaluate(s=>window.answer(s),JSON.stringify(value))
  await send(goal)
  await at('route')
  await answer({action:'project',scope:'structure',goal})
  await at('project_roadmap')
  await answer(roadmap)
  await at('project_blueprint')
  await p.reload()
  await button(p,'Continue building').waitFor()
  await send('מה הסטטוס?')
  await p.getByText(/אומתו 0 מתוך 3 שלבים/).waitFor()
  await button(p,'Continue building').click()
  await at('project_blueprint')
  await answer({summary:'List books',files:[{path:'catalog.py',purpose:'List titles locally'}],
    execution:{kind:'command',command:['python3','catalog.py'],usesModel:false,steps:[]},connections:[]})
  await at('project_file')
  await p.reload()
  await button(p,'Continue building').click()
  await at('project_file')
  assert.ok((await p.evaluate(()=>window.pending.messages)).some(m=>m.content.includes('List titles')))
  assert.equal(await p.getByText(goal.split('\n')[0],{exact:false}).count()>0,true)
})

for(const [he,legacy] of [[false,false],[true,false],[false,true]])test('partial status agrees with a failed recheck · '+(he?'he':legacy?'legacy':'en'),async t=>{
  const {chat}=await pinnedFixture(he)
  Object.assign(chat.versions[0].report.workflow,{status:'failed',issue:'Failed',ok:false,receipts:[],recheck:{wallMs:300}})
  assert.equal(details(chat).checks.length,0)
  if(legacy)delete chat.messages[1].buildProgress.requirementPin
  const page=await statusPage(t,he,false,x=>Object.assign(x,chat))
  const counts=page.locator('.sdStepCount')
  assert.match(await counts.innerText(),he?/0 מתוך 3/:/0 of 3/)
  const resume=button(page,he?'המשך העבודה':'Continue building')
  assert.ok(await resume.isEnabled())
  const draft=page.locator('.sdComposer textarea')
  for(let i=0;i<2;i++){
    if(i){await page.reload();await page.locator('.sdBuildCard').waitFor()}
    await draft.fill(he?'מה הסטטוס?':'Status?')
    await draft.press('Enter')
    await page.locator('.sdResponse').nth(i+1).getByText(he?/מתוך/:/of 3/).waitFor()
    assert.match(await page.locator('.sdResponse').last().innerText(),he?/0 מתוך 3/:/0 of 3/)
    assert.deepEqual(await page.evaluate(()=>window.generations),[])
    assert.ok(await resume.isEnabled())
  }
})

for(const he of [false,true])test('resuming preserves a failed recheck through another pause · '+(he?'he':'en'),async t=>{
  const {chat}=await pinnedFixture(he)
  Object.assign(chat.versions[0].report.workflow,{status:'failed',issue:'Failed',ok:false,receipts:[],recheck:{wallMs:300}})
  const page=await statusPage(t,he,false,x=>Object.assign(x,chat))
  const ask=async()=>{
    const draft=page.locator('.sdComposer textarea')
    await draft.fill(he?'מה הסטטוס?':'Status?')
    await draft.press('Enter')
  }
  const resume=button(page,he?'המשך העבודה':'Continue building')
  await ask()
  await page.locator('.sdResponse').last().getByText(he?/0 מתוך 3/:/0 of 3/).waitFor()
  await resume.click()
  await page.waitForFunction(()=>window.pending?.purpose==='project_blueprint')
  await ask()
  const live=await page.locator('.sdProgress[data-detail=true]').innerText()
  const cards=await page.locator('.sdStepCount').allInnerTexts()
  const active=await page.locator('.sdBuildCard').last().locator('li[aria-current=step] bdi').innerText()
  await button(page,he?'עצירת התשובה':'Stop generating').click()
  await page.locator('.sdProgress').waitFor({state:'detached'})
  await page.reload()
  await resume.waitFor()
  await ask()
  await page.locator('.sdResponse').last().getByText(he?/מתוך/:/of 3/).waitFor()
  const stopped=await page.locator('.sdResponse').last().innerText()
  const restored=await page.locator('.sdStepCount').allInnerTexts()
  await fit(page)
  for(const text of [live,...cards,stopped,...restored])assert.match(text,he?/0 מתוך 3/:/0 of 3/)
  assert.equal(active,chat.messages[1].buildProgress.roadmap.milestones[1].title)
  assert.ok(await resume.isEnabled())
  assert.deepEqual(await page.evaluate(()=>window.generations),[])
})

for(const withStatus of [false,true])test('a different installed model cannot consume a saved resume · '+withStatus,async t=>{
  const page=await statusPage(t,false,false,chat=>{
    chat.model=chat.messages[1].model=chat.versions[0].model='earlier'
  })
  const draft=page.locator('.sdComposer textarea')
  if(withStatus){
    await draft.fill('Status?')
    await draft.press('Enter')
    await page.locator('.sdResponse').last().getByText(/1 of 3/).waitFor()
  }
  assert.equal(await button(page,'Continue building').count(),0)
  const [before]=await page.evaluate(()=>window.localRequest('studio',{op:'list'}))
  await draft.fill('Continue')
  await draft.press('Enter')
  await page.locator('.sdAlert').getByText(/original model/).waitFor()
  const [after]=await page.evaluate(()=>window.localRequest('studio',{op:'list'}))
  const generated=await page.evaluate(()=>window.generations)
  await fit(page)
  assert.deepEqual(generated,[])
  assert.deepEqual(after,before)
  assert.equal(await draft.inputValue(),'Continue')
})

for(const boundary of ['version switch','branch','undo'])test('a typed resume cannot plan a fresh edit across '+boundary,async t=>{
  const page=await statusPage(t,false,false,c=>{
    const build=c.messages[1]
    const current=c.versions[0]
    c.messages.push({id:'q',role:'user',content:'Status?',mode:'auto',inputVersion:current.id},
      {id:'s',role:'assistant',state:'done',model:'local',content:'A partial version was saved. 1 of 3 steps verified.',
        taskStatusOf:build.id,inputTokens:0,outputTokens:0,calls:[]})
    if(boundary==='branch'){
      c.origin=c.id
      c.id='d'.repeat(32)
      return
    }
    const earlier={...current,id:'c'.repeat(32),title:'Earlier draft',created:1}
    current.parent=earlier.id
    c.versions.unshift(earlier)
    c.messages.unshift({id:'earlier-request',role:'user',content:c.messages[0].content},
      {...build,id:'earlier',version:earlier.id,buildProgress:{...build.buildProgress,sourceMessage:'earlier-request'}})
    c.messages[2].inputVersion=earlier.id
  })
  const draft=page.locator('.sdComposer textarea')
  if(boundary==='version switch'){
    await button(page,'Review version').first().click()
    await page.locator('.sdPreview').waitFor()
  }
  if(boundary==='undo'){
    await draft.fill('Undo')
    await draft.press('Enter')
    await page.locator('.sdResponse').last().getByText(/Restored version 1/).waitFor()
  }
  assert.equal(await button(page,'Continue building').count(),0)
  const [before]=await page.evaluate(()=>window.localRequest('studio',{op:'list'}))
  await draft.fill('Resume the project')
  await draft.press('Enter')
  await page.locator('.sdAlert').getByText(boundary==='branch'?/original conversation/:boundary==='undo'?/restored/:/version 2/).waitFor()
  const [after]=await page.evaluate(()=>window.localRequest('studio',{op:'list'}))
  const generated=await page.evaluate(()=>window.generations)
  assert.equal(after.model,'local')
  assert.deepEqual(generated,[])
  assert.deepEqual(after,before)
  assert.equal(await draft.inputValue(),'Resume the project')
  if(boundary==='version switch'){
    await button(page,'Review version').last().click()
    await button(page,'Continue building').waitFor()
    await draft.press('Enter')
    await page.waitForFunction(()=>!!window.pending)
    assert.deepEqual(await page.evaluate(()=>window.generations),[['local','project_blueprint']])
    await page.locator('.sdComposer .sdSend').click()
    await page.locator('.sdProgress').waitFor({state:'detached'})
  }
})

function singleDraft(chat,he,verified=false){
  const version=chat.versions[0],answer=chat.messages[1]
  const execution={kind:'command',usesModel:false,command:['python','routes.py','8','14','17'],steps:[]}
  const files={'total.py':'def total(values):\n    return subtotal(values)\n',
    'routes.py':'from sys import argv\nfrom total import total\nprint(total(map(int, argv[1:])))\n'}
  delete version.pendingMilestones
  delete answer.buildProgress
  chat.title=he?'מסלולי הליכה':'Walking routes'
  chat.messages[0].content=he?'בנה כלי פייתון שמחשב את האורך הכולל של מסלולי ההליכה.':
    'Build a Python CLI project that reports the combined length of the walking routes.'
  Object.assign(version,{model:chat.model,title:chat.title,files,executionPlan:execution,
    hash:createHash('sha256').update(JSON.stringify(Object.entries(files).sort(([a],[b])=>a.localeCompare(b)))).digest('hex'),
    report:{ok:verified,kind:'syntax',syntax:2,tests:0,errors:verified?[]:['NameError']}})
  Object.assign(answer,{content:he?'שמרתי טיוטה. הבדיקות עדיין נכשלות.':'I saved a draft. The workflow still fails.',
    filePlan:{summary:chat.title,files:Object.keys(files).map(path=>({path,purpose:'Calculate the route lengths'})),execution}})
}

for(const he of [false,true])test('a saved single-workflow draft offers Continue and keeps the unsent draft in '+(he?'Hebrew':'English'),async t=>{
  const page=await open(t,he,chat=>singleDraft(chat,he))
  const resume=button(page,he?'המשך העבודה':'Continue building'),editor=page.locator('.sdComposer textarea')
  await resume.waitFor()
  assert.equal(await page.locator('.sdBuildCard').count(),0)
  assert.ok(await resume.isEnabled())
  assert.ok(await resume.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  if(process.env.REVIEW_DIR)await page.screenshot({path:process.env.REVIEW_DIR+'/'+(he?'he':'en')+'-single-continue.png'})
  await editor.fill(he?'מה הסטטוס?':'What is the status?')
  await editor.press('Enter')
  await page.locator('.sdResponse').last().getByText(he?/אין אישור/:/cannot confirm/).waitFor()
  assert.ok(await resume.isEnabled())
  assert.equal(await page.evaluate(()=>!!window.pending),false)
  const draft=he?'שאלה לטיוטה':'An unsent question'
  await editor.fill(draft)
  await resume.press('Enter')
  await page.waitForFunction(()=>window.pending?.purpose==='project_patch')
  const [saved]=await page.evaluate(()=>window.localRequest('studio',{op:'list'}))
  assert.equal(saved.messages.at(-2).content,he?'המשך':'Continue')
  assert.equal(saved.messages.at(-2).inputVersion,saved.selected)
  assert.equal(await editor.inputValue(),draft)
  assert.equal(await resume.count(),0)
  await button(page,he?'עצירת התשובה':'Stop generating').click()
  await page.locator('.sdProgress').waitFor({state:'hidden'})
})

test('a verified single-workflow project does not offer an inappropriate Continue action',async t=>{
  const page=await open(t,false,chat=>singleDraft(chat,false,true))
  assert.equal(await button(page,'Continue building').count(),0)
  assert.equal(await page.locator('.sdBuildCard').count(),0)
})

test('a stopped single-workflow plan can continue before any version was saved',async t=>{
  const page=await open(t,false,chat=>{
    singleDraft(chat,false)
    const answer=chat.messages[1]
    answer.state='stopped'
    answer.plannedFrom=chat.messages[0].id
    answer.content=''
    delete answer.version
    delete chat.selected
    delete chat.project
    chat.versions=[]
  })
  const resume=button(page,'Continue building')
  await resume.waitFor()
  await resume.press('Enter')
  await page.waitForFunction(()=>window.pending?.purpose==='project_file')
  assert.match(await page.evaluate(()=>JSON.stringify(window.pending.messages)),/combined length of the walking routes/)
  await button(page,'Stop generating').click()
  await page.locator('.sdProgress').waitFor({state:'hidden'})
})

let dataHelpers
async function savedDataHelpers(){
  if(!dataHelpers)dataHelpers=(async()=>{
    const bundle=await rolldown({input:'saved-data',platform:'node',plugins:[{
      name:'saved-data',resolveId:id=>id==='saved-data'?'\0saved-data':undefined,
      load:id=>id==='\0saved-data'?
        "export {rememberDataReview} from './src/chat/dataReview.ts'; export {publishReport} from './src/chat/dataReport.ts'; export {continuation} from './src/chat/dataTurn.ts'":undefined
    }]})
    const {output}=await bundle.generate({format:'es'})
    await bundle.close()
    return import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))
  })()
  return dataHelpers
}
async function savedDataFixture(chat,kind,he){
  delete chat.project
  delete chat.selected
  chat.versions=[]
  const ref={id:'c'.repeat(32),version:'d'.repeat(64),name:'metrics.csv',bytes:25,files:1}
  chat.datasets=[ref]
  const q={id:'brief',role:'user',content:'Investigate the amount values with separately measured calculations.'+
    (kind==='report'?' Prepare a PDF report.':''),datasets:[{...ref}],localOnly:true}
  const step={title:'Count rows',sql:'SELECT count(*) FROM t0',columns:['count'],rows:[['2']],limited:false,
    approximate:false,total:'1',sources:['metrics.csv'],counts:[{id:'t0',rows:'2'}],warnings:[],elapsedMs:1}
  const d={...step,version:ref.version,plan:{kind:'investigate',format:kind==='report'?'pdf':'none',group:[],metrics:[]},
    complete:kind!=='analysis',cached:false,matched:'1',citations:[],parameters:[],peakBytes:64,
    verification:{operations:1,identities:1,sourceTables:1},investigation:{steps:[step]}}
  const m={id:'receipt',role:'assistant',state:'stopped',content:'',model:'local',data:d}
  chat.messages=[q,m]
  if(kind==='analysis'){
    d.investigation.stop='The investigation was paused.'
    d.investigation.checkpoint={owner:chat.id,turn:q.id}
  }else if(kind==='review'){
    const {rememberDataReview,continuation}=await savedDataHelpers()
    await rememberDataReview({...chat,messages:[q]},d,q,{locale:he?'he':'en',parts:['Two rows checked.'],
      noticeCount:0,checked:true,extra:false},async receipt=>{m.data=receipt},continuation,[])
    assert.ok(m.data.pendingReview)
  }else{
    const {publishReport}=await savedDataHelpers()
    const signal=AbortSignal.abort()
    await assert.rejects(publishReport(d,{owner:chat.id,turn:q.id,source:q.id,format:'pdf',locale:he?'he':'en',
      title:'Data analysis',body:'Two rows checked.',response:'Two rows checked.',seal:''},q,signal,async()=>{}))
    assert.ok(d.pendingReport)
  }
}
for(const [kind,he] of [['analysis',false],['review',true],['report',false]])test('saved data '+kind+' offers scoped recovery through the conversation',async t=>{
  const page=await open(t,he,chat=>savedDataFixture(chat,kind,he),undefined,true)
  const label=kind==='review'?'המשך בדיקת הממצאים':kind==='report'?'Continue report':'Continue analysis'
  const resume=button(page,label)
  await resume.waitFor()
  const receipt=page.locator('.sdResponse').first()
  assert.match(await receipt.locator('.sdDataPending').innerText(),kind==='review'?/טרם הושלמה/:kind==='report'?/Report pending/:/Checks remain/)
  assert.ok(await receipt.locator('.sdDataResult').isVisible())
  await receipt.locator('.sdDataProof > summary').press('Enter')
  await receipt.locator('[data-evidence=Q1] summary').press('Enter')
  await receipt.locator('[data-evidence=Q1] table').waitFor()
  assert.equal(await receipt.locator('[data-evidence=Q1] td').textContent(),'2')
  const editor=page.locator('.sdComposer textarea')
  await editor.fill('Keep this unsent question')
  await resume.press('Enter')
  await page.locator('.sdQuestion').last().getByText(he?'המשך':'Continue',{exact:true}).waitFor()
  await page.waitForFunction(()=>!!window.dataPending)
  const request=await page.evaluate(()=>window.dataPending)
  assert.deepEqual(request.sources,['c'.repeat(32)])
  assert.deepEqual(request.versions,['d'.repeat(64)])
  assert.equal(request.owner,'a'.repeat(32))
  assert.equal(await editor.inputValue(),'Keep this unsent question')
  assert.equal(await page.locator('.sdDataResume').count(),0)
  assert.ok(await receipt.locator('.sdDataResult,.sdDataPending').evaluateAll(xs=>xs.every(x=>x.scrollWidth<=x.clientWidth+1)))
})

test('saved data recovery stays hidden for changed sources, forks and intervening work',async t=>{
  for(const mutate of [
    c=>c.datasets[0].version='e'.repeat(64),
    c=>c.datasets[0].id='e'.repeat(32),
    c=>c.datasets[0].live=true,
    c=>c.origin='e'.repeat(32),
    c=>c.messages.at(-1).data.investigation.checkpoint.owner='e'.repeat(32),
    c=>c.messages.push({id:'other',role:'user',content:'A different question',datasets:c.datasets},
      {id:'other-answer',role:'assistant',content:'Other answer',state:'done'}),
    c=>c.messages.at(-1).data.investigation.offset=1
  ]){
    const page=await open(t,false,async c=>{await savedDataFixture(c,'analysis',false);mutate(c)},undefined,true)
    assert.equal(await page.locator('.sdDataResume').count(),0,String(mutate))
    assert.equal(await page.evaluate(()=>!!window.dataPending),false)
    await page.close()
  }
})

test('saved data recovery follows the latest contiguous checkpoint after an empty retry',async t=>{
  const page=await open(t,false,async c=>{
    await savedDataFixture(c,'analysis',false)
    const prior=structuredClone(c.messages[1].data)
    prior.investigation.offset=1
    prior.investigation.checkpoint.turn='second'
    c.messages.push({id:'second',role:'user',content:'Continue',datasets:c.datasets,localOnly:true},
      {id:'second-receipt',role:'assistant',content:'',state:'stopped',data:prior},
      {id:'third',role:'user',content:'Resume the investigation',datasets:c.datasets,localOnly:true},
      {id:'empty-retry',role:'assistant',content:'',state:'error'})
  },undefined,true)
  assert.equal(await page.locator('.sdDataResume').count(),1)
  const resume=page.locator('.sdResponse').nth(1).getByRole('button',{name:'Continue analysis',exact:true})
  await resume.press('Enter')
  await page.waitForFunction(()=>!!window.dataPending)
  assert.deepEqual(await page.evaluate(()=>window.dataPending.versions),['d'.repeat(64)])
  assert.equal(await page.locator('.sdDataResume').count(),0)
})

function pausedResearch(c){
  delete c.selected
  delete c.project
  c.versions=[]
  const brief={id:'public-brief',role:'user',mode:'auto',content:'Research sea level observations and prepare a PDF report.'}
  const plan=authoredResearch([brief])
  assert.equal(plan.kind,'search')
  c.messages=[brief,{id:'paused-research',role:'assistant',state:'stopped',model:c.model,content:'',
    objective:{request:brief.id,owner:c.id,steps:['research','writing'],completed:[],failed:[],format:'pdf',phase:'executing',
      strategy:'standard',observations:0,contacts:0,nonlinear:0,researchRequest:plan}},
    {id:'progress',role:'user',mode:'auto',content:'Status?'},
    {id:'status',role:'assistant',state:'done',model:c.model,content:'Work is paused. 0 of 2 actions verified.',
      taskStatusOf:'paused-research',calls:[],inputTokens:0,outputTokens:0}]
  return [plan.query,plan.retry].filter(Boolean).join(' · ')
}

test('the restored compound task requests a fresh public lookup before any network call and can remain paused',async t=>{
  let reviewText=''
  const page=await open(t,true,c=>{reviewText=pausedResearch(c)},undefined,true)
  const action=button(page,'המשך המשימה')
  await action.waitFor()
  assert.equal(await page.locator('.sdResponse').nth(0).locator('.sdWebResume').count(),1)
  assert.equal(await page.locator('.sdResponse').nth(1).locator('.sdWebResume').count(),0)
  assert.ok(await action.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await action.click()
  const grant=page.locator('.sdAccessCard')
  await grant.waitFor()
  assert.equal(await grant.locator('pre').innerText(),reviewText)
  assert.equal(await page.evaluate(()=>!!window.pending),false)
  await button(grant,'להישאר ללא גלישה').click()
  await page.getByText(/המשימה נשארה מושהית/).waitFor()
  await action.waitFor()
  await page.reload()
  await action.waitFor()
  assert.equal(await grant.count(),0)
})

test('a changed compound scope never offers the saved-task action',async t=>{
  for(const change of [c=>c.origin='other',c=>c.messages[1].objective.researchRequest.query='unexpected',
    c=>c.messages[1].model='other',c=>c.messages[3].taskStatusOf='other']){
    const page=await open(t,false,c=>{pausedResearch(c);change(c)},undefined,true)
    assert.equal(await button(page,'Continue task').count(),0)
    await page.close()
  }
})
