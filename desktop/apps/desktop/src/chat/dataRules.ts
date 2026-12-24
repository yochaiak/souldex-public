// A question about the rules of one table: which search to run, how a later
// question continues an earlier answer, and what is said about the result.
import {traceReply} from './analysisTrace'
import {documentCount} from './dataCollectionQuery'
import {compared,rulesText,unsupportedTables,verifiedRules,type RuleForm,type RulesPlan,type RulesProof} from './dataRuleProof'
import {ruleQuestion,type RuleQuestion} from './dataRuleQuestion'
import type {DataPlan,DataReceipt,DatasetRef} from './dataTypes'
import type {Conversation,Locale,Message} from './kinds'

/** A rules question with the unbroken series of rules answers before it. */
export type RuleRequest={question:RuleQuestion,chain:DataReceipt[]}
type Hooks={hasModel:boolean,phase:(en:string,he:string)=>void,check:()=>Promise<void>,
  query:(plan:DataPlan)=>Promise<DataReceipt>,summary:()=>NonNullable<DataReceipt['verification']>,record:(d:DataReceipt)=>void}
const tableFormat=/^(?:csv|tsv|xlsx|xlsm|xls|ods)$/u
const tablePart=/\b(?:rows?|columns?|tables?|spreadsheets?|(?:work)?sheets?|workbooks?|csv|excel|records?|fields?)\b|שורות|שורה|עמודות|עמודה|טבלה|טבלת|גיליון|גליון|אקסל|רשומות/iu
// These words name a total in general when no column has that name.
const general=/^(?:the )?(?:(?:grand|sub|overall|final) ?)?(?:totals?|sums?|balances?|amounts?|numbers|math)$|^(?:ה?(?:סכומים|סכום|סה"כ|סיכום|יתרה|מספרים)(?: ה?כולל(?:ים)?)?)$/iu
const most=6

export function ruleRequest(c:Conversation,refs:DatasetRef[]):RuleRequest|undefined{
  const history=c.messages.slice(0,-1).reverse(),ask=c.messages.at(-1)!.content,files=refs.map(r=>r.name)
  const same=(m:Message)=>m.role==='user'&&m.datasets?.length===refs.length&&m.datasets.every((g,i)=>g.id===refs[i].id)
  const chain:DataReceipt[]=[]
  let other=false,tried:RuleQuestion|undefined
  for(let i=0;i+1<history.length;i+=2){
    const m=history[i],q=history[i+1]
    if(m.role!=='assistant'||!same(q))break
    if(m.state==='done'&&m.data&&verifiedRules(m.data,c.id)){chain.push(m.data);continue}
    // A stopped attempt, a question about the calculation and a short reply
    // about rules leave the subject as it was.
    const parsed=ruleQuestion(q.content,files,{})
    if(m.state==='stopped'||m.state==='error'){if(!chain.length)tried??=parsed;continue}
    if(traceReply(c.id,q,m)||m.state==='done'&&!m.data&&(parsed?.ask==='rows'||parsed?.ask==='more'))continue
    other=!chain.length&&!!m.data
    break
  }
  const last=verifiedRules(chain[0],c.id)
  const question=ruleQuestion(ask,files,last&&{files:last.files??(last.name?[last.name]:[]),sheets:last.sheets?.map(s=>s.name),
    columns:last.columns?.map(v=>v.name)})
  if(question)return question.vague&&other?undefined:{question,chain}
  // "Check again" after Stop repeats the question that was stopped.
  if(!last&&tried&&ruleQuestion(ask,files,{})?.ask==='again')return {question:tried,chain}
}

/** The rules of an earlier answer that some rows disagree with. */
function earlier(p:RulesProof):RulesPlan['given']{
  if(p.status!=='found'||!p.columns||!p.rules)return null
  const rules=p.rules.filter(r=>r.disagree).slice(0,most).map(({kind,target,terms,constant,denominator,blank}):RuleForm=>
    ({kind,target,terms:terms.map(({columns,n})=>({columns:[...columns],n})),constant,denominator,blank}))
  return rules.length?{file:p.file!,sheet:p.sheet!,columns:p.columns.map(c=>c.index),rules}:null
}

export async function ruleTurn(c:Conversation,refs:DatasetRef[],locale:Locale,{question:r,chain}:RuleRequest,h:Hooks):
  Promise<{content:string,data?:DataReceipt}|undefined>{
  const t=(en:string,he:string)=>locale==='he'?he:en,fresh=!chain.length
  const tables=refs.some(g=>g.formats?Object.entries(g.formats).some(([k,n])=>n>0&&tableFormat.test(k)):true)
  // Documents have rules and totals of their own. A question that names no
  // part of a table is about them.
  if(fresh&&documentCount(refs)&&(!tables||r.ask==='explain')&&!tablePart.test(c.messages.at(-1)!.content))return
  if(refs.some(g=>g.live)||!tables)return r.weak?undefined:{content:unsupportedTables(locale)}
  const last=verifiedRules(chain[0],c.id),base=chain.find(d=>!d.plan.rules!.given),before=base?.plan.rules
  const current=chain[0]?.version===refs.map(g=>g.version).join(':')
  const plain:RulesPlan={focus:'check',show:'rules',offset:0,file:'',sheet:'',columns:'',given:null}
  // A table that is named without its kind is a sheet of the only file.
  const single=refs.length===1&&refs[0].files===1
  const file=r.file??(single?undefined:r.table),sheet=r.sheet??(single?r.table:undefined),moved=!!file||!!sheet
  const place={file:file??last?.file??'',sheet:sheet??(file?'':last?.sheet??'')}
  let next:RulesPlan
  let ask=r.ask
  // The rows and the order of an answer belong to the version that was read.
  if((ask==='rows'||ask==='more')&&(!current||moved))ask='again'
  if(ask==='rows'){
    const given=last&&earlier(last)
    if(!given)return {content:last&&compared(last)&&last.rules.length?t('No rows disagree with the rules in the last answer.','אין שורות שלא מתאימות לכללים שבתשובה האחרונה.'):
      t('The last answer has no rule, so there are no rows that disagree.','בתשובה האחרונה אין כלל, ולכן אין שורות שלא מתאימות לו.')}
    next={...plain,file:given.file,sheet:given.sheet,show:'rows',given}
  }else if(ask==='more'){
    const shown=verifiedRules(base,c.id),offset=before?before.offset+(shown?.rules?.length??0):0
    if(!before||!shown||offset>=(shown.available??0))return {content:t('There are no more rules to show.','אין כללים נוספים להצגה.')}
    next={...before,offset}
  }else if(ask==='again')next={...plain,...(before??{}),offset:0,given:null,...place,...(r.ask==='rows'?{show:'rows' as const}:{})}
  else next={...plain,...place,show:ask==='equal'?'equal':'rules',columns:r.columns??'',
    focus:ask==='explain'||ask==='equal'?'explain':r.weak&&before&&!fresh?before.focus:'check'}

  h.phase('Checking source versions','בדיקת גרסאות המקורות')
  const run=async(rules:RulesPlan)=>{
    const d=await h.query({kind:'rules',table:'',join:'',left:'',right:'',filters:[],group:[],metrics:[],sort:'',descending:false,limit:0,
      terms:'',format:'none',rules})
    if(d.rules){
      d.verification={...h.summary(),rules:{...d.rules,owner:c.id}}
      delete d.rules
    }
    const p=verifiedRules(d,c.id)
    if(!p)throw Error('data_verification')
    return {d,p}
  }
  let {d,p}=await run(next)
  // "The total" may mean every total, and another table may have other columns.
  if(p.status==='columns'&&next.columns&&(general.test(next.columns)||ask==='again'&&moved))({d,p}=await run({...next,columns:''}))
  // "טבלת המכירות" and "גיליון המכירות" add an article to the name.
  if(p.status==='sheet'&&/^ה[\u05d0-\u05ea]{2}/u.test(next.sheet)&&!next.given)({d,p}=await run(next={...next,sheet:next.sheet.slice(1)}))
  if(p.status==='sheet'&&r.table&&(p.sheetCount??0)<2)({d,p}=await run({...next,sheet:''}))
  // A form that also fits other requests is answered here only with a rule.
  if(r.weak&&p.status!=='found'&&(fresh?h.hasModel||!!r.columns&&!p.named?.length:h.hasModel&&p.status==='columns'&&!p.named?.length))return
  h.record(d)
  await h.check()
  return {content:rulesText(d,p,locale),data:d}
}
