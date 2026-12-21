'use strict'

// Embedded by the native harness via node -e. No HTTP server, project paths,
// browser extension, injected Node bindings or persisted browser profile.
const {chromium,selectors} = require('playwright')
const {once} = require('node:events')
const {randomBytes}=require('node:crypto')
const origin = 'https://app.souldex.invalid'
const types = new Map(Object.entries({
  html:'text/html', css:'text/css', js:'text/javascript', mjs:'text/javascript',
  json:'application/json', svg:'image/svg+xml', txt:'text/plain', csv:'text/csv',
  md:'text/plain', webmanifest:'application/manifest+json',
}))
const headers = {
  'content-security-policy': [
    // Chromium suppresses even local submit listeners without allow-forms.
    // Static form navigation remains blocked by form-action and routing.
    "sandbox allow-forms allow-scripts allow-same-origin", "default-src 'none'", "base-uri 'none'",
    "form-action 'none'", "frame-ancestors 'none'", "frame-src 'none'", "worker-src 'none'",
    "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:", "font-src 'self' data:", "media-src 'self' data: blob:",
    "connect-src 'self'", "manifest-src 'self'",
  ].join('; '),
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), payment=(), clipboard-read=(), clipboard-write=(), serial=(), hid=(), local-fonts=()',
  'x-content-type-options':'nosniff', 'x-dns-prefetch-control':'off',
  'cache-control':'no-store', 'referrer-policy':'no-referrer',
}
const serviceHeaders={...headers,'content-security-policy':headers['content-security-policy']
  .replace("form-action 'none'","form-action 'self'")}
const keys = new Set(['Enter','Escape','Tab','Space','Backspace','Delete','ArrowDown',
  'ArrowLeft','ArrowRight','ArrowUp','Home','End','PageUp','PageDown'])
const fields = new Map(Object.entries({
  open_service:['width','height','port'], exercise:['steps'],
  open:['files','width','height'], snapshot:[], inspect:[], close:[],
  click:['x','y'], text:['text'], key:['key'], scroll:['dx','dy'],
}))
const wait = ms => new Promise(resolve=>setTimeout(resolve,ms))
const string = s=>typeof s==='string' && s.isWellFormed() && !s.includes('\0')
const safe = (s,n)=>s.slice(0,n).toWellFormed().replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,' ')
const validId = id=>typeof id==='string' && /^[a-zA-Z0-9-]{1,80}$/.test(id)
const object = x=>x && typeof x==='object' && !Array.isArray(x)
let browser, live, selectorReady

class Refusal extends Error {}
function requireThat(ok,code='invalid_request') {
  if (!ok) throw new Refusal(code)
}

function validate(r) {
  const extras=fields.get(r.op)
  requireThat(validId(r.id) && extras && Object.keys(r).length===extras.length+2 &&
    extras.every(k=>Object.hasOwn(r,k)))
  if (r.op==='open'||r.op==='open_service') {
    requireThat(Number.isInteger(r.width) && r.width>=240 && r.width<=1920 &&
      Number.isInteger(r.height) && r.height>=160 && r.height<=1200,'invalid_size')
    if(r.op==='open_service'){
      requireThat(Number.isInteger(r.port)&&r.port>=1024&&r.port<=65535)
      return
    }
    requireThat(object(r.files) && Object.hasOwn(r.files,'index.html') &&
      Object.keys(r.files).length<=64,'invalid_files')
    const names=new Set()
    let bytes=0
    for (const [name,body] of Object.entries(r.files)) {
      const parts=name.split('/')
      requireThat(name.length<=180 && parts.length<=12 && !names.has(name.toLowerCase()) &&
        parts.every(p=>/^[A-Za-z0-9_][A-Za-z0-9._-]{0,79}$/.test(p) && !p.endsWith('.')) &&
        types.has(name.split('.').at(-1)) && name.includes('.') && string(body),'invalid_files')
      names.add(name.toLowerCase())
      bytes+=Buffer.byteLength(body)
    }
    requireThat(bytes<=2*1024*1024,'files_too_large')
  } else if (r.op!=='close') {
    requireThat(live && !live.page.isClosed(),'preview_closed')
    if (r.op==='exercise') requireThat(Array.isArray(r.steps)&&r.steps.length>0&&r.steps.length<=24&&r.steps.every(s=>
      object(s)&&['fill','click','select','press','see','gone','reload'].includes(s.action)&&
      string(s.target)&&s.target.length<=160&&(s.target.trim()||s.action==='reload')&&
      string(s.value)&&s.value.length<=600&&(s.action!=='press'||keys.has(s.value))))
    if (r.op==='click') requireThat(Number.isFinite(r.x) && Number.isFinite(r.y) &&
      r.x>=0 && r.x<live.spec.width && r.y>=0 && r.y<live.spec.height)
    if (r.op==='scroll') requireThat([r.dx,r.dy].every(v=>Number.isFinite(v) && Math.abs(v)<=8192))
    if (r.op==='text') requireThat(string(r.text) && r.text.length<=4096)
    if (r.op==='key') requireThat(keys.has(r.key) || (string(r.key) && /^[\x20-\x7e]$/.test(r.key)))
  }
}

async function launch() {
  // A content script runs in Playwright's isolated world. Page code cannot
  // replace its DOM methods or the visibility test used by the assertions.
  await (selectorReady??=selectors.register('sdpaint',paintGeometry,{contentScript:true}))
  return chromium.launch({
    channel:'chrome', headless:true, chromiumSandbox:true, timeout:8500,
    args:['--disable-background-networking','--disable-component-update','--disable-sync',
      '--disable-extensions','--disable-domain-reliability','--disable-quic','--dns-prefetch-disable',
      '--host-resolver-rules=MAP * ~NOTFOUND','--proxy-server=http://no-network.souldex.invalid:9',
      '--proxy-bypass-list=<-loopback>','--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--js-flags=--max-old-space-size=128','--mute-audio'],
  })
}

// Runs before page scripts. Keep user input local, including custom schemes
// and browser features (e.g. WebRTC) not implemented via normal HTTP routes.
function guard(localService) {
  for (const key of ['RTCPeerConnection','webkitRTCPeerConnection','WebTransport',
    'WebSocket','WebSocketStream','open','showOpenFilePicker','showSaveFilePicker',
    'showDirectoryPicker','PaymentRequest','Notification']) {
    Object.defineProperty(window,key,{value:undefined,configurable:false,writable:false})
  }
  window.navigation?.addEventListener('navigate',e=>{
    if(localService&&new URL(e.destination.url).origin===location.origin)return
    if (!e.hashChange && !e.destination.sameDocument && e.cancelable) e.preventDefault()
  })
  addEventListener('click',e=>{
    const a=e.target.closest?.('a,area,input[type=file]')
    if(localService&&a?.matches('a[href]:not([download])')&&a.origin===location.origin)return
    if (a && (a.matches('input, [download]') || !a.getAttribute('href')?.startsWith('#'))) e.preventDefault()
  },true)
}

// Chromium is always offline. Only this trusted bridge can send a bounded
// same-origin request to the listener identified by the native supervisor.
// No proxy environment, cookies or caller headers. Resolve conventional
// form redirects internally, with a fixed upstream and no redirect headers.
function forward(port,url,request,usage,hops=0){
  const http=require('node:http')
  const body=hops?null:request.postDataBuffer()
  requireThat(!body||body.length<=262144)
  const type=request.headers()['content-type']
  const options={host:'127.0.0.1',port,agent:false,path:url.pathname+url.search,
    method:hops?'GET':request.method(),headers:{'Content-Length':body?.length??0,...(type?{'Content-Type':type}:{})}}
  return new Promise((resolve,reject)=>{
    const req=http.request(options,res=>{
      const chunks=[]
      let bytes=0
      res.on('data',chunk=>{
        bytes+=chunk.length
        usage.bytes+=chunk.length
        if(usage.bytes>12*1024*1024||bytes>2*1024*1024)return res.destroy(Error('response_limit'))
        chunks.push(chunk)
      })
      res.on('error',reject)
      res.on('end',()=>{
        if([301,302,303].includes(res.statusCode)&&res.headers.location){
          const next=URL.parse(res.headers.location,url)
          if(hops>=4||!next||next.origin!==origin||next.username||next.password)return reject(Error('redirect_denied'))
          return resolve(forward(port,next,request,usage,hops+1))
        }
        resolve({status:res.statusCode,contentType:res.headers['content-type']||'application/octet-stream',
          headers:serviceHeaders,body:Buffer.concat(chunks)})
      })
    })
    req.on('error',reject)
    req.setTimeout(230000,()=>req.destroy(Error('timeout')))
    req.end(body||undefined)
  })
}

// Older plans can name a specific result element and put the expected
// output in value. Require both, even when the same text occurs elsewhere.
function expectation({target,value}){
  const scoped=/^#[a-zA-Z_][\w-]*$/.test(target)&&value.trim()&&value!=='slow'
  const text=scoped?value:target, scope=scoped?target:''
  return {scope,text,key:JSON.stringify([scope,text])}
}
// Shared by the assertion selector and the isolated frame summary. A normal
// scrollport can reveal a result below the fold. Only rule out fully excluded
// boxes, and abstain where positioning can escape an ancestor's clipping.
function paintGeometry(){
  function clipped(el){
    const r=el.getBoundingClientRect()
    if(r.width<=0||r.height<=0)return
    let child=el
    for(let i=0;i<16;i++){
      const parent=child.parentElement
      if(!parent)return
      const position=getComputedStyle(child).position
      if(position==='fixed'){
        if(parent===document.body&&document.scrollingElement?.scrollWidth<=innerWidth&&
           document.scrollingElement?.scrollHeight<=innerHeight&&
           (r.right<=0||r.left>=innerWidth||r.bottom<=0||r.top>=innerHeight))
          return 'outside the fixed viewport'
        return
      }
      if(position==='absolute'||parent===document.body||parent===document.documentElement)return
      const style=getComputedStyle(parent)
      const x=style.overflowX,y=style.overflowY
      if(x==='auto'||x==='scroll'||y==='auto'||y==='scroll')return
      if((x==='clip'||y==='clip')&&style.overflowClipMargin!=='0px')return
      if(style.display!=='inline'&&style.display!=='contents'&&(x!=='visible'||y!=='visible')){
        const p=parent.getBoundingClientRect()
        if((x==='hidden'||x==='clip')&&(p.width===0||r.right<=p.left||r.left>=p.right))
          return 'outside the '+Math.round(p.width)+'px overflow-x '+x+' container'
        if((y==='hidden'||y==='clip')&&(p.height===0||r.bottom<=p.top||r.top>=p.bottom))
          return 'outside the '+Math.round(p.height)+'px overflow-y '+y+' container'
      }
      child=parent
    }
  }

  // A native click first commits the previously focused field. Watch
  // direct writes made during its trusted change / blur / focusout events
  // only, ending on focusout bubble before any new control gains focus.
  let echo,release
  function watch(field){
    release?.()
    const events=new AbortController()
    let pressed=false,recording=false,ambiguous=false,node,revision,remaining=64
    function collect(records){
      remaining-=records.length
      if(remaining<0){ambiguous=true;writes.disconnect();return}
      for(const row of records){
        let item=row.type==='characterData'?row.target:row.addedNodes.length===1?row.addedNodes[0]:null
        if(item?.nodeType===1&&item.childNodes.length===1)item=item.firstChild
        if(item?.nodeType===3&&item.data===field.value){
          if(node&&node!==item)ambiguous=true
          node=item
        }
      }
    }
    const writes=new MutationObserver(collect)
    release=()=>{
      events.abort();writes.disconnect();revision?.disconnect()
      echo=undefined;release=undefined
    }
    function start(e){
      if(!e.isTrusted)return
      if(e.type==='mousedown'){pressed=true;return}
      if(e.type==='pointerup'||e.type==='mouseup'||e.type==='click'){release?.();return}
      if(pressed&&e.target===field&&!recording){
        writes.observe(document,{subtree:true,childList:true,characterData:true})
        recording=true
      }
    }
    function finish(e){
      if(!e.isTrusted||e.target!==field||!recording)return
      events.abort()
      collect(writes.takeRecords())
      writes.disconnect()
      const el=node?.parentElement
      if(!el||ambiguous||el.childNodes.length!==1||!node.isConnected||node.data!==field.value||
         !el.getClientRects().length||!queryAll(el,'shown').length)return
      echo=node
      // Even a rewrite in place after the blur is a separate action.
      revision=new MutationObserver(()=>{echo=undefined})
      revision.observe(node,{characterData:true})
    }
    const options={passive:true,signal:events.signal}
    for(const type of ['mousedown','change','blur','focusout','pointerup','mouseup','click'])
      window.addEventListener(type,start,{...options,capture:true})
    window.addEventListener('focusout',finish,options)
  }
  function queryAll(root,mode){
    if(!(root instanceof Element))return []
    if(mode==='watch'){watch(root);return [root]}
    if(mode==='release'){release?.();return [root]}
    // Playwright treats an opacity-zero control as clickable. Exclude
    // only a measured transparency failure. Leave boxless wrappers and
    // scrolling to the normal actionability checks.
    if(mode==='click')return !root.checkVisibility()||root.checkVisibility({opacityProperty:true})?[root]:[]
    const mirrored=echo&&root.childNodes.length===1&&root.firstChild===echo
    if(mode==='echo')return mirrored?[root]:[]
    if(mode==='fresh'&&mirrored)return []
    const hidden=!root.checkVisibility({opacityProperty:true,visibilityProperty:true})||!!clipped(root)
    return hidden===(mode==='hidden')?[root]:[]
  }
  return {clipped,queryAll,query:(root,mode)=>queryAll(root,mode)[0]||null}
}

function visibleText(page,{scope,text},mode='shown'){
  const matches=page.getByText(text,{exact:false}).filter({visible:true})
  return (scope?matches.and(page.locator(scope+', '+scope+' *')):matches).locator('sdpaint='+mode)
}

async function waitForResult(view,expected,slow,fresh=false){
  const match=visibleText(view.page,expected,fresh?'fresh':'shown').first()
  const began=performance.now()
  // A cold local request can be considerably slower than a DOM update.
  // Don't burn the full inference timeout on an idle page or a failed API.
  for(;;){
    const left=225000-(performance.now()-began)
    requireThat(left>0)
    try{
      await match.waitFor({state:'visible',timeout:Math.min(left,4500)})
      return
    }catch(error){
      if(error.name!=='TimeoutError'||!slow||(!view.usage.active&&
        performance.now()-view.usage.lastResponse>=4500))throw error
    }
  }
}

// Check only expectations belonging to this control action. A reload
// rechecks its result, while typing or another action ends that attribution.
async function beforeAction(page,steps,index){
  const targets=new Map()
  for(const step of steps.slice(index+1)){
    const {action}=step
    if(action==='reload')continue
    if(action!=='see'&&action!=='gone')break
    const expected=expectation(step)
    targets.set(expected.key,expected)
  }
  return new Map(await Promise.all([...targets].map(async ([key,expected])=>
    [key,await visibleText(page,expected).count()>0])))
}

// Keep IDs and option values literal, including quotes and selector syntax.
function cssString(text){
  return '"'+Array.from(text,c=>'\\'+c.codePointAt(0).toString(16)+' ').join('')+'"'
}

// Resolve only a native select. Label and accessible-name lookups may
// overlap on the same element; Playwright's union deduplicates by identity.
function selectControl(page,target){
  const id=page.locator('select[id='+cssString(target.replace(/^#/,''))+']')
  if(target.startsWith('#'))return id
  const named=page.getByLabel(target,{exact:true}).or(page.getByRole('combobox',{name:target,exact:true}))
  return id.or(page.locator('select').and(named))
}

async function prepareSelection(page,control,value,timeout){
  // If either attribute is absent, its native default is the option text.
  const literal=cssString(value)
  const attributes=control.locator('option[value='+literal+'], option[label='+literal+']')
  const fallback=control.locator('option:not([label]), option:not([value])').and(page.getByText(value,{exact:true}))
  const option=attributes.or(fallback)
  await option.first().waitFor({state:'attached',timeout})
  requireThat(await option.count()===1,'ambiguous_option')
  const available=option.and(page.locator('option:enabled:not([hidden]):not(optgroup[hidden] option)'))
  requireThat(await available.count()===1&&await control.isEnabled({timeout}),'unavailable_option')
  const selected=option.and(page.locator('option:checked'))
  if(await selected.count())return
  return async()=>{
    // Use the actual option element rather than a label-first fallback.
    // Selection may synchronously be undone by the page's change handler.
    const handle=await available.elementHandle({timeout})
    try{
      const values=await control.selectOption(handle,{timeout})
      requireThat(values.length===1&&await control.inputValue({timeout})===values[0]&&
        await option.count()===1&&await selected.count()===1,'selection_changed')
    }finally{await handle.dispose()}
  }
}

// Browser checks operate on the real page, never evaluate model output as script.
async function exercise(view,steps){
  const trace=[]
  const seen=new Set()
  const credited=new Set()
  // A fresh document can restore the initial page even if the last
  // button did nothing. Sample only results checked across a reload.
  const rechecks=new Map(),observed=new Map()
  let reloading=false
  for(const step of steps){
    if(step.action!=='see'&&step.action!=='gone')reloading=step.action==='reload'
    else if(reloading){
      const expected=expectation(step)
      rechecks.set(expected.key,expected)
    }
  }
  const initial=new Map(await Promise.all([...rechecks].map(async ([key,expected])=>
    [key,await visibleText(view.page,expected).count()>0])))
  let assertions=0,before,startedAt,tracking=false
  for(const [index,step] of steps.entries()){
    const {action,target,value}=step
    const expected=action==='see'||action==='gone'?expectation(step):undefined
    const scoped=expected?.scope?{expectedText:expected.text}:undefined
    let timing
    try{
      if(action==='reload'){
        // Persistence is still checked, but a second document cannot extend
        // the window in which the original action produced a result.
        startedAt=undefined
        credited.clear()
        const fresh=await load(view.spec,await view.context.storageState())
        for(const issue of view.errors)fresh.errors.add(issue)
        await view.context.close()
        live=view=fresh
      }else if(action==='see'){
        requireThat(expected.text.trim().length>=2)
        // A leading observation can establish a removal or restart baseline.
        // It cannot credit a new result, nor can text mirrored by fill().
        const {key}=expected
        requireThat(!before?.get(key),'already_visible')
        // A blur echo cannot satisfy a click. Keep waiting for a distinct
        // result within the same timeout. A reload may prove persistence
        // independently, but the echo itself earns neither time nor credit.
        const check=steps[index+2]
        const reload=tracking&&steps[index+1]?.action==='reload'&&check?.action==='see'&&expectation(check).key===key
        await waitForResult(view,expected,value==='slow'||!!expected.scope,tracking&&!reload)
        const observedAt=Date.now(),lastReplyAt=view.usage.lastReplyAt
        const echoed=reload&&!await visibleText(view.page,expected,'fresh').count()
        // A fill or a selection which did not change cannot borrow a
        // different control's success. Preserve explicit removal baselines.
        if(before===undefined&&assertions>0)
          requireThat(steps.slice(index+1).some(s=>s.action==='gone'&&expectation(s).key===key),'no_update')
        if(startedAt===undefined&&before?.get(key)===false&&initial.get(key)===true)
          requireThat(observed.get(key)===true,'reload_default')
        seen.add(key)
        if(!echoed&&before?.get(key)===false&&!credited.has(key)){
          if(startedAt!==undefined)timing={startedAt,observedAt,
            ...(view.spec.port?{lastReplyAt}:{})}
          observed.set(key,true)
          credited.add(key)
          assertions++
        }
      }else if(action==='gone'){
        requireThat(seen.has(expected.key)&&before?.get(expected.key)===true,'already_absent')
        const matches=visibleText(view.page,expected)
        await matches.first().waitFor({state:'hidden',timeout:4500})
        requireThat(!await matches.count())
        if(startedAt===undefined&&initial.get(expected.key)===false)
          requireThat(observed.get(expected.key)===false,'reload_default')
        observed.set(expected.key,false)
        assertions++
      }else{
        let control=action==='select'?selectControl(view.page,target):
          target.startsWith('#')&&/^#[a-zA-Z_][\w-]*$/.test(target)?
          view.page.locator(target):action==='fill'?
          view.page.getByPlaceholder(target,{exact:true}).or(view.page.getByLabel(target,{exact:true})):
          view.page.getByRole('button',{name:target,exact:true}).or(view.page.getByText(target,{exact:true}))
        // IDs in a plan precede implementation. The exact corresponding
        // field name is also a valid binding. Never guess among controls.
        if(action==='fill'&&/^#[a-zA-Z_][\w-]*$/.test(target)&&!await control.count()){
          const field=target.slice(1)
          const alternative=view.page.locator('[name="'+field+'"],[name="'+field.replace(/-/g,'_')+'"]')
          if(await alternative.count()===1)control=alternative
        }
        const timeout=2200
        control=control.filter({visible:true})
        credited.clear()
        observed.clear()
        if(action==='fill'){
          before=undefined
          startedAt=undefined
          await control.fill(value,{timeout})
        }else{
          // Let the control become actionable before sampling. An echo from
          // the preceding input event can render while a button is disabled.
          if(action==='click'){
            // Keep strict uniqueness. Wait for paint before sampling the
            // baseline so the control's appearance cannot earn a result.
            await control.click({trial:true,timeout})
            control=control.locator('sdpaint=click')
            await control.waitFor({state:'visible',timeout})
          }
          else await control.waitFor({state:'visible',timeout})
          const select=action==='select'?await prepareSelection(view.page,control,value,timeout):undefined
          if(action==='select'&&!select){
            // The requested state already exists. Do not manufacture a
            // change event or attribute a subsequent assertion to it.
            before=undefined
            startedAt=undefined
          }else{
            before=await beforeAction(view.page,steps,index)
            const prev=steps[index-1],next=steps[index+1]
            tracking=action==='click'&&prev?.action==='fill'&&next?.action==='see'&&
              expectation(next).text===prev.value&&await view.page.locator('input:focus,textarea:focus').locator('sdpaint=watch').count()===1
            startedAt=Date.now()
            if(action==='press')await control.press(value,{timeout})
            else if(select)await select()
            else await control.click({timeout})
          }
        }
      }
      trace.push({action,target,ok:true,...scoped,...timing})
    }catch(e){
      // This is only a diagnostic interval. A failed assertion never has
      // a successful observation time and never earns progress.
      const prev=trace.at(-1)
      const missed=action==='see'&&e.name==='TimeoutError'&&startedAt!==undefined&&
        prev?.ok&&['click','press','select'].includes(prev.action)&&before?.get(expected.key)===false
      trace.push({action,target,ok:false,...scoped,...(missed?{missed:{begin:startedAt,end:Date.now()}}:{})})
      const reason=e instanceof Refusal&&e.message==='already_visible'?' (already visible before the action)':
        tracking&&action==='see'&&e.name==='TimeoutError'&&
          await visibleText(view.page,expected).locator('sdpaint=echo').count().catch(()=>0)?
          ' (the field echoed this value before the click)':
        action==='see'&&await visibleText(view.page,expected,'hidden').count().catch(()=>0)?
          ' (matching text is transparent, offscreen or fully clipped)':
        e instanceof Refusal&&e.message==='no_update'?' (no new control change before this result)':
        e instanceof Refusal&&e.message==='reload_default'?' (reload restored the initial state without a verified change)':
        e instanceof Refusal&&e.message==='ambiguous_option'?' (more than one option matched)':
        e instanceof Refusal&&e.message==='unavailable_option'?' (option is unavailable)':
        e instanceof Refusal&&e.message==='selection_changed'?' (selection did not persist)':
        e instanceof Refusal&&e.message==='already_absent'?' (not observed before removal)':''
      view.errors.add('Step '+(index+1)+' failed: '+action+' '+safe(target,96)+reason)
      break
    }finally{
      if(tracking&&(action==='see'||!trace.at(-1)?.ok)){
        await view.page.locator('html').locator('sdpaint=release').count().catch(()=>{})
        tracking=false
      }
    }
  }
  await wait(100)
  const last=trace.at(-1)
  const failed=last&&!last.ok&&['click','fill','select','press'].includes(last.action)?last.target:undefined
  return {...await frame(view,false,failed),trace,assertions}
}

async function load(spec,storageState,restoring) {
  const {width,height,files}=spec
  const context=await browser.newContext({viewport:{width,height},deviceScaleFactor:1,
    storageState,offline:true,acceptDownloads:false,serviceWorkers:'block',permissions:[],bypassCSP:false})
  restoring?.(context)
  const errors=new Set()
  const usage={active:0,bytes:0,lastResponse:-Infinity,lastReplyAt:0}
  const servedScripts=new Set(),servedStyles=new Set(),parsedScripts=new Set()
  const note=s=>{
    if (errors.size>=12) return
    const msg=safe(s,320).replaceAll(origin,'').replace(/(?:file|https?|wss?):\/\/\S+/gi,'[blocked URL]')
    if (msg.trim()) errors.add(msg)
  }
  let started=false, count=0, page, navigationEpoch=0
  await context.route('**/*',async route=>{
    try {
      const request=route.request(), url=new URL(request.url())
      const navigation=request.isNavigationRequest()
      if (++count>512 || url.origin!==origin || url.username || url.password ||
          (spec.port?!['GET','POST','PUT','DELETE','PATCH','HEAD'].includes(request.method()):request.method()!=='GET') || (navigation && ((!spec.port&&(started||url.pathname!=='/')) ||
          request.frame()!==page.mainFrame()))) {
        note('Blocked request outside the preview policy')
        return await route.abort('blockedbyclient')
      }
      if(navigation){
        started=true
        navigationEpoch++
        servedScripts.clear();servedStyles.clear();parsedScripts.clear()
      }
      const requestEpoch=navigationEpoch
      const path=url.pathname.slice(1)||'index.html'
      const assetKey=url.pathname+url.search
      const recordAsset=()=>{
        if(assetKey.length>4096||requestEpoch!==navigationEpoch)return
        if(request.resourceType()==='script')servedScripts.add(assetKey)
        if(request.resourceType()==='stylesheet')servedStyles.add(assetKey)
      }
      if(spec.port){
        if(path==='favicon.ico')return await route.fulfill({status:204,headers})
        requireThat(usage.active<12&&usage.bytes<12*1024*1024)
        usage.active++
        const response=await forward(spec.port,url,request,usage).finally(()=>{
          usage.active--
          usage.lastResponse=performance.now()
        })
        if(response.status>=300)note(request.method()+' /'+url.pathname.slice(1)+' returned '+response.status)
        if(navigation&&!response.contentType.startsWith('text/html'))note('The root did not serve an HTML document')
        // Chrome is offline. The bridge buffers each complete reply before
        // handing it to Chromium. Record only an upper bound on what this
        // page could already have received. No path, body or header escapes.
        if(response.status>=200&&response.status<300)usage.lastReplyAt=Date.now()
        const fulfilled=await route.fulfill(response)
        if(response.status>=200&&response.status<300)recordAsset()
        return fulfilled
      }
      if (!Object.hasOwn(files,path)) {
        if (path==='favicon.ico') return await route.fulfill({status:204,headers})
        note('Missing project file: '+path)
        return await route.fulfill({status:404,headers,body:''})
      }
      await route.fulfill({headers,contentType:types.get(path.split('.').at(-1))+'; charset=utf-8',
        body:files[path]})
      recordAsset()
    } catch { note('The page could not load a local resource');await route.abort().catch(()=>{}) }
  })
  await context.routeWebSocket(/.*/,socket=>socket.close().catch(()=>{}))
  await context.addInitScript(guard,!!spec.port)
  page=await context.newPage()
  context.on('page',p=>{if(p!==page) void p.close().catch(()=>{})})
  page.on('download',d=>void d.cancel().catch(()=>{}))
  page.on('filechooser',f=>void f.setFiles([]).catch(()=>{}))
  page.on('pageerror',e=>note(e.stack||e.message))
  page.on('console',m=>{if(m.type()==='error') note(m.text())})
  page.on('framenavigated',frame=>{
    if (frame===page.mainFrame() && !frame.url().startsWith(origin+'/'))
      void page.close().catch(()=>{})
  })
  // Let Playwright establish its offline emulation before attaching a
  // second CDP session. Debugger.enable reports the scripts already parsed.
  await page.goto(origin+'/',{waitUntil:'load',timeout:restoring?1400:4000})
  await wait(80)
  const session=await context.newCDPSession(page)
  const {frameTree}=await session.send('Page.getFrameTree')
  let defaultContext
  session.on('Runtime.executionContextCreated',({context})=>{
    if(context.auxData?.isDefault&&context.auxData.frameId===frameTree.frame.id){
      defaultContext=context.id
      parsedScripts.clear()
    }
  })
  session.on('Runtime.executionContextsCleared',()=>{defaultContext=undefined;parsedScripts.clear()})
  await session.send('Runtime.enable')
  // A fetched resource alone is insufficient: it may be preloaded, blocked
  // before parsing, or contain invalid script syntax. Track actual scripts
  // parsed in this page. Ignore sourceURL overrides and non-local scripts.
  session.on('Debugger.scriptParsed',script=>{
    if(script.executionContextId!==defaultContext||script.hasSourceURL||parsedScripts.size>=512)return
    try{
      const url=new URL(script.url)
      const key=url.pathname+url.search
      if(url.origin===origin&&key.length<=4096)parsedScripts.add(key)
    }catch{}
  })
  session.on('Debugger.paused',()=>{void session.send('Debugger.resume').catch(()=>{})})
  await session.send('Debugger.enable')
  await session.send('Debugger.setSkipAllPauses',{skip:true})
  const {executionContextId}=await session.send('Page.createIsolatedWorld',{frameId:frameTree.frame.id})
  return {context,page,spec,errors,servedScripts,servedStyles,parsedScripts,session,executionContextId,usage}
}

// Use an isolated browser world to avoid a document's JavaScript overriding
// the DOM API used for inspection. Only bounded strings and numbers cross.
function summary(geometry,failedAction) {
  const visible=el=>el.checkVisibility({opacityProperty:true,visibilityProperty:true}) &&
    el.getClientRects().length>0
  const title=document.title.slice(0,180)
  const text=document.body && visible(document.body)?document.body.innerText.trim().slice(0,8192):''
  const asset=url=>{
    if(!url)return
    try{
      const u=new URL(url),path=u.pathname.slice(1),key=u.pathname+u.search
      if(u.origin===location.origin&&path.length<=180&&path.split('/').length<=12&&
        path.split('/').every(p=>/^[A-Za-z0-9_][A-Za-z0-9._-]{0,79}$/.test(p)&&!p.endsWith('.'))&&key.length<=4096)return {path,key}
    }catch{}
  }
  const scriptTypes=new Set(['','module','text/javascript','application/javascript','text/ecmascript','application/ecmascript',
    'application/x-javascript','application/x-ecmascript','text/x-javascript','text/x-ecmascript','text/jscript','text/livescript',
    'text/javascript1.0','text/javascript1.1','text/javascript1.2','text/javascript1.3','text/javascript1.4','text/javascript1.5'])
  const scripts=new Map()
  for(const script of document.scripts){
    const type=script.type.trim().toLowerCase(),entry=asset(script.src)
    if(entry&&scriptTypes.has(type)&&(type==='module'||!script.noModule)&&scripts.size<64)scripts.set(entry.key,entry.path)
  }
  const styles=new Map()
  for(const link of document.querySelectorAll('link[rel~="stylesheet" i][href]')){
    const entry=asset(link.href)
    if(!entry||styles.size>=64)continue
    let usable=false
    try{usable=!!link.sheet&&!link.disabled&&!link.sheet.disabled&&link.sheet.cssRules.length>0}catch{}
    styles.set(entry.key,[entry.path,!!styles.get(entry.key)?.[1]||usable])
  }
  const controls=[]
  const measurements=[]
  function measure(el,index){
    if(!el.matches('button,[role=button],input,textarea,select')||
       el.closest(':disabled,[inert],[aria-disabled=true],[aria-hidden=true],[hidden]')||
       el.getClientRects().length!==1||el.getAnimations().length)return
    const b=el.getBoundingClientRect()
    if(b.width<=0||b.height<=0)return
    const style=getComputedStyle(el)
    // Report an obstruction only after the corresponding action failed.
    // Pages can legitimately cover or clip other controls under a dialog.
    if(failedAction){
      const issue=geometry.clipped(el)
      if(issue){
        measurements.push({index,id:el.id.slice(0,160),detail:'is fully '+issue+'. Check its container.'})
        return
      }
      if(style.pointerEvents!=='none'&&b.left>=0&&b.top>=0&&b.right<=innerWidth&&b.bottom<=innerHeight){
        const hits=[[.5,.5],[.2,.2],[.2,.8],[.8,.2],[.8,.8]].map(([x,y])=>
          document.elementFromPoint(b.left+b.width*x,b.top+b.height*y))
        const cover=hits[0]
        if(cover&&!el.contains(cover)&&!cover.contains(el)&&hits.every(hit=>hit===cover)){
          const tag=['DIV','SECTION','HEADER','ASIDE','DIALOG','BUTTON','NAV','FOOTER'].includes(cover.tagName)?
            cover.tagName.toLowerCase():'another element'
          measurements.push({index,id:el.id.slice(0,160),
            detail:'is covered by '+tag+' at all 5 sampled points. Check overlap and pointer events.'})
          return
        }
      }
    }
    // Measure a text-only button's actual glyph range. Exclude deliberate
    // ellipses, line clamps, scrolling labels, icons and composite controls.
    if(!el.matches('button,[role=button]')||el.childElementCount||!el.textContent.trim()||
       style.textOverflow!=='clip'||style.webkitLineClamp!=='none'||style.writingMode!=='horizontal-tb')return
    const clips=value=>value==='hidden'||value==='clip'
    if(!clips(style.overflowX)&&!clips(style.overflowY))return
    const range=document.createRange()
    range.selectNodeContents(el)
    const text=range.getBoundingClientRect()
    // Compare the smaller rounded text bound to the larger outer bound.
    // Subpixel rounding and padding alone cannot cause a warning.
    const width=clips(style.overflowX)&&Math.floor(text.width)>Math.ceil(b.width)
    const height=clips(style.overflowY)&&Math.floor(text.height)>Math.ceil(b.height)
    if(width||height){
      const axis=width?'width':'height'
      measurements.push({index,detail:'clips its label. Text '+axis+' is '+Math.floor(text[axis])+
        'px inside a '+Math.ceil(b[axis])+'px button. Allow wrapping or more space.'})
    }
  }
  let button=null
  function* candidates(){
    const selector='button,[role=button],a[href],input,textarea,select,summary,[contenteditable=true]'
    yield* document.querySelectorAll(selector)
    // A first failed click on a disabled shadow button is not proof
    // that the interface vanished. Try open roots only for empty pages.
    if(controls.length)return
    const roots=[document]
    let left=4096
    for(const root of roots){
      const walk=document.createTreeWalker(root,NodeFilter.SHOW_ELEMENT)
      for(let el=walk.nextNode();el;el=walk.nextNode()){
        if(--left<0)return
        if(root!==document&&el.matches(selector))yield el
        if(el.shadowRoot)roots.push(el.shadowRoot)
      }
    }
  }
  for (const el of candidates()) {
    if (!visible(el)) continue
    const name=(el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') ||
      el.getAttribute('title') || el.tagName).trim().slice(0,100)
    if (controls.length<32) {
      measure(el,controls.length)
      controls.push(name)
    }
    if (!button && el.matches('button:not(:disabled),[role=button]') &&
        !el.closest('a,form,[download],[inert],[aria-disabled=true]')) {
      const b=el.getBoundingClientRect()
      const x=b.x+b.width/2, y=b.y+b.height/2
      if (x>=0 && x<innerWidth && y>=0 && y<innerHeight && el.contains(document.elementFromPoint(x,y)))
        button={x,y,name}
    }
    if (controls.length===32 && button) break
  }
  const graphic=Array.from(document.querySelectorAll('canvas,svg,img,video')).some(el=>
    visible(el) && el.clientWidth>0 && el.clientHeight>0 && (el.tagName!=='IMG'||el.naturalWidth>0))
  const field=document.activeElement
  const textEntry=!!field && visible(field) && (field.isContentEditable ||
    (field.matches('textarea,input') && !field.disabled && !field.readOnly &&
      ['textarea','text','search','email','tel','url','number'].includes(field.type)))
  return {title,text,controls,button,textEntry,measurements,scripts:[...scripts],styles:[...styles],blank:!text && !controls.length && !graphic}
}

async function observe(view,failedTarget) {
  if(view.spec.port){
    const {frameTree}=await view.session.send('Page.getFrameTree')
    const isolated=await view.session.send('Page.createIsolatedWorld',{frameId:frameTree.frame.id})
    view.executionContextId=isolated.executionContextId
  }
  const {result}=await view.session.send('Runtime.evaluate',{contextId:view.executionContextId,
    expression:'('+summary.toString()+')(('+paintGeometry.toString()+')(),'+!!failedTarget+')',
    returnByValue:true,timeout:1000})
  requireThat(object(result.value),'inspection_failed')
  const {title,text,controls,button,textEntry,blank,scripts,styles,measurements}=result.value
  const layout=measurements.filter(({index,id})=>id===undefined||failedTarget&&
    (failedTarget===controls[index]||id&&failedTarget==='#'+id))
    .sort((a,b)=>Number(b.id!==undefined)-Number(a.id!==undefined))
    .slice(0,3).map(({index,detail})=>'Control '+(index+1)+' '+safe(detail,140))
  const receipts=entries=>{
    const paths=new Map()
    for(const [path,loaded] of entries)paths.set(path,(paths.get(path)??true)&&loaded)
    return [...paths].map(([path,loaded])=>({path,loaded}))
  }
  const scriptAssets=receipts(scripts.map(([key,path])=>[path,view.servedScripts.has(key)&&view.parsedScripts.has(key)]))
  const styleAssets=receipts(styles.map(([key,[path,usable]])=>[path,usable&&view.servedStyles.has(key)]))
  return {title:safe(title,180),text:safe(text,8192),controls:controls.map(c=>safe(c,100)),button,blank,textEntry,
    layout,scriptAssets,styleAssets,
    styleLoaded:styleAssets.some(asset=>asset.loaded),scriptLoaded:scriptAssets.some(asset=>asset.loaded)}
}

// Use the same independent visibility check both immediately after submit
// and in a fresh document. An input value or hidden copy is never enough.
function renderedProbe(geometry,marker){
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT)
  const range=document.createRange()
  let count=0
  for(let node=walker.nextNode();node&&count++<5000;node=walker.nextNode()){
    const offset=node.data.toLowerCase().indexOf(marker)
    if(offset<0)continue
    const el=node.parentElement
    if(!el||!el.checkVisibility({opacityProperty:true,visibilityProperty:true})||geometry.clipped(el)||
      el.closest('button,[role=button],input,textarea,select,script,style,template,noscript,[contenteditable=true],[role=alert],[inert],[aria-hidden=true],[hidden]'))continue
    const style=getComputedStyle(el)
    if(parseFloat(style.fontSize)===0||style.color==='rgba(0, 0, 0, 0)')continue
    range.setStart(node,offset);range.setEnd(node,offset+marker.length)
    const r=range.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2
    if(r.width>0&&r.height>0&&el.contains(document.elementFromPoint(x,y)))return el
  }
}

// This closure runs in the same isolated world as summary(). DOM identity
// stays there. The probe's bounded storage snapshot never leaves the worker.
function formProbe(geometry,renderedProbe) {
  const visible=el=>el.isConnected&&el.checkVisibility({opacityProperty:true,visibilityProperty:true})&&
    !el.closest('[inert],[aria-hidden=true],[hidden]')&&!geometry.clipped(el)
  const label=el=>(el.getAttribute('aria-label')||el.innerText||el.getAttribute('title')||
    el.getAttribute('placeholder')||el.getAttribute('value')||el.tagName).trim().slice(0,100)
  function position(el){
    if(!visible(el)||el.closest(':disabled,[aria-disabled=true]'))return
    const r=el.getBoundingClientRect()
    const x=r.left+r.width/2,y=r.top+r.height/2
    if(x>=0&&x<innerWidth&&y>=0&&y<innerHeight&&el.contains(document.elementFromPoint(x,y)))return {x,y}
  }
  const controls='button,[role=button],input[type=submit],input[type=button]'
  const negative=/^(?:delete|remove|reset|clear|cancel|discard|erase|מחק|הסר|נקה|ביטול|איפוס|×|🗑)/iu
  const excluded='a,[download],[formaction],[formtarget],[contenteditable=true]'
  const fields=[...document.querySelectorAll('input,textarea')].filter(el=>visible(el)&&
    !el.disabled&&!el.readOnly&&el.type!=='hidden')
  const editable=fields.filter(el=>(el.type==='text'||el.type==='textarea')&&
    !el.value&&!el.hasAttribute('pattern')&&!el.closest(excluded)&&
    !el.closest('form[action]:not([action=""]):not([action="#"])')&&
    (!el.autocomplete||el.autocomplete==='off'||el.autocomplete==='on')&&
    el.minLength<=12&&(el.maxLength<0||el.maxLength>=12))
  if(editable.length!==1)return
  const field=editable[0],form=field.form
  const other=fields.filter(el=>el!==field&&el.form===form)
  if(other.some(el=>!['radio','checkbox','submit','reset','button'].includes(el.type)||el.required))return
  const initial=position(field)
  if(!initial)return
  function action(){
    // Prefer an unambiguous native submit. Without a form, only consider
    // a single action in the nearest group that also contains the field.
    let group=form||field.parentElement
    for(let i=0;group&&i<4;i++,group=group.parentElement){
      const buttons=[...group.querySelectorAll(controls)].filter(el=>visible(el)&&
        !el.closest(excluded)&&el.type!=='reset'&&!negative.test(label(el))&&
        (form?el.form===form:!el.form&&!el.closest('form')))
      const submits=form?buttons.filter(b=>b.type==='submit'):[]
      if(submits.length===1)return submits[0]
      if(buttons.length===1)return buttons[0]
      if(form||buttons.length>1||group===document.body)return
    }
  }
  if(!action())return
  let before,marker,entry,remove
  const rendered=()=>renderedProbe(geometry,marker)
  function deletion(el){
    // No global or pre-existing control can be used to remove the probe.
    // The new row must contain the value and one local removal action.
    for(let i=0;el&&el!==document.body&&i<4;i++,el=el.parentElement){
      if(el.contains(field)||el.matches('main,form,section,table,ul,ol,[role=list]'))break
      const buttons=[...el.querySelectorAll(controls)].filter(b=>visible(b)&&!b.closest(excluded))
      if(buttons.length>8||buttons.some(b=>before.has(b)))break
      const candidates=buttons.filter(b=>/^(?:remove|delete|מחק|הסר|מחיקה|הסרה|×|✕|🗑️?)(?:\s+(?:item|entry|row|פריט|שורה))?$/iu.test(label(b)))
      if(candidates.length===1){
        const p=position(candidates[0])
        if(p){entry=el;remove=candidates[0];return p}
      }
    }
  }
  return (step,value)=>{
    if(step==='start')return {...initial,field:(field.getAttribute('aria-label')||field.labels?.[0]?.innerText||
      field.placeholder||field.name||field.id||field.tagName).trim().slice(0,100)}
    if(step==='focused')return document.activeElement===field
    if(step==='submit'){
      marker=value
      if(field.value!==marker||!field.validity.valid)return
      const button=action(),point=button&&position(button)
      if(!point)return
      before=new Set(document.querySelectorAll(controls))
      return {...point,name:label(button),echo:!!rendered()}
    }
    if(step==='visible')return !!rendered()
    if(step==='storage'){
      // Session storage, JS state and cookies never enter the fresh page.
      // Skip large/opaque stores and cases where only unrelated state changed.
      try{
        if(localStorage.length>128)return
        let chars=0,found=false
        const entries=[]
        for(let i=0;i<localStorage.length;i++){
          const name=localStorage.key(i),value=localStorage.getItem(name)
          chars+=name.length+value.length
          if(chars>131072)return
          if(name.toLowerCase().includes(marker)||value.toLowerCase().includes(marker))found=true
          entries.push({name,value})
        }
        if(found)return entries
      }catch{/* No durable storage available in this origin. */}
    }
    if(step==='remove'){
      const el=rendered()
      if(el)return deletion(el)
    }
    if(step==='gone')return !!entry&&!remove.isConnected&&
      !document.body.textContent.toLowerCase().includes(marker)&&!!position(field)
  }
}

async function inspectRestore(view,entries,marker){
  if(view===live||view.spec.port||!view.spec.files||!entries?.length)return
  let context
  try{
    const state={cookies:[],origins:[{origin,localStorage:entries}]}
    const fresh=await load(view.spec,state,c=>{context=c})
    // Only the random marker, never a storage key, app code or page text,
    // is interpolated into the trusted, isolated observation.
    const expression='!!('+renderedProbe.toString()+')(('+paintGeometry.toString()+')(),'+JSON.stringify(marker)+')'
    const shown=async()=>{
      const {result,exceptionDetails}=await fresh.session.send('Runtime.evaluate',{
        contextId:fresh.executionContextId,expression,returnByValue:true,timeout:500})
      if(exceptionDetails||result.type!=='boolean')throw new Refusal('inspection_failed')
      return result.value
    }
    for(let i=0;i<5;i++){
      if(await shown()){
        await wait(110)
        if(await shown()&&!fresh.errors.size)return true
      }
      await wait(75)
    }
    return fresh.errors.size?undefined:false
  }catch{
    // No claim about persistence if the separate observation was unavailable.
    return undefined
  }finally{
    if(context)await context.close().catch(()=>{})
  }
}

async function inspectForm(view){
  // Never probe a shared service or the user's live context, even if a
  // future caller invokes the inspection path with a different view.
  if(view===live||view.spec.port||!view.spec.files)return
  const {result}=await view.session.send('Runtime.evaluate',{
    contextId:view.executionContextId,timeout:800,
    expression:'('+formProbe.toString()+')(('+paintGeometry.toString()+')(),'+renderedProbe.toString()+')'})
  if(result.type!=='function'||!result.objectId)return
  const objectId=result.objectId
  async function sample(step,value=''){
    const {result}=await view.session.send('Runtime.callFunctionOn',{
      objectId,functionDeclaration:'function(step,value){return this(step,value)}',
      arguments:[{value:step},{value}],returnByValue:true,timeout:600})
    return result.value
  }
  try{
    const initial=await sample('start')
    if(!initial)return
    const skipped={clicked:'',changed:false}
    await view.page.mouse.click(initial.x,initial.y)
    if(!await sample('focused'))return skipped
    const value=randomBytes(6).toString('hex')
    await view.page.keyboard.insertText(value)
    // Commit any live preview / change / blur echo before the baseline.
    await view.page.keyboard.press('Tab')
    await wait(150)
    const button=await sample('submit',value)
    if(!button)return skipped
    const form={field:safe(initial.field,100),displayed:false}
    const inspection={clicked:safe(button.name,100),changed:false,form}
    await view.page.mouse.click(button.x,button.y)
    await wait(120)
    if(button.echo)return inspection
    for(let i=0;i<5&&!await sample('visible');i++)await wait(90)
    if(!await sample('visible'))return inspection
    await wait(110)
    if(!await sample('visible'))return inspection
    form.displayed=inspection.changed=true
    const persisted=await inspectRestore(view,await sample('storage'),value)
    if(persisted!==undefined)form.persisted=persisted
    const remove=await sample('remove')
    if(remove){
      await view.page.mouse.click(remove.x,remove.y)
      await wait(140)
      form.removed=!!await sample('gone')
    }
    return inspection
  }finally{
    await view.session.send('Runtime.releaseObject',{objectId}).catch(()=>{})
  }
}

async function frame(view,inspect,failedTarget) {
  let data=await observe(view,failedTarget), inspection
  if(inspect)inspection=await inspectForm(view)
  if(inspection)data=await observe(view)
  else if (inspect) {
    const initial=data
    if(initial.button) await wait(120)
    const before=initial.button?await observe(view):initial
    const button=before.button
    if (button) {
      await view.page.mouse.click(button.x,button.y)
      await wait(120)
      data=await observe(view)
    }
    const stableText=initial.text===before.text
    const stableControls=JSON.stringify(initial.controls)===JSON.stringify(before.controls)
    inspection={clicked:button?safe(button.name,100):'',changed:!!button&&(
      (stableText&&before.text!==data.text)||
      (stableControls&&JSON.stringify(before.controls)!==JSON.stringify(data.controls)) )}
  }
  const {width,height}=view.spec
  const shot=await view.page.screenshot({type:'jpeg',quality:78,timeout:1800})
  requireThat(shot.length<=2*1024*1024,'image_too_large')
  const {title,text,controls,textEntry,blank,styleLoaded,scriptLoaded,scriptAssets,styleAssets,layout}=data
  return {width,height,title,text,controls,textEntry,blank,styleLoaded,scriptLoaded,scriptAssets,styleAssets,layout,errors:[...view.errors],inspection,
    image:'data:image/jpeg;base64,'+shot.toString('base64')}
}

async function perform(r) {
  if (r.op==='open'||r.op==='open_service') {
    if (live) await live.context.close()
    live=null
    if (!browser?.isConnected()) browser=await launch()
    live=await load(r)
  } else if (r.op==='exercise') {
    return exercise(live,r.steps)
  } else if (r.op==='inspect') {
    // A new browser context would still share the private backend. An
    // inspection there must be observational, including avoiding a reload.
    if(live.spec.port)return {...await frame(live,false),inspection:{clicked:'',changed:false}}
    const copy=await load(live.spec)
    try {return await frame(copy,true)} finally {await copy.context.close()}
  } else if (r.op!=='snapshot') {
    const {mouse,keyboard}=live.page
    if (r.op==='click') await mouse.click(r.x,r.y)
    if (r.op==='text') await keyboard.insertText(r.text)
    if (r.op==='key') await keyboard.press(r.key)
    if (r.op==='scroll') await mouse.wheel(r.dx,r.dy)
    await wait(r.op==='scroll'?100:45)
  }
  return frame(live,false)
}

async function reset() {
  const old=browser
  browser=null
  live=null
  if (old) await old.close().catch(()=>{})
}

async function respond(line) {
  let id='', timer, reply, close=false
  try {
    requireThat(line!==null,'request_too_large')
    let r
    try {r=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(line))}
    catch {throw new Refusal('invalid_json')}
    requireThat(object(r))
    if (validId(r.id)) id=r.id
    validate(r)
    close=r.op==='close'
    const timeout=new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(new Refusal('preview_timeout')),r.op==='exercise'?255000:r.op.startsWith('open')?15000:r.op==='inspect'?12000:7000)
    })
    const result=await Promise.race([close?reset():perform(r),timeout])
    reply={id,ok:true,...result}
  } catch (e) {
    if (timer) await reset()
    reply={id,ok:false,error:e instanceof Refusal?e.message:
      e?.name==='TimeoutError'?'preview_timeout':'preview_failed'}
  } finally {clearTimeout(timer)}
  if (!process.stdout.write(JSON.stringify(reply)+'\n')) await once(process.stdout,'drain')
  return close
}

async function main() {
  let parts=[], size=0
  for await (const chunk of process.stdin) {
    let start=0
    while (start<chunk.length) {
      const end=chunk.indexOf(10,start)
      const part=chunk.subarray(start,end===-1?chunk.length:end)
      size+=part.length
      if (size<=2500000) parts.push(part)
      if (end===-1) break
      if (await respond(size<=2500000?Buffer.concat(parts):null)) return
      start=end+1
      parts=[]
      size=0
    }
  }
  if (size) await respond(size<=2500000?Buffer.concat(parts):null)
}

main().catch(()=>{process.exitCode=1}).finally(reset)
