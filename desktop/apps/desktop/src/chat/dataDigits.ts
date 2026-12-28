// Numbers of a calculation as a person reads them. A receipt keeps the exact text, because later checks compare it.
import type {DataPlan} from './dataTypes'

const plain=/^[+-]?\d+(?:\.\d+)?$/u
const parts=(text:string)=>{const [whole,part='']=text.replace(/^[+-]/u,'').split('.');return {whole,part}}
/** Zeros right after the point of 0.0004 say how small it is, they are no tail. */
const lead=(whole:string,part:string)=>/^0*$/u.test(whole)?/^0*/u.exec(part)![0].length:0

/** Rounds the text of a number, half away from zero, and fills it up to these digits. */
export function atDigits(text:string,digits:number){
  const {whole,part}=parts(text)
  if(part.length<=digits)return digits?text+(part?'':'.')+'0'.repeat(digits-part.length):text
  const units=BigInt(whole+part.slice(0,digits))+(part[digits]>='5'?1n:0n),s=units.toString().padStart(digits+1,'0')
  return (units&&text.startsWith('-')?'-':'')+(digits?s.slice(0,-digits)+'.'+s.slice(-digits):s)
}
/** 410881.429999999999 is 410881.43. Binary arithmetic leaves such tails, the value is the same. */
export function withoutTail(text:string){
  if(!plain.test(text))return text
  const {whole,part}=parts(text),zeros=lead(whole,part),run=/(0{5,}|9{5,})\d{0,3}$/u.exec(part.slice(zeros))
  if(!run)return text
  const long=run[1].length>=8||/^0+$/u.test(run[0])||whole.replace(/^0+/u,'').length+part.length-zeros>=14
  return long?atDigits(text,zeros+run.index):text
}
const digitsOf=(text:string)=>parts(text).part.length
/** Two digits for an average, and four that count when it is smaller than one. */
const enough=(text:string)=>{const {whole,part}=parts(text);return /[1-9]/u.test(whole)||!/[1-9]/u.test(part)?2:Math.min(8,lead(whole,part)+4)}
const shortest=(text:string)=>digitsOf(text)>4?atDigits(text,Math.min(enough(text),digitsOf(text))):text

const averages=/^(?:avg|mean|average|median|quantile|percentile|stddev|variance|var|corr|covar|skew|kurt|entropy)/iu
const divides=/\b(?:avg|mean|median|quantile\w*|percentile\w*|stddev\w*|var(?:iance|_\w+)|corr|covar\w*|regr_\w+|skewness|kurtosis\w*|entropy|sqrt|cbrt|exp|ln|log\w*|pow|power)\s*\(|[^/*]\/[^/*]/iu

/** One calculated number. An exact fraction gets its number in front. */
export function shownNumber(text:string){
  const f=/^(-?)(\d+)\/([1-9]\d*)$/u.exec(text)
  if(!f)return shortest(withoutTail(text))
  const [a,b]=[BigInt(f[2]),BigInt(f[3])],scale=20,s=(a*10n**BigInt(scale)/b).toString().padStart(scale+1,'0')
  const value=f[1]+s.slice(0,-scale)+'.'+s.slice(-scale)
  return atDigits(value,enough(value))
}
/** The rows of a result with the digits of their columns. */
export function shownRows(d:{columns:string[],rows:(string|null)[][],plan?:DataPlan,sql?:string}):(string|null)[][]{
  const {plan,sql}=d,rows=d.rows.map(r=>r.map(x=>x===null?x:withoutTail(x))),query=plan?.kind==='query',first=query&&plan.metrics.length?plan.group.length:0
  for(let i=first;i<d.columns.length;i++){
    const cells=rows.flatMap(r=>r[i]===null||r[i]===undefined?[]:[r[i]!])
    if(!cells.length||!cells.every(x=>plain.test(x)))continue
    const average=averages.test(d.columns[i])
    if(!query&&!average){
      // One column of a longer analysis can hold a number of rows beside a sum.
      if(divides.test(sql??''))for(const r of rows)if(r[i]!==null)r[i]=shortest(r[i]!)
      continue
    }
    let digits=Math.max(...cells.map(digitsOf))
    if(average&&digits>4)digits=Math.min(digits,Math.max(...cells.map(enough)))
    // 35150.0000000000003 is a sum of amounts with cents too.
    if(plan?.metrics.length&&(digits===1||!digits&&d.rows.some(r=>r[i]?.includes('.'))))digits=2
    if(digits)for(const r of rows)if(r[i]!==null)r[i]=atDigits(r[i]!,digits)
  }
  return rows
}
