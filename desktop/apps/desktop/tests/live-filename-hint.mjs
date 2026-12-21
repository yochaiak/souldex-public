// Ignored native tests provide a disposable task store. Combined choices start
// with no project history. stdout carries IPC frames only.
import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {createInterface} from 'node:readline'
import {chromium} from 'playwright'

const replies=createInterface({input:process.stdin})
const waiting=[]
replies.on('line',line=>waiting.shift()(JSON.parse(line)))
const browser=await chromium.launch(process.env.CHROMIUM_BIN
  ? {executablePath:process.env.CHROMIUM_BIN,headless:true} : {channel:'chrome',headless:true})
const page=await browser.newPage({viewport:{width:1440,height:960},serviceWorkers:'block'})
page.setDefaultTimeout(12500)
const revise=process.argv[2]==='revise'
const combined=revise||process.argv[2]==='combined'
const list=combined||process.argv[2]==='list'
const transfer=list||process.argv[2]==='transfer'
const project=list?'Labels':'Filenames'
const title=list?'Prepare a list of tags':'Prepare document titles'
const opHint=combined?'list_choices':list?'list_hint':'filename_hint'
const module=list?'tags.ts':'titles.ts'
const primary=list?'tags.test.ts':'choices.test.ts'
const errors=[],actions=[]
const button=(root,name)=>root.getByRole('button',{name,exact:true})
const modal=page.getByRole('dialog')
let requested=false,editing=false,creating=false,approving=false,draft,review
let allowRevisionRead=false
page.on('pageerror',e=>errors.push(e.message))

async function capture(name){
  if(!process.env.DESKTOP_SCREENSHOTS)return
  const dir='.test-output'
  await mkdir(dir,{recursive:true,mode:0o700})
  const prefix=revise?'revise-list-guest-':combined?'mixed-list-guest-':list?'list-transfer-guest-':transfer?'filename-transfer-guest-':'filename-hint-guest-'
  await page.screenshot({path:dir+'/'+prefix+name+'.png',animations:'disabled'})
}

async function reviseResult(previous){
  creating=approving=false
  const prefix=['snapshot',opHint,'create','run','snapshot']
  await page.getByRole('tab',{name:'Evidence',exact:true}).click()
  await button(page,'Reuse files').click()
  const change=button(modal,'Change list result')
  await change.waitFor()
  assert.deepEqual(actions,prefix)
  allowRevisionRead=true
  await change.click()
  const panel=modal.locator('.listRevision')
  const next=panel.locator('input[type=radio][value="11"]')
  await next.waitFor({state:'attached'})
  assert.equal(await panel.locator('#revisionSaved').textContent(),
    'distinctTags([""," A ","B","b","é","e\\u0301"]) → ["A","B","é"]')
  const values=await panel.locator('input[type=radio]').evaluateAll(rows=>rows.map(r=>Number(r.value)))
  assert.deepEqual(values.sort((a,b)=>a-b),[8,9,10,11,12,13,14])
  assert.equal(await panel.locator('input:checked').count(),0)
  assert.equal(await panel.locator('.examplePreview').count(),0)
  assert.deepEqual(actions,[...prefix,'revise_list'])
  await panel.evaluate(el=>el.scrollIntoView({block:'center'}))
  await capture('prior-en')
  await next.check()
  const line='assert.deepEqual(distinctTags([""," A ","B","b","é","e\\u0301"]), ["A","B","é","e\\u0301"])'
  assert.equal(await panel.locator('.examplePreview code').textContent(),line)
  assert.equal(await modal.locator('mark').innerText(),line)
  const apply=button(modal,'Use in new draft')
  assert.ok(await apply.isEnabled())
  assert.deepEqual(actions,[...prefix,'revise_list'])
  await panel.evaluate(el=>el.scrollIntoView({block:'center'}))
  await capture('changed-en')
  allowRevisionRead=true
  await apply.click()
  await modal.waitFor({state:'hidden'})
  await checkRevision([...prefix,'revise_list','revise_list'],previous)
}

async function checkRevision(reads,previous){
  assert.deepEqual(actions,reads)
  assert.equal(await page.locator('.composer textarea').inputValue(),title)
  await button(page,'No model').waitFor()
  creating=true
  await button(page,'Create task').click()
  await button(page,'Review permissions').click()
  assert.equal(draft.state,'draft')
  if(previous){
    assert.notEqual(draft.id,previous.id)
    assert.notEqual(draft.base,previous.base)
    assert.deepEqual(draft.revision,{id:previous.id,digest:previous.base,state:'review',attempt:1})
  }else assert.equal(draft.revision.state,'failed')
  assert.equal(draft.attempt,0)
  assert.equal(draft.no_model,true)
  assert.deepEqual(draft.checks,[])
  const permission=await modal.innerText()
  for(const part of [module,primary,draft.base,'No model will run'])assert.ok(permission.includes(part),part)
  assert.deepEqual(actions,[...reads,'create'])
  approving=true
  await button(modal,'Approve and run').click()
  await button(page,'Review changes').waitFor({timeout:60000})
  assert.equal(review.id,draft.id)
  assert.equal(review.base,draft.base)
  assert.equal(review.state,'review')
  assert.deepEqual(review.revision,draft.revision)
  assert.equal(review.usage.input,0)
  assert.equal(review.usage.output,0)
  assert.equal(review.model_calls,undefined)
  assert.deepEqual(review.checks.map(c=>[c.stage,c.passed]),[['baseline',false],['candidate',true]])
  const diff=page.locator('#pane .diff')
  assert.equal(await diff.locator('summary bdi').textContent(),module)
  const additions=await diff.locator('.add').allTextContents()
  if(list){
    assert.ok(additions.some(s=>s.includes('.toLowerCase()')))
    if(previous)assert.ok(!additions.some(s=>s.includes('.normalize(')))
    else assert.ok(additions.some(s=>s.includes(".normalize('NFC')")))
  }else{
    for(const part of ['lastIndexOf','replaceAll',"'_'"])assert.ok(additions.some(s=>s.includes(part)),part)
  }
  await diff.evaluate(el=>el.scrollIntoView({block:'center'}))
  await capture(previous?'review-en':'en')
  assert.deepEqual(actions,[...reads,'create','run'])
}

try{
  await page.route('**/*',route=>{
    const u=new URL(route.request().url())
    if(u.origin!=='http://localhost'||!/^\/(?:assets\/[\w.-]+\.(?:js|css))?$/.test(u.pathname)){
      errors.push('Unexpected resource')
      return route.abort()
    }
    return route.fulfill({path:'dist'+(u.pathname==='/'?'/index.html':u.pathname)})
  })
  await page.exposeFunction('dispatchNative',async(method,args)=>{
    if(method==='editor_guard'||method==='composer_guard'){
      assert.equal(typeof args.dirty,'boolean')
      if(!editing)assert.equal(args.dirty,false)
      return
    }
    assert.equal(method,'request')
    const op=args.message.op
    if(combined)assert.equal(args.workspace,'local')
    if(op===opHint)assert.ok(requested,'Automatic hint lookup')
    if(op==='revise_list'){
      assert.ok(revise&&allowRevisionRead,'Automatic revision lookup')
      allowRevisionRead=false
    }
    if(op==='create')assert.ok(creating,'Created without explicit action')
    if(op==='run')assert.ok(approving,'Ran before approval')
    if(!['list','projects','composer_info'].includes(op))actions.push(op)
    const result=await new Promise(resolve=>{
      waiting.push(resolve)
      process.stdout.write(JSON.stringify(args)+'\n')
    })
    if(op==='create')draft=result.tasks[0]
    if(op==='run')review=result.tasks[0]
    return result
  })
  await page.addInitScript(()=>{
    window.isTauri=true
    window.__TAURI_INTERNALS__={invoke:(name,args)=>window.dispatchNative(name,args)}
  })
  await page.goto('http://localhost/')
  if(!combined){
    await button(page,'Switch project').click()
    await button(modal,project).click()
    await modal.waitFor({state:'hidden'})
    await page.locator('.wideNav .workspaceName').getByText(project,{exact:true}).waitFor()
  }
  const issue=page.locator('#pane .exampleQuestion')
  if(!await issue.isVisible()){
    await page.locator('.wideNav button').filter({hasText:title}).click()
  }
  await issue.waitFor()
  if(list){
    assert.deepEqual(await issue.locator('code').allTextContents(),
      ['distinctTags([""])','distinctTags([" A "])','distinctTags(["é","e\\u0301"])'])
  }else assert.equal(await issue.locator('code').innerText(),'titleFor("Report_Q2.pdf")')
  assert.deepEqual(actions,[])
  await button(issue,list?'Add examples':'Add an example').click()
  const check=button(modal,combined?'Compare combined results':'Check project examples')
  await check.waitFor()
  const radios=modal.getByRole('radio')
  const apply=button(modal,'Use in new draft')
  assert.equal(await radios.count(),list?6:2)
  assert.equal(await modal.locator('input:checked').count(),0)
  assert.ok(await apply.isDisabled())
  assert.deepEqual(actions,['snapshot'])
  requested=true
  await check.click()
  const panel=modal.locator(combined?'.combinedChoices':'.projectExamples')
  if(!combined)await panel.getByText('Earlier example',{exact:true}).waitFor()
  if(combined){
    await panel.locator('input[type=radio][value="15"]').waitFor({state:'attached'})
    assert.equal(await panel.locator('#combinedInput').textContent(),'distinctTags([""," A ","B","b","é","e\\u0301"])')
    assert.equal(await panel.locator('label:has(input[value="15"]) code').textContent(),'["A","B","é"]')
    const codes=await panel.locator('input[type=radio]').evaluateAll(rows=>rows.map(r=>Number(r.value)))
    assert.deepEqual(codes.sort((a,b)=>a-b),[8,9,10,11,12,13,14,15])
    assert.equal(await modal.locator('.projectExamples').count(),0)
  }else if(list){
    const rule=panel.locator('.projectRule')
    assert.equal(await rule.locator('code').textContent(),'uniqueLabels')
    assert.deepEqual(await rule.locator('ul li').allTextContents(),
      ['Empty labels Skip the empty label','Spaces Trim the spaces','Unicode Keep only the first form'])
    assert.equal(await rule.locator('dd').first().textContent(),'7')
    assert.equal(await rule.locator('[data-match]').count(),0)
  }else{
    const illustration=await panel.locator('code').allTextContents()
    assert.ok(illustration.some(s=>s.includes('documentName("Report_Q2.pdf")')))
    assert.ok((await panel.innerText()).includes('"Report Q2"'))
  }
  assert.deepEqual(actions,['snapshot',opHint])
  assert.equal(await modal.locator('input:checked').count(),0)
  assert.equal(await modal.locator('.examplePreview').count(),0)
  assert.ok(await apply.isDisabled())
  if(!combined)assert.equal(await panel.locator('input').count(),0)
  await panel.evaluate(el=>el.scrollIntoView({block:'center'}))
  if(list)await capture(combined?'options-en':'hint-en')
  if(!transfer){
    await capture('en')
    await page.keyboard.press('Escape')
    await modal.waitFor({state:'hidden'})
    assert.deepEqual(actions,['snapshot',opHint])
  }else{
    editing=true
    if(combined){
      await panel.locator('input[type=radio][value="15"]').check()
      assert.equal(await panel.locator('input:checked').count(),1)
    }else if(list){
      for(const [i,name] of ['Skip the empty label','Trim the spaces','Keep only the first form'].entries()){
        await modal.getByRole('radio',{name,exact:true}).check()
        assert.equal(await modal.locator('input[type=radio]:checked').count(),i+1)
        assert.equal(await apply.isDisabled(),i!==2)
        assert.equal(await panel.locator('[data-match=true]').count(),1)
      }
    }else await modal.locator('input[type=radio][value="Report Q2"]').check()
    const line=combined?'assert.deepEqual(distinctTags([""," A ","B","b","é","e\\u0301"]), ["A","B","é"])':list?[
      'assert.deepEqual(distinctTags([""]), [])',
      'assert.deepEqual(distinctTags([" A "]), ["A"])',
      'assert.deepEqual(distinctTags(["é","e\\u0301"]), ["é"])',
    ].join('\n'):'assert.equal(titleFor("Report_Q2.pdf"), "Report Q2")'
    assert.equal(await modal.locator('.examplePreview code').textContent(),line)
    assert.equal(await modal.locator('mark').innerText(),line)
    assert.ok(await apply.isEnabled())
    if(combined){
      await modal.locator('.examplePreview').evaluate(el=>el.scrollIntoView({block:'center'}))
      await capture('selection-en')
    }
    await apply.click()
    await modal.waitFor({state:'hidden'})
    await checkRevision(['snapshot',opHint])
    if(revise)await reviseResult(review)
  }
  assert.deepEqual(errors,[])
}catch(error){
  await capture('error')
  throw error
}finally{
  replies.close()
  process.stdin.unref()
  await browser.close()
}
