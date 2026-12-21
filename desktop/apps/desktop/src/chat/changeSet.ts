import type {Files} from './kinds'
import {bytes,changedPaths,validPath,validateProject} from './projectFiles'

export type Edit={op:'replace'|'insert_before'|'insert_after'|'append'|'create'|'write'|'delete'|'move'|'read',path:string,find:string,content:string}
export type Proposal={summary:string,edits:Edit[]}
export type Excerpt={path:string,text:string,complete:boolean,start:number,offset?:number}
export type SourceRange={start:number,end:number}
export const isTest=(path:string)=>/(^|\/)(tests?|__tests__|specs?)\/|(?:\.test|\.spec)\.[^/]+$|(?:^|\/)test(?:[-_].+|\.[^/]+$)|_test\.[^/]+$/i.test(path)
const executableConfig=/(?:^|\/)(?:package\.json|tsconfig(?:\.[^/]+)?\.json|pyproject\.toml|Cargo\.toml|go\.mod|[^/]*\.config\.\w+)$/i
const actions=new Set(['replace','insert_before','insert_after','append','create','write','delete','move','read'])

export function parseProposal(text:string):Proposal{
  let value
  try {value=JSON.parse(text)}catch {throw Error('Expected complete JSON with summary and edits.')}
  if(!value||typeof value.summary!=='string'||!Array.isArray(value.edits)||!value.edits.length||value.edits.length>16)
    throw Error('Return 1 to 16 operations.')
  for(const e of value.edits){
    if(!e||!actions.has(e.op)||typeof e.path!=='string'||!validPath(e.path)||
      typeof e.content!=='string'||typeof e.find!=='string')throw Error('Invalid operation or project path.')
  }
  return value
}

// Only after a native syntax failure. A replacement may copy both ends of
// a declaration but stop a character short. Reuse the source's own boundary
// as a new proposal. The normal edit protections and every check still apply.
export function restoreCloser(before:Files,proposal:Proposal,errors:string[]):Proposal|undefined{
  if(proposal.edits.length!==1||errors.length!==1)return
  const edit=proposal.edits[0]
  const {path,op,find,content}=edit
  if(op!=='replace'||!/\.[cm]?[jt]s$/i.test(path)||isTest(path)||
     !errors[0].startsWith(path+': ')||!Object.hasOwn(before,path))return
  if(!/^[ \t]*(?:export\s+)?(?:const|let|var)\s+[\w$]+\s*=/.test(find)||
     /[\r\n\u2028\u2029]/.test(find+content)||find.includes('//')||content.includes('//')||
     find.includes('/*')||content.includes('/*'))return
  const src=before[path],at=src.indexOf(find),end=at+find.length
  if(at<0||src.lastIndexOf(find)!==at||(at>0&&src[at-1]!=='\n')||
     (end!==src.length&&!/^\r?\n/.test(src.slice(end,end+2))))return
  // Match a substantial literal prefix and suffix on both sides of
  // the edit. Counting raw brackets would misread strings and regexes.
  const head=24,tail=16
  if(Math.min(find.length-1,content.length)<=head+tail||
     !content.startsWith(find.slice(0,head)))return
  const missing=find.at(-1)!
  if(!')]}'.includes(missing)||content.endsWith(missing)||
     !content.endsWith(find.slice(-tail-1,-1)))return
  return {...proposal,edits:[{...edit,content:content+missing}]}
}

// Models sometimes repeat large, unchanged sections with the same escaping
// mistake on BOTH sides. Strip only equal outer lines, retaining an exact
// nonempty anchor on each side of the complete change. A missing, partial,
// duplicate or changed anchor is never a license to guess a position.
function anchoredChange(find:string,content:string){
  const a=find.split('\n'), b=content.split('\n')
  let head=0,tail=0
  while(head<a.length&&head<b.length&&a[head]===b[head])head++
  while(tail+head<Math.min(a.length,b.length)&&a.at(-1-tail)===b.at(-1-tail))tail++
  if(!head||!tail)return
  const first=a[head-1].trim(),last=a[a.length-tail].trim()
  if(first.length<4||last.length<4||first.length+last.length<20)return
  const body=(lines:string[])=>lines.slice(head-1,lines.length-tail+1).join('\n')
  return {from:body(a),to:body(b)}
}

function visibleLine(view:Excerpt,source:string,anchor:string){
  const offset=view.offset??(view.complete?0:source.indexOf(view.text))
  if(offset<0||source.slice(offset,offset+view.text.length)!==view.text)return false
  let at=offset
  for(const line of view.text.split('\n')){
    const end=at+line.length
    if(line.trim()===anchor&&(at===0||source[at-1]==='\n')&&(end===source.length||source[end]==='\n'))return true
    at=end+1
  }
  return false
}

// Never apply a partially accepted proposal. Whole-file changes require the
// original text to have been visible to this inference call.
export function applyEdits(before:Files, proposal:Proposal, visible:Excerpt[], protectTests:boolean) {
  const original=new Map<string,Excerpt[]>()
  for(const view of visible){const rows=original.get(view.path)??[];rows.push(view);original.set(view.path,rows)}
  const files={...before}
  const requested:string[]=[]
  const replaced=new Set<string>()
  const narrowed=new Set<string>()
  for(const {op,path,content,find} of proposal.edits){
    if(op==='read'){
      if(!Object.hasOwn(files,path))throw Error('No such file. '+path)
      requested.push(path)
      continue
    }
    if(protectTests&&(isTest(path)||executableConfig.test(path))&&Object.hasOwn(before,path))
      throw Error('Existing tests and build configuration must be preserved. '+path)
    const src=original.get(path)
    if(op==='create'){
      if(Object.hasOwn(files,path)||Object.hasOwn(before,path))throw Error('Already exists. Use replace. '+path)
      files[path]=content
      continue
    }
    if(!src||!Object.hasOwn(files,path))throw Error('Read before editing. '+path)
    if(op==='append'){
      if(!content.trim())throw Error('No code to append.')
      const old=files[path]
      const eol=old.includes('\r\n')?'\r\n':'\n'
      const body=content.replace(/\r?\n/g,eol)
      files[path]=old+(old.endsWith('\n')?'':eol)+body+(body.endsWith('\n')?'':eol)
      replaced.add(path)
    }else if(op==='insert_before'||op==='insert_after'){
      const anchor=find.trim(),old=files[path]
      if(!anchor||/[\n\r]/.test(anchor)||!content.trim()||!src.some(view=>visibleLine(view,before[path],anchor)))
        throw Error('Use one visible anchor line and nonempty inserted code. '+path)
      const eol=old.includes('\r\n')?'\r\n':'\n'
      const lines=old.split('\n')
      const index=lines.findIndex(line=>line.trim()===anchor)
      if(index<0||lines.some((line,i)=>i!==index&&line.trim()===anchor))
        throw Error('Use an exact unique line as the insertion anchor. '+path)
      const body=content.replace(/\r?\n/g,eol).replace(/\r?\n$/,'')
      const at=index+Number(op==='insert_after')
      if(at===lines.length)files[path]=old+eol+body
      else{
        lines.splice(at,0,body+(eol==='\r\n'?'\r':''))
        files[path]=lines.join('\n')
      }
      replaced.add(path)
    }else if(op==='replace'){
      const old=files[path]
      const inner=old.includes(find)?undefined:anchoredChange(find,content)
      const {from,to}=inner??{from:find,to:content}
      const i=old.indexOf(from)
      if(!from||!src.some(view=>view.text.includes(from))||i<0||old.indexOf(from,i+1)!==-1||
        (inner&&((i>0&&old[i-1]!=='\n')||(i+from.length<old.length&&old[i+from.length]!=='\n'))))
        throw Error('Use a short unique exact match. To insert code, anchor insert_before or insert_after on one unchanged line. '+path)
      if(inner)narrowed.add(path)
      files[path]=old.slice(0,i)+to+old.slice(i+from.length)
      replaced.add(path)
    }else{
      if(replaced.has(path)||!src.some(view=>view.complete&&files[path]===view.text))throw Error('Use exact replace on partial or modified sources. '+path)
      if(op==='write'){
        if(content.includes('... unchanged')||content.includes('... existing'))throw Error('No omissions in a full write.')
        files[path]=content
      }else{
        if(op==='move'){
          if(!validPath(content)||Object.hasOwn(files,content)||Object.hasOwn(before,content))throw Error('Invalid move destination.')
          files[content]=files[path]
        }
        delete files[path]
      }
    }
  }
  validateProject(files)
  const changed=changedPaths(before,files)
  if(!changed.length&&!requested.length)throw Error('No files changed. Produce the requested change.')
  return {files,changed,requested,narrowed:[...narrowed]}
}

const encoder=new TextEncoder()
function clip(s:string,n:number) {
  const data=encoder.encode(s)
  let stop=Math.min(data.length,n)
  while(stop>0&&stop<data.length&&(data[stop]&192)===128)stop--
  return new TextDecoder().decode(data.subarray(0,stop))
}
export function excerpt(path:string,text:string,query:string,budget:number,focus?:number):Excerpt{
  if(bytes(text)<=budget)return {path,text,complete:true,start:1,offset:0}
  const words=Array.from(new Set(query.toLowerCase().match(/[\p{L}\p{N}_$]{3,}/gu)??[])).slice(0,32)
  let best=focus??0,score=0
  for(let i=0;focus===undefined&&i<text.length;i+=240){
    const chunk=text.slice(i,i+315).toLowerCase()
    const hits=words.reduce((s,w)=>s+(chunk.includes(w)?Math.min(14,w.length):0),0)
    if(hits>score){best=i;score=hits}
  }
  let start=Math.max(0,best-Math.floor(budget/5))
  if(start>0)start=text.lastIndexOf('\n',start-1)+1
  // A long preceding line or multilingual text may exceed the byte budget.
  if(focus!==undefined&&bytes(text.slice(start,focus))>budget/2)start=focus
  const result=clip(text.slice(start),budget)
  return {path,text:result,complete:false,start:text.slice(0,start).split('\n').length,offset:start}
}

// A diagnostic can choose a window within an already selected file. It
// cannot select a path, enlarge the previous allowance or authorize edits.
// Check the actual statement because a stale line number is common on retry.
export function statementExcerpt(view:Excerpt,source:string,issue:string){
  if(view.complete||!view.path.endsWith('.py'))return view
  const log=issue.split(/\r?\nVisible controls /,1)[0]
  const marker='Traceback (most recent call last):'
  const at=log.indexOf(marker)
  if(at<0||log.length-at>4096||at!==log.lastIndexOf(marker)||at>0&&log[at-1]!=='\n')return view
  const tail=log.slice(at+marker.length).split(/\r?\n[ \t]+File /)
  if(tail.length<2||tail[0]||tail.slice(1,-1).some(part=>/\n\S/.test(part)))return view
  const frame=/^"(?:\.\/)?([^"\r\n]+)", line ([1-9]\d{0,5}), in [^\r\n]{1,100}\r?\n[ \t]+([^ \t\r\n][^\r\n]{0,1599})\r?\n(?:[ \t~^]+\r?\n)?(?:[\w.]+Error|(?:[\w.]+\.)?Exception):[^\r\n]*(?:\r?\nExited before opening the local port)?\s*$/.exec(tail.at(-1)!)
  if(!frame||frame[1]!==view.path)return view
  const line=Number(frame[2]),quoted=frame[3].trim()
  // A matching substring in a comment is not the reported physical row.
  if(!quoted||line>=view.start&&view.text.split('\n')[line-view.start]?.trim()===quoted)return view
  const lines=source.split('\n')
  if(lines[line-1]?.trim()!==quoted)return view

  // The first line cannot be later than the reported line. Reserve any
  // extra decimal digits for the rendered excerpt heading as well.
  const extra=Math.max(0,String(line).length-String(view.start).length)
  let start=line-1,end=line,room=bytes(view.text)-bytes(lines[start])-extra
  if(room<0)return view
  // Include whole adjacent lines. Avoid cutting a multibyte character or
  // introducing gaps that a literal find-and-replace could cross.
  let up=start>0,down=end<lines.length
  while(up||down){
    if(up){
      const cost=bytes(lines[start-1])+1
      if(cost>room)up=false
      else{room-=cost;start--;up=start>0}
    }
    if(down){
      const cost=bytes(lines[end])+1
      if(cost>room)down=false
      else{room-=cost;end++;down=end<lines.length}
    }
  }
  return {...view,text:lines.slice(start,end).join('\n'),start:start+1,offset:start?lines.slice(0,start).join('\n').length+1:0}
}

export function pack(files:Files,names:string[],query:string,limit=9700,focus?:ReadonlyMap<string,number>){
  const result:Excerpt[]=[]
  const sorted=[...new Set(names)].filter(p=>Object.hasOwn(files,p)).slice(0,8)
  let left=limit
  for(let i=0;i<sorted.length;i++){
    const path=sorted[i]
    const budget=Math.min(left-bytes(path)-64,i===0?5500:i===1?3600:2300)
    if(budget<150)break
    const item=excerpt(path,files[path],query,budget,focus?.get(path))
    left-=bytes(item.text)+bytes(item.path)+64
    result.push(item)
  }
  return result
}

const viewCost=(view:Excerpt)=>bytes(view.path)+bytes(view.text)+64
const includesOffset=(view:Excerpt,offset:number)=>view.offset!==undefined&&view.offset<=offset&&view.offset+view.text.length>offset

function sourceLineWindow(text:string,range:SourceRange):SourceRange {
  const before=text.slice(0,range.start),after=text.slice(range.end)
  const start=Math.max(before.lastIndexOf('\n'),before.lastIndexOf('\r'),before.lastIndexOf('\u2028'),before.lastIndexOf('\u2029'))+1
  const next=after.search(/[\r\n\u2028\u2029]/u)
  return {start,end:next<0?text.length:range.end+next}
}

function coveredViews(path:string,text:string,ranges:SourceRange[]):Excerpt[] {
  const ordered=ranges.filter(r=>Number.isSafeInteger(r.start)&&Number.isSafeInteger(r.end)&&r.start>=0&&r.end>r.start&&r.end<=text.length)
    .map(r=>sourceLineWindow(text,r)).sort((a,b)=>a.start-b.start||a.end-b.end)
  const merged:SourceRange[]=[]
  for(const range of ordered){
    const previous=merged.at(-1)
    if(previous&&range.start<=previous.end+2)previous.end=Math.max(previous.end,range.end)
    else merged.push({...range})
  }
  const views=merged.map(({start,end})=>({path,text:text.slice(start,end),offset:start,
    complete:start===0&&end===text.length,start:text.slice(0,start).split(/\r\n|[\r\n\u2028\u2029]/u).length}))
  const whole:Excerpt={path,text,complete:true,start:1,offset:0}
  return views.length&&viewCost(whole)<=views.reduce((sum,view)=>sum+viewCost(view),0)?[whole]:views
}

export function coversSource(source:string,views:Excerpt[],range:SourceRange){
  return views.some(view=>{
    const offset=view.offset??(view.complete?0:undefined)
    return offset!==undefined&&offset<=range.start&&offset+view.text.length>=range.end&&
      source.slice(offset,offset+view.text.length)===view.text
  })
}

// Keep the existing source allowance and exact authoring boundary. A
// linked declaration, import or call receives its full compiler context
// whenever the actual total fits. Long sources share the available room
// so the first two files cannot consume it all. Omitted spans stay visible
// to the caller as locations requiring a further read.
export function packSemantic(files:Files,names:string[],query:string,ranges:ReadonlyMap<string,SourceRange[]>,
  focus:ReadonlyMap<string,number>,requested:ReadonlySet<string>=new Set(),limit=9700){
  const groups=[...new Set(names)].filter(path=>Object.hasOwn(files,path)).slice(0,8).map((path,i)=>{
    const semantic=coveredViews(path,files[path],ranges.get(path)??[])
    const preferred=focus.get(path)
    const views=semantic.length?semantic:[excerpt(path,files[path],query,i===0?5500:i===1?3600:2300,preferred)]
    if(preferred!==undefined&&semantic.length>1)views.sort((a,b)=>Number(includesOffset(b,preferred))-Number(includesOffset(a,preferred)))
    return {path,views,desired:views.reduce((sum,view)=>sum+viewCost(view),0),weight:requested.has(path)?3:semantic.length?2:1,budget:0}
  })
  let left=limit
  let remaining=groups.slice()
  // Water-fill the actual requirements. Small complete sources and short
  // semantic statements use only their true cost; larger reads share what
  // remains, with room for an explicitly requested additional source.
  while(remaining.length){
    const weight=remaining.reduce((sum,group)=>sum+group.weight,0)
    const ready=remaining.filter(group=>group.desired<=Math.floor(left*group.weight/weight))
    if(!ready.length){
      for(const group of remaining)group.budget=Math.floor(left*group.weight/weight)
      break
    }
    for(const group of ready){group.budget=group.desired;left-=group.desired}
    remaining=remaining.filter(group=>!ready.includes(group))
  }
  const result:Excerpt[]=[]
  for(const group of groups){
    let budget=group.budget
    const preferred=focus.get(group.path)
    for(const view of group.views){
      const cost=viewCost(view)
      if(cost<=budget){result.push(view);budget-=cost}
      else if(requested.has(group.path)&&preferred!==undefined&&includesOffset(view,preferred)){
        const room=budget-bytes(group.path)-64
        if(room>=120){const partial=excerpt(group.path,files[group.path],query,room,preferred);result.push(partial);budget-=viewCost(partial)}
      }
    }
    if(!result.some(view=>view.path===group.path)){
      const room=budget-bytes(group.path)-64
      if(room>=120)result.push(excerpt(group.path,files[group.path],query,room,focus.get(group.path)))
    }
  }
  // Complete small files when this costs less than the remaining allowance.
  // Whole-file writes still require a real complete view, never joined gaps.
  left=limit-result.reduce((sum,view)=>sum+viewCost(view),0)
  for(const group of groups){
    for(const view of group.views){
      const offset=view.offset??0
      const shown=result.filter(row=>row.path===view.path)
      const cost=viewCost(view)
      if(!coversSource(files[view.path],shown,{start:offset,end:offset+view.text.length})&&cost<=left){result.push(view);left-=cost}
    }
  }
  for(const group of groups){
    const existing=result.filter(view=>view.path===group.path)
    if(!existing.length||existing.some(view=>view.complete))continue
    const full:Excerpt={path:group.path,text:files[group.path],complete:true,start:1,offset:0}
    const extra=viewCost(full)-existing.reduce((sum,view)=>sum+viewCost(view),0)
    if(extra<=left){
      const at=result.indexOf(existing[0]);result.splice(at,1,full)
      for(const view of existing.slice(1))result.splice(result.indexOf(view),1)
      left-=extra
    }
  }
  return result
}
