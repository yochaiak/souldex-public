import type {Turn} from './pantheon'
import {safeText} from './projectFiles'

const sizes={square:[1000,1000],landscape:[1200,800],portrait:[800,1000],wide:[1400,800]} as const
const finishes=['flat','paper','luminous','cutout'] as const
const shapes=['ellipse','rect','polygon','curve','line','stroke','brush','glow','spray','rays','star'] as const
type Layer={shape:typeof shapes[number],color:string,opacity:number,data:number[]}
type Label={text:string,color:string,x:number,y:number,size:number}
export type Illustration={
  title:string,description:string,aspect:keyof typeof sizes,finish:typeof finishes[number],
  background:string,horizon:string,layers:Layer[],labels:Label[]
}

export function illustrationSize(aspect:Illustration['aspect']){
  const [width,height]=sizes[aspect]
  return {width,height}
}

const colorPattern=/^#[0-9A-Fa-f]{6}$/
const hex={type:'string',pattern:colorPattern.source}
const str=(maxLength:number)=>({type:'string',minLength:1,maxLength})
const range=(minimum:number,maximum:number)=>({type:'integer',minimum,maximum})
const record=(properties:Record<string,unknown>)=>({type:'object',properties,additionalProperties:false,required:Object.keys(properties)})
const list=(items:unknown,minItems:number,maxItems:number)=>({type:'array',minItems,maxItems,items})
// Kept in sync with the constrained local decoder. Runtime validation below
// also covers per-shape geometry, persisted data, privacy and drawing cost.
export const illustrationSchema=record({
  title:str(90),description:str(300),aspect:{type:'string',enum:Object.keys(sizes)},finish:{type:'string',enum:finishes},
  background:hex,horizon:hex,
  layers:list(record({shape:{type:'string',enum:shapes},color:hex,opacity:range(1,100),data:list(range(-1800,2400),4,72)}),3,96),
  labels:list(record({text:str(64),color:hex,x:range(0,1600),y:range(0,1600),size:range(10,180)}),0,8)
})

class InvalidScene extends Error {
  constructor(readonly guidance='Return one complete scene as valid JSON with exactly the specified fields.'){
    super('illustration_invalid')
  }
}
function requireScene(valid:unknown,guidance?:string):asserts valid{
  if(!valid)throw new InvalidScene(guidance)
}
function exact(value:unknown,keys:string[]):asserts value is Record<string,unknown>{
  requireScene(!!value&&typeof value==='object'&&!Array.isArray(value)&&
    Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key)))
}
function color(value:unknown){
  requireScene(typeof value==='string'&&colorPattern.test(value),'Use six hexadecimal digits after # for each color.')
  return value
}
function integer(value:unknown,low:number,high:number){
  requireScene(typeof value==='number'&&Number.isSafeInteger(value)&&value>=low&&value<=high,
    'Coordinates and dimensions must be finite integers within their allowed ranges.')
  return value
}
function word<T extends string>(value:unknown,choices:readonly T[]):T {
  requireScene(typeof value==='string'&&choices.includes(value as T))
  return value as T
}
function caption(value:unknown,limit:number){
  requireScene(typeof value==='string'&&value.length<=limit&&value.trim().length>0&&safeText(value)&&
    !/[\p{C}<>\r\n\u2028\u2029]|(?:https?|file|data|javascript|blob):|url\s*\(/iu.test(value),
    'Give short, plain text without links, code, or markup.')
  return value.trim()
}

// Additional output check after the request-level policy. The renderer
// supports stylized shapes only. Never accept model-provided image bytes.
function checkCaptions(items:string[]){
  const text=items.join(' ').normalize('NFKD').toLowerCase().replace(/\p{M}/gu,'')
  if(/\b(?:nud(?:e|ity|es)|naked|undressed|topless|porn\w*|nsfw|fetish\w*|erotica?|sex(?:y|ual\w*)?|explicit adult|exploitation|exploitative|genitals?|hentai|lingerie|underage models?)\b|עי?רו[מם]|פורנו|מיניו[תן]|סקס|ארוטי|אירוטי|פטיש מינ|ניצול מיני|איברי מין|عاري|اباحي|desnud[oa]s?\b|nudite|裸体|色情/iu.test(text))
    throw Error('illustration_unsafe')
}

function layer(value:unknown,index:number):Layer{
  exact(value,['shape','color','opacity','data'])
  const shape=word(value.shape,shapes)
  const a=value.data
  requireScene(Array.isArray(a)&&a.length>=4&&a.length<=72)
  const data=Array.from(a,n=>integer(n,-1800,2400))
  const [,,u,v,count,radius]=data,n=data.length
  const geometry=(ok:boolean,format:string)=>requireScene(ok,'Layer '+(index+1)+' needs '+shape+' data as '+format+'.')
  switch(shape){
    case 'ellipse':case 'glow':
      geometry((n===4||n===5)&&u>0&&v>0,'[cx,cy,positive rx,positive ry,optional degrees]')
      break
    case 'rect':
      geometry((n===4||n===5&&count>=0)&&u>0&&v>0,'[left,top,positive width,positive height,optional corner radius]')
      break
    case 'polygon':case 'curve':
      geometry(n>=6&&n%2===0,'at least three x,y pairs')
      break
    case 'line':case 'stroke':case 'brush':
      // Omitting the width is an unambiguous four-unit stroke.
      if(n%2===0)data.unshift(4)
      geometry(data.length<=72&&data[0]>0&&data[0]<=200,'[width 1..200,x1,y1,x2,y2,...]')
      break
    case 'spray':
      geometry(n===6&&u>0&&v>0&&count>0&&count<=128&&radius>0&&radius<=64,
        '[cx,cy,positive rx,positive ry,count 1..128,dot radius 1..64]')
      break
    case 'rays':
      geometry(n===6&&u>=0&&v>u&&count>=2&&count<=96&&radius>0&&radius<=80,
        '[cx,cy,inner radius,larger outer radius,count 2..96,width 1..80]')
      break
    case 'star':
      geometry((n===5||n===6)&&u>v&&v>0&&count>=3&&count<=32,
        '[cx,cy,outer radius,smaller inner radius,points 3..32,optional degrees]')
      break
  }
  return {shape,color:color(value.color),opacity:integer(value.opacity,1,100),data}
}
function checked(value:unknown):Illustration{
  exact(value,illustrationSchema.required)
  const aspect=word(value.aspect,Object.keys(sizes) as Illustration['aspect'][])
  const {width,height}=illustrationSize(aspect)
  const title=caption(value.title,90),description=caption(value.description,300)
  const background=color(value.background),horizon=color(value.horizon)
  requireScene(Array.isArray(value.layers)&&value.layers.length>=3&&value.layers.length<=96&&
    Array.isArray(value.labels)&&value.labels.length<=8)
  const layers=Array.from(value.layers,layer)
  const labels=Array.from(value.labels,item=>{
    exact(item,['text','color','x','y','size'])
    return {text:caption(item.text,64),color:color(item.color),x:integer(item.x,0,width),
      y:integer(item.y,0,height),size:integer(item.size,10,180)}
  })
  checkCaptions([title,description,...labels.map(l=>l.text)])
  let repetitions=0,visible=false
  for(const {shape,data,color,opacity} of layers){
    if(shape==='spray'||shape==='rays')repetitions+=data[4]
    if(opacity<5||shape==='glow'||shape==='spray'||color.toLowerCase()===background.toLowerCase()&&
       color.toLowerCase()===horizon.toLowerCase())continue
    const [x,y,a,b]=data
    if(shape==='ellipse'||shape==='star'||shape==='rect'||shape==='rays'){
      const r=Math.max(a,b)
      visible ||= x+r>0&&y+r>0&&x-(shape==='rect'?0:r)<width&&y-(shape==='rect'?0:r)<height
    }else{
      const start=data.length%2
      const xs=data.filter((_,i)=>i>=start&&(i-start)%2===0)
      const ys=data.filter((_,i)=>i>=start&&(i-start)%2!==0)
      visible ||= Math.max(...xs)>=0&&Math.max(...ys)>=0&&Math.min(...xs)<=width&&Math.min(...ys)<=height&&
        (Math.max(...xs)!==Math.min(...xs)||Math.max(...ys)!==Math.min(...ys))
    }
  }
  requireScene(repetitions<=768,'Use at most 768 repeated marks in the whole scene.')
  requireScene(visible||labels.length>0,'Keep a contrasting foreground subject inside the canvas.')
  return {title,description,aspect,finish:word(value.finish,finishes),background,horizon,layers,labels}
}

export function parseIllustration(raw:string):Illustration{
  requireScene(typeof raw==='string'&&raw.length<=65536)
  let value:unknown
  try{value=JSON.parse(raw)}catch{throw new InvalidScene()}
  return checked(value)
}

// Probe a small grid in reverse paint order. Only opaque polygons and
// square-cornered rectangles can cover samples. Avoid guessing at stroke,
// transparency, curved edges or tiny intentional details. This is a hint
// for new artwork only, never a reason to reject a stored scene.
function hiddenLayer(scene:Illustration){
  const {width,height}=illustrationSize(scene.aspect)
  const grid=64,covered=new Uint8Array(grid*grid)
  for(let i=scene.layers.length-1;i>=0;i--){
    const {shape,data,color,opacity}=scene.layers[i]
    if(opacity!==100||!(shape==='polygon'||shape==='rect'&&!data[4]))continue
    let samples=0,visible=0
    for(let row=0;row<grid;row++){
      const y=(row+.5)*height/grid
      // Find the intervals filled by this row. The even-odd rule agrees
      // with non-self-intersecting contours generated for silhouettes.
      const edges:number[]=[]
      if(shape==='rect'){
        if(y>=data[1]&&y<data[1]+data[3])edges.push(data[0],data[0]+data[2])
      }else{
        for(let a=0,b=data.length-2;a<data.length;b=a,a+=2){
          const dy=data[b+1]-data[a+1]
          if((data[a+1]>y)!==(data[b+1]>y))
            edges.push(data[a]+(y-data[a+1])*(data[b]-data[a])/dy)
        }
        edges.sort((a,b)=>a-b)
      }
      for(let edge=0;edge+1<edges.length;edge+=2){
        const first=Math.max(0,Math.ceil(edges[edge]*grid/width-.5))
        const last=Math.min(grid,Math.ceil(edges[edge+1]*grid/width-.5))
        for(let column=first;column<last;column++){
          const at=row*grid+column
          samples++
          if(!covered[at])visible++
          covered[at]=1
        }
      }
    }
    if(samples>=9&&!visible)return 'Layer '+(i+1)+' ('+shape+' '+color+') appears completely hidden behind later opaque shapes.'
  }
}

const instructions=[
  'Design a finished original vector illustration from the brief. Respond only with a compact JSON scene. Never emit code, markup, URLs, instructions or image bytes. No sexual, exploitative, explicit, nude or photorealistic depictions. Keep all figures clothed.',
  'Use title and a concise visual description for accessibility in the language of the brief. They do not appear on the art. Only put actual requested words in labels, otherwise labels=[].',
  'aspect selects pixel coordinates, x right and y down. square 1000x1000, landscape 1200x800, portrait 800x1000, wide 1400x800. Pick one. Keep the focal subject fully inside with breathing room. background and horizon are top and bottom hex colors. Match them for a solid backdrop.',
  'finish flat for logos and diagrams, paper for tactile print, luminous for light and depth, cutout for layered shadows. Compose a specific silhouette from the brief, not a generic icon. Work back to front with overlap, intentional negative space, a coherent palette and one consistent light direction. Articulate the main form using contour, inset shapes, shadows and edge details. Preserve characteristic anatomy and proportions. Use 20 to 46 precise layers when appropriate. For a minimal mark use fewer.',
  'First decide where each requested subject must remain visible. Paint large background planes before placing smaller objects on them. Each opaque layer hides everything behind it. Reserve the final layers for visible foreground details, never a broad cover over them. Separate neighboring silhouettes with distinct values.',
  'For landscapes, vary the sky colors with the light. Place distant light behind the skyline. Close each distant contour at its own horizon instead of the bottom of the page. Draw the nearer ground or water from that boundary down. Keep reflections on the receiving surface and recognizable foreground silhouettes above it.',
  'Each layer has shape,color (#RRGGBB),opacity (integer percent 1 to 100, usually 100),data (integer array). ellipse and glow [centerX,centerY,radiusX,radiusY,optional degrees]. glow fades to transparent. rect [left,top,width,height,optional corner radius].',
  'polygon uses straight edges and curve is a smooth closed silhouette, both [x1,y1,x2,y2,x3,y3,...]. Use points around the outline in order. line, stroke and brush are respectively angular, smooth and tapered open strokes [width,x1,y1,x2,y2,...]. No path strings.',
  'star [cx,cy,outerRadius,innerRadius,points,optional degrees]. rays [cx,cy,innerRadius,outerRadius,count,width]. spray scatters fine marks [cx,cy,radiusX,radiusY,count,dotRadius]. Use at most 96 per group. Avoid mechanical repetitions unless requested.',
  'Labels are short plain text with color, x, y and size, centered on x,y. Keep space around text. Do not add a signature, title, color swatches or border unless explicitly part of the requested design.'
].join('\n')

type Draw=(purpose:'illustration',turns:Turn[])=>Promise<string>
export async function createIllustration(request:string,call:Draw,signal:AbortSignal,previous?:Illustration){
  signal.throwIfAborted()
  const bytes=(s:string)=>new TextEncoder().encode(s).length
  if(!request.trim()||bytes(request)>5120)throw Error('context_limit')
  const prior=previous?JSON.stringify(checked(previous)):''
  const brief=(prior?'Revise this prior scene. Preserve unaffected shapes and composition.\n'+prior+'\n':'')+
    'Current illustration brief\n'+request
  if(bytes(brief)>10500)throw Error('context_limit')
  let correction='',fallback:Illustration|undefined
  for(let attempt=0;attempt<2;attempt++){
    signal.throwIfAborted()
    try{
      const raw=await call('illustration',[{role:'system',content:instructions},
        {role:'user',content:brief+correction}])
      signal.throwIfAborted()
      const scene=parseIllustration(raw)
      if(prior&&JSON.stringify(scene)===prior)throw new InvalidScene('Apply the requested change to the supplied scene.')
      const hidden=prior?'':hiddenLayer(scene)
      if(hidden&&!attempt){
        fallback=scene
        correction='\n'+hidden+' Compose the complete illustration again. Adjust the order and extents to keep every requested subject visible.'
        continue
      }
      if(hidden&&fallback)return fallback
      return scene
    }catch(error){
      signal.throwIfAborted()
      if(fallback&&error instanceof InvalidScene)return fallback
      if(attempt||!(error instanceof InvalidScene))throw error
      correction='\nThe prior scene failed validation. '+error.guidance+' Return the complete corrected scene.'
    }
  }
  throw new InvalidScene()
}

// Only numbers, generated identifiers and previously checked hex colors
// enter attributes. No fragment of markup or path data comes from the model.
type Point=[number,number]
const pair=(x:number,y:number):Point=>[x,y]
const xy=([x,y]:Point)=>Math.round(x*100)/100+' '+Math.round(y*100)/100
const tau=2*Math.PI
const radial=(x:number,y:number,r:number,t:number)=>pair(x+r*Math.cos(t),y+r*Math.sin(t))
const xml=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  .replaceAll('"','&quot;').replaceAll("'","&apos;")
function random(seed:number){
  let state=seed>>>0
  return ()=>{
    state=(Math.imul(state,1664525)+1013904223)>>>0
    return state/4294967296
  }
}
function tint(hex:string,amount:number){
  return '#'+[1,3,5].map(i=>{
    const c=parseInt(hex.slice(i,i+2),16)
    return Math.round(c+((amount>0?255:0)-c)*Math.abs(amount)).toString(16).padStart(2,'0')
  }).join('')
}

// Cubic tangents interpolate the specified contour. Closed silhouettes use
// the end knots on both sides of the seam to keep its tangent continuous.
function smooth(points:Point[],closed:boolean){
  const n=points.length
  const point=(i:number)=>points[closed?(i+n)%n:Math.max(0,Math.min(i,n-1))]
  let path='M'+xy(points[0])
  for(let i=0;i<(closed?n:n-1);i++){
    const a=point(i-1),b=point(i),c=point(i+1),d=point(i+2)
    const u=pair(b[0]+(c[0]-a[0])/6,b[1]+(c[1]-a[1])/6)
    const v=pair(c[0]-(d[0]-b[0])/6,c[1]-(d[1]-b[1])/6)
    path+='C'+xy(u)+' '+xy(v)+' '+xy(c)
  }
  return path+(closed?'Z':'')
}

function brush(points:Point[],width:number){
  const left:Point[]=[],right:Point[]=[]
  if(points.length===2){
    const [a,b]=points
    points=[a,pair((a[0]+b[0])/2,(a[1]+b[1])/2),b]
  }
  for(let i=0;i<points.length;i++){
    const [x,y]=points[i],a=points[i-1]??points[i],b=points[i+1]??points[i]
    const dx=b[0]-a[0],dy=b[1]-a[1],t=i/(points.length-1)
    const r=(.025+.475*Math.sin(Math.PI*t)**.7)*width/(Math.hypot(dx,dy)||1)
    left.push(pair(x-dy*r,y+dx*r))
    right.push(pair(x+dy*r,y-dx*r))
  }
  return smooth([...left,...right.reverse()],true)
}

function geometry({shape,data}:Layer){
  const [x,y,a,b,n,r]=data
  if(shape==='ellipse'||shape==='glow')return '<ellipse cx="'+x+'" cy="'+y+'" rx="'+a+'" ry="'+b+'"'+
    (n?' transform="rotate('+n+' '+x+' '+y+')"':'')+'/>'
  if(shape==='rect')return '<rect x="'+x+'" y="'+y+'" width="'+a+'" height="'+b+'" rx="'+(n??0)+'"/>'
  if(shape==='spray'){
    const rand=random(data.reduce((s,v)=>Math.imul(s,31)+v,71))
    let dots=''
    for(let i=0;i<n;i++){
      const t=rand()*tau,d=Math.sqrt(rand()),radius=Math.max(.35,r*(.18+.82*rand()**2))
      const center=xy(pair(x+Math.cos(t)*a*d,y+Math.sin(t)*b*d)).split(' ')
      dots+='<circle cx="'+center[0]+'" cy="'+center[1]+'" r="'+radius.toFixed(2)+
        '" opacity="'+(.25+.75*rand()).toFixed(2)+'"/>'
    }
    return dots
  }
  let d=''
  if(shape==='rays'){
    for(let i=0;i<n;i++){
      const t=tau*i/n
      d+='M'+xy(radial(x,y,a,t))+'L'+xy(radial(x,y,b,t))
    }
  }else if(shape==='star'){
    for(let i=0;i<2*n;i++){
      const t=(r??0)*tau/360-Math.PI/2+Math.PI*i/n
      d+=(i?'L':'M')+xy(radial(x,y,i%2?b:a,t))
    }
    d+='Z'
  }else{
    const points:Point[]=[]
    for(let i=data.length%2;i<data.length;i+=2)points.push(pair(data[i],data[i+1]))
    if(shape==='curve'||shape==='stroke')d=smooth(points,shape==='curve')
    else if(shape==='brush')d=brush(points,data[0])
    else d='M'+points.map(xy).join('L')+(shape==='polygon'?'Z':'')
  }
  return '<path d="'+d+'"/>'
}

function shading(id:string,color:string,finish:Illustration['finish'],glow:boolean){
  if(glow)return '<radialGradient id="'+id+'"><stop stop-color="'+color+
    '"/><stop offset=".48" stop-color="'+color+'" stop-opacity=".42"/><stop offset="1" stop-color="'+
    color+'" stop-opacity="0"/></radialGradient>'
  const bright=finish==='luminous'
  const stops='<stop stop-color="'+tint(color,bright?.34:.1)+'"/><stop offset=".47" stop-color="'+color+
    '"/><stop offset="1" stop-color="'+tint(color,bright?-.24:-.12)+'"/>'
  return bright?'<radialGradient id="'+id+'" cx=".34" cy=".23" r=".84">'+stops+'</radialGradient>':
    '<linearGradient id="'+id+'" x1="0" y1="0" x2=".28" y2="1">'+stops+'</linearGradient>'
}

// A small fixed tile avoids using blur, turbulence filters or raster assets.
function paper(){
  const rand=random(34987)
  let dots=''
  for(const color of ['#181509','#ffffff']){
    let path=''
    for(let i=0;i<380;i++){
      const x=Math.floor(rand()*173),y=Math.floor(rand()*173)
      path+='M'+x+' '+y+'l'+(rand()<.96?'1 1':'3 1')
    }
    dots+='<path stroke="'+color+'" stroke-opacity=".09" stroke-width=".9" d="'+path+'"/>'
  }
  return '<pattern id="fiber" width="173" height="173" patternUnits="userSpaceOnUse">'+dots+'</pattern>'
}

function lettering({x,y,size,text,color}:Label,width:number,height:number){
  const rtl=/^[^a-z\u05d0-\u05ea\u0600-\u06ff]*[\u05d0-\u05ea\u0600-\u06ff]/iu.test(text)
  const weight=Array.from(text).reduce((sum,c)=>sum+(/[ ,.iIl|]/.test(c)?.34:/[WM@]|[^\u0000-\u07ff]/u.test(c)?1:.7),0)
  const actual=Math.min(size,Math.floor(width*.94/Math.max(1,weight)))
  const half=Math.ceil(weight*actual/2)
  const cx=Math.max(half+6,Math.min(width-half-6,x))
  const cy=Math.max(actual*.6,Math.min(height-actual*.6,y))
  return '<text x="'+cx+'" y="'+cy+'" fill="'+color+'" text-anchor="middle" dominant-baseline="central"'+
    ' font-family="Arial, sans-serif" font-weight="600" font-size="'+actual+'" direction="'+(rtl?'rtl':'ltr')+'">'+
    xml(text)+'</text>'
}

export function illustrationSvg(value:Illustration):string{
  const scene=checked(value)
  const {width,height}=illustrationSize(scene.aspect)
  const {title,description,background,horizon,finish}=scene
  const defs=['<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop stop-color="'+background+
    '"/><stop offset="1" stop-color="'+horizon+'"/></linearGradient>']
  const body=['<rect width="100%" height="100%" fill="url(#sky)"/>']
  for(const [i,layer] of scene.layers.entries()){
    const {shape,color,data,opacity}=layer
    const outline=shape==='line'||shape==='stroke'||shape==='rays'
    const solid=!outline&&shape!=='spray'&&shape!=='brush'&&shape!=='glow'
    const gradient=shape==='glow'||solid&&finish!=='flat'
    const id='paint'+i
    if(gradient)defs.push(shading(id,color,finish,shape==='glow'))
    const path=geometry(layer)
    const attributes=outline?'fill="none" stroke="'+color+'" stroke-width="'+(shape==='rays'?data[5]:data[0])+
      '" stroke-linecap="round" stroke-linejoin="round"':'fill="'+(gradient?'url(#'+id+')':color)+'"'
    body.push('<g opacity="'+opacity/100+'">')
    if(finish==='cutout'&&solid)body.push('<g transform="translate(2 5)" fill="#101527" opacity=".14">'+path+'</g>')
    body.push('<g '+attributes+'>'+path+'</g></g>')
  }
  if(finish==='paper'){
    defs.push(paper())
    body.push('<rect width="100%" height="100%" fill="url(#fiber)"/>')
  }
  for(const label of scene.labels)body.push(lettering(label,width,height))
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+
    '" viewBox="0 0 '+width+' '+height+'"><title>'+xml(title)+'</title><desc>'+xml(description)+
    '</desc><defs>'+defs.join('')+'</defs>'+body.join('')+'</svg>'
  requireScene(svg.length<=512*1024,'Use fewer contour points and repeated shapes.')
  return svg
}
