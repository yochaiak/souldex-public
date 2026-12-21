import type {Conversation,Message} from './kinds'
import {editBoundary} from './editMemory'
import {privateLibraryTurn} from './libraryAnswer'
import {replayChannels} from './strategy'

type Route='lexical'|'semantic'
export const semanticMinimum=.45
export const semanticMargin=.08
export type RecallEvaluation='shadow'|'fixed'|'lexical'|'native'|'linear'|'recent'
export type RecallDecision={v:1,owner:string,request:string,turn:string,answer:string,at:number,
  language:string,score:number,margin:number,candidates:number,mode:Route,recommended:Route,
  alternative?:{turn:string,answer:string,score:number},
  observations:number,contacts:number,nonlinear:number,latestTwo:'support'|'reject'|'mixed',
  vote?:number,linear?:number}
type Source=(turn:string,answer:string)=>string|undefined

function confirmation(text:string){
  const value=text.trim().normalize('NFKC').replace(/’/gu,"'").replace(/\s+/gu,' ')
  if(/^(?:yes[, ]+)?(?:that's|that is) the (?:earlier |previous )?message I meant[.!]?$/iu.test(value)||
    /^(?:כן[, ]+)?(?:זו|זאת) ההודעה שהתכוונתי אליה[.!]?$/u.test(value))return 8
  if(/^(?:no[, ]+)?(?:that's|that is) not the (?:earlier |previous )?message I meant[.!]?$/iu.test(value)||
    /^(?:לא[, ]+)?(?:זו|זאת) לא ההודעה שהתכוונתי אליה[.!]?$/u.test(value))return -8
}
const clear=(m:Message|undefined)=>!!m&&!m.undo&&!m.datasets?.length&&!m.attachments?.length&&!m.data&&!privateLibraryTurn(m)
const flat=(s:string)=>s.replace(/\s+/gu,' ').trim()
function affine(pulses:number[]){
  let a=0,b=0
  for(const pulse of pulses){const x=pulse/8;b=b/4+(3*x+9*a)/16;a=(a+3*x)/4}
  return a*b>0?b/2:0
}

// A recalled excerpt or a model's assertion does not supply feedback.
// Require a current, explicit user reaction to a completed answer quoting
// the one originally selected, still-authorized authored exchange.
function feedback(c:Conversation,index:number,language:string,source:Source,now:number){
  const q=c.messages[index],m=c.messages[index-1],request=c.messages[index-2]
  const r=m?.objective?.recallDecision,o=m?.objective
  const pulse=q?.role==='user'?confirmation(q.content):undefined
  if(!pulse||!clear(q)||!clear(m)||!clear(request)||m.role!=='assistant'||m.state!=='done'||m.model!==c.model||
    request.role!=='user'||q.inputVersion!==c.selected||q.inputWriting!==c.writingId||
    request.inputVersion!==c.selected||request.inputWriting!==c.writingId||
    !r||r.v!==1||r.owner!==c.id||r.request!==request.id||r.language!==language||r.mode!=='semantic'||r.alternative||
    r.turn===request.id||r.answer===m.id||!Number.isFinite(r.score)||r.score<semanticMinimum||r.score>1||
    !Number.isFinite(r.margin)||r.margin<semanticMargin||r.margin>2||!Number.isSafeInteger(r.candidates)||r.candidates<2||r.candidates>32||
    !Number.isSafeInteger(r.at)||r.at<=(c.cutoff??0)||r.at>now||
    !o||o.owner!==c.id||o.request!==request.id||o.phase!=='complete'||o.version!==request.inputVersion||
    o.draft!==request.inputWriting||!o.completed?.includes('recall')||o.failed?.length!==0||
    !o.steps?.length||o.steps.some(tool=>tool!=='chat'&&tool!=='recall'))return
  const text=source(r.turn,r.answer)
  if(!text||flat(text).length<20||!flat(m.content).includes(flat(text)))return
  return {pulse,source:r.turn}
}

export async function recallRecommendation(c:Conversation,language:string,turn:string,answer:string,
  score:number,margin:number,candidates:number,source:Source,evaluation:RecallEvaluation='shadow',
  now=Date.now(),replay=replayChannels):Promise<RecallDecision|undefined>{
  const q=c.messages.at(-1)
  if(!q?.id||q.role!=='user'||!c.id||!c.model||c.origin||(c.policy!=='auto'&&c.policy!=='soul')||
    !/^[a-z][a-z-]{0,15}$/iu.test(language)||!source(turn,answer))return
  const boundary=Math.max(editBoundary(c),c.messages.length-160)
  const ids=new Set<string>(),sources=new Set<string>(),pulses:number[]=[]
  for(let i=c.messages.length-2;i>=boundary+2&&pulses.length<6;i--){
    const result=feedback(c,i,language,source,now)
    if(!result||sources.has(result.source))continue
    const confirmationId=c.messages[i].id,answerId=c.messages[i-1].id
    if(!confirmationId||!answerId||ids.has(confirmationId)||ids.has(answerId))continue
    ids.add(confirmationId);ids.add(answerId)
    sources.add(result.source)
    pulses.unshift(result.pulse)
  }
  const support=pulses.at(-2)===8&&pulses.at(-1)===8,reject=pulses.at(-2)===-8&&pulses.at(-1)===-8
  const r:RecallDecision={v:1,owner:c.id,request:q.id,turn,answer,at:now,language,score,margin,candidates,
    mode:evaluation==='shadow'?'lexical':'semantic',recommended:'semantic',observations:pulses.length,contacts:0,nonlinear:0,
    latestTwo:support?'support':reject?'reject':'mixed'}
  if(!support&&!reject)return r
  const linear=affine(pulses);r.linear=linear
  if(reject&&(evaluation==='recent'||evaluation==='linear'&&linear<-.25))r.mode='lexical'
  try{
    const state=await replay([pulses]),vote=state.states[0].vote
    Object.assign(r,{contacts:state.contacts,nonlinear:state.nonlinear,vote})
    if(reject&&vote<-.25&&vote>=-.5){
      r.recommended='lexical'
      if(evaluation==='native')r.mode='lexical'
    }
  }catch{/* Native recommendation is optional. Current eligible text remains bounded. */}
  return r
}
