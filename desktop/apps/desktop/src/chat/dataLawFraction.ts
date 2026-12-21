const low=-(1n<<127n),high=(1n<<127n)-1n
const integer=/^(?:0|-?[1-9]\d{0,38})$/u
export type ExactFraction=[string,string]

const boundedInteger=(v:string)=>integer.test(v)&&BigInt(v)>=low&&BigInt(v)<=high
export function exactI128(v:unknown):v is string{return typeof v==='string'&&boundedInteger(v)}
export function exactGcd(a:bigint,b:bigint):bigint{
  a=a<0n?-a:a;b=b<0n?-b:b
  while(b)[a,b]=[b,a%b]
  return a
}

// Normalize authored rational text before it reaches the native arithmetic
// wire. A positive denominator and primitive pair give one exact spelling.
export function normalizeLawArgument(value:string):string|undefined{
  if(boundedInteger(value))return value
  if(value.length>96)return
  const parts=value.split('/').map(s=>s.trim())
  if(parts.length!==2||!parts.every(exactI128))return
  let [p,q]=parts.map(BigInt)
  if(q===0n)return
  const divisor=exactGcd(p,q)
  p/=divisor;q/=divisor
  if(q<0n){p=-p;q=-q}
  if(p<low||p>high||q>high)return
  return q===1n?String(p):`${p}/${q}`
}

export function authoredLawArguments(raw:string[]){
  const normalized=raw.map(normalizeLawArgument)
  return {arguments:normalized.map((value,i)=>value??raw[i]),valid:raw.length<=8&&normalized.every(value=>value!==undefined)}
}

export function lawArgument(value:unknown):[bigint,bigint]|undefined{
  if(typeof value!=='string')return
  if(boundedInteger(value))return [BigInt(value),1n]
  if(normalizeLawArgument(value)!==value)return
  const [p,q]=value.split('/').map(BigInt)
  return [p,q]
}

export function lawWireArgument(value:string):string|ExactFraction{
  const pair=lawArgument(value)
  if(!pair)throw Error('data_verification')
  return pair[1]===1n?value:[String(pair[0]),String(pair[1])]
}

export function exactFraction(value:unknown):value is ExactFraction{
  return Array.isArray(value)&&value.length===2&&value.every(exactI128)&&BigInt(value[1])>0n&&exactGcd(BigInt(value[0]),BigInt(value[1]))===1n
}

export function fractionRows(args:string[],values:(ExactFraction|null)[]){
  return values.map((value,i)=>[args[i],value===null?null:value[1]==='1'?value[0]:value.join('/')])
}

export function polynomialTerms(coef:string[]){return (coef.length===3?['0',...coef]:coef).map(BigInt)}
export function polynomialDegree(coef:string[]){return coef[0]!=='0'?2:coef[1]!=='0'?1:0}

// Independently evaluate the homogeneous polynomial identity in unbounded
// BigInt. The native adapter's checked intermediates cannot license a rounded
// result or an unreduced fraction; an overflowing computation is withheld.
export function validPolynomialEvaluations(coef:string[],args:unknown,values:unknown):values is ExactFraction[]{
  if((coef.length!==3&&coef.length!==4)||!coef.every(exactI128)||!Array.isArray(args)||args.length>8||
    !Array.isArray(values)||values.length!==args.length)return false
  const [a,b,c,d]=polynomialTerms(coef)
  return d>0n&&values.every((value,i)=>{
    const x=lawArgument(args[i])
    if(!x||!exactFraction(value))return false
    const [p,q]=x,[r,s]=value.map(BigInt)
    return r*d*q*q===s*((a*p+b*q)*p+c*q*q)
  })
}
