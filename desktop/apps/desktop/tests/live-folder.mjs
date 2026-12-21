// Called by the Rust browser_to_guest_dispatch integration test. Standard
// output is reserved for the test IPC stream. No web server is involved.
import assert from 'node:assert/strict'
import {mkdir,readFile} from 'node:fs/promises'
import {createInterface} from 'node:readline'
import {chromium} from 'playwright'

const incoming=createInterface({input:process.stdin})
const waiting=[]
incoming.on('line',line=>waiting.shift()(JSON.parse(line)))
const browser=await chromium.launch(process.env.CHROMIUM_BIN
  ? {executablePath:process.env.CHROMIUM_BIN,headless:true} : {channel:'chrome',headless:true})
const paths=['src/rates/total.ts','tests/quote.test.ts','tests/guard/retained.test.ts','src/policy/base.ts']
const page=await browser.newPage({viewport:{width:1520,height:1060},serviceWorkers:'block'})
const errors=[],actions=[]
const reject=process.argv[2]==='reject'
const sparseConflict=process.argv[2]==='sparse-conflict'
const conflict=sparseConflict||process.argv[2]==='conflict'
const inline=process.argv[2]==='inline'
const sameTest=inline||process.argv[2]==='same-test'
const helper=process.argv[2]==='helper'
const postage=process.argv[2]==='postage'
const restrictedCopy=process.argv[2]==='labels-copy'
const labels=restrictedCopy||process.argv[2]==='labels'
const bounds=process.argv[2]==='bounds'
const filenames=process.argv[2]==='filenames'
const filenameQuestion=process.argv[2]==='filename-question'
const labelBatch=process.argv[2]==='text-batch'
const labelQuestion=labelBatch||process.argv[2]==='text-question'
const numericBatch=process.argv[2]==='numeric-batch'
const batch=labelBatch||numericBatch
const clarification=postage||labelQuestion||numericBatch||filenameQuestion
const guards=[],composerGuards=[],draftOps=[]
let draft,review,savedDraft
const reference=({id,base,attempt,state})=>({id,digest:base,attempt,state})
page.on('pageerror',e=>errors.push(e.message))
page.setDefaultTimeout(12500)

async function capture(name){
  if(!process.env.DESKTOP_SCREENSHOTS)return
  await mkdir('.test-output',{recursive:true})
  const prefix=filenames?'filenames-guest-':inline?'inline-guest-':sameTest?'same-test-guest-':bounds?'bounds-guest-':restrictedCopy?'copy-guest-':helper?'helper-guest-':numericBatch?'numeric-batch-':labelBatch?'list-batch-':labelQuestion?'list-question-':labels?'labels-guest-':postage?'postage-':'dispatch-'
  const group=filenameQuestion?'filename-question-':sparseConflict?'sparse-conflict-':prefix+(conflict?'conflict-':reject?'reject-':'')
  await page.screenshot({path:'.test-output/'+group+name+'.png',animations:'disabled'})
}
async function repairSample(button,modal,pick){
  const sample=filenames?'filenames':bounds?'bounds':'labels'
  if(filenames)await button('Load the filenames example').waitFor()
  if(bounds)await button('Load the percentage example').waitFor()
  await button('Interface language').click()
  await button(filenames?'טעינת דוגמת שמות הקבצים':bounds?'טעינת דוגמת האחוזים':'טעינת דוגמת התוויות').click()
  await button('ללא מודל').waitFor()
  if(restrictedCopy){
    await button('ללא מודל').click()
    await pick('מודל מקומי').click()
  }
  const goal=await page.locator('.composer textarea').inputValue()
  assert.match(goal,filenames?/שם הקובץ.*Windows.*קווים תחתונים/:bounds?/אחוזים.*0.*100.*שני הגבולות.*ללא שינוי/:/תוויות ריקות.*הכתיב הראשון/)
  assert.deepEqual(actions,[])
  await button('יצירת משימה').click()
  await button('סקירת הרשאות').click()
  if(restrictedCopy){
    const original=draft
    assert.equal(original.no_model,undefined)
    assert.equal(original.attempt,0)
    const copy=pick('יצירת טיוטה ללא מודל')
    await copy.waitFor()
    await capture('permission-he')
    await copy.click()
    await modal.waitFor({state:'hidden'})
    await page.locator('.taskMode strong').getByText('ללא מודל',{exact:true}).waitFor()
    assert.notEqual(draft.id,original.id)
    assert.notEqual(draft.base,original.base)
    await button('סקירת הרשאות').click()
    assert.equal(await copy.count(),0)
  }
  assert.equal(draft.title,goal)
  assert.equal(draft.state,'draft')
  assert.equal(draft.attempt,0)
  assert.equal(draft.no_model,true)
  const permission=await modal.innerText()
  for(const value of [sample+'.ts',sample+'.test.ts',draft.base,'לא יופעל מודל'])assert.ok(permission.includes(value),value)
  assert.deepEqual(actions,restrictedCopy?['create','rules_copy']:['create'])
  if(bounds||filenames)await capture('permission-he')
  await pick('אישור והרצה').click()
  await button('סקירת השינויים').waitFor({timeout:60000})
  assert.equal(review.id,draft.id)
  assert.equal(review.base,draft.base)
  assert.equal(review.attempt,1)
  assert.equal(review.state,'review')
  assert.equal(review.no_model,true)
  assert.equal(review.export_path,null)
  assert.equal(review.usage.input,0)
  assert.equal(review.usage.output,0)
  assert.equal(review.model_calls,undefined)
  assert.match(review.artifact,/^[0-9a-f]{64}$/)
  assert.deepEqual(review.checks.map(c=>[c.stage,c.passed]),[['baseline',false],['candidate',true]])
  const checks=page.locator('#pane .checkRows .row strong')
  assert.deepEqual(await checks.allTextContents(),['נכשלה','עברה'])
  const diff=page.locator('#pane .diff')
  const additions=await diff.locator('.add').allTextContents()
  if(filenames){
    assert.equal(await diff.locator('summary bdi').textContent(),'filenames.ts')
    for(const part of ['.trim()', 'lastIndexOf', "'_'"])assert.ok(additions.some(line=>line.includes(part)),part)
  }else if(bounds){
    assert.equal(await diff.locator('summary bdi').textContent(),'bounds.ts')
    assert.deepEqual(await diff.locator('.del').allTextContents(),['-  return Math.max(0, Math.min(99, n))\n'])
    assert.deepEqual(additions,['+  return Math.max(0, Math.min(100, n))\n'])
  }else for(const part of [".normalize('NFC')",'.toLowerCase()'])assert.ok(additions.some(line=>line.includes(part)),part)
  await diff.evaluate(el=>el.scrollIntoView({block:'center'}))
  await capture('diff-he')
  await page.reload()
  await diff.waitFor()
  assert.deepEqual(await diff.locator('.add').allTextContents(),additions)
  await page.getByRole('tab',{name:'ראיות',exact:true}).click()
  await page.locator('.evidence .identity').getByText(review.artifact,{exact:true}).waitFor()
  assert.deepEqual(await checks.allTextContents(),['נכשלה','עברה'])
  assert.equal(await page.locator('.modelCalls').count(),0)
  await capture('evidence-he')
  assert.deepEqual(actions,restrictedCopy?['create','rules_copy','run']:['create','run'])
}
async function clarify(button,modal,pick){
  const goal=filenameQuestion?'להציג את שם הקובץ ללא התיקיות וללא הסיומת האחרונה':
    labelQuestion?'להסיר שמות כפולים ולשמור על הכתיב הראשון':
    numericBatch?'לחשב דמי משלוח לחבילות, למכתבים ולגלילים בנפרד':'לחשב דמי משלוח לחבילות ולמכתבים בנפרד'
  await button('Attached input').click()
  const input=modal.locator('input[type=file]')
  if(filenameQuestion){
    await input.nth(0).setInputFiles('../../examples/repair/filenames/filenames.ts')
    await modal.getByText('filenames.ts',{exact:true}).waitFor()
    await input.nth(1).setInputFiles('../../examples/repair/filenames/choices.test.ts')
  }else if(labelQuestion){
    const path='../../examples/repair/labels/labels'
    await input.nth(0).setInputFiles(path+'.ts')
    await modal.getByText('labels.ts',{exact:true}).waitFor()
    if(labelBatch)await input.nth(1).setInputFiles('../../examples/repair/labels/choices.test.ts')
    else{
      const body=(await readFile(path+'.test.ts','utf8')).split('\n').filter((_,i)=>i<5||i>=8).join('\n')
      await input.nth(1).setInputFiles({name:'labels.test.ts',mimeType:'text/plain',buffer:Buffer.from(body)})
    }
  }else{
    const name=numericBatch?'tariff':'postage'
    const path='../../examples/repair/'+name+'/'+name
    await input.nth(0).setInputFiles(path+'.ts')
    await modal.getByText(name+'.ts',{exact:true}).waitFor()
    await input.nth(1).setInputFiles(path+'.test.ts')
  }
  await pick('Attach files').click()
  await button('Local model').click()
  await pick('No model').click()
  await button('Interface language').click()
  await page.locator('.composer textarea').fill(goal)
  const approve=async()=>{
    await button('יצירת משימה').click()
    await button('סקירת הרשאות').click()
    assert.equal(draft.state,'draft')
    assert.equal(draft.attempt,0)
    assert.equal(draft.no_model,true)
    assert.ok((await modal.innerText()).includes(draft.base))
    if(batch||filenameQuestion){
      assert.ok((await modal.innerText()).includes(numericBatch?'tariff.test.ts':'choices.test.ts'))
      assert.deepEqual(actions,review?['create','run','snapshot','create']:['create'])
    }
    if(filenameQuestion){
      const permission=await modal.innerText()
      for(const part of ['filenames.ts','לא יופעל מודל'])assert.ok(permission.includes(part),part)
      assert.equal(draft.title,goal)
      assert.deepEqual(draft.checks,[])
      assert.equal(draft.question,undefined)
      if(review){
        assert.notEqual(draft.id,review.id)
        assert.notEqual(draft.base,review.base)
        assert.deepEqual(draft.revision,reference(review))
        await capture('reapproval-he')
      }
    }
    await pick('אישור והרצה').click()
  }
  await approve()
  const issue=page.locator('#pane .exampleQuestion')
  await issue.waitFor({timeout:60000})
  const first=review
  assert.equal(first.id,draft.id)
  if(filenameQuestion){
    assert.deepEqual(first.question,{kind:'filename',function:'documentName',callee:'documentName',
      assertion:'assert.equal',primary_line:4,examples:6,rules:2,probe:'Report_Q2.pdf',answers:['Report Q2','Report_Q2']})
    assert.equal(first.state,'failed')
    assert.equal(first.no_model,true)
    assert.equal(first.attempt,1)
    assert.equal(first.patch,'')
    assert.equal(first.artifact,'')
    assert.equal(first.model_calls,undefined)
    assert.equal(first.usage.input,0)
    assert.equal(first.usage.output,0)
    assert.deepEqual(first.checks.map(c=>[c.stage,c.passed]),[['baseline',false]])
    assert.ok((await issue.innerText()).includes('Report_Q2.pdf'))
  }else if(numericBatch){
    assert.deepEqual(first.question,{function:'tariff',callee:'quote',parameters:['boxes','letters','tubes'],
      assertion:'assert.equal',rank:1,unknowns:3,examples:4,primary_line:5,args:[1,0,0],more:[[0,1,0]]})
    assert.deepEqual(await issue.locator('code').allTextContents(),['quote(1, 0, 0)','quote(0, 1, 0)'])
  }else if(labelBatch){
    assert.deepEqual(first.question,{kind:'text_set',probe:'empty',extra:['trim','nfc'],rules:8,examples:3,
      function:'uniqueLabels',callee:'uniqueLabels',assertion:'assert.deepEqual',primary_line:4})
    assert.deepEqual(await issue.locator('code').allTextContents(),
      ['uniqueLabels([""])','uniqueLabels([" A "])','uniqueLabels(["é","e\\u0301"])'])
  }else if(labelQuestion){
    assert.deepEqual(first.question,{kind:'text_set',probe:'nfc',rules:2,examples:4,
      function:'uniqueLabels',callee:'uniqueLabels',assertion:'assert.deepEqual',primary_line:4})
    assert.equal(await issue.locator('code').innerText(),'uniqueLabels(["é","e\\u0301"])')
  }else{
    assert.equal(first.question.callee,'price')
    assert.equal(first.question.primary_line,5)
    assert.equal(await issue.locator('code').innerText(),'price(1, 0)')
  }
  await issue.evaluate(el=>el.scrollIntoView({block:'center'}))
  await capture(filenameQuestion?'guidance-he':'question-he')
  await page.reload()
  await issue.waitFor()
  if(filenameQuestion){
    assert.ok((await issue.innerText()).includes('Report_Q2.pdf'))
    assert.equal(await page.locator('#pane .diff').count(),0)
    await button('הוספת דוגמה').waitFor()
    assert.deepEqual(actions,['create','run'])
  }
  await button('שפת הממשק').click()
  await page.getByRole('tab',{name:'Evidence',exact:true}).click()
  await issue.waitFor()
  if(batch)await button('Add examples').waitFor()
  await capture('evidence-en')
  await button('Interface language').click()
  await button(batch?'הוספת דוגמאות':'הוספת דוגמה').click()
  const answer=modal.getByRole('textbox',{name:'תוצאה צפויה',exact:true})
  const apply=pick('העברה לטיוטה חדשה')
  if(postage)assert.equal(await answer.inputValue(),'')
  assert.ok(await apply.isDisabled())
  if(filenameQuestion){
    const radios=modal.locator('input[type=radio]')
    assert.equal(await radios.count(),2)
    assert.equal(await modal.locator('input[type=radio]:checked').count(),0)
    assert.equal(await modal.locator('input[type=radio][value="Report_Q2"]').count(),1)
    await capture('choices-he')
    await modal.locator('input[type=radio][value="Report Q2"]').check()
    assert.ok(await apply.isEnabled())
  }else if(numericBatch){
    const fields=modal.locator('.exampleAnswer').getByRole('textbox',{name:/^תוצאה צפויה [12]$/})
    assert.equal(await fields.count(),2)
    assert.equal(await fields.nth(0).inputValue(),'')
    assert.equal(await fields.nth(1).inputValue(),'')
    await fields.nth(0).fill('10')
    assert.ok(await apply.isDisabled())
    assert.equal(await fields.nth(1).inputValue(),'')
    await capture('partial-he')
    await fields.nth(1).fill('3')
    assert.ok(await apply.isEnabled())
  }else if(labelQuestion){
    const choices=modal.getByRole('radio')
    assert.equal(await choices.count(),labelBatch?6:2)
    assert.equal(await modal.locator('input:checked').count(),0)
    if(labelBatch){
      await capture('choices-he')
      for(const index of [1,3,5]){
        await choices.nth(index).check()
        assert.equal(await modal.locator('input[type=radio]:checked').count(),(index+1)/2)
        assert.equal(await apply.isDisabled(),index!==5)
      }
    }else await choices.nth(1).check()
  }else await answer.fill('10')
  const nfc='assert.deepEqual(uniqueLabels(["é","e\\u0301"]), ["é"])'
  const added=filenameQuestion?'assert.equal(documentName("Report_Q2.pdf"), "Report Q2")':numericBatch?[
    'assert.equal(quote(1, 0, 0), 10)',
    'assert.equal(quote(0, 1, 0), 3)',
  ].join('\n'):labelBatch?[
    'assert.deepEqual(uniqueLabels([""]), [])',
    'assert.deepEqual(uniqueLabels([" A "]), ["A"])',
    nfc,
  ].join('\n'):labelQuestion?nfc:'assert.equal(price(1, 0), 10)'
  assert.equal(await modal.locator('.examplePreview code').innerText(),added)
  assert.equal(await modal.locator('mark').innerText(),added)
  await capture('answer-he')
  assert.deepEqual(actions,['create','run','snapshot'])
  await apply.click()
  assert.equal(await page.locator('.composer textarea').inputValue(),goal)
  assert.deepEqual(actions,['create','run','snapshot'])
  await approve()
  assert.notEqual(first.base,draft.base)
  assert.notEqual(first.id,draft.id)
  const hasText=filenameQuestion?'lastIndexOf':labelQuestion?".normalize('NFC').toLowerCase()":
    numericBatch?'boxes * 10 + letters * 3 + tubes * 7':'boxes * 10 + letters * 3'
  const matches=page.locator('.diff .add').filter({hasText})
  const change=filenameQuestion?matches.first():matches
  await change.waitFor({timeout:60000})
  assert.equal(review.id,draft.id)
  assert.equal(review.state,'review')
  assert.deepEqual(review.checks.map(x=>x.passed),[false,true])
  assert.ok(guards.includes(true)&&guards.at(-1)===false)
  if(filenameQuestion){
    assert.equal(review.base,draft.base)
    assert.deepEqual(review.revision,reference(first))
    assert.equal(review.no_model,true)
    assert.equal(review.attempt,1)
    assert.equal(review.question,undefined)
    assert.equal(review.model_calls,undefined)
    assert.equal(review.usage.input,0)
    assert.equal(review.usage.output,0)
    assert.match(review.artifact,/^[0-9a-f]{64}$/)
    assert.deepEqual(review.checks.map(c=>c.stage),['baseline','candidate'])
    const diff=page.locator('#pane .diff')
    assert.equal(await diff.locator('summary bdi').textContent(),'filenames.ts')
    const addedLines=await diff.locator('.add').allTextContents()
    for(const part of ['lastIndexOf','replaceAll',"'_'"])assert.ok(addedLines.some(line=>line.includes(part)),part)
    await diff.evaluate(el=>el.scrollIntoView({block:'center'}))
  }
  await capture('repair-he')
  await page.reload()
  await change.waitFor()
  if(filenameQuestion){
    assert.ok((await page.locator('#pane .diff').innerText()).includes('replaceAll'))
    await page.getByRole('tab',{name:'ראיות',exact:true}).click()
    await page.locator('.evidence .identity').getByText(review.artifact,{exact:true}).waitFor()
    assert.deepEqual(await page.locator('#pane .checkRows .row strong').allTextContents(),['נכשלה','עברה'])
    assert.equal(await page.locator('.modelCalls').count(),0)
    await capture('evidence-he')
  }
  assert.deepEqual(actions,['create','run','snapshot','create','run'])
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
    if(method==='composer_guard'){
      assert.deepEqual(Object.keys(args),['dirty'])
      assert.equal(typeof args.dirty,'boolean')
      composerGuards.push(args.dirty)
      return
    }
    if(method==='editor_guard'){
      assert.equal(typeof args.dirty,'boolean')
      guards.push(args.dirty)
      if(!clarification&&!conflict&&!helper&&!sameTest)assert.equal(args.dirty,false)
      return
    }
    const op=args?.message?.op
    if(op==='create')assert.deepEqual(args.message.revision,review&&reference(review))
    if((batch||filenames||filenameQuestion||bounds||sameTest||sparseConflict)&&op==='run'){
      assert.equal(args.message.id,draft.id)
      assert.equal(args.message.digest,draft.base)
      if(filenames||filenameQuestion||bounds||sameTest||sparseConflict)assert.equal(args.message.attempt,0)
    }
    // Mount and opening the dialog may request metadata. Keep explicit
    // editor operations separate from the task and guest call sequence.
    if(op?.startsWith('composer_')){
      if(op!=='composer_info')draftOps.push(op)
      if(op==='composer_save')savedDraft=args.message.content
    }else if(op!=='list')actions.push(op||method)
    const result=await new Promise(resolve=>{
      waiting.push(resolve)
      process.stdout.write(JSON.stringify({method,args})+'\n')
    })
    if(op==='create'||op==='rules_copy')draft=result.tasks[0]
    if(op==='composer_read')assert.deepEqual(result.composer_content,savedDraft)
    if(op==='create')assert.deepEqual(draft.revision,review&&reference(review))
    if(op==='run') review=result.tasks[0]
    return result
  })
  await page.addInitScript(()=>{
    window.isTauri=true
    window.__TAURI_INTERNALS__={invoke:(name,args)=>window.dispatchNative(name,args)}
  })
  await page.goto('http://localhost/')
  const button=name=>page.getByRole('button',{name,exact:true})
  const modal=page.getByRole('dialog')
  const pick=name=>modal.getByRole('button',{name,exact:true})
  if(labels||bounds||filenames)await repairSample(button,modal,pick)
  else if(clarification)await clarify(button,modal,pick)
  else await shipping(button,modal,pick)
  assert.deepEqual(draftOps,helper?['composer_save','composer_read','composer_delete']:[])
  assert.deepEqual(errors,[])
} catch(e){
  await capture('error')
  throw e
} finally {
  incoming.close()
  process.stdin.unref()
  await browser.close()
}

async function shipping(button,modal,pick) {
  await button('Attached input').click()
  await pick('Choose folder').click()
  for(const [index,role] of ['source','test','regression'].entries()){
    await modal.getByRole('combobox',{name:'Role for '+paths[index],exact:true}).selectOption(role)
  }
  assert.deepEqual(actions,['choose_folder'])
  await capture('selection')
  await pick('Preview selected files').click()
  await pick('Preview with helper '+paths[3]).waitFor()
  assert.deepEqual(actions,['choose_folder','read_folder'])
  assert.deepEqual(await modal.locator('.importHint small bdi').allTextContents(),[paths[0],paths[2]])
  assert.equal(await modal.locator('.folderPreview').count(),3)
  await capture('missing')
  await pick('Preview with helper '+paths[3]).click()
  await modal.locator('.folderPreview').nth(3).waitFor()
  await pick('Attach files').waitFor()
  assert.equal(await modal.locator('.importHint').count(),0)
  assert.equal(await modal.locator('.folderPreview').count(),4)
  assert.deepEqual(actions,['choose_folder','read_folder','read_folder'])
  await pick('Attach files').click()
  await button('Local model').click()
  await pick('No model').click()
  await button('Interface language').click()
  await page.locator('.composer textarea').fill('לתקן את תעריפי המשלוח ולשמור על מחיר המינימום')
  await button('יצירת משימה').click()
  await button('סקירת הרשאות').click()
  assert.equal(draft.no_model,true)
  assert.deepEqual(actions,['choose_folder','read_folder','read_folder','release_folder','create'])
  const permission=await modal.innerText()
  for(const value of [...paths,draft.base,'ללא מודל'])assert.ok(permission.includes(value),value)
  await capture('approval')
  await pick('אישור והרצה').click()
  const failure=page.locator('#pane .checkFeedback')
  const pair=conflict||sameTest
  const comparison=page.locator(sameTest?'#pane .testConflict.sameTestConflict':'#pane .testConflict')
  await (pair?comparison:reject?failure:button('סקירת השינויים')).waitFor({timeout:60000})
  const checks=page.locator('#pane .checkRows .row')
  const expected=['נכשלה','עברה','עברה',reject?'נכשלה':'עברה'].slice(0,pair?2:4)
  assert.deepEqual(await checks.locator('strong').allTextContents(),expected)
  assert.deepEqual(await checks.locator('bdi').allTextContents(),[paths[1],paths[2],paths[1],paths[2]].slice(0,expected.length))
  assert.equal(await checks.locator('.checkDetail').count(),reject?2:1)
  assert.match(await checks.first().innerText(),/שורה 5/)
  assert.deepEqual(review.checks[0].diagnostic,{kind:'assertion',line:5})
  assert.equal(review.id,draft.id)
  assert.equal(review.base,draft.base)
  assert.equal(review.no_model,true)
  assert.equal(review.export_path,null)
  const result=pair?comparison:reject?failure:page.locator('.diff .add').filter({hasText:'pallets * 75 + parcels * 12 - rebate + 20'})
  await result.waitFor()
  if(reject){
    assert.deepEqual(review.checks[3].diagnostic,{kind:'assertion',line:9})
    assert.equal(await result.locator('bdi').innerText(),paths[2])
    assert.match(await result.innerText(),/שורה 9/)
    assert.equal(await button('סקירת השינויים').count(),0)
    assert.equal(await page.locator('.diff').count(),0)
  }
  if(pair){
    assert.equal(await comparison.locator('.conflictCall').innerText(),'freightCents(1, 0, 0)')
    assert.deepEqual(await comparison.locator('.conflictValue bdi').allTextContents(),['95','70'])
    assert.equal(await button('סקירת השינויים').count(),0)
    if(sameTest){
      assert.equal(await comparison.locator('.conflictPath').textContent(),paths[1])
      assert.deepEqual(await comparison.locator('.conflictMeta span').allTextContents(),['שורה 5','שורה 15'])
      assert.equal(await page.locator('.diff').count(),0)
    }
    if(sparseConflict){
      assert.deepEqual(review.conflict,{function:'freightCents',args:[1,0,0],
        primary_line:5,primary_expected:95,regression_line:9,regression_expected:70})
      assert.deepEqual(review.checks.map(c=>[c.stage,c.test_name,c.passed]),[
        ['baseline',paths[1],false],['baseline',paths[2],true],
      ])
      assert.equal(review.state,'failed')
      assert.equal(review.question,undefined)
      assert.equal(review.model_calls,undefined)
      assert.equal(review.usage_pending,undefined)
      assert.equal(await page.locator('#pane .exampleQuestion, #pane .diff').count(),0)
      assert.deepEqual(await comparison.locator('.conflictCase > bdi').allTextContents(),paths.slice(1,3))
      assert.deepEqual(await comparison.locator('.conflictMeta span').allTextContents(),['שורה 5','שורה 9'])
    }
    await comparison.evaluate(el=>el.scrollIntoView({block:'center'}))
  }
  await capture('he')
  await page.reload()
  await result.waitFor()
  await button('שפת הממשק').click()
  if(sameTest){
    await button('Review test in a new draft').waitFor()
    assert.deepEqual(await comparison.locator('.conflictMeta span').allTextContents(),['Line 5','Line 15'])
    assert.deepEqual(await comparison.locator('.conflictValue bdi').allTextContents(),['95','70'])
    await comparison.evaluate(el=>el.scrollIntoView({block:'center'}))
  }
  if(sparseConflict){
    await button('Review tests in a new draft').waitFor()
    assert.deepEqual(await comparison.locator('.conflictMeta span').allTextContents(),['Line 5','Line 9'])
    assert.deepEqual(await comparison.locator('.conflictValue bdi').allTextContents(),['95','70'])
    assert.equal(await page.locator('#pane .exampleQuestion').count(),0)
    await comparison.evaluate(el=>el.scrollIntoView({block:'center'}))
  }
  await capture('en')
  await page.getByRole('tab',{name:'Evidence',exact:true}).click()
  if(reject){
    await failure.waitFor()
    assert.match(await failure.innerText(),/Line 9/)
    await page.locator('details.technicalEvents summary').click()
  }
  if(!pair)await page.getByText(/Solved 4 independent/).waitFor()
  if(sameTest)await comparison.getByRole('button',{name:'Review test in a new draft',exact:true}).waitFor()
  if(sparseConflict)await comparison.getByRole('button',{name:'Review tests in a new draft',exact:true}).waitFor()
  await capture('events')
  assert.deepEqual(actions,['choose_folder','read_folder','read_folder','release_folder','create','run'])
  if(helper)await reviseHelper(button,modal,pick)
  if(sameTest)await reviseSameTest(button,modal,pick)
  if(conflict){
    const first=draft
    await button('Interface language').click()
    await button('סקירת הבדיקות בטיוטה חדשה').click()
    await modal.locator('.savedCheck').nth(1).waitFor()
    assert.deepEqual(await modal.locator('mark').allTextContents(),['assert.strictEqual(','assert.equal(freightCents(1,0,0),70)'])
    assert.equal(actions.at(-1),'snapshot')
    const oldGuard=await modal.locator('.savedCheck').nth(1).locator('pre').innerText()
    assert.match(oldGuard,/freightCents\(1,0,0\),70/)
    let revised=oldGuard+'\nassert.equal(minimumCents(), 20)\n'
    if(sparseConflict){
      const [source,primary,guard]=await Promise.all(paths.slice(0,3).map(p=>readFile('../../examples/repair/dispatch/'+p,'utf8')))
      assert.deepEqual(await modal.locator('.savedCheck > bdi').allTextContents(),paths.slice(1,3))
      assert.deepEqual(await modal.locator('.savedHeading span').allTextContents(),['שורה 5','שורה 9'])
      assert.deepEqual(await modal.locator('.savedCheck pre').allTextContents(),[
        primary.split('\n').slice(0,9).join('\n'),guard+'\nassert.equal(freightCents(1,0,0),70)',
      ])
      assert.equal(await modal.locator('.savedPanel > details.folderPreview pre').first().textContent(),source)
      // Restore the original regression in a separate draft only.
      revised=guard
    }
    await capture('saved-he')
    await modal.locator('input[type=file]').nth(1).setInputFiles({name:'retained.test.ts',mimeType:'text/plain',buffer:Buffer.from(revised)})
    await modal.locator('.savedVersions').waitFor()
    await pick('העברה לטיוטה חדשה').click()
    assert.equal(await page.locator('.composer textarea').inputValue(),first.title)
    await button('יצירת משימה').click()
    await button('סקירת הרשאות').waitFor()
    assert.deepEqual(actions.slice(-3),['run','snapshot','create'])
    assert.equal(draft.no_model,true)
    assert.equal(draft.state,'draft')
    assert.notEqual(first.base,draft.base)
    assert.notEqual(first.id,draft.id)
    assert.equal(draft.regression_name,paths[2])
    assert.ok(guards.includes(true)&&guards.at(-1)===false)
    if(sparseConflict){
      assert.deepEqual(draft.revision,reference(review))
      assert.equal(draft.attempt,0)
      assert.deepEqual(draft.checks,[])
      assert.equal(draft.conflict,undefined)
      assert.equal(draft.question,undefined)
      await button('סקירת הרשאות').click()
      const text=await modal.innerText()
      for(const value of [...paths,draft.base,'לא יופעל מודל'])assert.ok(text.includes(value),value)
      assert.ok(!text.includes(first.base))
      assert.deepEqual(actions.slice(-3),['run','snapshot','create'])
      await capture('draft-he')
    }
  }
}

async function reviseSameTest(button,modal,pick){
  const first=review
  assert.equal(first.state,'failed')
  assert.deepEqual(first.inconsistency,{function:'freightCents',args:[1,0,0],
    primary_line:5,primary_expected:95,other_line:15,other_expected:70})
  assert.deepEqual(first.checks.map(c=>[c.stage,c.passed]),[['baseline',false],['baseline',true]])
  const expected=[...actions,'snapshot']
  await button('Interface language').click()
  assert.ok(await button('סקירת שתי השורות').isEnabled())
  await button('סקירת הבדיקה בטיוטה חדשה').click()
  const primary=modal.locator('.savedCheck').first()
  const links=primary.locator('.savedLineLinks button')
  await links.nth(1).waitFor()
  assert.deepEqual(actions,expected)
  const original=await readFile('../../examples/repair/dispatch/'+paths[1],'utf8')
  const extra='assert.strictEqual(quote(1,0,0),70)'
  assert.equal(await primary.locator('.savedAssertions').textContent(),original+'\n'+extra+'\n')
  assert.deepEqual(await links.locator('span').allTextContents(),['שורה 5','שורה 15'])
  assert.deepEqual(await links.locator('bdi').allTextContents(),['95','70'])
  assert.deepEqual(await primary.locator('mark').allTextContents(),['assert.strictEqual(',extra])
  for(const [index,line] of [[0,5],[1,15]]){
    if(index)await links.nth(index).click()
    assert.equal(await links.nth(index).getAttribute('aria-pressed'),'true')
    assert.equal(await links.nth(1-index).getAttribute('aria-pressed'),'false')
    const active=primary.locator('mark[data-active=true]')
    assert.equal(await active.getAttribute('data-line'),String(line))
    await primary.evaluate(el=>el.scrollIntoView({block:'center'}))
    await capture('line-'+line+'-he')
  }
  if(inline){
    const editor=modal.locator('.expectationEditor')
    const answer=editor.locator('input')
    const corrected='assert.strictEqual(quote(1,0,0),95)'
    assert.equal(await answer.inputValue(),'')
    assert.equal(await modal.locator('.stagedReview').count(),0)
    await answer.fill('95')
    await editor.locator('pre').filter({hasText:corrected}).waitFor()
    assert.equal(await answer.inputValue(),'95')
    assert.equal(await links.nth(1).getAttribute('aria-pressed'),'true')
    assert.equal(await primary.locator('mark[data-active=true]').getAttribute('data-line'),'15')
    assert.equal(await primary.locator('.savedAssertions').textContent(),original+'\n'+extra+'\n')
    assert.ok(await primary.locator('input[type=file]').isDisabled())
    await editor.evaluate(el=>el.scrollIntoView({block:'center'}))
    await capture('corrected-he')
    const changes=modal.locator('.stagedReview')
    await compareFile(changes,paths[1],original+'\n'+extra+'\n',original+'\n'+corrected+'\n','comparison-he')
    assert.deepEqual(await changes.locator('mark').allTextContents(),['70','95'])
  }else{
    await primary.locator('input[type=file]').setInputFiles({
      name:'quote.test.ts',mimeType:'text/plain',buffer:Buffer.from(original),
    })
    await primary.locator('.savedVersions').waitFor()
    assert.equal(await primary.locator('pre').textContent(),original)
    assert.equal(await primary.locator('mark').count(),0)
    await capture('corrected-he')
  }
  await pick('העברה לטיוטה חדשה').click()
  await button('ללא מודל').waitFor()
  assert.equal(await page.locator('.composer textarea').inputValue(),first.title)
  assert.deepEqual(actions,expected)
  await button('יצירת משימה').click()
  await button('סקירת הרשאות').click()
  assert.deepEqual(actions,[...expected,'create'])
  assert.ok(guards.includes(true)&&guards.at(-1)===false)
  assert.notEqual(draft.id,first.id)
  assert.notEqual(draft.base,first.base)
  assert.deepEqual(draft.revision,reference(first))
  assert.equal(draft.state,'draft')
  assert.equal(draft.attempt,0)
  assert.equal(draft.no_model,true)
  assert.deepEqual(draft.checks,[])
  assert.equal(draft.inconsistency,undefined)
  const permission=await modal.innerText()
  for(const value of [...paths,draft.base,'לא יופעל מודל'])assert.ok(permission.includes(value),value)
  assert.ok(!permission.includes(first.base))
  await capture('reapproval-he')
  await pick('אישור והרצה').click()
  await button('סקירת השינויים').waitFor({timeout:60000})
  assert.deepEqual(actions,[...expected,'create','run'])
  assert.equal(review.id,draft.id)
  assert.equal(review.base,draft.base)
  assert.equal(review.state,'review')
  assert.equal(review.attempt,1)
  assert.equal(review.export_path,null)
  assert.deepEqual(review.checks.map(c=>[c.stage,c.test_name,c.passed]),[
    ['baseline',paths[1],false],['baseline',paths[2],true],
    ['candidate',paths[1],true],['candidate',paths[2],true],
  ])
  assert.equal(await page.locator('#pane .testConflict').count(),0)
  const diff=page.locator('#pane .diff .add').filter({hasText:'pallets * 75 + parcels * 12 - rebate + 20'})
  await diff.waitFor()
  await diff.evaluate(el=>el.scrollIntoView({block:'center'}))
  await capture('verified-he')
}

async function compareFile(panel,path,saved,revision,screenshot){
  const changed=panel.locator('details.comparisonRow')
  await changed.locator('summary').waitFor()
  assert.equal(await changed.count(),1)
  assert.equal(await changed.locator('summary bdi').textContent(),path)
  assert.equal(await changed.getAttribute('open'),null)
  await changed.locator('summary').click()
  const versions=changed.locator('.comparisonVersion pre')
  await versions.nth(1).waitFor()
  assert.equal(await versions.count(),2)
  assert.equal(await versions.nth(0).textContent(),saved)
  assert.equal(await versions.nth(1).textContent(),revision)
  await changed.evaluate(el=>el.scrollIntoView({block:'center'}))
  await capture(screenshot)
}

async function helperOutcomes(panel,ran){
  const outcomes=panel.locator('.revisionOutcomes')
  await outcomes.waitFor()
  assert.equal(await outcomes.locator('.outcomeScope[data-tests=same][data-helpers=changed]').count(),1)
  assert.equal(await outcomes.locator('.outcomeSide').count(),2)
  const previous=outcomes.locator('.outcomeSide[data-side=previous]')
  const current=outcomes.locator('.outcomeSide[data-side=current]')
  const stage=async(row,kind,primary,regression)=>{
    assert.equal(await row.getAttribute('data-stage'),kind)
    assert.equal(await row.locator('[data-role]').count(),2)
    for(const [role,result] of [['primary',primary],['regression',regression]]){
      const verdict=row.locator('[data-role='+role+']')
      assert.equal(await verdict.getAttribute('data-result'),result)
      assert.equal(await verdict.textContent(),result==='pass'?'עברה':'כשל בהשוואה')
    }
  }
  assert.equal(await previous.getAttribute('data-attempt'),'1')
  assert.equal(await previous.getAttribute('data-status'),'recorded')
  const source=previous.locator('.outcomeStage')
  assert.equal(await source.count(),2)
  await stage(source.nth(0),'baseline','assertion','pass')
  await stage(source.nth(1),'candidate','pass','pass')
  assert.equal(await current.getAttribute('data-attempt'),ran?'1':'0')
  assert.equal(await current.getAttribute('data-status'),ran?'recorded':'empty')
  const child=current.locator('.outcomeStage')
  assert.equal(await child.count(),ran?1:0)
  if(ran)await stage(child,'baseline','assertion','assertion')
  else await current.getByText('טרם בוצעו בדיקות.',{exact:true}).waitFor()
  await outcomes.evaluate(el=>el.scrollIntoView({block:'center'}))
  await capture(ran?'outcomes-blocked-he':'outcomes-draft-he')
}

async function reviseHelper(button,modal,pick){
  const first=review
  assert.equal(first.state,'review')
  assert.deepEqual(first.checks.map(c=>c.passed),[false,true,true,true])
  const expected=[...actions,'snapshot']
  await button('Interface language').click()
  await button('שימוש חוזר בקבצים').click()
  const file=modal.locator('.savedHelper').filter({hasText:paths[3]})
  await file.locator('summary').click()
  assert.deepEqual(actions,expected)
  const saved='export const floorCents = 20\n'
  assert.equal(await file.locator('pre').textContent(),saved)
  const revision='export const floorCents = 25\n'
  await file.getByLabel('טעינת קובץ עזר מעודכן '+paths[3],{exact:true}).setInputFiles({
    name:'base.ts',mimeType:'text/plain',buffer:Buffer.from(revision),
  })
  await pick('שחזור קובץ העזר השמור').waitFor()
  assert.equal(await file.locator('pre').textContent(),revision)
  await file.evaluate(el=>el.scrollIntoView({block:'center'}))
  await capture('revision-he')
  await compareFile(modal.locator('.stagedReview'),paths[3],saved,revision,'revised-files')
  await pick('העברה לטיוטה חדשה').click()
  await button('ללא מודל').waitFor()
  assert.equal(await page.locator('.composer textarea').inputValue(),first.title)
  assert.deepEqual(actions,expected)

  await button('טיוטה מקומית').click()
  await pick('שמירת טיוטה').waitFor()
  assert.deepEqual(draftOps,[])
  assert.equal(composerGuards.at(-1),true)
  await capture('draft-save-he')
  await pick('שמירת טיוטה').click()
  await modal.waitFor({state:'hidden'})
  assert.deepEqual(draftOps,['composer_save'])
  assert.match(savedDraft.draft_id,/^[a-f0-9]{24}$/)
  assert.deepEqual(savedDraft.revision,reference(first))
  assert.deepEqual(savedDraft.input.dependencies,[{name:paths[3],text:revision}])
  assert.equal(savedDraft.no_model,true)
  assert.equal(composerGuards.at(-1),false)

  await page.reload()
  await button('טיוטה מקומית').waitFor()
  assert.equal(await page.locator('.composer textarea').inputValue(),'')
  await button('טיוטה מקומית').click()
  await pick('שחזור טיוטה').waitFor()
  assert.deepEqual(draftOps,['composer_save'])
  await capture('draft-restore-he')
  await pick('שחזור טיוטה').click()
  await modal.waitFor({state:'hidden'})
  await button('ללא מודל').waitFor()
  assert.equal(await page.locator('.composer textarea').inputValue(),first.title)
  assert.deepEqual(draftOps,['composer_save','composer_read'])
  assert.deepEqual(actions,expected)

  await button('יצירת משימה').click()
  await button('סקירת הרשאות').waitFor()
  assert.equal(draft.id,savedDraft.draft_id)
  await button('טיוטה מקומית').click()
  await pick('מחיקת הטיוטה השמורה').click()
  await pick('אישור מחיקה').waitFor()
  assert.deepEqual(draftOps,['composer_save','composer_read'])
  await pick('אישור מחיקה').click()
  await pick('אישור מחיקה').waitFor({state:'hidden'})
  assert.deepEqual(draftOps,['composer_save','composer_read','composer_delete'])
  await pick('סגירה').click()
  await button('סקירת הרשאות').click()
  assert.deepEqual(actions,[...expected,'create'])
  assert.ok(guards.includes(true)&&guards.at(-1)===false)
  assert.equal(draft.state,'draft')
  assert.equal(draft.attempt,0)
  assert.equal(draft.no_model,true)
  assert.notEqual(draft.id,first.id)
  assert.notEqual(draft.base,first.base)
  const permission=await modal.innerText()
  for(const value of [...paths,draft.base,'לא יופעל מודל'])assert.ok(permission.includes(value),value)
  assert.ok(!permission.includes(first.base))
  await capture('approval-revised-he')
  await pick('השוואה למשימת המקור').click()
  await helperOutcomes(modal.locator('.revisionReview'),false)
  await compareFile(modal.locator('.revisionReview'),paths[3],saved,revision,'history-revision')
  assert.deepEqual(actions,[...expected,'create','revision'])
  assert.deepEqual(draft.revision,reference(first))
  assert.equal(draft.attempt,0)
  assert.ok((await modal.innerText()).includes(draft.base))
  await pick('אישור והרצה').click()

  const warning=page.locator('#pane .checkFeedback')
  await warning.waitFor({timeout:60000})
  assert.equal(review.id,draft.id)
  assert.equal(review.base,draft.base)
  assert.deepEqual(review.revision,reference(first))
  assert.equal(review.state,'blocked')
  assert.equal(review.attempt,1)
  assert.equal(review.no_model,true)
  assert.equal(review.model_calls,undefined)
  assert.equal(review.usage.input,0)
  assert.equal(review.usage.output,0)
  assert.equal(review.patch,'')
  assert.equal(review.export_path,null)
  assert.deepEqual(review.checks.map(c=>[c.stage,c.test_name,c.passed]),[
    ['baseline',paths[1],false],['baseline',paths[2],false],
  ])
  assert.equal(await warning.locator('bdi').innerText(),paths[2])
  assert.match(await warning.innerText(),/בדיקת הרגרסיה נכשלה כבר על המקור/)
  assert.match(await warning.innerText(),/שורה 5/)
  assert.equal(await page.locator('.diff,.modelCalls').count(),0)
  await warning.evaluate(el=>el.scrollIntoView({block:'center'}))
  await capture('blocked-he')
  await page.reload()
  await warning.waitFor()
  await page.getByRole('tab',{name:'ראיות',exact:true}).click()
  await page.locator('.evidence .identity').getByText(draft.base,{exact:true}).waitFor()
  assert.deepEqual(await page.locator('.evidence .checkRows strong').allTextContents(),['נכשלה','נכשלה'])
  assert.deepEqual(actions,[...expected,'create','revision','run'])
  const evidence=page.locator('#pane')
  assert.equal(await evidence.locator('.revisionOutcomes').count(),0)
  await evidence.getByRole('button',{name:'השוואה למשימת המקור',exact:true}).click()
  await helperOutcomes(evidence.locator('.revisionReview'),true)
  assert.deepEqual(actions,[...expected,'create','revision','run','revision'])
}
