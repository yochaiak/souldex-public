// Resolve only explicit, independently checkable procurement fields. A
// header is necessary to distinguish a unit price, lot size and stock cap.
// The ordinary model path handles prose, and never supplies arithmetic.
import type {BoundSource} from './dataTypes'
import type {Terms} from './dataCapacity'

const raw=(s:BoundSource)=>s.parts.map(p=>p.text).join('\n')
const normalized=(s:string)=>s.toLowerCase().replace(/\s+/gu,' ').trim()
const unit=(s:string)=>normalized(s).replace(/s$/,'').replace(/^(?:מיטה|מיטות)$/,'bed')
  .replace(/^(?:יחידה|יחידות)$/,'unit').replace(/^(?:כרטיס|כרטיסים)$/,'ticket')
  .replace(/^(?:מושב|מושבים)$/,'seat').replace(/^(?:מקום|מקומות)$/,'place')
const price=/^(?:rate|cost|price|fee) per ([a-z]+) per (night|day|week|month|hour|period|shift)$|^(?:מחיר|עלות|תעריף) ל([א-ת]+) ל(לילה|יום|שבוע|חודש|שעה|תקופה|משמרת)$/u
const size=/^([a-z]+) per (lot|batch|pack|block|bundle|package|carton|case)$|^([א-ת]+) (?:ב|ל)(מארז|מקבץ|ארגז|חבילה)$/u
const stock=/^(?:available |max(?:imum)? )?([a-z]+)s(?: available| in stock)?$|^(?:מספר |כמות )?([א-ת]+)(?:ים|ות)(?: זמינ(?:ים|ות)| במלאי)?$/u
const periodNames:Record<string,string>={
  לילה:'night',לילות:'night',יום:'day',ימים:'day',שבוע:'week',שבועות:'week',חודש:'month',
  חודשים:'month',שעה:'hour',שעות:'hour',תקופה:'period',תקופות:'period',משמרת:'shift',משמרות:'shift'
}
export function periodName(label:string){
  return periodNames[label.replace(/^ה/u,'')]??label.replace(/s$/,'')
}
export type Duration={count:number,unit:string}
const typedPrice=/^([A-Z]{3})\s+([1-9]\d{0,10}(?:\.\d{1,2})?|0\.\d{1,2})\s*\|\s*([1-9]\d{0,10})\s*\|\s*([1-9]\d{0,10})$/
const requirement=/(?:\b(?:(?:final|confirmed|total|required|revised) (?:headcount|attendance|arrivals?|demand|quantity|requirement|order size)|(?:we )?(?:require|need)(?: a total of)?)\b(?: is| of| for)?|(?:בסך הכ[ול]ל? |סה"כ )?נדרש(?:ים|ות)?(?: [א-ת]+){0,4}|(?:ביקוש|כמות|רשימת [א-ת]+) (?:סופי|סופית|מאושר|מאושרת|נדרשת)(?: של)?)\s*(?:[:=-]\s*)?(\d{1,3}(?:,\d{3})+|\d+)(?=$|[ \t]|[.!?;,](?!\d))/giu
const uncertain=/\b(?:estimates?|estimated|draft|preliminary|roughly|approximately|about|not|never|instead of|example|forecast|tentative|hypothetical)\b|אומדן|משוער|טיוטה|לדוגמה|ראשוני|בקירוב|לא (?:נדרש|סופי)/iu
// Neither an increment, a number of purchase units nor a duration is a
// final demand. Let a human resolve ambiguity before computing a price.
const incompatible=/^\s*(?:[-–+/%]|\b(?:or|to|more|extra|additional|fewer|less|new|hours?|weeks?|months?|years?|days?|nights?|shifts?|periods?|lots?|batches|batch|packs?|packages?|blocks?|bundles?|cases?|cartons?|percent)\b|או |עד |נוספ|עוד |יותר|פחות|מארז|חביל|מקבצ|שעות|ימים|לילות|שבועות|חודשים|אחוז)/iu
const variablePrice=/[%٪]|\b(?:surcharges?|discounts?|pro[ -]?rata|tax(?:es)?|vat|fees?|free|complimentary|partial (?:packs?|blocks?)|per lot|(?:minimum|maximum) (?:order|purchase|quantity|charge) (?:of |is |size |[0-9])|at least \d+ (?:lots?|packs?|blocks?))\b|בתוספת|הנחה|מע"מ|חינם|דמי |תוספת תשלום|מינימום (?:של )?\d/iu

export function finalDemand(docs:BoundSource[]){
  const counts=new Set<number>()
  for(const doc of docs){
    for(const item of raw(doc).split(/[\n;]|[.!?](?=\s|$)/u)){
      const line=item.trim()
      if(uncertain.test(line))continue
      for(const m of line.matchAll(requirement)){
        const tail=line.slice(m.index!+m[0].length)
        if(incompatible.test(tail))throw Error('data_demand')
        counts.add(Number(m[1].replaceAll(',','')))
      }
    }
  }
  if(counts.size>1||counts.has(0))throw Error('data_demand')
  return counts.values().next().value
}

export function bindTerms(offer:BoundSource,label:string,demand:number|undefined,duration:Duration|undefined,deadline:string|undefined):Terms|undefined{
  const lines=raw(offer).split('\n').map(s=>s.trim()).filter(Boolean)
  const body=normalized(lines.join(' '))
  const clauses=body.replace(/\b(?:includes?|including) (?:all )?(?:fees? and )?(?:tax(?:es)?|vat)\b|\b(?:tax(?:es)?|fees?|vat) included\b|כולל מע"מ/giu,'')
  if(variablePrice.test(clauses))throw Error('data_pricing')
  // Even for a proposed or saved price the denominator must match the
  // actual duration. An unrelated use of "day" in a deadline is insufficient.
  for(const line of lines){
    const rate=normalized(line.split('|')[0]).match(price)
    if(rate&&duration&&periodName(rate[2]??rate[4])!==duration.unit)throw Error('data_pricing')
  }
  if(!demand||!duration||!deadline)return
  const rows=lines.filter(line=>/^[A-Z]{3}\s+\d/u.test(line))
  if(rows.length>1)throw Error('data_verification')
  const i=lines.indexOf(rows[0])
  if(i<1)return
  const fields=typedPrice.exec(lines[i])
  if(!fields)return
  const header=lines[i-1].split('|').map(normalized)
  if(header.length!==3)return
  const rate=header[0].match(price),pack=header[1].match(size),limit=header[2].match(stock)
  if(!rate||!pack||!limit)return
  const product=unit(rate[1]??rate[3])
  const item=unit(pack[1]??pack[3]),container=pack[2]??pack[4]
  const offered=limit[1]?.replace(/^batche$/,'batch')??limit[2].replace(/צ$/,'ץ').replace(/^חביל$/,'חבילה')
  if(product!==item||container!==offered||
    !['quantity','count','available','capacity','stock','מלאי','כמות','קיבולת'].includes(normalized(label))&&
      product!==unit(label)&&product!=='unit')throw Error('data_verification')
  return {demand,periods:duration.count,deadline,currency:fields[1],price:Number(fields[2]),pack:Number(fields[3]),limit:Number(fields[4])}
}
