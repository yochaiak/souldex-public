import type {DataComparison,DataReceipt,DataStep} from './dataTypes'

// A single decimal grid for all numeric cells in one small, complete result.
// Neither source values nor deltas pass through JavaScript floating point.
type Fixed={units:bigint,places:number}
function decimal(s:string):Fixed|undefined{
  const m=/^([+-]?)(\d*)(?:\.(\d+))?(?:e([+-]?\d{1,3}))?$/i.exec(s)
  if(!m||!(m[2]||m[3]))return
  const exp=Number(m[4]??0)
  if(Math.abs(exp)>128)return
  const fraction=m[3]??''
  return {units:BigInt(m[1]+m[2]+fraction),places:fraction.length-exp}
}
function display(units:bigint,places:number){
  if(!units)return '0'
  const digits=(units<0n?-units:units).toString().padStart(places+1,'0')
  const tail=places?digits.slice(-places).replace(/0+$/,''):''
  return (units<0n?'-':'')+digits.slice(0,digits.length-places)+(tail?'.'+tail:'')
}

// Subtraction of two displayed results is exact even above 2^53 or
// with different decimal scales. Never turn a decimal string into a float.
export function exactDifference(left:string,right:string){
  if(left.length>100||right.length>100)return
  const a=decimal(left),b=decimal(right)
  if(!a||!b)return
  const places=Math.max(a.places,b.places,0)
  return display(a.units*10n**BigInt(places-a.places)-b.units*10n**BigInt(places-b.places),places)
}

export function exactProduct(left:string,right:string){
  if(left.length>100||right.length>100)return
  const a=decimal(left),b=decimal(right)
  if(!a||!b)return
  const places=a.places+b.places
  const units=a.units*b.units
  return places<0?display(units*10n**BigInt(-places),0):display(units,places)
}

const fold=(s:string)=>s.normalize('NFKC').trim().toLowerCase()
const field=(s:string)=>fold(s.replace(/([a-z])([A-Z])/g,'$1 $2')).replace(/[^\p{L}\p{N}%]+/gu,' ').trim()
const timeField=/(?:^| )(?:period|date|time|year|quarter|qtr|month|week|day|תקופה|תאריך|שנה|רבעון|חודש|שבוע|יום)$/u
const identifier=/(?:^| )(?:code|key|id|sku|region|area|category|segment|קוד|מזהה|אזור|קטגוריה)$/u
const months='january february march april may june july august september october november december'.split(' ')
const hebrew='ינואר פברואר מרץ אפריל מאי יוני יולי אוגוסט ספטמבר אוקטובר נובמבר דצמבר'.split(' ')
const monthNames=months.map((m,i)=>[m,m.slice(0,3),hebrew[i]])

// Accept only unambiguous time formats, with the same resolution on both sides.
function period(value:string):[string,number]|undefined{
  const m=monthNames.findIndex(group=>group.includes(value))
  if(m>=0)return ['month',m]
  if(/^\d{1,6}$/.test(value))return ['ordinal',Number(value)]
  const q=/^(?:(\d{4})[- ]?)?q([1-4])(?:[- ]?(\d{4}))?$/.exec(value)
  if(q&&!(q[1]&&q[3]))return [q[1]||q[3]?'year-quarter':'quarter',Number(q[1]||q[3]||0)*4+Number(q[2])]
  const date=/^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(value)
  if(!date)return
  const iso=value+(date[3]?'':'-01')
  const millis=Date.parse(iso+'T00:00:00Z')
  if(Number.isFinite(millis)&&new Date(millis).toISOString().startsWith(iso))
    return [date[3]?'date':'year-month',millis]
}

// Labels are data, never regular expressions. Match whole words, including
// Hebrew directional prefixes for "from" and "to".
function position(question:string,label:string){
  const word=/[\p{L}\p{N}_]/u
  for(let i=question.indexOf(label);i>=0;i=question.indexOf(label,i+1)){
    const prefix=/^[א-ת]/u.test(label)&&/[מלב]/u.test(question[i-1]??'')?1:0
    if(!word.test(question[i-1-prefix]??'')&&!word.test(question[i+label.length]??''))return i
  }
}
type Axis={index:number,before:string,after:string,priority:number}
function chooseAxis(rows:string[][],names:string[],dimensions:number[],question:string){
  const candidates:Axis[]=[]
  for(const index of dimensions){
    const values=[...new Set(rows.map(r=>r[index]))]
    if(values.length!==2)continue
    const [a,b]=values.map(fold)
    if(a===b||!a||!b)return
    const temporal=timeField.test(names[index])
    const one=temporal?period(a):undefined,two=temporal?period(b):undefined
    const where=(label:string,date:ReturnType<typeof period>)=>{
      const aliases=date?.[0]==='month'?monthNames[date[1]]:[label]
      const matches=aliases.map(v=>position(question,v)).filter(i=>i!==undefined)
      return matches.length?Math.min(...matches):undefined
    }
    const x=where(a,one),y=where(b,two)
    let reverse=false,priority=0
    if(x!==undefined&&y!==undefined&&x!==y){
      reverse=x>y
      priority=temporal?3:2
    }else if(x===undefined&&y===undefined&&one&&two&&one[0]===two[0]&&one[1]!==two[1]){
      if(one[0]==='month'&&monthNames.some(group=>group.some(m=>position(question,m)!==undefined)))continue
      if(one[0]==='ordinal'&&a.length===4&&b.length===4&&/\b\d{4}\b/.test(question))continue
      reverse=one[1]>two[1]
      priority=1
    }else continue
    const [before,after]=reverse?values.reverse():values
    candidates.push({index,before,after,priority})
  }
  candidates.sort((a,b)=>b.priority-a.priority)
  if(candidates.length&&candidates[0].priority!==candidates[1]?.priority)return candidates[0]
}

function role(name:string){
  const words=new Set(name.split(' '))
  const has=(terms:string)=>terms.split(' ').some(word=>words.has(word))
  if(name.includes('%')||has('pct percent percentage share delta change growth ratio margin אחוז אחוזים שיעור שינוי חלק'))return
  const value=has('price value revenue cost amount ticket sales מחיר ערך שווי פדיון הכנסה הכנסות עלות סכום מכירות')
  if(has('avg average mean per ממוצע ממוצעת ממוצעים ליחידה להזמנה')){
    if(value&&has('order orders transaction unit ticket price customer הזמנה הזמנות עסקה יחידה מחיר ליחידה להזמנה'))return 'rate'
    return
  }
  if(has('aov asp')||has('price מחיר')&&!has('total סך')||name==='unit cost')return 'rate'
  if(has('volume orders quantity qty units transactions כמות הזמנות יחידות נפח עסקאות')||
    has('count number מספר')&&has('order unit transaction customer sale עסקה הזמנה לקוח'))return 'volume'
  if(has('revenue sales turnover cost הכנסות הכנסה פדיון מכירות מחזור עלות')||
    value&&has('total gross net סך סהכ'))return 'metric'
}

function factors(names:string[],values:bigint[][],metrics:number[],scale:bigint){
  const roles=names.map(role)
  const pick=(kind:string)=>metrics.filter(i=>roles[i]===kind)
  let identity:{metric:number,first:number,second:number}|undefined
  for(const metric of pick('metric'))for(const first of pick('volume'))for(const second of pick('rate')){
    if(!values.some(r=>r[metric]!==0n)||!values.every(r=>r[metric]*scale===r[first]*r[second]))continue
    if(identity)return // Multiple matching products do not single out a decomposition.
    identity={metric,first,second}
  }
  return identity
}

function compareStep(s:DataStep,step:number,question:string):DataComparison|undefined{
  const {columns,rows}=s
  if(s.limited!==false||s.total!==String(rows.length)||rows.length<2||rows.length>40||rows.length%2||
    columns.length<2||columns.length>21||columns.some(c=>!c.trim()||c.length>128))return
  // An explicit slice can be smaller than the worker preview limit.
  if(/\b(?:limit|offset|tablesample|sample)\b/i.test(s.sql))return
  const names=columns.map(field)
  if(new Set(names).size!==names.length)return
  if(rows.some(r=>r.length!==columns.length||r.some(v=>typeof v!=='string'||v.length>128||!v.trim()||
    /^(?:null|nan|[+-]?inf(?:inity)?|n\/a)$/i.test(v.trim()))))return
  const data=rows as string[][]
  const parsed=data.map(r=>r.map(v=>decimal(v.trim())))
  const dimensions:number[]=[],metrics:number[]=[]
  for(let i=0;i<columns.length;i++){
    const count=parsed.filter(r=>r[i]).length
    if(count&&count!==rows.length)return
    if(!count&&data.some(r=>/^[+-]?[.\d]+(?:e[+-]?\d+)?$/i.test(r[i].trim())))return
    if(!count||timeField.test(names[i])||identifier.test(names[i]))dimensions.push(i)
    else metrics.push(i)
  }
  if(!metrics.length||metrics.length>12||dimensions.length>9)return
  const axis=chooseAxis(data,names,dimensions,question)
  if(!axis)return
  const {index,before,after}=axis
  const keys=dimensions.filter(i=>i!==index)
  const pairs=new Map<string,{label:string,from?:number,to?:number}>()
  for(const [n,row] of data.entries()){
    const id=JSON.stringify(keys.map(i=>row[i]))
    const label=keys.length===1?row[keys[0]]:keys.map(i=>columns[i]+'='+row[i]).join(' · ')
    const pair=pairs.get(id)??{label}
    const direction=row[index]===before?'from':'to'
    if(pair[direction]!==undefined)return
    pair[direction]=n
    pairs.set(id,pair)
  }
  if(new Set([...pairs.values()].map(p=>fold(p.label))).size!==pairs.size)return
  const places=Math.max(0,...parsed.flatMap(r=>metrics.map(i=>r[i]!.places)))
  const scale=10n**BigInt(places)
  const values=parsed.map(r=>{
    const row:bigint[]=[]
    for(const i of metrics)row[i]=r[i]!.units*10n**BigInt(places-r[i]!.places)
    return row
  })
  const identity=factors(names,values,metrics,scale)
  const groups:DataComparison['groups']=[]
  for(const {label,from,to} of pairs.values()){
    if(from===undefined||to===undefined)return
    const a=values[from],b=values[to]
    const changes=metrics.map(i=>({field:columns[i],before:data[from][i],after:data[to][i],
      delta:display(b[i]-a[i],places)}))
    const group:DataComparison['groups'][number]={label,changes}
    if(identity){
      const {metric,first,second}=identity
      // Symmetric product difference. Multiplying by 5 and adding one
      // decimal place divides by two exactly, including a half cent.
      const effect=(i:number,j:number)=>display((b[i]-a[i])*(a[j]+b[j])*5n,2*places+1)
      group.effects={metric:columns[metric],first:columns[first],second:columns[second],
        firstEffect:effect(first,second),secondEffect:effect(second,first)}
    }
    groups.push(group)
  }
  return {step,axis:columns[index],before,after,groups}
}

// Require separate agreement on both the additive total and the volume in
// both periods. A matching change alone could hide a constant omission.
function reconcile(detail:DataComparison,total:DataComparison){
  const factors=detail.groups[0].effects
  if(!factors||detail.groups.length<2||total.groups.length!==1||total.groups[0].label||
    total.before!==detail.before||total.after!==detail.after||field(total.axis)!==field(detail.axis))return
  const totals=total.groups[0].changes
  const metric=totals.find(x=>field(x.field)===field(factors.metric))
  const volume=totals.find(x=>field(x.field)===field(factors.first))
  if(!metric||!volume)return
  for(const [name,aggregate] of [[factors.metric,metric],[factors.first,volume]] as const){
    for(const side of ['before','after'] as const){
      const sum=decimal(aggregate[side])!
      const parts=detail.groups.map(g=>decimal(g.changes.find(x=>x.field===name)![side])!)
      const places=Math.max(sum.places,...parts.map(v=>v.places))
      const units=(v:Fixed)=>v.units*10n**BigInt(places-v.places)
      if(units(sum)!==parts.reduce((n,v)=>n+units(v),0n))return
    }
  }
  return {step:total.step,...metric}
}

export function compareResults(d:Pick<DataReceipt,'complete'|'investigation'>,question:string):DataComparison|undefined{
  const investigation=d.investigation
  if(!d.complete||!investigation||investigation.stop||question.length>16384)return
  const ask=fold(question)
  let best:DataComparison|undefined
  const totals:DataComparison[]=[]
  for(const [i,step] of investigation.steps.entries()){
    const next=compareStep(step,i+1,ask)
    if(next?.groups.length===1&&!step.program)totals.push(next)
    if(next&&(!best||next.groups.length>best.groups.length||
      next.groups.length===best.groups.length&&next.groups[0].changes.length>=best.groups[0].changes.length))
      best=next
  }
  if(best&&!investigation.steps[best.step-1].program){
    const target=investigation.steps[best.step-1].counts
    for(const total of totals){
      const base=investigation.steps[total.step-1].counts
      if(total.step>=best.step||target?.length!==1||base?.length!==1||
        target[0].id!==base[0].id||target[0].rows!==base[0].rows)continue
      const match=reconcile(best,total)
      if(match){best.baseline=match;break}
    }
  }
  // Reconcile using indexes in this segment before restoring absolute IDs.
  const offset=investigation.offset??0
  if(best&&offset){
    if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(best.step+offset))return
    best.step+=offset
    if(best.baseline)best.baseline.step+=offset
  }
  return best
}
