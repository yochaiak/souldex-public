import type {DataColumn,DataStep} from './dataTypes'
import {quote,resolve,scalar,splitWords,type Population} from './dataExactScope'

function ensure(ok:unknown):asserts ok{
  if(!ok)throw Error('data_verification')
}

// One row per distinct tuple, then a bounded scalar receipt. Group the
// actual keys, never a concatenation or digest that can collide. An
// incomplete composite key cannot be counted as a duplicate identifier.
export type DuplicateKeys={names:string[],filters:string[],list?:boolean}
export function duplicateCheck(text:string,fields:DataColumn[],scope:Population,table:string){
  if(scope.by.length)return
  const list=/^(?:please )?(?:show(?: me)?|list|identify|find) (?:the )?(?:all )?(?:duplicates|duplicate (?:keys|values|ids|identifiers)|repeated (?:keys|values)) (?:in|for|on) (.+)$/iu.exec(text)?.[1]??
    /^which (?:keys|values|ids|identifiers) (?:in|for) (.+?) (?:are (?:duplicated|duplicates|repeated)|appear more than once)$/iu.exec(text)?.[1]??
    /^(?:הצג|הציגו|הראי|הראה|מצא|מצאי) (?:לי )?(?:את )?(?:כל )?(?:ה)?(?:כפילויות|ערכים (?:ה)?כפולים) ב(?:שדה |עמודה |עמודות |שדות |[־-] ?| ?)(.+)$/u.exec(text)?.[1]
  const raw=list??/^(?:please )?(?:check(?: for)?|audit|count|how many|are there(?: any)?) (?:the )?(?:duplicates|duplicate (?:keys|values|ids|identifiers)|repeated (?:keys|values)) (?:are there )?(?:in|for|on) (.+)$/iu.exec(text)?.[1]??
    /^(?:check|audit) (.+?) for duplicates$/iu.exec(text)?.[1]??
    /^(?:כמה (?:כפילויות|ערכים כפולים) (?:יש )?|(?:האם )?יש כפילויות |(?:בדוק|בדקי|ספור|ספרי) (?:אם יש )?כפילויות )ב(?:שדה |עמודה |עמודות |שדות |[־-] ?| ?)(.+)$/u.exec(text)?.[1]
  if(!raw)return
  const names:string[]=[]
  for(const part of splitWords(raw,/,|\s+(?:and|וגם)\s+/giu)){
    const col=resolve(fields,part)
    if(!col||!scalar(col)||names.includes(col.name)||names.length>=8)return
    names.push(col.name)
  }
  const keys=names.map(name=>table+'.'+quote(name))
  const present=keys.map(k=>k+' IS NOT NULL').join(' AND ')
  const source=' FROM '+table+(scope.filters.length?' WHERE '+scope.filters.join(' AND '):'')
  if(list){
    // Windows run over duplicate groups. TOP N limits the returned keys
    // only after exact totals over all groups. This also avoids a second
    // source scan to count the remainder of an unbounded result.
    const fields=keys.map((key,i)=>key+' AS key_'+(i+1))
    const sql='SELECT '+fields.join(', ')+', count(*) AS occurrences, count(*) OVER () AS repeated_keys, '+
      'sum(count(*)) OVER () AS shared_rows FROM '+table+' WHERE '+[...scope.filters,present].join(' AND ')+
      ' GROUP BY '+keys.join(', ')+' HAVING count(*) > 1 ORDER BY count(*) DESC, '+keys.join(', ')+' LIMIT 100'
    if(new TextEncoder().encode(sql).length>8000)return
    return {keys:{names,filters:scope.filters,list:true},sql}
  }
  const grouped='SELECT '+present+' AS valid_key, count(*) AS freq'+source+' GROUP BY '+keys.join(', ')
  const totals=['coalesce(sum(freq),0)','coalesce(sum(freq) FILTER (WHERE NOT valid_key),0)',
    'count(*) FILTER (WHERE valid_key)','count(*) FILTER (WHERE valid_key AND freq = 1)',
    'count(*) FILTER (WHERE valid_key AND freq > 1)','coalesce(sum(freq) FILTER (WHERE valid_key AND freq > 1),0)',
    'coalesce(sum(freq - 1) FILTER (WHERE valid_key),0)']
  const sql='SELECT '+totals.map((x,i)=>x+' AS v'+(i+1)).join(', ')+' FROM ('+grouped+') AS frequencies'
  if(new TextEncoder().encode(sql).length>8000)return
  return {keys:{names,filters:scope.filters},sql}
}

export function duplicateAnswer(keys:DuplicateKeys,step:DataStep,total:bigint,he:boolean,suffix:string,code:(x:string)=>string){
  ensure(step.total==='1'&&step.rows.length===1&&step.rows[0].length===7&&
    step.columns.join(',')==='v1,v2,v3,v4,v5,v6,v7'&&step.columns.length===7&&
    !step.limited&&!step.approximate&&!step.preview&&!step.program&&!!step.sql)
  const values=step.rows[0].map(count)
  const [matched,missing,unique,singles,repeated,affected,extra]=values
  ensure(values.every(v=>v>=0n)&&matched<=total&&(keys.filters.length||matched===total)&&
    singles+repeated===unique&&singles+affected+missing===matched&&extra+unique+missing===matched&&
    affected>=repeated*2n&&(affected===0n)===(repeated===0n))
  const field=keys.names.map(code).join(' + ')
  return [
    (he?'מפתח':'Key')+' · '+field,
    ...(keys.filters.length?[(he?'תנאים':'Filters')+' · '+keys.filters.map(code).join(he?' וגם ':' and ')]:[]),
    (he?'שורות תואמות':'Matching rows')+' · '+matched+' / '+total+suffix,
    (he?'מפתחות שונים שחוזרים יותר מפעם אחת':'Distinct keys appearing more than once')+' · **'+repeated+'**'+suffix,
    (he?'כל השורות עם מפתח חוזר':'Rows sharing a repeated key')+' · **'+affected+'**'+suffix,
    (he?'חזרות מעבר למופע הראשון':'Extra occurrences beyond the first')+' · **'+extra+'**'+suffix,
    (he?'שורות שהוחרגו בגלל ערך NULL במפתח':'Rows excluded for a NULL key field')+' · '+missing+suffix
  ].join('\n\n')
}

function count(value:unknown){
  ensure(typeof value==='string'&&/^(?:0|[1-9]\d{0,38})$/.test(value))
  return BigInt(value)
}

export function duplicateList(keys:DuplicateKeys,step:DataStep,total:bigint,he:boolean,suffix:string,code:(x:string)=>string){
  const order=[...keys.names.map((_,i)=>'key_'+(i+1)),'occurrences','repeated_keys','shared_rows']
  ensure(step.columns.length===order.length&&step.columns.every((v,i)=>v===order[i])&&
    !step.approximate&&!step.preview&&!step.program&&!!step.sql)
  const {rows}=step,width=keys.names.length,n=count(step.total)
  const returned=BigInt(rows.length)
  ensure(n<=100n&&n>=returned&&(step.limited||returned===n)&&(!n||returned>0n))
  const groups=n?count(rows[0][width+1]):0n
  const shared=n?count(rows[0][width+2]):0n
  ensure(n===(groups>100n?100n:groups)&&groups*2n<=shared&&shared<=total)
  const seen=new Set<string>(),display:string[]=[]
  let sum=0n,previous=shared,space=16000
  let clipped=false
  for(const row of rows){
    ensure(row.length===order.length&&count(row[width+1])===groups&&count(row[width+2])===shared)
    const times=count(row[width])
    ensure(times>=2n&&times<=previous)
    previous=times
    sum+=times
    const values=row.slice(0,width)
    ensure(values.every((x):x is string=>typeof x==='string'))
    // A truncated key can silently combine unrelated records. Never
    // identify it from a displayed prefix, even on a stored turn.
    if(values.some(v=>v.endsWith('…')&&Array.from(v).length>=1000)){
      ensure(step.limited)
      clipped=true
      continue
    }
    const id=JSON.stringify(values)
    ensure(!seen.has(id))
    seen.add(id)
    const value=values.map(code).join(' + ')
    if((space-=value.length+50)<0)continue
    display.push('- '+value+' · **'+times+'**'+suffix)
  }
  const remaining=groups-returned
  ensure(sum+2n*remaining<=shared&&shared<=sum+previous*remaining)
  const partial=step.limited||clipped||returned!==groups
  const lines=[
    (he?'מפתח':'Key')+' · '+keys.names.map(code).join(' + '),
    ...(keys.filters.length?[(he?'תנאים':'Filters')+' · '+keys.filters.map(code).join(he?' וגם ':' and ')]:[]),
    he?'מפתחות עם ערך NULL אינם נכללים.':'Keys containing a SQL NULL are excluded.',
    (he?'מפתחות חוזרים':'Repeated keys')+' · **'+groups+'**'+suffix,
    (he?'שורות עם מפתח חוזר':'Rows sharing a repeated key')+' · **'+shared+'**'+suffix
  ]
  if(groups)lines.push((he?'מפתחות ומספר מופעים':'Keys and occurrence counts')+' · '+display.length+' / '+groups+suffix)
  if(display.length)lines.push(display.join('\n'))
  if(partial)lines.push(he?'רשימה חלקית. צמצמו את התנאים כדי לבדוק מפתחות נוספים.':
    'Partial list. Narrow the filters to inspect additional keys.')
  else if(display.length<rows.length)lines.push(he?'הרשימה המלאה זמינה בפירוט החישוב.':'The full list is in the calculation details.')
  return {text:lines.join('\n\n'),partial}
}
