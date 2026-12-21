import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {readFile} from 'node:fs/promises'
import {createInterface} from 'node:readline'
import test from 'node:test'

// Exercise the same embedded source and cwd as the native IPC harness.
const cwd=new URL('../',import.meta.url)
const source=await readFile(new URL('scripts/preview.cjs',cwd),'utf8')
function worker(t) {
  const child=spawn(process.execPath,['-e',source],{cwd,stdio:['pipe','pipe','inherit']})
  const end=once(child,'close')
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
  t.after(async()=>{
    child.stdin.end()
    assert.deepEqual(await end,[0,null])
    assert.equal((await lines.next()).done,true)
  })
  let next=0
  return async(op,data={},ok=true)=>{
    const id='step-'+(++next)
    child.stdin.write(JSON.stringify({id,op,...data})+'\n')
    const line=(await lines.next()).value
    assert.ok(line && Buffer.byteLength(line)<3145728)
    const result=JSON.parse(line)
    assert.equal(result.id,id)
    assert.equal(result.ok,ok,result.error)
    if (ok && op!=='close') {
      assert.match(result.image,/^data:image\/jpeg;base64,\/9j/)
      assert.equal(result.width,720)
      assert.equal(result.height,450)
    }
    return result
  }
}
const view={width:720,height:450}

function assertUntimed(steps){
  for(const step of steps){
    assert.ok(!Object.hasOwn(step,'startedAt'))
    assert.ok(!Object.hasOwn(step,'observedAt'))
    assert.ok(!Object.hasOwn(step,'lastReplyAt'))
  }
}

test('multi-file page accepts text, keys and scrolling while verification uses a disposable context',async t=>{
  const send=worker(t)
  const files={
    'index.html':'<title>Notes</title><link rel="stylesheet" href="style.css?v=2"><input aria-label="Note"><button>Add</button><output></output><p></p><script type="module" src="/app.js"></script>',
    'style.css':'body{margin:0;height:1800px}input,button{box-sizing:border-box;width:120px;height:50px}',
    'app.js':[
      'import {defaultNote} from "./lib/settings.js"',
      'const input=document.querySelector("input"), out=document.querySelector("output")',
      'out.textContent=localStorage.last || "Ready"',
      'function add(){localStorage.last=out.textContent=input.value || defaultNote}',
      'document.querySelector("button").onclick=add',
      'input.onkeydown=e=>{if(e.key==="Enter") add()}',
      'onscroll=()=>document.querySelector("p").textContent="Scrolled"',
    ].join('\n'),
    'lib/settings.js':'export const defaultNote="New entry"',
  }
  const first=await send('open',{...view,files})
  assert.deepEqual(first.errors,[])
  assert.deepEqual(first.controls,['Note','Add'])
  assert.equal(first.title,'Notes')
  assert.ok(!first.blank && first.styleLoaded && first.scriptLoaded)
  const isolated=await send('inspect')
  assert.deepEqual(isolated.inspection,{clicked:'Add',changed:true,form:{field:'Note',displayed:true,persisted:true}})
  assert.match(isolated.text,/[a-f0-9]{12}/)
  const fresh=await send('inspect')
  assert.equal(fresh.inspection.form.displayed,true)
  assert.equal(fresh.inspection.form.persisted,true)
  assert.notEqual(fresh.text,isolated.text)
  assert.equal((await send('snapshot')).text,first.text)
  assert.equal((await send('snapshot')).textEntry,false)
  assert.equal((await send('click',{x:35,y:20})).textEntry,true)
  await send('text',{text:'כרטיס 42'})
  const typed=await send('key',{key:'Enter'})
  assert.match(typed.text,/כרטיס 42/)
  assert.notEqual(typed.image,first.image)
  await send('key',{key:'Backspace'})
  const clicked=await send('click',{x:180,y:25})
  assert.match(clicked.text,/כרטיס 4(?!2)/)
  await send('scroll',{dx:0,dy:360})
  assert.match((await send('snapshot')).text,/Scrolled/)
  assert.equal((await send('open',{...view,files})).text,first.text)
  await send('close')
})

test('restoration requires an independently visible result from bounded local storage',async t=>{
  const send=worker(t)
  for(const [save,restore,persisted] of [
    ['localStorage.note=field.value','field.value=localStorage.note||""',false],
    ['localStorage.note=field.value','if(localStorage.note){out.hidden=true;out.textContent=localStorage.note}',false],
    ['sessionStorage.note=field.value','out.textContent=sessionStorage.note||""',undefined],
    ['localStorage.theme="dark"','',undefined],
    ['localStorage.note=field.value;localStorage.extra="a".repeat(140000)','out.textContent=localStorage.note||""',undefined],
    ['localStorage.note=field.value','if(localStorage.note)throw Error("Failed to reload")',undefined],
    ['localStorage.note=field.value','if(localStorage.note)setTimeout(()=>out.textContent=localStorage.note,200)',true],
  ]){
    const files={'index.html':'<input id="field"><button id="save">Save</button><output id="out"></output>'+
      '<script>save.onclick=()=>{out.textContent=field.value;'+save+'};'+restore+'</script>'}
    const first=await send('open',{...view,files})
    const result=await send('inspect')
    assert.equal(result.inspection.form?.displayed,true,save)
    assert.equal(result.inspection.form.persisted,persisted,restore||save)
    assert.equal(Object.hasOwn(result.inspection.form,'persisted'),persisted!==undefined)
    assert.doesNotMatch(JSON.stringify(result.inspection),/[a-f0-9]{12}|localStorage/)
    assert.equal((await send('snapshot')).text,first.text)
  }
})

test('a disposable form creates and removes a distinct row and keeps the live input untouched',async t=>{
  const send=worker(t)
  const files={
    'index.html':'<style>body{margin:0}</style><form><input placeholder="כותרת"><button disabled>הוסף</button></form>'+
      '<button onclick="throw Error(42)">Clear all</button><ul><li>Existing</li></ul><script src="app.js"></script>',
    'app.js':[
      'const input=document.querySelector("input"),button=document.querySelector("form button")',
      'input.oninput=()=>button.disabled=!input.value',
      'input.form.onsubmit=e=>{e.preventDefault();const row=document.createElement("li");row.textContent=input.value;',
      'const remove=document.createElement("button");remove.setAttribute("aria-label","מחק");remove.textContent="×";',
      'remove.onclick=()=>row.remove();row.append(remove);document.querySelector("ul").append(row);input.value=""}',
    ].join('\n')
  }
  await send('open',{...view,files})
  await send('click',{x:40,y:10})
  await send('text',{text:'Live value'})
  const copy=await send('inspect')
  assert.deepEqual(copy.errors,[])
  assert.deepEqual(copy.inspection,{clicked:'הוסף',changed:true,form:{field:'כותרת',displayed:true,removed:true}})
  assert.match(copy.text,/Existing/)
  assert.doesNotMatch(copy.text,/Live value|[a-f0-9]{12}/)
  const after=await send('key',{key:'Enter'})
  assert.match(after.text,/Live value/)
  assert.doesNotMatch(after.text,/[a-f0-9]{12}/)
})

test('a fresh context restores a submitted row before isolated removal without changing live storage',async t=>{
  const send=worker(t)
  const files={'index.html':'<style>body{margin:0}</style><form><input id="field" placeholder="Entry"><button>Add</button></form>'+
    '<ul id="items"></ul><script src="app.js"></script>',
    'app.js':[
      'function row(value){',
      '  const li=document.createElement("li"),remove=document.createElement("button")',
      '  remove.textContent="Delete"; remove.onclick=()=>{li.remove();localStorage.removeItem("row")}',
      '  li.append(value,remove);items.append(li)',
      '}',
      'if(localStorage.row)row(JSON.parse(localStorage.row).value)',
      'field.form.onsubmit=e=>{e.preventDefault();const value=field.value;',
      '  localStorage.row=JSON.stringify({value});row(value);field.value=""}',
    ].join('\n')}
  await send('open',{...view,files})
  await send('click',{x:45,y:9})
  await send('text',{text:'Existing row'})
  await send('key',{key:'Enter'})
  const copy=await send('inspect')
  assert.deepEqual(copy.inspection.form,{field:'Entry',displayed:true,persisted:true,removed:true})
  assert.doesNotMatch(copy.text,/Existing row|[a-f0-9]{12}/)
  const original=await send('exercise',{steps:[{action:'reload',target:'',value:''}]})
  assert.match(original.text,/Existing row/)
  assert.doesNotMatch(original.text,/[a-f0-9]{12}/)
})

test('an input echo, transparent result or success label does not count as a displayed submission',async t=>{
  const send=worker(t)
  for(const code of [
    'field.oninput=()=>out.textContent=field.value',
    'field.onblur=()=>out.textContent=field.value',
    'button.onclick=()=>{out.style.opacity=0;out.textContent=field.value}',
    'button.onclick=()=>{button.textContent=field.value;out.textContent="Done!"}',
  ]){
    const files={'index.html':'<input id="field"><button id="button">Store</button><p id="out"></p><script>'+code+'</script>'}
    await send('open',{...view,files})
    const result=await send('inspect')
    assert.equal(result.inspection.form?.displayed,false,code)
    assert.equal(result.inspection.changed,false)
    assert.equal(result.inspection.clicked,'Store')
  }
})

test('a row-local remove attempt reports failure when the entry is still there',async t=>{
  const send=worker(t)
  const files={'index.html':'<input id="field"><button id="save">Record</button><div id="items"></div>'+
    '<script>save.onclick=()=>{items.innerHTML="<p>"+field.value+"<button>Delete</button></p>"}</script>'}
  await send('open',{...view,files})
  const result=await send('inspect')
  assert.equal(result.inspection.form?.displayed,true)
  assert.equal(result.inspection.form?.removed,false)
})

test('static native submit events fire without permitting form navigation',async t=>{
  const send=worker(t)
  const files={'index.html':'<form action="/other.html" method="post"><button>Go</button></form><output>Waiting</output>'+
    '<script>document.forms[0].onsubmit=()=>document.querySelector("output").textContent="Handled locally"</script>',
    'other.html':'<h1>Unexpected navigation</h1>'}
  await send('open',{...view,files})
  await send('click',{x:18,y:16})
  const after=await send('snapshot')
  assert.match(after.text,/Handled locally/)
  assert.doesNotMatch(after.text,/Unexpected navigation/)
})

test('bounded requests, blank pages, canvas content, asset delivery and script failures',async t=>{
  const send=worker(t)
  assert.equal((await send('snapshot',{},false)).error,'preview_closed')
  const files={'index.html':'<title>Empty</title>'}
  for (const name of ['../outside.js','/path.js','a//file.js','a/%2e.js','a\\file.js','https://outside.invalid/x.js']) {
    assert.equal((await send('open',{...view,files:{...files,[name]:'x'}},false)).error,'invalid_files')
  }
  await send('open',{...view,files,width:10000},false)
  await send('open',{...view,files,path:'ignored'},false)
  const empty=await send('open',{...view,files})
  assert.ok(empty.blank && !empty.styleLoaded && !empty.scriptLoaded)
  await send('click',{x:720,y:0},false)
  await send('key',{key:'Meta+S'},false)
  await send('text',{text:'a'.repeat(4097)},false)
  const canvas=await send('open',{...view,files:{'index.html':'<canvas></canvas><script>document.querySelector("canvas").getContext("2d").fillRect(0,0,40,40)</script>'}})
  assert.equal(canvas.blank,false)
  const broken=await send('open',{...view,files:{
    'index.html':'<link rel=stylesheet href=style.css><script src=app.js></script><script src=missing.js></script>',
    'style.css':'/* empty */','app.js':'throw new Error("render failure")',
  }})
  assert.ok(!broken.styleLoaded && broken.scriptLoaded)
  assert.deepEqual(broken.scriptAssets,[{path:'app.js',loaded:true},{path:'missing.js',loaded:false}])
  assert.ok(broken.errors.some(msg=>msg.includes('render failure')))
  assert.ok(broken.errors.some(msg=>msg.includes('missing.js')))
  // EOF without a close operation must also tear down Chromium.
})

test('entry receipts follow legitimate local modules and actual browser parsing',async t=>{
  const send=worker(t)
  const files={
    'index.html':'<link rel="stylesheet" href="ui/theme.css"><button>Change</button><output>Ready</output><script type="module" src="ui/main.mjs?v=2"></script>',
    'ui/theme.css':'button{background:green}',
    'ui/main.mjs':'import {result} from "../lib/value.mjs";debugger;document.querySelector("button").onclick=()=>document.querySelector("output").textContent=result+" online="+navigator.onLine',
    'lib/value.mjs':'export const result="Module ran"',
  }
  const ready=await send('open',{...view,files})
  assert.ok(ready.styleLoaded&&ready.scriptLoaded)
  assert.deepEqual(ready.styleAssets,[{path:'ui/theme.css',loaded:true}])
  assert.deepEqual(ready.scriptAssets,[{path:'ui/main.mjs',loaded:true}])
  const exercised=await send('exercise',{steps:[{action:'click',target:'Change',value:''},{action:'see',target:'Module ran online=false',value:''}]})
  assert.equal(exercised.assertions,1)
  assert.ok(exercised.errors.length===0)
  const missing=await send('open',{...view,files:{'index.html':'<p>Visible</p><script type="module" src="missing.mjs"></script>'}})
  assert.equal(missing.scriptLoaded,false)
  assert.deepEqual(missing.scriptAssets,[{path:'missing.mjs',loaded:false}])
  assert.ok(missing.errors.some(error=>error.includes('missing.mjs')))
  const invalid=await send('open',{...view,files:{'index.html':'<p>Visible</p><script type="module" src="bad.mjs"></script>',
    'bad.mjs':'let x = ;'}})
  assert.equal(invalid.scriptLoaded,false)
  assert.deepEqual(invalid.scriptAssets,[{path:'bad.mjs',loaded:false}])
  assert.ok(invalid.errors.length>0)
  const blocked=await send('open',{...view,files:{'index.html':'<p>Visible</p><script src="https://outside.example/private.js"></script>'}})
  assert.equal(blocked.scriptLoaded,false)
  assert.deepEqual(blocked.scriptAssets,[])
  assert.ok(blocked.errors.length>0)
  assert.doesNotMatch(JSON.stringify(blocked.scriptAssets),/outside|private/)
  const inline=await send('open',{...view,files:{'index.html':'<button>Act</button><output>Before</output><script>document.querySelector("button").onclick=()=>document.querySelector("output").textContent="After"</script>'}})
  assert.equal(inline.scriptLoaded,false)
  assert.deepEqual(inline.scriptAssets,[])
  const clicked=await send('exercise',{steps:[{action:'click',target:'Act',value:''},{action:'see',target:'After',value:''}]})
  assert.equal(clicked.assertions,1)
  const staticPage=await send('open',{...view,files:{'index.html':'<p>No script</p><script type="application/json" src="record.json"></script>',
    'record.json':'{"name":"not executable"}'}})
  assert.equal(staticPage.scriptLoaded,false)
  assert.deepEqual(staticPage.scriptAssets,[])
})

test('a local service reload cannot borrow a script receipt from its previous document',async t=>{
  const {createServer}=await import('node:http')
  let available=true
  const server=createServer((req,res)=>{
    if(req.url==='/'){
      res.setHeader('content-type','text/html')
      return res.end('<p>Service preview</p><script type="module" src="entry.mjs"></script>')
    }
    if(req.url==='/entry.mjs'&&available){
      res.setHeader('content-type','text/javascript')
      return res.end('document.querySelector("p").textContent="Module loaded"')
    }
    res.statusCode=404;res.end('missing')
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>new Promise(resolve=>server.close(resolve)))
  const send=worker(t)
  const ready=await send('open_service',{...view,port:server.address().port})
  assert.ok(ready.scriptLoaded)
  assert.deepEqual(ready.scriptAssets,[{path:'entry.mjs',loaded:true}])
  available=false
  const reloaded=await send('exercise',{steps:[{action:'reload',target:'',value:''}]})
  assert.equal(reloaded.scriptLoaded,false)
  assert.deepEqual(reloaded.scriptAssets,[{path:'entry.mjs',loaded:false}])
  assert.ok(reloaded.errors.length>0)
})

test('only supplied virtual assets can load and rejected actions stay in the local page',async t=>{
  const send=worker(t)
  const files={
    'index.html':'<button>Navigate</button><output></output><script src=app.js></script>',
    'record.json':'{"label":"local only"}',
    'app.js':[
      'const out=document.querySelector("output")',
      'document.querySelector("button").onclick=()=>location.assign("https://blocked.invalid/")',
      '(async()=>{',
      'const note=await (await fetch("/record.json")).json()',
      'let blocked=false; try {await fetch("https://blocked.invalid/should-not-leak")} catch {blocked=true}',
      'out.textContent=JSON.stringify([note.label,navigator.onLine,blocked,typeof window.open,typeof RTCPeerConnection,typeof require])',
      '})()',
    ].join(';\n'),
  }
  await send('open',{...view,files})
  const result=await send('click',{x:23,y:15})
  assert.ok(result.text.includes('["local only",false,true,"undefined","undefined","undefined"]'),result.text)
  assert.ok(result.errors.length>0 && result.errors.every(x=>!x.includes('should-not-leak')))
  assert.equal((await send('snapshot')).text,result.text)
  await send('close')
})

test('a private backend is reached by the real UI and persistence survives a fresh document',async t=>{
  const {createServer}=await import('node:http')
  let saved='',receivedAt,returnedAt
  const hits=[]
  const server=createServer((req,res)=>{
    hits.push([req.method,req.url])
    if(req.url==='/'){
      res.setHeader('content-type','text/html')
      return res.end('<input id="label"><button>Store</button><p>'+saved+'</p>'+
        '<script>document.querySelector("button").onclick=async()=>{document.querySelector("p").textContent=await(await fetch("/save",{method:"POST",body:document.querySelector("input").value})).text()}</script>')
    }
    if(req.url==='/save'){
      receivedAt=Date.now()
      req.on('data',data=>{saved+=data})
      req.on('end',()=>{returnedAt=Date.now();res.end(saved)})
    }else res.writeHead(404).end()
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const send=worker(t)
  const step=(action,target='',value='')=>({action,target,value})
  const first=await send('open_service',{...view,port:server.address().port})
  assert.deepEqual(first.errors,[])
  const inspected=await send('inspect')
  assert.deepEqual(inspected.inspection,{clicked:'',changed:false})
  assert.deepEqual(hits,[['GET','/']])
  const began=Date.now()
  const x=await send('exercise',{steps:[step('fill','#label','Pine 76'),step('click','Store'),
    step('see','Pine 76'),step('reload'),step('see','Pine 76')]})
  assert.equal(x.assertions,2,JSON.stringify(x.trace))
  const {startedAt,observedAt}=x.trace[2]
  assert.ok(Number.isSafeInteger(startedAt)&&Number.isSafeInteger(observedAt))
  assert.ok(began<=startedAt&&startedAt<=receivedAt&&receivedAt<=returnedAt)
  assert.ok(returnedAt<=observedAt&&observedAt<=Date.now())
  assert.ok(returnedAt<=x.trace[2].lastReplyAt&&x.trace[2].lastReplyAt<=observedAt)
  assertUntimed(x.trace.filter((_,index)=>index!==2))
  assert.deepEqual(hits,[['GET','/'],['POST','/save'],['GET','/']])
  const missing=await send('exercise',{steps:[step('click','Missing action')]})
  assert.equal(missing.trace[0].ok,false)
  assert.equal(missing.assertions,0)
})

test('a pre-existing heading cannot prove a click worked, and a reload retains earlier errors',async t=>{
  const send=worker(t)
  const files={'index.html':'<p>Visible before</p><button onclick="throw Error(123)">Try</button>'}
  await send('open',{...view,files})
  const result=await send('exercise',{steps:[{action:'click',target:'Try',value:''},
    {action:'reload',target:'',value:''},{action:'see',target:'Visible before',value:''}]})
  assert.equal(result.assertions,0)
  assert.match(result.errors.join(' '),/123/)
})

test('a reload cannot credit inert restore or removal controls for resetting the page to its default',async t=>{
  const send=worker(t)
  const step=(action,target='')=>({action,target,value:''})
  const files={'index.html':'<output>Initial catalog</output>'+
    '<button onclick="document.querySelector(\'output\').textContent=\'Closed catalog\'">Close</button>'+
    '<button>Restore</button><button>Delete</button>'}
  for(const [control,action,target] of [['Restore','see','Initial catalog'],['Delete','gone','Closed catalog']]){
    await send('open',{...view,files})
    const result=await send('exercise',{steps:[step('click','Close'),step('see','Closed catalog'),
      step('click',control),step('reload'),step(action,target)]})
    assert.equal(result.assertions,1)
    assert.equal(result.trace.at(-1).ok,false)
    assertUntimed(result.trace.slice(2))
    assert.match(result.errors.join(' '),/reload restored the initial state/)
  }
})

test('new persistent data may first become visible after reload and an observed reset may persist',async t=>{
  const send=worker(t)
  const step=(action,target='')=>({action,target,value:''})
  const files={'index.html':'<output>Original</output>'+
    '<button onclick="localStorage.saved=\'Parcel 42\'">Keep</button>'+
    '<button onclick="localStorage.clear();document.querySelector(\'output\').textContent=\'Original\'">Reset</button>'+
    '<script>if(localStorage.saved)document.querySelector("output").textContent=localStorage.saved</script>'}
  await send('open',{...view,files})
  const result=await send('exercise',{steps:[step('click','Keep'),step('reload'),step('see','Parcel 42'),
    step('click','Reset'),step('see','Original'),step('reload'),step('see','Original')]})
  assert.deepEqual(result.errors,[])
  assert.equal(result.assertions,3)
  assertUntimed([result.trace[2],result.trace[6]])
})

test('a second unchanged selector or fill cannot borrow the first result, while a removal baseline is allowed',async t=>{
  const send=worker(t)
  const files={'index.html':'<button onclick="document.querySelector(\'output\').textContent=\'Opened\'">Open</button>'+
    '<output></output><select id="city"><option>North</option><option>South</option></select><input id="query">'+
    '<p>Default route</p><button onclick="document.querySelector(\'p\').remove()">Delete</button>'}
  const step=(action,target,value='')=>({action,target,value})
  const start=[step('click','Open'),step('see','Opened')]
  for(const next of [step('select','#city','North'),step('fill','#query','West')]){
    await send('open',{...view,files})
    const result=await send('exercise',{steps:[...start,next,step('see','Default route')]})
    assert.equal(result.assertions,1)
    assert.equal(result.trace.at(-1).ok,false)
    assert.match(result.errors.join(' '),/no new control change/)
  }
  await send('open',{...view,files})
  const valid=await send('exercise',{steps:[...start,step('select','#city','North'),step('see','Default route'),
    step('click','Delete'),step('gone','Default route')]})
  assert.deepEqual(valid.errors,[])
  assert.equal(valid.assertions,2)
})

test('an ordinary same-origin form POST can redirect locally and survive a reload',async t=>{
  const {createServer}=await import('node:http')
  let saved=''
  const server=createServer((req,res)=>{
    if(req.url==='/add'){
      req.on('data',chunk=>{saved+=chunk})
      req.on('end',()=>res.writeHead(303,{Location:'/'}).end())
    }else{
      res.setHeader('Content-Type','text/html')
      res.end('<form action="/add" method="post"><input name="item_name"><button>Keep</button></form><p>'+saved+'</p>')
    }
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const send=worker(t)
  const step=(action,target='',value='')=>({action,target,value})
  await send('open_service',{...view,port:server.address().port})
  const result=await send('exercise',{steps:[step('fill','#item-name','Kite'),step('click','Keep'),
    step('see','Kite'),step('reload'),step('see','Kite')]})
  assert.deepEqual(result.errors,[])
  assert.equal(saved,'item_name=Kite')
  assert.equal(result.assertions,2)
})

test('absence only proves removal after the value was previously seen',async t=>{
  const send=worker(t)
  const step=(action,target,value='')=>({action,target,value})
  const files={'index.html':'<p>Blue hat</p><button onclick="document.querySelector(\'p\').remove()">Remove</button>'}
  await send('open',{...view,files})
  const invalid=await send('exercise',{steps:[step('click','Remove'),step('gone','Never shown')]})
  assert.equal(invalid.assertions,0)
  assert.ok(invalid.errors.length)
  await send('open',{...view,files})
  const valid=await send('exercise',{steps:[step('see','Blue hat'),step('click','Remove'),step('gone','Blue hat')]})
  assert.equal(valid.assertions,1)
  assertUntimed(valid.trace)
  assert.deepEqual(valid.errors,[])
})

test('a live input echo cannot verify an inert submit button or Enter key',async t=>{
  const send=worker(t)
  const step=(action,target='',value='')=>({action,target,value})
  const files={'index.html':'<input id="memo" oninput="document.querySelector(\'output\').textContent=this.value">'+
    '<output></output><button>Submit</button>'}
  for(const submit of [step('click','Submit'),step('press','#memo','Enter')]){
    await send('open',{...view,files})
    const result=await send('exercise',{steps:[step('fill','#memo','Echo 77'),submit,step('see','Echo 77')]})
    assert.match(result.text,/Echo 77/)
    assert.equal(result.assertions,0,JSON.stringify(result.trace))
    assert.equal(result.trace.at(-1).ok,false)
    assertUntimed(result.trace)
  }
})

test('genuine separate updates cannot give a later inert action credit',async t=>{
  const send=worker(t)
  const step=(action,target='',value='')=>({action,target,value})
  const files={'index.html':'<button onclick="document.querySelector(\'p\').textContent=\'Stored\'">Keep</button>'+
    '<button>Repeat</button><p></p>'}
  await send('open',{...view,files})
  const result=await send('exercise',{steps:[step('click','Keep'),step('see','Stored'),
    step('click','Repeat'),step('see','Stored')]})
  assert.equal(result.assertions,1)
  assert.equal(result.trace.at(-1).ok,false)
  assertUntimed(result.trace.slice(-2))
})

test('stored checks with an output id and expected value require both in the same visible element',async t=>{
  const send=worker(t)
  const step=(action,target,value='')=>({action,target,value})
  const files={'index.html':'<button onclick="document.querySelector(\'output\').textContent=\'East Hall\'">Open</button>'+
    '<output id="room"></output><aside id="other">Other</aside>'}
  await send('open',{...view,files})
  const valid=await send('exercise',{steps:[step('click','Open'),step('see','#room','East Hall')]})
  assert.equal(valid.assertions,1)
  assert.equal(valid.trace[1].expectedText,'East Hall')
  await send('open',{...view,files})
  const wrong=await send('exercise',{steps:[step('click','Open'),step('see','#other','East Hall')]})
  assert.match(wrong.text,/East Hall/)
  assert.equal(wrong.assertions,0)
  assert.equal(wrong.trace.at(-1).ok,false)
})

test('hidden copies do not conceal live results or make a genuine removal fail',async t=>{
  const send=worker(t)
  const step=(action,target,value='')=>({action,target,value})
  const files={'index.html':'<section hidden><button>Remove</button><span>Parcel 16</span></section>'+
    '<input id="parcel" onkeydown="if(event.key===\'Enter\')document.querySelector(\'output\').textContent=this.value">'+
    '<output></output><button onclick="document.querySelector(\'output\').remove()">Remove</button>'}
  await send('open',{...view,files})
  const result=await send('exercise',{steps:[step('fill','#parcel','Parcel 16'),step('press','#parcel','Enter'),
    step('see','Parcel 16'),step('click','Remove'),step('gone','Parcel 16')]})
  assert.equal(result.assertions,2,JSON.stringify(result.trace))
  assert.ok(result.trace[2].startedAt<=result.trace[2].observedAt)
  assertUntimed(result.trace.filter((_,index)=>index!==2))
  assert.deepEqual(result.errors,[])
})

test('a visible duplicate behind a hidden template is a valid restart observation but not new evidence',async t=>{
  const send=worker(t)
  const step=(action,target,value='')=>({action,target,value})
  const files={'index.html':'<p hidden>Saved 42</p><p>Saved 42</p><button>Keep</button>'}
  await send('open',{...view,files})
  // The native restart verifier independently matches this leading
  // observation to the earlier run's unique submitted value.
  const observed=await send('exercise',{steps:[step('see','Saved 42')]})
  assert.deepEqual(observed.trace,[{action:'see',target:'Saved 42',ok:true}])
  assert.equal(observed.assertions,0)
  const dead=await send('exercise',{steps:[step('click','Keep'),step('see','Saved 42')]})
  assert.equal(dead.assertions,0)
  assert.match(dead.errors.join(' '),/already visible/)
})

test('isolated layout measurements flag a genuinely clipped button and ignore deliberate truncation and wrapping',async t=>{
  const send=worker(t)
  const files={'index.html':[
    '<style>button{box-sizing:border-box;width:55px;overflow:hidden;white-space:nowrap;font:16px monospace}',
    '.wrap{white-space:normal;overflow-wrap:anywhere}.short{text-overflow:ellipsis}</style>',
    '<button>Submit completed report</button>',
    '<button class="short">Previous report</button><button class="wrap">Print report</button>',
    '<button style="width:auto">Open</button><button hidden>Invisible label</button>',
    '<button disabled>Locked document</button><button aria-label="Open"><svg width="16" height="16"></svg></button>',
    '<script>Element.prototype.getBoundingClientRect=()=>({width:5000}); Range.prototype.getBoundingClientRect=()=>({width:1})</script>'
  ].join('')}
  const frame=await send('open',{...view,files})
  assert.deepEqual(frame.errors,[])
  assert.equal(frame.layout.length,1,JSON.stringify(frame.layout))
  assert.match(frame.layout[0],/^Control 1 clips its label\. Text width is \d+px inside a 55px button/)
  assert.doesNotMatch(frame.layout[0],/Submit|report/)
})

test('obstruction evidence requires a failed action and actual hit tests on its target',async t=>{
  const send=worker(t)
  const files={'index.html':[
    '<style>button{width:140px;height:40px}div{position:fixed;inset:0;background:white}</style>',
    '<button>New draft</button><button id="save">Save</button><div></div>',
    '<script>document.elementFromPoint=()=>document.querySelector("button")</script>'
  ].join('')}
  const initial=await send('open',{...view,files})
  assert.deepEqual(initial.layout,[])
  const result=await send('exercise',{steps:[{action:'click',target:'#save',value:''}]})
  assert.equal(result.trace[0].ok,false)
  assert.equal(result.layout.length,1)
  assert.match(result.layout[0],/^Control 2 is covered by div at all 5 sampled points/)
  assert.match(result.errors.join(' '),/Step 1 failed: click #save/)
})

test('a failed action on a fully clipped control reports the measured container, never a scrollable ancestor',async t=>{
  const send=worker(t)
  const files={'index.html':'<section style="width:68px;overflow:clip"><button style="margin-left:200px">Print</button></section>'}
  await send('open',{...view,files})
  const result=await send('exercise',{steps:[{action:'click',target:'Print',value:''}]})
  assert.equal(result.trace[0].ok,false)
  assert.equal(result.layout.length,1)
  assert.match(result.layout[0],/outside the 68px overflow-x clip container/)
})

test('a claimed result with only transparent, fully clipped and fixed offscreen copies earns no assertion',async t=>{
  const send=worker(t)
  const files={'index.html':[
    '<button>Finish</button><p style="opacity:0"></p>',
    '<section style="height:10px;overflow:hidden"><div style="height:100px"></div><p></p></section>',
    '<p style="position:fixed;left:-1000px"></p>',
    '<script>Element.prototype.checkVisibility=()=>true; Element.prototype.getBoundingClientRect=()=>({width:1,height:1});',
    'document.querySelector("button").onclick=()=>document.querySelectorAll("p").forEach(p=>p.textContent="Operation complete")</script>'
  ].join('')}
  await send('open',{...view,files})
  const result=await send('exercise',{steps:[{action:'click',target:'Finish',value:''},
    {action:'see',target:'Operation complete',value:''}]})
  assert.match(result.text,/Operation complete/)
  assert.equal(result.assertions,0)
  assert.equal(result.trace[1].ok,false)
  assertUntimed(result.trace)
  assert.match(result.errors.join(' '),/transparent, offscreen or fully clipped/)
})

test('a real reveal and a result available by ordinary scrolling both remain verifiable',async t=>{
  const send=worker(t)
  const files={'index.html':[
    '<button>Finish</button><p style="opacity:0">Operation complete</p><p id="note" style="opacity:0">Operation complete</p>',
    '<section style="height:10px;overflow:auto"><div style="height:700px"></div><output></output></section>',
    '<script>document.querySelector("button").onclick=()=>{document.querySelector("#note").style.opacity="1";',
    'document.querySelector("output").textContent="Receipt available"}</script>'
  ].join('')}
  await send('open',{...view,files})
  const result=await send('exercise',{steps:[{action:'click',target:'Finish',value:''},
    {action:'see',target:'Operation complete',value:''},{action:'see',target:'Receipt available',value:''}]})
  assert.equal(result.assertions,2)
  assert.deepEqual(result.errors,[])
  assert.deepEqual(result.layout,[])
})

test('a row removed during typing cannot prove an inert removal worked',async t=>{
  const send=worker(t)
  const step=(action,target,value='')=>({action,target,value})
  const files={'index.html':'<input id="filter" oninput="document.querySelector(\'p\').remove()">'+
    '<p>Old row</p><button>Delete</button>'}
  await send('open',{...view,files})
  const result=await send('exercise',{steps:[step('see','Old row'),step('fill','#filter','new row'),
    step('click','Delete'),step('gone','Old row')]})
  assert.equal(result.assertions,0)
  assert.equal(result.trace.at(-1).ok,false)
  assert.match(result.errors.join(' '),/before removal/)
})

test('native choices resolve by ID, associated label or combobox name and exact bilingual value or label',async t=>{
  const send=worker(t)
  const files={'index.html':[
    '<label for="region">Region</label><button>Region</button><span>Region</span>',
    '<select hidden aria-label="Region"><option value="il">Israel</option></select>',
    '<select id="region" onchange="document.querySelector(\'output\').textContent=\'Saved \'+this.value">',
    '<option value="us">United States</option><option value="il">ישראל</option>',
    '<option value="fr" label="France">Hexagone</option><option value="de">Germany</option></select>',
    '<output id="receipt"></output>',
    '<span id="title">שפת התצוגה</span>',
    '<select aria-labelledby="title" onchange="document.querySelector(\'p\').textContent=\'Language \'+this.value">',
    '<option value="he">עברית</option><option value="en">English</option></select><p id="language"></p>'
  ].join('')}
  await send('open',{...view,files})
  const choose=(target,value)=>({action:'select',target,value})
  const check=(value,target='#receipt')=>({action:'see',target,value})
  const result=await send('exercise',{steps:[
    choose('Region','il'),check('Saved il'),
    choose('#region','France'),check('Saved fr'),
    choose('region','ישראל'),check('Saved il'),
    choose('שפת התצוגה','English'),check('Language en','#language')
  ]})
  assert.deepEqual(result.errors,[])
  assert.equal(result.assertions,4)
  assert.equal(result.trace.length,8)
  for(const [i,row] of result.trace.entries()){
    assert.ok(row.ok)
    if(i%2)assert.ok(row.startedAt<=row.observedAt)
    else assertUntimed([row])
  }
})

test('distinct option collisions, disabled controls and change handlers that revert are rejected',async t=>{
  const send=worker(t)
  const choice={action:'select',target:'#target',value:'Spain'}
  for(const [options,expected] of [
    ['<option value="es">Spain</option><option value="Spain">Other</option>',/more than one option/],
    ['<option value="es">Spain</option><option value="other">Spain</option>',/more than one option/],
    ['<option value="Spain">Madrid</option><option value="Spain">Seville</option>',/more than one option/],
    ['<optgroup disabled label="Future"><option value="es">Spain</option></optgroup>',/unavailable/],
    ['<option hidden value="es">Spain</option>',/unavailable/]
  ]){
    const files={'index.html':'<select id="target" onchange="document.querySelector(\'p\').textContent=\'Wrong\'">'+
      '<option value="none">Choose</option>'+options+'</select><p>Unchanged</p>'}
    await send('open',{...view,files})
    const x=await send('exercise',{steps:[choice]})
    assert.match(x.errors.join(' '),expected)
    assert.match(x.text,/Unchanged/)
    assert.equal(x.trace[0].ok,false)
    assert.equal(x.assertions,0)
  }
  const files={'index.html':'<select id="target" onchange="this.selectedIndex=0;document.querySelector(\'p\').textContent=\'Changed\'">'+
    '<option>Choose</option><option value="Spain">Spain</option></select><p></p>'}
  await send('open',{...view,files})
  const x=await send('exercise',{steps:[choice,{action:'see',target:'Changed',value:''}]})
  assert.match(x.errors.join(' '),/did not persist/)
  assert.equal(x.trace[0].ok,false)
  assert.equal(x.assertions,0)
})

test('a select step cannot credit a pre-existing result or a repeated selection',async t=>{
  const send=worker(t)
  const files={'index.html':'<label>Tier<select onchange="document.querySelector(\'p\').textContent=\'Triggered\'">'+
    '<option value="basic">Standard</option><option value="pro">Pro</option></select></label><p>Existing</p><aside>Saved</aside>'}
  await send('open',{...view,files})
  const choose=value=>({action:'select',target:'Tier',value})
  const see=target=>({action:'see',target,value:''})
  const same=await send('exercise',{steps:[choose('basic'),see('Existing')]})
  assert.deepEqual(same.errors,[])
  assert.equal(same.assertions,0)
  assertUntimed(same.trace)
  assert.doesNotMatch(same.text,/Triggered/)
  const stale=await send('exercise',{steps:[choose('pro'),see('Saved')]})
  assert.match(stale.errors.join(' '),/already visible/)
  assert.equal(stale.assertions,0)
})

test('selection keeps literal IDs and values, disambiguates fields and supports implicit option values',async t=>{
  const send=worker(t)
  const files={'index.html':[
    '<select aria-label="Country"><option>Choose</option><option>Israel</option></select>',
    '<select aria-label="Country" id="7.מדינה" onchange="document.querySelector(\'output\').textContent=\'Saved \'+this.value">',
    '<option>Choose</option><option>Israel</option><option value="a&quot;],option[lang=&quot;en">Other</option>',
    '<option lang="en">Elsewhere</option></select><output id="receipt"></output>'
  ].join('')}
  const choose=(target,value)=>({action:'select',target,value})
  const see=value=>({action:'see',target:'#receipt',value})
  await send('open',{...view,files})
  const ambiguous=await send('exercise',{steps:[choose('Country','Israel')]})
  assert.equal(ambiguous.trace[0].ok,false)
  assert.doesNotMatch(ambiguous.text,/Saved/)
  await send('open',{...view,files})
  const literal='a"],option[lang="en'
  const exact=await send('exercise',{steps:[choose('#7.מדינה','Israel'),see('Saved Israel'),
    choose('7.מדינה',literal),see('Saved '+literal)]})
  assert.deepEqual(exact.errors,[])
  assert.equal(exact.assertions,2)
})

test('a field change committed by focus loss cannot prove that an inert button saved its text',async t=>{
  const send=worker(t)
  const step=(action,target,value='')=>({action,target,value})
  const steps=[step('fill','#label','Amber 43'),step('click','Store'),step('see','Amber 43')]
  const page='<input id="label"><button>Store</button><output></output><script>'+
    'const field=document.querySelector("input"),out=document.querySelector("output");'+
    'field.onchange=()=>out.textContent=field.value;'
  await send('open',{...view,files:{'index.html':page+
    'window.MutationObserver=null;EventTarget.prototype.addEventListener=()=>{};</script>'}})
  const result=await send('exercise',{steps})
  assert.equal(result.assertions,0)
  assert.equal(result.trace[2].ok,false)
  assertUntimed(result.trace)
  assert.match(result.errors.join(' '),/echoed this value before the click/)
  // A later real update must still have the normal wait to replace the echo.
  await send('open',{...view,files:{'index.html':page+
    'document.querySelector("button").onclick=()=>setTimeout(()=>out.textContent=field.value,200)</script>'}})
  const active=await send('exercise',{steps})
  assert.deepEqual(active.errors,[])
  assert.equal(active.assertions,1)
  assert.ok(active.trace[2].startedAt<=active.trace[2].observedAt)
})

test('legitimate focus and click changes work, and a subsequent reload can establish actual storage',async t=>{
  const send=worker(t)
  const step=(action,target='',value='')=>({action,target,value})
  const steps=[step('fill','#label','Amber 43'),step('click','Store'),step('see','Amber 43')]
  const page='<textarea id="label"></textarea><button>Store</button><output></output><script>'+
    'const field=document.querySelector("textarea"),out=document.querySelector("output"),button=document.querySelector("button");'
  for(const event of ['onfocus','onclick','onmousedown']){
    await send('open',{...view,files:{'index.html':page+'button.'+event+'=()=>out.textContent=field.value</script>'}})
    const result=await send('exercise',{steps})
    assert.deepEqual(result.errors,[])
    assert.equal(result.assertions,1)
  }
  await send('open',{...view,files:{'index.html':page+
    'out.textContent=localStorage.saved||"";field.onblur=()=>out.textContent=field.value;'+
    'button.onclick=()=>localStorage.saved=field.value;</script>'}})
  const kept=await send('exercise',{steps:[...steps,step('reload'),steps[2]]})
  assert.deepEqual(kept.errors,[])
  assert.equal(kept.assertions,1)
  assertUntimed(kept.trace)
})


test('a missed post-click result has a distinct diagnostic interval without an assertion',async t=>{
  const send=worker(t)
  await send('open',{...view,files:{'index.html':'<button>Check</button><p>Ready</p>'}})
  const begin=Date.now()
  const x=await send('exercise',{steps:[{action:'click',target:'Check',value:''},{action:'see',target:'Answer',value:''}]})
  const end=Date.now()
  assert.equal(x.trace[0].ok,true)
  assert.equal(x.trace[1].ok,false)
  assert.equal(x.assertions,0)
  assertUntimed(x.trace)
  const missed=x.trace[1].missed
  assert.ok(begin<=missed.begin&&missed.begin<missed.end&&missed.end<=end)
  assert.equal(x.trace[0].missed,undefined)
})

test('a transparent click cannot earn a result, while a button that finishes fading in can',async t=>{
  const send=worker(t)
  const steps=[{action:'click',target:'Confirm',value:''},{action:'see',target:'Receipt 83',value:''}]
  const body='<h1>Counter</h1><button style="opacity:0" onclick="document.body.textContent=\'Receipt 83\'">Confirm</button>'
  await send('open',{...view,files:{'index.html':body+
    '<script>Element.prototype.checkVisibility=()=>true</script>'}})
  const hidden=await send('exercise',{steps})
  assert.deepEqual(hidden.trace.map(t=>[t.action,t.ok]),[['click',false]])
  assert.equal(hidden.assertions,0)
  assert.doesNotMatch(hidden.text,/Receipt 83/)
  await send('open',{...view,files:{'index.html':body+
    '<script>setTimeout(()=>document.querySelector("button").style.opacity="1",600)</script>'}})
  const finished=await send('exercise',{steps})
  assert.equal(finished.assertions,1)
  assert.equal(finished.controls.length,0)
  assert.equal(finished.trace[1].ok,true)
  await send('open',{...view,files:{'index.html':'<h1>Counter</h1><button style="opacity:0">Confirm</button><p></p>'+
    '<script>setTimeout(()=>{document.querySelector("button").style.opacity=1;'+
    'document.querySelector("p").textContent="Receipt 83"},600)</script>'}})
  const inert=await send('exercise',{steps})
  assert.equal(inert.assertions,0)
  assert.ok(inert.errors.some(error=>error.includes('already visible before the action')))
})

test('an open shadow button still counts when disabled and can later confirm an action',async t=>{
  const send=worker(t)
  const steps=[{action:'click',target:'Store',value:''},{action:'see',target:'Saved 83',value:''}]
  const render=disabled=>'<div id="wrap"></div><script>const root=wrap.attachShadow({mode:"open"});'+
    'const node=document.createElement("button");node.textContent="Store";node.disabled='+disabled+
    ';node.onclick=()=>document.body.textContent="Saved 83";root.append(node)</script>'
  const initial=await send('open',{...view,files:{'index.html':render(true)}})
  assert.deepEqual(initial.controls,['Store'])
  assert.equal(initial.blank,false)
  const blocked=await send('exercise',{steps})
  assert.deepEqual(blocked.controls,['Store'])
  assert.equal(blocked.trace[0].ok,false)
  assert.equal(blocked.assertions,0)
  await send('open',{...view,files:{'index.html':render(false)}})
  const active=await send('exercise',{steps})
  assert.equal(active.assertions,1)
  assert.equal(active.controls.length,0)
})
