import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {execFileSync,spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {readFile} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {chromium} from 'playwright'
import {build} from 'vite'

const binary=process.env.SOULDEX_DELIVERY_TEST_BINARY
let browser,assets
before(async()=>{
  if(!binary)return
  const bundle=await build({configFile:false,logLevel:'error',build:{write:false,minify:false}})
  assets=new Map(bundle.output.map(item=>['/'+item.fileName,item.code??item.source]))
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'})})
})
after(async()=>{await browser?.close()})
const hash=text=>createHash('sha256').update(text).digest('hex')
const owner='a'.repeat(32)
const files={
  'main.py':'def double(value):\n    return value * 2\n',
  'test_main.py':"from unittest import TestCase\nfrom main import double\n\nclass DoubleTests(TestCase):\n    def test_positive(self):\n        self.assertEqual(double(21), 42)\n    def test_negative(self):\n        self.assertEqual(double(-3), -6)\n"
}
const plan={summary:'Double integer values',execution:{kind:'command',usesModel:false,command:['python','-m','unittest','discover'],steps:[]},
  files:[{path:'main.py',purpose:'Implement double(value) for integer inputs.'},
    {path:'test_main.py',purpose:'Use unittest TestCase and import double from main to verify positive and negative values.'}]}
const publicPages=[
  {url:'https://science.nasa.gov/mars/facts/',title:'Mars facts',text:'A day on Mars lasts 24.6 hours. Mars completes an orbit in 687 Earth days.',
    retrievedAt:Date.UTC(2026,0,5),links:[]},
  {url:'https://science.nasa.gov/helio-and-you-seasons-on-earth-mars-and-beyond/',title:'Seasons on Mars',
    text:'Mars has seasons because its axis is tilted. The seasons have different lengths.',retrievedAt:Date.UTC(2026,0,5),links:[]}
]
const researchFiles={
  'main.py':'MARS_SOL_HOURS = 24.6\n\ndef sol_minutes(hours=MARS_SOL_HOURS):\n    return hours * 60\n',
  'test_main.py':"from unittest import TestCase\nfrom main import sol_minutes\n\nclass SolTests(TestCase):\n    def test_default(self):\n        self.assertEqual(sol_minutes(), 1476)\n    def test_other_input(self):\n        self.assertEqual(sol_minutes(2), 120)\n"
}
const researchPlan={...plan,summary:'Mars sol conversion',files:[
  {path:'main.py',purpose:'Implement sol_minutes(hours) using the supplied default and general unit conversion.'},
  {path:'test_main.py',purpose:'Test the default and another input through unittest using sol_minutes from main.'}]}

function bridge(){
  const child=spawn(binary,['--ignored','--exact','studio::tests::offline_project_delivery_bridge','--nocapture','--test-threads=1'],
    {stdio:['pipe','pipe','pipe']})
  let waiting,stderr='',queue=Promise.resolve()
  child.stderr.on('data',data=>{stderr+=data})
  const lines=createInterface({input:child.stdout})
  lines.on('line',line=>{
    if(!line.startsWith('PROJECT_DELIVERY_RESULT='))return
    const response=JSON.parse(line.slice('PROJECT_DELIVERY_RESULT='.length))
    const {resolve,reject}=waiting;waiting=undefined
    if(response.error)reject(Error(response.error))
    else resolve(response.reply)
  })
  child.on('error',error=>waiting?.reject(error))
  const closed=new Promise(resolve=>child.on('close',code=>{waiting?.reject(Error(stderr||'Delivery bridge closed'));resolve(code)}))
  return {request:message=>{
    const result=queue.then(()=>new Promise((resolve,reject)=>{
      assert.equal(waiting,undefined)
      waiting={resolve,reject}
      child.stdin.write(JSON.stringify(message)+'\n')
    }))
    queue=result.catch(()=>{})
    return result
  },close:async()=>{await queue;child.stdin.end();assert.equal(await closed,0,stderr);lines.close()}}
}

for(const research of [false,true])for(const he of [false,true])test((research?'Research, project and report':'Project and document')+
  ' survive interruption without repeating completed stages '+(he?'Hebrew':'English'),
  {skip:!binary&&'requires the isolated native project delivery bridge',timeout:120000},async t=>{
    const native=bridge(),calls=[],generations=[],checks=[],commands=[],commits=[],documents=[],errors=[]
    const sources=publicPages.map(p=>p.url)
    const goal=research?(he?
      'קרא '+sources.join(' וגם ')+'. ואז צור פרויקט Python מקומי שממיר שעות ביום במאדים לדקות ובודק את הפונקציה. ואז הכן מסמך PDF עם הוראות, בדיקות ומקורות.':
      'Read '+sources.join(' and ')+'. Then create a local Python project converting Mars sol hours to minutes with unit tests. Then write a PDF report with instructions, test results and source evidence.'):
      he?'צור פרויקט Python מקומי עם פונקציה שמכפילה מספר שלם פי שניים ובדיקות יחידה עבורה. ואז הכן מסמך PDF עם הוראות ותוצאות הבדיקות.':
        'Calculate 7*8. Create a local Python project with a function that doubles an integer and unit tests for its behavior. Then write a PDF guide with the project instructions, calculation and test results.'
    const expectedFiles=research?researchFiles:files,expectedPlan=research?researchPlan:plan
    const signature=research?/def sol_minutes\(hours=/u:/def double\(value\)/u
    let saved={id:owner,title:'',updated:1,model:'local',policy:'off',versions:[],messages:[],rev:1}
    await native.request({op:'save',id:owner,rev:0,chat:saved})
    let holdVerify=false,releaseVerify,holdReads=research&&!he,lockedOffline=false
    const heldReads=new Map()
    const page=await browser.newPage({offline:true,viewport:{width:he?390:1300,height:830},locale:he?'he-IL':'en-US'})
    page.setDefaultTimeout(15000)
    page.on('pageerror',error=>errors.push(error.message))
    t.after(async()=>{releaseVerify?.();for(const release of heldReads.values())release();await page.close();await native.close();assert.deepEqual(errors,[])})
    await page.route('**/*',route=>{
      const url=new URL(route.request().url()),path=url.pathname==='/'?'/index.html':url.pathname
      if(url.origin!=='http://localhost'||!assets.has(path)){errors.push(path);return route.abort()}
      return route.fulfill({body:Buffer.from(assets.get(path)),contentType:path.endsWith('.js')?'application/javascript':
        path.endsWith('.css')?'text/css':path.endsWith('.html')?'text/html':'application/octet-stream'})
    })
    await page.exposeFunction('deliveryRequest',async(op,m)=>{
      calls.push({command:op,...m})
      if(m.op==='release_ready')return null
      if(m.op==='models')return {models:['local'],localOnly:lockedOffline}
      if(m.op==='capabilities')return {version:'1',platform:'fixture',tools:{python:true,node:true,office:true,math:true,publicWeb:research&&!lockedOffline}}
      if(m.op==='watch')return {enabled:false,paused:false,tasks:0,changes:0,state:'disabled',jobs:[]}
      if(research&&m.op==='web_read'){
        assert.deepEqual(Object.keys(m).sort(),['id','op','value'])
        const source=publicPages.find(p=>p.url===m.value)
        assert.ok(source,'Unexpected outbound URL '+m.value)
        if(holdReads){
          await new Promise(resolve=>heldReads.set(m.id,resolve))
          heldReads.delete(m.id)
        }
        return source
      }
      if(research&&m.op==='web_stop'){heldReads.get(m.id)?.();return {ok:true}}
      assert.ok(['permissions','list','save','execute','runtime_end','revoke_approval','check','probe','commit','verify',
        'math','math_stop','write_document','verify_document'].includes(m.op),m.op)
      if(m.op==='verify_document'&&holdVerify){
        holdVerify=false
        await new Promise(resolve=>{releaseVerify=resolve})
        releaseVerify=undefined
      }
      const result=await native.request(m)
      if(m.op==='save')saved={...m.chat,rev:result.rev}
      if(m.op==='check')checks.push(result)
      if(m.op==='execute'&&m.action==='run')commands.push(result)
      if(m.op==='commit')commits.push(result)
      if(m.op==='write_document')documents.push({request:m,receipt:result})
      return result
    })
    await page.addInitScript(({owner,he})=>{
      window.__souldexProbe=true
      localStorage.setItem('conversation',owner)
      localStorage.setItem('ui_language',he?'he':'en')
      window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(command,{message})=>{
        if(command==='infer'&&message.op==='generate')return new Promise(resolve=>{
          window.pending=message
          window.answer=text=>{delete window.pending;delete window.answer;resolve({type:'done',text,inputTokens:20,outputTokens:10,truncated:false})}
        })
        if(command==='infer'&&message.op==='stop'){window.answer?.('');return Promise.resolve({ok:true})}
        return window.deliveryRequest(command,message)
      }}
    },{owner,he})
    await page.goto('http://localhost/')
    const input=page.locator('.sdComposer textarea')
    const sendButton=page.getByRole('button',{name:he?'שליחת הודעה':'Send message',exact:true})
    const stop=page.getByRole('button',{name:he?'עצירת התשובה':'Stop generating',exact:true})
    const resume=page.getByRole('button',{name:he?'המשך המשימה':'Continue task',exact:true})
    const send=async value=>{await input.fill(value);await sendButton.click()}
    const pending=async()=>{
      await page.waitForFunction(()=>!!window.pending)
      const request=await page.evaluate(()=>window.pending)
      generations.push(request)
      return request
    }
    const answer=text=>page.evaluate(value=>window.answer(value),text)
    const waitSaved=async state=>{
      for(let i=0;i<150&&saved.messages.at(-1)?.state!==state;i++)await new Promise(resolve=>setTimeout(resolve,100))
      assert.equal(saved.messages.at(-1)?.state,state)
    }
    const waitUntil=async(condition,label)=>{
      for(let i=0;i<150&&!condition();i++)await new Promise(resolve=>setTimeout(resolve,100))
      assert.ok(condition(),label)
    }
    const finishProject=async first=>{
      let request=first
      for(let i=0;i<6;i++){
        if(request.purpose==='writing')return request
        if(request.purpose==='project_manifest'){
          assert.match(request.messages.at(-1).content,research?/24\.6 hours/u:/double|מכפילה/u)
          assert.doesNotMatch(request.messages.at(-1).content,/PDF guide|PDF report|מסמך PDF/u)
          await answer(JSON.stringify(expectedPlan))
        }else if(request.purpose==='project_file'){
          const path=/Write only "([^"]+)"/.exec(request.messages.at(-1).content)?.[1]
          assert.ok(Object.hasOwn(expectedFiles,path??''),request.messages.at(-1).content)
          if(research)assert.match(request.messages.at(-1).content,/24\.6 hours/u)
          await answer(expectedFiles[path])
        }else assert.fail('Unexpected model purpose '+request.purpose)
        request=await pending()
      }
      assert.fail('The verified project did not advance to its document')
    }
    const grant=page.locator('.sdAccessCard')
    const notice=page.locator('.sdResearchNotice')
    // Send stays off until the saved conversation opens. The client reports
    // when the restore is done.
    await waitUntil(()=>calls.some(m=>m.op==='release_ready'),'The saved conversation was not restored')
    if(research){
      await input.fill(goal)
      await notice.waitFor()
      assert.match(await notice.innerText(),/science\.nasa\.gov/u)
      assert.doesNotMatch(await notice.innerText(),/Python|PDF/u)
      if(he){
        // The author's original offline decision cannot be broadened by
        // a later short continuation. A new authored brief can opt in.
        await notice.getByRole('button',{name:'ללא גלישה',exact:true}).click()
        await sendButton.click()
        await waitSaved('done')
        assert.equal(saved.messages.at(-1).objective.phase,'partial')
        assert.equal(saved.messages.at(-1).objective.delivery.researchRequest,undefined)
        assert.equal(calls.filter(m=>m.op==='web_read').length,0)
        await send('המשך')
        await waitUntil(()=>saved.messages.length>=4&&saved.messages.at(-1).state==='done','Offline continuation')
        assert.equal(calls.filter(m=>m.op==='web_read').length,0)
        await input.fill(goal)
        await notice.waitFor()
      }
      await sendButton.click()
      if(!he){
        await waitUntil(()=>heldReads.size===sources.length,'Waiting on initial public reads')
        assert.equal(await grant.count(),0)
        assert.deepEqual(saved.messages.at(-1).objective.completed,[])
        assert.deepEqual(saved.messages.at(-1).objective.delivery.researchRequest.urls,sources)
        await stop.click()
        await resume.waitFor()
        await waitSaved('stopped')
        holdReads=false
        await page.reload()
        await resume.waitFor()
        await resume.click()
        await grant.waitFor()
        assert.equal(await grant.locator('pre').innerText(),sources.join(' · '))
        await grant.getByRole('button',{name:'Stay offline',exact:true}).click()
        await waitSaved('done')
        await resume.waitFor()
        assert.equal(calls.filter(m=>m.op==='web_read').length,sources.length)
        // The current composer offline choice also keeps a valid missing
        // acquisition paused, without asking again or making a request.
        await input.fill('Continue')
        await notice.waitFor()
        await notice.getByRole('button',{name:'Stay offline',exact:true}).click()
        const previous=saved.messages.length
        await sendButton.click()
        await waitUntil(()=>saved.messages.length>previous&&saved.messages.at(-1).state==='done','Offline retry')
        assert.equal(await grant.count(),0)
        assert.equal(calls.filter(m=>m.op==='web_read').length,sources.length)
        await resume.waitFor()
        await resume.click()
        await grant.waitFor()
        assert.equal(await grant.locator('pre').innerText(),sources.join(' · '))
        await grant.getByRole('button',{name:'Search once',exact:true}).click()
      }
    }else await send(goal)
    let request=await pending()
    assert.equal(request.purpose,'project_manifest')
    const webCalls=research?calls.filter(m=>m.op==='web_read').length:0
    if(!he){
      assert.deepEqual(saved.messages.at(-1).objective.completed,[research?'research':'math'])
      assert.equal(calls.filter(m=>m.op==='math').length,research?0:1)
      if(research){
        assert.deepEqual(saved.messages.at(-1).web.map(s=>s.url),sources)
        assert.match(saved.messages.at(-1).objective.delivery.sourceHash,/^[a-f0-9]{64}$/u)
      }
      // No project exists yet. Stop after the authored plan and calculation
      // were journaled, then restore the exact project request after restart.
      await stop.click()
      await resume.waitFor()
      await waitSaved('stopped')
      assert.equal(saved.versions.length,0)
      await page.reload()
      await resume.waitFor()
      await resume.click()
      request=await pending()
      assert.equal(request.purpose,'project_manifest')
      assert.equal(calls.filter(m=>m.op==='math').length,research?0:1)
      assert.equal(await grant.count(),0)
      assert.equal(calls.filter(m=>m.op==='web_read').length,webCalls)
    }
    const writer=await finishProject(request)
    assert.match(writer.messages.at(-1).content,signature)
    assert.match(writer.messages.at(-1).content,/"passed":2/u)
    assert.equal(saved.versions.length,1)
    assert.equal(saved.versions[0].report.pythonTests.passed,2)
    assert.equal(saved.versions[0].report.workflow.ok,true)
    assert.equal(saved.messages.at(-1).objective.completed.includes('project'),true)
    assert.equal(saved.messages.at(-1).version,saved.selected)
    assert.equal(commits.length,1)
    assert.ok(checks.some(c=>c.pythonTests?.passed===2))
    assert.ok(commands.some(c=>c.ok&&/Ran 2 tests/.test(c.output)))
    const writing=research?(he?'# דוח הפרויקט\n\nהפונקציה sol_minutes ממירה שעות לדקות. שתי בדיקות יחידה עברו.':
      '# Mars project report\n\nThe sol_minutes function converts the selected project input from hours to minutes. Two unittest cases passed.'):
      he?'# מדריך לפרויקט\n\nהפונקציה double מכפילה מספרים שלמים. שתי בדיקות יחידה עברו.':
        '# Project guide\n\nThe double function multiplies an integer by two. The local calculation gives 56. Two unittest cases passed.'
    if(he){
      // Stop after the real document is written and its exact receipt saved,
      // but before the verifier returns. Resume should use the existing file.
      holdVerify=true
      await answer(writing)
      await page.waitForFunction(()=>!window.pending)
      for(let i=0;i<150&&!releaseVerify;i++)await new Promise(resolve=>setTimeout(resolve,100))
      assert.ok(releaseVerify,'Native document was not staged before verification')
      assert.equal(documents.length,1)
      assert.ok(saved.messages.at(-1).objective.delivery.document?.hash)
      await stop.click()
      releaseVerify()
    }else await stop.click()
    await resume.waitFor()
    await waitSaved('stopped')
    assert.equal(saved.messages.at(-1).objective.completed.includes('project'),true)
    assert.equal(saved.versions.length,1)
    if(research)lockedOffline=true
    await page.reload()
    await resume.waitFor()
    await send(he?'מה הסטטוס?':'Status?')
    await page.getByText(he?(research?/אומתו 2 מתוך 3 פעולות/u:/אומתו 1 מתוך 2 פעולות/u):/2 of 3 actions verified/u).waitFor()
    assert.equal(saved.messages.at(-1).inputTokens,0)
    await resume.click()
    if(!he){
      const next=await pending()
      assert.equal(next.purpose,'writing')
      assert.match(next.messages.at(-1).content,signature)
      await answer(writing)
    }
    await page.locator('.sdWritingCard').waitFor({state:'attached'})
    await waitSaved('done')
    const result=saved.messages.at(-1)
    assert.equal(result.state,'done')
    assert.equal(result.objective.phase,'complete')
    assert.deepEqual(result.objective.completed,research?['research','project','writing']:he?['project','writing']:['math','project','writing'])
    assert.equal(result.version,saved.versions[0].id)
    assert.equal(saved.selected,result.version)
    assert.equal(saved.writingId,result.writing.id)
    assert.equal(commits.length,1)
    assert.equal(documents.length,1)
    assert.equal(generations.filter(m=>m.purpose==='writing').length,he?1:2)
    assert.equal(generations.filter(m=>m.purpose==='project_file').length,2)
    assert.equal(calls.filter(m=>m.op==='math').length,research||he?0:1)
    assert.equal(calls.filter(m=>m.op==='web_read').length,webCalls)
    assert.equal(await grant.count(),0)
    const root=dirname(dirname(dirname(commits[0].path)))
    const documentPath=join(root,'documents',owner,result.writing.id,result.writing.name)
    const content=await readFile(documentPath)
    assert.equal(hash(content),result.writing.hash)
    assert.equal(content.subarray(0,5).toString(),'%PDF-')
    const pdf=execFileSync('/opt/homebrew/bin/pdftotext',[documentPath,'-'],{encoding:'utf8'})
    assert.match(pdf,research?/sol_minutes/u:/double/u)
    if(!he&&!research)assert.match(pdf,/56/u)
    if(research){
      assert.match(pdf,/24\.6 hours/u)
      assert.match(pdf,/2026-01-05/u)
      assert.deepEqual(result.web.map(row=>row.url),sources)
      const blocks=documents[0].request.blocks.map(block=>block.text).join('\n')
      for(const url of sources)assert.ok(blocks.includes(url),url)
      assert.ok(blocks.includes('Mars has seasons because its axis is tilted.'))
    }
    for(const [path,text] of Object.entries(expectedFiles))assert.equal(await readFile(join(commits[0].path,path),'utf8'),text)
    await page.reload()
    await page.locator('.sdWritingCard').waitFor({state:'attached'})
    assert.equal(await resume.count(),0)
  })
