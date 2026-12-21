import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {test} from 'node:test'
import {build} from 'vite'
import {parseFragment} from 'parse5'

// Generate inert geometry only. No app, native bridge, model, browser or
// network is involved, even when exercising the full request/retry path.
const bundle=await build({configFile:false,logLevel:'error',build:{write:false,minify:false,
  rollupOptions:{input:'src/chat/illustration.ts',preserveEntrySignatures:'strict',output:{format:'es'}}}})
const {parseIllustration,illustrationSvg,illustrationSize,illustrationSchema,createIllustration}=
  await import('data:text/javascript;base64,'+Buffer.from(bundle.output[0].code+'\n//# sourceURL=illustration.test-bundle.mjs').toString('base64'))
const mark=(shape,data,color='#254E3D')=>({shape,color,opacity:92,data})
const scene=()=>({title:'Field & Light',description:'Layered geometric color study.',aspect:'landscape',finish:'paper',
  background:'#FCDB80',horizon:'#F5B87B',layers:[
    mark('ellipse',[400,400,140,90,25]),mark('rect',[100,250,190,160,20]),
    mark('polygon',[350,155,680,390,340,560]),mark('curve',[20,390,120,200,360,260,400,340]),
    mark('line',[4,50,600,880,770]),mark('stroke',[3,850,720,320,400,75,670]),
    mark('brush',[40,75,700,290,240]),mark('glow',[750,400,210,210],'#FD882B'),
    mark('spray',[400,400,220,120,60,3]),mark('rays',[865,400,90,150,12,3]),
    mark('star',[800,230,80,32,6,15])],
  labels:[{text:'אור & צל',x:550,y:620,size:48,color:'#081023'}]})
const decode=s=>parseIllustration(JSON.stringify(s))
const signal=()=>new AbortController().signal

test('the local decoder grammar matches the rendering contract',()=>{
  const source='import json,runpy;print(json.dumps(runpy.run_path("../../adapters/assistant.py")["ILLUSTRATION"]))'
  const schema=JSON.parse(execFileSync('python3',['-I','-B','-c',source],{encoding:'utf8'}))
  assert.deepEqual(schema,illustrationSchema)
})

test('each finish emits only finite, deterministic, inert graphics with local paint references',()=>{
  const allowed=new Set(['svg','title','desc','defs','linearGradient','stop','radialGradient','pattern','g','path','circle','ellipse','rect','text'])
  for(const finish of illustrationSchema.properties.finish.enum){
    const s=decode({...scene(),finish})
    const xml=illustrationSvg(s)
    assert.equal(xml,illustrationSvg(JSON.parse(JSON.stringify(s))))
    assert.doesNotMatch(xml,/NaN|Infinity|undefined|<script|<image|<foreignObject|href=|data:|style=/)
    assert.match(xml,/אור &amp; צל/)
    assert.match(xml,/direction="rtl"/)
    assert.match(xml,/Field &amp; Light/)
    assert.ok(xml.length<512*1024)
    const ids=new Set(),references=[]
    function visit(node){
      if(node.tagName)assert.ok(allowed.has(node.tagName),node.tagName)
      for(const {name,value} of node.attrs??[]){
        assert.doesNotMatch(name,/^on|href|style/i)
        if(name==='id'){assert.ok(!ids.has(value));ids.add(value)}
        if(value.includes('url(')){
          const match=/^url\(#([a-z]+\d*)\)$/.exec(value)
          assert.ok(match)
          references.push(match[1])
        }
      }
      for(const child of node.childNodes??[])visit(child)
    }
    visit(parseFragment(xml))
    assert.ok(references.length>0&&references.every(id=>ids.has(id)))
  }
})
test('export dimensions stay within the fixed local PNG contract',()=>{
  for(const [aspect,width,height] of [['square',2000,2000],['portrait',1600,2000],['landscape',2400,1600],['wide',2800,1600]]){
    const size=illustrationSize(aspect)
    assert.deepEqual([size.width*2,size.height*2],[width,height])
    assert.ok(illustrationSvg({...scene(),aspect}).includes('viewBox="0 0 '+size.width+' '+size.height+'"'))
  }
})
test('replay revalidates every field including geometry and rejects code, links, invalid colors and excessive work',()=>{
  for(const change of [
    s=>s.svg='<svg/>',s=>s.title='<script>alert(1)</script>',s=>s.description='https://blocked.invalid/',
    s=>s.background='url(#bad)',s=>s.horizon='#000" onload="bad',s=>s.aspect='constructor',
    s=>s.layers[0].shape='image',s=>s.layers[0].opacity=0,s=>s.layers[0].data[0]=Infinity,
    s=>s.layers[0].data[2]=-50,s=>s.layers[4].data=[400,0,0,5,6],
    s=>s.layers[2].data=[0,3,4,7,8],s=>s.layers[0].data=Array(73).fill(100),
    s=>s.layers[0].style='fill:red',s=>s.layers[0].color='url(https://blocked.invalid/)',
    s=>s.labels[0].text='</text><script/>',s=>s.labels[0].x=1401,s=>s.labels[0].size=500,
    s=>s.labels[0].text='a\u202eb',s=>s.labels[0].color='#1234',s=>s.labels[0].text='api_key="1234567890"',
    s=>s.layers=Array(97).fill(s.layers[0]),
    s=>s.layers=Array(8).fill(mark('spray',[60,70,50,50,128,4])),
    s=>{s.labels=[];s.layers=Array(3).fill(mark('ellipse',[-500,-500,50,50]))}
  ]){
    const s=scene()
    change(s)
    assert.throws(()=>decode(s),/illustration_invalid/,String(change))
    assert.throws(()=>illustrationSvg(s),/illustration_invalid/,String(change))
  }
  assert.throws(()=>parseIllustration('{"__proto__":{}}'),/illustration_invalid/)
  assert.throws(()=>parseIllustration('X'.repeat(65537)),/illustration_invalid/)
})
test('unsafe captions and labels are refused, including saved content, without a retry',async()=>{
  for(const update of [
    s=>s.title='NSFW content',s=>s.description='Explicit adult material',s=>s.labels[0].text='עירום',
    s=>s.description='ＰＯＲＮ',s=>s.title='Sexualized depiction'
  ]){
    const s=scene()
    update(s)
    let count=0
    await assert.rejects(createIllustration('Draw shapes',async()=>{count++;return JSON.stringify(s)},signal()),/illustration_unsafe/)
    assert.equal(count,1)
    assert.throws(()=>illustrationSvg(s),/illustration_unsafe/)
  }
})
test('generation is request-specific and only a supplied prior scene is sent for revisions',async()=>{
  const revision={...scene(),title:'Golden geometry',horizon:'#EE7733'}
  const prompts=[]
  const call=async(purpose,turns)=>{
    assert.equal(purpose,'illustration')
    assert.deepEqual(turns.map(t=>t.role),['system','user'])
    prompts.push(turns[1].content)
    return JSON.stringify(revision)
  }
  const first=await createIllustration('A geometric study in amber',call,signal())
  assert.deepEqual(first,revision)
  assert.ok(prompts[0].includes('A geometric study in amber'))
  assert.ok(!prompts[0].includes(scene().description))
  assert.deepEqual(await createIllustration('Make the horizon orange',call,signal(),scene()),revision)
  assert.ok(prompts[1].includes(scene().horizon))
})
test('bounded retry supplies geometry guidance without copying malformed model output',async()=>{
  const bad=scene()
  bad.layers[0].data=[10,20,0,0]
  bad.description='never replay this'
  const prompts=[]
  const ok=await createIllustration('איור גאומטרי',async(_,turns)=>{
    prompts.push(turns.at(-1).content)
    return JSON.stringify(prompts.length===1?bad:scene())
  },signal())
  assert.deepEqual(ok,scene())
  assert.match(prompts[1],/Layer 1 needs ellipse/)
  assert.doesNotMatch(prompts[1],/never replay this/)
  let attempts=0
  await assert.rejects(createIllustration('Abstract',async()=>{attempts++;return 'invalid'},signal()),/illustration_invalid/)
  assert.equal(attempts,2)
})
test('cancellation, excessive input and runtime errors never trigger additional calls',async()=>{
  const c=new AbortController()
  let calls=0
  const draw=async()=>{calls++;c.abort();return JSON.stringify(scene())}
  await assert.rejects(createIllustration('Draw',draw,c.signal),{name:'AbortError'})
  await assert.rejects(createIllustration('Draw',draw,c.signal),{name:'AbortError'})
  await assert.rejects(createIllustration('a'.repeat(5121),draw,signal()),/context_limit/)
  await assert.rejects(createIllustration('Draw',async()=>{calls++;throw Error('permission_denied')},signal()),/permission_denied/)
  assert.equal(calls,2)
})

// Sample the actual painter's order independently on a synthetic triangular
// motif. A translucent foreground, rounded edge or partial overlap can be
// intentional. A completely covered, opaque motif paints no visible pixels.
const triangle={...mark('polygon',[350,250,850,250,600,550],'#FA6437'),opacity:100}
const panel={...mark('rect',[200,150,800,520],'#A3B898'),opacity:100}
const study=(layers=[triangle,panel])=>({...scene(),finish:'flat',labels:[],
  layers:[mark('ellipse',[90,90,44,44]),...layers]})
function visibleTriangle(svg){
  // Read positions from the exported geometry, independently of the
  // renderer and its visibility sampler. Only the flat, solid shapes in
  // this fixture participate in the coverage measurement.
  const pixels=new Uint8Array(1200*800)
  function visit(node,parentFill){
    const attr=Object.fromEntries((node.attrs??[]).map(({name,value})=>[name,value]))
    const fill=attr.fill??parentFill
    if(node.tagName==='rect'&&fill==='#A3B898'){
      const [x,y,width,height]=[attr.x,attr.y,attr.width,attr.height].map(Number)
      for(let row=y;row<y+height;row++)pixels.fill(0,row*1200+x,row*1200+x+width)
    }else if(node.tagName==='path'&&fill==='#FA6437'){
      assert.match(attr.d,/^M[\d ]+L[\d ]+L[\d ]+Z$/)
      const [a,b,c]=attr.d.slice(1,-1).split('L').map(pair=>pair.split(' ').map(Number))
      const edge=(p,q,x,y)=>(q[0]-p[0])*(y-p[1])-(q[1]-p[1])*(x-p[0])
      for(let y=.5;y<800;y++)for(let x=.5;x<1200;x++){
        if(edge(a,b,x,y)>=0&&edge(b,c,x,y)>=0&&edge(c,a,x,y)>=0)pixels[Math.floor(y)*1200+Math.floor(x)]=1
      }
    }
    for(const child of node.childNodes??[])visit(child,fill)
  }
  visit(parseFragment(svg))
  return pixels.reduce((sum,painted)=>sum+painted,0)
}
test('a covered subject gets one composition correction and preserves the original drawing on replay',async()=>{
  const before=study(),revised=study([panel,triangle]),original=illustrationSvg(before)
  const prompts=[]
  const result=await createIllustration('An orange motif on a sage panel',async(_,turns)=>{
    prompts.push(turns.at(-1).content)
    return JSON.stringify(prompts.length===1?before:revised)
  },signal())
  assert.equal(prompts.length,2)
  assert.match(prompts[1],/Layer 2 .*completely hidden/)
  assert.equal(visibleTriangle(original),0)
  assert.ok(visibleTriangle(illustrationSvg(result))>74000)
  assert.equal(illustrationSvg(before),original)
})
test('partial, translucent and rounded occluders do not spend a retry',async()=>{
  for(const foreground of [{...panel,opacity:80},{...panel,data:[250,200,700,420,180]},
    {...panel,data:[200,150,400,520]}]){
    let count=0
    await createIllustration('Geometric study',async()=>{count++;return JSON.stringify(study([triangle,foreground]))},signal())
    assert.equal(count,1)
  }
})
test('a failed optional correction can keep valid art but cannot suppress a safety refusal',async()=>{
  let count=0
  const kept=await createIllustration('Abstract pattern',async()=>++count===1?JSON.stringify(study()):'invalid',signal())
  assert.equal(count,2)
  assert.deepEqual(kept,study())
  count=0
  await assert.rejects(createIllustration('Abstract pattern',async()=>JSON.stringify(++count===1?
    study():{...study(),title:'Explicit adult material'}),signal()),/illustration_unsafe/)
})
