import type {Files} from './kinds'
import type {WorkflowEvidence} from './workflowCheck'
import {bytes,previewTree,safeText,validPath} from './projectFiles'
import {isTest} from './changeSet'

type Failure={name:string,line:number,column?:number,statement?:string}
const identifier=/^[a-zA-Z_$][\w$]{0,63}$/
const sensitive=/(?:password|passwd|secret|credential|token|api_?key|private_?key|^[a-f\d]{24,})/i

// The target comes from the existing repair operation. A stack location can
// corroborate it, never supply a pathname to open. Exclude the rendered page,
// labels, request logs and every frame other than the actual throw site.
function failure(files:Files,path:string,issue:string,workflow:WorkflowEvidence):Failure|undefined{
  const receipt=workflow.receipts.at(-1)
  if(workflow.status!=='failed'||workflow.ok||receipt?.ok!==false||!receipt.output||
    workflow.issue!==issue.slice(0,1000)||!issue.endsWith(receipt.output)||issue.length>4096)return
  const browser=receipt.action==='browser'
  const [diagnostic,page]=issue.split(/\r?\nVisible controls /,2)
  if(browser&&(page===undefined||receipt.steps?.some(s=>/[\r\n]/.test(s.target))))return
  const [client,server]=diagnostic.split(/\r?\nServer output\r?\n/,2)
  if(browser&&/\.m?js$/.test(path)){
    const root=workflow.kind==='static'?previewTree(files)?.root:workflow.kind==='server'?'':undefined
    if(root===undefined||!path.startsWith(root))return
    const lines=client.split(/\r?\n/)
    const errors=lines.filter(line=>/^ReferenceError:/.test(line))
    if(errors.length!==1)return
    const name=/^ReferenceError: ([a-zA-Z_$][\w$]{0,63}) is not defined$/.exec(errors[0])?.[1]
    const at=lines[lines.indexOf(errors[0])+1]??''
    const frame=/^    at (?:[\w.$<>]{1,120} \()?\/([\w./-]+):([1-9]\d{0,5}):([1-9]\d{0,5})\)?$/.exec(at)
    if(name&&frame&&at.includes('(')===at.endsWith(')')&&frame[1]===path.slice(root.length))
      return {name,line:Number(frame[2]),column:Number(frame[3])}
    return
  }
  if(!path.endsWith('.py'))return
  if(browser?workflow.kind!=='server':!['run','launch'].includes(receipt.action)||receipt.exitCode!==1)return
  const log=browser?server:receipt.output
  if(!log)return
  const parts=log.split('Traceback (most recent call last):')
  if(parts.length!==2)return
  const frames=parts[1].split(/\r?\n[ \t]+File /)
  if(frames.length<2)return
  const match=/^"(?:\.\/)?([\w./-]+)", line ([1-9]\d{0,5}), in (?:\w+|<module>)\r?\n[ \t]+([^\r\n]+)\r?\n(?:[ \t~^]+\r?\n)?NameError: name '([a-zA-Z_]\w{0,63})' is not defined[ \t\r\n]*$/.exec(frames.at(-1)!)
  if(match&&match[1]===path)return {name:match[4],line:Number(match[2]),statement:match[3].trim()}
}

type Token={text:string,line:number,column:number,depth:number,end:number}
// A deliberately small lexical subset. Keep line and UTF-16 column numbers
// intact. Decline regex literals, continuations, malformed delimiters or other
// ambiguous syntax instead of scanning through possible comments or strings.
function tokens(source:string,py:boolean){
  if(source.length>65536||/[\u2028\u2029]|\r(?!\n)/.test(source))return
  const lex=/[ \t\r\n]+|[a-zA-Z_$][\w$]*|\d+(?:\.\d+)?|"(?:[^"\\\r\n]|\\[^\r\n])*"|'(?:[^'\\\r\n]|\\[^\r\n])*'|\x60(?:[^\x60\\]|\\[\s\S])*\x60|[^\s\w$"'\\\x60]/y
  const comment=py?/#[^\r\n]*/y:/\/\/[^\r\n]*|\/\*[\s\S]*?\*\//y
  const out:Token[]=[],stack:number[]=[]
  let line=1,start=0
  for(let i=0;i<source.length;){
    comment.lastIndex=lex.lastIndex=i
    const skip=comment.exec(source)?.[0]
    const text=skip??lex.exec(source)?.[0]
    if(!text||out.length>12000)return
    if(!skip&&!/^\s/.test(text)){
      if(/^[^\x00-\x7f]/.test(text)||/^(?:eval|exec|globals|locals|with)$/.test(text))return
      if(py&&text==='*'&&out.at(-1)?.text==='import')return
      if(py&&/^(?:"""|''')/.test(source.slice(i,i+3))||!py&&text==='/')return
      if(text.startsWith('\x60')&&!/^\x60(?:[^\x60$]|\$(?!\{)|\$\{[^{}\x60]*\})*\x60$/.test(text))return
      if(')]}'.includes(text)){
        const open=stack.pop()
        if(open===undefined||'([{'.indexOf(out[open].text)!==')]}'.indexOf(text))return
        out[open].end=out.length
      }
      out.push({text,line,column:i-start+1,depth:stack.length,end:out.length})
      if('([{'.includes(text))stack.push(out.length-1)
    }
    for(const m of text.matchAll(/\n/g)){line++;start=i+m.index+1}
    i+=text.length
  }
  if(!stack.length)return out
}

function declaration(code:Token[],i:number,py:boolean){
  const t=code[i]
  if(t.depth||!identifier.test(t.text)||code[i+1]?.text!=='='||code[i+2]?.text==='=')return false
  if(py)return t.column===1
  const keyword=code[i-1]
  return keyword&&keyword.line===t.line&&/^(?:const|let|var)$/.test(keyword.text)
}

function read(code:Token[],i:number){
  const before=code[i-1]?.text,after=code[i+1]?.text
  if(before==='.'||/^(?:const|let|var|class|function|def|import|as|del|global|nonlocal)$/.test(before))return false
  if(after==='.'||after==='['||after==='('||before==='return')return true
  return before==='('&&i>=2&&identifier.test(code[i-2].text)&&!['function','def'].includes(code[i-3]?.text)&&
    (after===')'||after===',')
}

function member(code:Token[],i:number){
  const before=code[i-1]?.text
  return before==='.'||code[i+1]?.text===':'&&(before==='{'||before===',')
}

// Only explicit named properties. Computed keys, getters, spread and
// duplicate properties can make the apparent member ambiguous.
function directObject(code:Token[],open:number){
  const fields=new Set<string>()
  for(let i=open+1;i<code[open].end;){
    const key=code[i].text
    if(!identifier.test(key)||fields.has(key)||code[i+1]?.text!==':'||!code[i+2])return false
    fields.add(key)
    i=code[i+2].end+1
    if(i===code[open].end)break
    if(code[i]?.text!==',')return false
    i++
  }
  return true
}

function endsDeclaration(code:Token[],start:number){
  const last=code[start].end,next=code[last+1]
  return !next||next.text===';'||next.line>code[last].line&&identifier.test(next.text)
}

// Compare literal tokens locally, never serialized values. Empty containers
// and individual numbers/flags are too generic to identify shared data.
function sameData(old:Token[],start:number,now:Token[],py:boolean){
  const first=old[start]
  if(!first||first.end-start>2048||!endsDeclaration(old,start))return
  const data=old.slice(start,first.end+1)
  if(!/^[\[{]/.test(first.text)&&!(/^['"]/.test(first.text)&&first.text.length>=6))return
  if(data.length===2||data.some(({text},i)=>{
    if(/^['"\d]|^[\[\]{},:]$/.test(text))return false
    if(text==='-')return !/^\d/.test(data[i+1]?.text)||!['[',':',','].includes(data[i-1]?.text)
    if(py)return !/^(True|False|None)$/.test(text)
    return !/^(true|false|null)$/.test(text)&&!(identifier.test(text)&&data[i+1]?.text===':')
  }))return
  // A different quote or a trailing comma may spell the same data. Count
  // those as competing occurrences even when only one is byte-identical.
  const comparable=(s:string)=>/^['"]/.test(s)?'"'+s.slice(1,-1)+'"':s
  const plain=(tokens:Token[])=>JSON.stringify(tokens
    .filter((t,j)=>t.text!==','||!['}',']'].includes(tokens[j+1]?.text))
    .map(t=>comparable(t.text)))
  const key=plain(data),head=comparable(first.text)
  function locate(code:Token[]){
    let at=-1
    for(let i=0;i<code.length;i++){
      if(comparable(code[i].text)!==head)continue
      const count=code[i].end-i+1
      if(Math.abs(count-data.length)>1||plain(code.slice(i,i+count))!==key)continue
      if(at!==-1||count!==data.length||!data.every(({text},n)=>text===code[i+n].text))return -1
      at=i
    }
    return at
  }
  if(locate(old)!==start)return
  const at=locate(now)
  if(at<2)return
  const after=now[now[at].end+1]
  let owner=at-2,field=''
  if(now[at-1].text===':'&&!py&&now[at].depth===1){
    if(!after||![',','}'].includes(after.text)||!identifier.test(now[owner].text))return
    field=now[owner].text
    while(owner>=0&&now[owner].depth)owner--
    if(now[owner]?.text!=='{'||!directObject(now,owner)||!endsDeclaration(now,owner))return
    owner-=2
  }else if(!endsDeclaration(now,at))return
  if(owner<0||!declaration(now,owner,py))return
  const name=now[owner].text
  if(sensitive.test(name)||sensitive.test(field)||field==='__proto__'||
     now.some((t,i)=>i!==owner&&t.text===name&&!member(now,i)&&!read(now,i)))return
  if(field&&now.some((t,i)=>t.text===name&&now[i+1]?.text==='.'&&now[i+2]?.text===field&&now[i+3]?.text==='='))return
  return field?name+'.'+field:name
}

export function repairTrace(base:Files,files:Files,path:string,issue:string,workflow:WorkflowEvidence){
  if(!validPath(path)||isTest(path)||!/^[\w./-]{1,140}$/.test(path)||!Object.hasOwn(base,path)||
    !Object.hasOwn(files,path)||base[path]===files[path])return ''
  const frame=failure(files,path,issue,workflow)
  if(!frame||sensitive.test(frame.name))return ''
  const py=path.endsWith('.py')
  const previous=tokens(base[path],py),current=tokens(files[path],py)
  if(!previous||!current)return ''
  const bindings=previous.flatMap((t,i)=>t.text===frame.name&&declaration(previous,i,py)?[i]:[])
  const ambiguous=(code:Token[],except=-1)=>code.some((t,i)=>i!==except&&t.text===frame.name&&!member(code,i)&&!read(code,i))
  if(bindings.length!==1||ambiguous(previous,bindings[0])||ambiguous(current))return ''
  const line=files[path].split(/\r?\n/)[frame.line-1]?.trim()
  if(!line||frame.statement&&frame.statement!==line)return ''
  const earlierLines=base[path].split(/\r?\n/)
  const uses=current.filter((t,i)=>t.text===frame.name&&t.line===frame.line&&(!frame.column||frame.column===t.column)&&read(current,i))
  if(uses.length!==1||!previous.some((t,i)=>t.text===frame.name&&read(previous,i)&&earlierLines[t.line-1]?.trim()===line))return ''
  const at=bindings[0]
  const detail={path,earlierDeclarationLine:previous[at].line,stillUsedAtLine:frame.line,
    missingBinding:frame.name,identicalLiteralNowAt:sameData(previous,at+2,current,py)}
  const hint='\nEarlier verified module vs current source (advisory)\n'+JSON.stringify(detail)
  return bytes(hint)<=480&&safeText(hint)?hint:''
}
