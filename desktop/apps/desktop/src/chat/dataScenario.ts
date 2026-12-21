// Uniform proportional changes commute with summation. Keep percentages
// outside SQL to avoid rounding or narrowing the source's decimal type.
import type {DataColumn,DataStep} from './dataTypes'
import {integer,normalize,quote,resolve} from './dataExactScope'

export type Scenario={field:string,weight?:string,rate:string,decrease:boolean}

export function scenario(text:string,columns:DataColumn[]){
  if(text.length>640)return
  const body=normalize(text).replace(/[?!.؟]+$/u,'').trim()
  const match=/^(?:what (?:if|would (?:happen|the total be) if)|מה (?:יקרה|יהיה|יהיה הסכום) אם) (.+?) (increased?|decreased?|rose|fell|grew|dropped|goes up|goes down|עלה|עלתה|יעלה|תעלה|ירד|ירדה|תירד|יגדל|תגדל|יקטן|תקטן) (?:by |ב[־-]?\s*)?(\d{1,6}(?:\.\d{1,6})?)\s*%(?:,? (?:with |and |כאשר |ו)(.+?) (?:unchanged|held constant|stays? (?:the same|constant)|remains? (?:the same|constant)|ללא שינוי|נשארת קבועה|נשאר קבוע))?$/u.exec(body)
  if(!match)return
  const field=resolve(columns,match[1]),weight=match[4]?resolve(columns,match[4]):undefined
  if(!field||!integer.test(field.type)||match[4]&&(!weight||!integer.test(weight.type)||field===weight))return
  const decrease=/^(?:decrease|fell|dropped|goes down|ירד|תירד|יקטן|תקטן)/u.test(match[2])
  if(decrease&&Number(match[3])>100)return
  return {field:field.name,weight:weight?.name,rate:match[3],decrease}
}

export function scenarioSql(s:Scenario,table:string){
  const x=quote(s.field)+(s.weight?' * '+quote(s.weight):'')
  // Reconcile the full sum with two disjoint subsums. The population
  // includes null rows, which cannot contribute to any of the three sums.
  const columns=['count(*)','count('+x+')','sum('+x+')',
    'sum('+x+') FILTER (WHERE '+x+' >= 0)','sum('+x+') FILTER (WHERE '+x+' < 0)',
    'count(*) FILTER (WHERE ('+x+') IS NULL)']
  return 'SELECT '+columns.map((expr,i)=>expr+' AS v'+(i+1)).join(', ')+' FROM '+table
}

function check(ok:unknown):asserts ok{if(!ok)throw Error('data_verification')}
function number(value:string|null){
  check(typeof value==='string'&&/^-?\d{1,40}(?:\.\d{1,38})?$/.test(value))
  return {n:BigInt(value.replace('.','')),scale:value.split('.')[1]?.length??0}
}
function fixed(n:bigint,scale:number){
  if(!scale)return String(n)
  const s=(n<0n?-n:n).toString().padStart(scale+1,'0')
  return (n<0n?'-':'')+s.slice(0,-scale)+'.'+s.slice(-scale).replace(/0+$/,'')
}
const value=(n:bigint,k:number)=>'**'+fixed(n,k).replace(/\.$/,'')+'**'

export function scenarioAnswer(s:Scenario,step:DataStep,total:bigint,he:boolean,label:(name:string)=>string){
  check(!step.approximate&&!step.limited&&!step.preview&&step.total==='1'&&step.rows.length===1&&
    step.columns.join(',')==='v1,v2,v3,v4,v5,v6'&&step.rows[0].length===6)
  const [all,used,sum,positive,negative,excluded]=step.rows[0]
  check(all===String(total)&&used&&excluded&&/^\d+$/.test(used)&&/^\d+$/.test(excluded)&&
    BigInt(used)+BigInt(excluded)===total)
  if(BigInt(used)===0n){
    check(sum===null&&positive===null&&negative===null)
    return he?'אין שורות עם כל הערכים הדרושים לתרחיש.':'No rows have all the values required for this scenario.'
  }
  const base=number(sum),plus=number(positive??'0'),minus=number(negative??'0')
  const k=Math.max(base.scale,plus.scale,minus.scale)
  const align=(x:ReturnType<typeof number>)=>x.n*10n**BigInt(k-x.scale)
  check((positive!==null||negative!==null)&&plus.n>=0n&&(negative===null||minus.n<0n)&&align(base)===align(plus)+align(minus))
  const rate=number(s.rate),factor=10n**BigInt(rate.scale+2)
  const delta=base.n*rate.n*(s.decrease?-1n:1n)
  const after=base.n*factor+delta,scale=base.scale+rate.scale+2
  const measure=label(s.field)+(s.weight?' × '+label(s.weight):'')
  const assumption=label(s.field)+' '+(s.decrease?'−':'+')+s.rate+'%'+
    (s.weight?', '+label(s.weight)+(he?' ללא שינוי':' unchanged'):'')
  const report=he?
    ['תרחיש בהנחה של שינוי אחיד · '+assumption,'סכום '+measure+' לפני השינוי '+value(base.n,base.scale),
      'אחרי השינוי '+value(after,scale),'הפרש '+value(delta,scale),
      'שורות שנכללו '+used+' / '+all+' · הוחרגו בשל ערך חסר '+excluded]:
    ['Scenario assuming a uniform change · '+assumption,'Original sum of '+measure+' '+value(base.n,base.scale),
      'New sum '+value(after,scale),'Change '+value(delta,scale),
      'Rows used '+used+' / '+all+' · Excluded for missing values '+excluded]
  return report.join('  \n')
}
