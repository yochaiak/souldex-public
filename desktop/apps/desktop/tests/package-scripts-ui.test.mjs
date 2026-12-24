import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {build} from 'vite'

let browser,assets
before(async()=>{
  const result=await build({configFile:false,logLevel:'error',build:{write:false,minify:false}})
  assets=new Map(result.output.map(item=>['/'+item.fileName,item.code??item.source]))
  browser=await chromium.launch(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN,headless:true}:{channel:'chrome',headless:true})
})
after(async()=>{await browser?.close()})

const hash=text=>createHash('sha256').update(text).digest('hex')
for(const he of [false,true])test('package scripts run and resume from the selected project without an installed model '+(he?'Hebrew TypeScript build':'English Node build'),async t=>{
  const owner='a'.repeat(32),id='b'.repeat(32)
  const resolved=he?['tsc','-p','tsconfig.json']:['node','scripts/build.cjs']
  const files={'package.json':JSON.stringify({scripts:{build:resolved.join(' ')}}),
    'scripts/build.cjs':"const buildOutput='generated'\nconsole.log(buildOutput)"}
  if(he){
    files['tsconfig.json']=JSON.stringify({compilerOptions:{outDir:'dist'},files:['src/index.ts']})
    files['src/index.ts']='export const count:number=3'
  }
  const version={id,owner,project:true,title:'Local package',files,checks:[],created:1,model:'unavailable',
    hash:hash(JSON.stringify(Object.keys(files).sort().map(p=>[p,files[p]])))}
  let saved={id:owner,title:'Local package',updated:1,project:true,model:'unavailable',policy:'off',selected:id,versions:[version],messages:[],rev:1}
  const calls=[],errors=[]
  let persistedLookup
  const lookupSaved=new Promise(resolve=>{persistedLookup=resolve})
  let ticket=0
  const page=await browser.newPage({offline:true,viewport:{width:he?320:1200,height:800},locale:he?'he-IL':'en-US'})
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(7000)
  t.after(async()=>{await page.close();assert.deepEqual(errors,[])})
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),key=url.pathname==='/'?'/index.html':url.pathname
    if(url.origin!=='http://localhost'||!assets.has(key)){errors.push(key);return route.abort()}
    return route.fulfill({body:Buffer.from(assets.get(key)),contentType:key.endsWith('.js')?'application/javascript':key.endsWith('.css')?'text/css':key.endsWith('.html')?'text/html':'application/octet-stream'})
  })
  await page.exposeFunction('packageRequest',async(op,m)=>{
    calls.push({op,...m})
    if(m.op==='list')return [saved]
    if(m.op==='models')return {models:[]}
    if(m.op==='permissions')return {mode:'auto',isolated:true}
    if(m.op==='capabilities')return {version:'1',platform:'fixture',tools:{node:true}}
    if(m.op==='verify')return {matches:true}
    if(m.op==='save'){
      assert.equal(m.rev,saved.rev);saved={...m.chat,rev:m.rev+1}
      if(saved.messages.at(-1)?.state==='done'&&saved.messages.at(-1).content.includes('scripts/build.cjs:1:7'))persistedLookup()
      return {rev:saved.rev}
    }
    if(m.op==='watch')return {enabled:false,paused:false,tasks:0,changes:0,state:'disabled',jobs:[]}
    if(m.op==='runtime_end'||m.op==='revoke_approval')return {ok:true}
    if(m.op==='execute'){
      assert.deepEqual(m.command,['npm','run','build'])
      assert.deepEqual(m.files,files)
      if(!m.ticket)return {approval:{ticket:'package-'+(++ticket),reason:'run',scope:'workspace',
        command:m.command,resolvedCommand:resolved}}
      assert.equal(m.ticket,'package-'+ticket)
      return {ok:true,exitCode:0,elapsedMs:1,output:'Generated output',packageScript:{name:'build',kind:'build',command:resolved,
        artifacts:[{path:'dist/index.js',bytes:9,sha256:hash('generated')}]}}
    }
    throw Error('Unexpected native action '+m.op)
  })
  await page.addInitScript(({id,he})=>{
    localStorage.setItem('conversation',id)
    localStorage.setItem('ui_language',he?'he':'en')
    window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(op,{message})=>window.packageRequest(op,message)}
  },{id:owner,he})
  await page.goto('http://localhost/')
  // Send stays off until the saved conversation opens.
  await page.locator('.sdBarEnd').getByRole('button',{name:he?'פרויקט':'Project',exact:true}).waitFor()
  const button=name=>page.getByRole('button',{name,exact:true})
  const input=page.locator('.sdComposer textarea')
  await input.fill(he?'הרץ npm run build':'Run npm run build')
  const send=button(he?'שליחת הודעה':'Send message')
  // The application has no installed model, but this exact command is
  // supported by the local repository execution path.
  await send.click()
  const approval=page.locator('.sdAccessCard')
  await approval.waitFor()
  assert.deepEqual(await approval.locator('code').allInnerTexts(),['npm run build',resolved.join(' ')])
  await button(he?'סירוב':'Deny').click()
  const resume=button(he?'המשך הפקודה':'Continue command')
  await resume.waitFor()
  await page.reload()
  await resume.waitFor()
  await resume.click()
  await approval.waitFor()
  assert.deepEqual(await approval.locator('code').allInnerTexts(),['npm run build',resolved.join(' ')])
  await button(he?'אישור חד־פעמי':'Allow once').click()
  await page.getByText('dist/index.js',{exact:true}).waitFor()
  assert.equal(await resume.count(),0)
  assert.equal(saved.messages.at(-1).packageRun.phase,'complete')
  assert.equal(saved.messages.at(-1).execution[0].packageScript.artifacts[0].sha256,hash('generated'))
  await page.reload()
  await page.getByText('dist/index.js',{exact:true}).waitFor()
  assert.equal(calls.filter(m=>m.op==='execute'&&m.ticket).length,1)
  const verificationCount=calls.filter(m=>m.op==='verify').length
  await input.fill(he?'מצא את כל ההפניות לbuildOutput':'Find all references to buildOutput')
  await send.click()
  await page.getByText('scripts/build.cjs:1:7',{exact:true}).waitFor()
  await page.getByText('scripts/build.cjs:2:13',{exact:true}).waitFor()
  await lookupSaved
  assert.ok(calls.filter(m=>m.op==='verify').length>verificationCount)
  assert.deepEqual(Object.fromEntries(saved.versions[0].contents.map(([path,i])=>[path,saved.dictionary[i]])),files)
  await page.reload()
  await page.getByText('scripts/build.cjs:1:7',{exact:true}).waitFor()
  assert.ok(!calls.some(m=>m.op==='generate'||m.op.startsWith('web_')||m.action==='install'))
})
