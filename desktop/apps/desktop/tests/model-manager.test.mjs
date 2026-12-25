import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {build} from 'vite'
import {rolldown} from 'rolldown'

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
        cliSha256:'a'.repeat(64),ram:24*2**30,free:50*2**30,reserve:20*2**30,pressure:1,ollama:true,downloads:true,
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
  // A number about this Mac starts on the same side as its label.
  assert.deepEqual(await dialog.locator('.sdModelFacts>div').evaluateAll((list,he)=>list.map(item=>{
    const text=document.createRange()
    const [label,value]=[item.firstChild,item.lastElementChild].map(part=>{text.selectNodeContents(part);return text.getBoundingClientRect()})
    return Math.abs(he?label.right-value.right:label.left-value.left)<2
  }),he),[true,true,true])
  assert.deepEqual(calls.filter(x=>['import','verify','generate'].includes(x)),[])
  await dialog.getByRole('button',{name:he?'בדיקה ובחירה אוטומטית':'Test and choose automatically'}).click()
  await dialog.getByText(he?'תשובה מקומית נבדקה כאן':'Local reply tested here').waitFor()
  await dialog.getByText(he?'התקבלה תשובה מקומית · 0.1 שניות':'Local reply received · 0.1 s').waitFor()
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
    ['gemma4:12b',['8,021,620,240','~10.0 GB','2 GB','Apache 2.0','https://ollama.com/library/gemma4:12b']],
    ['qwen3:14b',[he?'לא ידוע':'Unknown','Apache 2.0','https://huggingface.co/Qwen/Qwen3-14B']],
    ['ggml-small.bin',['487,601,967','~852 MB','MIT','https://github.com/openai/whisper/blob/main/LICENSE']]
  ]){
    await dialog.locator('.sdModelRow').filter({hasText:name}).getByRole('button',{name:he?'ייבוא…':'Import…'}).click()
    await review.waitFor()
    const terms=(await review.innerText()).replaceAll('\u00a0',' ')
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

// The two models that people can download, as the program reports them.
const small={name:'qwen3:4b-instruct',bytes:2497294662,sha256:'0edcdef34593eac1aa2be9c7d06c432dcf81945adca5eca2f27662c18f168ba0',
  title:'Qwen3 4B',large:false,memory:3.9e9,seconds:7,minimum:0}
const large={name:'gemma4:12b',bytes:8021620240,sha256:'6114515d63c17436a7c0417d82820ac65ad643e2806c5a3c89cb62846436ed0b',
  title:'Gemma 4 12B',large:true,memory:9e9,seconds:30,minimum:24*2**30}
const both=[small,large]
const GIB=2**30,reserve=20*GIB
// `have` holds the installed ones, `pick` is the one that a test downloads.
function report(compact,he){
  const ram=compact.ram??24*GIB,best=he&&ram>=large.minimum?large:small
  return both.map(({name,bytes,sha256,...p})=>({name,bytes,sha256,installed:!!compact.have?.includes(name),
    offer:{...p,available:ram>=p.minimum,suggested:name===best.name,started:compact.started??0,space:bytes-(compact.started??0)}}))
}
async function recoveryFixture(t,{he=false,error,models=['a:1b','b:2b'],inventoryError=false,probeError,compact,modelTest,chats=true,chosen,suggested}={}){
  const page=await browser.newPage({offline:true,locale:he?'he-IL':'en-US',viewport:{width:he?320:1080,height:720}})
  const errors=[],calls=[]
  const id='a'.repeat(32)
  let saved={id,title:'Local conversation',model:compact?.used??models[0],policy:'off',updated:1,rev:1,messages:[],versions:[]}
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
    if(cmd==='studio'&&m.op==='list')return chats?[saved]:[]
    if(cmd==='studio'&&m.op==='save'){saved={...m.chat,rev:m.rev+1};return {rev:saved.rev}}
    if(cmd==='studio'&&m.op==='capabilities')return {version:'1',platform:'fixture',tools:{}}
    if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
    if(cmd==='infer'&&m.op==='models'){
      const result=inventoryError?{type:'error',error:'worker_missing'}:
        {models:[...models,...compact?.have??[]],default:suggested,localOnly:true}
      if(++modelReads>1&&modelTest?.holdSelection)return new Promise(resolve=>{
        modelTest.selectionFinish=()=>resolve(result)
        modelTest.onSelection?.()
      })
      return result
    }
    if(cmd==='studio'&&m.op==='local_models'&&m.action==='inventory'){
      const packs=compact?report(compact,m.locale==='he'):[]
      // Without its Ollama the program lists the files, and no model that could answer.
      const ready=packs.filter(p=>p.installed&&!compact.damaged).sort((a,b)=>b.offer.suggested-a.offer.suggested)
      return {profiles:[...ready.map(p=>({name:p.name,bytes:p.bytes,maxContext:4096,automatic:p.offer.available,sha256:p.sha256,quant:'Q4_K_M'})),...compact?.damaged?[]:profiles],
        packs:compact?[...packs,{name:'qwen3:14b',sha256:'d'.repeat(64),bytes:9276199424,installed:false}]:[],
        missing:0,ram:compact?.ram??24*GIB,free:compact?.free??50*GIB,reserve,pressure:1,ollama:!compact?.damaged,
        // The app of the setup kit looks nothing up, and still lets people fetch a model.
        downloads:!compact?.offline}
    }
    if(cmd==='studio'&&m.op==='local_models'&&m.action==='verify'){
      const result={sha256:both.find(p=>p.name===m.name)?.sha256??'b'.repeat(64)}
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
        assert.equal(m.name,compact.pick.name)
        assert.equal(m.sha256,compact.pick.sha256)
        assert.match(m.job,/^[a-f0-9]{32}$/)
        assert.equal(m.locale,he?'he':'en')
        compact.job=m.job
        compact.active=true
        return new Promise(resolve=>{compact.finish=result=>{compact.active=false;resolve(result)}})
      }
      if(m.action==='discard_chat'){
        assert.deepEqual(Object.keys(m).sort(),['action','job','locale','name','op','sha256'])
        assert.deepEqual([m.name,m.sha256],[compact.pick.name,compact.pick.sha256])
        if(compact.stuck)return compact.stuck
        compact.started=0
        return {bytes:0,sha256:m.sha256}
      }
      if(m.action==='download_status'||m.action==='cancel_download'){
        assert.deepEqual(Object.keys(m).sort(),['action','job','locale','op'])
        assert.equal(m.job,compact.job)
        if(m.action==='cancel_download'){compact.finish({cancelled:true});compact.onCancel?.()}
        return {active:!!compact.active,bytes:compact.partial??compact.pick.bytes/2}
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
  await page.addInitScript(({he,id,chosen})=>{
    window.__souldexProbe=true
    if(id)localStorage.setItem('conversation',id)
    if(chosen)localStorage.setItem('local_model',chosen)
    localStorage.setItem('ui_language',he?'he':'en')
    window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(cmd,{message})=>window.recoveryIPC(cmd,message)}
  },{he,id:chats&&!compact?.closed?id:undefined,chosen})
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
  await page.locator('.sdModels').getByText(he?'עדיין לא מותקן מודל שיחה מקומי.':'No local chat model is installed yet.').waitFor()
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

const words=he=>he?{open:'מודלים מקומיים',use:'בדיקה ושימוש',cancel:'ביטול הורדה',cancelled:/ההורדה בוטלה/,more:'רישיון, מקור ופרטים',
  folder:'ייבוא מתיקייה…',untested:'מותקן · טרם נבדק כאן',tested:'תשובה מקומית נבדקה כאן',checking:'הכול ירד. הקבצים נבדקים עכשיו…',
  selected:'נבחר',recommended:'מומלץ',load:p=>`הורדה של \u2068${gb(p.bytes)}\u2069…`,ready:p=>`${p.title} מותקן. כדי לשוחח איתו בוחרים "בדיקה ושימוש". עד אז נשאר המודל הנוכחי.`}:
  {open:'Local models',use:'Test & use',cancel:'Cancel download',cancelled:/Download cancelled/,more:'License, source and details',
  folder:'Import from a folder…',untested:'Installed · not checked here',tested:'Local reply tested here',checking:'Everything is here. Checking the files…',
  selected:'Selected',recommended:'Recommended',load:p=>`Download ${gb(p.bytes)}…`,ready:p=>`${p.title} is installed. Choose “Test & use” to chat with it. Until then your current model stays.`}
const gb=bytes=>(bytes/1e9).toFixed(1)+' GB'
async function openChoice(t,{he=false,compact={},...rest}={}){
  compact.pick??=small
  const fixture=await recoveryFixture(t,{he,compact,...rest})
  const {page}=fixture,w=words(he)
  await page.getByRole('button',{name:w.open,exact:true}).click()
  const dialog=page.locator('.sdModels')
  await dialog.locator('.sdModelCard').first().waitFor()
  const card=p=>dialog.getByRole('article',{name:p.title,exact:true})
  const load=p=>card(p).getByRole('button',{name:w.load(p),exact:true})
  const fits=()=>dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1)
  const sent=(...names)=>fixture.calls.filter(m=>names.includes(m.action??m.op))
  return {...fixture,compact,dialog,card,load,fits,sent,w,download:load(compact.pick)}
}
const chosenModel=page=>page.evaluate(()=>localStorage.getItem('local_model'))

for(const he of [false,true])test('both models can be compared at one glance, and one below the other in a narrow window '+(he?'he':'en'),async t=>{
  const {page,card,fits}=await openChoice(t,{he})
  // The recommended one comes first.
  const boxes=()=>Promise.all((he?[large,small]:both).map(p=>card(p).boundingBox()))
  await page.setViewportSize({width:1100,height:900})
  const [first,second]=await boxes()
  assert.equal(first.y,second.y)
  assert.equal(first.height,second.height)
  assert.ok(second.y+second.height<900,'both choices are visible without scrolling')
  assert.ok(he?first.x>second.x+second.width:first.x+first.width<second.x)
  await page.setViewportSize({width:320,height:700})
  const [upper,lower]=await boxes()
  assert.ok(upper.y+upper.height<=lower.y&&Math.abs(upper.x-lower.x)<1)
  assert.ok(await fits())
})

for(const pick of both)for(const he of [false,true])test(`${pick.title} is downloaded after one clear choice and used after a separate test `+(he?'he':'en'),async t=>{
  const {page,dialog,card,fits,sent,w,download,compact}=await openChoice(t,{he,compact:{pick}})
  const other=both.find(p=>p!==pick),text=(await card(pick).innerText()).replaceAll('\u00a0',' ')
  for(const value of [pick.title,gb(pick.bytes),(pick.large?'9':'4')+' GB',gb(pick.bytes+reserve),gb(reserve),gb(50*GIB)])
    assert.ok(text.includes(value),value+' in '+text)
  assert.match(text,pick.large?he?/עברית הרבה יותר טובה[\s\S]*כחצי דקה/:/much better Hebrew[\s\S]*about half a minute/:
    he?/לנסח מחדש[\s\S]*כ־7 שניות/:/needs rewriting[\s\S]*about 7 seconds/)
  assert.equal(await dialog.getByText('GiB').count(),0)
  // Everything exact stands under the details, and there is a second way in.
  await card(pick).getByText(w.more,{exact:true}).click()
  const details=await card(pick).locator('details').innerText()
  for(const value of [pick.bytes.toLocaleString('en-US'),pick.sha256,'Apache 2.0','https://ollama.com/library/'+pick.name,
    'https://www.apache.org/licenses/LICENSE-2.0'])assert.ok(details.includes(value),details)
  await card(pick).getByRole('button',{name:w.folder,exact:true}).waitFor()
  assert.equal(sent('download_chat','import','verify','generate').length,0)
  assert.ok(await fits())
  await download.press('Enter')
  await dialog.getByText('50%',{exact:true}).waitFor()
  await dialog.getByText(gb(pick.bytes/2)+' / '+gb(pick.bytes),{exact:true}).waitFor()
  await dialog.getByText(he?/צריך להשאיר את החלון הזה פתוח/:/Keep this window open/).waitFor()
  assert.ok(await fits())
  // One transfer at a time.
  for(const button of await dialog.locator('.sdModelCard>button').all())assert.equal(await button.isDisabled(),true)
  await dialog.getByRole('button',{name:w.cancel,exact:true}).click()
  await dialog.getByRole('status').getByText(w.cancelled).waitFor()
  const [first]=sent('download_chat')
  assert.equal(sent('cancel_download')[0].job,first.job)
  assert.equal(await chosenModel(page),null)
  await download.click()
  await dialog.getByText('50%',{exact:true}).waitFor()
  const [initial,retry]=sent('download_chat')
  assert.notEqual(initial.job,retry.job)
  assert.equal(initial.sha256,retry.sha256)
  compact.partial=pick.bytes
  await dialog.getByText('100%',{exact:true}).waitFor()
  await dialog.getByText(w.checking,{exact:true}).waitFor()
  assert.equal(await dialog.getByText(w.ready(pick),{exact:true}).count(),0)
  compact.have=[pick.name]
  compact.finish({sha256:pick.sha256,bytes:he?0:pick.bytes})
  await dialog.getByRole('status').getByText(w.ready(pick),{exact:true}).waitFor()
  await card(pick).getByText(w.untested,{exact:true}).waitFor()
  assert.equal(await card(other).getByText(w.untested,{exact:true}).count(),0)
  assert.equal(await chosenModel(page),null)
  assert.equal(await card(pick).getByText(w.selected,{exact:true}).count(),0)
  assert.equal(sent('verify','generate').length,0)
  await card(pick).getByRole('button',{name:w.use,exact:true}).click()
  await card(pick).getByText(w.tested,{exact:true}).waitFor()
  await card(pick).getByText(w.selected,{exact:true}).waitFor()
  assert.deepEqual(sent('verify').map(m=>m.name),[pick.name])
  assert.deepEqual(sent('generate').map(m=>m.model),[pick.name])
  assert.equal(await chosenModel(page),pick.name)
})

test('the page never offers a download offline or without enough space, and says how much is missing',async t=>{
  let {page,card,load,sent}=await openChoice(t,{compact:{offline:true}})
  for(const p of both){
    assert.equal(await load(p).count(),0)
    await card(p).getByText(/Downloads are off in offline mode/).waitFor()
    await card(p).getByText(words(false).more,{exact:true}).click()
    assert.equal(await card(p).getByRole('button',{name:words(false).folder,exact:true}).isEnabled(),true)
  }
  assert.equal(sent('download_chat').length,0)
  await page.close()
  // Room for the small one only.
  const free=reserve+3e9
  ;({page,card,load,sent}=await openChoice(t,{compact:{free}}))
  assert.equal(await load(small).isEnabled(),true)
  assert.equal(await card(small).getByRole('note').count(),0)
  assert.equal(await load(large).isDisabled(),true)
  await card(large).getByText(`Free up ${gb(large.bytes-3e9)} first.`,{exact:true}).waitFor()
  await page.close()
  // What has already arrived is not asked for again.
  ;({page,card}=await openChoice(t,{compact:{free,started:6e9}}))
  await card(large).getByText(/^6\.0\sGB are already here\. Needs 23\.5\sGB of free space: 2\.0\sGB for the model/).waitFor()
  assert.equal(await card(large).getByRole('button',{name:'Continue the download…',exact:true}).isEnabled(),true)
  await page.close()
  // A stop right after the start, and a disk that is nearly large enough.
  ;({card}=await openChoice(t,{compact:{free:reserve+large.bytes-6e7,started:29.4e6}}))
  await card(large).getByText(/^30\sMB are already here\. Needs 29\.5\sGB of free space: 8\.0\sGB for the model/).waitFor()
  await card(large).getByText(/^Free up 31\sMB first\.$/).waitFor()
  await card(large).getByRole('button',{name:'Delete what has arrived…',exact:true}).click()
  await card(large).getByText(/^Delete 30\sMB\?/).waitFor()
})

for(const he of [false,true])test('without the Ollama of the app the page says what to do and offers no model that could not be used '+(he?'he':'en'),async t=>{
  const w=words(he),compact={damaged:true,have:[small.name],started:6e9,pick:large}
  const {dialog,card,load,fits,sent}=await openChoice(t,{he,compact,models:[]})
  const note=dialog.getByRole('note')
  const command=note.getByText('./SOULDEX.command setup',{exact:true})
  await command.waitFor()
  // It stands inside the sentence, in one piece, and can be copied.
  assert.deepEqual(await command.evaluate(c=>{const s=getComputedStyle(c);return [s.display,c.getClientRects().length,s.webkitUserSelect||s.userSelect]}),['inline',1,'text'])
  assert.match(await note.innerText(),he?/עותק משלו של התוכנה Ollama\. העותק חסר או השתנה.*השיחות והמודלים נשארים, וגם Ollama שהתקנתם בעצמכם נשאר כמו שהוא/s:
    /its own copy of the program Ollama.*missing or was changed.*Your chats and models stay, and an Ollama that you installed yourself stays as it is/s)
  // The installed one cannot be tested, the other one not fetched, and no folder imported.
  assert.equal(await card(small).getByRole('button',{name:w.use,exact:true}).isDisabled(),true)
  assert.equal(await dialog.getByRole('button',{name:he?'בדיקה ובחירה אוטומטית':'Test and choose automatically',exact:true}).isDisabled(),true)
  await card(large).getByText(he?/^.6\.0\sGB. כבר ירדו\. ההורדה תחזור יחד עם התוכנה שלמעלה/:/^6\.0\sGB are already here\. The download comes back together with the program named above/).waitFor()
  assert.equal(await load(large).count()+await card(large).getByRole('button',{name:he?'המשך ההורדה…':'Continue the download…',exact:true}).count(),0)
  await card(large).getByText(w.more,{exact:true}).click()
  assert.equal(await card(large).getByRole('button',{name:w.folder,exact:true}).count(),0)
  assert.equal(await dialog.getByRole('button',{name:he?'ייבוא…':'Import…',exact:true}).count(),0)
  assert.ok(await fits())
  // What has arrived does not have to stay.
  await card(large).getByRole('button',{name:he?'מחיקת מה שכבר ירד…':'Delete what has arrived…',exact:true}).click()
  await card(large).getByRole('button',{name:he?'מחיקה':'Delete',exact:true}).click()
  await dialog.getByRole('status').getByText(he?/^נמחק\./:/^Deleted\./).waitFor()
  assert.equal(sent('discard_chat').length,1)
  assert.equal(sent('download_chat','import','verify','generate').length,0)
})

for(const he of [false,true])test('a Mac with less than 24 GB gets the small model only, and an honest sentence '+(he?'he':'en'),async t=>{
  const w=words(he)
  for(const ram of [8*GIB,16*GIB]){
    const {page,dialog,card,fits,sent}=await openChoice(t,{he,compact:{ram,have:[small.name]}})
    assert.equal(await dialog.locator('.sdModelCard').count(),1)
    assert.equal(await dialog.getByText(large.name,{exact:true}).count(),0)
    await dialog.getByText(he?new RegExp(`במחשב הזה יש .${ram/GIB}\\sGB. זיכרון.*צריך לפחות .24\\sGB., ולכן הוא לא מוצע כאן`):
      new RegExp(`This Mac has ${ram/GIB}\\sGB of memory.*needs at least 24\\sGB and is not offered here`)).waitFor()
    await card(small).getByText(he?/את העברית שלו צריך לקרוא בעיון, ולעיתים קרובות לנסח מחדש/:/Read its Hebrew carefully: it often needs rewriting/).waitFor()
    await card(small).getByText(w.recommended,{exact:true}).waitFor()
    assert.ok(await fits())
    assert.equal(sent('download_chat','import').length,0)
    await page.close()
  }
  // Someone brought the larger model along. It is never chosen for them.
  const {page,dialog,sent}=await openChoice(t,{he,compact:{ram:16*GIB,have:[small.name,large.name]},models:[]})
  const row=dialog.locator('.sdModelRow').filter({hasText:large.name})
  await row.getByText(he?/צריך יותר זיכרון ממה שיש במחשב הזה/:/Needs more memory than this Mac has/).waitFor()
  await dialog.getByRole('button',{name:he?'בדיקה ובחירה אוטומטית':'Test and choose automatically',exact:true}).click()
  await dialog.getByText(w.tested,{exact:true}).waitFor()
  assert.deepEqual(sent('verify').map(m=>m.name),[small.name])
  assert.equal(await chosenModel(page),small.name)
  await row.getByRole('button',{name:w.use,exact:true}).click()
  await row.getByText(w.tested,{exact:true}).waitFor()
  assert.equal(await chosenModel(page),large.name)
})

test('automatic choice stays off when only a model that is too large is installed',async t=>{
  const {dialog,page}=await openChoice(t,{compact:{ram:16*GIB,have:[large.name],used:large.name},models:[],chats:false,suggested:''})
  assert.equal(await dialog.getByRole('button',{name:'Test and choose automatically',exact:true}).isDisabled(),true)
  await page.keyboard.press('Escape')
  await page.getByText(/^No chat model is selected yet\. The installed model needs more memory than this Mac has/).waitFor()
  await page.locator('.sdComposer textarea').fill('Hello')
  assert.equal(await page.locator('.sdSend').isDisabled(),true)
})

for(const he of [false,true])test('people with the small model see one calm line, and the recommendation follows the language '+(he?'he':'en'),async t=>{
  const line=he?/^חדש: מודל גדול יותר, שכותב עברית הרבה יותר טובה\. שום דבר לא משתנה עד שבוחרים בו\.$/:
    /^New: a larger model that writes much better Hebrew\. Nothing changes until you choose it\.$/
  const w=words(he)
  for(const [have,shown] of [[[small.name],1],[[],0],[[large.name],0],[[small.name,large.name],0]]){
    const {page,dialog,card,sent}=await openChoice(t,{he,compact:{have,used:have[0]},models:[]})
    assert.equal(await dialog.getByText(line).count(),shown)
    // No pop-up, no request, no other model.
    assert.equal(await page.locator('dialog[open]').count(),1)
    assert.equal(sent('download_chat','verify','generate').length,0)
    assert.equal(await chosenModel(page),null)
    if(have[0])await card(both.find(p=>p.name===have[0])).getByText(w.selected,{exact:true}).waitFor()
    const [best,rest]=he?[large,small]:[small,large]
    assert.equal(await card(best).getByText(w.recommended,{exact:true}).count(),have[0]===best.name?0:1)
    assert.equal(await card(rest).getByText(w.recommended,{exact:true}).count(),0)
    await page.close()
  }
})

for(const [name,options,first,expected] of [
  ['someone who used the small model keeps it',{have:[small.name,large.name],used:small.name},large.name,small.name],
  ['a chosen model counts before the last one',{have:[small.name,large.name],used:small.name,chosen:large.name},small.name,large.name],
  ['someone new gets the suggestion',{have:[small.name,large.name],empty:true},large.name,large.name],
  ['a model that was removed is not used',{have:[small.name],used:'gone:1b',chosen:'gone:2b'},small.name,small.name]
])test('a new chat after an update: '+name,async t=>{
  const {empty,chosen,...compact}=options
  const {card,sent}=await openChoice(t,{he:true,compact:{...compact,closed:true},models:[],chats:!empty,chosen,suggested:first})
  await card(both.find(p=>p.name===expected)).getByText('נבחר',{exact:true}).waitFor()
  assert.equal(await card(both.find(p=>p.name!==expected)).getByText('נבחר',{exact:true}).count(),0)
  assert.deepEqual(sent('models').map(m=>m.locale),['he'])
})

test('an open chat keeps its model although another one was chosen since',async t=>{
  const {card}=await openChoice(t,{compact:{have:[small.name,large.name],used:small.name},models:[],chosen:large.name,suggested:large.name})
  await card(small).getByText('Selected',{exact:true}).waitFor()
  assert.equal(await card(large).getByText('Selected',{exact:true}).count(),0)
})

test('a refused download says why, keeps the current model and can be started again',async t=>{
  const {page,dialog,download,compact,sent}=await openChoice(t,{compact:{pick:large}})
  for(const [error,text] of [['memory',/needs more memory than this Mac has/],['disk',/not enough free space.*What has arrived is kept/],
    ['transfer',/Transfer interrupted/],['offline',/unavailable in offline mode/],['integrity',/The file is different/]]){
    await download.click()
    await dialog.getByText('50%',{exact:true}).waitFor()
    compact.finish({error})
    await dialog.getByRole('status').getByText(text).waitFor()
    assert.equal(await dialog.locator('progress').count(),0)
  }
  assert.equal(sent('download_chat').length,5)
  assert.equal(sent('verify','generate').length,0)
  assert.equal(await chosenModel(page),null)
})

for(const he of [false,true])test('someone without a model is not told about a current one '+(he?'he':'en'),async t=>{
  const {dialog,download,compact}=await openChoice(t,{he,compact:{pick:small},models:[],chats:false})
  await download.click()
  await dialog.getByText('50%',{exact:true}).waitFor()
  compact.have=[small.name]
  compact.finish({sha256:small.sha256,bytes:small.bytes})
  await dialog.getByRole('status').getByText(he?'Qwen3 4B מותקן. כדי לשוחח איתו בוחרים "בדיקה ושימוש".':
    'Qwen3 4B is installed. Choose “Test & use” to chat with it.',{exact:true}).waitFor()
})

for(const he of [false,true])test('after a stop or a broken connection the card says at once how much has arrived '+(he?'he':'en'),async t=>{
  const {dialog,card,compact,w,download}=await openChoice(t,{he,compact:{pick:large}})
  const next=card(large).getByRole('button',{name:he?'המשך ההורדה…':'Continue the download…',exact:true})
  const arrived=n=>card(large).getByText(he?new RegExp(`^.${n}\\.0\\sGB. כבר ירדו\\.`):new RegExp(`^${n}\\.0\\sGB are already here\\.`))
  assert.equal(await next.count(),0)
  await download.click()
  await dialog.getByText('50%',{exact:true}).waitFor()
  compact.started=4e9
  await dialog.getByRole('button',{name:w.cancel,exact:true}).click()
  await dialog.getByRole('status').getByText(w.cancelled).waitFor()
  await arrived(4).waitFor()
  await next.click()
  await dialog.getByText('50%',{exact:true}).waitFor()
  compact.started=6e9
  compact.finish({error:'transfer'})
  await dialog.getByRole('status').getByText(he?/ההעברה נעצרה/:/Transfer interrupted/).waitFor()
  await arrived(6).waitFor()
  assert.equal(await next.isEnabled(),true)
})

for(const he of [false,true])test('a stopped download can be deleted, after a second step '+(he?'he':'en'),async t=>{
  const {page,dialog,card,compact,download,fits,sent}=await openChoice(t,{he,compact:{pick:large,have:[small.name],used:small.name},models:[]})
  const button=name=>card(large).getByRole('button',{name,exact:true})
  const first=button(he?'מחיקת מה שכבר ירד…':'Delete what has arrived…'),yes=button(he?'מחיקה':'Delete'),no=button(he?'להשאיר':'Keep')
  assert.equal(await first.count(),0)
  await download.click()
  await dialog.getByText('50%',{exact:true}).waitFor()
  compact.started=4e9
  compact.finish({cancelled:true})
  await first.click()
  await card(large).getByText(he?/^למחוק .4\.0\sGB.\? ההורדה הבאה תתחיל מההתחלה\.$/:/^Delete 4\.0\sGB\? The next download starts from zero\.$/).waitFor()
  assert.equal(await no.evaluate(el=>el===document.activeElement),true,'Enter must not delete')
  assert.ok(await fits())
  await no.click()
  assert.equal(sent('discard_chat').length,0)
  // Something that nobody expected in that folder, and a deletion that was stopped.
  for(const answer of [{error:'storage'},{cancelled:true},undefined]){
    compact.stuck=answer
    await first.click()
    await yes.click()
    if(!answer)break
    // The button works again as soon as the answer is there.
    await first.click()
    assert.match(await dialog.getByRole('status').innerText(),he?/^לא הכול נמחק/:/^Not everything could be deleted/)
    await no.click()
  }
  await dialog.getByRole('status').getByText(he?'נמחק. ההורדה הבאה תתחיל מההתחלה.':'Deleted. The next download starts from zero.',{exact:true}).waitFor()
  await download.waitFor()
  assert.equal(await first.count(),0)
  assert.equal(sent('discard_chat').length,3)
  assert.equal(sent('download_chat').length,1)
  assert.equal(await chosenModel(page),null)
})

for(const [he,partial,waiting,moving,left] of [
  [false,1e9,/^Waiting for your approval to download Gemma 4 12B…/,/^Downloading Gemma 4 12B…/,/about 1[12] min left/],
  [true,1e9,/^ממתין לאישור להורדה של Gemma 4 12B…/,/^מוריד את Gemma 4 12B…/,/עוד כ־1[12] דקות/],
  [true,7.2e9,/^ממתין לאישור להורדה של Gemma 4 12B…/,/^מוריד את Gemma 4 12B…/,/עוד כדקה/]
])test('the time that is left appears as soon as the speed is known '+left,async t=>{
  const {page,dialog,download,compact}=await openChoice(t,{he,compact:{pick:large,partial}})
  await page.clock.install()
  await download.click()
  await dialog.getByText(Math.floor(100*partial/large.bytes)+'%',{exact:true}).waitFor()
  await dialog.getByRole('status').getByText(waiting).waitFor()
  assert.equal(await dialog.getByText(left).count(),0)
  // 10 MB in every second.
  for(let i=0;i<40;i++){
    compact.partial+=7.5e6
    await page.clock.runFor(750)
    await page.waitForTimeout(5)
  }
  await dialog.getByRole('status').getByText(moving).waitFor()
  await dialog.getByText(left).waitFor()
})

for(const pick of both)test(`closing the page stops the exact transfer of ${pick.title}`,{timeout:8000},async t=>{
  const compact={pick}
  const cancelled=new Promise(resolve=>{compact.onCancel=resolve})
  const {page,dialog,download,sent}=await openChoice(t,{compact})
  await download.click()
  await dialog.getByText('50%',{exact:true}).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'detached'})
  await cancelled
  assert.deepEqual(sent('cancel_download').map(m=>m.job),sent('download_chat').map(m=>m.job))
  assert.equal(sent('verify','generate').length,0)
})

for(const pick of both)test(`${pick.title}: a reply with a wrong size, a foreign digest or no installed pack is not a success`,async t=>{
  const other=both.find(p=>p!==pick)
  for(const [reply,have] of [[{sha256:pick.sha256,bytes:pick.bytes+1},[pick.name]],[{sha256:other.sha256,bytes:1},[pick.name]],
    [{sha256:pick.sha256,bytes:pick.bytes-1024},[]],[{sha256:pick.sha256,bytes:pick.bytes},[other.name]]]){
    const {page,dialog,download,compact,sent,w}=await openChoice(t,{compact:{pick}})
    await download.click()
    await dialog.getByText('50%',{exact:true}).waitFor()
    compact.have=have
    compact.finish(reply)
    await dialog.getByRole('status').getByText(/The file is different/).waitFor()
    assert.equal(await dialog.getByText(w.ready(pick),{exact:true}).count(),0)
    assert.equal(await chosenModel(page),null)
    assert.equal(sent('verify','generate').length,0)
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

test('a chat whose Ollama was changed names the model and not an interrupted answer',async()=>{
  const bundle=await rolldown({input:fileURLToPath(new URL('../src/chat/modelNotice.ts',import.meta.url)),platform:'node'})
  const {output}=await bundle.generate({format:'es'})
  await bundle.close()
  const {modelIssue,modelIssueText}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))
  // The worker's own words, see trust_runtime() in adapters/assistant.py.
  assert.equal(modelIssue(Error('Local runtime changed')),'unavailable')
  assert.equal(modelIssue('Local runtime changed'),'unavailable')
  assert.match(modelIssueText('unavailable','en'),/local chat model could not be used/)
  assert.match(modelIssueText('unavailable','he'),/במודל השיחה המקומי/)
  assert.equal(modelIssue('Local inference interrupted'),undefined)
})
