import {parse,type DefaultTreeAdapterTypes} from 'parse5'

// Whole-file repairs only. Require authored controls in the prior page,
// even when a failed asset prevented a successful interaction. Ignore
// inferred document roots and controls inside code examples.
function hasControls(source:string){
  const nodes:DefaultTreeAdapterTypes.Node[]=[parse(source)]
  while(nodes.length){
    const node=nodes.pop()!
    if('tagName' in node){
      const tag=node.tagName
      if(/^(?:head|template|script|style|pre|code|noscript)$/.test(tag)||
        node.attrs.some(a=>a.name==='hidden'||a.name==='inert'))continue
      const attr=(key:string)=>node.attrs.find(a=>a.name===key)?.value.toLowerCase()
      if(/^(?:button|textarea|select)$/.test(tag)||tag==='input'&&attr('type')!=='hidden'||
        tag==='a'&&attr('href')||attr('role')==='button')return true
    }
    if('childNodes' in node)for(const child of node.childNodes)nodes.push(child)
  }
  return false
}

// A server module can contain an entire HTML document as a string. Mask
// literals and comments in a single pass. Never evaluate a returned file.
function outerCode(text:string){
  const token=/#|\/\/|\/\*|"""|'''|["'`]/g
  let from=0,code=''
  for(let m;(m=token.exec(text));){
    code+=text.slice(from,m.index)
    const mark=m[0]
    let i=token.lastIndex
    if(mark==='#'||mark==='//'){
      while(i<text.length&&text[i]!=='\n')i++
    }else if(mark==='/*'){
      i=text.indexOf('*/',i)
      if(i<0)return ''
      i+=2
      code+=' '
    }else{
      while(i<text.length&&!text.startsWith(mark,i)){
        if(text[i]==='\n'&&(mark==="'"||mark==='"'))return ''
        i+=text[i]==='\\'?2:1
      }
      if(i>=text.length)return ''
      i+=mark.length
      code+='""'
    }
    token.lastIndex=i
    from=i
  }
  return (code+text.slice(from)).trim().replace(/^""[ \t]*;?[ \t]*\n\s*/,'')
}

const pyImport=/^(?:from[ \t]+[\w.]+[ \t]+import[ \t]+[\w(*]|import[ \t]+[\w.]+)/
const pyDef=/^[ \t]*(?:async[ \t]+)?def[ \t]+\w+[ \t]*\([^\n]{0,300}\)[ \t]*(?:->[^:\n]{1,120})?:/m
const pyClass=/^class[ \t]+\w+[ \t]*(?:\([^\n]{0,200}\))?[ \t]*:/
const jsStart=/^(?:(?:export\s+(?:default\s+)?)?(?:(?:async\s+)?function\s+[\w$]+\s*\(|class\s+[\w$]+\s*\{|(?:const|let|var)\s+[\w$]+\s*=)|import\s+[^;\n]{1,250}\s+from\s*"")/

// A plain heading, tutorial or caption can contain real sample source.
// Defer when an unquoted line starts like prose outside a declaration.
const prose=/^(?!(?:import|from|class|async|def|if|elif|else|except|return|assert|while|for|with|raise|global|yield|del|nonlocal|export|function|const|let|var|throw|new|case|await|type)\b)[\p{L}_][\p{L}\p{N}_]*[ \t]+\p{L}/mu

// A language word or a missing tag alone is weak evidence. Require a
// script opening and corroborating code, and preserve ambiguous repairs.
export function htmlReplacementIssue(path:string,before:string,after:string):string|undefined{
  if(!/\.html?$/i.test(path)||!before||before.length>65536||after.length>65536||
    !/^\s*(?:<|\{[{%#])/.test(before)||/^\s*(?:<|\{[{%#]|#[ \t])/.test(after))return
  const code=outerCode(after.replace(/\r\n?/g,'\n'))
  if(!code||/<[a-z!/%?]|\{[{%#]|&lt;/i.test(code)||prose.test(code))return
  const imported=pyImport.test(code)
  const defined=pyDef.test(code)
  const launch=/^\w+\s*=\s*[\w.]+\s*\(/m.test(code)||/^if\s+__name__\s*==\s*""\s*:/m.test(code)
  const python=(imported||pyClass.test(code))&&defined||
    imported&&launch&&/^[ \t]*\w+\.\w+\s*\(/m.test(code)||
    /^(?:async )?def /.test(code)&&defined&&/(?::[ \t]*return\b|\n[ \t]+(?:return\b|[\w.]+\s*\())/.test(code)
  const behavior=/(?:=>|\.\s*[\w$]+\s*\(|\b(?:document|window)\s*\.|\{\s*[\w$]+\s*\(|\bexport\s+default\b|\{\s*return\b)/
  const js=jsStart.test(code)&&behavior.test(code)||
    /^(?:document\.|window\.|require\("")/.test(code)&&/\.[\w$]+\s*\([^;\n]{0,500}=>/.test(code)
  if((python||js)&&hasControls(before))
    return 'The HTML replacement appears to be a '+(python?'Python':'JavaScript')+
      ' file. Preserve the existing page and controls. Return corrected HTML for this target.'
}
