import type {Conversation,Locale,Message} from './kinds'
import {editBoundary} from './editMemory'
import {replayChannels} from './strategy'
import {identityQuestion,parseIdentity,probe,proveIdentity,proofProgress,tryIdentityPoints,validPoint,type Identity,type Point,type Proof,type Probe} from './identityProof'

export type IdentityAudit={version:1,owner:string,turn:string,kind:Proof['kind'],probes:Probe[],point?:Point,values?:[string,string],
  work:Proof['work']&{historyEvaluations:number,historyCases:number,contacts:number,rankingMs:number},strategy:'direct'|'ordinary'|'soul',chosen?:Point[]}
type History={point:Point,pulses:number[],age:number}
type Hooks={signal:AbortSignal,phase:(value:string)=>void}
const key=(p:Point)=>p.join(',')
const same=(a:unknown,b:Point)=>Array.isArray(a)&&a.length===b.length&&a.every((v,i)=>v===b[i])
const comparable=(a:Identity,b:Identity)=>a.variables.length!==b.variables.length?0:a.context===b.context?1:
  a.degree===b.degree&&Math.abs(a.nodes-b.nodes)<=Math.max(4,b.nodes/3)?0.5:0.25

function available(c:Conversation,q:Message|undefined){
  const boundary=editBoundary(c)
  return !!c.id&&!c.origin&&q?.role==='user'&&q.mode!=='build'&&!q.undo&&!q.datasets?.length&&!q.attachments?.length&&!q.inputVersion&&!q.inputWriting&&
    !c.selected&&!c.writingId&&Number.isSafeInteger(boundary)&&boundary>=0&&boundary<=c.messages.length&&
    (c.editBoundary===undefined||Number.isSafeInteger(c.editBoundary)&&c.editBoundary>=0&&c.editBoundary<=c.messages.length)&&
    (c.cutoff===undefined||Number.isSafeInteger(c.cutoff)&&c.cutoff>=0&&Number.isSafeInteger(c.editBoundary))&&['auto','soul','recent'].includes(c.policy??'off')
}

// Each retained observation is remeasured against its original authored
// polynomial. A past miss is informative only if another exact point
// actually disproved that identity. The resulting data are strategy inputs,
// never evidence about the current expression's truth.
function history(c:Conversation,current:Identity,work:{historyEvaluations:number,historyCases:number},excluded:Set<string>){
  const rows=new Map<string,History>(),start=Math.max(editBoundary(c),c.messages.length-17)
  const unique=new Set<string>()
  const duplicates=new Set<string>()
  for(const m of c.messages.slice(start)){if(unique.has(m.id))duplicates.add(m.id);unique.add(m.id)}
  for(let i=start;i+1<c.messages.length-1;i++){
    const author=c.messages[i],reply=c.messages[i+1],receipt=reply.identityAudit
    if(!available(c,author)||duplicates.has(author.id)||duplicates.has(reply.id)||reply.role!=='assistant'||reply.state!=='done'||reply.undo||
      reply.attachments?.length||reply.sources?.length||reply.web?.length||reply.data||reply.version||reply.writing||reply.libraryAnswer||
      receipt?.version!==1||receipt.owner!==c.id||receipt.turn!==author.id||receipt.kind!=='counterexample'||!Array.isArray(receipt.probes)||receipt.probes.length>5)continue
    const prior=identityQuestion(author.content),weight=prior?comparable(prior,current):0
    if(!prior||!weight||!validPoint(receipt.point,prior.variables.length)||excluded.has(key(receipt.point)))continue
    const verified=probe(prior,receipt.point)
    work.historyEvaluations+=prior.nodes
    // A saved receipt must still refer to the exact authored equation.
    if(!verified||verified[0]===verified[1]||!Array.isArray(receipt.values)||receipt.values.length!==2||receipt.values[0]!==String(verified[0])||receipt.values[1]!==String(verified[1]))continue
    work.historyCases++
    const observed=new Set<string>()
    for(const sample of receipt.probes){
      if(!sample||typeof sample.unequal!=='boolean'||!validPoint(sample.point,prior.variables.length))continue
      const pointKey=key(sample.point)
      if(observed.has(pointKey)||excluded.has(pointKey))continue
      observed.add(pointKey)
      const measured=same(sample.point,receipt.point)?verified:probe(prior,sample.point)
      if(!same(sample.point,receipt.point))work.historyEvaluations+=prior.nodes
      if(!measured||(measured[0]!==measured[1])!==sample.unequal)continue
      const id=key(sample.point),row=rows.get(id)??{point:[...sample.point],pulses:[],age:0}
      const decay=Math.max(.4,1-(c.messages.length-i-2)/44)
      const pulse=Math.max(1,Math.round(16*weight*decay))*(sample.unequal?1:-1)
      row.pulses.push(pulse);row.pulses=row.pulses.slice(-16);row.age=i;rows.set(id,row)
    }
  }
  return [...rows.values()].sort((a,b)=>b.age-a.age).slice(0,8)
}

const ordinaryScore=(h:History)=>h.pulses.reduce((sum,p)=>sum+p,0)/(16+h.pulses.reduce((sum,p)=>sum+Math.abs(p),0))
// Bounded diverse conventional probes. The content-derived points are a
// reproducible baseline, not a probabilistic certificate or learned fact.
// A successful probe proves a counterexample; otherwise exact expansion
// remains necessary irrespective of the chosen sampling distribution.
function coldPoints(identity:Identity):Point[]{
  let state=2166136261
  for(const ch of identity.expression)state=Math.imul(state^ch.charCodeAt(0),16777619)>>>0
  const hashed=()=>Array.from({length:identity.variables.length},()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state%49-24})
  return [Array(identity.variables.length).fill(0),hashed(),hashed(),hashed()]
}

export async function acquireIdentity(c:Conversation,identity:Identity,signal:AbortSignal){
  const start=performance.now(),metrics={historyEvaluations:0,historyCases:0,contacts:0,rankingMs:0}
  let strategy:IdentityAudit['strategy']='direct',chosen:Point[]=[]
  const progress=proofProgress(identity)
  // Try strong, cheap current probes first. Historical lookup is useful only
  // for unresolved expensive cases. The same four-probe cap and full exact
  // proof apply to conventional, learned and cold controls.
  let proof:Proof|undefined
  if(identity.terms.length&&available(c,c.messages.at(-1)!)&&identity.potential>=80){
    const cold=coldPoints(identity)
    chosen=cold.slice(0,2)
    proof=tryIdentityPoints(identity,chosen,progress)
    if(!proof){
      // Exact current probes qualified in both independent panels. Acquired
      // ranking did not improve their work at parity, so the automatic
      // product policy uses the conventional current-query proof. The legacy
      // experimental policies remain distinct for controlled evaluation.
      const seen=new Set(chosen.map(key)),rows=c.policy==='auto'?[]:history(c,identity,metrics,seen)
      if(rows.length){
        let ranked=rows.map(row=>({row,score:ordinaryScore(row)}))
        strategy='ordinary'
        // With a single candidate there is no ranking decision to perform.
        if(c.policy!=='recent'&&rows.length>1){
          try{
            const replay=await replayChannels(rows.map(r=>r.pulses))
            signal.throwIfAborted();metrics.contacts=replay.contacts
            ranked=rows.map((row,i)=>({row,score:replay.states[i].vote}))
            strategy='soul'
          }catch{signal.throwIfAborted()}
        }
        const retained=ranked.filter(x=>x.score>0).sort((a,b)=>b.score-a.score||b.row.age-a.row.age).slice(0,2).map(x=>x.row.point)
        for(const point of retained){if(!seen.has(key(point))){chosen.push(point);seen.add(key(point))}}
      }
      for(const point of cold.slice(2)){
        if(chosen.length>=4)break
        if(!seen.has(key(point))){chosen.push(point);seen.add(key(point))}
      }
      proof=tryIdentityPoints(identity,chosen.slice(2),progress)
    }
  }
  metrics.rankingMs=performance.now()-start
  signal.throwIfAborted()
  proof??=proveIdentity(identity,[],progress)
  if(!proof)return
  const audit:IdentityAudit={version:1,owner:c.id,turn:c.messages.at(-1)!.id,kind:proof.kind,probes:proof.probes,
    point:proof.point,values:proof.values,work:{...proof.work,...metrics},strategy,chosen}
  return {proof,audit}
}

export function proofText(identity:Identity,proof:Proof,locale:Locale){
  const he=locale==='he'
  if(proof.kind==='identity')return he?'כן. זו זהות פולינומית. לאחר פתיחת הסוגריים וכינוס האיברים, ההפרש בין שני האגפים הוא פולינום האפס. לכן השוויון מתקיים לכל ערכי המשתנים.':
    'Yes. This is a polynomial identity. Expanding and collecting terms gives the zero polynomial for the difference between both sides, so the equality holds for every assignment of the variables.'
  const assignment=identity.variables.map((v,i)=>v+' = '+proof.point![i]).join(', ')
  return (he?'לא. השוויון אינו זהות. הנה דוגמה נגדית שחושבה במדויק.':'No. The equality is not an identity. Here is an exact counterexample.')+
    '\n\n`'+assignment+'`\n\n'+(he?'אגף שמאל':'Left side')+' `'+proof.values![0]+'`\n\n'+(he?'אגף ימין':'Right side')+' `'+proof.values![1]+'`'
}

function authoredIdentity(last:Message|undefined,c?:Pick<Conversation,'selected'|'writingId'|'datasets'>){
  if(!last||last.role!=='user'||last.mode==='build'||last.undo||last.libraryRequest||last.attachments?.length||last.datasets?.length||last.inputVersion||last.inputWriting||c?.selected||c?.writingId||c?.datasets?.length)return
  return identityQuestion(last.content)
}
export const identityIntent=(last:Message|undefined,c?:Pick<Conversation,'selected'|'writingId'|'datasets'>)=>!!authoredIdentity(last,c)
export async function identityTurn(c:Conversation,locale:Locale,h:Hooks){
  const identity=authoredIdentity(c.messages.at(-1),c)
  if(!identity)return
  h.signal.throwIfAborted();h.phase(locale==='he'?'בדיקה מתמטית מדויקת':'Checking the mathematical identity')
  const result=await acquireIdentity(c,identity,h.signal)
  if(!result)return {content:locale==='he'?'הביטוי חרג ממגבלת האימות המתמטי המקומי. אין לי מסקנה מאומתת.':'The expression exceeded the local exact verification budget. I could not establish a verified conclusion.',mathVerified:false,inputTokens:0,outputTokens:0}
  const content=proofText(identity,result.proof,locale)
  return {content,identityAudit:result.audit,mathVerified:true,inputTokens:0,outputTokens:0}
}

export type DraftIdentity={line:string,expression:string,content:string,kind:Proof['kind']}
// Only an explicit, unconditional identity in a draft is eligible. We do
// not interpret arbitrary equations, code examples or equations to solve.
export function checkDraftIdentities(draft:string,locale:Locale):DraftIdentity[]{
  const result:DraftIdentity[]=[];let code=false
  for(const line of draft.split('\n')){
    if(/^\s*(?:```|~~~)/u.test(line)){code=!code;continue}
    if(code||result.length>=4)continue
    const explicit=line.match(/^\s*(?:\*\*)?(?:Polynomial identity for all values|זהות פולינומית לכל ערכי המשתנים)\s*[:：](?:\*\*)?\s*(.+)$/iu)
    if(!explicit)continue
    const identity=parseIdentity(explicit[1]);if(!identity)continue
    const proof=proveIdentity(identity);if(!proof)continue
    result.push({line,expression:identity.expression,kind:proof.kind,content:proof.kind==='identity'?line:proofText(identity,proof,locale)})
  }
  return result
}

// A reviewer cannot erase a proved contradiction by asserting a different
// number of unrelated identities. Accept an edited draft only when every
// rejected expression is addressed by a currently verified related law or
// by its exact rechecked counterexample, with no unguarded repetition of
// the rejected expression. The original proof remains public in either case.
export function addressesCounterexamples(candidate:string,checked:DraftIdentity[],rejected:DraftIdentity[]){
  const unguarded=candidate.split('\n').filter(line=>!checked.some(item=>item.line===line)).join('\n')
    .replace(/\\(?:left|right)/gu,'').replace(/\\(?:cdot|times)|[×·]/gu,'*').replace(/−/gu,'-')
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/gu,digits=>'^'+[...digits].map(d=>'⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(d)).join(''))
    .replace(/[\s$`]/gu,'')
  return rejected.every(proof=>{
    const [left,right]=proof.expression.split('=')
    if(unguarded.includes(left+'='+right)||unguarded.includes(right+'='+left))return false
    return checked.some(item=>{
      const [a,b]=item.expression.split('=')
      return item.kind==='identity'&&(a===left||b===left||a===right||b===right)||
        item.kind==='counterexample'&&(a===left&&b===right||a===right&&b===left)
    })
  })
}
