import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {execFileSync,spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {mkdtemp,mkdir,readFile,readdir,rm,stat,writeFile} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {chromium} from 'playwright'
import {build} from 'vite'

const binary=process.env.SOULDEX_PATCH_TEST_BINARY
let assets,browser
before(async()=>{
  if(!binary)return
  const bundle=await build({configFile:false,logLevel:'error',build:{write:false,minify:false}})
  assets=new Map(bundle.output.map(item=>['/'+item.fileName,item.code??item.source]))
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'})})
})
after(async()=>{await browser?.close()})

const owner='a'.repeat(32),ids=['1'.repeat(32),'2'.repeat(32),'3'.repeat(32)]
const hash=text=>createHash('sha256').update(text).digest('hex')
const treeHash=files=>hash(JSON.stringify(Object.keys(files).sort().map(p=>[p,files[p]])))
const snapshots=[
  {'src/value.ts':'export const amount=1\n','docs/note.md':'Original\n','src/old.ts':'export const old=true\n'},
  {'src/value.ts':'export const amount=1\n','docs/note.md':'Earlier decision\n','src/old.ts':'export const old=true\n'},
  {'src/value.ts':'export const amount=2\n','docs/note.md':'Earlier decision\n','src/חדש.ts':'export const fresh=true'}
]

function bridge(){
  const child=spawn(binary,['--ignored','--exact','studio::tests::offline_project_patch_bridge','--nocapture','--test-threads=1'],
    {stdio:['pipe','pipe','pipe']})
  let waiting,stderr=''
  child.stderr.on('data',b=>{stderr+=b})
  const lines=createInterface({input:child.stdout})
  lines.on('line',line=>{
    if(!line.startsWith('PROJECT_PATCH_RESULT='))return
    const response=JSON.parse(line.slice('PROJECT_PATCH_RESULT='.length))
    const {resolve,reject}=waiting
    waiting=undefined
    if(response.error)reject(Error(response.error))
    else resolve(response.reply)
  })
  child.on('error',error=>waiting?.reject(error))
  const closed=new Promise(resolve=>child.on('close',code=>{
    waiting?.reject(Error(stderr||'Native project patch bridge closed'));resolve(code)
  }))
  return {request:message=>new Promise((resolve,reject)=>{
    assert.equal(waiting,undefined)
    waiting={resolve,reject}
    child.stdin.write(JSON.stringify(message)+'\n')
  }),close:async()=>{child.stdin.end();assert.equal(await closed,0,stderr);lines.close()}}
}

async function applyPatch(t,patch){
  const work=await mkdtemp('/private/tmp/.souldex-patch-ui-')
  t.after(()=>rm(work,{recursive:true,force:true}))
  for(const [path,text] of Object.entries(snapshots[1])){
    await mkdir(dirname(join(work,path)),{recursive:true})
    await writeFile(join(work,path),text)
  }
  execFileSync('/usr/bin/git',['apply','--no-index','--whitespace=nowarn',patch.path],
    {cwd:work,env:{HOME:work,GIT_CONFIG_NOSYSTEM:'1'}})
  async function inspect(folder='',files={}){
    for(const entry of await readdir(join(work,folder),{withFileTypes:true})){
      const path=folder?folder+'/'+entry.name:entry.name
      if(entry.isDirectory())await inspect(path,files)
      else files[path]=await readFile(join(work,path),'utf8')
    }
    return files
  }
  assert.deepEqual(await inspect(),snapshots[2])
  // Verify reversal independently on the disposable external work tree.
  // Neither saved native version nor the user's original files are changed.
  execFileSync('/usr/bin/git',['apply','-R','--no-index','--whitespace=nowarn',patch.path],
    {cwd:work,env:{HOME:work,GIT_CONFIG_NOSYSTEM:'1'}})
  assert.deepEqual(await inspect(),snapshots[1])
}

for(const he of [false,true])test('selected comparison is reviewed, applied and reopened through the native patch workflow '+(he?'Hebrew':'English'),
  {skip:!binary&&'requires the isolated native project patch bridge',timeout:60000},async t=>{
    const native=bridge()
    const page=await browser.newPage({offline:true,viewport:{width:he?390:1280,height:800},locale:he?'he-IL':'en-US'})
    const errors=[],calls=[],receipts=[]
    let loseAcknowledgement=!he
    let earlierSelectionSaved,holdReselection
    page.setDefaultTimeout(7000)
    page.on('pageerror',e=>errors.push(e.message))
    t.after(async()=>{await page.close();await native.close();assert.deepEqual(errors,[])})
    const versions=[]
    for(const [i,files] of snapshots.entries()){
      const id=ids[i]
      const committed=await native.request({op:'commit',id:owner,version:id,files})
      assert.equal(committed.matches,true)
      versions.push({id,owner,project:true,title:'Private project',files,path:committed.path,checks:[],created:i+1,
        parent:i?ids[0]:undefined,hash:treeHash(files),model:'unavailable'})
    }
    await native.request({op:'save',id:owner,rev:0,chat:{id:owner,title:'Private project',updated:3,selected:ids[2],
      project:true,model:'unavailable',policy:'off',versions,messages:[{id:'a1',role:'assistant',state:'done',version:ids[2],content:'Private project ready'}]}})
    await page.route('**/*',route=>{
      const url=new URL(route.request().url()),path=url.pathname==='/'?'/index.html':url.pathname
      if(url.origin!=='http://localhost'||!assets.has(path)){errors.push(path);return route.abort()}
      return route.fulfill({body:Buffer.from(assets.get(path)),contentType:path.endsWith('.js')?'application/javascript':
        path.endsWith('.css')?'text/css':path.endsWith('.html')?'text/html':'application/octet-stream'})
    })
    await page.exposeFunction('patchRequest',async(op,m)=>{
      calls.push({op,...m})
      if(m.op==='models')return {models:[]}
      if(m.op==='permissions')return {mode:'auto',isolated:true}
      if(m.op==='watch')return {enabled:false,paused:false,tasks:0,changes:0,state:'disabled',jobs:[]}
      if(m.op==='capabilities')return {version:'fixture',platform:'test',tools:{}}
      if(m.op==='reveal_patch'){
        const receipt=receipts.at(-1)
        assert.deepEqual(m,{op:'reveal_patch',id:receipt.id,parent:receipt.parent,version:receipt.version,
          patch:receipt.path.split('/').at(-1),sha256:receipt.sha256,bytes:receipt.bytes})
        return {path:receipt.path}
      }
      assert.ok(['list','save','verify','preview_patch','patch'].includes(m.op),m.op)
      if(m.op==='patch')assert.equal(holdReselection,undefined,'Export reached native code before the selection was saved')
      const held=m.op==='save'&&m.chat.selected===ids[2]&&holdReselection
      if(held){
        held.started()
        await held.release
      }
      const result=await native.request(m)
      if(held)holdReselection=undefined
      if(m.op==='save'&&m.chat.selected===ids[1])earlierSelectionSaved?.()
      if(m.op==='patch'){
        receipts.push(result)
        if(loseAcknowledgement){
          loseAcknowledgement=false
          throw Error('Fixture interrupted after the native export committed')
        }
      }
      return result
    })
    await page.addInitScript(({owner,he})=>{
      localStorage.setItem('conversation',owner)
      localStorage.setItem('ui_language',he?'he':'en')
      window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(op,{message})=>window.patchRequest(op,message)}
    },{owner,he})
    await page.goto('http://localhost/')
    const panel=page.locator('.sdBarEnd').getByRole('button',{name:he?'פרויקט':'Project',exact:true})
    const pane=page.locator('.sdRepository')
    const exportButton=pane.getByRole('button',{name:he?'ייצוא שינויים':'Export changes',exact:true})
    const compare=pane.locator('.sdCompareTo select')
    const compareSummary=pane.getByText(he?'השוואת גרסאות':'Compare versions',{exact:true})
    const dialog=page.locator('dialog.sdPatchReview[open]')
    const confirm=dialog.getByRole('button',{name:he?'שמירת קובץ שינויים':'Save patch',exact:true})
    const exported=pane.locator('.sdRepoStatus details').filter({hasText:he?'השינויים יוצאו לקובץ':'Changes exported'})
    await panel.click()
    await compareSummary.click()
    await compare.selectOption('1')
    await exportButton.click()
    await dialog.waitFor()
    assert.match(await dialog.locator('h2').innerText(),he?/מגרסה 2 לגרסה 3/u:/version 2 to version 3/u)
    const shown=await dialog.locator('pre').textContent()
    assert.match(shown,/src\/value\.ts/)
    assert.doesNotMatch(shown,/docs\/note\.md/)
    assert.equal(calls.filter(m=>m.op==='patch').length,0)
    await dialog.getByRole('button',{name:he?'ביטול':'Cancel',exact:true}).click()
    await exportButton.click()
    await dialog.waitFor()
    await confirm.click()
    if(!he){
      const resume=pane.getByRole('button',{name:'Resume export',exact:true})
      await resume.waitFor()
      await dialog.waitFor({state:'detached'})
      assert.equal(receipts.length,1)
      assert.equal(await exported.count(),0)
      const written=receipts[0]
      const originalFile=await stat(written.path)
      const before=await native.request({op:'list'})
      const saved=before[0].versions.find(v=>v.id===ids[2])
      assert.equal(saved.pendingPatch.request,calls.find(m=>m.op==='patch').request)
      assert.equal(saved.patchExport,undefined)
      await page.reload()
      await panel.click()
      await resume.waitFor()
      assert.equal(receipts.length,1,'Opening the app must wait for explicit resume')
      const picker=pane.locator('.sdPvTop select')
      const earlierSaved=new Promise(resolve=>{earlierSelectionSaved=resolve})
      await picker.selectOption(ids[1])
      await earlierSaved
      let signalReselection,releaseReselection
      const reselectionStarted=new Promise(resolve=>{signalReselection=resolve})
      holdReselection={started:signalReselection,release:new Promise(resolve=>{releaseReselection=resolve})}
      try{
        await picker.selectOption(ids[2])
        await reselectionStarted
        await page.evaluate(()=>{
          window.resumeDigests=0
          const digest=crypto.subtle.digest.bind(crypto.subtle)
          crypto.subtle.digest=async(...args)=>{
            const value=await digest(...args)
            window.resumeDigests++
            return value
          }
        })
        await resume.click()
        await page.waitForFunction(()=>window.resumeDigests>=2)
        assert.equal(calls.filter(m=>m.op==='patch').length,1)
      }finally{
        releaseReselection()
      }
      await exported.waitFor()
      assert.equal(receipts.length,2)
      assert.deepEqual(receipts[1],written)
      assert.equal((await stat(written.path)).ino,originalFile.ino)
      const siblings=await readdir(dirname(written.path))
      assert.deepEqual(siblings.filter(name=>name.endsWith('.patch')),[written.path.split('/').at(-1)])
      assert.equal(await resume.count(),0)
      const after=await native.request({op:'list'})
      assert.equal(after[0].versions.find(v=>v.id===ids[2]).pendingPatch,undefined)
    }
    await exported.waitFor()
    const successfulRequests=he?1:2
    assert.equal(receipts.length,successfulRequests)
    const receipt=receipts[0]
    assert.equal(receipt.parent,ids[1])
    assert.equal(receipt.version,ids[2])
    const bytes=await readFile(receipt.path)
    assert.equal(hash(bytes),receipt.sha256)
    assert.equal(bytes.toString('utf8'),shown)
    await applyPatch(t,receipt)
    assert.equal(await readFile(join(versions[1].path,'src/value.ts'),'utf8'),snapshots[1]['src/value.ts'])
    assert.equal(await readFile(join(versions[2].path,'src/value.ts'),'utf8'),snapshots[2]['src/value.ts'])
    if(!he)await compareSummary.click()
    await compare.selectOption('0')
    const reveal=pane.locator('.sdRepoStatus').getByRole('button',{name:he?'הצגה ב־Finder':'Show in Finder',exact:true})
    await reveal.click()
    assert.equal(calls.filter(m=>m.op==='reveal_patch').at(-1).parent,ids[1])
    await page.reload()
    await panel.click()
    await exported.waitFor()
    await reveal.click()
    assert.equal(calls.filter(m=>m.op==='reveal_patch').at(-1).parent,ids[1])
    await exportButton.click()
    await dialog.waitFor()
    assert.match(await dialog.locator('pre').textContent(),/docs\/note\.md/)
    const modified=join(versions[2].path,'src/value.ts')
    await writeFile(modified,'externally modified')
    try{
      await confirm.click()
      await dialog.waitFor({state:'detached'})
      await pane.getByRole('alert').waitFor()
      assert.equal(receipts.length,successfulRequests)
      assert.equal(calls.filter(m=>m.op==='patch').length,successfulRequests+1)
    }finally{await writeFile(modified,snapshots[2]['src/value.ts'])}
    const dismiss=pane.getByRole('button',{name:he?'ביטול המשך':'Dismiss pending export',exact:true})
    await dismiss.click()
    await dismiss.waitFor({state:'detached'})
    assert.equal(calls.filter(m=>m.op==='patch').length,successfulRequests+1)
    const afterDismiss=await native.request({op:'list'})
    assert.equal(afterDismiss[0].versions.find(v=>v.id===ids[2]).pendingPatch,undefined)
    assert.deepEqual(await readFile(receipt.path),bytes)
    assert.ok(!calls.some(m=>m.op==='generate'||m.op==='execute'||m.op.startsWith('web_')))
  })
