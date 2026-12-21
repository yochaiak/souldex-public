import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {build} from 'vite'

const binary=process.env.SOULDEX_DELIVERY_TEST_BINARY
const root=fileURLToPath(new URL('../',import.meta.url))
const browserSource=await readFile(join(root,'scripts/preview.cjs'),'utf8')
let assets,browser
before(async()=>{
  if(!binary)return
  const bundle=await build({root,configFile:false,logLevel:'error',build:{write:false,minify:false}})
  assets=new Map(bundle.output.map(item=>['/'+item.fileName,item.code??item.source]))
  browser=await chromium.launch({headless:true,chromiumSandbox:true,
    ...(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'})})
})
after(async()=>{await browser?.close()})

const title='Running totals'
const seed={'README.md':'# '+title+'\n'}
const files={
  'index.html':'<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Running totals</title><link rel="stylesheet" href="style.css"></head><body><h1>Running totals</h1><label>Amount <input id="amount" type="number" aria-label="Amount"></label><button id="add">Add</button><button id="reset">Reset</button><output id="total">Total: 0</output><script type="module" src="app.mjs"></script></body></html>\n',
  'style.css':'body { margin: 16px; font: 16px system-ui; } label, button { display: inline-block; } input { width: 100px; } button { margin-left: 8px; } output { display: block; margin-top: 12px; font-weight: bold; }\n',
  'lib/total.mjs':'export function addAmount(total, amount) {\n  return total + Number(amount)\n}\n',
  'app.mjs':`import {addAmount} from './lib/total.mjs'\nconst input=document.querySelector('#amount')\nconst output=document.querySelector('#total')\nlet total=0\nfunction show(){output.textContent='Total: '+total}\ndocument.querySelector('#add').onclick=()=>{total=addAmount(total,input.value);show()}\ndocument.querySelector('#reset').onclick=()=>{total=0;show()}\n`,
  'tests/total.test.mjs':`import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport {addAmount} from '../lib/total.mjs'\ntest('adds a positive amount',()=>assert.equal(addAmount(6,'7'),13))\ntest('adds a negative amount',()=>assert.equal(addAmount(13,'-3'),10))\n`
}
const broken={...files,'lib/total.mjs':'export function addAmount(total, amount) { return total + }\n'}
const goal='Create a complete local multi-file web app that adds signed amounts to a running total, has an amount input, Add and Reset buttons, and unit tests. Keep README.md.'
const hash=tree=>createHash('sha256').update(JSON.stringify(Object.keys(tree).sort().map(path=>[path,tree[path]]))).digest('hex')
const proposal=tree=>JSON.stringify({summary:'Create the running-total app.',edits:Object.entries(tree).map(([path,content])=>({op:'create',path,find:'',content}))})

function nativeBridge(folder){
  const child=spawn(binary,['--ignored','--exact','studio::tests::offline_project_delivery_bridge','--nocapture','--test-threads=1'],
    {env:{...process.env,SOULDEX_EMPTY_PROJECT_TEST_FOLDER:folder},stdio:['pipe','pipe','pipe']})
  let waiting,stderr='',queue=Promise.resolve()
  child.stderr.on('data',data=>{stderr+=data})
  const lines=createInterface({input:child.stdout})
  lines.on('line',line=>{
    const prefix='PROJECT_DELIVERY_RESULT='
    if(!line.startsWith(prefix))return
    const response=JSON.parse(line.slice(prefix.length))
    const waiter=waiting;waiting=undefined
    if(response.error)waiter.reject(Error(response.error))
    else waiter.resolve(response.reply)
  })
  child.on('error',error=>waiting?.reject(error))
  const closed=new Promise(resolve=>child.on('close',code=>{waiting?.reject(Error(stderr||'Native bridge closed'));resolve(code)}))
  return {request:message=>{
    const result=queue.then(()=>new Promise((resolve,reject)=>{waiting={resolve,reject};child.stdin.write(JSON.stringify(message)+'\n')}))
    queue=result.catch(()=>{})
    return result
  },close:async()=>{await queue;child.stdin.end();assert.equal(await closed,0,stderr);lines.close()}}
}

// Real product preview source, process boundary and Chrome sandbox. The
// harness's Tauri IPC bridge is replaced only at the transport boundary.
function previewWorker(){
  const child=spawn(process.execPath,['-e',browserSource],{cwd:root,stdio:['pipe','pipe','pipe']})
  const closed=once(child,'close')
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
  let stderr='',tail=Promise.resolve(),seq=0
  child.stderr.on('data',data=>{stderr+=data})
  const request=message=>{
    const result=tail.then(async()=>{
      const id=message.id??'fixture-'+(++seq)
      child.stdin.write(JSON.stringify({...message,id})+'\n')
      const line=(await lines.next()).value
      assert.ok(line,stderr||'Preview worker exited')
      const frame=JSON.parse(line)
      assert.equal(frame.id,id)
      return frame
    })
    tail=result.catch(()=>{})
    return result
  }
  return {request,close:async()=>{await tail;child.stdin.end();assert.deepEqual(await closed,[0,null],stderr)}}
}

test('Create an app from a real empty authorized folder and recover a rejected proposal',
  {skip:!binary&&'requires the isolated native project delivery bridge',timeout:90000},async t=>{
    const folder=await mkdtemp('/private/tmp/sdx-empty-project-')
    const native=nativeBridge(folder),preview=previewWorker(),errors=[],generations=[],checks=[],commits=[],frames=[],calls=[]
    let saved,editCount=0
    const page=await browser.newPage({offline:true,serviceWorkers:'block',viewport:{width:1380,height:850},locale:'en-US'})
    page.setDefaultTimeout(15000)
    page.on('pageerror',error=>errors.push(error.message))
    t.after(async()=>{
      await page.close();await preview.close();await native.close()
      assert.deepEqual(await readdir(folder),[], 'External source folder must remain empty')
      await rm(folder,{recursive:true})
      assert.deepEqual(errors,[])
    })
    await page.route('**/*',route=>{
      const url=new URL(route.request().url()),path=url.pathname==='/'?'/index.html':url.pathname
      if(url.origin!=='http://localhost'||!assets.has(path)){errors.push(path);return route.abort()}
      return route.fulfill({body:Buffer.from(assets.get(path)),contentType:path.endsWith('.js')?'application/javascript':
        path.endsWith('.css')?'text/css':path.endsWith('.html')?'text/html':'application/octet-stream'})
    })
    await page.exposeFunction('creationRequest',async(command,m)=>{
      calls.push({command,...m})
      if(command==='choose_folder')return native.request({op:'fixture_empty_folder'})
      if(command==='release_folder')return null
      if(command==='browser_tool'){
        const frame=await preview.request(m)
        frames.push({op:m.op,frame})
        return frame
      }
      if(command==='infer'&&m.op==='models')return {models:['local'],localOnly:true}
      if(command==='infer'&&m.op==='generate'){
        generations.push(m)
        let text
        if(m.purpose==='orchestrate')text=JSON.stringify({steps:[{tool:'project',argument:''}],format:'none',scope:'structure'})
        else if(m.purpose==='project_plan')text=JSON.stringify({action:'edit',plan:'Create the requested local app and tests.',search:'README.md'})
        else if(m.purpose==='project_edit'){
          editCount++
          if(editCount===2)assert.match(m.messages.map(row=>row.content).join('\n'),/invalid edit was rolled back|Unexpected token|SyntaxError/iu)
          text=proposal(editCount===1?broken:files)
        }else if(m.purpose==='project_probe')text='{}'
        else throw Error('Unexpected fixture generation '+m.purpose)
        return {type:'done',text,inputTokens:40,outputTokens:20,truncated:false}
      }
      if(m.op==='capabilities')return {version:'fixture',platform:'test',tools:{project:true,node:true,typescript:true,publicWeb:false}}
      if(m.op==='watch')return {enabled:false,paused:false,tasks:0,changes:0,state:'disabled',jobs:[]}
      if(m.op==='project_jobs')return {enabled:false,paused:false,jobs:[],more:null}
      assert.ok(['permissions','list','save','verify','project_symbols','check','probe','commit','runtime_end'].includes(m.op),command+'.'+m.op)
      const receipt=await native.request(m)
      if(m.op==='save')saved={...m.chat,rev:receipt.rev}
      if(m.op==='check')checks.push({request:m,receipt})
      if(m.op==='commit')commits.push({request:m,receipt})
      return receipt
    })
    await page.addInitScript(()=>{
      localStorage.setItem('ui_language','en')
      window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(command,args={})=>window.creationRequest(command,args.message??args)}
    })
    const waitFor=async(predicate,message)=>{
      for(let i=0;i<200&&!predicate();i++)await new Promise(resolve=>setTimeout(resolve,100))
      assert.ok(predicate(),message)
    }
    await page.goto('http://localhost/')
    await page.getByRole('button',{name:'New code project',exact:true}).click()
    const dialog=page.getByRole('dialog',{name:'New code project'})
    await dialog.getByRole('textbox',{name:'Project name'}).fill(title)
    await dialog.getByRole('button',{name:'Choose empty folder'}).click()
    await dialog.getByText(/Empty folder confirmed/).waitFor()
    assert.equal(commits.length,0)
    assert.equal(generations.length,0)
    assert.equal(calls.filter(row=>row.command==='release_folder').length,1)
    await dialog.getByRole('button',{name:'Create project',exact:true}).click()
    await dialog.waitFor({state:'detached'})
    await waitFor(()=>commits.length===1&&saved?.versions?.length===1,'Seed must persist')
    assert.deepEqual(commits[0].request.files,seed)
    const first=commits[0],owner=first.request.id
    assert.equal(await readFile(join(first.receipt.path,'README.md'),'utf8'),seed['README.md'])
    const input=page.locator('.sdComposer textarea')
    await input.fill(goal)
    await page.getByRole('button',{name:'Send message',exact:true}).click()
    await waitFor(()=>saved?.versions?.length===2&&saved.messages.at(-1)?.state==='done','Corrected complete version must persist')
    assert.equal(editCount,2)
    assert.equal(commits.length,2,'Failed proposal must not be committed')
    assert.ok(checks.some(({receipt})=>!receipt.ok&&receipt.kind==='syntax'&&receipt.errors.some(error=>error.includes('lib/total.mjs'))))
    assert.ok(checks.some(({receipt})=>receipt.ok&&receipt.kind==='tests'&&receipt.tests===1))
    const second=commits[1],expected={...seed,...files}
    assert.deepEqual(second.request.files,expected)
    for(const [path,text] of Object.entries(expected))assert.equal(await readFile(join(second.receipt.path,path),'utf8'),text,path)
    const data=await native.request({op:'list'})
    const persisted=data.find(chat=>chat.id===owner)
    assert.equal(persisted.selected,second.request.version)
    assert.equal(persisted.versions[1].parent,first.request.version)
    assert.equal(persisted.versions[1].hash,hash(expected))
    assert.equal(persisted.versions[1].report.ok,true)
    assert.ok(frames.some(({op,frame})=>op==='open'&&frame.ok&&!frame.blank&&frame.styleLoaded&&frame.scriptLoaded&&
      frame.scriptAssets.some(asset=>asset.path==='app.mjs'&&asset.loaded)&&frame.errors.length===0))

    // Via the actual Desktop panel, display a fresh rendered saved version.
    await page.getByRole('button',{name:'Preview',exact:true}).click()
    await page.locator('.sdPvFrame').waitFor()
    const shown=await page.locator('.sdPvFrame').getAttribute('src')
    assert.match(shown,/^data:image\/jpeg;base64,/)
    await page.reload()
    await page.getByRole('button',{name:'Project',exact:true}).click()
    await page.locator('.sdRepository').waitFor()
    await page.getByRole('button',{name:'Restore parent version'}).click()
    await waitFor(()=>saved.selected===first.request.version,'Restore the original seed')
    await page.locator('.sdRepository select[aria-label="Version"]').selectOption(second.request.version)
    await waitFor(()=>saved.selected===second.request.version,'Reopen the verified version')
    assert.deepEqual(await native.request({op:'verify',id:owner,version:first.request.version,files:seed}),{matches:true,path:first.receipt.path})
    assert.deepEqual(await native.request({op:'verify',id:owner,version:second.request.version,files:expected}),{matches:true,path:second.receipt.path})

    // Independent live-browser exercise of the persisted bytes. The inputs
    // and assertions below are not supplied to the deterministic model stub.
    await page.close()
    const persistedFiles=Object.fromEntries(await Promise.all(Object.keys(expected).map(async path=>[path,await readFile(join(second.receipt.path,path),'utf8')])))
    const opened=await preview.request({op:'open',files:persistedFiles,width:900,height:650})
    assert.ok(opened.ok&&!opened.blank&&opened.styleLoaded&&opened.scriptLoaded)
    assert.deepEqual(opened.scriptAssets,[{path:'app.mjs',loaded:true}])
    assert.match(opened.text,/Total: 0/)
    const step=(action,target,value='')=>({action,target,value})
    const exercised=await preview.request({op:'exercise',steps:[step('fill','#amount','7'),step('click','Add'),step('see','Total: 7'),
      step('fill','#amount','-3'),step('click','Add'),step('see','Total: 4'),step('click','Reset'),step('see','Total: 0')]})
    assert.equal(exercised.assertions,3)
    assert.ok(exercised.trace.every(row=>row.ok)&&exercised.errors.length===0)
    assert.deepEqual(await readdir(folder),[])
    console.log(JSON.stringify({fixture:'empty-folder-app',files:Object.keys(expected).length,hash:hash(expected),
      nativeChecks:checks.map(({receipt:r})=>({kind:r.kind,ok:r.ok,syntax:r.syntax,tests:r.tests})),
      modelStubCalls:generations.map(m=>m.purpose),realModelCalls:0,browserAssertions:exercised.assertions,
      committedVersions:commits.length,restoredAndReopened:true,externalFolderEntries:0}))
  })
