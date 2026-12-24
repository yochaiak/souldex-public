// Rules that connect the columns of one table, as proven by the native search
// and evaluated again by the worker. A receipt is shown only when every listed
// row still satisfies its own arithmetic, so a damaged history shows nothing.
import {dataCount} from './dataDisplay'
import type {DataReceipt} from './dataTypes'
import type {Locale} from './kinds'

export type RuleKind='equal'|'parts'|'sum'|'product'|'span'|'rate'|'offset'|'weighted'
/** denominator * target = sum(n * product of columns) + constant. */
export type RuleForm={kind:RuleKind,target:number,terms:{columns:number[],n:string}[],constant:string,denominator:string,blank:boolean}
/** Rules of an earlier answer. Columns are positions in the table itself. */
export type GivenRules={file:string,sheet:string,columns:number[],rules:RuleForm[]}
export type RulesPlan={focus:'check'|'explain',show:'rules'|'rows'|'equal',offset:number,
  file:string,sheet:string,columns:string,given:GivenRules|null}
export type RuleRow={row:number,label:string,expected:string,difference:string,values:(string|null)[],near?:string|null}
/** One more column of the file that holds exactly the difference in most of
 *  the rows that disagree. `near` in a row is its value there. */
export type MissingPart={index:number,name:string,letter:string,rows:number,sign:1|-1}
export type TableRule=RuleForm&{checked:number,disagree:number,similar:number,
  proof:{kind:'unique'|'restated'|'neighbours'|'open',rival:number|null},
  used:number[],rows:RuleRow[],widest:{row:number,difference:string}|null,digest:string,near:MissingPart|null}
export type RuleColumn={index:number,name:string,letter:string,kind:'number'|'time'|'clock'|'compact'|'written'|'day_first',
  scale:number,base:number,role:string,missing:number,odd:number,tails:number,stored:number,percent?:boolean}
export type RuleReason='text'|'empty'|'constant'|'id'|'counter'|'precision'|'large'|'order'|'limit'
export type RulesStatus='found'|'none'|'few'|'columns'|'sheet'|'empty'|'choose'|'unsupported'
export type RulesProof={owner:string,status:RulesStatus,files?:string[],fileCount?:number,file?:string,name?:string,
  sheets?:{name:string,rows:number}[],sheetCount?:number,sheet?:string,rows?:number,total?:number,header?:number,hidden?:number,
  width?:number,wide?:boolean,unknownSheet?:boolean,named?:{name:string,columns:number[]}[],unknown?:string[],columns?:RuleColumn[],
  unit?:'day'|'second',left?:Partial<Record<RuleReason,number>>,omitted?:{index:number,name:string,why:RuleReason}[],
  label?:{index:number,name:string}|null,equal?:number,searched?:number,within?:boolean,weak?:number,
  coverage?:{combinations:number,examined:number,excluded:number,sparse:number,largest:number,steady:number,rows:number,timedOut:boolean},
  available?:number,partial?:boolean,rules?:TableRule[]}
/** A proof about a table that was read, with everything needed to show it. */
export type TableRules=RulesProof&Required<Pick<RulesProof,'file'|'name'|'sheets'|'sheetCount'|'sheet'|'rows'|'total'|'header'|'width'|
  'named'|'unknown'|'columns'|'unit'|'left'|'omitted'|'available'|'rules'>>&{status:'found'|'none'|'few'|'columns'}

// Exact arithmetic -----------------------------------------------------------

type Ratio=[bigint,bigint]
const decimal=/^-?(?:0|[1-9]\d{0,59})(?:\.\d{1,59})?$/u
const fraction=/^-?[1-9]\d{0,79}\/[1-9]\d{0,39}$/u
const gcd=(a:bigint,b:bigint):bigint=>{while(b)[a,b]=[b,a%b];return a<0n?-a:a}
function ratio(text:unknown):Ratio|undefined{
  if(typeof text!=='string')return
  if(fraction.test(text)){
    const [n,d]=text.split('/').map(BigInt)
    return [n,d]
  }
  if(!decimal.test(text))return
  const [whole,part='']=text.split('.')
  return [BigInt(whole+part),10n**BigInt(part.length)]
}
const add=(a:Ratio,b:Ratio):Ratio=>[a[0]*b[1]+b[0]*a[1],a[1]*b[1]]
const multiply=(a:Ratio,b:Ratio):Ratio=>[a[0]*b[0],a[1]*b[1]]
const negate=(a:Ratio):Ratio=>[-a[0],a[1]]
const equal=(a:Ratio,b:Ratio)=>a[0]*b[1]===b[0]*a[1]
const size=(a:Ratio):Ratio=>[a[0]<0n?-a[0]:a[0],a[1]]
const less=(a:Ratio,b:Ratio)=>a[0]*b[1]<b[0]*a[1]
const zero:Ratio=[0n,1n]

/** The rule's own value for one listed row, or nothing when it cannot have one. */
function evaluate(r:TableRule,row:RuleRow){
  const at=(c:number)=>row.values[r.used.indexOf(c)]
  const value=(c:number)=>at(c)===null&&r.blank?zero:ratio(at(c))
  const target=ratio(at(r.target)),constant=ratio(r.constant),below=ratio(r.denominator)
  if(!target||!constant||!below)return
  let total=constant
  for(const {columns,n} of r.terms){
    let part=ratio(n)
    for(const c of columns){
      const v=value(c)
      if(!part||!v)return
      part=multiply(part,v)
    }
    total=add(total,part!)
  }
  const expected:Ratio=[total[0]*below[1],total[1]*below[0]]
  return {expected,difference:add(target,negate(expected))}
}

// Validation -----------------------------------------------------------------

const kinds=['equal','parts','sum','product','span','rate','offset','weighted']
const columnKinds=['number','time','clock','compact','written','day_first']
const reasons=['text','empty','constant','id','counter','precision','large','order','limit']
const whole=(v:unknown,max=2**32):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=max
const words=(v:unknown,max=200):v is string=>typeof v==='string'&&v.length<=2*max&&!/[\p{Cc}]/u.test(v)
const list=(v:unknown,max:number):v is unknown[]=>Array.isArray(v)&&v.length<=max
const integer=(v:unknown,digits:number)=>typeof v==='string'&&new RegExp(`^-?[1-9]\\d{0,${digits-1}}$`,'u').test(v)
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b)

function validColumn(c:RuleColumn){
  return !!c&&whole(c.index)&&words(c.name)&&/^[A-Z]{1,6}$/u.test(c.letter)&&columnKinds.includes(c.kind)&&whole(c.scale,12)&&
    typeof c.role==='string'&&[c.missing,c.odd,c.tails,c.stored].every(n=>whole(n))
}
function validRule(p:TableRules,r:TableRule,listed:number){
  const width=p.columns.length
  const inside=(c:unknown)=>whole(c,width-1)
  if(!r||!kinds.includes(r.kind)||!inside(r.target)||!list(r.terms,64)||!r.terms.length||
    !r.terms.every(t=>t&&list(t.columns,2)&&t.columns.length>0&&t.columns.every(inside)&&integer(t.n,7))||
    typeof r.constant!=='string'||!decimal.test(r.constant)||!integer(r.denominator,7)||r.denominator.startsWith('-')||typeof r.blank!=='boolean')return false
  const used=[...new Set([r.target,...r.terms.flatMap(t=>t.columns)])].sort((a,b)=>a-b)
  if(!same(used,r.used)||r.terms.some(t=>t.columns.length===1&&t.columns[0]===r.target))return false
  const follow=r.checked-r.disagree,{kind,rival}=r.proof??{}
  if(!whole(r.checked,p.rows)||!whole(r.disagree,r.checked)||!whole(r.similar)||!/^[a-f0-9]{64}$/u.test(r.digest)||
    !(kind==='open'?rival===null:['unique','restated','neighbours'].includes(kind)&&whole(rival)&&rival<follow))return false
  if(!list(r.rows,Math.min(listed,r.disagree))||!!r.widest!==!!r.disagree)return false
  let last=p.header,most=zero
  for(const row of r.rows){
    const stated=row&&[ratio(row.expected),ratio(row.difference)]
    if(!stated||!stated[0]||!stated[1]||!whole(row.row)||row.row<=last||!words(row.label,80)||
      !list(row.values,used.length)||row.values.length!==used.length)return false
    const found=evaluate(r,row)
    if(!found||!equal(found.expected,stated[0])||!equal(found.difference,stated[1])||!stated[1][0])return false
    if(less(most,size(stated[1])))most=size(stated[1])
    last=row.row
  }
  if(!validPart(p,r))return false
  if(!r.widest)return true
  const widest=ratio(r.widest.difference)
  if(!whole(r.widest.row)||!widest||!widest[0]||less(size(widest),most))return false
  const shown=r.rows.find(row=>row.row===r.widest!.row)
  return shown?equal(ratio(shown.difference)!,widest):r.rows.length<r.disagree
}
/** The listed rows must bear out what is said about the column. */
function validPart(p:TableRules,r:TableRule){
  const near=r.near
  if(near===null)return r.rows.every(row=>row.near===undefined)
  if(!near||!whole(near.index)||!words(near.name)||!/^[A-Z]{1,6}$/u.test(near.letter)||near.sign!==1&&near.sign!==-1||
    !whole(near.rows,r.disagree)||2*near.rows<=r.disagree||r.used.some(c=>p.columns[c].index===near.index)||
    r.rows.some(row=>row.near!==null&&!ratio(row.near)))return false
  const equals=r.rows.filter(row=>row.near!==null&&equal(multiply(ratio(row.near)!,[BigInt(near.sign),1n]),ratio(row.difference)!)).length
  return equals<=near.rows&&r.rows.length-equals<=r.disagree-near.rows
}
/** An earlier rule must come back with the same form on the same columns. */
function restated(p:TableRules,given:GivenRules){
  const place=(c:number)=>p.columns[c].index
  const form=(r:RuleForm,at:(c:number)=>number)=>[r.kind,at(r.target),r.terms.map(t=>[t.columns.map(at),t.n]),r.constant,r.denominator,r.blank]
  return given.file===p.file&&given.rules.length===p.rules.length&&
    given.rules.every((r,i)=>same(form(r,c=>given.columns[c]),form(p.rules[i],place)))
}

/** The checked proof of a receipt, or nothing. */
export function verifiedRules(d:DataReceipt|undefined,owner?:string):RulesProof|undefined{
  const p=d?.verification?.rules,plan=d?.plan.rules
  if(!d||!p||!plan||d.plan.kind!=='rules'||!owner||p.owner!==owner||d.columns.length||d.rows.length||d.citations.length||
    d.approximate||d.cached||d.sql||!whole(d.elapsedMs))return
  try{
    if(p.status==='choose'||p.status==='unsupported')return list(p.files,20)&&p.files.every(n=>words(n,512))&&whole(p.fileCount)&&
      p.fileCount>=p.files.length&&(p.status==='choose')===(p.fileCount>0)?p:undefined
    if(!words(p.name,512)||!same(d.sources,[p.name])||!list(p.sheets,40)||!p.sheets.every(s=>s&&words(s.name)&&whole(s.rows))||
      !whole(p.sheetCount)||p.sheetCount<p.sheets.length)return
    if(p.status==='sheet'||p.status==='empty')return p.rows===0&&(p.status==='sheet')===(p.unknownSheet===true)?p:undefined
    const t=p as TableRules
    if(!['found','none','few','columns'].includes(t.status)||!words(t.sheet)||!whole(t.rows,250_000)||!whole(t.total)||t.rows>t.total||
      d.complete!==(t.rows===t.total)||d.total!==String(t.total)||!whole(t.header)||!whole(t.width)||!['day','second'].includes(t.unit)||
      !list(t.columns,64)||!t.columns.every(c=>validColumn(c as RuleColumn))||t.columns.some((c,i)=>i>0&&c.index<=t.columns[i-1].index)||
      !list(t.named,16)||!t.named.every(n=>n&&words(n.name)&&list(n.columns,64)&&n.columns.every(c=>whole(c)))||
      !list(t.unknown,16)||!t.unknown.every(n=>words(n))||
      !list(t.omitted,60)||!t.omitted.every(o=>o&&whole(o.index)&&words(o.name)&&reasons.includes(o.why))||
      !t.left||!Object.entries(t.left).every(([why,n])=>reasons.includes(why)&&whole(n)&&n>0)||
      t.label&&(!whole(t.label.index)||!words(t.label.name)))return
    if(t.status==='few'||t.status==='columns')return t.rules===undefined||!t.rules.length?t:undefined
    if(d.matched!==String(t.rows)||!whole(t.available)||!list(t.rules,12)||(t.status==='found')!==!!t.rules.length||t.available<t.rules.length)return
    const listed=plan.show==='rows'?200:plan.show==='rules'?10:0
    if(!t.rules.every(r=>validRule(t,r,listed)))return
    if(plan.given)return restated(t,plan.given)?t:undefined
    const c=t.coverage
    if(typeof t.within!=='boolean')return
    return c&&[t.equal,t.searched,t.weak,c.combinations,c.examined,c.excluded,c.sparse,c.steady,c.rows].every(n=>whole(n))&&whole(c.largest,4)&&
      c.examined<=c.combinations&&t.searched!<=t.rows&&c.rows<=t.rows&&typeof c.timedOut==='boolean'?t:undefined
  }catch{/* A malformed saved proof has no meaning. */}
}
/** Whether a table was read and compared. */
export const compared=(p:RulesProof|undefined):p is TableRules=>p?.status==='found'||p?.status==='none'
export const hasRules=(d:DataReceipt|undefined)=>d?.plan.kind==='rules'||d?.verification?.rules!==undefined
export function rulesWarning(d:DataReceipt,locale:Locale,owner?:string){
  return !hasRules(d)||verifiedRules(d,owner)?undefined:locale==='he'?
    'תוצאות הבדיקה השמורות אינן עקביות. בקשו לבדוק שוב את הטבלה.':
    'The saved check is not consistent. Ask to check the table again.'
}

// Values ---------------------------------------------------------------------

const day=86_400n
const group=(digits:string)=>digits.replace(/\B(?=(\d{3})+$)/gu,',')
function grouped(text:string){
  const [,sign,integers,part='']=/^(-?)(\d+)(\.\d+)?$/u.exec(text)??[]
  return integers===undefined?text:sign+group(integers)+part
}
/** Amounts with cents keep both decimals, as people write them. */
function amount(text:string,cents:boolean){
  const part=text.split('.')[1]??''
  return grouped(cents&&part.length<2&&/^-?\d+(?:\.\d)?$/u.test(text)?text+(part?'':'.')+'0'.repeat(2-part.length):text)
}
/** Up to `places` decimals of an exact value, marked when digits are missing. */
function rounded([n,d]:Ratio,places:number){
  const scale=10n**BigInt(places),negative=n<0n
  const scaled=(negative?-n:n)*scale,near=(2n*scaled+d)/(2n*d)
  const digits=near.toString().padStart(places+1,'0'),at=digits.length-places
  const part=places?digits.slice(at).replace(/0+$/u,''):''
  return (near*d===scaled?'':'≈ ')+(negative&&near?'-':'')+group(digits.slice(0,at))+(part&&'.'+part)
}
const pad=(n:bigint)=>n.toString().padStart(2,'0')
function clock(seconds:bigint){
  const s=seconds<0n?-seconds:seconds
  return (seconds<0n?'-':'')+s/3600n+':'+pad(s/60n%60n)+(s%60n?':'+pad(s%60n):'')
}
function dateText(value:bigint,unit:bigint){
  const seconds=value*unit
  if(seconds<-6n*10n**10n||seconds>25n*10n**10n)return
  const text=new Date(Number(seconds)*1000).toISOString()
  return text.slice(0,10)+(seconds%day?' '+text.slice(11,text.slice(17,19)==='00'?16:19):'')
}
const unitOf=(p:TableRules)=>p.unit==='day'?day:1n
const timed=(p:TableRules,c:number)=>p.columns[c].kind!=='number'

/** A value of one column as a person would write it. */
export function shownValue(p:TableRules,c:number,text:string|null):string{
  if(text===null)return ''
  const {kind,percent,role,base}=p.columns[c],value=ratio(text)
  if(!value)return text
  if(kind==='number'){
    if(percent)return rounded(multiply(value,[100n,1n]),10)+'%'
    return text.includes('/')?rounded(value,Math.max(2,p.columns[c].scale)):role==='calendar'?text:amount(text,base===2)
  }
  if(value[0]%value[1])return '≈ '+(shownValue(p,c,String(value[0]/value[1])))
  const whole=value[0]/value[1]
  return kind==='clock'?clock(whole):dateText(whole,unitOf(p))??text
}
/** How far a value is from the rule, in the column's own terms. */
export function shownDifference(p:TableRules,c:number,text:string,locale:Locale){
  const {kind,percent,scale,base}=p.columns[c],value=ratio(text)
  if(!value)return text
  if(kind==='number')return percent?rounded(multiply(value,[100n,1n]),10)+'%':text.includes('/')?rounded(value,Math.max(2,scale)):amount(text,base===2)
  if(value[0]%value[1])return rounded(value,2)
  const seconds=value[0]/value[1]*unitOf(p)
  return kind==='clock'||seconds%day?clock(seconds):days(seconds/day,locale)
}
function days(n:bigint,locale:Locale){
  const one=n===1n||n===-1n
  return locale==='he'?(one?(n<0n?'-':'')+'1 יום':grouped(String(n))+' ימים'):grouped(String(n))+(one?' day':' days')
}
/** The same value for a spreadsheet: dates as text, numbers without grouping. */
function plainValue(p:TableRules,c:number,text:string|null){
  if(text===null)return ''
  return p.columns[c].kind==='number'?text:shownValue(p,c,text)
}

// Sentences ------------------------------------------------------------------

/** Text with names and values kept apart, so that each keeps its direction. */
export type Part=string|{name:string}|{value:string}|{strong:Part[]}|{formula:Part[]}
export type Paragraph=Part[]
const say=(n:number,locale:Locale)=>({value:dataCount(n,locale)})
const leftward=/[\u0590-\u08ff]/u
/** A value is written left to right unless it has Hebrew or Arabic words. */
export const valueDirection=(text:string)=>leftward.test(text)?undefined:'ltr' as const
/** A formula runs in the direction of its column names. */
export const formulaDirection=(parts:Part[])=>
  parts.some(p=>typeof p==='object'&&'name' in p&&leftward.test(p.name))?'rtl' as const:'ltr' as const

function flatten(parts:Part[],isolate:boolean):string{
  return parts.map(p=>{
    if(typeof p==='string')return p
    if('strong' in p)return flatten(p.strong,isolate)
    if('formula' in p)return isolate?(formulaDirection(p.formula)==='rtl'?'\u2067':'\u2066')+flatten(p.formula,isolate)+'\u2069':flatten(p.formula,isolate)
    if('name' in p)return isolate?'\u2068'+p.name+'\u2069':p.name
    return isolate&&/[^\d,.]/u.test(p.value)?(valueDirection(p.value)?'\u2066':'\u2068')+p.value+'\u2069':p.value
  }).join('')
}
export const paragraphsText=(paragraphs:Paragraph[],locale:Locale)=>paragraphs.map(p=>flatten(p,locale==='he')).join('\n\n')

const units:[bigint,string,string,string][]=[[7n*day,'weeks','בשבועות','שבועות'],[day,'days','בימים','ימים'],[3600n,'hours','בשעות','שעות'],
  [60n,'minutes','בדקות','דקות'],[1n,'seconds','בשניות','שניות']]
function finite([n,d]:Ratio){
  // A short decimal reads better than a fraction, and only when it is exact.
  const text=rounded([n,d],6)
  return text.startsWith('≈')?undefined:text
}
/** A weight as the words before and after its column. */
function weighed(weight:Ratio,factor:Part[]):Part[]{
  const g=gcd(weight[0],weight[1]),n=weight[0]/g,d=weight[1]/g
  if(n===1n&&d===1n)return factor
  const short=finite([n,d])
  if(n===1n&&(!short||d<=60n&&d%10n!==0n))return [...factor,' ÷ ',{value:grouped(String(d))}]
  return [{value:short??group(String(n))+'/'+group(String(d))},' × ',...factor]
}

/** The rule in the column names of the file. */
export function ruleFormula(p:TableRules,r:RuleForm,locale:Locale):Part[]{
  const he=locale==='he',name=(c:number)=>({name:p.columns[c].name})
  const constant=ratio(r.constant)!,below=ratio(r.denominator)!
  const join=(items:Part[][])=>items.flatMap((item,i)=>i?[' + ',...item]:item)
  if(r.kind==='parts'){
    const columns=[r.target,...r.terms.map(t=>t.columns[0])].sort((a,b)=>a-b)
    return [...join(columns.map(c=>[name(c)])),' = ',{value:timed(p,r.target)||p.columns[r.target].percent?shownValue(p,r.target,r.constant):grouped(r.constant)}]
  }
  const adjacent=r.terms.length>12&&r.terms.every((t,i)=>t.columns.length===1&&t.n===r.denominator&&(!i||
    p.columns[t.columns[0]].index-p.columns[r.terms[i-1].columns[0]].index===1))
  if(adjacent&&!constant[0]){
    const [a,b,z]=[0,1,r.terms.length-1].map(i=>name(r.terms[i].columns[0]))
    return [name(r.target),' = ',a,' + ',b,' + … + ',z]
  }
  const moment=r.terms.find(t=>t.columns.length===1&&timed(p,t.columns[0]))
  const target=timed(p,r.target),seconds=unitOf(p)
  // A number from two times is in the unit that its weight implies.
  let scale=below,suffix:Part[]=[]
  if(moment&&!target){
    const weight=size(ratio(moment.n)!),per=weight[0]?below[0]*seconds/weight[0]:0n
    const unit=below[0]*seconds%weight[0]?undefined:units.find(u=>u[0]===per)
    if(unit){
      scale=weight
      suffix=[he?', '+unit[2]:', in '+unit[1]]
    }
  }
  const positive:Part[][]=[],negative:Part[][]=[]
  for(const {columns,n} of r.terms){
    const weight=ratio(n)!,single=columns.length===1
    const factor:Part[]=single?[name(columns[0])]:[name(columns[0]),' × ',name(columns[1])]
    // Beside a time, a plain number counts units of time.
    const counts=(moment||target)&&single&&!timed(p,columns[0])
    const part=size(target&&counts?[weight[0]*seconds,below[0]]:[weight[0],(counts?below:moment&&!target?scale:below)[0]])
    if(target&&counts){
      const unit=units.find(u=>equal(part,[u[0],1n]))
      ;(weight[0]<0n?negative:positive).push(unit?[...factor,' ('+(he?unit[3]:unit[1])+')']:weighed(part,factor))
    }else (weight[0]<0n?negative:positive).push(weighed(part,factor))
  }
  const rest:Ratio=[constant[0],constant[1]*below[0]]
  if(rest[0]){
    const g=gcd(rest[0],rest[1]),exact:Ratio=size([rest[0]/g,rest[1]/g])
    const text=target?shownDifference(p,r.target,exact[1]===1n?String(exact[0]):exact.join('/'),locale):
      p.columns[r.target].percent?rounded(multiply(exact,[100n,1n]),10)+'%':finite(exact)??exact.map(n=>group(String(n))).join('/')
    if(rest[0]<0n)negative.push([{value:text}])
    else if(positive.length)positive.push([{value:text}])
    else positive.unshift([{value:text}])
  }
  return [name(r.target),' = ',...join(positive),...negative.flatMap((item,i)=>[positive.length||i?' − ':'−',...item]),...suffix]
}

/** The formula as plain text, for labels and copies. */
export const ruleText=(p:TableRules,r:RuleForm,locale:Locale)=>flatten([{formula:ruleFormula(p,r,locale)}],locale==='he')

const reasonText:Record<RuleReason,[string,string]>={
  text:['text','טקסט'],empty:['no values','ללא ערכים'],constant:['one value in every row','ערך אחד בכל השורות'],
  id:['record numbers or codes','מספרי רשומות או קודים'],counter:['running numbers','מספור רץ'],
  precision:['too many decimals to compare exactly','יותר מדי ספרות אחרי הנקודה להשוואה מדויקת'],
  large:['values too large to compare exactly','ערכים גדולים מדי להשוואה מדויקת'],
  order:['dates whose day and month are unclear','תאריכים שלא ברור בהם מה היום ומה החודש'],
  limit:['beyond the first 64 number columns','מעבר ל־64 עמודות המספרים הראשונות']
}
export const ruleReason=(why:RuleReason,locale:Locale)=>reasonText[why][locale==='he'?1:0]

/** Differences no larger than rounding every value of a sum once. A rate or a
 *  product is rounded only in its result, also to whole numbers. */
export function fromRounding(p:TableRules,r:TableRule){
  if(!r.widest||r.used.some(c=>timed(p,c)))return false
  const sum=['sum','parts'].includes(r.kind),scale=Math.max(...(sum?r.used:[r.target]).map(c=>p.columns[c].scale))
  const widest=size(ratio(r.widest.difference)!)
  return (scale>0||!sum)&&!less([BigInt(sum?r.used.length:1),2n*10n**BigInt(scale)],widest)
}

function agreement(p:TableRules,r:TableRule,locale:Locale):Part[]{
  const zero=!r.blank?[]:[locale==='he'?' תאים ריקים נחשבו כ־0.':' Empty cells were counted as 0.']
  return [...followed(p,r,locale),...zero]
}
function followed(p:TableRules,r:TableRule,locale:Locale):Part[]{
  const he=locale==='he',n=(v:number)=>say(v,locale),follow=r.checked-r.disagree
  if(!r.disagree)return he?['כל ',n(r.checked),r.checked<p.rows?' השורות שנבדקו מתאימות לכלל.':' השורות מתאימות לכלל.']:
    ['All ',n(r.checked),r.checked<p.rows?' rows with values in these columns follow it.':' rows follow it.']
  return he?[n(follow),' מתוך ',n(r.checked),' שורות מתאימות לכלל.']:[n(follow),' of ',n(r.checked),' rows follow it.']
}
function skipped(p:TableRules,r:TableRule,locale:Locale):Part[]{
  const count=p.rows-r.checked
  if(!count)return []
  if(r.used.some(c=>p.columns[c].odd>0))return locale==='he'?[...(count===1?[' בשורה אחת נוספת']:[' ב־',say(count,locale),' שורות נוספות']) as Part[],' יש תא ריק או לא קריא באחת מהעמודות.']:
    count===1?[' One more row has an empty or unreadable cell in one of these columns.']:[' ',say(count,locale),' more rows have an empty or unreadable cell in one of these columns.']
  return locale==='he'?(count===1?[' בשורה אחת נוספת חסר ערך באחת מהעמודות.']:[' ב־',say(count,locale),' שורות נוספות חסר ערך באחת מהעמודות.']):
    count===1?[' One more row lacks a value in one of these columns.']:[' ',say(count,locale),' more rows lack a value in one of these columns.']
}
function disagreement(r:TableRule,locale:Locale):Part[]{
  const n=r.disagree
  return locale==='he'?(n===1?['שורה אחת לא מתאימה.']:[say(n,locale),' שורות לא מתאימות.']):[say(n,locale),n===1?' row disagrees.':' rows disagree.']
}
/** What is proven about other rules, and what is not. The bound holds for
 *  every choice of fixed weights and constant on the same columns. */
export function ruleProof(r:TableRule,locale:Locale,given=false):Part[]{
  const he=locale==='he',{kind,rival}=r.proof
  if(kind==='open')return given?[he?'בדיקה זו השתמשה בכלל מהתשובה הקודמת ולא חיפשה כללים אחרים.':
    'This check used the rule from the earlier answer and did not look for others.']:
    [he?'לא הצלחתי להוכיח שזה הכלל היחיד שמתאים.':'I could not prove that this is the only rule that fits.']
  const rows:Part[]=he?!rival?['לאף שורה']:rival===1?['לכל היותר לשורה אחת']:['לכל היותר ל־',say(rival,locale),' שורות']:
    !rival?['no rows']:['at most ',say(rival,locale),rival===1?' row':' rows']
  const not=he&&!rival?'לא ':''
  if(kind==='neighbours')return he?['כל סכום אחר של עמודות סמוכות '+not+'מתאים ',...rows,'. נוסחאות מסוג אחר לא נשללו.']:
    ['Any other sum of neighbouring columns fits ',...rows,'. Other kinds of formula were not ruled out.']
  if(kind==='restated')return he?['אפשר לכתוב את אותו הכלל גם בדרכים אחרות, כי כלל נוסף מחבר בין העמודות האלה. כל כלל אחר מהסוג הזה '+not+'מתאים ',...rows,'.']:
    ['The same rule can also be written in other ways, because another rule connects these columns. Any other rule of this kind fits ',...rows,'.']
  const single=r.terms.length===1
  return he?['אין כלל אחר מהסוג הזה שמתאים לעמודות האלה באותה מידה. '+(single?'כל יחס קבוע או תוספת קבועה אחרים '+not+'מתאימים ':'כל משקלים קבועים אחרים לעמודות האלה '+not+'מתאימים '),...rows,'.']:
    ['No other rule of this kind fits these columns as well. '+(single?'Any other fixed rate or constant fits ':'Any other fixed weights for these columns fit '),...rows,'.']
}

/** Names a column that may be missing from the rule. That a few differences
 *  equal its values is a fact about those rows and proves no longer rule. */
function partText(r:TableRule,locale:Locale):Part[]{
  const near=r.near
  if(!near)return []
  const he=locale==='he',n=(v:number)=>say(v,locale),name={name:near.name},one=r.disagree===1,all=near.rows===r.disagree
  return he?[...(one?[]:all?['בכל אחת מהשורות האלה ']:['ב־',n(near.rows),' מתוך ',n(r.disagree),' השורות האלה ']) as Part[],
    'ההפרש שווה בדיוק לערך של “',name,'”'+(one?' באותה שורה':'')+(near.sign<0?', בסימן הפוך':'')+'. ייתכן שהעמודה הזו היא חלק מהכלל.']:
    [...(one?['The']:all?['In each of these rows the']:['In ',n(near.rows),' of these ',n(r.disagree),' rows the']) as Part[],
      ' difference is exactly the value of “',name,'”'+(one?' in that row':'')+(near.sign<0?' with a minus sign':'')+'. This column may belong to the rule.']
}

function rowText(p:TableRules,r:TableRule,row:RuleRow,locale:Locale):Paragraph{
  const he=locale==='he',target=p.columns[r.target],actual=row.values[r.used.indexOf(r.target)]
  const label:Part[]=row.label?[' (',{name:row.label},')']:[]
  const values=[shownValue(p,r.target,actual),shownValue(p,r.target,row.expected),shownDifference(p,r.target,row.difference,locale)].map(value=>({value}))
  const at={value:String(row.row)}
  return he?['שורה ',at,...label,': הערך של “',{name:target.name},'” הוא ',values[0],', ולפי הכלל ',values[1],'. ההפרש הוא ',values[2],'.']:
    ['Row ',at,...label,': “',{name:target.name},'” is ',values[0],' and the rule gives ',values[1],'. The difference is ',values[2],'.']
}

function names(items:string[],total:number,locale:Locale,or=false):Part[]{
  const he=locale==='he',shown=items.slice(0,8),rest=total-shown.length
  const last=he?(or?' או ':' ו־'):or?' or ':' and '
  const listed=shown.flatMap((name,i)=>[...(i?[i<shown.length-1||rest?', ':last]:[]),'“',{name},'”'] as Part[])
  return rest>0?[...listed,he?' ועוד ':' and ',say(rest,locale),...(he?[]:[' more'])]:listed
}
function unknownNames(p:TableRules,locale:Locale):Part[]{
  if(!p.unknown.length)return []
  return locale==='he'?['לא מצאתי עמודה בשם ',...names(p.unknown,p.unknown.length,locale),'.']:
    ["I don't see a column named ",...names(p.unknown,p.unknown.length,locale),'.']
}
/** Columns the user named that hold no numbers to compare. */
function unusable(p:TableRules,locale:Locale):Paragraph[]{
  const used=new Set(p.columns.map(c=>c.index))
  return p.named.filter(n=>!n.columns.some(c=>used.has(c))).slice(0,4).flatMap(n=>{
    const why=p.omitted.find(o=>n.columns.includes(o.index))?.why
    return why?[locale==='he'?['העמודה “',{name:n.name},'” לא נבדקה: ',ruleReason(why,locale),'.']:
      ['“',{name:n.name},'” was not compared: ',ruleReason(why,locale),'.'] as Paragraph]:[]
  })
}

/** The kinds of columns that were compared. */
function columnWords(p:TableRules,locale:Locale){
  const he=locale==='he',has=(kinds:RuleColumn['kind'][])=>p.columns.some(c=>kinds.includes(c.kind))
  const kinds=[has(['number'])&&(he?'מספרים':'number'),has(['time','compact','written','day_first'])&&(he?'תאריכים':'date'),has(['clock'])&&(he?'שעות':'time')].filter(Boolean) as string[]
  const listed=kinds.length>1?kinds.slice(0,-1).join(', ')+(he?' ו':' and ')+kinds.at(-1):kinds[0]
  return he?' עמודות של '+listed:' '+listed+' columns'
}
/** Which rows and columns the answer is about, and what was left out. */
function scope(p:TableRules,plan:RulesPlan,locale:Locale):Part[]{
  const he=locale==='he',n=(v:number)=>say(v,locale),columns=p.columns.length
  const sheet:Part[]=p.sheetCount>1?he?[' בגיליון “',{name:p.sheet},'”']:[' of the sheet “',{name:p.sheet},'”']:[]
  const first=p.rows<p.total
  const rows:Part[]=he?[...(first?[n(p.rows),' השורות הראשונות מתוך ',n(p.total)]:['כל ',n(p.rows),' השורות']),...sheet]:
    [...(first?['the first ',n(p.rows),' of ',n(p.total),' rows']:['all ',n(p.rows),' rows']),...sheet]
  if(plan.given)return he?['בדקתי את ',...rows,'.']:['I checked ',...rows,'.']
  const left=Object.values(p.left).reduce((sum,v)=>sum+(v??0),0)
  const out:Part[]=p.within?he?['השוויתי רק את העמודות שציינתם, ב',first?'־':'',...rows,'.']:['I compared only the columns you named, in ',...rows,'.']:
    he?['השוויתי ',n(columns),columnWords(p,locale)+' ב',first?'־':'',...rows,'.']:['I compared ',n(columns),columnWords(p,locale)+' in ',...rows,'.']
  if(left&&!p.within&&p.wide)out.push(...(he?[' יותר מ־',n(left),' עמודות אחרות לא נבדקו.']:[' More than ',n(left),' other columns were left out.']) as Part[])
  else if(left&&!p.within)out.push(...(he?(left===1?[' עמודה אחת לא נבדקה.']:[' ',n(left),' עמודות אחרות לא נבדקו.']):
    left===1?[' One other column was left out.']:[' ',n(left),' other columns were left out.']) as Part[])
  if(p.hidden)out.push(he?' שורות ועמודות מוסתרות לא נקראו.':' Hidden rows and columns were not read.')
  return out
}
function limits(p:TableRules,locale:Locale):Part[]{
  const he=locale==='he',c=p.coverage,out:Part[]=[]
  if(c&&c.rows<p.rows&&p.status==='found')out.push(...(he?['החיפוש השתמש ב־',say(c.rows,locale),' שורות לפחות, וכל כלל נבדק אחר כך בכל השורות.']:
    ['The search used at least ',say(c.rows,locale),' rows. Each rule was then checked on every row.']) as Part[])
  if(c?.timedOut)out.push(out.length?' ':'',he?'החיפוש הגיע למגבלת הזמן, ולכן חלק מהצירופים לא נבדקו.':
    'The search reached its time limit, so some combinations were not tested.')
  return out
}

export const unsupportedTables=(locale:Locale)=>locale==='he'?
  'הבדיקה הזו פועלת על טבלאות CSV, Excel ו־OpenDocument. בחרו קובץ כזה או ייצאו אליו את הנתונים.':
  'This check works on CSV, Excel and OpenDocument tables. Select one, or export the data to one.'

/** The whole answer, one paragraph for each step of it. */
export function rulesParagraphs(d:DataReceipt,p:RulesProof,locale:Locale):Paragraph[]{
  const he=locale==='he',n=(v:number)=>say(v,locale),plan=d.plan.rules!
  if(p.status==='unsupported')return [[unsupportedTables(locale)]]
  if(p.status==='choose')return [he?['איזו טבלה לבדוק? ',...names(p.files!,p.fileCount!,locale,true),'?']:
    ['Which table should I check, ',...names(p.files!,p.fileCount!,locale,true),'?']]
  if(p.status==='sheet'){
    if(p.sheetCount===1&&!p.sheets![0]?.name)return [he?['ב־“',{name:p.name!},'” יש טבלה אחת ואין גיליונות.']:['“',{name:p.name!},'” has one table and no sheets.']]
    const sheets=names(p.sheets!.map(s=>s.name),p.sheetCount!,locale)
    return [he?['לא מצאתי גיליון בשם “',{name:plan.given?.sheet||plan.sheet},'”. הגיליונות הם ',...sheets,'.']:
      ["I don't see a sheet named “",{name:plan.given?.sheet||plan.sheet},'”. The sheets are ',...sheets,'.']]
  }
  if(p.status==='empty')return [he?['לא מצאתי שורות נתונים ב־“',{name:p.name!},'”.']:['I found no rows of data in “',{name:p.name!},'”.']]
  const t=p as TableRules,extra=[unknownNames(t,locale)].filter(x=>x.length)
  if(t.status==='columns'){
    const numbers=names(t.columns.map(c=>c.name),t.columns.length,locale)
    return [...extra,...unusable(t,locale),t.columns.length?he?['העמודות שאפשר לבדוק הן ',...numbers,'.']:['The columns I can compare are ',...numbers,'.']:
      [he?'אין בטבלה עמודות של מספרים או תאריכים שאפשר להשוות.':'The table has no number or date columns to compare.']]
  }
  if(t.status==='few')return [t.rows<4?he?[...(t.rows===1?['בטבלה יש שורת נתונים אחת']:['בטבלה יש ',n(t.rows),' שורות נתונים']) as Part[],'. דרושות לפחות 4 כדי לחפש כלל.']:
    ['The table has ',n(t.rows),t.rows===1?' row':' rows',' of data. At least 4 are needed to look for a rule.']:
    he?[t.columns.length?'בטבלה יש רק עמודה אחת של מספרים או תאריכים, ולכן אין במה להשוות אותה.':'אין בטבלה עמודות של מספרים או תאריכים שאפשר להשוות.']:
      [t.columns.length?'The table has only one number or date column, so there is nothing to compare it with.':
        'The table has no number or date columns to compare.'],...unusable(t,locale)]
  if(t.status==='none')return nothing(t,plan,locale,extra)
  return plan.show==='equal'?equalPairs(t,plan,locale):found(t,plan,locale,extra)
}

function nothing(p:TableRules,plan:RulesPlan,locale:Locale,extra:Paragraph[]):Paragraph[]{
  const he=locale==='he',n=(v:number)=>say(v,locale),c=p.coverage!,check=plan.focus==='check'
  const asked=names(p.named.map(v=>v.name),p.named.length,locale)
  if(plan.show==='equal')return [[he?'לא מצאתי שתי עמודות ששוות זו לזו בכ־7 מכל 8 שורות או יותר.':
    'I found no two columns that are equal in about 7 of 8 rows or more.'],scope(p,plan,locale)]
  if(plan.offset)return [[he?'אין כללים נוספים להצגה.':'There are no more rules to show.']]
  const first:Part[]=p.named.length===1?he?['לא מצאתי כלל מדויק שהעמודה ',...asked,' היא חלק ממנו']:['I found no exact rule for ',...asked]:
    p.named.length?he?['לא מצאתי כלל מדויק שמחבר בין ',...asked]:['I found no exact rule that connects ',...asked]:
    [he?'לא מצאתי כלל מדויק שמחבר בין העמודות':'I found no exact rule that connects these columns']
  first.push(he?(check?', ולכן אין כלל לבדוק את השורות מולו.':'.'):check?', so there is no rule to check the rows against.':'.',
    he?' כלל נחשב רק כשכ־7 מכל 8 שורות או יותר מתאימות לו.':' A rule counts only when about 7 of 8 rows or more follow it.')
  const tested:Part[]=c.examined<2?[he?'בדקתי סכומים, הפרשים, מכפלות ויחסים קבועים.':'I tested sums, differences, products and fixed rates.']:
    he?['בדקתי ',n(c.examined),' צירופים של עד ',n(Math.max(2,c.largest)),' עמודות, וגם סכומים ארוכים יותר, מכפלות ויחסים קבועים.']:
    ['I tested ',n(c.examined),' combinations of up to ',n(Math.max(2,c.largest)),' columns, and also longer sums, products and fixed rates.']
  if(c.rows<p.rows)tested.push(...(he?[' הבדיקה השתמשה ב־',n(c.rows),' שורות לפחות.']:[' This used at least ',n(c.rows),' of the rows.']) as Part[])
  if(c.timedOut)tested.push(he?' החיפוש הגיע למגבלת הזמן, ולכן חלק מהצירופים לא נבדקו.':' The search reached its time limit, so some combinations were not tested.')
  const weak=p.weak??0,same=equalHint(p,plan,locale)
  if(weak)tested.push(...(he?weak===1?[' השמטתי דפוס אחד שאין לו מספיק תמיכה כדי לקרוא לו כלל.']:[' השמטתי ',n(weak),' דפוסים שאין להם מספיק תמיכה כדי לקרוא להם כללים.']:
    weak===1?[' I left out one pattern with too little support to call it a rule.']:[' I left out ',n(weak),' patterns with too little support to call them rules.']) as Part[])
  return [...extra,first,...unusable(p,locale),tested,[...scope(p,plan,locale),he?' כלל שמתקיים רק אחרי עיגול עדיין לא מזוהה.':
    ' A rule that holds only after rounding is not recognised yet.'],...(same.length?[same]:[])]
}
function equalHint(p:TableRules,plan:RulesPlan,locale:Locale):Part[]{
  if(!p.equal||plan.columns)return []
  return locale==='he'?p.equal===1?['זוג אחד של עמודות שווה בכל השורות או ברובן. כדי לראות אותו כתבו “אילו עמודות שוות?”']:
    [say(p.equal,locale),' זוגות של עמודות שווים בכל השורות או ברובן. כדי לראות אותם כתבו “אילו עמודות שוות?”']:
    [p.equal===1?'One pair of columns is':say(p.equal,locale),p.equal===1?'':' pairs of columns are',' equal in all or most rows. Ask “which columns are equal?” to see ',p.equal===1?'it.':'them.']
}

function equalPairs(p:TableRules,plan:RulesPlan,locale:Locale):Paragraph[]{
  const he=locale==='he',n=(v:number)=>say(v,locale),file=fileName(p,locale),one=p.available===1
  const every=p.available===p.rules.length&&p.rules.every(r=>!r.disagree),some=p.available===p.rules.length&&p.rules.every(r=>r.disagree)
  const where=he?every?' בכל השורות:':some?' ברוב השורות:':' בכל השורות או ברובן:':every?' in every row:':some?' in most rows:':' in all or most rows:'
  const lead:Paragraph=he?[one?'שתי עמודות ב־':n(p.available),...(one?file:[' זוגות של עמודות ב־',...file]),(one?' שוות זו לזו':' שווים זה לזה')+where]:
    [one?'Two columns in ':n(p.available),...(one?file:[' pairs of columns in ',...file]),' are equal'+where]
  return [lead,...p.rules.slice(0,5).map((r):Paragraph=>[{formula:ruleFormula(p,r,locale)},' · ',...agreement(p,r,locale)]),
    [...(p.rules.length>5||p.available>p.rules.length?he?['הטבלה שלהלן מציגה ',n(p.rules.length),' זוגות. ']:['The table below lists ',n(p.rules.length),' pairs. ']:[]),...scope(p,plan,locale)]]
}

/** The file, or the part of it that was read. */
function fileName(p:TableRules,locale:Locale):Part[]{
  const named:Part[]=['“',{name:p.name},'”'],rows=say(p.rows,locale)
  return p.rows===p.total?named:locale==='he'?[rows,' השורות הראשונות של ',...named]:['the first ',rows,' rows of ',...named]
}
/** What a question about rows that disagree is answered with first. */
function lead(p:TableRules,plan:RulesPlan,locale:Locale):Paragraph{
  const he=locale==='he',n=(v:number)=>say(v,locale),{rules}=p,off=rules.filter(r=>r.disagree)
  // A statement about a file that was read in part names the part.
  const part=p.rows<p.total,of=part?' in ':' of ',file=fileName(p,locale)
  if(plan.show==='rows'&&off.length>1)return he?['אלה השורות ',part?'מתוך ':'ב־',...file,' שלא מתאימות לכללים.']:['These are the rows'+of,...file,' that disagree with the rules.']
  const count=off[0]?.disagree??0
  if(plan.focus==='check'&&!plan.offset){
    const rows:Part[]=he?(count===1?['שורה אחת ב־',...file,' לא מתאימה ']:[n(count),' שורות ב־',...file,' לא מתאימות ']):
      [n(count),count===1?' row in ':' rows in ',...file,count===1?' disagrees with ':' disagree with ']
    if(rules.length===1)return off.length?[...rows,he?'לכלל הזה:':'this rule:']:he?['לא מצאתי ב־',...file,' שורות שלא מתאימות לכלל הזה:']:['No rows in ',...file,' disagree with this rule:']
    if(!off.length)return he?['לא מצאתי ב־',...file,' שורות שלא מתאימות ל־',n(rules.length),' הכללים האלה:']:['No rows in ',...file,' disagree with these ',n(rules.length),' rules:']
    if(off.length===1)return [...rows,...(he?['לאחד מ־',n(rules.length),' הכללים האלה:']:['one of these ',n(rules.length),' rules:'])]
    return off.length===rules.length?he?['ב־',...file,' יש שורות שלא מתאימות ל־',n(rules.length),' הכללים האלה:']:['Some rows in ',...file,' disagree with these ',n(rules.length),' rules:']:
      he?['ב־',...file,' יש שורות שלא מתאימות ל־',n(off.length),' מתוך ',n(rules.length),' הכללים האלה:']:['Some rows in ',...file,' disagree with ',n(off.length),' of these ',n(rules.length),' rules:']
  }
  if(rules.length===1)return plan.offset?he?['כלל נוסף שמחבר בין העמודות ב־',...file,':']:['Another rule that connects the columns'+of,...file,':']:
    he?['זה הכלל שמחבר בין העמודות ב־',...file,':']:['This rule connects the columns'+of,...file,':']
  const more=p.available-plan.offset>rules.length
  return he?[n(rules.length),plan.offset?' כללים נוספים':more?' הכללים השימושיים ביותר':' כללים',more&&!plan.offset?' מבין אלה שמחברים בין העמודות ב־':' מחברים בין העמודות ב־',...file,':']:
    more&&!plan.offset?['The ',n(rules.length),' most useful rules that connect the columns'+of,...file,':']:[n(rules.length),(plan.offset?' more rules':' rules')+' connect the columns'+of,...file,':']
}

function found(p:TableRules,plan:RulesPlan,locale:Locale,extra:Paragraph[]):Paragraph[]{
  const he=locale==='he',n=(v:number)=>say(v,locale),rules=p.rules,given=!!plan.given
  const off=rules.filter(r=>r.disagree),one=rules.length===1,out:Paragraph[]=[...extra,...unusable(p,locale)]
  if(p.partial)out.push([he?'לא מצאתי כלל אחד שכולל את כל העמודות שציינתם.':'I found no single rule with all the columns you named.'])
  out.push(lead(p,plan,locale))
  const proven=(r:TableRule)=>r.proof.kind==='unique'||r.proof.kind==='restated',all=rules.every(proven)
  const rounded=(r:TableRule)=>!r.near&&fromRounding(p,r)
  const rounding=he?'כל ההפרשים קטנים מספיק כדי לנבוע מעיגול.':'Every difference is small enough to come from rounding.'
  for(const r of rules){
    out.push([{formula:ruleFormula(p,r,locale)}])
    if(one){
      out.push([...agreement(p,r,locale),...(r.disagree&&(plan.focus!=='check'||plan.offset)?[' ',{strong:disagreement(r,locale)}] as Part[]:[]),...skipped(p,r,locale)])
      if(r.disagree<=3)out.push(...r.rows.map(row=>rowText(p,r,row,locale)))
      if(r.near)out.push(partText(r,locale))
      out.push(ruleProof(r,locale,given))
    }else out.push([...agreement(p,r,locale),...(r.disagree?[' ',{strong:disagreement(r,locale)}] as Part[]:[]),...(r.near?[' ',...partText(r,locale)]:[]),
      ...(off.length>1&&rounded(r)?[' '+rounding]:[]),...skipped(p,r,locale),
      ...(all||given?[]:[' ',...ruleProof(r,locale)])])
  }
  if(!one&&given)out.push([he?'בדיקה זו השתמשה בכללים מהתשובה הקודמת ולא חיפשה כללים אחרים.':
    'This check used the rules from the earlier answer and did not look for others.'])
  else if(!one&&all)out.push([he?'לכל אחד מהכללים האלה, אין כלל אחר מאותו סוג שמתאים לאותן עמודות באותה מידה.':
    'For each of these rules, no other rule of its kind fits the same columns as well.'])
  const table=off.reduce((sum,r)=>sum+r.rows.length,0),rest=off.reduce((sum,r)=>sum+r.disagree,0)
  const notes:Part[][]=[]
  if(table&&(!one||rest>3))notes.push(table<rest?he?['הטבלה שלהלן מציגה ',n(table),' מתוך ',n(rest),' השורות שלא מתאימות.']:
    ['The table below lists ',n(table),' of the ',n(rest),' rows that disagree.']:
    [he?'השורות שלא מתאימות מופיעות בטבלה שלהלן.':'The rows that disagree are listed below.'])
  if(off.some(r=>r.near?.rows!==r.disagree))notes.push([he?'הקובץ לא מראה מדוע שורה אינה מתאימה.':'The file does not show why a row disagrees.'])
  if(off.length===1&&rounded(off[0]))notes.push([rounding])
  if(notes.length)out.push(notes.flatMap((note,i)=>i?[' ',...note]:note))
  const text=storedAsText(p,locale)
  if(text.length)out.push(text)
  out.push([...scope(p,plan,locale),...(limits(p,locale).length?[' ',...limits(p,locale)]:[])])
  const next=nextStep(p,plan,locale)
  if(next.length)out.push(next)
  return out
}
/** Numbers that a spreadsheet leaves out of its own sums. */
function storedAsText(p:TableRules,locale:Locale):Paragraph{
  const used=new Set(p.rules.flatMap(r=>r.used)),columns=p.columns.filter((c,i)=>used.has(i)&&c.stored>0)
  if(!columns.length)return []
  const count=columns.reduce((sum,c)=>sum+c.stored,0),listed=names(columns.map(c=>c.name),columns.length,locale)
  return locale==='he'?[...(count===1?['מספר אחד ב־']:[say(count,locale),' מספרים ב־']) as Part[],...listed,count===1?' שמור כטקסט. Excel לא כולל אותו בסכומים.':' שמורים כטקסט. Excel לא כולל אותם בסכומים.']:
    [say(count,locale),count===1?' number in ':' numbers in ',...listed,count===1?' is stored as text. Excel leaves it out of sums.':' are stored as text. Excel leaves them out of sums.']
}
function nextStep(p:TableRules,plan:RulesPlan,locale:Locale):Part[]{
  if(plan.given)return []
  const he=locale==='he',rest=p.available-plan.offset-p.rules.length
  if(rest>0)return he?['כדי לראות ',...(rest===1?['כלל נוסף']:[say(rest,locale),' כללים נוספים']) as Part[],' כתבו “עוד כללים”, או ציינו שם של עמודה.']:
    [say(rest,locale),rest===1?' more rule is':' more rules are',' available. Ask for “more rules”, or name a column.']
  if(p.rules.some(r=>r.rows.length<r.disagree))return [he?'כדי לראות עוד שורות כתבו “הצג את השורות האלה”.':'Ask “show me those rows” to list more of them.']
  return equalHint(p,plan,locale)
}
export const rulesText=(d:DataReceipt,p:RulesProof,locale:Locale)=>paragraphsText(rulesParagraphs(d,p,locale),locale)

// Tables ---------------------------------------------------------------------

export type RuleTable={columns:{name:string,letter?:string,own?:boolean}[],rows:string[][],copy:{columns:string[],rows:string[][]}}
/** The rows that disagree with one rule: the result, what the rule gives and
 *  the difference come first, then a column that may be missing from the rule
 *  and the columns that the rule adds up. */
export function ruleRows(p:TableRules,r:TableRule,locale:Locale):RuleTable{
  const he=locale==='he',inputs=[...new Set(r.terms.flatMap(t=>t.columns))].filter(c=>c!==r.target),used=[r.target,...inputs]
  const near=r.near,known=near?p.columns.findIndex(c=>c.index===near.index):-1
  const labelled=!!p.label&&p.label.index!==near?.index&&!used.some(c=>p.columns[c].index===p.label!.index)&&r.rows.some(row=>row.label)
  const head=(c:number)=>({name:p.columns[c].name,letter:p.columns[c].letter}),at=(c:number)=>r.used.indexOf(c)
  const columns:RuleTable['columns']=[{name:he?'שורה':'Row',own:true},...(labelled?[{name:p.label!.name}]:[]),head(r.target),
    {name:he?'לפי הכלל':'Rule gives',own:true},{name:he?'הפרש':'Difference',own:true},...(near?[{name:near.name,letter:near.letter}]:[]),...inputs.map(head)]
  const build=(plain:boolean)=>r.rows.map(row=>{
    const value=(c:number,text:string|null)=>(plain?plainValue:shownValue)(p,c,text)
    return [String(row.row),...(labelled?[row.label]:[]),value(r.target,row.values[at(r.target)]),value(r.target,row.expected),
      plain&&!timed(p,r.target)?row.difference:shownDifference(p,r.target,row.difference,locale),
      ...(near?[known>=0?value(known,row.near??null):plain?row.near??'':amount(row.near??'',p.columns[r.target].base===2)]:[]),
      ...inputs.map(c=>value(c,row.values[at(c)]))]
  })
  return {columns,rows:build(false),copy:{columns:columns.map(c=>c.name),rows:build(true)}}
}
/** Every rule of the answer with its counts and the proven bound. */
export function ruleSummary(p:TableRules,locale:Locale){
  const he=locale==='he'
  return {columns:he?['כלל','שורות מתאימות','שורות לא מתאימות','כל כלל אחר, לכל היותר']:['Rule','Rows that follow','Rows that disagree','Any other rule, at most'],
    rows:p.rules.map(r=>[ruleText(p,r,locale),dataCount(r.checked-r.disagree,locale),dataCount(r.disagree,locale),
      r.proof.rival===null||r.proof.kind==='neighbours'?(he?'לא הוכח':'Not proven'):dataCount(r.proof.rival,locale)])}
}
