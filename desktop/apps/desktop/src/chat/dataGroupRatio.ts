// Exact ratios of column totals across a small, fully captured set of records.
// Ambiguous bindings, missing reports and unsupported filters go back to the
// ordinary planner. Never infer a rate from the mean of the individual rates.
import {maxDataCitations,type DataBundle,type DataCitation} from './dataTypes'
import type {Locale} from './kinds'

type Row=DataBundle['records'][number]['rows'][number]
type Group={key:string,used:bigint,base:bigint,rows:Row[]}
type Answer={content:string,citations:DataCitation[],formula:string,ratioQuestion:string,
  values:{label:string,value:string}[],operations:number}

const field=(s:string)=>s.normalize('NFKC').replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu,' ').trim()
const safe=(s:string)=>/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,79}$/u.test(s)
const mentioned=(q:string,s:string)=>(' '+q+' ').includes(' '+s+' ')
const daily=/\b(?:daily|days?|dates?)\b|תאריך|יומי|(?:^| )[בלכמ]?יום(?: |$)/
const when=/^(?:(?:service|stay|report|usage|business|record|check in|activity|booking) )?(?:day|date)$|^(?:תאריך|יום)(?: (?:ה?שירות|ה?פעילות|ה?דיווח|ה?שהייה))?$/
const consumption=/(?:^| )(?:occupied|utili[sz]ed|used|consumed|in use|usage|ש?נוצלו|מנוצל(?:ים|ות)?|תפוס(?:ים|ות)?|מאויש(?:ים|ות)?|ש?אוישו)(?: |$)/
const capacity=/(?:^| )(?:reserved|booked|capacity|total|purchased|ordered|ש?הוזמנו|קיבולת|שמורות|שמורים|מוזמנ(?:ים|ות)?)(?: |$)/
const statusName=/^(?:(?:report|record|booking) )?(?:status|state)$|^(?:מצב|סטטוס)(?: ה?רשומה)?$/
const closed=/^(?:closed|סגור(?:ה|ות|ים)?)$/
const units=/(?:^| )(?:beds?|מיטות|מיטה)(?: |$)/
const highest=/\b(?:highest|greatest|largest|maximum|max|peak)\b|ה?גבוה(?:ה)?|ה?מרבי(?:ת)?|ה?מקסימלי(?:ת)?|ה?שיא/i
const lowest=/\b(?:lowest|smallest|minimum|min)\b|ה?נמוך|ה?נמוכה|ה?מזערי(?:ת)?|ה?מינימלי(?:ת)?/i
const wordCounts=[
  ['one','אחד','אחת'],['two','שני','שתי'],['three','שלושה','שלוש','שלושת'],
  ['four','ארבעה','ארבע','ארבעת'],['five','חמישה','חמש','חמשת'],['six','שישה','שש','ששת'],
  ['seven','שבעה','שבע','שבעת'],['eight','שמונה','שמונת'],['nine','תשעה','תשע','תשעת'],
  ['ten','עשרה','עשר','עשרת'],['eleven'],['twelve']
]

const reportCount=/(?:^| )(\p{L}+|\d+) (?=(?:reports?|records?|entries|submissions?|ה?דיווחים|ה?רשומות)(?: |$))/gu
function countValue(token:string){
  return /^\d+$/.test(token)?Number(token):wordCounts.findIndex(list=>list.includes(token)||
    /^[בכלמ]/.test(token)&&list.includes(token.slice(1)))+1
}
function requiredCount(q:string){
  let n=0
  for(const match of q.matchAll(reportCount)){
    const v=countValue(match[1])
    if(!v)continue
    if(!Number.isSafeInteger(v)||n&&n!==v)return -1
    n=v
  }
  return n
}

type Slice={mode:'date'|'compare'|'range',a:string,b:string}
// Only unambiguous calendar dates are resolved locally. Never strip arbitrary
// dates from a question and then rank an unrestricted collection.
function splitDates(q:string):{rest:string,slice?:Slice}|undefined{
  const dates=q.match(/\d{4}-\d\d-\d\d/g)
  if(!dates)return {rest:q}
  if(dates.length>2||!dates.every(calendarDay))return
  const [a,b=a]=dates
  const rest=q.replace(/\d{4}-\d\d-\d\d/g,'@')
  if(q.includes('@'))return
  if(dates.length===1){
    const on=/(?:^|\s)(?:(?:on|for|day|date|בתאריך|ביום|ליום|לתאריך)\s+|[בל][-־]?\s*)?@(?=$|[?!,.\s])/i
    if(!on.test(rest))return
    return {rest:rest.replace(on,' '),slice:{mode:'date',a,b}}
  }
  const range=/(?:^|\s)(?:between\s+@\s+and\s+@|from\s+@\s+(?:through|to)\s+@|בין\s+@\s+(?:לבין\s+|[לו][-־]?\s*)@|מ[-־]?\s*@\s+עד\s+@)(?=$|[?!,.\s])/i
  const pair=/(?:^|\s)(?:(?:on|for|בתאריך|ביום)\s+|ב[-־]?\s*)?@\s+(?:(?:vs\.?|versus|and|to|with|לעומת|מול)\s+|[ול][-־]?\s*)@(?=$|[?!,.\s])/i
  const between=range.test(rest)
  if(!between&&!pair.test(rest))return
  const compare=!between||/\b(?:compare|comparison|difference|change)\b|השוו|השווא|הפרש|שינוי/i.test(rest)
  if(compare?a===b:a>b)return
  return {rest:rest.replace(between?range:pair,' '),slice:{mode:compare?'compare':'range',a,b}}
}

function resolveQuestion(question:string,prior?:string){
  if(!prior||prior.length>6000)return question
  const request=splitDates(question),previous=splitDates(prior)
  if(!request||!previous)return
  const short=field(request.rest)
  const previousDaily=daily.test(field(previous.rest))||!!previous.slice
  // Rebind the earlier request to current records, never to an earlier answer.
  // A follow-up has to match in full so an extra condition cannot disappear.
  const query=short.replace(/^(?:and |ו(?=מה |ה))/,'')
    .replace(/^(?:what (?:about|was|is)|how about|מה (?:לגבי|עם|היה)) /,'')
    .replace(/^(?:compare|השווה|השווי|השוו)(?: את)?(?: |$)/,'')
    .replace(/^the /,'')
  const rank=query.match(/^(?:(?:ה?שיעור )?ה?(?:ניצול|תפוסה)(?: היומי)? )?(highest|lowest|maximum|minimum|ה?גבוהה?|ה?נמוך|ה?נמוכה|ה?מרבי|ה?מזערי)(?: one| ביותר| (?:daily )?(?:utili[sz]ation|usage|occupancy)(?: rate| percentage)?)?$/)
  if(rank&&(!request.slice||request.slice.mode==='range')){
    if(highest.test(prior)===lowest.test(prior)||!previousDaily&&(daily.test(query)||request.slice))return
    const base=request.slice?previous.rest:prior
    const adjusted=base.replace(highest.test(base)?highest:lowest,highest.test(rank[1])?'highest':'lowest')
    return request.slice?adjusted+' between '+request.slice.a+' and '+request.slice.b:adjusted
  }
  if(request.slice&&/^(?:and|how about|what about|מה לגבי|מה עם|(?:daily )?(?:utili[sz]ation|usage|occupancy)(?: rate| percentage)?|(?:ה?שיעור )?ה?(?:ניצול|תפוסה)(?: היומי)?)?$/.test(query)){
    if(!previousDaily)return
    const {mode,a,b}=request.slice
    if(mode==='range')return previous.rest+' between '+a+' and '+b
    return previous.rest.replace(highest,'').replace(lowest,'').trim()+' on '+a+(mode==='compare'?' vs '+b:'')
  }
  // Longer continuations may change the population, filters or date bounds.
  // Defer these instead of retrying without the prior constraints.
  if(/^(?:and |how about |what about |ומה |וה)/.test(short))return
  return question
}

// This path can prove a single ratio, one grouping dimension and a closed
// status condition. Any remaining qualifier belongs to the full planner.
const vocabulary=new Set((
  'a an the what which was is are were had has have on day days daily date dates overall utilization utilisation usage occupancy '+
  'rate rates ratio percent percentage highest greatest largest maximum max peak lowest smallest minimum min closed '+
  'report reports records entries submissions archive archived for all across each every of in at by per and to '+
  'find show give return me please calculate compute compare comparison difference change as sum sums total totals both divide divided '+
  'occupied reserved booked used capacity beds together combined '+
  'מה מהו מהי מהם איזה איזו יום ימים תאריך יומי יומית היה הייתה היו נמדד נרשם שיעור אחוז יחס ניצול תפוסה '+
  'גבוה גבוהה מרבי מרבית מקסימלי מקסימלית שיא נמוך נמוכה מזערי מזערית מינימלי מינימלית יותר ביותר '+
  'דיווח דיווחים רשומות רשומת קבצים ארכיון סגורים סגורות עבור לפי בכל כל את רק גם יחד '+
  'מצא חשב הצג תן השווה השווי השוו השוואה שינוי הפרש סך הכל כולל סכום סכומים חלק מתוך הוזמנו אוישו נוצלו מיטות'
).split(' '))
function knownScope(q:string,fields:string[]){
  let rest=' '+q.replace(reportCount,(m,t)=>countValue(t)>0?' ':m)
    .replace(/(?:^| )(?:שני ה?סכומים|two (?:totals|sums))(?= |$)/gu,' ')+' '
  for(const name of [...fields].sort((a,b)=>b.length-a.length))rest=rest.replaceAll(' '+name+' ',' ')
  return rest.split(' ').every(w=>!w||vocabulary.has(w)||/^[ובכלמהש]/u.test(w)&&
    (vocabulary.has(w.slice(1))||vocabulary.has(w.replace(/^ו?[בכלמהש]ה?/u,''))))
}

function bindings(columns:string[],question:string){
  const parsed=splitDates(question)
  if(!parsed)return
  const {rest:metric,slice}=parsed
  const q=field(metric),names=columns.map(field)
  if(!q||!columns.every(safe)||new Set(names).size!==columns.length)return
  const high=highest.test(q),low=lowest.test(q)
  const ranking=!slice||slice.mode==='range'
  if(ranking?high===low:high||low)return
  // An unrepresented time range or subgroup would silently change the answer.
  if(/\b(?:average|mean|median|forecast|between|before|after|through|until|excluding|except|where|open|pending|weeks?|months?|quarters?|years?|weekly|monthly|yearly|since|last|weekends?|weekdays?|trend|chart|graph|export)\b|ממוצע|חציון|תחזית|למעט|מלבד|פתוח|ממתינ|חודש|שבוע|רבעון|אחרונ|לא כולל|לפני|אחרי|מאז|מגמה|תרשים|גרף|ייצוא/.test(q))return
  if(/(?:^| )(?:עד|בין|מיום|מתאריך|באזור|במחוז|בעיר)(?= |$)|\b(?:in|for) (?!the\b|each\b|all\b|every\b|closed\b)/.test(q))return
  if(/\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\b|ינואר|פברואר|מרץ|אפריל|מאי|יוני|יולי|אוגוסט|ספטמבר|אוקטובר|נובמבר|דצמבר/.test(q))return
  const count=requiredCount(q)
  if(count<0||q.split(' ').some(t=>/^\d+$/.test(t)&&(!count||t!==String(count))))return
  const indices=(matches:(s:string)=>boolean)=>names.flatMap((s,i)=>matches(s)?[i]:[])
  const explicit=(s:string)=>mentioned(q,s)
  const select=(matches:(s:string)=>boolean)=>{
    const candidates=indices(matches),named=candidates.filter(i=>explicit(names[i]))
    return named.length===1?named[0]:candidates.length===1?candidates[0]:-1
  }
  const used=select(s=>consumption.test(s)&&!/(?:^| )(?:rate|ratio|percent|pct)(?: |$)/.test(s))
  const base=select(s=>capacity.test(s)&&!consumption.test(s))
  const filter=/\bclosed\b|סגור/.test(q)
  const status=filter?select(s=>statusName.test(s)):-1
  if(used<0||base<0||filter&&status<0)return
  const utilization=/\b(?:utili[sz]ation|occupancy|usage)\b|ניצול|תפוסה/.test(q)
  const rate=/\b(?:rate|ratio|percent(?:age)?)\b|אחוז|שיעור/.test(q)||question.includes('%')
  if(!utilization&&!(rate&&explicit(names[used])&&explicit(names[base])))return
  const isDay=!!slice||daily.test(q)
  const key=isDay?select(s=>when.test(s)||explicit(s)&&/(?:^| )(?:date|day|תאריך)(?: |$)/.test(s)):
    select(s=>explicit(s)&&!consumption.test(s)&&!capacity.test(s)&&!statusName.test(s))
  if(key<0||new Set([key,used,base,status]).size!==4)return
  const beds=units.test(names[used])&&units.test(names[base])
  if(units.test(names[used])!==units.test(names[base])||units.test(q)&&!beds)return
  const rest=names.flatMap((_,i)=>[key,used,base,status].includes(i)?[]:[i])
  if(rest.some(i=>explicit(names[i])&&!statusName.test(names[i])))return
  if(!knownScope(q,[key,used,base,status].filter(i=>i>=0).map(i=>names[i])))return
  return {key,used,base,status,high,count,isDay,beds,rest,q,slice,ranking}
}

// The bounded data bundle carries the worker's exact decimal strings.
// A fixed grid makes both summation and ordering independent of row order.
const scale=10n**18n
function amount(s:string|null){
  const m=s?.match(/^(\d{1,38})(?:\.(\d{1,18}))?$/)
  if(m)return BigInt(m[1])*scale+BigInt((m[2]??'').padEnd(18,'0'))
}
function decimal(n:bigint){
  const tail=String(n%scale).padStart(18,'0').replace(/0+$/,'')
  return String(n/scale)+(tail?'.'+tail:'')
}
function points(used:bigint,base:bigint){
  const n=(used*10000n+base/2n)/base
  return String(n/100n)+'.'+String(n%100n).padStart(2,'0')
}
function percent(g:Group){
  return points(g.used,g.base)+'%'
}
// Compare unrounded fractions. Rounded percentages can be equal while the
// real rates differ, or their difference can be off by one hundredth.
function difference(first:Group,second:Group){
  const n=second.used*first.base-first.used*second.base
  const display=points(n<0n?-n:n,first.base*second.base)
  if(!n)return '0.00'
  if(display==='0.00')return n<0n?'−0.01 < Δ < 0':'0 < Δ < 0.01'
  return (n<0n?'−':'+')+display
}
function calendarDay(s:string){
  return /^\d{4}-\d\d-\d\d$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().startsWith(s)
}

export function groupRatio(bundle:DataBundle,question:string,locale:Locale,priorQuestion?:string):Answer|undefined{
  if(!bundle.complete||!bundle.records.length||question.length>6000)return
  const ratioQuestion=resolveQuestion(question,priorQuestion)
  if(!ratioQuestion||ratioQuestion.length>6000)return
  const columns=bundle.records[0].columns
  const b=bindings(columns,ratioQuestion)
  if(!b)return
  const {key,used,base,status,high,count,isDay,beds,slice,ranking}=b
  const files=new Map(bundle.sources.map(s=>[s.id,s]))
  if(files.size!==bundle.sources.length)return
  const groups=new Map<string,Group>(),seen=new Set<string>()
  let eligible=0
  for(const table of bundle.records){
    if(table.columns.length!==columns.length||table.columns.some((c,i)=>c!==columns[i]))return
    for(const row of table.rows){
      const v=row.values
      if(files.get(row.id)?.kind!=='table'||seen.has(row.id)||v.length!==columns.length)return
      seen.add(row.id)
      // A named region, product or other subgroup cannot be discarded just
      // because the same question also requests a daily rate.
      if(b.rest.some(i=>{
        const value=v[i]
        return value&&value.length<=80&&/\p{L}/u.test(value)&&mentioned(b.q,field(value))
      }))return
      if(status>=0){
        const state=v[status]
        if(!state?.trim())return
        if(!closed.test(field(state)))continue
      }
      const name=v[key]
      if(!name||!safe(name)||isDay&&!calendarDay(name))return
      if(slice&&(slice.mode==='range'?name<slice.a||name>slice.b:name!==slice.a&&name!==slice.b))continue
      const a=amount(v[used]),z=amount(v[base])
      if(a===undefined||z===undefined||a>z)return
      const group=groups.get(name)??{key:name,used:0n,base:0n,rows:[] as Row[]}
      group.used+=a
      group.base+=z
      group.rows.push(row)
      groups.set(name,group)
      eligible++
    }
  }
  if(!groups.size||bundle.sources.some(s=>/\.(?:jsonl?|ndjson)$/i.test(s.name)&&!seen.has(s.id)))return
  if(slice){
    const expected=slice.mode==='range'?1+(Date.parse(slice.b)-Date.parse(slice.a))/86400000:
      slice.mode==='compare'?2:1
    if(groups.size!==expected)return
  }
  const winners:Group[]=[]
  for(const g of groups.values()){
    if(!g.base||count&&g.rows.length!==count)return
    if(!ranking){winners.push(g);continue}
    const best=winners[0]
    const cmp=best?(g.used*best.base-best.used*g.base)*(high?1n:-1n):1n
    if(cmp>0n)winners.length=0
    if(cmp>=0n)winners.push(g)
  }
  // Preserve every winning row and every tie. Larger outputs need the
  // paginated analytical path instead of a shortened evidence list here.
  if(winners.reduce((n,g)=>n+g.rows.length,0)>maxDataCitations)return
  winners.sort((a,b)=>a.key.localeCompare(b.key))
  if(slice?.mode==='compare'&&winners[0].key!==slice.a)winners.reverse()
  const he=locale==='he',t=(en:string,hebrew:string)=>he?hebrew:en
  const citations:DataCitation[]=[],lines:string[]=[]
  const labels=[isDay?t('Date','תאריך'):columns[key],beds?t('Occupied beds','מיטות מאוישות'):columns[used],
    beds?t('Reserved beds','מיטות שהוזמנו'):columns[base],t('Utilization','שיעור ניצול')]
  const heading=!ranking?labels[3]:high?t('Highest utilization','שיעור הניצול הגבוה ביותר'):t('Lowest utilization','שיעור הניצול הנמוך ביותר')
  const first=winners[0]
  const comparison=slice?.mode==='compare'
  const delta=comparison?difference(first,winners[1]):''
  if(comparison)lines.push(t('Change in percentage points','שינוי בנקודות אחוז')+' · **\u2066'+delta+'\u2069**')
  for(const g of winners){
    const refs=g.rows.map(({id,values})=>{
      const evidence=[key,used,base,status].filter(i=>i>=0).map(i=>columns[i]+' = '+values[i]).join(' · ')
      citations.push({id,name:files.get(id)!.name,location:'JSON · '+g.key,text:evidence})
      return '[S'+citations.length+']'
    })
    lines.push(heading+' · **'+g.key+'** · **'+percent(g)+'**',
      labels[1]+' · **'+decimal(g.used)+'**  /  '+labels[2]+' · **'+decimal(g.base)+'**',
      (isDay?t('Reports for this day','דיווחים ביום זה'):t('Reports in this group','דיווחים בקבוצה'))+
        ' · '+g.rows.length+'  '+refs.join(' '))
  }
  const scope=status>=0?t('Closed reports','דיווחים סגורים'):t('Reports','דיווחים')
  const interval=slice?.mode==='range'?slice.a+' – '+slice.b:''
  lines.push(scope+' · '+eligible+'  ·  '+(isDay?t('Days','ימים'):t('Groups','קבוצות'))+' · '+groups.size+
    (interval?'  ·  \u2066'+interval+'\u2069':''))
  const values=comparison?[...winners.map(g=>({label:g.key,value:percent(g)})),{label:t('Percentage points','נקודות אחוז'),value:delta}]:
    winners.length===1?[first.key,decimal(first.used),decimal(first.base),percent(first)].map((value,i)=>({label:labels[i],value})):
    [{label:t('Tied groups','קבוצות בתיקו'),value:String(winners.length)},{label:labels[3],value:percent(first)}]
  const formula=(ranking?high?'MAX':'MIN':'')+'(100 × SUM('+columns[used]+') / SUM('+columns[base]+')) · '+columns[key]+
    (slice?' · '+(interval||winners.map(g=>g.key).join(' → ')):'')+
    (status>=0?' · '+columns[status]+' = '+t('closed','סגור'):'')+
    (comparison?' · 100 × ('+decimal(winners[1].used)+' / '+decimal(winners[1].base)+' − '+decimal(first.used)+' / '+decimal(first.base)+') ≈ '+delta:
    winners.length===1?' · '+decimal(first.used)+' / '+decimal(first.base)+' ≈ '+percent(first):'')
  return {content:lines.join('\n\n'),citations,formula,values,operations:groups.size,ratioQuestion}
}
