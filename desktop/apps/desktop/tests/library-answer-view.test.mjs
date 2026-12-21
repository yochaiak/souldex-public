import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {build} from 'vite'

let browser,script,css
before(async()=>{
  const entry='library-answer-view'
  const {output}=await build({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,logLevel:'error',
    plugins:[{name:entry,resolveId:id=>id===entry?'\0'+id:undefined,
      load(id){
        if(id==='\0'+entry)return [
          "import '/src/styles.css'; import '/src/chat/Chat.css'; import '/src/chat/Library.css'",
          "import {createElement as h} from 'react'; import {createRoot} from 'react-dom/client'",
          "import {LibraryAnswer} from '/src/chat/LibraryAnswerView.tsx'",
          "const root=createRoot(document.getElementById('app')); window.renderLibrary=(props,copies=1)=>root.render(Array.from({length:copies},(_,key)=>h('article',{key,className:'sdResponse'},h(LibraryAnswer,props))))"
        ].join('\n')
      }}],build:{write:false,cssCodeSplit:false,rollupOptions:{input:entry,output:{format:'iife'}}}})
  script=output.find(r=>r.isEntry).code
  css=output.find(r=>r.fileName.endsWith('.css')).source
  browser=await chromium.launch(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome',headless:true})
})
after(async()=>{await browser?.close()})

async function open(t,locale='en'){
  const page=await browser.newPage({offline:true,viewport:{width:locale==='he'?320:950,height:720}})
  page.setDefaultTimeout(5000)
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  const network=[]
  await page.route('**/*',route=>{network.push(route.request().url());return route.abort()})
  await page.setContent('<div class="sdChat" lang="'+locale+'" dir="'+(locale==='he'?'rtl':'ltr')+'">'+
    '<main class="sdConversation"><button type="button" id="outside">Other control</button>'+
    '<div class="sdScroller"><div class="sdThread" id="app"></div></div></main></div>')
  await page.addStyleTag({content:css})
  await page.addScriptTag({content:script})
  t.after(async()=>{await page.close();assert.deepEqual(network,[]);assert.deepEqual(errors,[])})
  return page
}

test('linked library sources recheck access before opening and never show a prior owner row',{timeout:30000},async t=>{
  const page=await open(t)
  const owner='a'.repeat(32),other='b'.repeat(32),id='c'.repeat(32),answer='d'.repeat(32)
  await page.evaluate(({owner,other,id,answer})=>{
    window.calls=[]
    window.revoked=false
    window.selection='expanded'
    window.libraryIPC=async(cmd,m)=>{
      if(cmd!=='studio'||m.op!=='library_answer_get'||m.answer!==answer)throw Error('unexpected')
      window.calls.push(m.owner)
      if(m.owner===other)return new Promise((_,reject)=>{window.rejectOwner=()=>reject(Error('library_expired'))})
      if(m.owner!==owner||window.revoked)throw Error('library_expired')
      return {body:'Allow three working days. [S1]',mode:'synthesis',matched:1,selection:window.selection,
        sources:[{id,owner,title:'Delivery policy',body:'At least 3 working days.',quote:'At least 3 working days.',created:1}]}
    }
    window.__TAURI_INTERNALS__={invoke:(cmd,{message})=>window.libraryIPC(cmd,message)}
  },{owner,other,id,answer})
  const props={owner,answer,chats:[],locale:'en'}
  await page.evaluate(props=>window.renderLibrary(props),props)
  await page.getByText('Locally translated or reformulated search',{exact:false}).waitFor()
  const source=page.locator('details')
  assert.equal(await source.getAttribute('open'),null)
  await page.getByRole('button',{name:'Open note source 1'}).click()
  await page.locator('details[open] p').waitFor()
  await source.locator('summary:focus').waitFor()
  assert.deepEqual(await page.evaluate(()=>window.calls),[owner,owner])
  await source.locator('summary').click()
  assert.equal(await source.getAttribute('open'),null)
  await source.locator('summary').click()
  await page.locator('details[open]').waitFor()
  await source.locator('summary:focus').waitFor()
  assert.deepEqual(await page.evaluate(()=>window.calls),[owner,owner,owner])
  await page.evaluate(props=>window.renderLibrary({...props,owner:'b'.repeat(32)}),props)
  await page.getByText('Checking current note access…').waitFor()
  assert.equal(await page.locator('details').count(),0)
  await page.waitForFunction(()=>!!window.rejectOwner)
  await page.evaluate(()=>window.rejectOwner())
  await page.getByText('This linked answer is no longer available.',{exact:false}).waitFor()
  await page.evaluate(props=>{window.selection='followup';window.renderLibrary({...props,locale:'he'})},props)
  await page.getByText('בדיקה חוזרת של ההערות הקודמות',{exact:false}).waitFor()
  await page.evaluate(()=>{window.revoked=true;window.dispatchEvent(new Event('souldex-library-changed'))})
  await page.getByText('התשובה המקושרת אינה זמינה עוד.',{exact:false}).waitFor()
  assert.equal(await page.locator('details').count(),0)
})

async function focusFixture(t,locale='en',copies=1){
  const page=await open(t,locale)
  const owner='a'.repeat(32),answer='d'.repeat(32),other='b'.repeat(32)
  await page.evaluate(({owner,answer,other,locale})=>{
    const he=locale==='he'
    const row={body:he?'בדקו את התנאים [S1] ואת המועדים [S2].':'Check the terms [S1] and dates [S2].',
      mode:'synthesis',matched:2,sources:[
        {id:'c'.repeat(32),owner,title:he?'תנאים ללקוח':'Customer terms',body:'Authorized terms excerpt.',created:1},
        {id:'e'.repeat(32),owner:other,title:he?'סקירת מועדי משלוח ותנאים מסחריים ארוכים לשנת 2026':'Delivery schedule',
          body:'Authorized date excerpt.',quote:'Authorized date excerpt.',created:2}
      ]}
    window.calls=[]
    window.pending=[]
    window.hold=false
    window.libraryIPC=(cmd,m)=>{
      if(cmd!=='studio'||m.op!=='library_answer_get'||m.answer!==answer)throw Error('unexpected')
      window.calls.push(m.owner)
      if(window.hold||m.owner!==owner)return new Promise((resolve,reject)=>window.pending.push({
        resolve:()=>resolve(structuredClone(row)),
        mismatch:()=>resolve({...structuredClone(row),sources:[row.sources[0],{...row.sources[1],id:'f'.repeat(32)}]}),
        reject:()=>reject(Error('library_expired'))
      }))
      return Promise.resolve(structuredClone(row))
    }
    window.__TAURI_INTERNALS__={invoke:(cmd,{message})=>window.libraryIPC(cmd,message)}
  },{owner,answer,other,locale})
  const props={owner,answer,chats:[],locale}
  await page.evaluate(({props,copies})=>window.renderLibrary(props,copies),{props,copies})
  const panels=page.locator('.sdLibraryAnswer')
  await panels.first().locator('details').first().waitFor()
  await panels.last().locator('details').first().waitFor()
  return {page,panels,props}
}

for(const locale of ['en','he'])test('library citation rechecks restore keyboard focus to the exact receipt in '+locale,async t=>{
  const {page,panels}=await focusFixture(t,locale,2)
  const he=locale==='he',first=panels.first(),second=panels.last()
  const note=second.locator('details[data-library-source="2"]')
  await page.evaluate(()=>{window.hold=true})
  await second.getByRole('button',{name:he?/פתיחת מקור 2/:/Open note source 2/}).press('Enter')
  await second.getByRole('status').waitFor()
  assert.ok(await second.getByRole('status').evaluate(x=>document.activeElement===x))
  assert.equal(await second.locator('details').count(),0)
  assert.doesNotMatch(await second.innerText(),/Authorized date excerpt/)
  assert.equal(await first.locator('details').count(),2)
  await page.waitForFunction(()=>window.pending.length===1)
  await page.evaluate(()=>window.pending[0].resolve())
  await note.locator('summary:focus').waitFor()
  assert.ok(await note.locator('p').isVisible())
  assert.equal(await note.locator('p').textContent(),'Authorized date excerpt.')
  assert.equal(await first.locator('details[open]').count(),0)
  assert.equal(await second.locator('details[open]').count(),1)
  assert.equal(await page.evaluate(()=>window.calls.length),3)
  assert.ok(await note.locator('summary bdi[dir=ltr]').first().textContent()==='[S2]')
  assert.ok(await second.evaluate(x=>x.scrollWidth<=x.clientWidth+1))
  // Reopening a manually collapsed note also rechecks. Moving to another
  // control while the read is pending must retain that control's focus.
  await note.locator('summary').press('Enter')
  assert.equal(await note.getAttribute('open'),null)
  await note.locator('summary').press('Enter')
  await second.getByRole('status').waitFor()
  await page.locator('#outside').focus()
  await page.waitForFunction(()=>window.pending.length===2)
  await page.evaluate(()=>window.pending[1].resolve())
  await note.locator('p:visible').waitFor()
  assert.ok(await page.locator('#outside').evaluate(x=>x===document.activeElement))
  assert.equal(await first.locator('details[open]').count(),0)
})

test('library citation access changes supersede in-flight reads and retain the unavailable status focus',async t=>{
  const {page,panels}=await focusFixture(t)
  const panel=panels.first()
  await page.evaluate(()=>{window.hold=true})
  await panel.getByRole('button',{name:/Open note source 2/}).press('Enter')
  await panel.getByRole('status').waitFor()
  await page.waitForFunction(()=>window.pending.length===1)
  await page.evaluate(()=>window.dispatchEvent(new Event('souldex-library-changed')))
  await page.waitForFunction(()=>window.pending.length===2)
  await page.evaluate(async()=>{window.pending[0].resolve();await new Promise(requestAnimationFrame)})
  assert.equal(await panel.locator('details').count(),0)
  assert.ok(await panel.getByRole('status').evaluate(x=>document.activeElement===x))
  await page.evaluate(()=>window.pending[1].reject())
  await panel.getByText(/This linked answer is no longer available/).waitFor()
  assert.equal(await panel.locator('details').count(),0)
  assert.ok(await panel.getByRole('status').evaluate(x=>document.activeElement===x))
})

test('library citation does not disclose or focus another note or conversation on a late access reply',async t=>{
  const {page,panels,props}=await focusFixture(t)
  const panel=panels.first()
  await page.evaluate(()=>{window.hold=true})
  await panel.getByRole('button',{name:/Open note source 2/}).press('Enter')
  await page.waitForFunction(()=>window.pending.length===1)
  await page.evaluate(()=>window.pending[0].mismatch())
  await panel.getByText(/This linked answer is no longer available/).waitFor()
  assert.equal(await panel.locator('details').count(),0)
  await page.evaluate(()=>{window.hold=false;window.dispatchEvent(new Event('souldex-library-changed'))})
  await panel.getByRole('button',{name:/Open note source 2/}).waitFor()
  await page.evaluate(()=>{window.hold=true})
  await panel.getByRole('button',{name:/Open note source 2/}).press('Enter')
  await page.waitForFunction(()=>window.pending.length===2)
  await page.evaluate(props=>window.renderLibrary({...props,owner:'b'.repeat(32)}),props)
  await page.waitForFunction(()=>window.pending.length===3)
  await page.locator('#outside').focus()
  await page.evaluate(async()=>{window.pending[1].resolve();await new Promise(requestAnimationFrame)})
  assert.equal(await panel.locator('details').count(),0)
  assert.ok(await page.locator('#outside').evaluate(x=>x===document.activeElement))
  await page.evaluate(()=>window.pending[2].reject())
  await panel.getByText(/This linked answer is no longer available/).waitFor()
  assert.ok(await page.locator('#outside').evaluate(x=>x===document.activeElement))
})

async function copyFixture(t,{locale='en',mode='synthesis',copies=1}={}){
  const page=await open(t,locale)
  const owner='a'.repeat(32),other='b'.repeat(32),answer='d'.repeat(32),he=locale==='he'
  const title=he?'מועדי המשלוח':'Delivery schedule'
  const quote=he?'לפחות שלושה ימי עבודה.':'At least 3 working days.'
  const body=mode==='evidence'?(he?'ההערות המתאימות מוצגות למטה.':'Matching notes are shown below.'):
    (he?'יש להמתין שלושה ימי עבודה. [S2]':'Allow at least three working days. [S2]')
  const row={body,mode,matched:2,sources:[
    {id:'c'.repeat(32),owner,title:'Uncited note',body:'Uncited private note content.',created:1},
    {id:'e'.repeat(32),owner:other,title,body:quote+'\nAdditional private note detail.',
      ...(mode==='synthesis'?{quote}:{}),created:2}
  ]}
  await page.evaluate(({owner,answer,row})=>{
    window.calls=[]
    window.pending=[]
    window.hold=false
    window.clipboardCalls=[]
    window.copied=[]
    window.fallbacks=[]
    window.clipboardMode='ok'
    window.libraryIPC=(cmd,m)=>{
      if(cmd!=='studio'||m.op!=='library_answer_get'||m.answer!==answer)throw Error('unexpected')
      window.calls.push(m.owner)
      if(window.hold||m.owner!==owner)return new Promise((resolve,reject)=>window.pending.push({
        resolve:()=>resolve(structuredClone(row)),
        mismatch:()=>resolve({...structuredClone(row),body:row.body+' Altered result.'}),
        reject:()=>reject(Error('library_expired'))
      }))
      return Promise.resolve(structuredClone(row))
    }
    window.__TAURI_INTERNALS__={invoke:(cmd,{message})=>window.libraryIPC(cmd,message)}
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{
      window.clipboardCalls.push(value)
      if(window.clipboardMode==='failed')throw Error('Clipboard unavailable')
      if(window.clipboardMode==='hold')await new Promise((resolve,reject)=>{
        window.completeClipboard=resolve
        window.rejectClipboard=()=>reject(Error('Clipboard unavailable'))
      })
      window.copied.push(value)
    }}})
    document.execCommand=cmd=>{
      if(cmd!=='copy')throw Error('unexpected clipboard command')
      const value=document.querySelector('.sdClipboard')?.value
      window.fallbacks.push(value)
      window.copied.push(value)
      return true
    }
  },{owner,answer,row})
  const props={owner,answer,chats:[],locale}
  await page.evaluate(({props,copies})=>window.renderLibrary(props,copies),{props,copies})
  const panels=page.locator('.sdLibraryAnswer')
  const button=panels.last().getByRole('button',{name:he?'העתקת התשובה והמקורות':'Copy answer and sources',exact:true})
  await button.waitFor()
  const expected=[body,he?'מקורות':'Sources',...(mode==='evidence'?['[S1] '+row.sources[0].title+'\n'+row.sources[0].body]:[]),
    '[S2] '+title+'\n'+(mode==='evidence'?row.sources[1].body:quote)].join('\n\n')
  return {page,panels,props,row,button,expected}
}

for(const locale of ['en','he'])test('library answer copy rechecks the current receipt and includes cited quotes only '+locale,async t=>{
  const {page,panels,button,expected}=await copyFixture(t,{locale,copies:2}),he=locale==='he'
  const second=panels.last(),first=panels.first()
  assert.deepEqual(await page.evaluate(()=>window.clipboardCalls),[])
  await page.evaluate(()=>{window.hold=true})
  await button.press('Enter')
  await second.getByText(he?'בדיקת הגישה להערות לפני העתקה…':'Checking note access before copying…',{exact:true}).waitFor()
  assert.ok(await second.getByRole('status').evaluate(el=>el===document.activeElement))
  assert.equal(await second.locator('details').count(),0)
  assert.equal(await first.locator('details').count(),2)
  assert.deepEqual(await page.evaluate(()=>window.clipboardCalls),[])
  await page.waitForFunction(()=>window.pending.length===1)
  await page.evaluate(()=>window.pending[0].resolve())
  await second.getByRole('status').getByText(he?'התשובה והמקורות הועתקו':'Answer and sources copied',{exact:true}).waitFor()
  assert.deepEqual(await page.evaluate(()=>window.copied),[expected])
  assert.doesNotMatch(expected,/Uncited private note content|Additional private note detail/)
  assert.equal(await first.getByRole('status').count(),0)
  assert.ok(await button.evaluate(el=>el===document.activeElement))
  assert.equal(await page.evaluate(()=>window.calls.length),3)
  assert.ok(await second.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
})

test('library answer copy includes the displayed evidence notes and safely uses the existing clipboard fallback',async t=>{
  const {page,panels,button,expected}=await copyFixture(t,{mode:'evidence'})
  await page.evaluate(()=>{window.clipboardMode='failed'})
  await button.click()
  await panels.first().getByRole('status').getByText('Answer and sources copied',{exact:true}).waitFor()
  const copied=await page.evaluate(()=>({values:window.copied,fallbacks:window.fallbacks,calls:window.calls}))
  assert.deepEqual(copied.values,[expected])
  assert.deepEqual(copied.fallbacks,[expected])
  assert.equal(copied.calls.length,2)
  assert.match(expected,/Uncited private note content/)
  assert.match(expected,/Additional private note detail/)
})

test('library answer copy cannot export a changed receipt or an obsolete permission read',async t=>{
  const {page,panels,button}=await copyFixture(t)
  const panel=panels.first()
  await page.evaluate(()=>{window.hold=true})
  await button.press('Enter')
  await page.waitForFunction(()=>window.pending.length===1)
  await page.evaluate(()=>window.pending[0].mismatch())
  await panel.getByText(/This linked answer is no longer available/).waitFor()
  assert.equal(await panel.locator('details').count(),0)
  assert.deepEqual(await page.evaluate(()=>window.clipboardCalls),[])
  await page.evaluate(()=>{window.hold=false;window.dispatchEvent(new Event('souldex-library-changed'))})
  await button.waitFor()
  await page.evaluate(()=>{window.hold=true})
  await button.press('Enter')
  await page.waitForFunction(()=>window.pending.length===2)
  await page.evaluate(()=>window.dispatchEvent(new Event('souldex-library-changed')))
  await page.waitForFunction(()=>window.pending.length===3)
  await page.evaluate(async()=>{window.pending[1].resolve();await new Promise(requestAnimationFrame)})
  assert.deepEqual(await page.evaluate(()=>window.clipboardCalls),[])
  await page.evaluate(()=>window.pending[2].reject())
  await panel.getByText(/This linked answer is no longer available/).waitFor()
  assert.equal(await panel.locator('details').count(),0)
  assert.equal(await button.count(),0)
  assert.deepEqual(await page.evaluate(()=>window.copied),[])
})

test('library answer copy does not export a late read after switching conversation',async t=>{
  const {page,panels,button,props}=await copyFixture(t)
  await page.evaluate(()=>{window.hold=true})
  await button.press('Enter')
  await page.waitForFunction(()=>window.pending.length===1)
  await page.evaluate(props=>window.renderLibrary({...props,owner:'b'.repeat(32)}),props)
  await page.waitForFunction(()=>window.pending.length===2)
  await page.locator('#outside').focus()
  await page.evaluate(async()=>{window.pending[0].resolve();await new Promise(requestAnimationFrame)})
  assert.deepEqual(await page.evaluate(()=>window.clipboardCalls),[])
  await page.evaluate(()=>window.pending[1].reject())
  await panels.first().getByText(/This linked answer is no longer available/).waitFor()
  assert.ok(await page.locator('#outside').evaluate(el=>el===document.activeElement))
  assert.equal(await button.count(),0)
})

test('library answer copy rejects a stale clipboard completion without fallback or stale confirmation',async t=>{
  const {page,panels,button,props,expected}=await copyFixture(t)
  await page.evaluate(()=>{window.clipboardMode='hold'})
  await button.press('Enter')
  await page.waitForFunction(()=>typeof window.rejectClipboard==='function')
  assert.deepEqual(await page.evaluate(()=>window.clipboardCalls),[expected])
  await page.evaluate(props=>window.renderLibrary({...props,owner:'b'.repeat(32)}),props)
  await page.waitForFunction(()=>window.pending.length===1)
  await page.evaluate(()=>window.pending[0].reject())
  await panels.first().getByText(/This linked answer is no longer available/).waitFor()
  await page.evaluate(async()=>{window.rejectClipboard();await new Promise(requestAnimationFrame)})
  assert.deepEqual(await page.evaluate(()=>window.fallbacks),[])
  assert.deepEqual(await page.evaluate(()=>window.copied),[])
  assert.equal(await panels.first().getByText('Answer and sources copied',{exact:true}).count(),0)
})
