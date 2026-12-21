import assert from 'node:assert/strict'
import {test} from 'node:test'
import {rolldown} from 'rolldown'
import {chromium} from 'playwright'

async function compile(platform){
  const build=await rolldown({input:'generated-test',platform,plugins:[{
    name:'generated-test',resolveId(id){if(['generated-test','@tauri-apps/api/core'].includes(id))return '\0'+id},
    load(id){
      if(id==='\0generated-test')return ['visualTurn','visualIntent','generatedImage','runtime','agent'].map(name=>
        'export * from '+JSON.stringify(new URL('../src/chat/'+name+'.ts',import.meta.url).pathname)).join('\n')
      if(id==='\0@tauri-apps/api/core')return 'export class Channel{};export const invoke=(op,{message})=>globalThis.imageRequest(op,message)'
    }
  }]})
  const bundle=await build.generate({format:'es'})
  await build.close()
  return bundle.output[0].code
}
const code=await compile('browser')
const nodeCode=await compile('node')
const {explicitImageGeneration,outbound,visualTurn,execute}=await import('data:text/javascript;base64,'+Buffer.from(nodeCode).toString('base64'))
const message=content=>({id:'q',role:'user',mode:'auto',content})
const owner='a'.repeat(32)
const candidate={present:true,installed:true,runtimeCandidate:true,ready:false}
const readyStatus={...candidate,ready:true}
const missing={present:false,installed:false,runtimeCandidate:false,ready:false}

test('only explicit new image generation moves to the proven local generator',async t=>{
  for(const content of ['Generate an image of a red fox.','Create a photorealistic image of a valley.','תכין לי תמונה של עמק בשקיעה','צור צילום של שקיעה'])
    assert.equal(explicitImageGeneration([message(content)]),true,content)
  for(const content of ['Draw a landscape.','Create an illustration of a valley.','Create an illustration with a photo of hills.','Show me a photo of a fox.','Can you generate images?','Create an image editor web app.','Generate an NSFW image.'])
    assert.equal(explicitImageGeneration([message(content)]),false,content)
  const commissioned=[message('Generate a photo of a red fox.')]
  assert.deepEqual(outbound(commissioned,true),[])
  assert.ok(outbound(commissioned,false).length)
  assert.ok(outbound([message('Show me a photo of a red fox.')],true).length)
  const calls=[]
  globalThis.imageRequest=async(op,q)=>{
    assert.equal(op,'studio')
    calls.push(q)
    if(q.action==='image_generate')return {error:'image_unverified'}
    throw Error('unrequested operation')
  }
  t.after(()=>delete globalThis.imageRequest)
  const result=await visualTurn(commissioned,'en',{owner,imageStatus:readyStatus,modelAvailable:false,signal:new AbortController().signal,
    phase(){},ui:en=>en,call(){assert.fail('unexpected illustration call')}})
  assert.equal(result.imageEdit,undefined)
  assert.match(result.content,/verified again/)
  assert.deepEqual(calls.map(q=>q.action),['image_generate'])
  assert.deepEqual(Object.keys(calls[0]).sort(),['action','job','locale','op','prompt'])
})

test('conversation dispatch consults live native readiness even without a chat model',async t=>{
  const calls=[],evidence=[]
  let status=readyStatus
  globalThis.isTauri=true
  globalThis.imageRequest=async(op,q)=>{
    calls.push(q.action??q.op)
    if(op==='infer'&&q.op==='models')return {models:[]}
    if(q.op==='capabilities')return {version:'test',platform:'Test Mac',tools:{imageEdit:true,modelManager:true}}
    if(q.op==='permissions')return {mode:'ask',isolated:true}
    if(q.action==='image_status')return status
    if(q.action==='image_generate'||q.action==='image_probe')return {error:'pressure'}
    throw Error('unrequested operation')
  }
  t.after(()=>{delete globalThis.imageRequest;delete globalThis.isTauri})
  for(const expected of ['image_generate','image_probe']){
    calls.length=evidence.length=0
    status=expected==='image_generate'?readyStatus:candidate
    const c={id:owner,policy:'off',title:'',messages:[message('Generate a photo of a lake')],versions:[],model:''}
    const result=await execute(c,'en',{signal:new AbortController().signal,phase(){},delta(){},evidence:row=>evidence.push(row)})
    assert.match(result.content,/memory budget/)
    assert.equal(result.imageEdit,undefined)
    assert.ok(calls.includes('image_status'))
    assert.deepEqual(calls.filter(x=>x==='image_generate'||x==='image_probe'),[expected])
    assert.ok(!calls.includes('generate')&&!calls.some(op=>op.startsWith('web_')))
    assert.equal(evidence.at(-1)?.objective?.phase,'partial')
    assert.ok(evidence.at(-1)?.objective?.failed.includes('draw'))
  }
})

test('only verified numeric phase progress localizes an interrupted generation without claiming a saved image',async t=>{
  let progress=138
  globalThis.imageRequest=async(op,q)=>{
    assert.equal(q.action,'image_probe')
    return {error:'pressure',errorStage:'generation',phaseProgress:progress}
  }
  t.after(()=>delete globalThis.imageRequest)
  const hook={owner,imageStatus:candidate,modelAvailable:false,signal:new AbortController().signal,phase(){},ui:en=>en,
    call(){assert.fail('unexpected illustration call')}}
  const answer=await visualTurn([message('Generate a photo of a fox')],'en',hook)
  assert.match(answer.content,/memory budget.*after decoding.*before.*verified and saved/)
  assert.equal(answer.imageEdit,undefined)
  progress=139
  const invalid=await visualTurn([message('Generate a photo of a fox')],'en',hook)
  assert.match(invalid.content,/memory budget/)
  assert.doesNotMatch(invalid.content,/after decoding/)
})

test('missing packs preserve existing photo fallback, while incomplete or unverified discovery stays local',async t=>{
  const calls=[]
  globalThis.imageRequest=async(op,q)=>{
    calls.push(q.action??q.op)
    throw Error('fixture unavailable')
  }
  t.after(()=>delete globalThis.imageRequest)
  const hook=imageStatus=>({owner,imageStatus,modelAvailable:false,signal:new AbortController().signal,
    phase(){},ui:en=>en,call(){assert.fail('unexpected illustration call')}})
  for(const status of ['unknown',{...candidate,installed:false,runtimeCandidate:false},{...candidate,runtimeCandidate:false}]){
    const answer=await visualTurn([message('Generate a photo of a fox')],'en',hook(status))
    assert.equal(answer.imageEdit,undefined)
    assert.ok(answer.content)
    assert.deepEqual(calls,[])
  }
  await visualTurn([message('Generate a photo of a fox')],'en',hook(missing))
  assert.deepEqual(calls,['web_photo'])
  calls.length=0
  await visualTurn([message('Show me a photo of a fox')],'en',hook(candidate))
  assert.deepEqual(calls,['web_photo'])
})

test('live conversation distinguishes a missing pack from malformed or incomplete native discovery',async t=>{
  const calls=[]
  let status=missing
  globalThis.isTauri=true
  globalThis.imageRequest=async(op,q)=>{
    calls.push(q.action??q.op)
    if(op==='infer'&&q.op==='models')return {models:[]}
    if(q.op==='capabilities')return {version:'test',platform:'Test Mac',tools:{modelManager:true}}
    if(q.op==='permissions')return {mode:'ask',isolated:true}
    if(q.action==='image_status')return status
    throw Error('fixture unavailable')
  }
  t.after(()=>{delete globalThis.imageRequest;delete globalThis.isTauri})
  const ask=()=>execute({id:owner,policy:'off',title:'',messages:[message('Generate a photo of a fox')],versions:[],model:''},'en',{
    signal:new AbortController().signal,phase(){},delta(){}})
  await ask()
  assert.ok(calls.includes('web_photo'))
  for(const incomplete of [{ready:false},{...candidate,installed:false,runtimeCandidate:false},{...candidate,runtimeCandidate:false}]){
    calls.length=0
    status=incomplete
    const result=await ask()
    assert.ok(result.content&&!result.imageEdit&&!result.photo)
    assert.ok(calls.includes('image_status'))
    assert.ok(!calls.some(op=>op.startsWith('web_')||op==='image_generate'||op==='image_probe'))
  }
})

test('verified PNG bytes from the native interface retain conversation and generation provenance',async t=>{
  // The browser is an offline test fixture. Its synthetic PNG stands in
  // for an already normalized native output; this does not exercise MLX.
  const browser=await chromium.launch(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'})
  t.after(()=>browser.close())
  const page=await browser.newPage({offline:true})
  const unexpected=[]
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin!=='https://local.invalid'||!['/','/test.js'].includes(url.pathname)){
      unexpected.push(url.href);return route.abort()
    }
    return route.fulfill(url.pathname==='/'?{contentType:'text/html',body:'<!doctype html>'}:
      {contentType:'text/javascript',body:code})
  })
  await page.goto('https://local.invalid/')
  const result=await page.evaluate(async()=>{
    const {visualTurn,localImageStatus}=await import('/test.js')
    const owner='a'.repeat(32),calls=[]
    const canvas=document.createElement('canvas')
    canvas.width=canvas.height=512
    const context=canvas.getContext('2d')
    context.fillStyle='gold';context.fillRect(0,0,512,512)
    context.fillStyle='navy';context.fillRect(40,80,110,300)
    const png=canvas.toDataURL('image/png').split(',')[1]
    const bytes=Uint8Array.from(atob(png),c=>c.charCodeAt(0))
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('')
    let status={present:true,installed:true,runtimeCandidate:true,ready:false},verify=true,wrongHash=false,probeVerified=true,version
    globalThis.imageRequest=async(op,q)=>{
      if(op!=='studio')throw Error('unexpected inference')
      calls.push(q.action??q.op)
      if(q.action==='image_status')return status
      if(q.action==='image_probe'){
        if(probeVerified)status={...status,ready:true}
        return {ready:probeVerified,probed:true,model:'x/flux2-klein:4b',png,sha256:hash}
      }
      if(q.action==='image_generate')return {ready:true,probed:true,model:'x/flux2-klein:4b',png,sha256:hash}
      if(q.op==='write_image'){
        if(q.id!==owner||q.png!==png)throw Error('wrong owner or bytes')
        version=q.version
        return {name:q.title+'.png',bytes:bytes.length,hash:wrongHash?'b'.repeat(64):hash}
      }
      if(q.op==='verify_image')return {matches:verify&&q.id===owner&&q.version===version&&q.hash===hash}
      throw Error('unrequested operation')
    }
    const prompt=content=>({id:crypto.randomUUID(),role:'user',content,mode:'auto'})
    const h={owner,imageStatus:await localImageStatus('en'),modelAvailable:false,signal:new AbortController().signal,
      phase(){},ui:en=>en,call(){throw Error('unexpected renderer artwork')}}
    const turn=prompt('Generate an image of a red fox')
    const [done,duplicate]=await Promise.all([visualTurn([turn],'en',h),visualTurn([turn],'en',h)])
    const same=done.imageEdit?.version===duplicate.imageEdit?.version
    const firstCalls=calls.slice()
    const proven={...h,imageStatus:await localImageStatus('en')}
    const hebrew=await visualTurn([prompt('תכין לי תמונה של עמק בשקיעה')],'he',proven)
    wrongHash=true
    const bad=await visualTurn([prompt('Generate an image of a lake')],'en',proven)
    wrongHash=false;verify=false
    const unverified=await visualTurn([prompt('Generate an image of a hill')],'en',proven)
    status={...status,ready:false};probeVerified=false;verify=true
    const before=calls.length
    const firstFailure=await visualTurn([prompt('Generate an image of a bird')],'en',{...h,imageStatus:status})
    const failedCalls=calls.slice(before)
    status={present:false,installed:false,runtimeCandidate:false,ready:false}
    const ready=(await localImageStatus('en')).ready
    return {done,hebrew,same,firstCalls,bad:!!bad.imageEdit,unverified:!!unverified.imageEdit,ready,failedCalls,
      firstFailure:!!firstFailure.imageEdit,
      hash,calls,rawInMessage:JSON.stringify(done).includes(png)}
  })
  assert.deepEqual(unexpected,[])
  assert.deepEqual(result.firstCalls,['image_status','image_probe','write_image','verify_image'])
  assert.equal(result.done.imageEdit.generatedBy,'x/flux2-klein:4b')
  assert.equal(result.done.imageEdit.hash,result.hash)
  assert.equal(result.done.imageEdit.owner,owner)
  assert.deepEqual([result.done.imageEdit.width,result.done.imageEdit.height],[512,512])
  assert.match(result.hebrew.content,/יצרתי ושמרתי/)
  assert.ok(result.same&&!result.bad&&!result.unverified&&!result.ready&&!result.rawInMessage&&!result.firstFailure)
  assert.deepEqual(result.failedCalls,['image_probe'])
  assert.equal(result.calls.filter(op=>op==='image_generate').length,3)
  assert.ok(!result.calls.some(op=>op.startsWith('web_')))
})
