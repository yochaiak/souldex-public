import {before,after,test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {build} from 'vite'

const entry=fileURLToPath(new URL('../office-preview.tsx',import.meta.url))
const component=`
import './src/styles.css'
import './src/chat/Chat.css'
import {createRoot} from 'react-dom/client'
import {WritingPane} from './src/chat/Writing'
const he=navigator.language==='he-IL', locale=he?'he':'en'
const root=createRoot(document.getElementById('root'))
window.nativeCalls=[]
window.fileActions=[]
window.__TAURI_INTERNALS__={invoke:(command,{message})=>{
  window.nativeCalls.push([command,message])
  if(command!=='studio'||message.op!=='read_saved_office'||!window.officeRead)return Promise.reject(Error('studio_office_source'))
  return Promise.resolve(window.officeRead)
}}
Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}})
window.view=(doc)=>{
  const controller={active:{messages:[{role:'assistant',state:'done',writing:doc}]},busy:false,
    revealWriting:async (file,format)=>{window.fileActions.push([file.id,format??file.format]);return true}}
  root.render(<div className="sdChat" lang={locale} dir={he?'rtl':'ltr'} data-split="true">
    <div className="sdConversation"/>
    <div className="sdPreview"><WritingPane controller={controller} locale={locale} doc={doc}/></div></div>)
}
`
let assets,browser
before(async()=>{
  const {output}=await build({configFile:false,logLevel:'error',build:{write:false,minify:false,rollupOptions:{input:entry}},
    plugins:[{name:'office-test',resolveId:id=>id===entry?entry:undefined,load:id=>id===entry?component:undefined}]})
  assets=new Map(output.map(item=>['/'+item.fileName,item.code??item.source]))
  const css=output.find(item=>item.fileName.endsWith('.css')).fileName
  const js=output.find(item=>item.isEntry).fileName
  assets.set('/','<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/'+css+'"><div id="root"></div><script type="module" src="/'+js+'"></script>')
  browser=await chromium.launch(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'})
})
after(async()=>{await browser?.close()})

for(const he of [false,true])test('Office previews navigate slides and inspect cells without network '+(he?'RTL narrow':'desktop'),async t=>{
  const page=await browser.newPage({locale:he?'he-IL':'en-US',viewport:{width:he?320:1360,height:740},offline:true})
  const failed=[]
  page.on('pageerror',error=>failed.push(error.message))
  t.after(async()=>{await page.close();assert.deepEqual(failed,[])})
  page.setDefaultTimeout(5000)
  await page.route('**/*',route=>{
    const {origin,pathname}=new URL(route.request().url())
    if(origin!=='http://localhost'||!assets.has(pathname)){failed.push(pathname);return route.abort()}
    const contentType=pathname.endsWith('.css')?'text/css':pathname.endsWith('.js')?'application/javascript':'text/html'
    return route.fulfill({contentType,body:Buffer.from(assets.get(pathname))})
  })
  await page.goto('http://localhost/')
  const preview=await page.evaluate(()=>{
    const c=document.createElement('canvas')
    c.width=360;c.height=240
    c.getContext('2d').fillRect(0,0,360,240)
    return c.toDataURL('image/jpeg').split(',')[1]
  })
  const source='https://commons.wikimedia.org/wiki/File:'+'image-'.repeat(27)+'.jpg'
  const photo={title:'Photo',credit:'Credit',source,license:'CC BY 4.0',
    licenseUrl:'https://creativecommons.org/licenses/by/4.0/',width:360,height:240,data:preview}
  const title=he?'נתונים לקראת ההשקה':'Launch data'
  const body='## '+(he?'תוצאות':'Results')+'\n\n- A\n- B\n\n## '+(he?'מקורות':'Sources')+'\n\n[1] '+source
  const media={photos:[photo],chart:{title:'Metric',labels:['Jan','Feb'],values:[2,3],unit:'Count',source:'[1]'}}
  await page.evaluate(doc=>window.view(doc),{id:'deck',format:'pptx',title,body,media,name:title+'.pptx',officePreview:'generated'})
  const deck=page.locator('.sdDeck')
  await deck.locator('img').evaluate(img=>img.decode())
  assert.equal(await deck.locator('.sdDeckTitle h2').innerText(),title)
  assert.equal(await deck.locator('.sdDeckIndex button').count(),5)
  await deck.press(he?'ArrowLeft':'ArrowRight')
  assert.deepEqual(await deck.locator('.sdDeckBody p').allInnerTexts(),['A','B'])
  await deck.locator('.sdDeckNav button').last().click()
  assert.deepEqual(await deck.locator('.sdDeckChart [dir=ltr]').allInnerTexts(),['2','3'])
  await deck.getByText(he?'טקסט השקופית':'Slide text',{exact:true}).click()
  const chartTable=deck.getByRole('table',{name:'Metric'})
  assert.deepEqual(await chartTable.getByRole('columnheader').allInnerTexts(),[he?'קטגוריה':'Category','Count'])
  assert.deepEqual(await chartTable.getByRole('rowheader').allInnerTexts(),['Jan','Feb'])
  assert.deepEqual(await chartTable.getByRole('cell').allInnerTexts(),['2','3'])
  await deck.locator('select').selectOption('3')
  assert.equal(await deck.locator('.sdDeckBody p').textContent(),'[1] '+source)
  await deck.press('End')
  assert.ok((await deck.locator('.sdDeckCredits').textContent()).includes(source))
  assert.ok(await deck.evaluate(el=>el.scrollWidth<=el.clientWidth))

  const table='## '+title+'\n\n| Year | Net | Rate | ID |\n|---|---|---|---|\n| 2024 | 14 | 15% | 007 |\n| 2025 | -4 | 20% | 008 |\n| 2026 | | | 009 |\n\n| Note |\n|---|\n| =5+5 |'
  await page.evaluate(doc=>window.view(doc),{id:'book',format:'xlsx',title,body:table,name:title+'.xlsx',officePreview:'generated'})
  const book=page.locator('.sdWorkbook')
  const address=s=>book.locator('[data-address="'+s+'"]')
  const output=book.locator('output')
  assert.equal(await address('B10').innerText(),'10.00')
  await address('B10').click()
  assert.equal(await output.innerText(),'=SUM(B4:B6)')
  await address('B10').press(he?'ArrowLeft':'ArrowRight')
  assert.equal(await output.innerText(),'=IF(COUNT(B4:B6)=0,"",AVERAGE(B4:B6))')
  assert.equal(await address('C11').innerText(),'17.50%')
  assert.equal(await address('B11').innerText(),'')
  assert.equal(await address('E10').innerText(),'1')
  assert.equal(await address('D4').innerText(),'007')
  assert.equal(await book.locator('.sdSheetPlot button').count(),3)
  await book.locator('.sdSheetPlot button').nth(1).click()
  assert.equal(await output.innerText(),'-4')
  await book.locator('.sdSheetTabs button').nth(1).click()
  assert.equal(await address('A4').innerText(),'=5+5')
  assert.equal(await book.locator('.sdSheetPlot').count(),0)
  await book.locator('.sdSheetTabs button').last().click()
  assert.equal(await address('A1').innerText(),title)
  assert.ok(await book.evaluate(el=>el.scrollWidth<=el.clientWidth))

  // A previously generated file with the historical unmarked shape uses
  // the same receipt-grounded inspection as a historical exact revision.
  // Existing newly generated previews above remain unchanged.
  const legacy={id:'a'.repeat(32),owner:'b'.repeat(32),hash:'c'.repeat(64),bytes:420,
    format:'xlsx',title,name:'Legacy.xlsx',body:'## Misleading previous preview\n\n- STALE-BODY'}
  await page.evaluate(({doc,sections})=>{
    window.officeRead={bytes:doc.bytes,sections}
    window.view(doc)
  },{doc:legacy,sections:['Actual sheet\nB2: -4.25\tD2*: ','','תקציב\nA5: =1+1']})
  const verified=page.locator('.sdOfficeSource')
  await verified.locator('select').waitFor()
  assert.deepEqual(await page.evaluate(()=>window.nativeCalls),[['studio',{
    op:'read_saved_office',id:legacy.owner,version:legacy.id,hash:legacy.hash,format:'xlsx'}]])
  assert.equal(await verified.locator('tr[data-address=B2] td').innerText(),'-4.25')
  assert.doesNotMatch(await verified.innerText(),/STALE-BODY/)
  await page.locator('.sdWritingActions .sdCopy').click()
  assert.match(await page.evaluate(()=>window.copied),/B2: -4\.25/)
  assert.doesNotMatch(await page.evaluate(()=>window.copied),/STALE-BODY/)
  await page.locator('.sdWritingSave').click()
  await page.locator('.sdWritingActions .sdWritingShow').click()
  assert.deepEqual(await page.evaluate(()=>window.fileActions),[[legacy.id,'pdf'],[legacy.id,'xlsx']])
  await page.evaluate(doc=>{window.officeRead=undefined;window.view(doc)},{...legacy,id:'d'.repeat(32)})
  await verified.getByRole('alert').waitFor()
  assert.equal(await page.locator('.sdWritingActions .sdCopy').count(),0)
  assert.equal(await page.locator('.sdWritingSave').isEnabled(),false)
  assert.ok(await page.locator('.sdWritingActions .sdWritingShow').isEnabled())
})
