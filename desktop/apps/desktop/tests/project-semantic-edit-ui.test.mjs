import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {build} from 'vite'

const binary=process.env.SOULDEX_PROJECT_SYMBOLS_TEST_BINARY
const owner='a'.repeat(32),version='e'.repeat(32)
const filler=(name,count)=>Array.from({length:count},(_,i)=>`// ${name} retained project documentation ${i}: details remain local.\n`).join('')
const declaration='export function parse(value: number){return value*2}'
const changedDeclaration='export function parse(input: {value: number}){return input.value*2}'
const first='export function first(n: number){return convert(makeInput(n))}'
const second='export function second(n: number){return convert(makeInput(n+1))}'
const helper='function makeInput(n: number){return n+1}'
const alias="export {parse as decode} from './core.js'"
const files={
  'package.json':JSON.stringify({type:'module'}),
  'tsconfig.json':JSON.stringify({compilerOptions:{target:'ES2022',module:'ESNext',moduleResolution:'Bundler',strict:true,types:['node']}}),
  'src/core.ts':filler('core',250)+declaration+'\n',
  'src/alias.ts':alias+'\n',
  'src/consumer.ts':"import {decode as convert} from './alias.js'\n"+filler('first section',230)+first+'\n'+filler('helper section',230)+helper+'\n'+filler('second section',230)+second+'\n',
  'src/decoy.ts':"export function parse(value: string){return value.toUpperCase()}\nparse('unchanged')\n// parse parse parse\n",
  'tests/parser.test.ts':filler('test expectations',150)+"import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport {parse} from '../src/core.js'\nimport {first,second} from '../src/consumer.js'\nimport {parse as decoy} from '../src/decoy.js'\ntest('new object argument',()=>assert.equal((parse as unknown as (arg:{value:number})=>number)({value:4}),8))\ntest('existing wrapper results and decoy',()=>{assert.equal(first(2),6);assert.equal(second(6),16);assert.equal(decoy('ok'),'OK')})\n"
}
const desired={...files,'src/core.ts':files['src/core.ts'].replace(declaration,changedDeclaration),'src/consumer.ts':files['src/consumer.ts']
  .replace(first,first.replace('convert(makeInput(n))','convert({value: makeInput(n)})'))
  .replace(second,second.replace('convert(makeInput(n+1))','convert({value: makeInput(n+1)})'))}
const hash=createHash('sha256').update(JSON.stringify(Object.keys(files).sort().map(path=>[path,files[path]]))).digest('hex')
const goal='Change `parse` in `src/core.ts` to take one object with a numeric `value` property instead of a number. Update all actual callers to pass the object and preserve the input normalization helper, existing results, tests and unrelated modules.'
const required=[['src/core.ts',declaration],['src/alias.ts',alias],['src/consumer.ts',first],['src/consumer.ts',second],['src/consumer.ts',helper]]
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
    const value=JSON.parse(line.slice('PROJECT_SYMBOLS_RESULT='.length));const {resolve,reject}=waiting;waiting=undefined
    if(value.error)reject(Error(value.error));else resolve(value.reply)
  })
  const closed=new Promise(resolve=>child.on('close',code=>{waiting?.reject(Error(stderr||'Native bridge closed'));resolve(code)}))
  return {request:message=>{const promise=chain.then(()=>new Promise((resolve,reject)=>{waiting={resolve,reject};child.stdin.write(JSON.stringify(message)+'\n')}));chain=promise.catch(()=>{});return promise},
    close:async()=>{await chain;child.stdin.end();assert.equal(await closed,0,stderr);lines.close()}}
}
function visibleSources(prompt){
  const result=new Map()
  for(const match of prompt.matchAll(/^FILE "([^"]+)" \((?:complete|excerpt at line \d+)\)\n([\s\S]*?)\nEND FILE$/gmu)){
    const views=result.get(match[1])??[];views.push(match[2]);result.set(match[1],views)
  }
  return result
}
const missingFrom=views=>required.filter(([path,text])=>!(views.get(path)??[]).some(view=>view.includes(text)))

async function exercise(t,semantic){
  const native=bridge(),calls=[],checks=[],prompts=[],commits=[],errors=[]
  const original=await native.request({op:'commit',id:owner,version,files})
  let saved={id:owner,title:'Parser contract project',updated:1,project:true,selected:version,model:'local',policy:'off',versions:[{
    id:version,owner,hash,files,path:original.path,title:'Parser contract',project:true,checks:[],created:1,model:'local'
  }],messages:[{id:'c'.repeat(32),role:'assistant',state:'done',version,content:'Private project ready'}]}
  await native.request({op:'save',id:owner,rev:0,chat:saved})
  const page=await browser.newPage({offline:true,viewport:{width:1280,height:850},locale:'en-US'})
  page.setDefaultTimeout(15000);page.on('pageerror',error=>errors.push(error.message))
  t.after(async()=>{await page.close();await native.close();assert.deepEqual(errors,[])})
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),path=url.pathname==='/'?'/index.html':url.pathname
    if(url.origin!=='http://localhost'||!assets.has(path)){errors.push(path);return route.abort()}
    return route.fulfill({body:Buffer.from(assets.get(path)),contentType:path.endsWith('.js')?'application/javascript':path.endsWith('.css')?'text/css':path.endsWith('.html')?'text/html':'application/octet-stream'})
  })
  await page.exposeFunction('editRequest',async(command,m)=>{
    calls.push({command,...m})
    if(m.op==='models')return {models:['local'],localOnly:true}
    if(m.op==='permissions')return {mode:'auto',isolated:true}
    if(m.op==='capabilities')return {version:'fixture',platform:'test',tools:{project:true,typescript:true,node:true}}
    if(m.op==='watch')return {enabled:false,paused:false,tasks:0,changes:0,state:'disabled',jobs:[]}
    if(m.op==='generate'){
      let text
      if(m.purpose==='orchestrate')text=JSON.stringify({steps:[{tool:'project',argument:''}],format:'none',scope:'structure'})
      else if(m.purpose==='project_plan')text=JSON.stringify({action:'edit',plan:'Update the named API and all callers.',search:'src/decoy.ts parse'})
      else if(m.purpose==='project_probe')text='{}'
      else if(m.purpose==='project_edit'){
        const prompt=m.messages.map(row=>row.content).join('\n')
        const views=visibleSources(prompt),missing=missingFrom(views)
        prompts.push({prompt,paths:[...views.keys()],missing})
        if(missing.length){
          text=JSON.stringify({summary:'Read exact source needed for this edit.',edits:missing.map(([path,find])=>({op:'read',path,find,content:''}))})
        }else text=JSON.stringify({summary:'Updated the named parser and both call sites.',edits:[
          {op:'replace',path:'src/core.ts',find:declaration,content:changedDeclaration},
          {op:'replace',path:'src/consumer.ts',find:first,content:first.replace('convert(makeInput(n))','convert({value: makeInput(n)})')},
          {op:'replace',path:'src/consumer.ts',find:second,content:second.replace('convert(makeInput(n+1))','convert({value: makeInput(n+1)})')}
        ]})
      }else throw Error('Unexpected generation '+m.purpose)
      return {type:'done',text,inputTokens:40,outputTokens:20,truncated:false}
    }
    if(m.op==='project_symbols'&&!semantic)throw Error('project_symbols_unavailable')
    assert.ok(['list','save','verify','project_symbols','check','probe','commit'].includes(m.op),m.op)
    const result=await native.request(m)
    if(m.op==='save')saved={...m.chat,rev:result.rev}
    if(m.op==='check')checks.push(result)
    if(m.op==='commit')commits.push({request:m,receipt:result})
    return result
  })
  await page.addInitScript(owner=>{localStorage.setItem('conversation',owner);localStorage.setItem('ui_language','en');window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(command,{message})=>window.editRequest(command,message)}},owner)
  await page.goto('http://localhost/')
  await page.locator('.sdBarEnd').getByRole('button',{name:'Project',exact:true}).waitFor()
  await page.locator('.sdComposer textarea').fill(goal)
  try{await page.getByRole('button',{name:'Send message',exact:true}).click()}
  catch(error){throw Error('Composer unavailable: '+(await page.locator('body').innerText()).slice(0,2000)+' · '+calls.map(m=>m.op).join(', '),{cause:error})}
  for(let i=0;i<300&&(saved.messages.length<3||!['done','error'].includes(saved.messages.at(-1)?.state));i++)await new Promise(r=>setTimeout(r,50))
  assert.ok(saved.messages.length>=3,'Expected the conversation to finish')
  assert.ok(['done','error'].includes(saved.messages.at(-1)?.state),JSON.stringify(saved.messages.at(-1)))
  assert.ok(checks.length>=1,'The native baseline must run')
  assert.equal(checks[0].ok,false,'The original object argument test genuinely fails')
  assert.equal(checks[0].kind,'tests')
  assert.equal(calls.some(m=>m.op==='execute'||m.op==='install'||m.op.startsWith('web_')),false)
  assert.equal(await readFile(join(original.path,'src/core.ts'),'utf8'),files['src/core.ts'])
  assert.equal(await readFile(join(original.path,'src/consumer.ts'),'utf8'),files['src/consumer.ts'])
  if(semantic){
    assert.ok(commits.length===1,JSON.stringify({checks,prompts:prompts.map(p=>p.missing),last:saved.messages.at(-1)}))
    assert.equal(saved.selected,commits[0].request.version)
    assert.equal(saved.versions.at(-1).report.ok,true)
    assert.equal(saved.versions.at(-1).report.typescript.ok,true)
    assert.deepEqual(commits[0].request.files,desired)
    assert.deepEqual(prompts[0].missing,[['src/consumer.ts',helper]],'Compiler contexts contain every actual reference, a distinct unlinked helper requires a read')
    assert.equal(prompts.length,2,'One explicit source read followed by one actual edit')
    assert.deepEqual(prompts[1].missing,[])
    assert.match(prompts[0].prompt,/Verified original TypeScript\/JavaScript symbol references/u)
    assert.equal(saved.versions.at(-1).route.attempts,1)
    assert.ok(saved.versions.at(-1).route.received.includes('src/consumer.ts'))
    assert.ok(saved.messages.at(-1).activity.some(row=>row.includes('Compiler-linked source contexts')))
    const check=await native.request({op:'check',files:{...commits[0].request.files,'tests/additional.test.ts':"import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport {parse} from '../src/core.js'\nimport {first,second} from '../src/consumer.js'\nimport {parse as decoy} from '../src/decoy.js'\ntest('independent inputs',()=>{assert.equal(parse({value:-3}),-6);assert.equal(first(-2),-2);assert.equal(second(10),24);assert.equal(decoy('local'),'LOCAL')})\n"}})
    assert.equal(check.ok,true,JSON.stringify(check));assert.equal(check.tests,2)
    assert.equal(await readFile(join(commits[0].receipt.path,'src/decoy.ts'),'utf8'),files['src/decoy.ts'])
    assert.equal(await readFile(join(commits[0].receipt.path,'tests/parser.test.ts'),'utf8'),files['tests/parser.test.ts'])
  }else{
    assert.ok(prompts[0].missing.length>0)
    // The prior lexical context offers bounded reads, but cannot present both
    // separated caller statements in one ordinary file excerpt.
    assert.equal(commits.length,0,JSON.stringify(prompts.map(p=>p.missing)))
    assert.equal(saved.selected,version)
    assert.equal(prompts.length,3)
  }
  return {checks:checks.length,editPrompts:prompts.length,firstMissing:prompts[0].missing.length,commits:commits.length}
}

test('Semantic context preserves a real cross-module signature edit and bounded additional read against the same lexical workflow',{skip:!binary,timeout:120000},async t=>{
  const prior=await exercise(t,false)
  const linked=await exercise(t,true)
  assert.ok(linked.firstMissing<prior.firstMissing)
  assert.equal(linked.commits,1)
  assert.equal(prior.commits,0)
})
