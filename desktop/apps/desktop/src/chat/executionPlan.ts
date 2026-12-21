import {safeText} from './projectFiles'
export type Step={action:'fill'|'click'|'press'|'select'|'see'|'gone'|'reload'|'restart',target:string,value:string}
export type ExecutionPlan={kind:'server'|'static'|'command'|'library',command:string[],usesModel:boolean,steps:Step[]}

// Feedback is fixed text. Never echo untrusted plan fields to a retry.
export class PlanProblem extends Error{
  readonly feedback:string
  constructor(feedback:string){
    super('project_plan_invalid')
    this.feedback=feedback
  }
}

// Stored projects predate the planner's tagged actions. Replay their
// original locators, expected output, timing hints and restart boundaries.
export function parseExecution(raw:unknown):ExecutionPlan{
  const x=raw as ExecutionPlan
  if(!x||!['server','command','library','static'].includes(x.kind)||typeof x.usesModel!=='boolean'||
    !Array.isArray(x.command)||x.command.length>14||!x.command.every(a=>typeof a==='string'&&a.length>0&&a.length<=500&&safeText(a)&&!/[\r\n\t]/.test(a))||
    !Array.isArray(x.steps)||x.steps.length>24||x.steps.some(s=>!s||
      !['fill','click','press','select','see','gone','reload','restart'].includes(s.action)||
      !safeText(s.target)||s.target.length>160||(!s.target.trim()&&s.action!=='reload'&&s.action!=='restart')||
      !safeText(s.value)||s.value.length>600))throw Error('project_plan_invalid')
  if((x.kind==='command'||x.kind==='server')&&x.command.length<2)
    throw new PlanProblem('Include the executable and the entry script as separate arguments in command.')
  if(x.kind==='server'&&(!x.steps.some(s=>s.action==='see')||!x.steps.some(s=>s.action==='click'||s.action==='press')))
    throw Error('project_plan_invalid')
  // A process restart is a stronger operation than refreshing a document.
  // Require proof that the exact same new content survives both servers.
  const split=x.steps.findIndex(s=>s.action==='restart')
  if(split>=0){
    const before=x.steps[split-1],after=x.steps[split+1]
    if(x.kind!=='server'||before?.action!=='see'||after?.action!=='see'||before.target!==after.target||
      !x.steps.slice(0,split).some(s=>s.action==='fill'&&s.value===before.target)||
      x.steps.slice(split+1).some(s=>s.action==='restart'))
      throw new PlanProblem('Use one server restart between two see steps with identical expectedText matching a previously filled value.')
  }
  return {kind:x.kind,command:x.command,usesModel:x.usesModel,steps:x.steps.map(({action,target,value})=>({action,target,value}))}
}

const keys=new Set(['Enter','Escape','Tab','Space','Backspace','Delete','ArrowDown',
  'ArrowLeft','ArrowRight','ArrowUp','Home','End','PageUp','PageDown'])
const resultHint='Supply the literal new result in expectedText, 2–160 characters visible on the main page. Omit selectors, button labels and progress messages.'
const progress=/^(?:please wait|(?:loading|thinking|generating|processing|saving|working|sending|searching|analyzing|fetching|waiting)(?: (?:for )?(?:(?:the|a|an|your) )?(?:response|answer|request|data|result|results|reply|model))?|טוען|מעבד|חושב|נא להמתין|ממתין לתשובה|מייצר תשובה)\s*[.…]*$/iu

function stepText(value:unknown,max:number):value is string{
  return typeof value==='string'&&!!value.trim()&&value.length<=max&&safeText(value)
}

function decodeStep(raw:unknown,index:number,inference:boolean):Step{
  const problem=(hint:string)=>new PlanProblem('Step '+(index+1)+'. '+hint)
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw problem('Use an object with an action.')
  const {action,target,value,expectedText}=raw as Record<string,unknown>
  const count=Object.keys(raw).length
  switch(action){
    case 'click':
    case 'select':
    case 'fill':
    case 'press':
      if(!stepText(target,160))throw problem('Give '+action+' a nonempty control label or #id in target, up to 160 characters.')
      if(action==='click'){
        if(count!==2)throw problem('A click requires only action and target. Omit value entirely.')
        return {action,target,value:''}
      }
      if(action==='press'){
        if(count!==3||typeof value!=='string'||!keys.has(value))
          throw problem('A press requires action, target and one exact key in value. Supported keys include '+[...keys].join(', ')+'.')
      }else if(count!==3||!stepText(value,600))
        throw problem('Use only action, target and a nonempty '+(action==='select'?'option label or value':'input')+' in value, up to 600 characters.')
      return {action,target,value}
    case 'see':
    case 'gone':
      if(count!==2||!stepText(expectedText,160)||expectedText.trim().length<2||/^[#.][a-z_][\w-]*$/i.test(expectedText.trim()))
        throw problem('Use only action and expectedText. '+resultHint)
      if(progress.test(expectedText.trim())||
         inference&&action==='see'&&/(?:…|\.{3})$/u.test(expectedText.trim()))throw problem('Wait for the completed outcome. '+resultHint)
      return {action,target:expectedText,value:inference&&action==='see'?'slow':''}
    case 'reload':
    case 'restart':
      if(count!==1)throw problem('Use only action for '+action+'.')
      return {action,target:'',value:''}
    default:throw problem('Use fill, click, select, press, see, gone, reload or restart.')
  }
}

// Only newly generated plans pass through this decoder. No steps are
// dropped or repaired in place. A malformed plan must be proposed again.
export function parsePlannedExecution(raw:unknown):ExecutionPlan{
  if(!raw||typeof raw!=='object'||!('steps' in raw)||!Array.isArray(raw.steps)||raw.steps.length>24)
    throw new PlanProblem('Use an array of at most 24 execution steps.')
  const inference='usesModel' in raw&&raw.usesModel===true
  const steps=raw.steps.map((s,i)=>decodeStep(s,i,inference))
  const kind='kind' in raw?raw.kind:undefined
  if(kind==='server'||kind==='static'){
    const seen=new Map<string,number>()
    let actionAt=-1,reloadAt=-1,observed=false
    for(const [i,{action,target}] of steps.entries()){
      if(action==='fill')actionAt=-1
      if(action==='click'||action==='press'||action==='select')actionAt=i
      if(action==='reload')reloadAt=i
      if(action==='restart'){
        if(!observed)throw new PlanProblem('Verify the saved value on the running server before restart.')
        actionAt=-1
        seen.clear()
      }
      if(action==='see'){
        const control=steps[actionAt]
        if(control?.action==='click'&&!control.target.startsWith('#')&&control.target.trim().toLowerCase()===target.trim().toLowerCase())
          throw new PlanProblem('Step '+(i+1)+' repeats a clicked label. '+resultHint)
        seen.set(target,i)
        if(actionAt>=0&&(!inference||actionAt>reloadAt))observed=true
      }
      if(action==='gone'){
        if((seen.get(target)??Infinity)>=actionAt)
          throw new PlanProblem('Step '+(i+1)+' must follow see of the exact text and a subsequent removal action.')
        seen.delete(target)
      }
    }
    if(!observed||kind==='server'&&!steps.some(s=>s.action==='click'||s.action==='press'))
      throw new PlanProblem('Plan a click or key press followed by see before any reload. '+resultHint)
  }else if(steps.length)throw new PlanProblem('For a command or library use empty steps. Only server and static plans run browser checks.')
  return parseExecution({...raw,steps})
}

export function splitChecks(plan:ExecutionPlan){
  const split=plan.steps.findIndex(s=>s.action==='restart')
  return split<0?[plan]:[{...plan,steps:plan.steps.slice(0,split)},{...plan,steps:plan.steps.slice(split+1)}]
}
