'use strict'

// Fixed entry point. The caller supplies JSON data on a one-shot pipe; no
// expressions, commands, generated source, expected answers or test runner.
;(async () => {
  const {readFileSync,writeSync}=require('node:fs')
  const {pathToFileURL}=require('node:url')
  const {isProxy,isPromise}=require('node:util').types
  const {path,exportName,args,nonce}=JSON.parse(readFileSync(0,'utf8'))
  const exit=process.exit.bind(process)
  const {getOwnPropertyDescriptor:descriptor,getPrototypeOf:proto,hasOwn:own}=Object
  const {ownKeys,apply}=Reflect
  const {isArray}=Array
  const {stringify}=JSON
  const {isFinite}=Number
  const prototype=Object.prototype, arrayPrototype=Array.prototype
  const byteLength=Buffer.byteLength
  const set=setTimeout, clear=clearTimeout
  const Pending=Promise, race=Promise.race.bind(Promise)

  function finish(payload) {
    // Unrelated console output is never a result. The parent accepts exactly
    // one frame matching its private per-invocation challenge.
    writeSync(1,'\n'+nonce+':'+payload+'\n')
    exit(0)
  }
  function member(obj,name) {
    if (obj==null || isProxy(obj)) return
    const d=descriptor(obj,name)
    return d && own(d,'value') ? d.value : undefined
  }

  // Serialize only literal, dense JSON values. Never execute a user toJSON
  // hook, invoke a getter, drop a property or silently coerce a result to null.
  function encode(value) {
    let count=0
    const literal=text=>{
      if (byteLength(text)>1024) throw 0
      return stringify(text)
    }
    function visit(v,depth) {
      if (++count>256 || depth>8) throw 0
      if (typeof v==='string') return literal(v)
      if (v===null || typeof v==='boolean') return stringify(v)
      if (typeof v==='number' && isFinite(v) && v>=-9007199254740991 && v<=9007199254740991) return stringify(v)
      if (typeof v!=='object' || isProxy(v)) throw 0
      const array=isArray(v)
      if (array ? proto(v)!==arrayPrototype : proto(v)!==prototype && proto(v)!==null) throw 0
      const keys=ownKeys(v)
      const n=array?v.length:keys.length
      if (n>64 || (array && keys.length!==n+1)) throw 0
      let s=array?'[':'{'
      for (let i=0;i<n;i++) {
        const k=array?''+i:keys[i]
        const d=descriptor(v,k)
        if (typeof k!=='string' || !d?.enumerable || !own(d,'value')) throw 0
        if (i) s+=','
        if (!array) s+=literal(k)+':'
        s+=visit(d.value,depth+1)
        if (s.length>4096) throw 0
      }
      return s+(array?']':'}')
    }
    const text=visit(value,0)
    if (byteLength(text)>4096) throw 0
    return text
  }

  let fn
  try {
    const module=await import(pathToFileURL(path).href)
    fn=member(module,exportName)
    if (typeof fn!=='function') fn=member(member(module,'default'),exportName)
  } catch { return finish('{"error":"probe_import"}') }
  if (typeof fn!=='function') return finish('{"error":"probe_export"}')

  let payload='['
  for (let i=0;i<args.length;i++) {
    if (i) payload+=','
    let actual, timer
    try {
      actual=apply(fn,undefined,args[i])
      if (isPromise(actual)) {
        const expired={}
        const timeout=new Pending(resolve=>{timer=set(resolve,1300,expired)})
        actual=await race([actual,timeout])
        if (actual===expired) return finish('{"error":"probe_timeout"}')
      }
    } catch { payload+='{"error":"probe_call"}'; continue }
    finally { if (timer) clear(timer) }
    try { payload+='{"actual":'+encode(actual)+'}' }
    catch { payload+='{"error":"probe_value"}' }
  }
  finish(payload+']')
})().catch(()=>process.exit(1))
