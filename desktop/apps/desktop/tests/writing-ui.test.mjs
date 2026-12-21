import {after, before, test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {build} from 'vite'

// Build only the chat document components. No service, saved chat or native app.
const code=`
import './src/styles.css'
import './src/chat/Chat.css'
import {WritingCard,WritingPane} from './src/chat/Writing'
import {useState} from 'react'
import {createRoot} from 'react-dom/client'
const he=navigator.language==='he-IL'
const title=he?'הצעת עבודה לתכנון שירות התמיכה':'Customer support plan'
const body=he?'## תחומי אחריות\\n\\n**מענה טלפוני** לפי סדר העדיפויות.':'## Responsibilities\\n\\n**Phone support** during business hours.'
const root={id:'first',format:'docx',bytes:14231,title,name:title+'.docx',owner:'origin',body}
const docs=[root,{...root,id:'unrelated'}, {...root,id:'second',owner:'here',parent:root.id,format:'pdf',name:title+'.pdf'},
  {...root,id:'third',owner:'here',parent:root.id,title:title+' 🎯 '.repeat(40),body:body+
  '\\n\\n| Task | Owner | Due |\\n|---|---|---|\\n| Support | Dana | 2026 |\\n\\n![Image](https://invalid.test/img)'}]
window.calls=[]
Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}})
function Frame(){
  const [current,open]=useState()
  const c={busy:false,active:{messages:docs.map(writing=>({role:'assistant',writing,state:'done'}))},
    showWriting:id=>open(docs.find(d=>d.id===id)),togglePreview:()=>open(undefined),
    revealWriting:async(doc,format)=>{window.calls.push([docs.indexOf(doc),format??doc.format]);return !window.fail}}
  const props={controller:c,locale:he?'he':'en'}
  return <div className="sdChat" dir={he?'rtl':'ltr'} data-split={!!current}>
    <div className="sdConversation"><div className="sdStage"><div className="sdThread"><article className="sdResponse">
      <WritingCard {...props} doc={root}/>
    </article></div></div></div>
    {current&&<div className="sdPreview"><WritingPane {...props} doc={current}/></div>}
  </div>
}
createRoot(document.querySelector('#root')).render(<Frame/>)
`
let browser,assets
before(async()=>{
  const entry=fileURLToPath(new URL('../writing-test.tsx',import.meta.url))
  const bundle=await build({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,logLevel:'error',
    plugins:[{name:'memory-only',resolveId:id=>id===entry?entry:undefined,load:id=>id===entry?code:undefined}],
    build:{write:false,minify:false,rollupOptions:{input:entry}}})
  assets=new Map(bundle.output.map(a=>['/'+a.fileName,a.code??a.source]))
  const css=bundle.output.find(a=>a.fileName.endsWith('.css'))
  const js=bundle.output.find(a=>a.isEntry)
  assets.set('/','<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/'+css.fileName+
    '"><div id="root"></div><script type="module" src="/'+js.fileName+'"></script>')
  browser=await chromium.launch(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'})
})
after(async()=>{await browser?.close()})

for(const he of [false,true])test('document preview, alternate export and linked branch selection '+(he?'320px RTL':'desktop'),async t=>{
  const page=await browser.newPage({locale:he?'he-IL':'en-US',viewport:{width:he?320:1360,height:800},offline:true})
  t.after(()=>page.close())
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  page.setDefaultTimeout(4000)
  await page.route('**/*',route=>{
    const {origin,pathname}=new URL(route.request().url())
    if(origin!=='https://writing.invalid'||!assets.has(pathname)){
      errors.push(pathname)
      return route.abort()
    }
    return route.fulfill({body:Buffer.from(assets.get(pathname)),contentType:pathname==='/'?'text/html':
      pathname.endsWith('.js')?'application/javascript':pathname.endsWith('.css')?'text/css':'application/octet-stream'})
  })
  await page.goto('https://writing.invalid/')
  const card=page.locator('.sdWritingCard')
  assert.match(await card.innerText(),/DOCX · 15 KB/)
  await card.locator('.sdWritingShow').click()
  await card.locator('.sdWritingOpen').click()
  const view=page.locator('.sdWritingPane')
  const paper=view.locator('.sdWritingPaper')
  const selector=view.locator('.sdWritingDrafts')
  assert.equal(await paper.locator('strong').innerText(),he?'מענה טלפוני':'Phone support')
  await view.locator('.sdCopy').first().click()
  const copied=await page.evaluate(()=>window.copied)
  assert.ok(copied.includes(await paper.locator('h1').innerText()))
  assert.doesNotMatch(copied,/\*\*|##/)
  await view.locator('.sdWritingSave').click()
  assert.deepEqual(await selector.locator('option').evaluateAll(list=>list.map(el=>el.value)),['first','second','third'])
  await selector.selectOption('second')
  assert.equal(await view.locator('.sdWritingSave').getAttribute('aria-label'),he?'שמירה כ־Word':'Save as Word')
  await page.evaluate(()=>window.fail=true)
  await view.locator('.sdWritingShow').click()
  await view.getByRole('alert').waitFor()
  await selector.selectOption('third')
  await paper.locator('table').waitFor()
  assert.equal(await view.getByRole('alert').count(),0)
  assert.equal(await paper.locator('img').count(),0)
  assert.equal(await page.evaluate(()=>['.sdWritingPane','.sdWritingPaper','.sdWritingBar','.sdWritingScroll'].every(s=>{
    const el=document.querySelector(s)
    return el.clientWidth>0&&el.scrollWidth<=el.clientWidth
  })),true)
  assert.deepEqual(await page.evaluate(()=>window.calls),[[0,'docx'],[0,'pdf'],[2,'pdf']])
  await view.locator('.sdWritingClose').click()
  await card.waitFor()
  assert.equal(await view.count(),0)
  assert.deepEqual(errors,[])
})
