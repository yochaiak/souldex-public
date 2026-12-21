// Parse a small, closed grammar against the current table. User text never
// becomes SQL syntax. Every identifier, type, literal and operator is bound
// independently, including when replaying a previous request.
import type {DataColumn} from './dataTypes'

export const normalize=(s:string)=>s.trim().replace(/\s+/g,' ').toLowerCase()
export const quote=(s:string)=>'"'+s.replaceAll('"','""')+'"'
export const integer=/^(?:U?(?:TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT)|DECIMAL\(\d+,\d+\))$/i
const text=/^(?:VARCHAR|TEXT|STRING)$/i
const simple=/^(?:BOOLEAN|DATE|TIMESTAMP|TIMESTAMP_(?:S|MS|NS|US))$/i
export const scalar=(column:DataColumn)=>integer.test(column.type)||text.test(column.type)||simple.test(column.type)
export const num=/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/
export const operators=new Map([
  ['exceeds','>'],['greater than','>'],['more than','>'],['above','>'],['over','>'],['מעל','>'],
  ['less than','<'],['below','<'],['under','<'],['מתחת','<'],['at least','>='],['לפחות','>='],
  ['at most','<='],['equals','='],['equal to','='],['שווה','='],['is','='],['!=','<>'],['is not','<>'],
  ['הוא','='],['היא','='],['שווה ל','='],['לכל היותר','<=']
])

const reserved=/^(?:current_catalog|current_schema|current_database|current_user|session_user|user|current_role|current_date|current_time|current_timestamp|localtimestamp|localtime|__row)$/i
export function resolve(columns:DataColumn[],raw:string){
  const key=raw.trim()
  const quoted=/^"(?:[^"]|"")+"$|^“[^”]+”$/u.test(key)
  const wanted=normalize(quoted?key.slice(1,-1).replaceAll('""','"'):key)
  if(!wanted||reserved.test(wanted)||!quoted&&!/^[\p{L}\p{M}\p{N} _.-]+$/u.test(wanted))return
  const fields=columns.filter(f=>normalize(f.name)===wanted)
  const name=fields[0]?.name
  if(fields.length===1&&name.length<=128&&!/[\p{C}]/u.test(name))return fields[0]
}

// Keep offsets intact. Conjunctions and keywords inside quoted labels or
// values are data, even for names such as "net by unit" or "R and D".
export function mask(s:string){
  return s.replace(/"(?:[^"]|"")*"|“[^”]*”|(?<![\p{L}\p{N}])'(?:[^']|'')*'/gu,m=>'~'.repeat(m.length))
}
export function splitWords(s:string,re:RegExp){
  const parts:string[]=[]
  let i=0
  for(const m of mask(s).matchAll(re)){
    parts.push(s.slice(i,m.index).trim())
    i=m.index!+m[0].length
  }
  return [...parts,s.slice(i).trim()]
}

const delimiter=/\s+(?:(group(?:ed)? by|by|לפי|בחלוקה לפי)|(?:where|with|for (?:rows|records) where|כאשר|עבור (?:שורות שבהן|רשומות שבהן)|שבהן|שבהם))\s+/giu
export function portions(question:string){
  const q=question.trim().replace(/[.?!؟]+$/,'').trim()
  if(!q||q.length>2400)return
  const hits=[...mask(q).matchAll(delimiter)]
  if(hits.length>2)return
  const measure=q.slice(0,hits[0]?.index).trim()
  const parts={measure,by:'',where:''}
  for(const [i,m] of hits.entries()){
    const key=m[1]?'by':'where'
    if(parts[key])return
    parts[key]=q.slice(m.index!+m[0].length,hits[i+1]?.index).trim()
    if(!parts[key])return
  }
  return parts
}
export type Portions=NonNullable<ReturnType<typeof portions>>

function literal(s:string,column:DataColumn,op:string,columns:DataColumn[]){
  if(!s||s.length>256||/[\p{C}]/u.test(s))return
  if(integer.test(column.type)){
    if(num.test(s)&&s.replace(/[.-]/g,'').length<=37)return s
    return
  }
  if(/^BOOLEAN$/i.test(column.type)&&/^(true|false)$/i.test(s)&&['=','<>'].includes(op))return s.toUpperCase()
  const quoted=/^'(?:[^']|'')*'$|^"(?:[^"]|"")*"$|^“[^”]*”$/u.test(s)
  const v=quoted?s.slice(1,-1).replaceAll(s[0]+s[0],s[0]):s
  if(/^DATE$/i.test(column.type)){
    if(!/^[1-9]\d{3}-\d\d-\d\d$/.test(v)||!Number.isFinite(Date.parse(v))||
      new Date(v).toISOString().slice(0,10)!==v)return
    return "CAST('"+v+"' AS DATE)"
  }
  // Exact, case-preserving text equality. Unquoted field-to-field
  // comparisons, multiword labels and missing values require clarification.
  if(!text.test(column.type)||!['=','<>'].includes(op))return
  if(!quoted&&(!/^[\p{L}\p{N}_-]+$/u.test(v)||/^(?:null|empty|missing|blank|none|ריק|חסר|-)$/iu.test(v)||
    columns.some(c=>normalize(c.name)===normalize(v))))return
  return "'"+v.replaceAll("'","''")+"'"
}

const comparison=/(?:>=|<=|<>|!=|>|<|=)|(?<=\s)(?:exceeds|greater than|more than|above|over|less than|below|under|at least|at most|equals|equal to|is not|is|מעל|מתחת|לפחות|שווה ל|שווה|הוא|היא|לכל היותר)(?=\s)/iu
function predicate(s:string,columns:DataColumn[]){
  const input=mask(s)
  const missing=input.match(/\s+(?:is (not )?null|(לא )?חסר(?:ה)?)$/iu)
  const m=missing??input.match(comparison)
  if(!m)return
  const col=resolve(columns,s.slice(0,m.index))
  if(!col||!scalar(col))return
  const key=quote(col.name)
  if(missing)return {key,sql:key+(missing[1]||missing[2]?' IS NOT NULL':' IS NULL'),raw:s,
    bound:{column:col.name,op:missing[1]||missing[2]?'not_null':'is_null',value:''}}
  const op=operators.get(normalize(m[0]))??m[0]
  const v=literal(s.slice(m.index!+m[0].length).trim(),col,op,columns)
  if(v!==undefined)return {key,sql:key+' '+op+' '+v,raw:s,
    bound:{column:col.name,op:op==='<>'?'!=':op,value:text.test(col.type)?v.slice(1,-1).replaceAll("''","'"):
      col.type==='DATE'?v.slice(6,16):v},
    direction:op==='>'||op==='>='?'lower':op==='<'||op==='<='?'upper':undefined}
}

function predicates(where:string,columns:DataColumn[]){
  const parts=splitWords(where,/\s+(?:and|וגם)\s+/giu)
  if(parts.length>8)return
  const values=parts.map(s=>predicate(s,columns))
  if(values.every(v=>!!v))return values
}

// For "and where ...", a changed equality can replace an earlier equality
// on the same field. Never remove a condition on a different field or
// silently replace one end of a range.
export function refineWhere(old:string,next:string,columns:DataColumn[],conjunction=false){
  const previous=predicates(old,columns),current=predicates(next,columns)
  if(!previous||!current)return
  const kept:string[]=[]
  for(const p of previous){
    const changes=current.filter(v=>v.key===p.key)
    // An explicit conjunction can add the opposite end of a range.
    // Never infer that a new lower (or upper) bound replaces an old one.
    const complementary=conjunction&&p.direction&&changes.length===1&&changes[0].direction&&
      p.direction!==changes[0].direction
    if(!changes.length||complementary)kept.push(p.raw)
    else if(!changes.some(v=>v.sql===p.sql)&&!(p.sql.startsWith(p.key+' = ')&&
      changes.length===1&&changes[0].sql.startsWith(p.key+' = ')))return
  }
  return [...kept,next].join(' and ')
}

export type Population={by:string[],filters:string[],bound:{column:string,op:string,value:string}[]}
export function population(parts:Portions,columns:DataColumn[]):Population|undefined{
  const by:string[]=[]
  if(parts.by)for(const field of splitWords(parts.by,/,|\s+(?:and|וגם)\s+/giu)){
    const col=resolve(columns,field)
    if(!col||!scalar(col)||by.includes(col.name)||by.length===4)return
    by.push(col.name)
  }
  const filters=parts.where?predicates(parts.where,columns):[]
  if(filters)return {by,filters:filters.map(p=>p.sql),bound:filters.map(p=>p.bound)}
}
