import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {readFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {chromium} from 'playwright'
import {build} from 'vite'

let browser,assets
before(async()=>{
  const {output}=await build({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,
    logLevel:'error',build:{write:false,minify:false}})
  assets=new Map(output.map(item=>['/'+item.fileName,item.code??item.source]))
  browser=await chromium.launch(process.env.CHROMIUM_BIN?
    {executablePath:process.env.CHROMIUM_BIN,headless:true}:{channel:'chrome',headless:true})
})
after(async()=>{await browser?.close()})

// No inference or file calls. A saved response must remain inspectable
// with just its local extraction even in a session with no model installed.
async function inspect(t,{he=false,stale=false,docx=false,web,webContent,photos,office,ocr=false,video=false}={}){
  const page=await browser.newPage({viewport:{width:he?320:1320,height:800},locale:he?'he-IL':'en-US'})
  const calls=[],errors=[],opened=[]
  page.setDefaultTimeout(5000)
  page.on('pageerror',e=>errors.push(e.message))
  t.after(async()=>{
    await page.close()
    assert.deepEqual(errors,[])
    assert(calls.every(x=>x==='studio.list'||x==='infer.models'||web&&x==='studio.web_open'||
      photos&&['studio.save','studio.web_photo'].includes(x)),calls.join(', '))
  })
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    const key=url.pathname==='/'?'/index.html':url.pathname
    if(url.origin!=='http://localhost'||!assets.has(key)){errors.push(key);return route.abort()}
    return route.fulfill({body:Buffer.from(assets.get(key)),contentType:key.endsWith('.js')?'application/javascript':
      key.endsWith('.css')?'text/css':key.endsWith('html')?'text/html':'application/octet-stream'})
  })
  const text=office==='xlsx'?'April\nA1: Revenue\tB2*: 64':he?'כל ערוץ מחזיק 64 בתים.':'Each channel holds 64 bytes of state.'
  const format=video?'video':office??(docx?'docx':'pdf')
  const name='SOUL.'+(video?'mp4':format)
  const file={name,format,text:['Intro','',stale?'Data changed':text,'End'].join('\f'),bytes:4650}
  const user={id:'question',role:'user',content:'Memory?',attachments:[file]}
  const answer={id:'answer',role:'assistant',state:'done',
    content:(he?'הנתון הוא 64 בתים':'It uses 64 bytes')+' [S1].\n\n`[S1]`',
    sources:[{message:user.id,attachment:0,name,format,section:2,start:0,text}]}
  if(ocr){file.pdfRead={ocrPages:[3],attemptedPages:[2,3],noTextPages:[2]};answer.sources[0].ocr=true}
  if(video){
    file.text=['First sample','Second sample',text,'Last sample'].join('\f')
    file.videoRead={durationMs:2000,sha256:'f'.repeat(64),audio:true,attempted:4,frames:[0,500,1000,1500].map(timeMs=>({timeMs}))}
    answer.sources[0].videoTimeMs=1000
    answer.sources[0].videoSha256=file.videoRead.sha256
  }
  if(web){
    delete user.attachments
    delete answer.sources
    answer.web=web
    answer.content=webContent??((he?'מקורות שונים תיעדו את הממצא':'Two independent sources reported the finding')+
      ' [S3] [S1] [S4].\n\n`[S1]` [Link](https://unverified.example/) ![Icon](https://unverified.example/img)'
    )
  }
  const chat={id:'saved',title:'Research',messages:[user,answer],versions:[],policy:'auto'}
  await page.exposeFunction('native',async(op,q)=>{
    calls.push(op+'.'+q.op)
    if(op==='studio'&&q.op==='list')return [chat]
    if(op==='infer'&&q.op==='models')return {models:[]}
    if(photos&&op==='studio'&&q.op==='save'){
      Object.assign(chat,q.chat,{rev:q.rev+1})
      return {rev:chat.rev}
    }
    if(photos&&op==='studio'&&q.op==='web_photo'){
      photos.push(q.value)
      const script=['commons.py','web-reader.py'].map(f=>readFileSync(new URL('../scripts/'+f,import.meta.url),'utf8')).join('\n')
      return JSON.parse(execFileSync('/opt/homebrew/bin/python3.14',['-IBS','-c',script],{
        input:JSON.stringify(q),encoding:'utf8',timeout:12000,maxBuffer:6*1024*1024,
        env:{HOME:'/nonexistent',LANG:'en_US.UTF-8'},cwd:'/'}))
    }
    if(web&&op==='studio'&&q.op==='web_open'){
      opened.push(q.value)
      if(q.value===web[1].url)throw Error('unavailable')
      return
    }
    throw Error('Unexpected native call')
  })
  await page.addInitScript(({he,id})=>{
    Object.defineProperty(navigator,'clipboard',{value:{writeText:s=>{window.copied=s}}})
    localStorage.setItem('ui_language',he?'he':'en')
    localStorage.setItem('conversation',id)
    window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(op,{message})=>window.native(op,message)}
  },{he,id:chat.id})
  await page.goto('http://localhost/')
  if(webContent===undefined){
    await page.locator('.sdResponse code').waitFor()
    assert.equal(await page.locator('.sdResponse code').innerText(),'[S1]')
  }else await page.locator('.sdResponse .sdCite').first().waitFor()
  return {page,text,opened,button:name=>page.getByRole('button',{name,exact:true})}
}

test('Hebrew scanned PDF citations identify the recognized page and report an empty neighboring page',async t=>{
  const {page,text,button}=await inspect(t,{he:true,ocr:true})
  const cite=page.locator('.sdCite')
  assert.match(await cite.getAttribute('title'),/עמוד 3 · OCR/)
  await cite.click()
  const reader=page.locator('.sdReader')
  assert.equal(await reader.locator('mark').textContent(),text)
  assert.match(await reader.locator('.sdReaderImageNote').textContent(),/זוהה ב־OCR/)
  await button('הקודם').click()
  assert.match(await reader.locator('.sdReaderImageNote').textContent(),/לא הניב טקסט קריא/)
  assert(await reader.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
})

test('Hebrew video citations show the original frame time and permit safe navigation',async t=>{
  const {page,text,button}=await inspect(t,{he:true,video:true})
  const cite=page.locator('.sdCite')
  assert.match(await cite.getAttribute('title'),/תמונה שנדגמה · 00:01\.000/)
  await cite.click()
  const reader=page.locator('.sdReader')
  assert.equal(await reader.locator('mark').textContent(),text)
  assert.match(await reader.locator('.sdReaderImageNote').first().innerText(),/00:01\.000/)
  await button('הקודם').click()
  assert.match(await reader.locator('.sdReaderImageNote').first().innerText(),/00:00\.500/)
  await reader.getByText('מזהה SHA-256 של קובץ המקור').click()
  assert.equal(await reader.locator('.sdVideoDigest code').textContent(),'f'.repeat(64))
  assert(await reader.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
})

const web=[
  {url:'https://journal.example.org/article?edition=2',title:'A journal article',text:'Research notes from the first source.'},
  {url:'https://archive.example.org/index',title:'Data archive',text:'An archive of observations.'},
  {url:'https://agency.example.org/report/'+('long/'.repeat(8)),title:'Annual report · דוח שנתי',
    text:'Detailed observation.\n\n<img src="https://other.example/"/>\n\nFurther analysis.'},
  {url:'https://bad:password@unsafe.example/',title:'Broken entry',text:'Unusable.'},
].map((entry,i)=>({...entry,retrievedAt:1700000000000+i*1000}))

for(const office of ['xlsx','pptx'])test('saved '+office+' citations reopen the original section with search and navigation',async t=>{
  const he=office==='pptx'
  const {page,text,button}=await inspect(t,{he,office})
  await page.locator('.sdCite').click()
  const reader=page.locator('.sdReader')
  assert.equal(await reader.locator('mark').textContent(),text)
  assert.equal(await reader.getByRole('spinbutton',{name:he?'שקופית':'Sheet'}).inputValue(),'3')
  assert.equal(await reader.locator('.sdReaderParagraph').count(),1)
  assert.match(await reader.locator('.sdReaderImageNote').textContent(),he?/טקסט השקופיות/:/saved formula result/)
  await button(he?'הבא':'Next').click()
  assert.equal(await reader.locator('.sdReaderParagraph').innerText(),'End')
  await reader.getByRole('textbox').fill('64')
  assert.equal(await reader.locator('mark').textContent(),'64')
  assert.ok(await reader.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
})

test('web answers retain local evidence, search and copy citations without opening remote content',async t=>{
  const {page,button,opened}=await inspect(t,{web})
  const cite=page.locator('.sdCite')
  assert.deepEqual(await cite.allInnerTexts(),['3','1'])
  assert.deepEqual(await page.locator('.sdWebNumber').allInnerTexts(),['1','3'])
  await page.locator('.sdResponse .sdMessageActions .sdCopy').click()
  await page.waitForFunction(()=>window.copied)
  const text=await page.evaluate(()=>window.copied)
  assert.ok(text.includes('[3] [1]'))
  assert.ok(text.includes(web[0].url)&&text.includes(web[2].url))
  assert.doesNotMatch(text,/password|archive\.example/)
  await page.locator('.sdResponse .sdLink').click()
  await page.waitForFunction(()=>window.copied==='https://unverified.example/')
  await cite.first().click()
  const reader=page.locator('.sdReader')
  assert.equal(await reader.locator('.sdWebHeading h2').innerText(),web[2].title)
  assert.match(await reader.locator('.sdReaderParagraph').innerText(),/<img src/)
  assert.equal(await reader.locator('img,a,iframe,script').count(),0)
  await button('Previous').click()
  assert.equal(await reader.locator('.sdWebAddress bdi').innerText(),web[1].url)
  await page.getByRole('textbox',{name:'Find in sources'}).fill('Research notes')
  assert.equal(await reader.locator('mark').innerText(),'Research notes')
  assert.equal(await reader.locator('.sdWebAddress bdi').innerText(),web[0].url)
  await button('Back to selected source').click()
  await reader.getByRole('button',{name:'Close source'}).click()
  await button('All pages reviewed (3)').click()
  assert.deepEqual(await page.locator('.sdWebNumber').allInnerTexts(),['1','2','3'])
  assert.deepEqual(opened,[])
  await button('Open in browser · archive.example.org').click()
  await page.locator('.sdWebError').waitFor()
  await page.reload()
  await page.locator('.sdWebSource').first().click()
  await reader.locator('.sdWebOpen').click()
  await page.waitForFunction(()=>!document.querySelector('.sdReader .sdWebOpen').disabled)
  assert.deepEqual(opened,[web[1].url,web[0].url])
})

test('a reviewed disagreement retains both clickable sources and the exact quotations after reopening',async t=>{
  const {output}=await build({configFile:false,logLevel:'error',build:{write:false,minify:false,rollupOptions:{
    input:'src/chat/research.ts',preserveEntrySignatures:'strict',output:{format:'es'}}}})
  const {reviewedWebAnswer}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))
  const sources=web.slice(0,3).map((entry,i)=>({...entry,text:[
    'המכשיר החדש זמין.','המכשיר החדש לא זמין.','המכשיר הישן זמין.'][i]}))
  const content=reviewedWebAnswer('המכשיר החדש זמין [S1] [S3].',sources,'he')
  const {page,opened}=await inspect(t,{he:true,web:sources,webContent:content})
  assert.match(await page.locator('.sdResponse').innerText(),/ניסוחים מנוגדים במקורות/)
  assert.deepEqual(await page.locator('.sdCite').allInnerTexts(),['1','1','2'])
  assert.deepEqual(await page.locator('.sdWebNumber').allInnerTexts(),['1','2'])
  await page.locator('.sdCite').last().click()
  assert.match(await page.locator('.sdReaderParagraph').innerText(),/המכשיר החדש לא זמין/)
  assert.equal(await page.locator('.sdWebAddress bdi').innerText(),sources[1].url)
  await page.reload()
  await page.locator('.sdCite').last().waitFor()
  await page.locator('.sdResponse .sdMessageActions .sdCopy').click()
  await page.waitForFunction(()=>window.copied)
  const copied=await page.evaluate(()=>window.copied)
  assert.match(copied,/המכשיר החדש לא זמין/)
  assert.ok(copied.includes(sources[0].url)&&copied.includes(sources[1].url))
  assert.ok(!copied.includes(sources[2].url))
  assert.deepEqual(opened,[])
})

test('a no-model image request retrieves and decodes a Commons JPEG and reopens offline',
  {skip:!process.env.SOULDEX_LIVE_COMMONS},async t=>{
    const photos=[]
    const {page}=await inspect(t,{he:true,photos})
    page.setDefaultTimeout(18000)
    const input=page.locator('.sdComposer textarea')
    await input.fill('תראה לי תמונה של פינגווין')
    await page.locator('.sdResearchNotice').getByText(/Wikimedia Commons/).waitFor()
    await input.press('Enter')
    const image=page.locator('.sdPhoto .sdArtOpen img')
    await image.waitFor()
    const saved=await image.evaluate(async img=>{await img.decode();return[img.naturalWidth,img.naturalHeight,img.alt]})
    assert.ok(saved[0]>=120&&saved[1]>=120)
    assert.match(await page.locator('.sdPhoto figcaption').innerText(),/CC BY|CC0|Public domain/)
    await image.click()
    await page.locator('.sdPhoto dialog[open]').waitFor()
    await page.keyboard.press('Escape')
    assert.ok(await page.locator('.sdPhoto').evaluate(el=>el.scrollWidth<=el.clientWidth))
    await page.reload()
    await image.waitFor()
    assert.deepEqual(await image.evaluate(async img=>{await img.decode();return[img.naturalWidth,img.naturalHeight,img.alt]}),saved)
    assert.deepEqual(photos,['פינגווין'])
  })

test('Hebrew web citations retain focus and fit a 320px window, including long URLs',async t=>{
  const {page,button,opened}=await inspect(t,{he:true,web})
  const fits=el=>el.scrollWidth<=el.clientWidth
  assert.ok(await page.locator('.sdWebSources').evaluate(fits))
  await page.locator('.sdCite').first().press('Enter')
  await page.locator('.sdWebHeading').waitFor()
  assert.ok(await page.locator('.sdReaderScroll').evaluate(fits))
  assert.equal(await page.locator('.sdWebAddress bdi').innerText(),web[2].url)
  await button('סגירת המקור').click()
  await page.waitForFunction(()=>document.activeElement?.classList.contains('sdCite'))
  assert.deepEqual(opened,[])
})

test('inline citation opens the matching PDF page, survives search, blank pages and reload',async t=>{
  const {page,text,button}=await inspect(t)
  const cite=page.locator('.sdCite')
  assert.equal(await cite.count(),1)
  await cite.click()
  const mark=page.locator('.sdReader mark')
  assert.equal(await mark.innerText(),text)
  await button('Previous').click()
  assert.match(await page.locator('.sdReaderPaper').innerText(),/No readable text/)
  await page.locator('.sdReaderNav input').fill('4')
  await page.locator('.sdReaderNav input').press('Enter')
  assert.match(await page.locator('.sdReaderPaper').innerText(),/End/)
  const field=page.getByRole('textbox',{name:'Find in document'})
  await field.fill('Intro')
  assert.equal(await mark.innerText(),'Intro')
  await button('Back to cited passage').click()
  assert.equal(await mark.innerText(),text)
  await page.keyboard.press('Escape')
  await page.locator('.sdReader').waitFor({state:'detached'})
  await page.reload()
  await page.locator('.sdSourceLink').click()
  assert.equal(await mark.innerText(),text)
})

test('a stale offset cannot become a citation or jump to nearby text',async t=>{
  const {page}=await inspect(t,{stale:true})
  assert.equal(await page.locator('.sdCite,.sdSourceLink').count(),0)
  await page.locator('.sdAttachmentOpen').click()
  assert.equal(await page.locator('.sdReader mark').count(),0)
  assert.match(await page.locator('.sdReaderPaper').innerText(),/Intro/)
})

test('a Hebrew Word passage is readable on a narrow screen, including keyboard focus and dismissal',async t=>{
  const {page,text,button}=await inspect(t,{he:true,docx:true})
  await page.locator('.sdCite').press('Enter')
  assert.equal(await page.locator('.sdReader mark').innerText(),text)
  assert.match(await page.locator('.sdReaderMeta').innerText(),/פסקה 3/)
  assert.equal(await page.locator('.sdReader').evaluate(el=>el.scrollWidth<=el.clientWidth),true)
  await button('סגירת המקור').click()
  await page.locator('.sdReader').waitFor({state:'detached'})
  await page.waitForFunction(()=>document.activeElement?.classList.contains('sdCite'))
})
