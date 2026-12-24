import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {build} from 'vite'

let browser,assets
before(async()=>{
  const bundle=await build({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,
    logLevel:'error',build:{write:false,minify:false}})
  assets=new Map(bundle.output.map(item=>['/'+item.fileName,item.code??item.source]))
  browser=await chromium.launch(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'})
})
after(async()=>{await browser?.close()})

for(const he of [false,true])test('Local model selection requires a real probe, '+(he?'Hebrew':'English'),async t=>{
  const page=await browser.newPage({offline:true,viewport:{width:he?340:1140,height:800}})
  const errors=[],calls=[]
  page.setDefaultTimeout(6000)
  t.after(async()=>{await page.close();assert.deepEqual(errors,[])})
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    const path=url.pathname==='/'?'/index.html':url.pathname
    if(url.origin!=='http://localhost'||!assets.has(path)){errors.push(path);return route.abort()}
    const contentType=path.endsWith('.html')?'text/html':path.endsWith('.js')?'application/javascript':
      path.endsWith('.css')?'text/css':'application/octet-stream'
    return route.fulfill({contentType,body:Buffer.from(assets.get(path))})
  })
  const models=['a:1b','b:2b']
  let installed=false,external=false,connected=true,cancelMove=true,recordings=0,imageInstalled=false
  let finish,job
  const profiles=models.map((name,i)=>({name,bytes:2**30,maxContext:4096,recommended:!i,sha256:'b'.repeat(64),quant:'Q4'}))
  await page.exposeFunction('localRequest',(op,m)=>{
    calls.push(m.action??m.op)
    if(op==='studio'&&m.op==='list')return []
    if(op==='studio'&&m.op==='speech'){
      assert.equal(m.language,'he')
      assert.equal(m.text,'בדיקה בלבד.')
      return null
    }
    if(op==='infer'&&m.op==='models')return {models}
    if(op==='studio'&&m.op==='local_models'){
      if(m.action==='inventory')return {profiles,missing:installed&&connected?2:3,packs:[
        {name:'gemma4:12b',installed:false,bytes:8021620240,sha256:'d'.repeat(64)},
        {name:'qwen3:14b',installed:false,bytes:null,sha256:'e'.repeat(64)},
        {name:'ggml-small.bin',installed:installed&&connected,external,bytes:487601967,sha256:'f'.repeat(64)}],
        cliSha256:'a'.repeat(64),ram:24*2**30,free:50*2**30,reserve:20*2**30,pressure:1,ollama:true,
        image:{name:'x/flux2-klein:4b',bytes:5727122081,sha256:'a'.repeat(64),installed:imageInstalled,runtime:true,minimumRam:24*2**30}}
      if(m.action==='image_import'){
        assert.deepEqual(Object.keys(m).sort(),['action','locale','op'])
        imageInstalled=true
        return {sha256:'a'.repeat(64),bytes:5727122081}
      }
      if(m.action==='image_probe'){
        assert.deepEqual(Object.keys(m).sort(),['action','job','locale','op','prompt'])
        assert.equal(m.prompt,'A yellow flower')
        assert.ok(imageInstalled)
        job=m.job
        return new Promise(resolve=>{finish=resolve})
      }
      if(m.action==='image_cancel'){
        assert.equal(m.job,job)
        finish({cancelled:true})
        return {cancelled:true}
      }
      if(m.action==='verify')return m.name===models[0]?{error:'integrity'}:{sha256:'b'.repeat(64)}
      if(m.action==='download_speech'){
        assert.deepEqual(Object.keys(m).sort(),['action','job','locale','name','op','sha256'])
        assert.equal(m.name,'ggml-small.bin')
        assert.equal(m.sha256,'f'.repeat(64))
        job=m.job
        return new Promise(resolve=>{finish=resolve})
      }
      if(m.action==='download_status'||m.action==='cancel_download'){
        assert.equal(m.job,job)
        if(m.action==='cancel_download')finish({cancelled:true})
        return {active:true,bytes:243800984}
      }
      if(m.action==='import'){
        assert.equal(m.name,'ggml-small.bin')
        assert.equal(m.path,undefined)
        installed=true
        return {bytes:487601967}
      }
      if(['speech_probe','transcribe'].includes(m.action)){
        assert.deepEqual(Object.keys(m).sort(),['action','fingerprint','locale','op'])
        assert.equal(m.fingerprint,'a'.repeat(64))
        assert.ok(installed&&connected)
        if(m.action==='speech_probe')return {probed:true}
        assert.ok(calls.includes('speech_probe'))
        recordings++
        if(recordings===1)return {error:'audio'}
        if(recordings===2)return {probed:true,text:'The meeting starts at three.'}
        if(recordings===4)return {probed:true,text:'Fixture one.\nבדיקה בלבד.\nFixture two.',cues:[
          {startMs:0,endMs:840,text:'Fixture one.'},
          {startMs:1300,endMs:2120,text:'בדיקה בלבד.'},
          {startMs:2120,endMs:3300,text:'Fixture two.'}
        ]}
        if(recordings===5)return {probed:true,text:''}
        return {cancelled:true}
      }
      if(['speech_internal','speech_external'].includes(m.action)){
        assert.deepEqual(Object.keys(m).sort(),['action','locale','op'])
        if(cancelMove){cancelMove=false;return {cancelled:true}}
        external=m.action==='speech_external'
        connected=true
        return {external}
      }
    }
    if(op==='infer'&&m.op==='generate'){
      assert.equal(m.model,models[1])
      assert.deepEqual(m.messages,[{role:'user',content:'Reply with just the word READY.'}])
      return {type:'done',text:'READY',outputTokens:2,elapsedMs:120}
    }
    errors.push(m.op)
    throw Error('unexpected')
  })
  await page.addInitScript(he=>{
    localStorage.setItem('ui_language',he?'he':'en')
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{window.testClipboard=value}}})
    window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(op,{message})=>window.localRequest(op,message)}
  },he)
  await page.goto('http://localhost/')
  await page.getByRole('button',{name:he?'מודלים מקומיים':'Local models'}).click()
  const dialog=page.locator('.sdModels')
  await dialog.getByText(models[0],{exact:true}).waitFor()
  assert.equal(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth),true)
  assert.deepEqual(calls.filter(x=>['import','verify','generate'].includes(x)),[])
  await dialog.getByRole('button',{name:he?'בדיקה ובחירה אוטומטית':'Test and choose automatically'}).click()
  await dialog.getByText(he?'תשובה מקומית נבדקה כאן':'Local reply tested here').waitFor()
  assert.equal(await page.evaluate(()=>localStorage.getItem('local_model')),'b:2b')
  assert.deepEqual(calls.filter(x=>['verify','generate'].includes(x)),['verify','verify','generate'])
  assert.equal(await dialog.getByRole('button',{name:he?'בחירת הקלטה…':'Choose recording…'}).count(),0)
  const button=name=>dialog.getByRole('button',{name,exact:true})
  await button(he?'בדיקת חבילת תמונות…':'Review image pack…').click()
  await dialog.getByText('5,727,122,081',{exact:true}).waitFor()
  assert.equal(calls.includes('image_import'),false)
  await button(he?'בחירת חבילת תמונות מקומית…':'Choose local image pack…').click()
  const generate=button(he?'יצירת תמונת בדיקה מקומית':'Generate test image locally')
  await generate.waitFor()
  await dialog.getByLabel(he?'תארו תמונת בדיקה':'Describe a test image').fill('A yellow flower')
  await generate.click()
  await button(he?'ביטול יצירת תמונה':'Cancel image generation').click()
  await dialog.getByText(he?'יצירת התמונה בוטלה.':'Image generation cancelled.').waitFor()
  assert.equal(await dialog.getByRole('img').count(),0)
  assert.equal(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth),true)
  const review=dialog.locator('.sdPackReview')
  for(const [name,values] of [
    ['gemma4:12b',['8,021,620,240','~9.5 GiB','2 GiB','Apache 2.0','https://ollama.com/library/gemma4:12b']],
    ['qwen3:14b',[he?'לא ידוע':'Unknown','Apache 2.0','https://huggingface.co/Qwen/Qwen3-14B']],
    ['ggml-small.bin',['487,601,967','~852 MB','MIT','https://github.com/openai/whisper/blob/main/LICENSE']]
  ]){
    await dialog.locator('.sdModelRow').filter({hasText:name}).getByRole('button',{name:he?'ייבוא…':'Import…'}).click()
    await review.waitFor()
    const terms=await review.innerText()
    for(const value of [...values,he?'שימוש מסחרי':'commercial use'])assert.ok(terms.includes(value),terms)
    assert.equal(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth),true)
    assert.equal(calls.includes('import'),false)
  }
  assert.equal(calls.includes('download_speech'),false)
  await button(he?'בדיקת פרטי ההורדה…':'Review download…').click()
  await dialog.getByText('50%',{exact:true}).waitFor()
  await button(he?'ביטול הורדה':'Cancel download').click()
  await dialog.getByText(he?/ההורדה בוטלה/:/Download cancelled/).waitFor()
  assert.deepEqual(calls.filter(x=>['download_speech','cancel_download'].includes(x)),['download_speech','cancel_download'])
  await button(he?'בחירת מקור מקומי…':'Choose local source…').click()
  const move=button(he?'העתקה ושימוש בכונן חיצוני…':'Copy & use external disk…')
  await move.click()
  assert.equal(external,false)
  await move.click()
  const original=button(he?'שימוש במקור במחשב':'Use original on this Mac')
  await original.waitFor()
  assert.equal(external,true)
  connected=false
  await button(he?'רענון':'Refresh').click()
  await dialog.getByText(he?'המודל החיצוני אינו זמין':'External model unavailable',{exact:false}).waitFor()
  await original.click()
  await move.waitFor()
  assert.equal(external,false)
  assert.deepEqual(calls.filter(x=>['import','speech_external','speech_internal'].includes(x)),
    ['import','speech_external','speech_external','speech_internal'])
  const probe=button(he?'בדיקת מודל התמלול':'Test speech model')
  const recording=button(he?'בחירת הקלטה…':'Choose recording…')
  const transcript=dialog.getByRole('textbox',{name:he?'תמלול':'Transcript'})
  assert.equal(await recording.count(),0)
  assert.equal(calls.includes('speech_probe'),false)
  await dialog.getByText('M4A, MP3, AAC, FLAC, WAV, AIFF, MP4, MOV, M4V',{exact:true}).waitFor()
  await dialog.getByText(he?/תמלול וידאו משתמש בערוץ השמע הראשון/:/Video transcription uses the first audio track/).waitFor()
  await dialog.getByText(/15.*256 MiB/).waitFor()
  await probe.click()
  await recording.waitFor()
  assert.equal(recordings,0)
  await recording.click()
  await dialog.getByText(he?/לא ניתן לקרוא את ההקלטה/:/Couldn’t read this recording/).waitFor()
  assert.equal(await transcript.count(),0)
  await recording.click()
  assert.equal(await transcript.inputValue(),'The meeting starts at three.')
  await recording.click()
  await page.waitForFunction(()=>![...document.querySelectorAll('.sdModels button')].some(b=>
    /Choose recording|בחירת הקלטה/.test(b.textContent)&&b.disabled))
  assert.equal(recordings,3)
  assert.equal(await transcript.inputValue(),'The meeting starts at three.')
  const times=button(he?'עיון לפי זמן':'Browse by time')
  assert.equal(await times.count(),0)
  await dialog.getByText(he?'זמני הקטעים אינם זמינים.':'Times unavailable.').waitFor()
  await recording.click()
  await times.click()
  const passage=dialog.locator('.sdCuePassage')
  const search=dialog.getByRole('searchbox')
  const next=button(he?'הבא':'Next'),previous=button(he?'הקודם':'Previous')
  assert.ok(await previous.isDisabled())
  assert.match(await passage.innerText(),/00:00.000 – 00:00.840/)
  await search.fill('fIxTuRe')
  await next.click()
  assert.match(await passage.innerText(),/Fixture two/)
  assert.ok(await next.isDisabled())
  await previous.click()
  assert.match(await passage.innerText(),/Fixture one/)
  await search.fill('absent')
  await dialog.getByText(he?'לא נמצאו קטעים מתאימים.':'No matching passage.').waitFor()
  const stamp=dialog.getByRole('textbox',{name:he?'מעבר לזמן':'Go to time',exact:true})
  await stamp.fill('00:66')
  await stamp.press('Enter')
  await dialog.getByText(he?/הזינו דקות ושניות/:/Enter minutes and seconds/).waitFor()
  await stamp.fill('00:01')
  await stamp.press('Enter')
  await dialog.getByText(he?/מוצג הקטע הבא/:/Showing the next passage/).waitFor()
  assert.equal(await search.inputValue(),'')
  assert.equal(await passage.locator('bdi').getAttribute('dir'),'ltr')
  assert.equal(await passage.locator('div').evaluate(el=>getComputedStyle(el).direction),'rtl')
  assert.equal(calls.includes('speech'),false)
  await button(he?'הקראה בקול':'Read aloud').click()
  await button(he?'הקראה בקול':'Read aloud').waitFor()
  assert.equal(calls.filter(op=>op==='speech').length,1)
  await button(he?'העתקת הקטע':'Copy passage').click()
  assert.equal(await page.evaluate(()=>window.testClipboard),'בדיקה בלבד.')
  await stamp.fill('00:02.120')
  await stamp.press('Enter')
  assert.match(await passage.innerText(),/Fixture two/)
  await stamp.fill('00:04')
  await stamp.press('Enter')
  await dialog.getByText(he?/אין קטע בזמן הזה/:/No passage at or after/).waitFor()
  await button(he?'העתקת התמלול המלא עם זמנים':'Copy all with times').click()
  assert.equal(await page.evaluate(()=>window.testClipboard),
    '[00:00.000 – 00:00.840] Fixture one.\n[00:01.300 – 00:02.120] בדיקה בלבד.\n[00:02.120 – 00:03.300] Fixture two.')
  assert.equal(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth),true)
  await button(he?'הצגת הטקסט המלא':'Show full text').click()
  await button(he?'העתקת הטקסט המלא':'Copy full text').click()
  assert.equal(await page.evaluate(()=>window.testClipboard),await transcript.inputValue())
  await recording.click()
  await dialog.getByText(he?'לא זוהה דיבור.':'No speech recognized.').waitFor()
  assert.equal(await times.count(),0)
  assert.equal(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth),true)
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  // Reopening an empty workspace preserves the successfully tested automatic
  // choice even when the returned inventory ranks another model first.
  await page.reload()
  await page.getByRole('button',{name:he?'מודלים מקומיים':'Local models'}).click()
  const selected=dialog.locator('.sdModelRow').filter({hasText:models[1]})
  await selected.getByText(he?'נבחר':'Selected',{exact:true}).waitFor()
  assert.equal(await dialog.locator('.sdModelRow').filter({hasText:models[0]}).getByText(he?'נבחר':'Selected',{exact:true}).count(),0)
})

const compactName='qwen3:4b-instruct',compactBytes=2497294662
const compactSha='0edcdef34593eac1aa2be9c7d06c432dcf81945adca5eca2f27662c18f168ba0'
async function recoveryFixture(t,{he=false,error,models=['a:1b','b:2b'],inventoryError=false,probeError,compact,modelTest}={}){
  const page=await browser.newPage({offline:true,locale:he?'he-IL':'en-US',viewport:{width:he?320:1080,height:720}})
  const errors=[],calls=[]
  const id='a'.repeat(32)
  let saved={id,title:'Local conversation',model:models[0],policy:'off',updated:1,rev:1,messages:[],versions:[]}
  let chatCalls=0,modelReads=0
  page.setDefaultTimeout(4000)
  page.on('pageerror',e=>errors.push(e.message))
  t.after(async()=>{await page.close();assert.deepEqual(errors,[])})
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    const path=url.pathname==='/'?'/index.html':url.pathname
    if(url.origin!=='http://localhost'||!assets.has(path)){errors.push(path);return route.abort()}
    return route.fulfill({body:Buffer.from(assets.get(path)),contentType:path.endsWith('.html')?'text/html':
      path.endsWith('.js')?'application/javascript':path.endsWith('.css')?'text/css':'application/octet-stream'})
  })
  const profiles=models.map((name,i)=>({name,bytes:2**30,maxContext:4096,recommended:i===0,sha256:'b'.repeat(64),quant:'Q4'}))
  await page.exposeFunction('recoveryIPC',(cmd,m)=>{
    calls.push({cmd,...m})
    if(m.op==='release_ready')return null
    if(cmd==='studio'&&m.op==='list')return [saved]
    if(cmd==='studio'&&m.op==='save'){saved={...m.chat,rev:m.rev+1};return {rev:saved.rev}}
    if(cmd==='studio'&&m.op==='capabilities')return {version:'1',platform:'fixture',tools:{}}
    if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
    if(cmd==='infer'&&m.op==='models'){
      const result=inventoryError?{type:'error',error:'worker_missing'}:
        {models:compact?.installed?[...models,compactName]:models,localOnly:compact?!!compact.offline:true}
      if(++modelReads>1&&modelTest?.holdSelection)return new Promise(resolve=>{
        modelTest.selectionFinish=()=>resolve(result)
        modelTest.onSelection?.()
      })
      return result
    }
    if(cmd==='studio'&&m.op==='local_models'&&m.action==='inventory')return {
      profiles:compact?.installed?[...profiles,{name:compactName,bytes:compactBytes,maxContext:4096,recommended:true,sha256:compactSha,quant:'Q4_K_M'}]:profiles,
      packs:compact?[{name:compactName,sha256:compact.sha??compactSha,bytes:compact.bytes??compactBytes,installed:!!compact.installed},
        {name:'qwen3:14b',sha256:'d'.repeat(64),bytes:9276199424,installed:false}]:[],
      missing:compact?compact.installed?1:2:0,ram:24*2**30,free:compact?.free??50*2**30,reserve:20*2**30,pressure:1,ollama:true}
    if(cmd==='studio'&&m.op==='local_models'&&m.action==='verify'){
      const result={sha256:m.name===compactName?compactSha:'b'.repeat(64)}
      if(modelTest?.holdVerify)return new Promise(resolve=>{
        modelTest.verifyFinish=()=>resolve(result)
        modelTest.onVerify?.()
      })
      return result
    }
    if(cmd==='infer'&&m.op==='stop'&&modelTest){
      assert.equal(m.id,modelTest.replyId)
      modelTest.onStop?.()
      return {type:'stopped'}
    }
    if(compact&&cmd==='studio'&&m.op==='local_models'){
      if(m.action==='download_chat'){
        assert.deepEqual(Object.keys(m).sort(),['action','job','locale','name','op','sha256'])
        assert.equal(m.name,compactName)
        assert.equal(m.sha256,compactSha)
        assert.match(m.job,/^[a-f0-9]{32}$/)
        assert.equal(m.locale,he?'he':'en')
        compact.job=m.job
        compact.active=true
        return new Promise(resolve=>{compact.finish=result=>{compact.active=false;resolve(result)}})
      }
      if(m.action==='download_status'||m.action==='cancel_download'){
        assert.deepEqual(Object.keys(m).sort(),['action','job','locale','op'])
        assert.equal(m.job,compact.job)
        if(m.action==='cancel_download'){compact.finish({cancelled:true});compact.onCancel?.()}
        return {active:!!compact.active,bytes:compact.partial??compactBytes/2}
      }
    }
    if(cmd==='infer'&&m.op==='generate'){
      if(m.messages.at(-1).content==='Reply with just the word READY.'){
        if(modelTest?.holdReply)return new Promise(resolve=>{
          modelTest.replyId=m.id
          modelTest.replyFinish=resolve
          modelTest.onReply?.()
        })
        return probeError?{type:'error',error:probeError,inputTokens:1,outputTokens:0}:{type:'done',text:'READY',outputTokens:1}
      }
      if(m.purpose==='orchestrate')return {type:'done',text:JSON.stringify({steps:[{tool:'chat',argument:''}],format:'none',scope:'structure'}),inputTokens:1,outputTokens:1}
      if(m.purpose==='route')return {type:'done',text:JSON.stringify({action:'chat',scope:'structure',goal:'Answer the question'}),inputTokens:1,outputTokens:1}
      assert.equal(m.purpose,'chat')
      if(++chatCalls===1&&error)return {type:'error',error,inputTokens:5,outputTokens:0}
      return {type:'done',text:'Leaves change color as chlorophyll breaks down.',inputTokens:5,outputTokens:8}
    }
    errors.push(cmd+'.'+m.op)
    throw Error('Unexpected call')
  })
  await page.addInitScript(({he,id})=>{
    window.__souldexProbe=true
    localStorage.setItem('conversation',id)
    localStorage.setItem('ui_language',he?'he':'en')
    window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(cmd,{message})=>window.recoveryIPC(cmd,message)}
  },{he,id})
  await page.goto('http://localhost/')
  // Send stays off until the saved conversation opens. That changes nothing
  // visible at narrow widths, so wait for the client's report.
  for(let i=0;i<80&&!calls.some(m=>m.op==='release_ready');i++)await new Promise(r=>setTimeout(r,50))
  assert.ok(calls.some(m=>m.op==='release_ready'),'The saved conversation was not restored')
  return {page,calls,saved:()=>saved,editor:page.locator('.sdComposer textarea'),
    openModels:page.getByRole('button',{name:he?'פתיחת מודלים מקומיים':'Open Local models',exact:true})}
}

for(const [error,he,notice] of [
  ['model_pressure',false,/Memory pressure paused the local model/],
  ['runtime_busy',true,/מנוע העיבוד המקומי עמוס/],
  ['Local model unavailable',false,/selected local chat model could not be used/]
])test('ordinary local recovery explains '+error+' and retries only on request',async t=>{
  const {page,calls,saved,editor,openModels}=await recoveryFixture(t,{he,error})
  await editor.fill('Explain why leaves change color.')
  await editor.press('Enter')
  const alert=page.locator('.sdAlert')
  await alert.getByText(notice).waitFor()
  const retry=alert.getByRole('button',{name:he?'ניסיון חוזר לתשובה':'Retry reply',exact:true})
  await retry.waitFor()
  assert.equal(saved().messages.at(-1).state,'error')
  const old=saved().messages.at(-2)
  await editor.fill('Keep this unsent question')
  const before=calls.filter(m=>m.cmd==='infer'&&m.op==='generate').length
  await openModels.press('Enter')
  const modal=page.locator('.sdModels')
  await modal.getByText(he?'מותקן · טרם נבדק כאן':'Installed · not checked here').first().waitFor()
  assert.equal(calls.filter(m=>m.cmd==='infer'&&m.op==='generate').length,before)
  assert.equal(calls.filter(m=>m.action==='verify').length,0)
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'detached'})
  assert.ok(await openModels.evaluate(x=>x===document.activeElement))
  assert.equal(await editor.inputValue(),'Keep this unsent question')
  assert.ok(await alert.evaluate(x=>x.scrollWidth<=x.clientWidth+1))
  await retry.press('Enter')
  await page.getByText('Leaves change color as chlorophyll breaks down.',{exact:true}).waitFor()
  assert.equal(await editor.inputValue(),'Keep this unsent question')
  assert.equal(saved().id,'a'.repeat(32))
  assert.equal(saved().messages.length,2)
  assert.equal(saved().messages[0].content,old.content)
  assert.equal(saved().messages[0].localOnly,old.localOnly)
  assert.equal(saved().messages.at(-1).state,'done')
  assert.equal(await alert.count(),0)
})

for(const [inventoryError,he,notice] of [
  [false,true,/לא זוהה מודל שיחה מקומי זמין/],
  [true,false,/Could not check which local chat models are available/]
])test('ordinary local recovery distinguishes empty and unverified model inventory '+inventoryError,async t=>{
  const {page,calls,editor,openModels}=await recoveryFixture(t,{he,models:[],inventoryError})
  const alert=page.locator('.sdAlert')
  await alert.getByText(notice).waitFor()
  await editor.fill('Explain why leaves change color.')
  assert.equal(await page.locator('.sdSend').isDisabled(),true)
  assert.equal(await alert.getByRole('button',{name:he?'ניסיון חוזר לתשובה':'Retry reply',exact:true}).count(),0)
  await openModels.click()
  await page.locator('.sdModels').getByText(he?'לא נמצאו מודלים מקומיים מתאימים לשיחה.':'No compatible local chat models found.').waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await editor.inputValue(),'Explain why leaves change color.')
  assert.equal(calls.filter(m=>m.cmd==='infer'&&m.op==='generate').length,0)
  assert.equal(calls.filter(m=>m.op==='local_models'&&m.action!=='inventory').length,0)
  // Local deterministic tools remain usable even when no chat model is known.
  await editor.fill('2+2')
  assert.equal(await page.locator('.sdSend').isDisabled(),false)
})

for(const probeError of ['model_pressure','runtime_busy'])test('ordinary local recovery stops automatic testing on '+probeError,async t=>{
  const {page,calls}=await recoveryFixture(t,{probeError})
  await page.getByRole('button',{name:'Local models',exact:true}).click()
  const dialog=page.locator('.sdModels')
  await dialog.getByRole('button',{name:'Test and choose automatically',exact:true}).click()
  await dialog.getByRole('status').getByText(probeError==='model_pressure'?/Memory pressure paused/:/Local compute is busy/).waitFor()
  assert.deepEqual(calls.filter(m=>m.action==='verify').map(m=>m.name),['a:1b'])
  assert.deepEqual(calls.filter(m=>m.cmd==='infer'&&m.op==='generate').map(m=>m.model),['a:1b'])
  assert.equal(await dialog.getByText('Installed · not checked here').count(),1)
  assert.equal(await dialog.getByText('Check incomplete').count(),1)
  assert.equal(await dialog.getByText('Local reply tested here').count(),0)
  assert.equal(await page.evaluate(()=>localStorage.getItem('local_model')),null)
})

async function reviewCompact(t,{he=false,compact={}}={}){
  const fixture=await recoveryFixture(t,{he,compact})
  const {page}=fixture
  await page.getByRole('button',{name:he?'מודלים מקומיים':'Local models',exact:true}).click()
  const dialog=page.locator('.sdModels')
  const pack=dialog.locator('.sdModelRow').filter({hasText:compactName})
  await pack.getByRole('button',{name:he?'בדיקת פרטי החבילה…':'Review pack…',exact:true}).click()
  const download=dialog.getByRole('button',{name:he?'הורדה ואימות…':'Download and verify…',exact:true})
  return {...fixture,dialog,download,compact}
}

for(const he of [false,true])test('compact chat pack download requires an explicit review, approval request, and a separate local reply test '+(he?'he':'en'),async t=>{
  const {page,dialog,calls,download,compact}=await reviewCompact(t,{he})
  const review=dialog.locator('.sdPackReview')
  const terms=await review.innerText()
  for(const value of ['2,497,294,662','~4.3 GiB','Apache 2.0','https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507',
    'https://ollama.com/library/qwen3:4b-instruct','https://www.apache.org/licenses/LICENSE-2.0'])assert.ok(terms.includes(value),terms)
  assert.match(await dialog.innerText(),/4\.7 GiB/)
  assert.equal(await dialog.getByRole('button',{name:he?'בחירת מקור מקומי…':'Choose local source…',exact:true}).count(),1)
  assert.equal(calls.filter(m=>m.action==='download_chat'||m.action==='verify'||m.op==='generate').length,0)
  assert.equal(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true)
  await download.press('Enter')
  await dialog.getByText('50%',{exact:true}).waitFor()
  const cancel=dialog.getByRole('button',{name:he?'ביטול הורדה':'Cancel download',exact:true})
  await cancel.click()
  await dialog.getByRole('status').getByText(he?/ההורדה בוטלה/:/Download cancelled/).waitFor()
  const first=calls.find(m=>m.action==='download_chat')
  assert.equal(calls.find(m=>m.action==='cancel_download').job,first.job)
  assert.equal(await page.evaluate(()=>localStorage.getItem('local_model')),null)
  await download.click()
  await dialog.getByText('50%',{exact:true}).waitFor()
  const [initial,retry]=calls.filter(m=>m.action==='download_chat')
  assert.notEqual(initial.job,retry.job)
  assert.equal(initial.sha256,retry.sha256)
  compact.partial=compactBytes
  await dialog.getByText('100%',{exact:true}).waitFor()
  await dialog.getByText(he?'כל הבתים נשמרו זמנית. האימות עדיין בעיצומו.':'All bytes staged. Verification is pending.',{exact:true}).waitFor()
  assert.equal(await dialog.getByText(he?'חבילת מודל השיחה אומתה. טרם נבדקה תשובה מקומית.':'Chat model pack verified. A local reply has not been tested yet.',{exact:true}).count(),0)
  compact.installed=true
  compact.finish({sha256:compactSha,bytes:he?0:compactBytes})
  await dialog.getByRole('status').getByText(he?'חבילת מודל השיחה אומתה. טרם נבדקה תשובה מקומית.':
    'Chat model pack verified. A local reply has not been tested yet.',{exact:true}).waitFor()
  const profile=dialog.locator('.sdModelRow').filter({hasText:compactName}).filter({hasText:he?'מותקן · טרם נבדק כאן':'Installed · not checked here'})
  await profile.waitFor()
  assert.equal(await page.evaluate(()=>localStorage.getItem('local_model')),null)
  assert.equal(calls.filter(m=>m.action==='verify'||m.op==='generate').length,0)
  await profile.getByRole('button',{name:he?'בדיקה ושימוש':'Test & use',exact:true}).click()
  await dialog.locator('.sdModelRow').filter({hasText:compactName}).getByText(he?'תשובה מקומית נבדקה כאן':'Local reply tested here',{exact:true}).waitFor()
  assert.deepEqual(calls.filter(m=>m.action==='verify').map(m=>m.name),[compactName])
  assert.deepEqual(calls.filter(m=>m.op==='generate').map(m=>m.model),[compactName])
  assert.equal(await page.evaluate(()=>localStorage.getItem('local_model')),compactName)
})

test('compact chat pack download remains unavailable offline, at reserve, or for different pack pins',async t=>{
  for(const compact of [{offline:true},{free:20*2**30},{bytes:compactBytes-1},{sha:'e'.repeat(64)}]){
    const {dialog,page,calls,download}=await reviewCompact(t,{compact})
    assert.equal(await dialog.getByRole('button',{name:'Choose local source…',exact:true}).count(),1)
    if(compact.free!==undefined)assert.equal(await download.isDisabled(),true)
    else assert.equal(await download.count(),0)
    assert.equal(calls.filter(m=>m.action==='download_chat').length,0)
    assert.equal(calls.filter(m=>m.action==='verify'||m.op==='generate').length,0)
    await page.close()
  }
  const {page,dialog,calls,download}=await reviewCompact(t)
  await dialog.locator('.sdModelRow').filter({hasText:'qwen3:14b'}).getByRole('button',{name:'Import…',exact:true}).click()
  assert.equal(await download.count(),0)
  assert.equal(await dialog.getByRole('button',{name:'Choose local source…',exact:true}).count(),1)
  assert.equal(calls.filter(m=>m.action==='download_chat').length,0)
  await page.close()
})

test('compact chat pack closing the panel cancels its exact active transfer',{timeout:8000},async t=>{
  const compact={}
  const cancelled=new Promise(resolve=>{compact.onCancel=resolve})
  const {page,dialog,calls,download}=await reviewCompact(t,{compact})
  await download.click()
  await dialog.getByText('50%',{exact:true}).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'detached'})
  await cancelled
  assert.deepEqual(calls.filter(m=>m.action==='cancel_download').map(m=>m.job),
    calls.filter(m=>m.action==='download_chat').map(m=>m.job))
  assert.equal(calls.filter(m=>m.action==='verify'||m.op==='generate').length,0)
})

test('compact chat pack response with out-of-range byte count cannot publish verified status or choose a model',async t=>{
  const {page,dialog,calls,download,compact}=await reviewCompact(t)
  await download.click()
  await dialog.getByText('50%',{exact:true}).waitFor()
  compact.finish({sha256:compactSha,bytes:compactBytes+1})
  await dialog.getByRole('status').getByText(/The file is different/).waitFor()
  assert.equal(await dialog.getByText('Chat model pack verified. A local reply has not been tested yet.',{exact:true}).count(),0)
  assert.equal(calls.filter(m=>m.action==='verify'||m.op==='generate').length,0)
  assert.equal(await page.evaluate(()=>localStorage.getItem('local_model')),null)
})

test('compact chat pack reused blobs require fresh full-size installed inventory',async t=>{
  for(const installed of [true,false]){
    const {page,dialog,calls,download,compact}=await reviewCompact(t)
    await download.click()
    await dialog.getByText('50%',{exact:true}).waitFor()
    compact.installed=installed
    compact.finish({sha256:compactSha,bytes:compactBytes-1024})
    const status=dialog.getByRole('status')
    await status.getByText(installed?/Chat model pack verified/:/The file is different/).waitFor()
    assert.equal(await page.evaluate(()=>localStorage.getItem('local_model')),null)
    assert.equal(calls.filter(m=>m.action==='verify'||m.op==='generate').length,0)
    await page.close()
  }
})

async function openModelTest(t,{he=false,modelTest={}}={}){
  const {page,calls}=await recoveryFixture(t,{he,modelTest})
  await page.getByRole('button',{name:he?'מודלים מקומיים':'Local models',exact:true}).click()
  const dialog=page.locator('.sdModels')
  const choose=dialog.getByRole('button',{name:he?'בדיקה ובחירה אוטומטית':'Test and choose automatically',exact:true})
  await choose.waitFor()
  return {page,calls,dialog,choose,modelTest,
    cancel:dialog.getByRole('button',{name:he?'ביטול בדיקת המודל':'Cancel model test',exact:true})}
}

for(const he of [false,true])test('chat model test cancellation stops the exact reply without selecting another model '+(he?'he':'en'),{timeout:10000},async t=>{
  const modelTest={holdReply:true}
  const replying=new Promise(resolve=>{modelTest.onReply=resolve})
  const stopping=new Promise(resolve=>{modelTest.onStop=resolve})
  const {page,dialog,calls,choose,cancel}=await openModelTest(t,{he,modelTest})
  await choose.press('Enter')
  await replying
  await cancel.waitFor()
  assert.ok(await cancel.evaluate(el=>el===document.activeElement))
  await cancel.press('Enter')
  await stopping
  await dialog.getByRole('status').getByText(he?'עוצר את בדיקת המודל…':'Stopping model test…',{exact:false}).waitFor()
  assert.equal(await cancel.isDisabled(),true)
  assert.equal(await choose.isDisabled(),true)
  modelTest.replyFinish({type:'error',error:'cancelled',inputTokens:1,outputTokens:0})
  await dialog.getByRole('status').getByText(he?'בדיקת המודל בוטלה. הבחירה שלכם נשמרה.':'Model test cancelled. Your selection is unchanged.',{exact:true}).waitFor()
  assert.equal(await cancel.count(),0)
  assert.deepEqual(calls.filter(m=>m.action==='verify').map(m=>m.name),['a:1b'])
  assert.deepEqual(calls.filter(m=>m.op==='generate').map(m=>m.model),['a:1b'])
  assert.equal(calls.filter(m=>m.op==='stop').length,1)
  assert.equal(await page.evaluate(()=>localStorage.getItem('local_model')),null)
  assert.equal(await dialog.getByText(he?'תשובה מקומית נבדקה כאן':'Local reply tested here').count(),0)
  await choose.waitFor()
  await page.waitForFunction(name=>document.activeElement?.textContent?.trim()===name,
    he?'בדיקה ובחירה אוטומטית':'Test and choose automatically')
  assert.equal(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true)
  modelTest.holdReply=false
  await dialog.locator('.sdModelRow').filter({hasText:'b:2b'}).getByRole('button',{name:he?'בדיקה ושימוש':'Test & use',exact:true}).click()
  await dialog.getByText(he?'תשובה מקומית נבדקה כאן':'Local reply tested here',{exact:true}).waitFor()
  assert.equal(await page.evaluate(()=>localStorage.getItem('local_model')),'b:2b')
})

test('chat model test cancellation during integrity verification never starts the reply',{timeout:10000},async t=>{
  const modelTest={holdVerify:true}
  const verifying=new Promise(resolve=>{modelTest.onVerify=resolve})
  const {page,calls,dialog,choose,cancel}=await openModelTest(t,{modelTest})
  await choose.click()
  await verifying
  await cancel.click()
  assert.equal(await cancel.isDisabled(),true)
  modelTest.verifyFinish()
  await dialog.getByRole('status').getByText('Model test cancelled. Your selection is unchanged.',{exact:true}).waitFor()
  assert.equal(calls.filter(m=>m.op==='generate').length,0)
  assert.equal(calls.filter(m=>m.action==='verify').length,1)
  assert.equal(await page.evaluate(()=>localStorage.getItem('local_model')),null)
})

for(const byClosing of [false,true])test('chat model test cancellation during selection discovery cannot commit it '+(byClosing?'closing':'stopping'),{timeout:10000},async t=>{
  const modelTest={holdSelection:true}
  const selecting=new Promise(resolve=>{modelTest.onSelection=resolve})
  const {page,calls,dialog,cancel}=await openModelTest(t,{modelTest})
  await dialog.locator('.sdModelRow').filter({hasText:'b:2b'}).getByRole('button',{name:'Test & use',exact:true}).click()
  await selecting
  if(byClosing){
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'detached'})
  }else await cancel.click()
  modelTest.selectionFinish()
  if(byClosing){
    await page.getByRole('button',{name:'Local models',exact:true}).click()
    await dialog.getByText('Installed · not checked here',{exact:true}).first().waitFor()
  }else await dialog.getByRole('status').getByText('Model test cancelled. Your selection is unchanged.',{exact:true}).waitFor()
  assert.equal(await page.evaluate(()=>localStorage.getItem('local_model')),null)
  assert.equal(await dialog.locator('.sdModelRow').filter({hasText:'a:1b'}).getByText('Selected',{exact:true}).count(),1)
  assert.equal(await dialog.locator('.sdModelRow').filter({hasText:'b:2b'}).getByText('Selected',{exact:true}).count(),0)
  assert.equal(calls.filter(m=>m.op==='generate').length,1)
})
