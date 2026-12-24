import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {build} from 'vite'

const binary=process.env.SOULDEX_PROJECT_SYMBOLS_TEST_BINARY
const owner='a'.repeat(32),version='d'.repeat(32)
const files={
  'tsconfig.json':JSON.stringify({compilerOptions:{target:'ES2022',module:'ESNext',moduleResolution:'Bundler',allowJs:true,types:[]}}),
  'src/core.ts':'// 🧪\r\nexport function parse(v:number){return v*2}\r\n',
  'src/alias.ts':"export {parse as decode} from './core'\n",
  'src/app.js':"import {decode as convert} from './alias'\nconst result=convert(2)\n// parse convert\nconst text='parse convert'\nfunction demo(){const parse=1; return parse}\nthrow Error('source must never execute')\n",
  'src/other.ts':"export function parse(v:string){return v.toUpperCase()}\nparse('x')\n",
  'src/ambiguous.ts':'function one(){const value=1;return value}\nfunction two(){const value=2;return value}\n',
  'src/other.py':'def double(x):\n    return x*2\nresult=double(3)\n',
  'README.md':'parse appears here as text.\n'
}
const hash=createHash('sha256').update(JSON.stringify(Object.keys(files).sort().map(path=>[path,files[path]]))).digest('hex')
let browser,assets
before(async()=>{
  if(!binary)return
  const result=await build({configFile:false,logLevel:'error',build:{write:false,minify:false}})
  assets=new Map(result.output.map(item=>['/'+item.fileName,item.code??item.source]))
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'})})
})
after(async()=>{await browser?.close()})
function bridge(){
  const child=spawn(binary,['--ignored','--exact','studio::project_symbols::tests::offline_project_symbols_bridge','--nocapture','--test-threads=1'],{stdio:['pipe','pipe','pipe']})
  const lines=createInterface({input:child.stdout})
  let waiting,chain=Promise.resolve(),stderr=''
  child.stderr.on('data',chunk=>{stderr+=chunk})
  lines.on('line',line=>{
    if(!line.startsWith('PROJECT_SYMBOLS_RESULT='))return
    const value=JSON.parse(line.slice('PROJECT_SYMBOLS_RESULT='.length))
    const {resolve,reject}=waiting;waiting=undefined
    if(value.error)reject(Error(value.error));else resolve(value.reply)
  })
  const closed=new Promise(resolve=>child.on('close',code=>{waiting?.reject(Error(stderr||'Native bridge closed'));resolve(code)}))
  return {request:message=>{
    const promise=chain.then(()=>new Promise((resolve,reject)=>{waiting={resolve,reject};child.stdin.write(JSON.stringify(message)+'\n')}))
    chain=promise.catch(()=>{});return promise
  },close:async()=>{await chain;child.stdin.end();assert.equal(await closed,0,stderr);lines.close()}}
}

for(const he of [false,true])test('Semantic project navigation through normal no-model conversation '+(he?'Hebrew':'English'),{skip:!binary,timeout:60000},async t=>{
  const native=bridge(),calls=[],receipts=[],errors=[]
  const committed=await native.request({op:'commit',id:owner,version,files})
  let saved={id:owner,title:'Private parser project',updated:1,project:true,selected:version,policy:'off',versions:[{
    id:version,owner,hash,files,path:committed.path,title:'Parser project',project:true,checks:[],created:1
  }],messages:[{id:'b'.repeat(32),role:'assistant',state:'done',version,content:'Private project ready'}]}
  await native.request({op:'save',id:owner,rev:0,chat:saved})
  const page=await browser.newPage({offline:true,viewport:{width:he?430:1250,height:850},locale:he?'he-IL':'en-US'})
  page.setDefaultTimeout(12000)
  page.on('pageerror',error=>errors.push(error.message))
  t.after(async()=>{await page.close();await native.close();assert.deepEqual(errors,[])})
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),path=url.pathname==='/'?'/index.html':url.pathname
    if(url.origin!=='http://localhost'||!assets.has(path)){errors.push(path);return route.abort()}
    return route.fulfill({body:Buffer.from(assets.get(path)),contentType:path.endsWith('.js')?'application/javascript':path.endsWith('.css')?'text/css':path.endsWith('.html')?'text/html':'application/octet-stream'})
  })
  await page.exposeFunction('symbolRequest',async(command,m)=>{
    calls.push({command,...m})
    if(m.op==='models')return {models:[],localOnly:true}
    if(m.op==='permissions')return {mode:'auto',isolated:true}
    if(m.op==='capabilities')return {version:'fixture',platform:'test',tools:{project:true,typescript:true,node:true}}
    if(m.op==='watch')return {enabled:false,paused:false,tasks:0,changes:0,state:'disabled',jobs:[]}
    assert.ok(['list','save','verify','project_symbols'].includes(m.op),m.op)
    const value=await native.request(m)
    if(m.op==='project_symbols')receipts.push(value)
    if(m.op==='save')saved={...m.chat,rev:value.rev}
    return value
  })
  await page.addInitScript(({owner,he})=>{
    localStorage.setItem('conversation',owner);localStorage.setItem('ui_language',he?'he':'en')
    window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(command,{message})=>window.symbolRequest(command,message)}
  },{owner,he})
  await page.goto('http://localhost/')
  // Send stays off until the saved conversation opens.
  await page.getByText('Private project ready',{exact:true}).waitFor()
  const input=page.locator('.sdComposer textarea'),send=page.getByRole('button',{name:he?'שליחת הודעה':'Send message',exact:true})
  const ask=async text=>{
    const before=saved.messages.length
    await input.fill(text);await send.click()
    for(let i=0;i<160&&(saved.messages.length<=before||saved.messages.at(-1)?.state!=='done');i++)await new Promise(r=>setTimeout(r,50))
    assert.ok(saved.messages.length>before,'New user turn must persist')
    assert.equal(saved.messages.at(-1)?.state,'done',JSON.stringify(saved.messages.at(-1)))
    return saved.messages.at(-1).content
  }
  if(he){
    const text=await ask('איפה מוגדר `convert` בקובץ `src/app.js` בשורה 2?')
    assert.match(text,/TypeScript 6\.0\.3/u)
    assert.match(text,/נמצאו 1 מיקומי הגדרה מקומיים/u)
    assert.match(text,/src\/core\.ts:2:17/u)
    assert.equal(receipts[0].rows[0].name,'parse')
    const fallback=await ask('מצא את כל ההפניות של `double` בקובץ `src/other.py`')
    assert.match(fallback,/התאמות טקסטואליות/u)
    assert.match(fallback,/src\/other\.py:1:5/u)
    assert.equal(receipts.length,1)
  }else{
    const text=await ask('Find references to `parse` in `src/core.ts`')
    assert.match(text,/TypeScript 6\.0\.3/u)
    assert.match(text,/Resolved 6 symbol-linked reference locations/u)
    assert.match(text,/src\/app\.js:2:14/u)
    assert.match(text,/src\/alias\.ts:1:18/u)
    assert.doesNotMatch(text,/src\/other\.ts|README\.md|src\/app\.js:3:|src\/app\.js:4:|src\/app\.js:5:/u)
    const request=calls.find(m=>m.op==='project_symbols')
    assert.deepEqual(Object.keys(request).sort(),['command','hash','kind','op','owner','path','symbol','version'])
    assert.equal(request.hash,hash);assert.equal(request.version,version)
    const ambiguous=await ask('Find references to `value` in `src/ambiguous.ts`')
    assert.match(ambiguous,/several distinct bindings/u);assert.match(ambiguous,/src\/ambiguous\.ts:1:/u);assert.match(ambiguous,/src\/ambiguous\.ts:2:/u)
    const exact=await ask('Find semantic references to value in src/ambiguous.ts at line 2')
    assert.match(exact,/Resolved 2 symbol-linked reference locations/u);assert.doesNotMatch(exact,/src\/ambiguous\.ts:1:/u)
    const lexical=await ask('Find all references to parse')
    assert.match(lexical,/identifier occurrences including comments and strings/u);assert.match(lexical,/README\.md/u);assert.match(lexical,/src\/other\.ts/u)
    assert.equal(receipts.length,3)
  }
  await page.reload()
  await page.locator('.sdResponse').last().waitFor()
  assert.equal(await readFile(join(committed.path,'src/core.ts'),'utf8'),files['src/core.ts'])
  assert.equal(await readFile(join(committed.path,'src/app.js'),'utf8'),files['src/app.js'])
  const before=calls.filter(m=>m.op==='project_symbols').length
  await writeFile(join(committed.path,'src/core.ts'),'export const parse=0\n')
  await input.fill(he?'איפה מוגדר `convert` בקובץ `src/app.js` בשורה 2?':'Find references to `parse` in `src/core.ts`')
  await send.click()
  await page.getByText(he?'התיקייה השתנתה. יש לפתוח עותק פרטי חדש לפני עריכה.':'The saved folder has changed. Open a fresh private copy before editing.',{exact:true}).first().waitFor()
  assert.equal(calls.filter(m=>m.op==='project_symbols').length,before)
  assert.equal(calls.some(m=>m.op==='generate'||m.op==='execute'||m.op==='install'||m.op.startsWith('web_')),false)
})
