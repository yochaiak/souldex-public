import type { Attachment } from './kinds'
import { terms } from './pantheon-source.js'

// Locations always refer to the unmodified extraction. Both indexes and the
// UTF-16 offset are zero based. Text never crosses a section boundary.
export type Passage = {file:number, section:number, start:number, text:string}

const maximum = 10
const encoder = new TextEncoder()
const fold = (s:string) => s.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
const generic = new Set(('document documents file files pdf docx xlsx pptx slide slides worksheet sheet sheets video videos frame frames clip transcript recording speech passages passage text tell explain please give show describe '+
  'summarize summarise summary compare differences between both attached attachment report page pages '+
  'כתוב מסמך מסמכים במסמך במסמכים קובץ קבצים בקובץ בקבצים המצורף המצורפים תסביר בבקשה סכם סיכום תקציר עיקרי השווה השוואה שני').split(' '))

type Request = {file:number, section?:number}
function fileIndex(text:string,name:string) {
  for(let i=text.indexOf(name);i>=0;i=text.indexOf(name,i+1)){
    const before=text[i-1]??'', after=text[i+name.length]??''
    if(!/[\p{L}\p{N}_.]/u.test(before)&&!/[\p{L}\p{N}_-]/u.test(after))return i
  }
  return -1
}

function request(query:string, docs:Attachment[]) {
  let text=query.slice(0,24000).toLowerCase()
  const named=docs.map(({name},file)=>({file,name:name.toLowerCase()}))
    .filter(d=>d.name && text.includes(d.name)).sort((a,b)=>b.name.length-a.name.length)
  const selected=new Set<number>()
  const mentions:{file:number,at:number}[]=[]
  const positions=new Map<string,number>()
  for(const {file,name} of named){
    const at=positions.get(name)??fileIndex(text,name)
    if(at<0)continue
    // Preserve offsets so references can still be ordered when names overlap.
    mentions.push({file,at})
    positions.set(name,at)
    text=text.replaceAll(name,' '.repeat(name.length))
  }
  for(const {file} of mentions.sort((a,b)=>a.at-b.at))selected.add(file)
  // A missing source must not resolve to an attachment with a similar suffix.
  const unknown=!selected.size&&/[\p{L}\p{N}]+\.(?:pdf|docx|xlsx|pptx|png|jpe?g|heic|heif|webp|mp4|mov|m4v)\b/iu.test(text)
  text=text.replace(/(?:^|[^\p{L}\p{N}])(?:file|document|[במלוה]?(?:קובץ|מסמך))\s*#?\s*(\d+)\b/giu,(_,n)=>{
    selected.add(Number(n)-1)
    return ' '
  })
  const files=unknown?[]:selected.size?[...selected].filter(i=>docs[i]):docs.map((_,i)=>i)
  const lists:{indexes:number[],format?:Attachment['format']}[]=[]
  // Parse one-based locations before lexical ranking. Never silently redirect
  // a request for a missing page to a different page with similar wording.
  text=text.replace(/(?:^|[^\p{L}\p{N}])(pages?|pp?\.|paragraphs?|sections?|slides?|(?:work)?sheets?|frames?|[במלוה]{0,2}(?:עמוד(?:ים)?|עמ[׳'.]|פסקה|פסקאות|שקופי(?:ת|ות)|גילי?ו(?:ן|נות)|פריי?ם|פריימים))\s*(?:#|:|no\.?)?\s*(\d+(?:\s*(?:[-–—־,]|to|and|עד|ו[־-]?)\s*\d+)*)/giu,(_,label:string,list:string)=>{
    const indexes=new Set<number>()
    for(const span of list.split(/\s*(?:,|and|ו[־-]?)\s*/iu)){
      const [first,last=first]=span.split(/\s*(?:[-–—־]|to|עד)\s*/iu).map(Number)
      for(let i=first;i<=last&&Number.isSafeInteger(i)&&indexes.size<maximum;i++)indexes.add(i-1)
      if(indexes.size>=maximum)break
    }
    const format=label.startsWith('section')?undefined:/frame|פריי?ם|פריימים/u.test(label)?'video':/slide|שקופי/u.test(label)?'pptx':
      /sheet|גילי?ו/u.test(label)?'xlsx':/paragraph|פסק/u.test(label)?'docx':'pdf'
    lists.push({indexes:[...indexes],format})
    return ' '
  })
  if(!lists.length) {
    for(const [pattern,format] of [
      [/\b(first|last) slide\b|שקופית (?:ה)?(ראשונה|אחרונה)/iu,'pptx'],
      [/\b(first|last) (?:work)?sheet\b|גילי?ון (?:ה)?(ראשון|אחרון)/iu,'xlsx'],
    ] as const){
      const m=text.match(pattern)
      if(m)lists.push({indexes:[/last|אחרו/iu.test(m[0])?Infinity:0],format})
    }
    if(/\bfirst page\b|עמוד (?:ה)?ראשון/iu.test(text))lists.push({indexes:[0],format:'pdf'})
    if(/\blast page\b|עמוד (?:ה)?אחרון/iu.test(text))lists.push({indexes:[Infinity],format:'pdf'})
  }
  const requests:Request[]=[]
  for(const [i,file] of files.entries()){
    if(!lists.length)requests.push({file})
    else {
      const format=docs[file].format??docs[file].name.split('.').at(-1)?.toLowerCase()
      const places=lists.length===files.length&&selected.size>1?[lists[i]]:lists
      const indexes=places.filter(place=>!place.format||place.format===format).flatMap(place=>place.indexes)
      for(const section of new Set(indexes)) {
        if(section===Infinity){
          const sections=docs[file].text.split('\f')
          let last=sections.length-1
          while(last>=0&&!sections[last].trim())last--
          requests.push({file,section:last})
        }else requests.push({file,section})
      }
    }
  }
  return {requests:requests.slice(0,maximum), text, explicit:lists.length>0||selected.size>1,
    compare:/\b(?:compar\w*|versus|vs|both|differ|differences?)\b|השוו|השוה|הבדל|לעומת|מול|שני המסמכים/iu.test(text),
    summary:/\b(?:summari[sz]e|summary|overview|main points|key points|outline)\b|סכם|סיכום|תקציר|עיקרי|סקירה/iu.test(text)}
}

// Consuming the entire word prevents quadratic scans of long unbroken text.
const token=/[\p{L}\p{M}\p{N}]+(?:[_.:/-][\p{L}\p{M}\p{N}]+)*/gu
const specific=/[0-9_.:/-]/u
function queryKeys(text:string) {
  const keys=new Map<string,number>()
  for(const m of text.matchAll(/["“`]([^"”`\n]{2,100})["”`]/gu))keys.set(fold(m[1]),6)
  for(const m of text.matchAll(token))if(specific.test(m[0]))keys.set(fold(m[0]),4)
  for(const term of terms(text)){
    if(!generic.has(term)&&!keys.has(term))keys.set(term,1)
  }
  return [...keys].slice(0,30)
}

// PANTHEON supplies vocabulary and bilingual normalization. Retain numbers,
// exact technical names, and Hebrew forms with a short attached prefix too.
function passageMatcher(keys:[string,number][]) {
  // Additional tokens always contain digits or technical punctuation, so
  // they cannot match a plain key or its Hebrew prefix variants.
  const technical=keys.some(([key])=>specific.test(key))
  const quoted=keys.some(([,weight])=>weight===6)
  return (text:string)=>{
    const words=terms(text)
    const normalized=technical||quoted?fold(text):''
    if(technical)for(const m of normalized.matchAll(token))if(specific.test(m[0]))words.add(m[0])
    let bits=0
    for(const [i,[key,w]] of keys.entries()){
      if(words.has(key)||w===6&&normalized.includes(key)||
         /^[א-ת]{3,}$/u.test(key)&&['ה','ב','ל','מ','ו','ש','כ','מה','וה','לה','שה'].some(p=>words.has(p+key)||key.startsWith(p)&&words.has(key.slice(p.length)))){
        bits|=1<<i
      }
    }
    return bits
  }
}

type Span = {file:number,section:number,source:string,lo:number,hi:number,bits:number,score:number}
type Group = {found:Span[], sample:Span[], sections:number, candidates:Span[]}
const semanticLimit=128
type Matcher=ReturnType<typeof passageMatcher>
function scan(spec:Request,source:string,match:Matcher|undefined,frequencies:number[],hybrid:boolean):Group {
  const {file}=spec
  const found:Span[]=[], sample:Span[]=[], short:Span[]=[]
  const pool:Span[]=[], spread:Span[]=[]
  const counts=new Map<number,number>()
  let index=0, base=0, sections=0
  // Overlap protects words at the edge of a window. Keep a bounded number
  // of candidates for each distinct combination of query terms.
  while(base<source.length){
    const next=source.indexOf('\f',base)
    const end=next<0?source.length:next
    if(spec.section===undefined||index===spec.section){
      const section=source.slice(base,end)
      if(section.trim())sections++
      for(let lo=0;lo<section.length;lo+=300){
        const hi=Math.min(section.length,lo+384)
        const fragment=section.slice(lo,hi)
        if(fragment.trim()){
          const bits=match?.(fragment)??0
          const span={file,section:index,source:section,lo,hi,bits,score:0}
          if(short.length<=maximum)short.push(span)
          // Sample the whole source, including the concluding section.
          const position=spec.section===undefined?base+lo:lo
          const length=spec.section===undefined?source.length:section.length
          const bin=Math.floor(position*maximum/length)
          if(!sample[bin])sample[bin]=span
          sample[maximum]=span
          // Independent of lexical hits, consider every short section and
          // retain distributed windows across large sources, including the end.
          if(hybrid){
            if(pool.length<=semanticLimit)pool.push(span)
            const slot=Math.floor(position*semanticLimit/length)
            if(!spread[slot]||slot===semanticLimit-1)spread[slot]=span
          }
          frequencies[frequencies.length-1]++
          if(bits){
            for(let bitsLeft=bits;bitsLeft;bitsLeft&=bitsLeft-1)frequencies[31-Math.clz32(bitsLeft&-bitsLeft)]++
            const count=counts.get(bits)??0
            if(count<maximum){found.push(span);counts.set(bits,count+1)}
          }
        }
        if(hi===section.length)break
      }
      if(spec.section!==undefined)break
    }
    if(next<0)break
    base=next+1
    index++
  }
  return {found, sample:short.length<=maximum?short:[...new Set(sample.filter(Boolean))],sections,
    candidates:pool.length<=semanticLimit?pool:spread.filter(Boolean)}
}

function score(bits:number,weights:number[]) {
  let total=0
  for(let b=bits;b;b&=b-1)total+=weights[31-Math.clz32(b&-b)]
  return total
}

// Locate the strongest cluster in a candidate so a very tight budget still
// shows the matching phrase. These positions come from the original string.
function focus(span:Span,match:Matcher,weights:number[]){
  const {source,lo,hi}=span
  if(!span.bits)return lo
  let best=0, at=lo
  for(let i=lo;i<hi;i+=32){
    const value=score(match(source.slice(i,Math.min(hi,i+64))),weights)
    if(value>best){best=value;at=i}
  }
  const region=source.slice(at,Math.min(hi,at+96))
  let top=0, start=at
  for(const m of region.matchAll(token)){
    const value=score(match(m[0]),weights)
    if(value>top){top=value;start=at+m.index}
  }
  return start
}

const width=(c:number)=>c<=0x7f?1:c<=0x7ff?2:c<=0xffff?3:4
function excerpt(span:Span,at:number,room:number,used:Passage[]):Passage|undefined{
  const {file,section,source}=span
  let lo=0,hi=source.length
  for(const p of used){
    if(p.file!==file||p.section!==section)continue
    const end=p.start+p.text.length
    if(end<=at)lo=Math.max(lo,end)
    else if(p.start>at)hi=Math.min(hi,p.start)
    else return
  }
  if(at>lo&&/[\uDC00-\uDFFF]/.test(source[at]))at--
  let start=at,end=at
  function left(quota:number){
    while(start>lo){
      const n=start-lo>1&&/[\uDC00-\uDFFF]/.test(source[start-1])?2:1
      const bytes=width(source.codePointAt(start-n)!)
      if(bytes>quota)break
      start-=n;room-=bytes;quota-=bytes
    }
  }
  left(Math.floor(room*.32))
  while(end<hi){
    const cp=source.codePointAt(end)!
    const bytes=width(cp)
    if(bytes>room)break
    end+=cp>65535?2:1
    room-=bytes
  }
  left(room)
  // Prefer complete words near the cut without removing the anchor.
  if(at-start>=12&&/\S/.test(source[start-1]??'')){
    const gap=source.slice(start,Math.min(start+18,at)).search(/\s/u)
    if(gap>=0)start+=gap
  }
  if(end-at>=48&&/\S/.test(source[end]??'')){
    const gap=source.slice(end-18,end).match(/\s\S*$/u)
    if(gap)end-=gap[0].length
  }
  const raw=source.slice(start,end)
  const text=raw.trim()
  if(!text)return
  return {file,section,start:start+raw.length-raw.trimStart().length,text}
}

const ranked=(a:Span,b:Span)=>b.score-a.score
function collect(query:string,documents:Attachment[],hybrid:boolean){
  const {requests,text,summary,compare,explicit}=request(query,documents)
  const keys=queryKeys(text)
  const match=passageMatcher(keys)
  const frequencies=Array<number>(keys.length+1).fill(0)
  const topical=hybrid&&keys.some(([,weight])=>weight===1)&&(!summary||keys.length>1)
  const groups=requests.map(r=>scan(r,documents[r.file].text,keys.length?match:undefined,frequencies,
    topical&&documents[r.file].format!=='image')).filter(g=>g.sample.length)
  const weights=keys.map(([,weight],i)=>weight*(1+Math.log((1+frequencies[keys.length])/(1+frequencies[i]))))
  for(const {found} of groups){
    for(const span of found)span.score=score(span.bits,weights)
    found.sort(ranked)
  }
  return {groups,keys,match,weights,summary,compare,explicit,text}
}

type Selection=ReturnType<typeof collect>

function select({groups,match,weights,summary,compare,explicit}:Selection,budget:number):Passage[]{
  const hasMatches=groups.some(g=>g.found.length)
  const primary:Span[]=[], rest:Span[]=[]
  const coverage:Span[][]=[]
  for(const {sample,found} of groups){
    if(!found.length&&hasMatches&&!compare&&!summary&&!explicit)continue
    if(found.length){primary.push(found[0]);rest.push(...found.slice(1,32))}
    // First, middle and last, then fill the gaps.
    const order=[0,.5,1,.25,.75,.125,.625,.375,.875,.9]
    const spread=[...new Set(order.map(t=>sample[Math.round(t*(sample.length-1))]))]
    if(!found.length)primary.push(spread[0])
    coverage.push(spread)
  }
  const fallback=Array.from({length:maximum},(_,i)=>coverage.flatMap(c=>c[i]?[c[i]]:[])).flat()
  const all=[...new Set([...primary.sort(ranked),...rest.sort(ranked),...fallback])]
  const out:Passage[]=[]
  const seen=new Set<string>()
  let remaining=Math.floor(budget)
  // Never cut a short document into snippets when its whole text fits.
  const available=groups.reduce((n,g)=>n+g.sections,0)
  const parts=new Map(all.map(s=>[s.file+':'+s.section,s.source]))
  const whole=available<=maximum&&parts.size===available&&
    [...parts.values()].reduce((n,s)=>n+encoder.encode(s).length,0)<=remaining
  const floor=summary&&budget>=240?Math.max(3,primary.length):compare||summary||explicit?primary.length:1
  const target=whole?1:Math.min(maximum,all.length,Math.max(floor,Math.ceil(budget/(summary?580:1150))))
  for(const span of all){
    if(remaining<=0||out.length>=maximum||!whole&&out.length>=target&&remaining<32)break
    const share=Math.floor(remaining/Math.max(1,target-out.length))
    const passage=excerpt(span,focus(span,match,weights),Math.max(Math.min(4,remaining),share),out)
    if(!passage)continue
    const key=(explicit?[passage.file,passage.section].join(':')+':':compare?passage.file+':':'')+passage.text.replace(/\s+/g,' ')
    if(seen.has(key))continue
    const bytes=encoder.encode(passage.text).length
    if(bytes>remaining)continue
    seen.add(key)
    out.push(passage)
    remaining-=bytes
  }
  return summary?out.sort((a,b)=>a.file-b.file||a.section-b.section||a.start-b.start):out
}

export function selectPassages(query:string,documents:Attachment[],budget:number):Passage[]{
  if(!Number.isFinite(budget)||budget<1||!documents.length)return []
  return select(collect(query,documents,false),budget)
}

export type Similarity=(query:string,candidates:string[])=>Promise<{language:string,scores:number[]}|null>

// Mix high lexical hits with independently sampled passages, sharing the
// batch across files. The original strings and offsets stay in the selector.
function candidatesFor(groups:Group[],documents:Attachment[]){
  const rows=new Map<string,Span[]>()
  const queues=groups.filter(g=>g.candidates.length).map(({found,candidates})=>{
    const priority=found.slice(0,Math.ceil(semanticLimit/Math.max(1,groups.length)/4))
    // Repeatedly bisect the remaining range so a partial batch still
    // includes the beginning, middle and end of every input.
    const order:Span[]=[candidates[0],candidates.at(-1)!]
    for(let step=2;step<2*candidates.length;step*=2){
      for(let i=1;i<step;i+=2)order.push(candidates[Math.round(i*(candidates.length-1)/step)])
    }
    return [...new Set([...priority,...order,...found.slice(0,semanticLimit)])]
  })
  for(let i=0;queues.some(q=>i<q.length);i++){
    for(const queue of queues){
      const span=queue[i]
      if(!span)continue
      let text=span.source.slice(span.lo,span.hi)
      // Remove cell coordinates only from embedding input. Exact lexical
      // matching, quotation and navigation retain every address and value.
      if(documents[span.file].format==='xlsx')text=text.replace(/(^|[\t\n])[A-Z]{1,3}\d{1,7}\*?: */g,'$1')
      text=text.replace(/\s+/gu,' ').trim().replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g,'')
      if(!/\p{L}/u.test(text))continue
      const copies=rows.get(text)
      if(copies)copies.push(span)
      else if(rows.size<semanticLimit)rows.set(text,[span])
    }
  }
  return rows
}

function fuse({keys,weights,groups}:Selection,spans:Span[][],scores:number[]){
  if(!Array.isArray(scores)||scores.length!==spans.length||
    !scores.every(x=>Number.isFinite(x)&&Math.abs(x)<=1))return
  // A flat or weak set of similarities cannot justify promoting a passage.
  const sorted=scores.slice().sort((a,b)=>a-b)
  const baseline=Math.max(.22,sorted[Math.floor((sorted.length-1)/2)])
  const peak=sorted.at(-1)!
  if(peak-baseline<.06)return
  const exact=keys.reduce((bits,[,w],i)=>w>1?bits|1<<i:bits,0)
  const protectedMatch=exact&&groups.some(g=>g.found.some(s=>s.bits&exact))
  const scale=Math.max(1,...weights.filter((_,i)=>keys[i][1]===1))
  const promoted=new Set<Span>()
  scores.forEach((similarity,i)=>{
    if(similarity<baseline+.04)return
    for(const span of spans[i]){
      if(protectedMatch&&!(span.bits&exact))continue
      if(!span.bits&&similarity<peak-.08)continue
      // Give strong paraphrases the weight of at most two ordinary query
      // terms. Exact identifiers, quoted phrases and cell addresses keep
      // their higher lexical weights.
      span.score=score(span.bits,weights)+scale*Math.min(2,8*(similarity-baseline))
      promoted.add(span)
    }
  })
  for(const group of groups){
    for(const span of group.candidates){
      if(promoted.has(span)&&!group.found.includes(span))group.found.push(span)
    }
    group.found.sort(ranked)
  }
}

export async function selectPassagesAsync(query:string,documents:Attachment[],budget:number,
    similarity:Similarity,signal:AbortSignal):Promise<Passage[]>{
  signal.throwIfAborted()
  if(!Number.isFinite(budget)||budget<1||!documents.length)return []
  const selection=collect(query,documents,true)
  const rows=candidatesFor(selection.groups,documents)
  if(rows.size>1){
    const text=selection.text.replace(/\s+/gu,' ').trim().slice(0,512).replace(/[\uD800-\uDBFF]$/,'')
    let timer:ReturnType<typeof setTimeout>|undefined
    let stop:()=>void=()=>{}
    try{
      const fallback=new Promise<null>(resolve=>{
        stop=()=>resolve(null)
        timer=setTimeout(stop,2500)
        signal.addEventListener('abort',stop,{once:true})
      })
      const result=await Promise.race([similarity(text,[...rows.keys()]),fallback])
      if(typeof result?.language==='string'&&result.language.trim()&&!signal.aborted)
        fuse(selection,[...rows.values()],result.scores)
    }catch{/* Missing system model or native IPC. Keep lexical selection. */}
    finally{
      clearTimeout(timer)
      signal.removeEventListener('abort',stop)
    }
  }
  signal.throwIfAborted()
  return select(selection,budget)
}
