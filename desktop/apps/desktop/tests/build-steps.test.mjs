import assert from 'node:assert/strict'
import {test} from 'node:test'
import {build} from 'vite'

const render=await build({configFile:false,logLevel:'error',plugins:[{
  name:'steps',resolveId:name=>name==='render-steps'?'\0render-steps':undefined,
  load:id=>id==='\0render-steps'?
    "import {createElement} from 'react';import {renderToStaticMarkup} from 'react-dom/server.edge';"+
    "import {BuildSteps} from '/src/chat/BuildSteps';export function view(data){return renderToStaticMarkup(createElement(BuildSteps,data))}":undefined
}],build:{write:false,minify:false,rollupOptions:{input:'render-steps',preserveEntrySignatures:'strict',output:{format:'es'}}}})
const {view}=await import('data:text/javascript;base64,'+Buffer.from(render.output[0].code).toString('base64'))

const milestones=[{title:'Send order',objective:'Deliver the order.'},
  {title:'Open <b>history</b>',objective:'View receipts from earlier sessions.'}]
const buildProgress={roadmap:{milestones,architecture:'DO NOT EXPOSE'},passed:[{}]}
const message={state:'streaming',buildProgress}
test('an active plan shows the current outcome, never source, raw logs or unchecked success',()=>{
  const html=view({message,locale:'en'})
  assert.match(html,/ open=""/)
  assert.match(html,/1 of 2 checked/)
  assert.match(html,/aria-current="step"/)
  assert.match(html,/View receipts from earlier sessions/)
  assert.match(html,/&lt;b&gt;history/)
  assert.doesNotMatch(html,/DO NOT EXPOSE|Deliver the order|<b>history/)
})
test('unavailable evidence leaves the final step unverified even with an optimistic counter',()=>{
  const html=view({message:{...message,state:'done',buildProgress:{...buildProgress,passed:[{},{}]}},
    version:{report:{ok:true},executionSuite:[{},{}]},locale:'he'})
  assert.match(html,/נבדקו 1 מתוך 2/)
  assert.match(html,/טרם אומת/)
  assert.doesNotMatch(html,/ open=""|aria-current|View receipts/)
})
test('ordinary messages stay compact',()=>{
  assert.equal(view({message:{state:'done'},locale:'en'}),'')
})

test('a collapsed long plan keeps the active title, while a stage transition clears stale file counts',()=>{
  const progress={roadmap:{milestones:[...milestones,...milestones,...milestones]},passed:[{}],
    completedPaths:['private-module.js']}
  const filePlan={files:[{path:'private-module.js'},{path:'other.js'}]}
  const render=nextStage=>view({message:{state:'streaming',filePlan,buildProgress:{...progress,nextStage}},locale:'en'})
  const current=render(false)
  assert.doesNotMatch(current,/ open=""|private-module\.js/)
  assert.match(current,/<summary>[\s\S]*In progress[\s\S]*history[\s\S]*1 of 2 files prepared[\s\S]*<\/summary>/)
  assert.doesNotMatch(render(true),/files prepared/)
})

test('a complete view requires evidence for every workflow and no pending work',()=>{
  const plans=['Send','History'].map(target=>({kind:'static',command:[],usesModel:false,steps:[
    {action:'click',target,value:''},{action:'see',target:'Saved '+target,value:''}]}))
  const workflows=plans.map(p=>({status:'passed',ok:true,kind:'static',usesModel:false,calls:[],issue:'',modelCalls:0,
    receipts:[{action:'browser',assertions:1,ok:true,steps:p.steps.map(({action,target})=>({action,target,ok:true}))}]}))
  const version={executionPlan:plans[1],executionSuite:plans,files:{'index.html':'text'},
    report:{ok:true,workflows,workflow:workflows[1]}}
  const saved={state:'done',buildProgress:{...buildProgress,passed:plans}}
  const render=()=>view({message:saved,version,locale:'en'})
  assert.match(render(),/2 of 2 checked/)
  assert.doesNotMatch(render(),/Needs checking|In progress/)
  version.pendingMilestones=2
  assert.match(render(),/0 of 2 checked/)
  delete version.pendingMilestones
  workflows[0].receipts[0].assertions=0
  assert.match(render(),/Needs checking/)
})
