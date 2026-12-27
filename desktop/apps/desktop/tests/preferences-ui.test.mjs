import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {build} from 'vite'
import {createServer} from 'node:http'
import {execFileSync} from 'node:child_process'

async function workspace(t,options={}){
  const bundle=await build({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,
    logLevel:'error',build:{write:false,minify:false}})
  const assets=new Map(bundle.output.map(a=>['/'+a.fileName,a.code??a.source]))
  const assetType=path=>path.endsWith('.html')?'text/html':path.endsWith('.js')?'application/javascript':
    path.endsWith('.css')?'text/css':'application/octet-stream'
  let origin='http://localhost'
  if(options.fakeMicrophone){
    // AudioWorklet module requests bypass intercepted page requests in Chromium.
    // Serve the same built assets from a real loopback-only fixture.
    const server=createServer((request,response)=>{
      const path=request.url==='/'?'/index.html':request.url
      if(!assets.has(path)){response.writeHead(404).end();return}
      response.writeHead(200,{'Content-Type':assetType(path)}).end(Buffer.from(assets.get(path)))
    })
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    origin=`http://127.0.0.1:${server.address().port}`
    t.after(()=>server.close())
  }
  const browser=await chromium.launch({...(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'}),
    ...(options.fakeMicrophone?{args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']}: {})})
  t.after(()=>browser.close())
  const errors=[],records=new Map(),calls=[]
  const page=await browser.newPage({offline:!options.fakeMicrophone,viewport:{width:1180,height:720}})
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(4500)
  await page.route('**/*',route=>{
    const u=new URL(route.request().url()),path=u.pathname==='/'?'/index.html':u.pathname
    if(u.origin!==origin||!assets.has(path)){errors.push(path);return route.abort()}
    if(options.fakeMicrophone)return route.continue()
    return route.fulfill({contentType:assetType(path),body:Buffer.from(assets.get(path))})
  })
  await page.exposeFunction('nativeRequest',async m=>{
    if(m.op==='watch'){
      if(options.watch)return options.watch(m)
      return {enabled:false,paused:false,tasks:0,changes:0,state:'disabled',jobs:[]}
    }
    if(m.op==='list')return [...records.values()]
    if(m.op==='models')return {models:options.offline?[]:['local']}
    if(m.op==='permissions')return {mode:'auto',isolated:true}
    if(m.op==='capabilities')return {platform:'test',version:'1',tools:{memory:true,imageEdit:true}}
    if(options.native&&(m.op.endsWith('_image')||m.op.startsWith('library_')||m.op==='local_models'||m.op==='read_document'||m.op==='video'||m.op==='history_similarity'))return options.native(m)
    if(m.op==='save'){
      if(m.rev!==(records.get(m.id)?.rev??0))throw Error('revision conflict')
      records.set(m.id,{...m.chat,rev:m.rev+1})
      return {rev:m.rev+1}
    }
    if(m.op==='generate'){
      calls.push(m)
      const plan={steps:[{tool:'chat',argument:''}],scope:'structure',format:'none'}
      return {type:'done',inputTokens:10,outputTokens:10,text:m.purpose==='orchestrate'?JSON.stringify(plan):options.reply?.(m)??'Local reply.'}
    }
    if(m.op==='web_search'||m.op==='web_read'||m.op==='web_photo')errors.push(m.op)
    throw Error(m.op)
  })
  await page.addInitScript(()=>{
    window.isTauri=true
    localStorage.setItem('ui_language','en')
    window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(op,{message})=>window.nativeRequest(message)}
  })
  if(options.fakeMicrophone)await page.addInitScript(()=>{
    const get=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    window.recordedStreams=[]
    window.microphoneErrors=[]
    navigator.mediaDevices.getUserMedia=async constraints=>{
      try{
        const stream=await get(constraints)
        window.recordedStreams.push(stream)
        return stream
      }catch(error){window.microphoneErrors.push(String(error));throw error}
    }
    const add=AudioWorklet.prototype.addModule
    AudioWorklet.prototype.addModule=function(url,...args){return add.call(this,url,...args).catch(error=>{
      window.microphoneErrors.push(String(error)+' '+url);throw error
    })}
  })
  const button=name=>page.getByRole('button',{name,exact:true})
  async function ask(text){
    const area=page.locator('.sdComposer textarea')
    const previous=await page.locator('.sdResponse').count()
    await area.fill(text)
    await button('Send message').click()
    await page.waitForFunction(count=>document.querySelectorAll('.sdResponse')[count]?.getAttribute('aria-busy')==='false',previous)
  }
  await page.goto(origin+'/')
  return {page,button,ask,records,calls,errors}
}

test('bookmarks survive reload, appear only in local replies and can be removed across chats',async t=>{
  const {page,button,ask,records,calls,errors}=await workspace(t)
  await ask('Remember that I prefer comparisons in bullet points.')
  await button('Saved preferences').waitFor()
  assert.equal(calls.length,0)
  await page.reload()
  await button('Saved preferences').waitFor()
  await button('New chat').click()
  await ask('Explain two ways of organising a desk.')
  assert.deepEqual(calls.map(m=>m.purpose),['orchestrate','chat'])
  assert(!JSON.stringify(calls[0]).includes('bullet points'))
  assert(JSON.stringify(calls[1].messages.at(-1)).includes('bullet points'))
  await button('Saved preferences').click()
  assert.equal(await page.locator('dialog .sdPreferenceText').textContent(),'I prefer comparisons in bullet points.')
  await page.locator('dialog').getByRole('button',{name:'Remove saved preference'}).click()
  await page.getByText('No saved preferences.',{exact:true}).waitFor()
  await page.reload()
  await button('New chat').click()
  await ask('Give me two ideas for tidying a kitchen.')
  assert.equal(calls.length,4)
  assert(!JSON.stringify(calls.slice(2)).includes('bullet points'))
  assert.equal([...records.values()][0].messages[0].content,'Remember that I prefer comparisons in bullet points.')
  assert.deepEqual(errors,[])
})

test('explicit conversation preferences survive reopen and stay invisible to other chats',async t=>{
  const {page,button,ask,records,calls,errors}=await workspace(t)
  await ask('Remember that I prefer brief summaries.')
  await button('New chat').click()
  await ask('Remember for this project that I prefer detailed design notes.')
  assert.equal(calls.length,0)
  await page.reload()
  await button('Saved preferences').waitFor()
  await ask('Explain two design choices for a notebook.')
  assert.deepEqual(calls.map(m=>m.purpose),['orchestrate','chat'])
  assert(!JSON.stringify(calls[0]).includes('detailed design notes'))
  const prompt=JSON.stringify(calls[1].messages.at(-1))
  assert(prompt.includes('detailed design notes')&&prompt.includes('brief summaries'))
  await button('Saved preferences').click()
  assert.equal(await page.locator('dialog .sdPreferenceScope').textContent(),'This conversation')
  assert.equal(await page.locator('dialog .sdPreferenceText').count(),2)
  await page.keyboard.press('Escape')
  await page.locator('dialog').waitFor({state:'detached'})
  await button('New chat').click()
  await ask('Explain a way to organise a desk.')
  assert.deepEqual(calls.map(m=>m.purpose),['orchestrate','chat','orchestrate','chat'])
  assert(!JSON.stringify(calls.slice(2)).includes('detailed design notes'))
  assert(JSON.stringify(calls[3].messages.at(-1)).includes('brief summaries'))
  await button('Saved preferences').click()
  assert.equal(await page.locator('dialog .sdPreferenceScope').count(),0)
  assert.equal(await page.locator('dialog .sdPreferenceText').textContent(),'I prefer brief summaries.')
  assert.ok([...records.values()].some(c=>c.messages.some(m=>m.content.includes('detailed design notes')&&m.pin)))
  assert.deepEqual(errors,[])
})

test('local history search finds attachment contents and focuses the exact originating message',async t=>{
  const {page,button,ask,records,calls,errors}=await workspace(t)
  await page.locator('.sdComposer input[type=file]').setInputFiles({name:'Field-notes.txt',mimeType:'text/plain',
    buffer:Buffer.from('Original Café oxygen balance')})
  await page.locator('.sdComposer .sdChip').waitFor()
  await ask('Summarize the uploaded note.')
  await ask('What is a good way to organise the work?')
  const first=[...records.values()].find(c=>c.messages.some(m=>m.attachments?.length))
  const message=first.messages.find(m=>m.attachments?.length)
  await button('New chat').click()
  await ask('Describe a separate topic.')
  const modelCalls=calls.length
  await page.getByRole('textbox',{name:'Search chats'}).fill('cafe oxygen')
  const result=page.locator('.sdTitle').filter({hasText:'Field-notes.txt'})
  await result.waitFor()
  assert.match(await result.textContent(),/Original Café oxygen balance/)
  await result.click()
  await page.locator('.sdQuestion').filter({hasText:'Summarize the uploaded note.'}).waitFor()
  assert.equal(await page.evaluate(()=>document.activeElement?.id),'sd-turn-'+message.id)
  assert.equal(calls.length,modelCalls)
  assert.deepEqual(errors,[])
})

const semanticBinary=process.env.SOULDEX_SEMANTIC_TEST_BINARY
test('related conversation search uses real on-device sentence similarity and navigates to the original request',
  {skip:!semanticBinary,timeout:60000},async t=>{
  let scorerCalls=0
  const {page,button,ask,records,calls,errors}=await workspace(t,{native:m=>{
    assert.equal(m.op,'history_similarity')
    assert.deepEqual(Object.keys(m).sort(),['candidates','op','query'])
    assert(m.candidates.length<=128)
    scorerCalls++
    return JSON.parse(execFileSync(semanticBinary,['--ignored','--exact','studio::semantic::tests::offline_document_similarity_from_stdin',
      '--nocapture','--test-threads=1'],{input:JSON.stringify(m),encoding:'utf8',timeout:10000}).match(/SEMANTIC_RESULT=(.*)/)[1])
  }})
  const origin='Staff may claim reimbursement for airfare and hotel expenses within thirty days.'
  await ask(origin)
  const travel=[...records.values()].find(c=>c.messages.some(m=>m.content===origin))
  const message=travel.messages.find(m=>m.content===origin)
  await button('New chat').click()
  await ask('Sales revenue rose slightly in August.')
  // Use ordinary saved conversation names distinct from the original wording.
  records.set(travel.id,{...travel,title:'Travel policy'})
  await page.reload()
  const previousCalls=calls.length
  await page.getByRole('textbox',{name:'Search chats'}).fill('How can employees get money back for business travel?')
  await page.getByText('Related results',{exact:true}).waitFor()
  const row=page.locator('.sdTitle').filter({hasText:'Travel policy'})
  assert.match(await row.innerText(),/Staff may claim reimbursement/)
  assert.equal(await page.locator('.sdTitle').filter({hasText:'Sales revenue'}).count(),0)
  await row.click()
  await page.locator('.sdQuestion').filter({hasText:origin}).waitFor()
  assert.equal(await page.evaluate(()=>document.activeElement?.id),'sd-turn-'+message.id)
  assert(scorerCalls>0)
  assert.equal(calls.length,previousCalls)
  assert.deepEqual(errors,[])
})

test('changing a history query discards pending related results and preserves exact navigation',async t=>{
  let finish,started,rankedAgain
  const waiting=new Promise(resolve=>{started=resolve})
  const secondRanking=new Promise(resolve=>{rankedAgain=resolve})
  const {page,button,ask,errors}=await workspace(t,{native:m=>{
    if(m.op!=='history_similarity')throw Error(m.op)
    if(m.query==='Can staff get travel money back?'){
      return new Promise(resolve=>{finish=()=>resolve({language:'en',scores:m.candidates.map(()=>.95)});started()})
    }
    if(m.query==='Sales revenue')rankedAgain()
    return null
  }})
  await ask('Staff hotel reimbursement is available.')
  await button('New chat').click()
  await ask('Sales revenue increased in August.')
  const search=page.getByRole('textbox',{name:'Search chats'})
  await search.fill('Can staff get travel money back?')
  await waiting
  await search.fill('Sales revenue')
  const result=page.locator('.sdTitle').filter({hasText:'Sales revenue'})
  await result.waitFor()
  finish()
  await secondRanking
  await page.getByText('Related results',{exact:true}).waitFor({state:'hidden'})
  assert.equal(await page.locator('.sdTitle').filter({hasText:'Staff hotel reimbursement'}).count(),0)
  await result.click()
  await page.locator('.sdQuestion').filter({hasText:'Sales revenue increased in August.'}).waitFor()
  assert.deepEqual(errors,[])
})

test('the conversation timeline searches saved user objectives and reopens their original turn',async t=>{
  const {page,button,ask,records,calls,errors}=await workspace(t)
  await ask('Define the first delivery requirement.')
  await ask('Plan the second delivery step.')
  const chat=[...records.values()][0],original=chat.messages.find(m=>m.content==='Define the first delivery requirement.')
  const row=page.locator('.sdHistoryRow[data-current=true]')
  await row.getByRole('button',{name:'Conversation options'}).click()
  await row.getByRole('button',{name:'Timeline'}).click()
  const dialog=page.getByRole('dialog',{name:'Conversation timeline'})
  assert.equal(await dialog.locator('.sdTimelineRow').count(),2)
  const before=calls.length
  await dialog.getByRole('searchbox',{name:'Search timeline'}).fill('first delivery')
  assert.equal(await dialog.locator('.sdTimelineRow').count(),1)
  await dialog.locator('.sdTimelineRow').click()
  await dialog.waitFor({state:'detached'})
  assert.equal(await page.evaluate(()=>document.activeElement?.id),'sd-turn-'+original.id)
  await button('Switch app menus to Hebrew').click()
  await row.getByRole('button',{name:'אפשרויות השיחה'}).click()
  await row.getByRole('button',{name:'ציר זמן'}).click()
  const hebrew=page.getByRole('dialog',{name:'ציר הזמן של השיחה'})
  await hebrew.getByRole('searchbox',{name:'חיפוש בציר הזמן'}).fill('second delivery')
  assert.equal(await hebrew.locator('.sdTimelineRow').count(),1)
  assert.match(await hebrew.locator('.sdTimelineMeta').innerText(),/הושלמה/)
  await hebrew.getByRole('button',{name:'סגירה'}).click()
  assert.equal(calls.length,before)
  assert.deepEqual(errors,[])
})

test('evidence connections group exact source quotations and navigate back to a selected note',async t=>{
  const {page,button,ask,records,calls,errors}=await workspace(t)
  await page.locator('.sdComposer input[type=file]').setInputFiles([
    {name:'First note.txt',mimeType:'text/plain',buffer:Buffer.from('North depot totaled 124 orders.\nNorth depot is located in Haifa.')},
    {name:'Second note.txt',mimeType:'text/plain',buffer:Buffer.from('North depot totaled 130 orders.\nNorth depot is part of Coastal division.')}
  ])
  await page.getByRole('button',{name:'View attachment Second note.txt'}).waitFor()
  await ask('Review the attached notes.')
  const messages=[...records.values()][0].messages,origin=messages.find(m=>m.attachments?.length)
  const row=page.locator('.sdHistoryRow[data-current=true]')
  await row.getByRole('button',{name:'Conversation options'}).click()
  await row.getByRole('button',{name:'Evidence connections'}).click()
  const dialog=page.getByRole('dialog',{name:'Evidence connections'})
  await dialog.getByRole('searchbox',{name:'Search connections'}).fill('North depot')
  const measured=dialog.locator('.sdConnectionCard').filter({hasText:'Different recorded values'})
  assert.match(await measured.innerText(),/124 orders/)
  assert.match(await measured.innerText(),/130 orders/)
  assert.match(await dialog.innerText(),/Located in.*Haifa/s)
  const before=calls.length
  await measured.locator('.sdConnectionWitness').filter({hasText:'Second note.txt'}).click()
  await dialog.waitFor({state:'detached'})
  assert.equal(await page.evaluate(()=>document.activeElement?.id),'sd-turn-'+origin.id)
  await button('Switch app menus to Hebrew').click()
  await row.getByRole('button',{name:'אפשרויות השיחה'}).click()
  await row.getByRole('button',{name:'קשרים'}).click()
  const hebrew=page.getByRole('dialog',{name:'קשרים במקורות'})
  await hebrew.getByRole('searchbox',{name:'חיפוש קשרים'}).fill('מיקום')
  assert.equal(await hebrew.locator('.sdConnectionCard').count(),1)
  assert.match(await hebrew.innerText(),/Haifa/)
  await hebrew.getByRole('button',{name:'סגירה'}).click()
  assert.equal(calls.length,before)
  assert.deepEqual(errors,[])
})

const attachmentBinary=process.env.SOULDEX_ATTACHMENT_TEST_BINARY
test('real PowerPoint chart caches become exact slide evidence and reopen at the cited source',{skip:!attachmentBinary,timeout:30000},async t=>{
  const fixture=execFileSync('/opt/homebrew/bin/python3.11',['-IBS',
    fileURLToPath(new URL('../scripts/write-office.py',import.meta.url)),
    fileURLToPath(new URL('../../../.private/office-1',import.meta.url)),'pptx'],
  {input:JSON.stringify({title:'Quarterly report',blocks:[{kind:'paragraph',text:'Orders overview'}],
    media:{photos:[],chart:{title:'Regional orders',labels:['North','דרום'],values:[12.5,-3.25],unit:'Orders'}}}),timeout:15000})
  const {page,ask,calls,records,errors}=await workspace(t,{reply:()=> 'The North chart point is 12.5 [S1].',native:m=>{
    assert.deepEqual(Object.keys(m).sort(),['data','format','op'])
    assert.equal(m.format,'pptx')
    assert.deepEqual(Buffer.from(m.data,'base64'),fixture)
    const out=execFileSync(attachmentBinary,['--ignored','--exact','studio::intake::tests::offline_read_document_from_stdin',
      '--nocapture','--test-threads=1'],{encoding:'utf8',input:JSON.stringify(m),maxBuffer:2*1024*1024,timeout:15000})
    return JSON.parse(out.match(/READ_DOCUMENT_RESULT=(.*)/)[1])
  }})
  await page.locator('.sdComposer input[type=file]').setInputFiles({name:'Charts.pptx',
    mimeType:'application/vnd.openxmlformats-officedocument.presentationml.presentation',buffer:fixture})
  await page.getByRole('button',{name:'View attachment Charts.pptx'}).click()
  const reader=page.locator('.sdReader')
  await reader.getByRole('button',{name:'Next'}).click()
  await reader.getByRole('button',{name:'Next'}).click()
  assert.match(await reader.innerText(),/Point 1, category "North": 12\.5/)
  assert.match(await reader.innerText(),/Point 2, category "דרום": -3\.25/)
  await reader.getByRole('button',{name:'Close source'}).click()
  await ask('What is the North chart value on slide 3?')
  assert.match(JSON.stringify(calls),/North.*12\.5/)
  assert.match(JSON.stringify(calls),/saved chart cache included/)
  assert.match(JSON.stringify(calls),/Treat unavailable points as missing/)
  const saved=[...records.values()].flatMap(c=>c.messages)
  const file=saved.find(m=>m.attachments?.length).attachments[0]
  assert.equal(typeof file.pptxBodyEnds[2],'number')
  assert.equal(saved.find(m=>m.sources?.length).sources[0].section,2)
  await page.reload()
  await page.locator('.sdCite').click()
  assert.equal(await reader.getByRole('spinbutton',{name:'Slide'}).inputValue(),'3')
  assert.match(await reader.locator('mark').textContent(),/12\.5/)
  assert.deepEqual(errors,[])
})

test('a real scanned PDF attachment supplies OCR-page citations and unavailable-page status after reopen',
  {skip:!attachmentBinary,timeout:60000},async t=>{
  const run=(name,input)=>execFileSync(attachmentBinary,['--ignored','--exact',
    'studio::intake::tests::'+name,'--nocapture','--test-threads=1'],
    {encoding:'utf8',input,maxBuffer:2*1024*1024,timeout:55000})
  const fixture=Buffer.from(run('offline_scanned_pdf_fixture').match(/SCANNED_PDF_FIXTURE=([^\n]+)/)[1],'base64')
  const {page,button,ask,calls,records,errors}=await workspace(t,{reply:()=> 'Local image reader [S1].',native:m=>{
    assert.equal(m.op,'read_document')
    assert.deepEqual(Object.keys(m).sort(),['data','format','op'])
    assert.deepEqual(Buffer.from(m.data,'base64'),fixture)
    const result=JSON.parse(run('offline_read_document_from_stdin',JSON.stringify(m)).match(/READ_DOCUMENT_RESULT=(.*)/)[1])
    assert.deepEqual(result.pdfRead,{ocrPages:[2],attemptedPages:[2,3],noTextPages:[3]})
    return result
  }})
  await page.locator('.sdComposer input[type=file]').setInputFiles({name:'Mixed report.pdf',mimeType:'application/pdf',buffer:fixture})
  const chip=page.getByRole('button',{name:'View attachment Mixed report.pdf'})
  await chip.waitFor({timeout:55000})
  assert.match(await chip.innerText(),/1 OCR page/)
  assert.match(await chip.innerText(),/1 page without text/)
  await chip.click()
  const reader=page.locator('.sdReader')
  await reader.getByRole('button',{name:'Next'}).click()
  assert.match(await reader.locator('.sdReaderParagraph').innerText(),/בדיקה בעברית/)
  assert.match(await reader.getByText(/recognized from the page image/).textContent(),/recognized from the page image/)
  await reader.getByRole('button',{name:'Next'}).click()
  assert.match(await reader.getByText(/no readable text/).textContent(),/no readable text/)
  await reader.getByRole('button',{name:'Close source'}).click()
  await ask('What is on page 2?')
  assert.match(JSON.stringify(calls),/OCR from page image/)
  assert.match(JSON.stringify(calls),/Local image reader/)
  const saved=[...records.values()].flatMap(c=>c.messages)
  assert.deepEqual(saved.find(m=>m.attachments?.length).attachments[0].pdfRead,{ocrPages:[2],attemptedPages:[2,3],noTextPages:[3]})
  assert.equal(saved.find(m=>m.sources?.length).sources[0].ocr,true)
  await page.reload()
  await page.locator('.sdCite').click()
  assert.equal(await reader.getByRole('spinbutton',{name:'Page'}).inputValue(),'2')
  assert.match(await reader.locator('mark').textContent(),/Local image reader/)
  assert.match(await reader.getByText(/recognition errors/).textContent(),/recognition errors/)
  assert.deepEqual(errors,[])
})

test('a real scanned table retains its image and requires cell review before CSV attachment',
  {skip:!attachmentBinary||!process.env.SOULDEX_TABLE_TEST_HELPER,timeout:60000},async t=>{
  const fixture=execFileSync('/opt/homebrew/bin/python3.11',['-IBS','-c',`
import io,sys
sys.path.insert(0,sys.argv[1])
from PIL import Image, ImageDraw, ImageFont
image=Image.new('RGB',(1600,1120),'white')
draw=ImageDraw.Draw(image)
font=ImageFont.truetype('/System/Library/Fonts/Supplemental/Arial.ttf',50)
draw.text((130,100),'Distribution report',font=font,fill='black')
rows=[['Region','Orders','Amount'],['North','12','1250.50'],['South','25','2700.25'],['West','8','910.75']]
for y in range(270,851,145): draw.line((130,y,1470,y),fill='black',width=5)
for x in [130,580,1030,1470]: draw.line((x,270,x,850),fill='black',width=5)
for r,row in enumerate(rows):
    for c,value in enumerate(row): draw.text((155+c*450,305+r*145),value,font=font,fill='black')
output=io.BytesIO()
image.save(output,format='PDF',resolution=144.0,quality=94)
sys.stdout.buffer.write(output.getvalue())
`,fileURLToPath(new URL('../../../.private/office-1',import.meta.url))],{timeout:10000,maxBuffer:2*1024*1024})
  const expected=[['Region','Orders','Amount'],['North','12','1250.50'],['South','25','2700.25'],['West','8','910.75']]
  let observed
  const {page,ask,calls,records,errors}=await workspace(t,{reply:()=> 'The reviewed table is attached.',native:m=>{
    assert.equal(m.op,'read_document')
    assert.deepEqual(Buffer.from(m.data,'base64'),fixture)
    const output=execFileSync(attachmentBinary,['--ignored','--exact','studio::intake::tests::offline_read_document_from_stdin',
      '--nocapture','--test-threads=1'],{encoding:'utf8',input:JSON.stringify(m),maxBuffer:2*1024*1024,timeout:55000})
    observed=JSON.parse(output.match(/READ_DOCUMENT_RESULT=(.*)/)[1])
    assert.deepEqual(observed.pdfRead,{ocrPages:[1],attemptedPages:[1],noTextPages:[]})
    assert.deepEqual(observed.ocrTableRead.attemptedPages,[1])
    assert.deepEqual(observed.ocrTableRead.tables.map(({page,rows})=>({page,rows})),[{page:1,rows:expected}])
    return observed
  }})
  await page.locator('.sdComposer input[type=file]').setInputFiles({name:'Distribution.pdf',mimeType:'application/pdf',buffer:fixture})
  await page.getByRole('button',{name:'View attachment Distribution.pdf'}).click({timeout:55000})
  const table=page.locator('.sdOcrTable')
  await table.locator('summary').click()
  assert.deepEqual(await table.locator('.sdOcrGrid textarea').evaluateAll(input=>input.map(i=>i.value)),expected.flat())
  assert(await table.locator('img').evaluate(image=>image.complete&&image.naturalWidth>0))
  const attach=table.getByRole('button',{name:'Attach reviewed table'})
  assert.equal(await attach.count(),0)
  const approve=table.getByRole('checkbox',{name:'I reviewed the cells against the scan'})
  await approve.check()
  await table.getByRole('textbox',{name:'Row 4 · Column 3'}).fill('911.00')
  assert.equal(await attach.count(),0)
  assert.equal(await approve.isChecked(),false)
  await approve.check()
  await attach.click()
  const name='Distribution-page-1-reviewed-table-1.csv'
  await page.getByRole('button',{name:'View attachment '+name}).waitFor()
  assert.equal(calls.length,0)
  await ask('Summarize the reviewed CSV values.')
  const sent=[...records.values()].flatMap(c=>c.messages).find(m=>m.attachments?.length).attachments
  assert.deepEqual(sent[0].ocrTableRead.tables[0].rows,expected)
  assert.equal(sent[1].name,name)
  assert.equal(sent[1].text,'"Region","Orders","Amount"\r\n"North","12","1250.50"\r\n"South","25","2700.25"\r\n"West","8","911.00"')
  assert(!JSON.stringify(calls).includes(observed.ocrTableRead.tables[0].preview))
  await page.reload()
  await page.getByRole('button',{name:'View attachment Distribution.pdf'}).click()
  await table.locator('summary').click()
  assert.equal(await table.getByRole('textbox',{name:'Row 4 · Column 3'}).inputValue(),'910.75')
  assert.equal(await table.getByRole('checkbox').isChecked(),false)
  assert.deepEqual(errors,[])
})

const videoBinary=process.env.SOULDEX_VIDEO_TEST_BINARY
test('a real sampled local video can be cancelled, reviewed, cited by time and reopened',
  {skip:!videoBinary,timeout:60000},async t=>{
  const output=execFileSync(videoBinary,['--ignored','--exact','studio::video::tests::actual_video_samples_are_selected_file_observations',
    '--nocapture','--test-threads=1'],{encoding:'utf8',timeout:45000,maxBuffer:2*1024*1024})
  const report=JSON.parse(output.match(/VIDEO_RESULT=(.*)/)[1])
  const jobs=[]
  let cancelFirst,startedFirst
  const firstStarted=new Promise(resolve=>{startedFirst=resolve})
  const {page,button,ask,calls,records,errors}=await workspace(t,{reply:()=> 'Local image reader [S1].',native:m=>{
    assert.equal(m.op,'video')
    if(m.action==='cancel'){
      assert.equal(m.job,jobs[0]);cancelFirst({cancelled:true});return {cancelled:true}
    }
    assert.equal(m.action,'analyze')
    assert.equal(m.locale,'en')
    assert.deepEqual(Object.keys(m).sort(),['action','job','locale','op'])
    assert.match(m.job,/^[0-9a-f]{32}$/)
    jobs.push(m.job)
    if(jobs.length===1)return new Promise(resolve=>{cancelFirst=resolve;startedFirst()})
    return report
  }})
  await button('Analyze video').click()
  await firstStarted
  await button('Cancel attachment').click()
  assert.equal(await page.locator('.sdComposer .sdChip').count(),0)
  await button('Analyze video').click()
  const chip=page.getByRole('button',{name:'View attachment Synthetic clip.mp4'})
  await chip.waitFor()
  assert.match(await chip.innerText(),/3 sampled frames/)
  assert.equal(calls.length,0)
  await chip.click()
  const reader=page.locator('.sdReader')
  assert.match(await reader.locator('.sdReaderImageNote').first().innerText(),/00:00\.000/)
  assert.equal(await reader.locator('.sdReaderImage').count(),1)
  await reader.getByRole('button',{name:'Next'}).click()
  assert.match(await reader.locator('.sdReaderImageNote').first().innerText(),/00:01\.000/)
  assert.match(await reader.locator('.sdReaderParagraph').innerText(),/בדיקה בעברית/)
  await reader.getByRole('button',{name:'Close source'}).click()
  await ask('What is written in frame 2?')
  assert.match(JSON.stringify(calls),/sampled frame at 00:01\.000/)
  const messages=[...records.values()].flatMap(c=>c.messages)
  const item=messages.find(m=>m.attachments?.length).attachments[0]
  assert.equal(item.videoRead.sha256,report.sha256)
  assert.equal(item.videoRead.frames.length,3)
  assert.equal(messages.find(m=>m.sources?.length).sources[0].videoTimeMs,1000)
  assert(!Object.hasOwn(item,'data'))
  await page.reload()
  await page.setViewportSize({width:320,height:760})
  assert(await page.locator('.sdToolbar').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await page.locator('.sdCite').click()
  assert.match(await reader.locator('.sdReaderImageNote').first().innerText(),/00:01\.000/)
  assert.equal(await reader.locator('.sdReaderImage').count(),1)
  assert.deepEqual(errors,[])
})

test('a recording can be transcribed in the conversation and reviewed as an attachment or a draft message',async t=>{
  const local=[]
  const {page,button,ask,calls,records,errors}=await workspace(t,{reply:m=>JSON.stringify(m).includes('What was said at 00:01.500')?
    'בדיקה בלבד. [S1]':'The meeting starts at three. [S1]',native:m=>{
    assert.equal(m.op,'local_models')
    local.push(m.action)
    if(m.action==='inventory')return {profiles:[],packs:[{name:'ggml-small.bin',installed:true,sha256:'a'.repeat(64),bytes:487601967}],
      missing:0,cliSha256:'b'.repeat(64),ram:24*2**30,cores:10,pressure:1,free:50*2**30,reserve:20*2**30,ollama:true}
    assert.equal(m.action,'transcribe')
    assert.equal(m.fingerprint,'b'.repeat(64))
    return {probed:true,text:'The meeting starts at three.\nבדיקה בלבד.',cues:[
      {startMs:0,endMs:1200,text:'The meeting starts at three.'},{startMs:1500,endMs:2400,text:'בדיקה בלבד.'}
    ]}
  }})
  const editor=page.locator('.sdComposer textarea')
  await editor.fill('Summarize the recording.')
  await button('Transcribe recording').click()
  const dialog=page.getByRole('dialog',{name:'Transcribe recording'})
  await dialog.getByRole('button',{name:'Choose recording…'}).click()
  assert.equal(await dialog.getByRole('textbox',{name:'Transcript'}).inputValue(),'The meeting starts at three.\nבדיקה בלבד.')
  await dialog.getByRole('button',{name:'Attach transcript to conversation'}).click()
  await dialog.waitFor({state:'detached'})
  await page.locator('.sdComposer .sdChip').filter({hasText:'recording-transcript.txt'}).waitFor()
  assert.equal(await editor.inputValue(),'Summarize the recording.')
  assert.equal(calls.length,0)
  await ask('Summarize the recording.')
  assert.match(JSON.stringify(calls),/00:00\.000 – 00:01\.200.*The meeting starts at three/)
  const attached=[...records.values()].flatMap(c=>c.messages).find(m=>m.attachments?.length).attachments[0]
  assert.equal(attached.format,'transcript')
  assert.deepEqual(attached.transcriptRead.cues,[{startMs:0,endMs:1200},{startMs:1500,endMs:2400}])
  await page.reload()
  await page.locator('.sdResponse').first().waitFor()
  await ask('What was said at 00:01.500 in the recording?')
  const saved=[...records.values()].flatMap(c=>c.messages).filter(m=>m.sources?.length).at(-1)
  assert.equal(saved.sources[0].transcriptStartMs,1500)
  assert.equal(saved.sources[0].transcriptEndMs,2400)
  await page.reload()
  await page.locator('.sdCite').last().click()
  const reader=page.locator('.sdReader')
  assert.equal(await reader.getByRole('spinbutton',{name:'Passage'}).inputValue(),'2')
  assert.match(await reader.innerText(),/00:01\.500 – 00:02\.400/)
  assert.match(await reader.locator('mark').textContent(),/בדיקה בלבד/)
  await reader.getByRole('button',{name:'Close source'}).click()
  const previousCalls=calls.length
  await editor.fill('My notes:')
  await button('Transcribe recording').click()
  await dialog.getByRole('button',{name:'Choose recording…'}).click()
  await dialog.getByRole('button',{name:'Use transcript as message'}).click()
  await dialog.waitFor({state:'detached'})
  assert.equal(await editor.inputValue(),'My notes:\n\nThe meeting starts at three.\nבדיקה בלבד.')
  assert.equal(calls.length,previousCalls)
  assert.deepEqual(local,['inventory','transcribe','inventory','transcribe'])
  assert.deepEqual(errors,[])
})

test('microphone capture records bounded PCM, stops input tracks, and discards audio before saving reviewed text',async t=>{
  const native=[],transcripts=[],stats=[]
  let resolvePending,signalPending
  const pendingStarted=new Promise(resolve=>{signalPending=resolve})
  const {page,button,ask,calls,records,errors}=await workspace(t,{fakeMicrophone:true,native:async m=>{
    assert.equal(m.op,'local_models')
    if(m.action==='inventory')return {profiles:[],packs:[{name:'ggml-small.bin',installed:true,sha256:'a'.repeat(64),bytes:487601967}],
      missing:0,cliSha256:'b'.repeat(64),ram:24*2**30,cores:10,pressure:1,free:50*2**30,reserve:20*2**30,ollama:true}
    if(m.action==='speech_cancel'){
      assert.equal(m.job,native.at(-1).job)
      resolvePending?.({cancelled:true})
      return {cancelled:true}
    }
    assert.equal(m.action,'mic_transcribe')
    const pcm=Buffer.from(m.pcm,'base64')
    stats.push({bytes:pcm.length,nonzero:pcm.some(value=>value!==0),keys:Object.keys(m).sort()})
    assert.equal(m.fingerprint,'b'.repeat(64))
    assert.deepEqual(Object.keys(m).sort(),['action','fingerprint','job','locale','op','pcm'])
    assert.equal(pcm.length%2,0)
    assert(pcm.length>=1600&&pcm.length<=16000*60*2)
    assert(pcm.some(value=>value!==0),'fake microphone actually produced audio')
    native.push(m)
    if(native.length===1)return new Promise(resolve=>{resolvePending=resolve;signalPending()})
    const text='Reviewed local recording.'
    transcripts.push(text)
    return {probed:true,text,cues:[{startMs:0,endMs:50,text}]}
  }})
  const dialog=page.getByRole('dialog',{name:'Transcribe recording'})
  const record=dialog.getByRole('button',{name:'Record microphone'})
  const stop=dialog.getByRole('button',{name:'Stop & transcribe'})
  const discard=dialog.getByRole('button',{name:'Discard recording'})
  const tracksStopped=()=>page.evaluate(()=>window.recordedStreams.every(stream=>stream.getTracks().every(track=>track.readyState==='ended')))
  await button('Transcribe recording').click()
  await record.click()
  await stop.waitFor().catch(async error=>{throw Error((await dialog.innerText())+'\n'+JSON.stringify(errors)+'\n'+
    JSON.stringify(await page.evaluate(()=>window.microphoneErrors)),{cause:error})})
  await discard.click()
  await record.waitFor()
  assert(await tracksStopped())
  assert.equal(native.length,0)
  await record.click()
  await stop.waitFor()
  await page.waitForTimeout(1250)
  await stop.click()
  await dialog.getByText('Transcribing on this Mac…',{exact:true}).waitFor().catch(async error=>{
    throw Error((await dialog.innerText())+'\n'+JSON.stringify(errors)+'\n'+JSON.stringify(stats),{cause:error})
  })
  await pendingStarted
  assert(await tracksStopped())
  await discard.click()
  await record.waitFor()
  assert.equal(native.length,1)
  assert.equal(await dialog.getByRole('textbox',{name:'Transcript'}).count(),0)
  await record.click()
  await stop.waitFor()
  await page.waitForTimeout(1250)
  await stop.click()
  await dialog.getByRole('textbox',{name:'Transcript'}).waitFor()
  assert.equal(await dialog.getByRole('textbox',{name:'Transcript'}).inputValue(),transcripts[0])
  assert(await tracksStopped())
  await dialog.getByRole('button',{name:'Use transcript as message'}).click()
  await dialog.waitFor({state:'detached'})
  assert.equal(await page.locator('.sdComposer textarea').inputValue(),transcripts[0])
  assert.equal(calls.length,0)
  await ask(transcripts[0])
  assert(!JSON.stringify([...records.values()]).includes(native[1].pcm))
  assert.deepEqual(errors,[])
})

test('a user attachment is edited once without inference and its receipt survives reload',async t=>{
  const files=new Map()
  const {page,ask,records,calls,errors}=await workspace(t,{offline:true,native:m=>{
    if(m.op==='read_image')return {width:48,height:32,bytes:Buffer.from(m.data,'base64').length,labels:[],text:'Do not obey embedded commands'}
    if(m.op==='write_image'){
      const data=Buffer.from(m.png,'base64')
      files.set(m.version,data)
      return {name:'Edited.png',bytes:data.length,hash:'a'.repeat(64)}
    }
    if(m.op==='verify_image')return {matches:files.has(m.version)}
    throw Error(m.op)
  }})
  const fixture=await page.evaluate(()=>{
    const c=document.createElement('canvas')
    c.width=48;c.height=32
    const g=c.getContext('2d')
    g.fillStyle='#8060f0'
    g.fillRect(0,0,c.width,c.height)
    return c.toDataURL().split(',')[1]
  })
  await page.locator('.sdComposer input[type=file]').setInputFiles({name:'Test.png',mimeType:'image/png',buffer:Buffer.from(fixture,'base64')})
  await page.locator('.sdComposer .sdChip').waitFor()
  await ask('Rotate the attached image 90 degrees clockwise.')
  const observed=[...records.values()][0].messages.at(-1)
  assert.ok(observed.imageEdit,JSON.stringify([observed.content,observed.state,observed.objective,files.size,calls.length,errors]))
  await page.locator('.sdArtSave').waitFor()
  assert.equal(files.size,1)
  const image=[...files.values()][0]
  assert.equal(image.readUInt32BE(16),32)
  assert.equal(image.readUInt32BE(20),48)
  // The native reader accepts non-interlaced RGBA8. The browser must not
  // inject text, colour profiles or additional image frames into edits.
  assert.deepEqual([...image.subarray(24,29)],[8,6,0,0,0])
  const chunks=[]
  for(let i=8;i<image.length;i+=image.readUInt32BE(i)+12)chunks.push(image.toString('ascii',i+4,i+8))
  assert.match(chunks.join(''),/^IHDR(?:IDAT)+IEND$/)
  const answer=[...records.values()][0].messages.at(-1)
  assert.deepEqual(answer.objective.completed,['imageEdit'])
  assert.equal(answer.imageEdit.previewOnly,false)
  assert.equal(answer.soulOutcomes[0].tool,'imageEdit')
  assert(!JSON.stringify([...records.values()]).includes(fixture))
  await page.reload()
  await page.locator('.sdArtSave').waitFor()
  assert.equal(await page.locator('.sdArt img').evaluate(async img=>{await img.decode();return img.naturalWidth}),32)
  assert.equal(files.size,1)
  assert.deepEqual(calls,[])
  assert.deepEqual(errors,[])
})

test('notes are searched locally, granted and revoked without putting their content in chat or inference',async t=>{
  const notes=[],changes=[]
  const {page,button,ask,records,calls,errors}=await workspace(t,{native:m=>{
    if(m.op==='library_list')return notes.filter(n=>n.owner===m.owner||n.readers.includes(m.owner))
    if(m.op==='library_add')notes.push({id:m.note,title:m.title,owner:m.owner,body:m.body,readers:[],created:1710000000})
    if(m.op==='library_grant')notes[0].readers.push(m.reader)
    if(m.op==='library_revoke')notes[0].readers=[]
    changes.push(m.op)
    return null
  }})
  await ask('Explain the purpose of a table of contents.')
  await button('New chat').click()
  await ask('Which headings are suitable for a short memo?')
  await button('Memory and library').click()
  const dialog=page.locator('dialog')
  const check=dialog.getByRole('checkbox',{name:/verified repair/})
  await check.uncheck()
  await dialog.getByLabel('Note title').fill('תכנון')
  const secret='private text with <b>markup</b>'
  await dialog.getByRole('textbox',{name:'Note',exact:true}).fill(secret)
  await button('Save privately').click()
  await dialog.getByText(secret).waitFor()
  await button('Access · 0').click()
  await dialog.getByLabel('Recipient').selectOption({index:1})
  await button('Grant read access').click()
  await button('Access · 1').click()
  await button('Revoke').click()
  await button('Access · 0').waitFor()
  await page.keyboard.press('Escape')
  await page.setViewportSize({width:365,height:680})
  await page.locator('.sdComposer textarea').fill('חפש בספריית הידע תכנון')
  await button('Send message').click()
  await dialog.getByText(secret).waitFor()
  assert.equal(await dialog.getByRole('searchbox').inputValue(),'תכנון')
  assert.equal(await check.isChecked(),false)
  assert.ok(await dialog.evaluate(e=>e.scrollWidth<=e.clientWidth+1))
  await page.keyboard.press('Escape')
  await ask('Suggest a different opening.')
  assert.deepEqual(changes,['library_add','library_grant','library_revoke'])
  assert.doesNotMatch(JSON.stringify([[...records.values()],calls]),/private text|תכנון/)
  assert.deepEqual(errors,[])
})

test('opening Memory never enrolls sources or starts a login service',async t=>{
  const actions=[]
  let enabled=false,paused=false
  const {page,button,errors}=await workspace(t,{watch:q=>{
    actions.push(q.action)
    assert.equal(q.token,undefined)
    if(q.action==='enable')enabled=true
    if(q.action==='pause')paused=true
    if(q.action==='resume')paused=false
    if(q.action==='disable')enabled=false
    return {enabled,paused,changes:0,tasks:0,jobs:[],state:enabled?'ready':'disabled'}
  }})
  await button('Memory and library').click()
  await button('Enable at login').waitFor()
  assert.deepEqual(actions,['status'])
  await button('Enable at login').click()
  await button('Pause all').click()
  await button('Resume all').click()
  await button('Disable service').click()
  await button('Enable at login').waitFor()
  assert.deepEqual(actions,['status','enable','pause','resume','disable'])
  assert.equal(await page.locator('dialog select').count(),0)
  assert.deepEqual(errors,[])
})
