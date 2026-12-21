import type {DataReceipt} from './dataTypes'
import {stepOffset} from './dataTypes'
import {requestedSteps} from './dataHistory'

const relation=/^t(?:0|[1-9]\d{0,5})(?:_(?:0|[1-9]\d{0,5}))?$/i

// These are registration hints only. DuckDB parses the complete statement
// and the worker binds its actual relations against the current grants.
// In particular, a column named t5 or a quoted value like 'FROM t5' must
// never request an unrelated database snapshot from the live connector.
export function sqlRelations(sql:string){
  const ids=new Set<string>()
  const token=/\s+|--[^\r\n]*|\/\*|\*\/|[eE]'(?:[^'\\]|''|\\[\s\S])*'|'(?:[^']|'')*'|"(?:[^"]|"")*"|\$(?:[a-zA-Z_]\w*)?\$|[\p{L}\p{N}_$]+|[\s\S]/uy
  const levels:('select'|'from'|undefined)[]=[]
  let depth=0,expected=false,previous='',pending=''
  while(token.lastIndex<sql.length){
    const input=token.exec(sql)?.[0]
    if(!input||input==="'"||input==='"')break
    if(input.startsWith('--')||/^\s/.test(input))continue
    if(input==='/*'){
      let nesting=1
      while(nesting&&token.lastIndex<sql.length){
        const marker=sql.slice(token.lastIndex,token.lastIndex+2)
        if(marker==='/*'||marker==='*/'){
          nesting+=marker==='/*'?1:-1
          token.lastIndex+=2
        }else token.lastIndex++
      }
      continue
    }
    if(input.startsWith('$')&&input.endsWith('$')&&input.length>1){
      const end=sql.indexOf(input,token.lastIndex)
      if(end<0)break
      token.lastIndex=end+input.length
    }
    const word=input.toLowerCase()
    // Qualified names and table functions cannot be catalog relations.
    if(pending&&word!=='.'&&word!=='(')ids.add(pending)
    pending=''
    if(word==='('){
      depth++
      levels[depth]=expected?'from':undefined
    }else if(word===')'){
      if(!depth)break
      depth--
      expected=false
    }else{
      if(expected){
        const name=word.startsWith('"')?word.slice(1,-1):word
        if(relation.test(name))pending=name
      }
      expected=false
      if(word==='select')levels[depth]='select'
      // FROM in EXTRACT, SUBSTRING and IS DISTINCT FROM introduces a field.
      if(word==='from'&&levels[depth]==='select'&&previous!=='distinct'||
         word==='join'&&levels[depth]==='from'){
        expected=true
        levels[depth]='from'
      }
    }
    previous=word
  }
  if(pending)ids.add(pending)
  return [...ids]
}

function preferredRelations(question:string,previous?:DataReceipt){
  const fenced=/^\s*`{3}sql\s*\n([\s\S]*?)\n`{3}/i.exec(question)
  if(fenced||/^\s*(?:select|with)\s/i.test(question))return sqlRelations(fenced?.[1]??question)
  const named=new Set<string>()
  // Bare digits, values and fields are not table selectors. Only a named
  // relation influences ranking. The model still has to choose an operation.
  const plain=question.replace(/"(?:[^"]|"")*"|“[^”]*”|'(?:[^']|'')*'/gu,' ')
  const group=/(?<![\p{L}\p{N}_])(?:tables?|relations?|[במל]?ה?טבל(?:[הת]|אות))\s+/giu
  const member=/(?:\s*(?:,|and\b|versus\b|vs\.?|לבין|מול|ו[־-]?)\s*)?(t\d{1,6}(?:_\d{1,6})?)(?![\p{L}\p{N}_])/iuy
  for(const m of plain.matchAll(group)){
    member.lastIndex=m.index!+m[0].length
    while(named.size<16){
      const next=member.exec(plain)
      if(!next||!relation.test(next[1]))break
      named.add(next[1].toLowerCase())
    }
  }
  if(named.size||!previous?.complete||!previous.verification||previous.fallback)return [...named]
  const steps=previous.investigation?.steps??[]
  for(const i of requestedSteps(plain,steps.length,stepOffset(previous))){
    for(const t of steps[i].counts)if(relation.test(t.id))named.add(t.id)
  }
  const same=/\bsame (?:table|source|file)\b|אות[הו] (?:טבלה|קובץ|מקור)/iu.test(plain)
  const follow=/^(?:(?:and|what about|how about|now)\b|(?:ומה|ואיך|ועכשיו|וגם)\s)/iu.test(plain.trim())
  const scoped=/\b(?:tables?|relations?|sources?|files?|datasets?|documents?|q\d+|(?:step|operation|query)\s*#?\s*\d+)\b|טבל(?:[הת]|אות)|קבצים|קובץ|מקור|מסמכ|שלב\s*\d+/iu.test(plain)
  if(!named.size&&(same||follow&&!scoped)){
    const ids=previous.counts?.map(t=>t.id)??[previous.plan.table,previous.plan.join]
    for(const id of ids)if(relation.test(id))named.add(id)
  }
  return [...named]
}

export function catalogHint(question:string,previous?:DataReceipt){
  const text=question.slice(0,1800)
  const relations=preferredRelations(question,previous).slice(0,16)
  return relations.length?{text,relations}:text
}
