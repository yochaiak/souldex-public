import { validFilenameOptions } from './filenameQuestion'
import { RotateCcw } from 'lucide-react'
import {CombinedList,CombinedToggle,Literal,combinedHelp,mixedInput,mixedResult,type Combined} from './CombinedList'
import type { ExampleQuestion, ListProbe, Locale } from './engine'
import type { Copy } from './copy'
import { bytes, limits } from './attachmentScope'

// The probe always asks whether to keep the input unchanged (first option)
// or transform it (second option). Keep decomposed Unicode visible in code.
export const textLists={
  trim:['[" A "]','["A"]'],
  empty:['[""]','[]'],
  case:['["A","a"]','["A"]'],
  nfc:['["é","e\\u0301"]','["é"]'],
} as const

export type Answer=string|string[]|(Partial<Record<ListProbe,string>>&{combined?:number})
export const combinedCode=(a:Answer)=>typeof a==='object'&&!Array.isArray(a)?a.combined:undefined
type NumericQuestion=Extract<ExampleQuestion,{args:number[]}>
export const grouped=(q:ExampleQuestion)=>q.kind==='text_set'?!!q.extra?.length:q.kind===undefined&&!!q.more?.length
export const exampleCall=(q:ExampleQuestion)=>
  q.callee+'('+(q.kind==='words'||q.kind==='filename'?JSON.stringify(q.probe):q.kind==='text_set'?textLists[q.probe][0]:q.args.join(', '))+')'
export function examplePrompt(q:ExampleQuestion,t:Copy){
  const l=t.exampleQuestion
  if(q.kind==='words')return l.word.why
  if(q.kind==='filename')return l.filename.why
  if(q.kind==='text_set')return l.textSet[q.probe].why
  if(q.rank===q.unknowns)return l.validationWhy
  if(q.validation)return l.mixedWhy
  return q.more?l.numericWhy:l.why
}

export function numericRows(q:NumericQuestion){
  const rows=[q.args,...(q.more??[])]
  return rows.map((args,i)=>({
    call:exampleCall({...q,args}),
    parameters:q.parameters.map((name,j)=>name+' = '+args[j]),
    check:i>=rows.length-(q.validation??0),
  }))
}
const integer=(s:string)=>s.length<=17&&Number.isSafeInteger(Number(s))&&String(Number(s))===s

export function sameQuestion(a?:ExampleQuestion,b?:ExampleQuestion){
  if(!a||!b)return a===b
  if(a.function!==b.function || a.callee!==b.callee || a.assertion!==b.assertion ||
    a.primary_line!==b.primary_line || a.examples!==b.examples)return false
  if(a.kind==='filename'||b.kind==='filename'){
    return a.kind==='filename'&&b.kind==='filename'&&a.rules===b.rules&&a.probe===b.probe&&
      a.answers.length===b.answers.length&&a.answers.every((s,i)=>s===b.answers[i])
  }
  if(a.kind==='words'||b.kind==='words'){
    return a.kind==='words' && b.kind==='words' && a.rules===b.rules && a.probe===b.probe
  }
  if(a.kind==='text_set'||b.kind==='text_set'){
    return a.kind==='text_set' && b.kind==='text_set' && a.rules===b.rules && a.probe===b.probe &&
      a.extra?.join(',')===b.extra?.join(',')
  }
  return a.rank===b.rank && a.unknowns===b.unknowns && a.validation===b.validation &&
    JSON.stringify(a.more)===JSON.stringify(b.more) &&
    a.args.length===b.args.length && a.args.every((v,i)=>v===b.args[i]) &&
    a.parameters.length===b.parameters.length && a.parameters.every((v,i)=>v===b.parameters[i])
}

// Preserve the saved bytes. Only append reviewed literals in probe order.
// A group has no defaults. A partial choice never produces a draft.
export function prepareExample(q:ExampleQuestion,test:string,answer:Answer,codes?:number[]){
  if(!answer)return {}
  const lines:string[]=[]
  const code=combinedCode(answer)
  if(code!==undefined){
    if(q.kind!=='text_set'||!codes?.includes(code)||Object.keys(answer).length!==1)return {error:'invalidList' as const}
    lines.push(q.assertion+'('+q.callee+'('+mixedInput+'), '+mixedResult(code)+')')
  }else if(q.kind==='filename'){
    if(typeof answer!=='string'||!validFilenameOptions(q)||!q.answers.includes(answer))
      return {error:'invalidFilename' as const}
    lines.push(q.assertion+'('+exampleCall(q)+', '+JSON.stringify(answer)+')')
  }else if(q.kind==='words'){
    if(typeof answer!=='string'||answer.length>24||!/^[A-Za-z _./:|,+-]+$/.test(answer)||
      !/[A-Za-z]/.test(answer))return {error:'invalidWord' as const}
    lines.push(q.assertion+'('+exampleCall(q)+', '+JSON.stringify(answer)+')')
  }else if(q.kind==='text_set'){
    const axes=[q.probe,...(q.extra??[])]
    if(Array.isArray(answer)||grouped(q)!==(typeof answer==='object'))return {error:'invalidList' as const}
    for(const probe of axes){
      const value=typeof answer==='string'?answer:answer[probe]
      if(value===undefined)return {}
      const literal=textLists[probe].find(item=>item===value)
      if(!literal)return {error:'invalidList' as const}
      lines.push(q.assertion+'('+exampleCall({...q,probe})+', '+literal+')')
    }
  }else{
    const rows=numericRows(q)
    const values=typeof answer==='string'?[answer]:answer
    if(!Array.isArray(values)||grouped(q)!==Array.isArray(answer)||values.length!==rows.length||
      values.some(s=>s!==''&&!integer(s)))return {error:'invalid' as const}
    if(values.includes(''))return {}
    rows.forEach((row,i)=>lines.push(q.assertion+'('+row.call+', '+values[i]+')'))
  }
  const eol=test.includes('\r\n')?'\r\n':'\n'
  const text=test+(test.endsWith('\n')?'':eol)+lines.join(eol)+eol
  if(bytes({text})>limits.test)return {error:'tooLarge' as const}
  return {line:lines.join('\n'),text,number:text.split('\n').length-lines.length,count:lines.length}
}

type Props={
  evidence?:React.ReactNode;combined?:Combined;locale:Locale
  t:Copy; question:ExampleQuestion; answer:Answer; onAnswer:(answer:Answer)=>void
  proposal:ReturnType<typeof prepareExample>; revised:boolean; reading:boolean
}

export function ExampleAnswer({t,question,answer,onAnswer,proposal,revised,reading,evidence,combined,locale}:Props){
  const l=t.exampleQuestion
  const codes=combined?.codes
  const batch=grouped(question)&&!codes
  const chosen=typeof answer==='object'&&!Array.isArray(answer)?answer:{}
  const rows=question.kind===undefined?numericRows(question):[]
  const values=rows.map((_,i)=>Array.isArray(answer)?answer[i]??'':typeof answer==='string'?answer:'')
  const count=question.kind==='text_set'?Object.keys(chosen).length:values.filter(integer).length
  const total=question.kind==='text_set'?1+(question.extra?.length??0):rows.length
  return <section className="exampleAnswer" aria-label={batch?l.batchAdd:l.add}>
    {combined&&<CombinedToggle mode={combined} locale={locale} reset={answer?()=>onAnswer(''):undefined}/>}
    {batch&&<div className="answerCount" role="status">
      <span>{l.answered}</span><bdi dir="ltr">{count} / {total}</bdi>
    </div>}
    {question.kind==='filename'?<>
      <div className="answerFields"><code dir="ltr" id="filenameCall">{exampleCall(question)}</code></div>
      <fieldset className="textAnswers filenameAnswers" disabled={revised||reading}>
        <legend>{l.filename.why}</legend>
        <div>{question.answers.map(value=>
          <label key={value}>
            <input type="radio" name="filename-result" value={value}
              checked={answer===value} onChange={()=>onAnswer(value)} aria-describedby="filenameCall answerHint"/>
            <code dir="ltr">{JSON.stringify(value)}</code>
          </label>)}</div>
      </fieldset>
    </>:question.kind==='words'?<>
      <p className="wordPrompt">{examplePrompt(question,t)}</p>
      <div className="answerFields wordQuestion">
        <code dir="ltr" id="wordCall">{exampleCall(question)}</code>
        <label>{l.expected}
          <input type="text" dir="ltr" autoComplete="off" autoCapitalize="none" autoCorrect="off"
            spellCheck={false} autoFocus disabled={revised||reading} value={typeof answer==='string'?answer:''}
            onChange={e=>onAnswer(e.target.value)} aria-invalid={!!proposal.error}
            aria-describedby="wordCall answerHint"/>
        </label>
      </div>
    </>:question.kind==='text_set'&&codes?<CombinedList q={question} codes={codes} locale={locale}
      selected={chosen.combined} choose={combined=>onAnswer({combined})} disabled={revised||reading}/>:
    question.kind==='text_set'?<>
      {[question.probe,...(question.extra??[])].map(probe=>{
        const q={...question,probe}
        const value=batch?chosen[probe]:answer
        return <div key={probe} className="listQuestion">
          <div className="answerFields"><code dir="ltr">{exampleCall(q)}</code></div>
          <fieldset className="textAnswers" disabled={revised||reading}>
            <legend>{examplePrompt(q,t)}</legend>
            <div>{textLists[probe].map((choice,i)=>{
              const label=l.textSet[probe].answers[i]
              const id='result-'+probe+'-'+i
              return <label key={choice}>
                <input type="radio" name={'expected-list-'+probe} value={choice} checked={value===choice}
                  aria-label={label} aria-describedby={id+' answerHint'}
                  onChange={()=>onAnswer(batch?{...chosen,[probe]:choice}:choice)}/>
                <span>{label}<code dir="ltr" id={id}>{choice}</code></span>
              </label>
            })}</div>
          </fieldset>
        </div>
      })}
    </>:<>
      {(batch||question.validation)&&<p className="numberPrompt">{examplePrompt(question,t)}</p>}
      {rows.map(({call,parameters,check},i)=>
        <div className="answerFields numberQuestion" key={i}>
          <div id={'numberCall-'+i}>
            {check&&<span className="validationTag">{l.validation}</span>}
            <code dir="ltr">{call}</code>
            {(batch||check)&&<div className="numberParameters" dir="ltr">
              {parameters.map(p=><bdi key={p}>{p}</bdi>)}
            </div>}
          </div>
          <label>
            {batch?l.expected+' '+(i+1):l.expected}
            <input type="text" dir="ltr" autoComplete="off" spellCheck={false} autoFocus={!i}
              disabled={revised||reading} value={values[i]} onChange={e=>{
                const value=e.target.value
                if(!batch){onAnswer(value);return}
                const next=values.map((prev,index)=>i===index?value:prev)
                onAnswer(next.some(Boolean)?next:'')
              }}
              aria-invalid={!!values[i]&&!integer(values[i])} aria-describedby={'numberCall-'+i+' answerHint'}/>
          </label>
        </div>)}
    </>}
    {proposal.line&&<div className="examplePreview" role="status">
      <small>{batch?<>{l.batchProposed} · <bdi dir="ltr">{proposal.number}–{proposal.number+proposal.count-1}</bdi></>
        :<>{l.proposed} · {t.diagnostic.line} {proposal.number}</>}</small>
      <code dir="ltr">{codes?<Literal value={proposal.line}/>:proposal.line}</code>
    </div>}
    <p id="answerHint" role={proposal.error?'alert':undefined}>
      {proposal.error==='invalidWord'?l.word.invalid:proposal.error?l[proposal.error]:revised?l.revised:
        codes?combinedHelp(locale,!!answer):batch?proposal.text?l.batchReady:question.kind==='text_set'?l.batchWhy:l.numericHelp:
        answer?l.saved:question.kind==='filename'?l.filename.help:question.kind==='words'?l.word.help:question.kind==='text_set'?l.choose:l.help}
    </p>
    {answer&&<button type="button" className="textLink" onClick={()=>onAnswer('')}>
      <RotateCcw size={14} aria-hidden/>{batch?l.batchClear:l.clear}
    </button>}
    {evidence}
  </section>
}
