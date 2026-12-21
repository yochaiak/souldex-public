import type {DataComparison} from './dataTypes'
import type {Locale} from './kinds'

type Group=DataComparison['groups'][number]
type Change=Group['changes'][number]
const plain=(s:string)=>s.replace(/[\p{C}<>\[\]*#_`]/gu,' ').trim().slice(0,120)
// Group the integer digits without converting the supplied decimal to Number.
const number=(s:string)=>s.replace(/^-?\d+/,whole=>whole.replace(/\B(?=(\d{3})+(?!\d))/g,','))
const signed=(s:string)=>s.startsWith('-')||s==='0'?number(s):'+'+number(s)

export function comparisonAnswer(c:DataComparison,ask:string,locale:Locale){
  const he=locale==='he',ref=' [Q'+c.step+']'
  const keys=new Set(ask.toLowerCase().match(/[\p{L}\p{N}]+/gu)??[])
  const rank=(x:Change)=>plain(x.field).toLowerCase().split(/\s+/u).filter(k=>keys.has(k)).length
  const preferred=c.groups.find(g=>g.effects)?.effects?.metric
  const fields=c.groups[0].changes.slice().sort((a,b)=>rank(b)-rank(a))
  const primary=preferred??fields[0]?.field
  if(!primary)return ''
  const change=(g:Group,field:string)=>g.changes.find(x=>x.field===field)
  const format=(x:Change)=>plain(x.field)+' · **'+number(x.before)+'** → **'+number(x.after)+'** ('+signed(x.delta)+')'
  const heading=plain(c.before)+' → '+plain(c.after)
  const lines=[heading+ref]
  if(c.baseline){
    lines.push((he?'סך הכול':'Overall')+' · '+format(c.baseline)+' [Q'+c.baseline.step+']')
    lines.push((he?'סכומי הקבוצות והכמויות תואמים לסיכום בשתי התקופות.':
      'The group totals and volumes match the overall figures in both periods.')+' [Q'+c.baseline.step+']'+ref)
  }
  // An identical series repeated on every row (e.g. a partition total) is
  // shown once, never added together. Rates and distinct counts are not additive.
  const common=c.groups.length>1?fields.filter(x=>x.field!==primary&&x.delta!=='0'&&c.groups.every(g=>{
    const y=change(g,x.field)
    return x.before===y?.before&&x.after===y?.after
  })):[]
  if(common.length&&!c.baseline)lines.push(format(common[0])+ref)
  const groups=c.groups.slice().sort((a,b)=>Number(change(a,primary)?.delta==='0')-Number(change(b,primary)?.delta==='0'))
  for(const group of groups.slice(0,6)){
    const effects=group.effects
    const wanted=effects?[effects.metric,effects.first,effects.second]:[primary,...fields.map(x=>x.field)]
    const changes=Array.from(new Set(wanted)).flatMap(field=>{
      const row=change(group,field)
      if(!row||common.some(x=>x.field===field))return []
      return [format(row)]
    }).slice(0,3)
    if(!changes.length)continue
    lines.push((group.label?'**'+plain(group.label)+'** · ':'')+changes.join(' · ')+ref)
    if(effects&&(effects.firstEffect!=='0'||effects.secondEffect!=='0')){
      const first=plain(effects.first)+' ('+signed(effects.firstEffect)+')'
      const second=plain(effects.second)+' ('+signed(effects.secondEffect)+')'
      lines.push((he?'תרומות לשינוי לפי שיטת נקודת האמצע':'Contributions using the midpoint method')+' · '+first+' · '+second+ref)
    }
  }
  if(groups.length>6)lines.push(he?'יתר הקבוצות מפורטות בטבלת ההשוואה.':'The comparison table includes the other groups.')
  if(preferred||/\b(?:why|causes?|drove|drivers?|explain)\b|למה|מדוע|מה גרם/iu.test(ask))
    lines.push(he?'ההשוואה הכמותית אינה מוכיחה מה גרם לשינוי. נדרשות ראיות נוספות לקביעה סיבתית.':
      'The calculation shows how the figures changed. Establishing a cause requires independent evidence.')
  return lines.join('\n\n')
}
