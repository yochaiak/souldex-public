import type {Locale,Message} from './kinds'
import {studio,uid} from './tools'
import {hebrewQuantity} from './hebrewQuantity'
import {commonForms} from './hebrewForms.ts'

type Hooks={signal:AbortSignal,phase:(label:string)=>void}
type Request={action:string,expression:string,variable?:string,bounds?:string[],numberFormat?:'digit'|'number'}
type Result={exact:string,latex:string,approx?:string,error?:string}

// Pick self-contained expressions or bounded word problems. Other prose
// and instructions to change a project stay with the conversational assistant.
const actions:[string,RegExp,string,string][]=[
  ['derivative',/^(?:differentiate|derive|(?:first )?derivative(?: of)?|d\/d([xyzt])|גזור|תגזור|ה?נגזרת(?: של)?)\s*/iu,'Derivative','נגזרת'],
  ['integral',/^(?:integrate|(?:definite |indefinite )?integral(?: of)?|∫|ה?אינטגרל(?: של)?)\s*/iu,'Integral','אינטגרל'],
  ['solve',/^(?:solve(?: the equation)?|פתור|תפתור)(?: (?:את )?המשוואה)?\s+/iu,'Solutions','פתרונות'],
  ['factor',/^(?:factor(?:i[sz]e)?|פרק לגורמים)\s+/iu,'Factorization','פירוק לגורמים'],
  ['expand',/^(?:expand|פתח סוגריים)\s+/iu,'Expansion','פתיחת סוגריים'],
  ['simplify',/^(?:simplify|פשט|צמצם)\s+/iu,'Simplification','פישוט'],
  ['det',/^(?:determinant|det|דטרמיננטה)(?: of| של)?\s*(?=\[)/iu,'Determinant','דטרמיננטה'],
  ['inverse',/^(?:inverse(?: matrix)?|מטריצה הופכית)(?: of| של)?\s*(?=\[)/iu,'Inverse','מטריצה הופכית'],
  ['eigenvalues',/^(?:eigenvalues|ערכים עצמיים)(?: of| של)?\s*(?=\[)/iu,'Eigenvalues with multiplicity','ערכים עצמיים כולל ריבוי'],
  ['rank',/^(?:rank|דרגת המטריצה)(?: of)?\s*(?=\[)/iu,'Rank','דרגה'],
  ['mean',/^(?:mean|average|ה?ממוצע)(?: of| של)?\s+/iu,'Arithmetic mean','ממוצע חשבוני'],
  ['median',/^(?:median|ה?חציון)(?: of| של)?\s+/iu,'Median','חציון'],
  ['stdev',/^(?:sample standard deviation|סטיית תקן מדגמית)(?: of| של)?\s+/iu,'Sample standard deviation','סטיית תקן מדגמית'],
  ['std',/^(?:(?:population )?standard deviation|סטיית תקן)(?: of| של)?\s+/iu,'Population standard deviation','סטיית תקן באוכלוסייה'],
  ['evaluate',/^(?:evaluate|compute|calculate)\s+/iu,'Result','תוצאה'],
]
const allowed=new Set('x y z t a b c n pi e i sin cos tan asin acos atan sinh cosh tanh abs sqrt log ln exp factorial floor ceil'.split(' '))

function formula(s:string){
  if(!s||s.length>512||/[^0-9a-z()+*/^,.! =\[\]-]/u.test(s))return false
  const words=s.replace(/\d(?:\.\d+)?e[+-]?\d+/gu,'0').match(/[a-z]+/gu)??[]
  return words.every(w=>allowed.has(w))&&/[\da-z]/iu.test(s)
}

function request(last:Message):Request|undefined{
  if(last.role!=='user'||last.mode==='build'||last.attachments?.length||last.content.length>700)return
  const quantity=!last.inputVersion&&!last.inputWriting&&!last.datasets?.length&&hebrewQuantity(last.content)
  if(quantity)return {action:'evaluate',...quantity}
  const input=commonForms(last.content.trim().toLowerCase()).replace(/[?؟]+$/gu,'').replace(/\s+/gu,' ')
    .replace(/^(?:(?:can|could|would) you |please |בבקשה |אפשר |אתה יכול )+/iu,'')
    .replace(/^(?:what(?: is|'s)|how much is|find|calculate|compute|מה(?:ו|י)?|כמה(?: זה)?|חשב|תחשב)(?: לי)?\s+(?:(?:the|את)\s+)?/iu,'')
  const command=actions.find(([,pattern])=>pattern.test(input))
  let action=command?.[0]??'evaluate'
  let variable=command?.[1].exec(input)?.[1]
  let expression=(command?input.replace(command[1],''):input).trim()
    .replace(/^[\x60$](.+)[\x60$]$/u,'$1')
    .replace(/×|·/gu,'*').replace(/÷/gu,'/').replace(/−/gu,'-').replace(/π/gu,'pi')
    .replace(/²/gu,'^2').replace(/³/gu,'^3').replace(/√\s*(\d+|\()/gu,(_,x)=>x==='('?'sqrt(':'sqrt('+x+')')
    .replace(/^(\d+(?:\.\d+)?)\s*%\s*(?:of|מ[־-]?)\s*(.+)$/iu,'($1/100)*($2)')
    .replace(/=(?=$)/u,'')
  if(action==='evaluate'&&expression.includes('='))action='solve'
  let bounds:string[]|undefined
  if(['derivative','integral','solve'].includes(action)){
    const end=expression.match(/\s+(?:with respect to |w\.?r\.?t\.? |for |לפי |עבור |d)([xyztabcn])$/u)
    if(end){variable=end[1];expression=expression.slice(0,end.index)}
    const range=expression.match(/^(.+?)\s+(?:from\s+|מ[־-]?\s*)(.+?)\s+(?:to\s+|עד\s+)(.+)$/u)
    if(action==='integral'&&range){
      expression=range[1]
      bounds=range.slice(2)
      if(!bounds.every(formula))return
    }
    const differential=expression.match(/\s*d([xyzt])$/u)
    if(action==='integral'&&differential){variable=differential[1];expression=expression.slice(0,differential.index)}
  }
  if(!formula(expression))return
  if(!command&&input===last.content.trim().toLowerCase().replace(/[?؟]+$/gu,'')){
    if(last.inputVersion||last.inputWriting||!/[+*/^=!²³×÷√-]|\w+\(/u.test(input))return
    if(/^\d{1,4}[-/]\d{1,2}[-/]\d{1,4}$/u.test(input))return
  }
  return {action,expression,variable,bounds}
}

export const mathIntent=(last:Message)=>!!request(last)

export async function mathTurn(last:Message,locale:Locale,h:Hooks){
  const input=request(last)
  if(!input)return
  const {numberFormat,...calculation}=input
  const he=locale==='he'
  const reply=(content:string,mathVerified=false)=>({content,mathVerified,inputTokens:0,outputTokens:0})
  h.signal.throwIfAborted()
  h.phase(he?'חישוב מקומי':'Calculating locally')
  const id=uid()
  const cancel=()=>void studio({op:'math_stop',id}).catch(()=>{})
  h.signal.addEventListener('abort',cancel,{once:true})
  try{
    const result=await studio<Result>({op:'math',id,request:calculation})
    h.signal.throwIfAborted()
    if(result.error==='domain')return reply(he?'הביטוי אינו מוגדר עבור הקלט הזה.':'The expression is undefined for this input.')
    if(result.error==='singular')return reply(he?'המטריצה סינגולרית ואין לה מטריצה הופכית.':'The matrix is singular, so it has no inverse.')
    if(result.error==='variable')return reply(he?'לפי איזה משתנה לחשב?':'Which variable should I use?')
    if(result.error||!result.latex)return reply(he?'לא הצלחתי לאמת תוצאה. נסה ביטוי קצר יותר עם סוגריים מפורשים.':
      'I couldn’t verify a result. Try a shorter expression with explicit parentheses.')
    if(numberFormat&&/^[0-9]+$/u.test(result.exact)){
      if(numberFormat==='number'||result.exact.length===1)return reply(result.exact,true)
      return reply(he?`התוצאה היא ${result.exact}, ויש בה ${result.exact.length} ספרות.`:
        `The result is ${result.exact}, which has ${result.exact.length} digits.`,true)
    }
    const action=actions.find(([key])=>key===input.action)!
    const label=he?action[3]:action[2]
    const approx=result.approx?' \\approx '+result.approx:''
    return reply(label+'\n\n$$\n'+result.latex+approx+'\n$$',true)
  }catch{
    h.signal.throwIfAborted()
    return reply(he?'החישוב המקומי לא הושלם. אין לי תוצאה מאומתת.':'The local calculation didn’t finish. I don’t have a verified result.')
  }finally{
    h.signal.removeEventListener('abort',cancel)
  }
}
