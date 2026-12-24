import assert from 'node:assert/strict'
import {test} from 'node:test'
import {identityQuestion} from '../src/chat/identityProof.ts'
import {rolldown} from 'rolldown'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

const source=fileURLToPath(new URL('../src/chat/',import.meta.url))
const bundle=await rolldown({input:'review-entry',platform:'node',plugins:[{
  name:'production-review-transport',resolveId(id){if(id==='review-entry')return '\0review';if(id==='@tauri-apps/api/core')return '\0ipc'},
  load(id){if(id==='\0review')return ['identityLearning','agent','knowledge'].map(name=>'export * from '+JSON.stringify(join(source,name+'.ts'))).join('\n');if(id==='\0ipc')return 'export class Channel{};export const invoke=(cmd,args)=>globalThis.cycle11ReviewIPC(cmd,args)'}
}]})
const {output}=await bundle.generate({format:'es'});await bundle.close()
const api=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))
const uuid=()=>crypto.randomUUID()
const user=content=>({id:uuid(),role:'user',content,mode:'chat',localOnly:true})
const answer=content=>({id:uuid(),role:'assistant',content,state:'done',model:'controlled'})
const chat=(messages,fields={})=>({id:uuid(),model:'controlled',title:'Review',policy:'auto',updated:Date.now(),messages,versions:[],...fields})
const hooks=()=>({signal:new AbortController().signal,phase(){},delta(){}})

test('identity routing declines ambiguous function application while retaining explicit polynomial products',()=>{
  assert.equal(identityQuestion('Is f(x)=x an identity?'),undefined)
  assert.equal(identityQuestion('Check polynomial identity: g(x+1)=g*x+g'),undefined)
  assert.ok(identityQuestion('Check identity: 2(x+y)=2*x+2*y'))
  assert.ok(identityQuestion('Check identity: x*(y+1)=x*y+x'))
})

test('conventional calculation and document/project contexts do not acquire proof metadata via the identity path',async()=>{
  for(const q of ['Solve x^2=4','Find x in x+1=2','Check identity: x=1 if x is positive'])assert.equal(await api.identityTurn(chat([user(q)]),'en',hooks()),undefined)
  const q=user('Check identity: (a+b)^2=a^2+b^2')
  for(const fields of [{attachments:[{name:'report',text:'x'}]},{datasets:[{id:'data'}]},{inputVersion:'version'},{inputWriting:'draft'},{mode:'build'}])assert.equal(await api.identityTurn(chat([{...q,...fields}]),'en',hooks()),undefined)
  for(const fields of [{selected:'version'},{writingId:'draft'}])assert.equal(await api.identityTurn(chat([q],fields),'en',hooks()),undefined)
})

test('legacy or malformed learning bounds disable historical replay without throwing or altering a proof',async()=>{
  const q=user('Check identity: (x+y+z)^7=(x+y+z)^3*(x+y+z)^4')
  for(const fields of [{policy:'recent',cutoff:1,editBoundary:-3},{policy:'soul',editBoundary:-1},{policy:'recent',cutoff:'broken',editBoundary:0},{policy:'recent',cutoff:1},{policy:'soul',editBoundary:NaN}]){
    const result=await api.identityTurn(chat([q],fields),'en',hooks())
    assert.equal(result.identityAudit.kind,'identity')
    assert.equal(result.identityAudit.work.historyCases,0)
    assert.equal(result.identityAudit.work.contacts,0)
  }
})

test('source lookup reuses only current authorized page receipts, never assistant assertions or revoked evidence',()=>{
  const page={url:'https://example.org/public',title:'Northern observatory measurements',text:'Northern observatory measurements were preliminary.',retrievedAt:Date.now()}
  const previous=user('Find northern observatory measurements')
  const found={...answer('Invented Observatory measurements were exact.'),web:[page]}
  const q=user('Explain northern observatory measurements')
  const c=chat([previous,found,q])
  assert.deepEqual(api.factualSources(c,q.content),[page])
  for(const changed of [{...c,origin:'fork'},{...c,policy:'off'},{...c,editBoundary:2},{...c,cutoff:Date.now()},{...c,selected:'different'},{...c,messages:[{...previous,libraryRequest:true},found,q]},{...c,messages:[previous,found,{...q,attachments:[{name:'current.txt',text:'New data'}]}]},{...c,messages:[previous,{...found,web:[{...page,url:'http://127.0.0.1/private'}]},q]}])assert.deepEqual(api.factualSources(changed,q.content),[])
})

test('editorial revision cannot trade a known exact counterexample for unrelated computed identities',async t=>{
  const calls=[]
  const falseIdentity='(x+y)^2=x^2+y^2'
  globalThis.cycle11ReviewIPC=async(cmd,{message})=>{
    if(cmd==='studio'&&message.op==='permissions')return {mode:'ask',isolated:true}
    if(cmd==='studio'&&message.op==='capabilities')return {version:'0.70.0',tools:{}}
    assert.equal(cmd,'infer');assert.equal(message.op,'generate');calls.push(message.messages)
    const text=calls.length===1?'The expression can be expanded.\nPolynomial identity for all values: '+falseIdentity:
      'Expanding the square gives '+falseIdentity+'. The displayed expression holds. Two additional exact identities are supplied below.\nPolynomial identity for all values: x^2=x*x\nPolynomial identity for all values: y^2=y*y'
    return {type:'done',text,inputTokens:20,outputTokens:100}
  }
  t.after(()=>delete globalThis.cycle11ReviewIPC)
  const result=await api.execute(chat([user('Explain algebraic squaring.')],{policy:'off'}),'en',{...hooks(),installed:['controlled']})
  assert.equal(calls.length,2)
  assert.match(JSON.stringify(calls[1]),/verifiedCounterexamples/)
  assert.match(result.content,/exact counterexample/i)
  assert.doesNotMatch(result.content,/Expanding the square gives \(x\+y\)\^2=x\^2\+y\^2/)
})

test('normal no-model composer submits a local identity and persists its independently computed receipt', {timeout:60000}, async t=>{
  const {build}=await import('vite')
  const {chromium}=await import('playwright')
  const {output}=await build({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,logLevel:'error',build:{write:false,minify:false}})
  const assets=new Map(output.map(item=>['/'+item.fileName,item.code??item.source]))
  const browser=await chromium.launch(process.env.CHROMIUM_BIN?
    {executablePath:process.env.CHROMIUM_BIN,headless:true}:{channel:'chrome',headless:true})
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:1200,height:850},locale:'en-US'})
  t.after(()=>page.close())
  const errors=[],calls=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(10000)
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),path=url.pathname==='/'?'/index.html':url.pathname
    if(url.origin!=='http://localhost'||!assets.has(path)){errors.push(path);return route.abort()}
    return route.fulfill({body:Buffer.from(assets.get(path)),contentType:path.endsWith('.js')?'application/javascript':path.endsWith('.css')?'text/css':path.endsWith('.html')?'text/html':'application/octet-stream'})
  })
  let saved={id:uuid().replaceAll('-',''),title:'Local algebra',updated:1,policy:'auto',messages:[],versions:[],rev:0}
  await page.exposeFunction('cycle11ReviewNative',async(command,message)=>{
    calls.push(command+'.'+message.op)
    if(command==='infer'&&message.op==='models')return {models:[],localOnly:true}
    if(command==='studio'&&message.op==='list')return [saved]
    if(command==='studio'&&message.op==='save'){
      assert.equal(message.rev,saved.rev)
      saved={...message.chat,rev:saved.rev+1}
      return {rev:saved.rev}
    }
    throw Error('Unexpected identity proof transport '+command+'.'+message.op)
  })
  await page.addInitScript(id=>{
    localStorage.setItem('conversation',id)
    localStorage.setItem('ui_language','en')
    window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(command,{message})=>window.cycle11ReviewNative(command,message)}
  },saved.id)
  await page.goto('http://localhost/')
  // Send stays off until the saved conversation opens.
  await page.locator('.sdTitle[aria-current=true]').waitFor()
  const input=page.locator('.sdComposer textarea'),send=page.getByRole('button',{name:'Send message',exact:true})
  await input.fill('Check identity: (x+y)^2=x^2+y^2')
  for(let i=0;i<50&&!await send.isEnabled();i++)await new Promise(r=>setTimeout(r,50))
  assert.ok(await send.isEnabled(),'A supported no-model identity must enable the normal composer')
  await send.click()
  await page.getByText('Mathematical verification',{exact:true}).waitFor()
  for(let i=0;i<50&&saved.messages.at(-1)?.state!=='done';i++)await new Promise(r=>setTimeout(r,50))
  const savedReply=saved.messages.at(-1)
  assert.equal(savedReply.state,'done')
  assert.equal(savedReply.identityAudit.kind,'counterexample')
  assert.equal(savedReply.identityAudit.owner,saved.id)
  assert.equal(savedReply.identityAudit.turn,saved.messages.at(-2).id)
  assert.deepEqual([savedReply.inputTokens,savedReply.outputTokens],[0,0])
  assert.deepEqual(savedReply.calls,[])
  assert.match(savedReply.content,/exact counterexample/i)
  const receipt=structuredClone(savedReply.identityAudit)
  await page.reload()
  await page.getByText('Mathematical verification',{exact:true}).waitFor()
  assert.deepEqual(saved.messages.at(-1).identityAudit,receipt)
  assert.ok(calls.every(op=>['studio.list','studio.save','infer.models'].includes(op)),calls.join(', '))
  assert.deepEqual(errors,[])
})

test('an admitted but resource-bounded identity declines locally without substituting model inference', async t=>{
  globalThis.cycle11ReviewIPC=()=>assert.fail('An exact work-limit abstention does not request native/model resources')
  t.after(()=>delete globalThis.cycle11ReviewIPC)
  const q='Check identity: (9999999999999999999999999999*x)^8=x^8'
  assert.ok(identityQuestion(q))
  const c=chat([user(q)],{policy:'off',model:''})
  const result=await api.execute(c,'en',hooks())
  assert.equal(result.mathVerified,false)
  assert.equal(result.identityAudit,undefined)
  assert.deepEqual([result.inputTokens,result.outputTokens],[0,0])
  assert.match(result.content,/exceeded the local exact verification budget/i)
})
