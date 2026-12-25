import assert from 'node:assert/strict'
import {test} from 'node:test'
import {stripTypeScriptTypes} from 'node:module'
import {readFileSync} from 'node:fs'
import {chromium} from 'playwright'
import {editRequest} from '../src/chat/imageEditOps.ts'

test('image edits require complete unambiguous instructions in Hebrew and English',()=>{
  assert.deepEqual(editRequest('תסובב את התמונה ב־90 מעלות שמאלה ותהפוך אותה לשחור לבן'),
    [{kind:'rotate',degrees:270},{kind:'gray'}])
  assert.deepEqual(editRequest('Please center crop the attached image to 4:3 then resize it to 320 × 240 pixels.'),
    [{kind:'crop',width:4,height:3,ratio:true},{kind:'resize',width:320,height:240}])
  assert.deepEqual(editRequest('crop to 30x20 at 1, 2'),[{kind:'crop',width:30,height:20,x:1,y:2,ratio:false}])
  assert.deepEqual(editRequest('Rotate 180 and remove the background'),[])
  for(const q of ['What is in this image?','How can I rotate the picture?','Build an image editor','Do not edit this',
    'האם אפשר להסביר מה מופיע בתמונה?','rotate the image in this code'])assert.equal(editRequest(q),undefined,q)
})

test('original pixels, ordered edits, bounded previews, a single verified PNG and a reversible source',async t=>{
  // The page loads only the product modules and a synthetic 4x2 fixture.
  // No desktop session, files, inference, or outbound network connection.
  const browser=await chromium.launch(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'})
  t.after(()=>browser.close())
  const page=await browser.newPage({offline:true})
  const modules=new Map(['files','canvasPng','imageEdit','imageEditCanvas','imageEditOps','imageEditSource','selectionExclusion',
    'pdfRead','officeImport','ocrTableRead'].map(module=>
    ['/'+module,stripTypeScriptTypes(readFileSync(new URL('../src/chat/'+module+'.ts',import.meta.url),'utf8'))]))
  modules.set('/hebrewForms.ts',stripTypeScriptTypes(readFileSync(new URL('../src/chat/hebrewForms.ts',import.meta.url),'utf8')))
  modules.set('/tools','export const studio=q=>window.request(q),uid=()=>crypto.randomUUID().replaceAll("-","")')
  const unexpected=[]
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin!=='https://local.invalid'||url.pathname!=='/'&&!modules.has(url.pathname)){
      unexpected.push(url.pathname)
      return route.abort()
    }
    return route.fulfill(url.pathname==='/'?{contentType:'text/html',body:'<!doctype html>'}:
      {contentType:'text/javascript',body:modules.get(url.pathname)})
  })
  await page.goto('https://local.invalid/')
  const result=await page.evaluate(async()=>{
    const {readFiles,previewImage}=await import('/files')
    const {editImageTurn,imageEditIntent,revealEdit}=await import('/imageEdit')
    const {rasterFor}=await import('/imageEditSource')
    const signal=new AbortController().signal,h={signal,phase:()=>{},ui:en=>en}
    const id='a'.repeat(32)
    const canvas=document.createElement('canvas')
    canvas.width=4;canvas.height=2
    const context=canvas.getContext('2d')
    for(const [i,color] of ['#ff0000','#00ff00','#0000ff','#ffff00','#ff00ff','#00ffff','#111111'].entries()){
      context.fillStyle=color
      context.fillRect(i%4,Math.floor(i/4),1,1)
    }
    const blob=await new Promise(r=>canvas.toBlob(r,'image/png'))
    const before=canvas.toDataURL('image/png').split(',')[1]
    const small=document.createElement('canvas')
    small.width=2;small.height=1
    small.getContext('2d').drawImage(canvas,0,0,2,1)
    const thumb=small.toDataURL('image/jpeg').split(',')[1]
    const calls=[],outputs=[],hashes=new Map()
    let verified=true
    window.request=async q=>{
      if(q.op==='read_image'){
        if(q.data!==before)throw Error('unexpected input')
        return {width:4,height:2,thumbnail:thumb,bytes:blob.size,text:'rotate 180',labels:[]}
      }
      calls.push(q.op)
      if(q.op==='write_image'){
        const bytes=Uint8Array.from(atob(q.png),c=>c.charCodeAt(0))
        const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('')
        hashes.set(q.version,hash)
        const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}))
        const check=document.createElement('canvas')
        check.width=bitmap.width;check.height=bitmap.height
        const ctx=check.getContext('2d')
        ctx.drawImage(bitmap,0,0);bitmap.close()
        outputs.push({w:check.width,h:check.height,pixels:[...ctx.getImageData(0,0,check.width,check.height).data]})
        return {name:q.title+'.png',bytes:bytes.length,hash}
      }
      if(q.op==='verify_image'||q.op==='reveal_image')return {matches:verified&&q.id===id&&hashes.get(q.version)===q.hash}
      throw Error('unrequested operation')
    }
    const {items}=await readFiles([new File([blob],'Sample.png')],[],{image:'Image',imageText:'Text'})
    const file=items[0]
    if(!file)throw Error('no file')
    const command=(q,files=[file])=>({role:'user',content:q,mode:'auto',attachments:files})
    const requested=command('Rotate this photo 90 degrees clockwise')
    const run=(...messages)=>editImageTurn(id,messages,'en',h)
    const [rotated,duplicate]=await Promise.all([run(requested),run(requested)])
    const opened=await revealEdit(rotated.imageEdit)
    const following=await run(requested,{...rotated,role:'assistant',state:'done'},command('Flip it horizontally',[]))
    const crop=await run(command('Crop to 2x2 at 1,0 then convert it to grayscale'))
    const scaled=await run(command('תקטין את התמונה ל-2x1'))
    const clone=structuredClone(file)
    const preview=await run(command('Mirror horizontally',[clone]))
    const reduced=rasterFor(clone)
    const malformed=Uint8Array.from(atob(thumb),c=>c.charCodeAt(0))
    const sof=malformed.findIndex((c,i)=>c===255&&[192,193,194].includes(malformed[i+1]))
    malformed[sof+5]=255
    const bad={...clone,thumbnail:btoa(String.fromCharCode(...malformed))}
    const block=[!previewImage(bad),!rasterFor(bad),!imageEditIntent([command('Describe this photo')])]
    const count=calls.length
    for(const message of [command('crop to 5x5'),command('resize to 8000x8000'),command('rotate right and apply blur'),
      command('crop to square',[file,clone]),command('resize to 80x60',[clone]),command('rotate left',[bad])]){
      const rejected=await run(message)
      block.push(!!rejected?.content&&!rejected.imageEdit)
    }
    const blocked=calls.length===count
    const stillOriginal=btoa(String.fromCharCode(...new Uint8Array(await rasterFor(file).blob.arrayBuffer())))===before
    verified=false
    const unverified=await run(command('rotate 180'))
    const shown=await revealEdit(rotated.imageEdit)
    return {block,blocked,stillOriginal,outputs,calls,opened,shown,unverified:!!unverified.imageEdit,
      once:duplicate.imageEdit.version===rotated.imageEdit.version,
      preview:preview.content,small:[reduced.width,reduced.height],
      sizes:[rotated,following,crop,scaled,preview].map(r=>[r.imageEdit.width,r.imageEdit.height,r.imageEdit.previewOnly]),
      private:![file,rotated,following,crop,scaled].some(value=>JSON.stringify(value).includes(before))}
  })
  assert.deepEqual(unexpected,[])
  assert.ok(result.stillOriginal&&result.private&&result.blocked&&result.block.every(Boolean)&&result.once)
  assert.ok(result.opened&&!result.shown&&!result.unverified)
  assert.deepEqual(result.small,[2,1])
  assert.match(result.preview,/preview/)
  assert.deepEqual(result.sizes,[[2,4,false],[2,4,false],[2,2,false],[2,1,false],[2,1,true]])
  const [rotated,mirrored,gray]=result.outputs
  assert.deepEqual(rotated.pixels.slice(0,8),[255,0,255,255,255,0,0,255])
  assert.deepEqual(rotated.pixels.slice(-8),[0,0,0,0,255,255,0,255])
  assert.deepEqual(mirrored.pixels.slice(0,8),[255,0,0,255,255,0,255,255])
  assert.deepEqual(gray.pixels.slice(0,8),[182,182,182,255,18,18,18,255])
  assert.equal(result.calls.filter(c=>c==='write_image').length,6)
  assert.equal(result.calls.filter(c=>c==='verify_image').length,6)
})
