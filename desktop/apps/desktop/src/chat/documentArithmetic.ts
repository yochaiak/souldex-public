import type {FactualAudit} from './factualReliability'
import type {Locale,SourceRef} from './kinds'
import {exactDifference,exactProduct} from './dataCompare'
import {measurementDecimal} from './dataPassagePair'

export type FieldOperand={label:string,file?:string}
export type FieldCalculation={operation:'compare'|'difference'|'subtract'|'sum'|'ratio'|'percentage',operands:FieldOperand[],across:boolean}
export type FieldMatch={count:number,limited:boolean,sources:SourceRef[]}
export type BoundField={label:string,match:FieldMatch,fileAmbiguous?:boolean}
type Quantity={amount:string,unit:string,percent:boolean}
// Exact duration conversions, using the SI second and its decimal prefixes,
// minute = 60 s and hour = 3600 s. Symbols are case sensitive. Calendar
// days, arbitrary units, rates and currencies are not inferred.
const durationFactors=new Map<string,string>([
  ['s','1'],['sec','1'],['second','1'],['seconds','1'],['שנייה','1'],['שניה','1'],['שניות','1'],
  ['ms','0.001'],['millisecond','0.001'],['milliseconds','0.001'],
  ['µs','0.000001'],['μs','0.000001'],['microsecond','0.000001'],['microseconds','0.000001'],
  ['ns','0.000000001'],['nanosecond','0.000000001'],['nanoseconds','0.000000001'],
  ['min','60'],['minute','60'],['minutes','60'],['דקה','60'],['דקות','60'],
  ['h','3600'],['hour','3600'],['hours','3600'],['שעה','3600'],['שעות','3600']
])

const quoted='(?:"([^"\\r\\n]+)"|“([^”\\r\\n]+)”|`([^`\\r\\n]+)`)'
const operandPattern=new RegExp('^'+quoted+'(?:\\s+(?:in|from|מתוך|ב)\\s*'+quoted+')?','iu')
// In a percentage question, מתוך separates the two operands. Filename
// binding is still explicit with in/from/ב.
const percentageOperandPattern=new RegExp('^'+quoted+'(?:\\s+(?:in|from|ב)\\s*'+quoted+')?','iu')
const listSeparator=/^(?:,\s*(?:and\s+|ו[-־]?\s*)?|and\s+|ו(?:גם|לבין)?[-־]?\s*)/iu
const minusSeparator=/^(?:minus\s+|פחות\s+|[-−]\s*)/iu
const ratioSeparator=/^(?:to\s+|ל(?:[-־]\s*|\s+))/iu
const percentageSeparator=/^(?:of|מתוך)\s+/iu

// Complete explicitly authored arithmetic requests only. All identifiers
// remain opaque quoted names and are later bound to current source records.
export function fieldCalculation(body:string,across:boolean):FieldCalculation|undefined{
  const commands:[operation:FieldCalculation['operation'],pattern:RegExp,separator?:RegExp,denominatorFirst?:true][]=[
    ['ratio',/^(?:please\s+)?(?:(?:what is|calculate|compute|find|show)\s+(?:the\s+)?)?ratio of\s+|^(?:מה(?:ו)?\s+היחס בין|חשב(?:י|ו)?\s+(?:את\s+)?היחס בין)\s+/iu,ratioSeparator],
    // "What percentage of total is part?" explicitly names the denominator first.
    ['percentage',/^(?:please\s+)?what percentage of\s+/iu,/^is\s+/iu,true],
    ['percentage',/^(?:please\s+)?what percentage is\s+|^(?:מה(?:ו)?\s+האחוז של|כמה אחוזים מהווה|איזה אחוז מהווה|חשב(?:י|ו)?\s+(?:את\s+)?האחוז של)\s+/iu,percentageSeparator],
    ['difference',/^(?:please\s+)?(?:(?:what is|calculate|find|show)\s+(?:the\s+)?(?:absolute\s+)?difference between|(?:difference between))\s+|^(?:מה(?:ו)?\s+ההפרש בין|חשב(?:י)?\s+(?:את\s+)?ההפרש בין)\s+/iu],
    ['compare',/^(?:please\s+)?compare\s+|^השוו?ה?\s+(?:את\s+)?|^השווי\s+(?:את\s+)?/iu],
    ['sum',/^(?:please\s+)?(?:(?:calculate|find|what is)\s+(?:the\s+)?sum of|sum|add)\s+|^(?:חשב(?:י)?\s+(?:את\s+)?(?:ה)?סכום(?:\s+של)?|מה(?:ו)?\s+הסכום של)\s+/iu],
    ['subtract',/^(?:please\s+)?(?:calculate|compute|what is)\s+|^חשב(?:י)?\s+/iu]
  ]
  const command=commands.find(([,pattern])=>pattern.test(body))
  if(!command)return
  const [operation,pattern,separatorPattern,denominatorFirst]=command
  let text=body.replace(pattern,'').trim()
  const operands:FieldOperand[]=[]
  while(text&&operands.length<4){
    const match=(operation==='percentage'?percentageOperandPattern:operandPattern).exec(text)
    if(!match)return
    const label=(match[1]??match[2]??match[3]).trim(),file=(match[4]??match[5]??match[6])?.trim()
    if(!label||file!==undefined&&(!file||file.length>255||/[\p{C}]/u.test(file)))return
    operands.push({label,...(file===undefined?{}:{file})})
    text=text.slice(match[0].length).trim()
    if(text){
      const separator=(separatorPattern??(operation==='subtract'?minusSeparator:listSeparator)).exec(text)
      if(!separator)return
      text=text.slice(separator[0].length).trim()
      if(!text)return
    }
  }
  if(text)return
  if(across){
    if(operation!=='compare'||operands.length!==1||operands[0].file)return
  }else if(operation==='sum'?operands.length<2:operands.length!==2)return
  const normalized=operands.map(o=>JSON.stringify([o.label.normalize('NFC').toLowerCase().replace(/\s+/gu,' '),o.file?.normalize('NFC')]))
  if(new Set(normalized).size!==operands.length)return
  if(denominatorFirst)operands.reverse()
  return {operation,operands,across}
}

// Use the same locale-safe numeric parser and exact decimal grid as the
// existing independently qualified data-passage comparison. Units are
// literal, case-preserving tokens: no exchange rate, scale, or semantic
// unit conversion is inferred. Ambiguous currency symbols are excluded.
const qualifier=/^(?:about|approx(?:imate(?:ly)?)?|estimated?|forecast|preliminary|provisional|pending|draft|unknown|more|less|roughly|around|circa|בערך|בקירוב|משוער(?:ת)?|חזוי(?:ה)?|צפוי(?:ה)?|טרם|ראשוני(?:ת)?|غير|تقريبا)$/iu
const unitPattern=/^(?:[\p{L}µμ°][\p{L}\p{M}\p{N}µμ°²³/·.'״-]{0,23}|[%٪]|[₪€])$/u
function quantity(text:string):Quantity|undefined{
  const prefix=/^([+−-]?)([₪€]\s*|[A-Z]{3}\s+)([+−-]?[\p{Nd}.,٫٬]+)$/u.exec(text.trim())
  const suffix=/^([+−-]?[\p{Nd}.,٫٬]+)(?:(?:\s+([^\s]+))|([%٪₪€]))?$/u.exec(text.trim())
  if(!prefix&&!suffix)return
  if(prefix?.[1]&&/^[+−-]/u.test(prefix[3]))return
  const unit=prefix?prefix[2].trim():suffix![2]??suffix![3]??''
  if(unit&&(!unitPattern.test(unit)||qualifier.test(unit)))return
  const value=measurementDecimal(prefix?prefix[1]+prefix[3]:suffix![1])
  if(value===undefined||value.length>60)return
  const amount=exactDifference(value,'0')
  if(amount===undefined)return
  return {amount,unit,percent:unit==='%'||unit==='٪'}
}
const valueOf=(s:SourceRef)=>s.text.slice(s.text.indexOf(':')+1).trim()
const negate=(s:string)=>s.startsWith('-')?s.slice(1):'-'+s
const absolute=(s:string)=>s.replace(/^-/u,'')
const negative=(s:string)=>s.startsWith('-')

// Ratios of recorded values on known offset scales are not ratios of the
// underlying physical quantity. Other identical units are literal only.
const offsetScale=/^(?:°[CF]|℃|℉|deg[CF]|Celsius|Fahrenheit|צלזיוס|פרנהייט)$/iu

// Amounts have already been normalized to exact canonical decimals by
// exactDifference/exactProduct. Put both on the same integer grid, reduce
// the quotient, and display a decimal only when its expansion terminates.
function exactQuotient(numerator:string,denominator:string,percent:boolean){
  const places=Math.max(...[numerator,denominator].map(s=>s.split('.')[1]?.length??0))
  const units=(s:string)=>{
    const [whole,fraction='']=s.split('.')
    return BigInt(whole+fraction.padEnd(places,'0'))
  }
  let n=units(numerator)*(percent?100n:1n),d=units(denominator)
  if(d<0n){n=-n;d=-d}
  let a=n<0n?-n:n,b=d
  while(b){const remainder=a%b;a=b;b=remainder}
  n/=a;d/=a
  let residual=d,twos=0,fives=0
  while(residual%2n===0n){residual/=2n;twos++}
  while(residual%5n===0n){residual/=5n;fives++}
  if(residual!==1n)return {value:n+'/'+d,fraction:true}
  const decimals=Math.max(twos,fives)
  const scaled=(n<0n?-n:n)*10n**BigInt(decimals)/d
  const digits=scaled.toString().padStart(decimals+1,'0')
  const value=(n<0n?'-':'')+(decimals?digits.slice(0,-decimals)+'.'+digits.slice(-decimals):digits)
  return {value,fraction:false}
}
export const literalRecord=(source:SourceRef,n:number)=>'```source-record\n'+source.text+'\n```\n\n[S'+n+']'
export const literalFieldLabel=(s:string)=>'`'+s+'`'

function uniqueQuantity(match:FieldMatch,numbers:(Quantity|undefined)[]):Quantity|undefined{
  if(match.limited||!match.count||match.count!==match.sources.length)return
  const first=numbers[0]
  return first&&numbers.every(n=>n&&n.unit===first.unit&&n.amount===first.amount)?first:undefined
}

export function fieldArithmeticAnswer(request:FieldCalculation,groups:BoundField[],locale:Locale){
  const he=locale==='he',sources:SourceRef[]=[],lines:string[]=[],computed:{kind:'mathematics',status:'computed'}[]=[]
  const limit=groups.reduce((n,g)=>n+g.match.count,0)>10
  const finish=()=>{
    const audit:FactualAudit={version:1,risk:'complex',revised:false,claims:[...sources.map(s=>({kind:/\d/u.test(s.text)?'quantity' as const:'explanation' as const,status:'source' as const})),...computed],counts:{source:sources.length,computed:computed.length,provisional:0,omitted:0}}
    return {content:lines.join('\n\n'),sources,factualAudit:audit,inputTokens:0,outputTokens:0}
  }
  if(limit){lines.push(he?'נמצאו יותר מעשר רשומות מתאימות. יש לצמצם את החישוב כדי שאוכל להציג את כל הראיות.':'More than ten matching records were found. Narrow the calculation so I can show all its evidence.');return finish()}
  if(groups.length<2){lines.push(he?'נדרשים לפחות שני מסמכי Word מצורפים כדי לערוך את ההשוואה.':'At least two attached Word documents are needed for this comparison.');return finish()}
  for(const [i,group] of groups.entries()){
    lines.push((he?'**ערך ':'**Value ')+(i+1)+'** · '+literalFieldLabel(group.label))
    if(group.fileAmbiguous){lines.push(he?'שם הקובץ אינו מזהה קובץ מצורף יחיד.':'The filename does not identify exactly one current attachment.');continue}
    if(group.match.limited){lines.push(he?'לא ניתן להציג את הרשומה המלאה.':'The complete record cannot be displayed.');continue}
    if(!group.match.count){lines.push(he?'לא נמצאה שורת רשומה עם התווית המדויקת.':'No standalone record with the exact label was found.');continue}
    for(const ref of group.match.sources){sources.push(ref);lines.push(literalRecord(ref,sources.length))}
    if(group.match.sources.some(ref=>!valueOf(ref)))lines.push(he?'לפחות שורת רשומה אחת אינה מכילה ערך אחרי התווית.':'At least one record has no value after the label.')
  }
  if(groups.some(g=>g.fileAmbiguous||g.match.limited||!g.match.count||g.match.count!==g.match.sources.length)){
    lines.push(he?'אין די ראיות לחישוב מדויק מכל הערכים המבוקשים.':'There is insufficient record evidence to calculate all requested values exactly.');return finish()
  }
  const raw=groups.map(g=>g.match.sources.map(s=>quantity(valueOf(s))))
  const flat=raw.flat()
  const convert=flat.every((q):q is Quantity=>!!q&&durationFactors.has(q.unit))&&new Set(flat.map(q=>q?.unit)).size>1
  let converted=raw
  if(convert){
    converted=raw.map(row=>row.map(q=>{
      const amount=exactProduct(q!.amount,durationFactors.get(q!.unit)!)
      return amount===undefined?undefined:{amount,unit:'s',percent:false}
    }))
  }
  const numbers=groups.map((g,i)=>uniqueQuantity(g.match,converted[i]))
  // An explicit comparison of nonnumeric records can still establish literal
  // equality or difference. Never infer semantic equivalence from wording.
  if(request.operation==='compare'&&numbers.some(n=>!n)){
    const values=groups.map(g=>new Set(g.match.sources.map(valueOf)))
    if(values.every(v=>v.size===1&&![...v].includes(''))){
      const same=new Set(values.map(v=>[...v][0])).size===1
      lines.push(same?(he?'הערכים הרשומים זהים בתווים.':'The recorded values have identical text.'):(he?'הערכים הרשומים שונים בתווים.':'The recorded values have different text.'))
    }
  }
  const first=numbers[0]
  if(!first||!numbers.every((n):n is Quantity=>!!n&&n.unit===first.unit)){
    lines.push(he?'לא ניתן לאמת חישוב מספרי מדויק בלי ערך יחיד לכל קבוצה ויחידות זהות או המרה מדויקת מוכרת.':'An exact numeric calculation requires one consistent numeric value per group and matching units or a known exact conversion.');return finish()
  }
  if(convert){
    lines.push(he?'המרת משכי הזמן הרשומים לשניות באמצעות מקדמי המרה מדויקים.':'The recorded durations are converted exactly to seconds.')
    for(const [i,row] of raw.entries())for(const q of row){
      const factor=durationFactors.get(q!.unit)!
      lines.push('`'+(i+1)+': '+q!.amount+' × '+factor+' = '+exactProduct(q!.amount,factor)+' s`')
    }
  }
  const show=(value:string,difference:boolean)=>value+(first.percent&&difference?(he?' נקודות אחוז':' percentage points'):first.unit?' '+first.unit:'')
  let answer:string|undefined
  if(request.operation==='ratio'||request.operation==='percentage'){
    const denominator=numbers[1],percent=request.operation==='percentage'
    if(offsetScale.test(first.unit)){
      lines.push(he?'לא ניתן להסיק יחס בין הגדלים מיחידות בעלות נקודת אפס מוזזת.':'A ratio of the quantities cannot be inferred from units with an offset zero point.');return finish()
    }
    if(denominator.amount==='0'){
      lines.push(he?'הערך במכנה הוא אפס, ולכן החלוקה אינה מוגדרת.':'The denominator is zero, so division is undefined.');return finish()
    }
    if(percent&&(negative(first.amount)||negative(denominator.amount))){
      lines.push(he?'חישוב אחוז מערך דורש כאן מונה אי-שלילי ומכנה חיובי. אפשר לבקש יחס חשבוני מפורש בין הערכים החתומים.':'This percentage-of calculation requires a nonnegative numerator and a positive denominator. You can request an explicit signed numeric ratio instead.');return finish()
    }
    const quotient=exactQuotient(first.amount,denominator.amount,percent)
    const display=percent?(quotient.fraction?'('+quotient.value+')%':quotient.value+'%'):quotient.value
    lines.push((he?'חישוב לפי הערכים הרשומים':'Calculation using the recorded values')+' · `('+first.amount+') ÷ ('+denominator.amount+')'+(percent?' × 100%':'')+'`')
    if(first.percent)lines.push(he?'זהו יחס בין האחוזים הרשומים עצמם. אין בכך מידע על היחס בין הכמויות שמהן חושבו.':'This compares the recorded percentages themselves. The ratio of the quantities from which they were calculated is unknown.')
    answer=(percent?(he?'האחוז המחושב במדויק':'Exact percentage of the recorded value'):(he?'היחס המספרי המדויק':'Exact numeric ratio'))+' · **'+display+'**'
  }else if(request.operation==='sum'){
    let sum='0'
    for(const n of numbers){const next=exactDifference(sum,negate(n.amount));if(next===undefined)return finish();sum=next}
    answer=(he?'סכום הערכים הרשומים':'Sum of the recorded values')+' · **'+show(sum,false)+'**'
  }else if(request.operation==='subtract'||request.operation==='difference'){
    const delta=exactDifference(first.amount,numbers[1].amount)
    if(delta===undefined)return finish()
    if(request.operation==='difference')answer=(he?'הפרש מוחלט':'Absolute difference')+' · **'+show(absolute(delta),true)+'**\n\n'
    else answer=''
    answer+=(he?'הערך הראשון פחות השני':'First value minus second')+' · **'+show(delta,true)+'**'
  }else{
    let lo=0,hi=0
    for(let i=1;i<numbers.length;i++){
      if(negative(exactDifference(numbers[i].amount,numbers[lo].amount)!))lo=i
      const diff=exactDifference(numbers[i].amount,numbers[hi].amount)!
      if(diff!=='0'&&!negative(diff))hi=i
    }
    const spread=exactDifference(numbers[hi].amount,numbers[lo].amount)!
    if(spread==='0')answer=he?'כל הערכים המספריים הרשומים שווים.':'All recorded numeric values are equal.'
    else{
      const extreme=(n:number)=>numbers.flatMap((x,i)=>x.amount===numbers[n].amount?[i+1]:[]).join(', ')
      answer=(he?'הערך הגבוה ביותר':'Highest recorded value')+' · '+extreme(hi)+' · **'+show(numbers[hi].amount,false)+'**\n\n'+
        (he?'הערך הנמוך ביותר':'Lowest recorded value')+' · '+extreme(lo)+' · **'+show(numbers[lo].amount,false)+'**\n\n'+
        (he?'הפרש בין הגבוה לנמוך':'Highest minus lowest')+' · **'+show(spread,true)+'**'
    }
  }
  lines.push(answer);computed.push({kind:'mathematics',status:'computed'})
  return finish()
}
