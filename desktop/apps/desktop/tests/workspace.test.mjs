// Static client integration tests. The RPC double is never imported by the desktop.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import { chromium } from 'playwright'

const taskLabels=JSON.parse(await readFile(new URL('../../../crates/workbench/task-labels.json',import.meta.url),'utf8'))

// One private fixture per Playwright page. A reload gets a new renderer, but
// the saved slot stays in the test process until that browser test ends.
function composerFixture(){
  const slots=new Map()
  const empty={token:'',saved_at:0}
  return ({workspace,message:m})=>{
    const slot=slots.get(workspace)
    const composer=slot?.info??empty
    const keys=Object.keys(m).sort().join()
    const reply=info=>({ok:true,workspace,composer:info})
    if(m.op==='composer_info'&&keys==='op')return reply(composer)
    if(m.op==='composer_save'&&keys==='content,expected,op'&&m.expected===composer.token){
      const c=m.content
      if(!c||typeof c.text!=='string'||typeof c.no_model!=='boolean'||typeof c.demo!=='boolean'||
        !['en','he'].includes(c.locale)||Object.keys(c).some(k=>!['text','no_model','demo','locale','input','revision','draft_id'].includes(k))||
        (c.revision?!/^[a-f0-9]{24}$/.test(c.draft_id):'draft_id' in c))throw Error('invalid composer content')
      const info={token:randomBytes(12).toString('hex'),saved_at:Math.floor(Date.now()/1000)}
      slots.set(workspace,{info,content:c})
      return reply(info)
    }
    if(slot&&keys==='op,token'&&composer.token===m.token){
      if(m.op==='composer_read')return {...reply(composer),composer_content:slot.content}
      if(m.op==='composer_delete'){
        slots.delete(workspace)
        return reply(empty)
      }
    }
    return {ok:false,error:'composer_unavailable'}
  }
}

function rpcDouble(labels) {
  window.isTauri = true
  const projects=[]
  const newStore=workspace=>({
    data:{ok:true,workspace,tasks:[],memory:[],runtime:{available:true,guest:true,model:'Test runtime'}},
    inputs:new Map(),
    linkedCreates:new Map(),
  })
  const stores=new Map([['local',newStore('local')]])
  // Only tests that reload a named project or task need to carry over the
  // synthetic project catalogue and mock task store. Drafts stay in Node.
  if(window.name.startsWith('workspace-fixture:')){
    const seed=JSON.parse(window.name.slice('workspace-fixture:'.length))
    window.name=''
    projects.push(...seed.projects)
    for(const {data,inputs,linkedCreates} of seed.stores){
      stores.set(data.workspace,{data,inputs:new Map(inputs),linkedCreates:new Map(linkedCreates)})
    }
  }
  window.checkpointMockTasks=()=>{
    window.name='workspace-fixture:'+JSON.stringify({projects,stores:[...stores.values()].map(s=>({
      data:s.data,inputs:[...s.inputs],linkedCreates:[...s.linkedCreates],
    }))})
  }
  const sameRevision=(a,b)=>a&&b&&Object.keys(a).sort().join()==='attempt,digest,id,state'&&
    ['id','digest','attempt','state'].every(key=>a[key]===b[key])
  function revisionFiles(before,after){
    const rows=input=>[
      {role:'source',name:input.target,text:input.source},
      {role:'test',name:input.test_name,text:input.test},
      ...(input.regression?[{role:'regression',...input.regression}]:[]),
      ...[...(input.dependencies??[])].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)
        .map(file=>({role:'dependency',...file})),
    ]
    if(!before||!after||before.tree!==after.tree||before.source!==after.source)throw Error('revision files')
    const old=rows(before),current=rows(after)
    if(old.length!==current.length)throw Error('revision count')
    return current.map(({role,name,text},i)=>{
      if(role!==old[i].role||name!==old[i].name)throw Error('revision path')
      return old[i].text===text?{role,name,changed:false}:
        {role,name,changed:true,previous:old[i].text,current:text}
    })
  }
  window.calls = []
  window.composerCalls=[]
  window.composerGuard=false
  window.routes = []
  window.views = []
  window.folderCalls=[]
  let folderTicket
  window.testData = stores.get('local').data
  // Keep attachment bytes separate from public snapshots. A scoped read can
  // disclose the source and previous manual edit only to an explicit caller.
  window.__TAURI_INTERNALS__ = {
    async invoke(name,{message:m,dirty,workspace,view,ticket,names}={}) {
      if(name==='composer_guard'){
        if(typeof dirty!=='boolean')throw Error('invalid composer guard')
        window.composerGuard=dirty
        return
      }
      if(name==='editor_guard'){
        if(typeof dirty!=='boolean')throw Error('invalid editor guard')
        window.editorGuard=dirty
        return
      }
      if(name==='choose_folder'){
        window.folderCalls.push({op:name})
        folderTicket=undefined
        if(window.pickerError)throw window.pickerError
        if(!window.folder)return null
        folderTicket='ticket-'+window.folderCalls.length
        const files=window.folder.map(({name,text,size})=>({name,size:size??new TextEncoder().encode(text).byteLength}))
        const listing={ticket:folderTicket,files,skipped:4,truncated:!!window.truncated}
        if(window.delayPicker)return new Promise(resolve=>{window.resumePicker=()=>resolve(listing)})
        return listing
      }
      if(name==='release_folder'){
        window.folderCalls.push({op:name,ticket})
        if(ticket===folderTicket)folderTicket=undefined
        return null
      }
      if(name==='read_folder'){
        window.folderCalls.push({op:name,ticket,names})
        if(!folderTicket||folderTicket!==ticket)throw 'folder_expired'
        if(window.folderError)throw window.folderError
        const selection=names.map(name=>{
          const file=window.folder.find(f=>f.name===name)
          if(!file)throw 'folder_invalid'
          return {name,text:file.text,imports:file.imports}
        })
        if(window.reverseFiles)selection.reverse()
        if(window.delayRead)return new Promise(resolve=>{window.resumeRead=()=>resolve(selection)})
        return selection
      }
      if (name !== 'request') throw Error('unexpected command')
      if(m.op.startsWith('composer_')){
        window.composerCalls.push(structuredClone({workspace,...m}))
        if(!stores.has(workspace)||!view||Array.isArray(view)||Object.keys(view).length)throw Error('invalid composer scope')
        return window.mockComposer({workspace,message:m})
      }
      window.routes.push({workspace,op:m.op})
      if(m.op==='projects')return structuredClone({ok:true,projects})
      if(m.op==='new_project'){
        if(!m.name?.trim() || projects.some(p=>p.name.toLowerCase()===m.name.toLowerCase()))throw Error('invalid project')
        const id=(projects.length+1).toString(16).padStart(24,'0')
        projects.push({id,name:m.name})
        stores.set(id,newStore(id))
        return structuredClone({ok:true,projects,created_id:id})
      }
      const store=stores.get(workspace)
      if(!store)throw Error('missing or unknown workspace')
      const {data,inputs}=store
      window.testData=data
      window.calls.push(m)
      if(('no_model' in m && (m.op!=='create'||m.no_model!==true||!m.input)) ||
         (m.input&&'no_model' in m.input))throw Error('invalid mode scope')
      if(!view)throw Error('Missing view')
      window.views.push({...view,op:m.op})
      function display(extra={}) {
        const match=(s,q)=>(q||'').trim().toLowerCase().split(/\s+/).every(word=>s.toLowerCase().includes(word))
        const older=(items,id)=>id?items.slice(items.findIndex(x=>x.id===id)+1):items
        const focus=extra.created_id??view.focus??data.tasks[0]?.id??''
        const chosen=data.tasks.find(t=>t.id===focus)
        if(focus&&!chosen)throw Error('Invalid view')
        const tasks=older(data.tasks,view.before).filter(t=>
          match([t.title,t.project,t.id,t.target||'invoice.ts',t.test_name,t.regression_name,...(t.dependencies||[]),t.state,
            labels.en[t.state],labels.he[t.state]].join(' '),view.query))
        const memory=older(data.memory,view.memory_before).filter(f=>
          (!view.memory_filter||view.memory_filter==='all'||(view.memory_filter==='notes'?f.source==='user':f.source==='verified-tool'))&&
          match([f.text,f.target,f.test_name,f.regression_name,f.artifact].join(' '),view.memory_query))
        const rows=tasks.slice(0,40)
        const recent_count=rows.length
        for(const id of [focus,chosen?.parent_id,chosen?.reuse?.origin,chosen?.revision?.id,m.id,extra.recall?.origin]){
          const item=data.tasks.find(t=>t.id===id)
          if(item&&!rows.includes(item))rows.push(item)
        }
        const result=structuredClone({...data,...extra,focus,more_tasks:tasks.length>40,more_memory:memory.length>40,
          recent_count,memory:memory.slice(0,40),tasks:rows.map(t=>{
            if(t.id!==focus)return {...t,summary:true,reuse_withdrawn:undefined,conflict:undefined,inconsistency:undefined,expectation_sites:undefined,question:undefined,model_calls:undefined,events:[],checks:[],patch:'',export_path:null}
            const event_total=t.events.length
            const end=Math.min(event_total,(view.events_before??event_total+1)-1)
            const offset=Math.max(end-80,0)
            return {...t,event_start:end?offset+1:0,event_total,events:t.events.slice(offset,end)}
          })})
        if(window.corruptView && result.tasks.some(x=>x.summary)){
          result.tasks.find(x=>x.summary).patch='unrequested patch'
        }
        if(window.hideMode)for(const row of result.tasks)delete row.no_model
        if(window.rejectOnce&&view.query){
          window.rejectOnce=false
          throw Error('Test transient failure')
        }
        if(window.stall && (view.focus===window.stall||view.query===window.stall)){
          window.stall=null
          return new Promise(resolve=>{window.releaseRead=()=>resolve(result)})
        }
        return result
      }
      const task=data.tasks.find(item=>item.id===m.id)
      let createdId
      if(m.op==='revision'){
        const origin=data.tasks.find(row=>row.id===task?.revision?.id)
        if(!origin||!task||task.manual||origin.manual||origin.base!==task.revision.digest||
          !sameRevision(m.source,task.revision)||task.base!==m.digest||task.state!==m.state||task.attempt!==m.attempt||
          Object.keys(m).sort().join()!=='attempt,digest,id,op,source,state'||Object.keys(view).length!==1||
          view.focus!==m.id||[origin,task].some(row=>row.state==='cancelled'))throw Error('revision scope')
        return structuredClone({ok:true,workspace,revision_review:{
          id:task.id,digest:task.base,attempt:task.attempt,state:task.state,source:task.revision,
          previous_goal:origin.title,current_goal:task.title,previous_no_model:!!origin.no_model,
          current_no_model:!!task.no_model,files:revisionFiles(inputs.get(origin.id),inputs.get(task.id)),
          ...(window.revisionOutcomes===undefined?{}:{outcomes:window.revisionOutcomes}),
        }})
      }
      if(m.op==='snapshot'){
        if(!task||!inputs.has(m.id)||m.digest!==task.base||view.focus!==m.id||task.manual||
          ['cancelled','running','verifying','ready'].includes(task.state))throw Error('snapshot scope')
        return structuredClone({ok:true,workspace,saved_input:{id:m.id,digest:m.digest,
          attempt:task.attempt,no_model:!!task.no_model,input:inputs.get(m.id),
          ...(task.expectation_sites===undefined?{}:{expectation_sites:task.expectation_sites})}})
      }
      if (m.op==='create') {
        if(m.revision===undefined&&'draft_id' in m)throw Error('unexpected draft identity')
        if(m.revision!==undefined){
          if(typeof m.draft_id!=='string'||!/^[0-9a-f]{24}$/.test(m.draft_id))throw Error('invalid draft identity')
          if(data.tasks.some(row=>row.id===m.draft_id)){
            if(store.linkedCreates.get(m.draft_id)!==JSON.stringify(m))throw Error('draft identity reused')
            return display({created_id:m.draft_id})
          }
          const origin=data.tasks.find(row=>row.id===m.revision?.id)
          if(!origin||origin.manual||!sameRevision(m.revision,{...origin,digest:origin.base})||
            !['draft','paused','failed','blocked','review','complete','unchanged'].includes(origin.state))throw Error('stale revision')
          revisionFiles(inputs.get(origin.id),m.input)
        }
        if(m.tree!==undefined || m.regression!==undefined ||
          (m.input?.tree!==true && (m.input?.regression || m.input?.target?.includes('/'))))throw Error('invalid tree scope')
        const id=m.draft_id??window.nextMockTaskId??'case-'+(data.tasks.length+1)
        delete window.nextMockTaskId
        createdId=id
        if(m.revision)store.linkedCreates.set(id,JSON.stringify(m))
        if(m.input)inputs.set(id,structuredClone(m.input))
        data.tasks.unshift({
          ...(m.revision?{revision:structuredClone(m.revision)}:{}),
          ...(m.no_model?{no_model:true}:{}),
          ...(m.input?.tree?{tree:true,regression_name:m.input.regression?.name}:{}),
          target:m.input?.target,test_name:m.input?.test_name,dependencies:m.input?.dependencies?.map(d=>d.name),
          title:m.goal, project:m.input?'Local files':'Sandbox', id, state:'draft', attempt:0, created:1732169200,
          base:m.revision?(data.tasks.length+1).toString(16).padStart(64,'f'):(m.no_model?'c':'a').repeat(64), patch:'', artifact:'',
          usage: {input:0,output:0,elapsed_ms:0,cpu_ms:0,peak_bytes:0},
          events:[{kind:'created',detail:'<img alt="unsafe" src="https://example.invalid">',at:1732169200}],
        })
      } else if(m.op==='rules_copy'){
        const input=inputs.get(m.id)
        if(!task||!input||task.manual||task.no_model||task.base!==m.digest||task.attempt!==m.attempt||
          task.state!==m.state||!['draft','blocked','failed','paused'].includes(m.state)||
          Object.keys(m).sort().join()!=='attempt,digest,id,op,state'||
          Object.keys(view).length!==1||view.focus!==m.id)throw Error('rules copy scope')
        const id='case-'+(data.tasks.length+1)
        createdId=id
        inputs.set(id,structuredClone(input))
        data.tasks.unshift({
          id,title:task.title,project:task.project,state:'draft',attempt:0,created:task.created+1,
          target:task.target,test_name:task.test_name,dependencies:input.dependencies?.map(d=>d.name),
          ...(task.tree?{tree:true,regression_name:task.regression_name}:{}),
          no_model:true,base:'c'.repeat(64),patch:'',artifact:'',
          usage:{input:0,output:0,elapsed_ms:0,cpu_ms:0,peak_bytes:0},
          events:[{kind:'created',detail:'New no-model draft.',at:task.created+1}],
        })
      } else if(['source','branch','recall','reuse','compare','conflicts','conflict_status'].includes(m.op)) {
        const input=inputs.get(m.id)
        if(!task || !input || task.base!==m.digest ||
          !['draft','paused','failed','blocked','review','complete','unchanged'].includes(task.state))throw Error('source scope')
        if(m.op==='source') {
          const editable={id:task.id,digest:task.base,target:input.target,source:input.source}
          if(task.manual)editable.replacement=input.replacement
          return display({editable})
        }
        let replacement=m.replacement
        let reuse
        if(m.op==='recall'||m.op==='reuse'||m.op==='compare'||m.op==='conflicts'||m.op==='conflict_status'){
          if(workspace==='local'||task.manual)throw Error('wrong recall scope')
          const proof=row=>data.memory.find(f=>f.source==='verified-tool' && f.task_id===row.id && f.artifact===row.artifact)
          const matches=data.tasks.filter(row=>row.target===task.target && row.test_name===task.test_name &&
            ['review','complete'].includes(row.state) && row.artifact && proof(row))
          const failed=data.tasks.some(row=>row.parent_id===task.id && row.state==='failed')
          const count=failed?0:matches.length
          const state=failed?'rejected':count>1?'conflict':count===1?'ready':'none'
          const recall={id:task.id,digest:task.base,state,count}
          if(state==='ready'){
            const origin=matches[0]
            Object.assign(recall,{origin:origin.id,artifact:origin.artifact,ticket:'e'.repeat(64),preview:origin.patch,
              fact:proof(origin).id,goal_changed:true,test_changed:true})
          }
          if(m.op==='recall')return display({recall})
          if(m.op==='conflicts'||m.op==='conflict_status'){
            const fields=['op','id','digest','attempt','count','state']
            const order=matches.sort((a,b)=>b.created-a.created)
            const pair=m.pair??[1,2]
            const paging={}
            if(count>2||'pair' in m){
              fields.push('pair')
              if(!Array.isArray(m.pair)||pair.length!==2||pair[0]===pair[1]||
                !pair.every(n=>Number.isSafeInteger(n)&&n>=1&&n<=count))throw Error('invalid pair')
              const stamp=new TextEncoder().encode(JSON.stringify(order.map(row=>[row.id,row.artifact,proof(row).id])))
              const hash=await crypto.subtle.digest('SHA-256',stamp)
              const commitment=Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('')
              if('commitment' in m){
                fields.push('commitment')
                if(m.commitment!==commitment)throw Error('changed proof')
              }else if(pair.join()!=='1,2')throw Error('missing commitment')
              Object.assign(paging,{pair,commitment})
            }
            if(state!=='conflict'||count!==m.count||task.state!==m.state||task.attempt!==m.attempt||
              !['draft','paused','failed','blocked'].includes(task.state)||
              Object.keys(m).sort().join()!==fields.sort().join()||
              Object.keys(view).length!==1||view.focus!==m.id)throw Error('conflict scope')
            if(m.op==='conflict_status'){
              if(!m.commitment||m.digest!==task.base)throw Error('missing conflict proof')
              return structuredClone({ok:true,workspace,conflict_status:{id:task.id,digest:task.base,
                state:task.state,attempt:task.attempt,count,...paging}})
            }
            const choices=pair.map(n=>order[n-1]).map(row=>({
              origin:row.id,artifact:row.artifact,title:row.title,preview:row.patch,
              goal_changed:row.title!==task.title,test_changed:row.id==='earlier',
            }))
            return structuredClone({ok:true,workspace,conflicts:{id:task.id,digest:task.base,
              state:task.state,attempt:task.attempt,count,choices,...paging}})
          }
          if(state!=='ready'||m.ticket!==recall.ticket)throw Error('stale reuse')
          if(m.op==='compare'){
            if(Object.keys(view).length!==1||view.focus!==task.id||Object.keys(m).length!==4)throw Error('comparison scope')
            // Private fixture bytes only enter the response to an explicit, scoped comparison.
            const previous=input.test.replace('adjust(3),5','adjust(2),4').replaceAll('\n','\r\n')+
              ' // <b id="prior-check">old</b>\r\n'
            const files=[
              {role:'source',name:input.target,changed:false},
              {role:'test',name:input.test_name,changed:true,previous,current:input.test},
              ...(input.regression?[{role:'regression',name:input.regression.name,changed:false}]:[]),
              ...(input.dependencies??[]).map(d=>({role:'dependency',name:d.name,changed:false})),
            ]
            return structuredClone({ok:true,workspace,comparison:{id:task.id,digest:task.base,ticket:m.ticket,
              origin:recall.origin,artifact:recall.artifact,fact:recall.fact,
              previous_goal:matches[0].title,current_goal:task.title,files}})
          }
          reuse={origin:recall.origin,artifact:recall.artifact,fact:recall.fact,ticket:m.ticket}
          replacement=input.source.replace('n - offset','n + offset')
        }
        if(!replacement?.trim() || replacement===input.source || replacement===input.replacement)throw Error('unchanged edit')
        const id='case-'+(data.tasks.length+1)
        createdId=id
        inputs.set(id,{...input,replacement})
        data.tasks.unshift({
          id, manual:true, parent_id:task.id, project:task.project, title:task.title, state:'draft',
          ...(task.tree?{tree:true,regression_name:task.regression_name}:{}),
          ...(reuse?{reuse}:{}),
          target:task.target, test_name:task.test_name, dependencies:task.dependencies,
          base:data.tasks.length.toString(16).padStart(64,'0'), attempt:0, created:1732169201,
          patch:'',artifact:'',usage:{input:0,output:0,elapsed_ms:0,cpu_ms:0,peak_bytes:0},
          events:[{kind:'draft',detail:'Verify an edited copy.',at:1732169201}],
        })
        if(window.concurrentSibling) {
          // A second writer branched from the same parent between commit and
          // refresh. Its draft is the newest result but belongs to another edit.
          const sibling={...data.tasks[0],id:'concurrent-'+id,base:'d'.repeat(64),created:1732169202}
          inputs.set(sibling.id,{...input,replacement:input.source.replace('return ','return 1 + ')})
          data.tasks.unshift(sibling)
          window.concurrentSibling=false
        }
      } else if (m.op==='remember') {
        data.memory.push({id:'note-'+window.calls.length,text:m.text,source:'user'})
      } else if(m.op==='revise') {
        if(!data.memory.some(f=>f.id===m.id && f.source==='user'))throw Error('unknown note')
        data.memory=data.memory.filter(f=>f.id!==m.id)
        data.memory.unshift({id:'revised-'+window.calls.length,text:m.text,source:'user'})
      } else if (m.op==='forget') {
        data.memory=data.memory.filter(x=>x.id!==m.id)
      } else if (m.op!=='list') {
        const digest=['export','undo'].includes(m.op)?task.artifact:task.base
        if (m.digest!==digest || m.id!==task.id) throw Error('scope')
        if((m.op==='run'||m.op==='resume') && m.attempt!==task.attempt)throw Error('stale grant')
        if (task.tree && (m.op==='run'||m.op==='resume')) {
          const regression=task.regression_name
          const broken=window.brokenRegression
          task.attempt++
          task.checks=[{stage:'baseline',passed:!!window.originalPassed,cpu_ms:20,test_name:task.test_name}]
          if(regression)task.checks.push({stage:'baseline',passed:broken!=='baseline',cpu_ms:19,test_name:regression})
          if(broken!=='baseline'){
            task.checks.push({stage:'candidate',passed:true,cpu_ms:23,test_name:task.test_name})
            if(regression)task.checks.push({stage:'candidate',passed:broken!=='candidate',cpu_ms:21,test_name:regression})
          }
          task.usage={input:0,output:0,cpu_ms:task.checks.reduce((sum,c)=>sum+c.cpu_ms,0),elapsed_ms:173,peak_bytes:22000000}
          task.state=broken==='baseline'?'blocked':broken?'failed':'review'
          if(!broken){
            task.artifact='b'.repeat(64)
            data.memory.unshift({id:'proof-'+task.id,task_id:task.id,source:'verified-tool',target:task.target,
              test_name:task.test_name,regression_name:regression,artifact:task.artifact,text:'Selected checks passed in this fixture.'})
            task.patch='--- a/'+task.target+'\n+++ b/'+task.target+'\n@@ -4 +4 @@\n-  return pallets * 50 + parcels * 10 - rebate + 20\n+  return pallets * 75 + parcels * 12 - rebate + 20\n'
          }
          task.events.push({kind:task.state,detail:broken?'Regression check failed.':'Selected checks passed on the copy.',at:1732169209})
        } else if (task.no_model && (m.op==='run'||m.op==='resume')) {
          if(!task.target||task.manual)throw Error('wrong no-model scope')
          task.attempt++
          task.checks=[{stage:'baseline',passed:false,cpu_ms:20}]
          task.usage={input:0,output:0,cpu_ms:20,elapsed_ms:59,peak_bytes:22000000}
          if(window.noModelFailure) {
            task.state='failed'
            task.events.push({kind:'failed',detail:'The test does not imply a single supported change.',at:1732169209})
          } else {
            task.state='review'
            task.artifact='b'.repeat(64)
            task.patch='--- a/shipping.ts\n+++ b/shipping.ts\n@@ -2 +2 @@\n-  if (subtotal > 50) return 0\n+  if (subtotal >= 50) return 0\n'
            task.checks.push({stage:'candidate',passed:true,cpu_ms:22})
            task.usage.cpu_ms+=22
            task.events.push({kind:'checked',detail:'The original test passed on the changed copy.',at:1732169209})
          }
        } else if (m.op==='run') {
          task.state='running'
          await new Promise(resolve=>{store.finishRun=resolve})
        } else if (m.op==='pause'||m.op==='cancel') {
          task.state=m.op==='pause'?'paused':'cancelled'
          store.finishRun?.()
        } else if (m.op==='resume') {
          task.state='review'
          task.artifact='b'.repeat(64)
          task.attempt=2
          task.patch='--- a/invoice.ts\n+++ b/invoice.ts\n@@ -1 +1 @@\n-return price\n+return adjustedPrice\n'
          task.usage={input:70,output:12,cpu_ms:124,elapsed_ms:6403,peak_bytes:1250000000}
          task.events.push({kind:'checked',detail:'Local public checks passed in the fixture.',at:1732169209})
        } else if(m.op==='export') {
          task.state='complete'
          task.export_path='/workspace/test.patch'
        } else if(m.op==='undo') {
          task.state='review'
          task.export_path=undefined
        } else throw Error('unexpected operation')
      }
      return display(createdId?{created_id:createdId}:{})
    },
  }
}

// These historical component assertions target the saved workbench. Build
// that component only in this test, independently of the shipping Chat entry.
import {build} from 'vite'
let component
async function workbenchComponent(){
  const outDir='.test-output/workbench-component'
  await build({configFile:false,logLevel:'error',plugins:[{
    name:'saved-workbench-component',enforce:'pre',
    load(id){
      if(id.endsWith('/src/main.tsx'))return `
        import {createRoot} from 'react-dom/client'
        import {WorkspaceHost} from './WorkspaceHost'
        import {Workbench} from './Workbench'
        createRoot(document.getElementById('root')).render(<WorkspaceHost view={Workbench}/>)
      `
    }
  }],build:{outDir,emptyOutDir:true}})
  return outDir
}
async function browserPage(t, useMock=true) {
  const assets=await (component??=workbenchComponent())
  // Reuse installed Chrome or a user-specified Chromium-compatible binary.
  const browser=await chromium.launch(process.env.CHROMIUM_BIN
    ? {executablePath:process.env.CHROMIUM_BIN,headless:true}
    : {channel:'chrome',headless:true})
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:1586,height:994}})
  const errors=[]
  page.setDefaultTimeout(5000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if (url.origin!=='http://localhost' || !/^\/(?:assets\/[\w.-]+\.(?:js|css))?$/.test(url.pathname)) {
      errors.push('Unexpected external asset')
      return route.abort()
    }
    return route.fulfill({path:assets+(url.pathname==='/'?'/index.html':url.pathname)})
  })
  if(useMock){
    await page.exposeFunction('mockComposer',composerFixture())
    await page.addInitScript(rpcDouble,taskLabels)
  }
  await page.goto('http://localhost/')
  return { page,errors }
}

const button=(page,name)=>page.getByRole('button',{name,exact:true})
const modalButton=(page,name)=>button(page.getByRole('dialog'),name)
const tab=(page,name)=>page.getByRole('tab',{name,exact:true})
async function fits(page) {
  const broken=await page.evaluate(()=>[...document.querySelectorAll('html,body,.workspace,nav,aside,main,.taskHead,.composer,.top,#pane,dialog,.timeline')].filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>[e.tagName,e.className,e.scrollWidth,e.clientWidth]))
  assert.deepEqual(broken,[])
}
async function capture(page,name) {
  if(!process.env.DESKTOP_SCREENSHOTS) return
  await mkdir('.test-output',{recursive:true})
  await page.screenshot({path:'.test-output/'+name+'.png',animations:'disabled'})
}

test('offline preview cannot create tasks without the native transport',async t=>{
  const {page,errors}=await browserPage(t,false)
  await page.getByRole('alert').waitFor()
  assert.equal(await button(page,'Create task').isDisabled(),true)
  assert.deepEqual(errors,[])
})

test('drafts, isolated run approval, pause, resume, evidence, export and undo',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await capture(page,'welcome')
  await page.locator('.fixture button').click()
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  await capture(page,'draft')
  assert.equal(await page.evaluate(()=>window.calls.filter(m=>m.op==='run').length),0)
  await button(page,'Review permissions').click()
  assert.match(await page.getByRole('dialog').innerText(),/a{64}/)
  await modalButton(page,'Approve and run').click()
  await button(page,'Pause').waitFor()
  await button(page,'Pause').click()
  await button(page,'Resume').click()
  await modalButton(page,'Approve and resume').click()
  await button(page,'Review changes').waitFor()
  await capture(page,'review')
  await button(page,'Interface language').click()
  assert.deepEqual(await page.locator('.diff .add').evaluate(n=>{
    const style=getComputedStyle(n)
    return [style.direction,style.textAlign,style.unicodeBidi]
  }),['ltr','left','isolate'])
  await button(page,'שפת הממשק').click()
  await button(page,'Review changes').click()
  assert.equal(await tab(page,'Changes').getAttribute('aria-selected'),'true')
  assert.equal(await page.locator('.diff .add').count(),1)
  await button(page,'Export patch').click()
  await modalButton(page,'Export patch').click()
  await button(page,'Undo export').click()
  await modalButton(page,'Undo export').click()
  await tab(page,'Evidence').click()
  await page.getByText('Local public checks passed in the fixture.').waitFor()
  assert.equal(await page.locator('img').count(),0)
  assert.match(await page.locator('.evidence').innerText(),/unsafe/)
  const calls=await page.evaluate(()=>window.calls.filter(m=>m.op!=='list'))
  assert.deepEqual(calls.map(m=>m.op),['create','run','pause','resume','export','undo'])
  assert.equal(calls.at(-1).digest,'b'.repeat(64))
  assert.deepEqual(errors,[])
})

test('project notes, privacy, and cancelling an approved operation',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await button(page,'Add note').first().click()
  await page.locator('.note').fill('עדכון <div>לבדיקה</div>')
  await modalButton(page,'Save note').click()
  await page.locator('.knowledge summary').click()
  await button(page,'Forget').click()
  await modalButton(page,'Forget').click()
  await page.getByText('No saved observations').waitFor()
  await page.locator('.fixture button').click()
  await button(page,'Create task').click()
  await button(page,'Review permissions').click()
  await modalButton(page,'Approve and run').click()
  await button(page,'Pause').waitFor()
  await button(page,'Cancel').click()
  await modalButton(page,'Cancel task').click()
  await page.getByText('Task cancelled').waitFor()
  assert.deepEqual(errors,[])
})

test('responsive and RTL navigation preserve task state, focus, and draft', async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await page.locator('.fixture button').click()
  await button(page,'Create task').click()
  await button(page,'Review permissions').click()
  await modalButton(page,'Approve and run').click()
  await button(page,'Pause').waitFor()
  await page.locator('.composer textarea').fill('Keep this draft')
  for (const rtl of [false,true]) {
    if(rtl)await button(page,'Interface language').click()
    for (const width of [1586,1180,1024,800,799,650,393,320]){
      await page.setViewportSize({width,height:width<800?640:920})
      await fits(page)
      assert(await button(page,rtl?'השהיה':'Pause').isVisible())
      assert(await button(page,rtl?'ביטול':'Cancel').isVisible())
      if (width===320 || width===1180)await capture(page,(rtl?'rtl':'ltr')+'-'+width)
      if (width<1180) {
        const inspect=button(page,rtl?'פרטי המשימה':'Task details')
        await inspect.click()
        await page.getByRole('dialog').waitFor()
        await fits(page)
        await page.keyboard.press('Escape')
        await page.getByRole('dialog').waitFor({state:'hidden'})
        assert(await inspect.evaluate(e=>document.activeElement===e))
      }
      if (width<800) {
        await button(page,rtl?'ניווט':'Navigation').click()
        await page.getByRole('dialog').waitFor()
        await fits(page)
        await page.keyboard.press('Escape')
      }
    }
    assert.equal(await page.locator('.composer textarea').inputValue(),'Keep this draft')
  }
  await tab(page,'ביצוע').focus()
  await page.keyboard.press('ArrowLeft')
  assert.equal(await tab(page,'שינויים').getAttribute('aria-selected'),'true')
  assert.deepEqual(errors,[])
})

test('the aggregate report is read only, bilingual and independent from the invoice draft',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await button(page,'Attached input').click()
  await page.getByRole('dialog').getByText(/TypeScript/).first().waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.composer textarea').fill('Pending request')
  await button(page,'Reports M1').click()
  await page.getByRole('heading',{name:'PANTHEON comparison'}).waitFor()
  await page.getByText('Milestone 1 did not qualify').waitFor()
  assert.equal(await page.locator('.reports table').count(),2)
  assert.match(await page.locator('.reports .outcome').innerText(),/3 attempts.*level 2/)
  assert.deepEqual(await page.locator('.criteria li .badge').allInnerTexts(),['Missed','Missed','Met'])
  assert.equal(await page.locator('.reports table').first().locator('tbody tr').first().locator('td').last().innerText(),'0 / 10')
  assert.match(await page.locator('.reports table').last().innerText(),/34.28/)
  assert.equal(await page.locator('.composer').isVisible(),false)
  await capture(page,'report')
  for (const rtl of [false,true]) {
    if (rtl) {
      await button(page,'Interface language').click()
      await page.getByText('תנאי השלב הראשון לא התקיימו').waitFor()
    }
    for(const width of [1586,1180,960,799,393,320]){
      await page.setViewportSize({width,height:width>800?900:640})
      await fits(page)
      assert.equal(await page.locator('.reportBody').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true)
      if(width===320||width===1180)await capture(page,'report-'+(rtl?'rtl':'en')+'-'+width)
    }
  }
  await button(page,'חזרה למשימה').click()
  assert.equal(await page.locator('.composer textarea').inputValue(),'Pending request')
  assert.equal(await page.evaluate(()=>window.calls.filter(m=>m.op!=='list').length),0)
  assert.deepEqual(errors,[])
})

test('local attachments require a source and separate test, stay local until creation, and bind approval',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  const goal='Fix the negative adjustment'
  const source='export const adjust = n => n - 1\n'
  const testCode="import {adjust} from './adjust.js'\nimport assert from 'node:assert/strict'\nassert.equal(adjust(1),2)\n"
  const file=(name,text)=>({name,mimeType:'text/plain',buffer:Buffer.from(text)})
  await page.locator('.composer textarea').fill(goal)
  await button(page,'Create task').click()
  const dialog=page.getByRole('dialog')
  const inputs=dialog.locator('input[type=file]')
  const submit=modalButton(page,'Attach files')
  await inputs.nth(0).setInputFiles(file('adjust.js',source))
  await dialog.getByText('adjust.js').waitFor()
  assert.equal(await submit.isDisabled(),true)
  await inputs.nth(1).setInputFiles(file('adjust.js',testCode))
  await dialog.getByRole('alert').waitFor()
  assert.equal(await submit.isDisabled(),true)
  await inputs.nth(1).setInputFiles(file('adjust.test.js',testCode))
  await dialog.getByText('adjust.test.js').waitFor()
  await dialog.locator('summary').first().click()
  assert.equal(await dialog.locator('pre').first().textContent(),source)
  await capture(page,'attach')
  await submit.click()
  await page.locator('.fixture').getByText('adjust.test.js').waitFor()
  assert.equal(await page.evaluate(()=>window.calls.filter(m=>m.op!=='list').length),0)
  assert.equal(await page.locator('.composer textarea').inputValue(),goal)
  await button(page,'Create task').click()
  await button(page,'Review permissions').click()
  const draft=await dialog.innerText()
  assert.match(draft,/adjust\.js/)
  assert.match(draft,/adjust\.test\.js/)
  assert.doesNotMatch(draft,/invoice/i)
  const calls=await page.evaluate(()=>window.calls.filter(m=>m.op!=='list'))
  assert.deepEqual(calls,[{op:'create',goal,locale:'en',input:{target:'adjust.js',source,test_name:'adjust.test.js',test:testCode}}])
  assert.equal(await page.evaluate(()=>Object.values(window.localStorage).join('').includes('adjust')),false)
  assert.deepEqual(errors,[])
})

test('rejected text, Hebrew picker, removal and narrow layout',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:640})
  await button(page,'קלט מצורף').click()
  const dialog=page.getByRole('dialog')
  const inputs=dialog.locator('input[type=file]')
  for(const [name,buffer] of [['check.ts',Buffer.from('hello')],['x.ts',Buffer.alloc(96*1024+1,65)],['x.ts',Buffer.from([255])]]) {
    await inputs.nth(0).setInputFiles({name,mimeType:'text/plain',buffer})
    await dialog.getByRole('alert').waitFor()
    assert.equal(await modalButton(page,'צירוף הקבצים').isDisabled(),true)
  }
  await inputs.nth(0).setInputFiles('../../examples/repair/shipping.ts')
  await dialog.getByText('shipping.ts').waitFor()
  await inputs.nth(1).setInputFiles('../../examples/repair/shipping.test.ts')
  await dialog.getByText('shipping.test.ts').waitFor()
  await fits(page)
  await modalButton(page,'צירוף הקבצים').click()
  await fits(page)
  await button(page,'קלט מצורף').click()
  await modalButton(page,'הסרת הקבצים').click()
  assert.equal(await page.locator('.composer').getByText('shipping.ts').count(),0)
  assert.equal(await page.evaluate(()=>window.calls.filter(m=>m.op!=='list').length),0)
  assert.deepEqual(errors,[])
})

test('memory edits replace a personal note and source filters keep observations distinct',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await page.locator('.fixture button').click()
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  await button(page,'Add note').click()
  await page.locator('.note').fill('Old price rule')
  await modalButton(page,'Save note').click()
  await page.locator('.knowledge summary').click()
  await button(page,'Edit note').click()
  assert.equal(await page.locator('.note').inputValue(),'Old price rule')
  assert(await modalButton(page,'Save changes').isDisabled())
  await page.locator('.note').fill('כלל חדש')
  await modalButton(page,'Save changes').click()
  await page.getByText('כלל חדש').waitFor()
  assert.equal(await page.getByText('Old price rule').count(),0)
  await page.evaluate(()=>{
    window.testData.memory.push(
      {id:'2',source:'verified-tool',text:'Rates calculation passed',target:'rates.ts',task_id:'case-1',artifact:'a'.repeat(64),attempt:1},
      {id:'3',source:'user',text:'A manual note'},
      {id:'4',source:'unverified',text:'Missing receipt'})
    window.dispatchEvent(new Event('focus'))
  })
  await page.getByLabel('Search memory').fill('rates.ts')
  await page.locator('.knowledge summary').click()
  assert.equal(await button(page,'Edit note').count(),0)
  await button(page,'Open task').click()
  assert.equal(await tab(page,'Evidence').getAttribute('aria-selected'),'true')
  await page.getByLabel('Search memory').fill('')
  await button(page,'Notes').click()
  assert.equal(await page.locator('.knowledge summary').count(),2)
  await button(page,'All').click()
  await page.getByText('Missing receipt').click()
  const unverified=page.locator('.knowledge details').filter({hasText:'Missing receipt'})
  assert.equal(await unverified.getByRole('button').count(),1)
  await button(page,'Verified').click()
  assert.equal(await page.locator('.knowledge summary').count(),1)
  await capture(page,'memory-verified')
  await button(page,'Interface language').click()
  await button(page,'הכול').click()
  await page.getByLabel('חיפוש בזיכרון').fill('כלל')
  assert.equal(await page.locator('.knowledge summary').count(),1)
  await fits(page)
  assert.deepEqual(errors,[])
})

test('keyboard task navigation preserves the composer without firing effects', async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await page.locator('.fixture button').click()
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  await page.evaluate(()=>{
    window.testData.tasks.push({...window.testData.tasks[0],id:'second',title:'חישוב משלוח',target:'shipping.ts',test_name:'shipping.test.ts'})
    window.dispatchEvent(new Event('focus'))
  })
  await page.locator('.recent').getByText('חישוב משלוח').waitFor()
  await page.locator('.composer textarea').fill('Local draft')
  await page.keyboard.press('Meta+k')
  const search=page.getByRole('combobox')
  await search.fill('משלוח shipping.test')
  assert.equal(await page.getByRole('option').count(),1)
  await capture(page,'task-search')
  await page.keyboard.press('Enter')
  await page.getByRole('heading',{name:'חישוב משלוח'}).waitFor()
  await page.keyboard.press('Meta+3')
  assert.equal(await tab(page,'Evidence').getAttribute('aria-selected'),'true')
  await page.keyboard.press('Meta+n')
  assert.equal(await page.locator('.composer textarea').inputValue(),'Local draft')
  await page.keyboard.press('Meta+o')
  await page.getByRole('dialog').getByText(/TypeScript/).waitFor()
  await page.keyboard.press('Escape')
  assert.deepEqual(await page.evaluate(()=>window.calls.filter(m=>m.op!=='list').map(m=>m.op)),['create'])
  assert.deepEqual(errors,[])
})

test('sibling modules are previewable, immutable, removable and included in approval',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await button(page,'Choose local files').first().click()
  const dialog=page.getByRole('dialog')
  const choices=dialog.locator('input[type=file]')
  await choices.nth(0).setInputFiles('../../examples/repair/delivery.ts')
  await dialog.getByText('delivery.ts').waitFor()
  await choices.nth(1).setInputFiles('../../examples/repair/delivery.test.ts')
  await dialog.getByText('delivery.test.ts').waitFor()
  const dependencies=dialog.locator('input[type=file][multiple]')
  const file=(name,text)=>({name,mimeType:'text/plain',buffer:Buffer.from(text)})
  await dependencies.setInputFiles([file('helper.ts','export const a = 2'),file('DELIVERY.ts','empty')])
  await dialog.getByRole('alert').waitFor()
  assert(await modalButton(page,'Attach files').isDisabled())
  assert.equal(await dialog.locator('.dependency').count(),1)
  await modalButton(page,'Dismiss message').click()
  await modalButton(page,'Remove helper.ts').click()
  await dependencies.setInputFiles('../../examples/repair/pricing-policy.ts')
  await dialog.locator('.dependency summary').click()
  assert.match(await dialog.locator('.dependency pre').innerText(),/regularFeeCents/)
  await capture(page,'dependency')
  await modalButton(page,'Attach files').click()
  await page.getByText('pricing-policy.ts').waitFor()
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:720})
  await button(page,'קלט מצורף').click()
  await dialog.locator('.dependency summary').click()
  await fits(page)
  assert.equal(await dialog.locator('.dependency pre').evaluate(e=>getComputedStyle(e).direction),'ltr')
  const confirmBox=await modalButton(page,'צירוף הקבצים').boundingBox()
  assert(confirmBox.y>=0 && confirmBox.y+confirmBox.height<=720)
  await dialog.locator('.dependency pre').scrollIntoViewIfNeeded()
  await capture(page,'dependency-he')
  await modalButton(page,'צירוף הקבצים').click()
  await page.locator('.composer textarea').fill('לתקן את עלות המשלוח')
  await button(page,'יצירת משימה').click()
  await button(page,'סקירת הרשאות').click()
  assert.match(await dialog.innerText(),/pricing-policy\.ts/)
  await fits(page)
  const calls=await page.evaluate(()=>window.calls.filter(m=>m.op!=='list'))
  assert.equal(calls.length,1)
  assert.equal(calls[0].input.dependencies.length,1)
  assert.equal(calls[0].input.dependencies[0].name,'pricing-policy.ts')
  assert.match(calls[0].input.dependencies[0].text,/currency = 'ILS'/)
  assert.deepEqual(errors,[])
})

test('interrupted inference never appears as zero-cost and partial counters survive an RTL layout',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await page.locator('.fixture button').click()
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  await page.evaluate(()=>{
    const task=window.testData.tasks[0]
    task.state='blocked'
    task.blocked_reason='memory_pressure'
    task.usage_pending='model'
    task.usage={elapsed_ms:8535,peak_bytes:50581504,cpu_ms:1322,input:0,output:0}
    task.events.push({kind:'blocked',detail:'worker stopped under host memory pressure',at:1732169209})
    window.dispatchEvent(new Event('focus'))
  })
  await page.getByText('Memory guard stopped the run').waitFor()
  const usage=page.locator('.wideInspector .usage')
  assert.match(await usage.innerText(),/Partial measurements/)
  const fields=await usage.locator('dd').allInnerTexts()
  assert.match(fields[0],/^≥ /)
  assert.equal(fields[3],'—')
  await button(page,'Interface language').click()
  await page.getByText('מנגנון ההגנה על הזיכרון עצר את ההרצה').waitFor()
  await fits(page)
  await page.setViewportSize({width:320,height:640})
  await button(page,'פרטי המשימה').click()
  await page.getByRole('dialog').getByText('מדידות חלקיות').waitFor()
  await fits(page)
  assert.deepEqual(await page.evaluate(()=>window.calls.filter(m=>m.op!=='list').map(m=>m.op)),['create'])
  assert.deepEqual(errors,[])
})

test('device readings distinguish a manifest, an engine connection and missing pressure readings',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await page.evaluate(()=>{
    window.testData.runtime.host={arch:'arm64',version:'0.2.3',memory_bytes:24*(2**30),parallelism:10,pressure:'unknown'}
    window.testData.runtime.available=false
    window.dispatchEvent(new Event('focus'))
  })
  await button(page,'Settings').click()
  const dialog=page.getByRole('dialog')
  await dialog.getByText('24.0 GiB').waitFor()
  assert.equal(await dialog.locator('.hostInfo dd').last().innerText(),'Unavailable')
  assert.match(await dialog.innerText(),/Connected/)
  assert.equal(await dialog.getByText('Unavailable').count(),2)
  await modalButton(page,'עברית').click()
  await page.setViewportSize({width:320,height:640})
  await fits(page)
  await page.evaluate(()=>{
    window.testData.runtime.host.pressure='elevated'
    window.dispatchEvent(new Event('focus'))
  })
  await dialog.getByText('מוגבר').waitFor()
  await capture(page,'host-rtl')
  assert.deepEqual(errors,[])
})

const uploadText=(name,text)=>({name,mimeType:'text/plain',buffer:Buffer.from(text)})
const editCommands=page=>page.evaluate(()=>window.calls.filter(m=>m.op!=='list'))

const dispatchPaths=['src/rates/total.ts','tests/quote.test.ts','tests/guard/retained.test.ts','src/policy/base.ts']
const dispatchFiles=await Promise.all(dispatchPaths.map(async name=>({name,
  text:await readFile(new URL('../../../examples/repair/dispatch/'+name,import.meta.url),'utf8')})))
const folderCalls=page=>page.evaluate(()=>window.folderCalls)
const roleFor=(page,path,he=false)=>page.getByRole('combobox',{name:(he?'תפקיד עבור ':'Role for ')+path,exact:true})
async function browseFolder(page,he=false,files=dispatchFiles){
  await page.evaluate(files=>{window.folder=files},files)
  await button(page,he?'קלט מצורף':'Attached input').click()
  await modalButton(page,he?'בחירת תיקייה':'Choose folder').click()
}
async function selectDispatch(page,he=false,guard=true){
  for(const [i,role] of ['source','test','regression','dependency'].entries()){
    if(i===2&&!guard)continue
    await roleFor(page,dispatchPaths[i],he).selectOption(role)
  }
}
async function dispatchDraft(page,guard=true){
  await page.getByText('Test runtime').waitFor()
  await browseFolder(page)
  await selectDispatch(page,false,guard)
  await modalButton(page,'Preview selected files').click()
  await modalButton(page,'Attach files').click()
  await button(page,'Local model').click()
  await modalButton(page,'No model').click()
  await page.locator('.composer textarea').fill('Correct the freight quote and preserve the minimum')
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
}

test('folder roles authorize only previewed paths, preserve the no-model scope and name every check',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  const dialog=page.getByRole('dialog')
  const extra={name:'src/other.ts',text:'export const other = 47'}
  await page.evaluate(()=>{window.truncated=true})
  await browseFolder(page,false,[extra,...dispatchFiles])
  await dialog.getByText('Skipped entries 4').waitFor()
  await dialog.getByText(/Partial list/).waitFor()
  await dialog.getByText(/hidden, sensitive/).waitFor()
  const search=dialog.getByRole('searchbox')
  await search.fill('GUARD/')
  assert.equal(await dialog.getByRole('combobox').count(),1)
  await search.clear()
  assert(await modalButton(page,'Preview selected files').isDisabled())
  await selectDispatch(page)
  assert(await roleFor(page,extra.name).locator('option[value=source]').isDisabled())
  await modalButton(page,'Selected only').click()
  assert.equal(await dialog.getByRole('combobox').count(),4)
  assert.deepEqual(await folderCalls(page),[{op:'choose_folder'}])
  await capture(page,'folder-roles')
  await page.setViewportSize({width:320,height:640})
  await fits(page)
  await capture(page,'folder-roles-en-320')
  await page.setViewportSize({width:1586,height:994})
  await modalButton(page,'Preview selected files').click()
  await dialog.locator('.folderPreview pre').first().waitFor()
  assert.deepEqual(await dialog.locator('.folderPreview pre').allTextContents(),dispatchFiles.map(f=>f.text))
  assert.deepEqual((await folderCalls(page))[1],{op:'read_folder',ticket:'ticket-1',names:dispatchPaths})
  assert.deepEqual(await editCommands(page),[])
  await capture(page,'folder-preview')
  await page.setViewportSize({width:320,height:640})
  await fits(page)
  await capture(page,'folder-preview-en-320')
  await page.setViewportSize({width:1586,height:994})
  await modalButton(page,'Change selection').click()
  assert.equal(await modalButton(page,'Attach files').count(),0)
  await modalButton(page,'Preview selected files').click()
  await modalButton(page,'Attach files').click()
  await page.locator('.fixture .folderScope').waitFor()
  assert.deepEqual((await folderCalls(page)).at(-1),{op:'release_folder',ticket:'ticket-1'})
  await button(page,'Attached input').click()
  await dialog.locator('.folderPreview').first().waitFor()
  assert.equal((await folderCalls(page)).length,4)
  await page.keyboard.press('Escape')
  await button(page,'Local model').click()
  await modalButton(page,'No model').click()
  await page.locator('.composer textarea').fill('Fix freight pricing without changing the retained behavior')
  await button(page,'Create task').click()
  await button(page,'Review permissions').click()
  const [create]=await editCommands(page)
  const [original,primary,regression,helper]=dispatchFiles
  assert.deepEqual(create.input,{tree:true,target:original.name,source:original.text,test_name:primary.name,
    test:primary.text,regression,dependencies:[helper]})
  assert.equal(create.no_model,true)
  assert.equal('tree' in create,false)
  assert.doesNotMatch(JSON.stringify(create),/ticket-1|src\/other\.ts/)
  for(const value of [...dispatchPaths,'Editable source','Primary test','Regression test','Read-only dependencies','No model will run','must pass on the original']){
    assert((await dialog.innerText()).includes(value),value)
  }
  await capture(page,'folder-approval')
  await page.setViewportSize({width:320,height:640})
  await fits(page)
  await capture(page,'folder-approval-en-320')
  await page.setViewportSize({width:1586,height:994})
  await modalButton(page,'Approve and run').click()
  await button(page,'Review changes').waitFor()
  const checks=page.locator('#pane .checkRows .row')
  assert.deepEqual(await checks.locator('strong').allTextContents(),['Failed','Passed','Passed','Passed'])
  assert.deepEqual(await checks.locator('bdi').allTextContents(),[primary.name,regression.name,primary.name,regression.name])
  const learned=await page.locator('.knowledge .memoryText').innerText()
  assert(learned.includes(primary.name)&&learned.includes(regression.name))
  await capture(page,'folder-review')
  await page.setViewportSize({width:320,height:640})
  await fits(page)
  await page.locator('.checkRows').scrollIntoViewIfNeeded()
  await capture(page,'folder-review-en-320')
  await button(page,'Interface language').click()
  await fits(page)
  await button(page,'פרטי המשימה').click()
  assert((await dialog.locator('.knowledge .memoryText').innerText()).includes(regression.name))
  await modalButton(page,'סגירה').click()
  await page.locator('.checkRows').scrollIntoViewIfNeeded()
  await capture(page,'folder-review-he-320')
  await button(page,'שפת הממשק').click()
  await page.keyboard.press('Control+k')
  await dialog.getByRole('combobox').fill('retained.test')
  const result=dialog.getByRole('option')
  for(const path of dispatchPaths)assert((await result.innerText()).includes(path))
  await modalButton(page,'Close').click()
  await button(page,'Edit a copy').click()
  await dialog.locator('.folderScope').waitFor()
  for(const path of dispatchPaths)assert((await dialog.innerText()).includes(path))
  await fits(page)
  await dialog.getByRole('textbox',{name:'Source copy'}).fill(original.text.replace('* 50','* 75').replace('* 10','* 12'))
  await modalButton(page,'Create verification task').click()
  await button(page,'Original task').waitFor()
  await button(page,'Review permissions').click()
  await modalButton(page,'Approve verification').waitFor()
  for(const path of dispatchPaths)assert((await dialog.innerText()).includes(path))
  assert.match(await dialog.innerText(),/must pass on the original/)
  await fits(page)
  assert.deepEqual((await editCommands(page)).map(c=>c.op),['create','run','source','branch'])
  assert.deepEqual(errors,[])
})

test('Hebrew folder picker fits at 320px and keeps changed or sensitive files out of the draft',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  const dialog=page.getByRole('dialog')
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:640})
  await browseFolder(page,true)
  await selectDispatch(page,true)
  await fits(page)
  await capture(page,'folder-roles-he-320')
  await page.evaluate(()=>{window.folderError='folder_sensitive'})
  await modalButton(page,'תצוגה מקדימה לקבצים').click()
  await dialog.getByText(/מידע רגיש/).waitFor()
  assert.equal(await dialog.locator('.folderPreview').count(),0)
  await page.evaluate(()=>{window.folderError='folder_changed'})
  await modalButton(page,'תצוגה מקדימה לקבצים').click()
  await dialog.getByText(/אחד הקבצים השתנה/).waitFor()
  assert.equal((await folderCalls(page)).at(-1).op,'release_folder')
  await page.evaluate(()=>{window.folderError=null})
  await modalButton(page,'בחירת תיקייה אחרת').click()
  await selectDispatch(page,true)
  await modalButton(page,'תצוגה מקדימה לקבצים').click()
  await dialog.locator('.folderPreview').first().waitFor()
  await fits(page)
  await capture(page,'folder-preview-he-320')
  await modalButton(page,'צירוף הקבצים').click()
  await page.locator('.composer textarea').fill('תיקון המחיר תוך שמירה על דמי המינימום')
  await page.locator('.composer .submit').click()
  await button(page,'סקירת הרשאות').click()
  assert.match(await dialog.innerText(),/בדיקת הרגרסיה חייבת לעבור/)
  await fits(page)
  await capture(page,'folder-approval-he-320')
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create'])
  assert.deepEqual(errors,[])
})

test('a regression failure on the original blocks edits and a broken candidate is rejected',async t=>{
  for(const [failure,passed] of [['baseline',false],['baseline',true],['candidate',false]]){
    const {page,errors}=await browserPage(t)
    await dispatchDraft(page)
    await page.evaluate(([stage,original])=>{window.brokenRegression=stage;window.originalPassed=original},[failure,passed])
    await button(page,'Review permissions').click()
    await modalButton(page,'Approve and run').click()
    const warning=page.locator('#pane .regressionWarning')
    await warning.waitFor()
    assert.match(await warning.innerText(),failure==='baseline'?/failed on the original/:/broke the regression test/)
    const task=await page.evaluate(()=>window.testData.tasks[0])
    assert.equal(task.state,failure==='baseline'?'blocked':'failed')
    assert.equal(task.checks.length,failure==='baseline'?2:4)
    assert.equal(await button(page,'Review changes').count(),0)
    assert.equal((await editCommands(page)).length,2)
    assert.deepEqual(errors,[])
    await page.close()
  }
})

test('folder selection errors do not blame UTF-8, disclose native errors or grant access to a parent',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await page.evaluate(()=>{window.pickerError='folder_not_directory'})
  await browseFolder(page)
  const dialog=page.getByRole('dialog')
  await dialog.getByText(/not a directory/).waitFor()
  await page.evaluate(()=>{window.pickerError='private failure from /Users/example'})
  await modalButton(page,'Choose another folder').click()
  await dialog.getByText(/No folder list was received/).waitFor()
  assert.doesNotMatch(await dialog.innerText(),/UTF-8|private failure|Users/)
  assert.deepEqual(await folderCalls(page),[{op:'choose_folder'},{op:'choose_folder'}])
  await page.evaluate(()=>{window.pickerError=null})
  await modalButton(page,'Choose another folder').click()
  await roleFor(page,dispatchPaths[0]).waitFor()
  assert.equal(await dialog.getByRole('alert').count(),0)
  assert.deepEqual(await editCommands(page),[])
  assert.deepEqual(errors,[])
})

test('missing imports require explicit previews, respect exact paths and stop at unused helpers',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  const dialog=page.getByRole('dialog')
  const [src,primary,guard,dep]=dispatchFiles
  const wrong={name:'other/base.ts',text:'export const value = 0',imports:['other/unused.ts']}
  const extra={name:'src/policy/floor.ts',text:'export const value = 1',imports:[dep.name]}
  const files=[{...src,imports:[dep.name]},{...primary,imports:[src.name]},{...guard,imports:[dep.name]},
    {...dep,imports:[extra.name]},extra,wrong]
  await browseFolder(page,false,files)
  for(const [i,role] of ['source','test','regression'].entries())await roleFor(page,files[i].name).selectOption(role)
  await roleFor(page,wrong.name).selectOption('dependency')
  await modalButton(page,'Preview selected files').click()
  const next=name=>modalButton(page,'Preview with helper '+name)
  await next(dep.name).waitFor()
  assert.deepEqual(await dialog.locator('.importHint>bdi').allTextContents(),[dep.name])
  assert.deepEqual(await dialog.locator('.importHint small bdi').allTextContents(),[src.name,guard.name])
  const chosen=[src.name,primary.name,guard.name,wrong.name]
  assert.deepEqual((await folderCalls(page)).at(-1).names,chosen)
  await next(dep.name).click()
  await next(extra.name).waitFor()
  assert.deepEqual((await folderCalls(page)).at(-1).names,[...chosen,dep.name])
  await page.evaluate(()=>{window.folderError='folder_sensitive'})
  await next(extra.name).click()
  await dialog.getByRole('alert').waitFor()
  assert.equal(await dialog.locator('.folderPreview').count(),5)
  await page.evaluate(()=>{window.folderError=null})
  await next(extra.name).click()
  await dialog.locator('.folderPreview').nth(5).waitFor()
  assert.equal(await dialog.locator('.importHints').count(),0)
  assert.deepEqual((await folderCalls(page)).at(-1).names,[...chosen,dep.name,extra.name])
  await modalButton(page,'Attach files').click()
  await page.locator('.composer textarea').fill('Repair this example')
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  const [req]=await editCommands(page)
  assert.equal(req.op,'create')
  assert.equal(JSON.stringify(req.input).includes('"imports":'),false)
  assert.deepEqual(req.input.dependencies.map(f=>f.name).sort(),[wrong.name,dep.name,extra.name].sort())
  assert.deepEqual(errors,[])
})

test('missing imports show unavailable paths and isolated tests without reading them in Hebrew',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  const dialog=page.getByRole('dialog')
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:680})
  const [src,primary,guard,dep]=dispatchFiles
  await browseFolder(page,true,[{...src,imports:[dep.name,'missing/floor.ts']},{...primary,imports:[guard.name]},guard,dep])
  for(const [i,role] of ['source','test','regression'].entries())await roleFor(page,dispatchPaths[i],true).selectOption(role)
  await modalButton(page,'תצוגה מקדימה לקבצים').click()
  await dialog.locator('.importHint').nth(2).waitFor()
  assert.match(await dialog.innerText(),/הבדיקות רצות בנפרד/)
  assert.match(await dialog.innerText(),/הנתיב לא מופיע/)
  assert.equal(await dialog.locator('.importHint button').count(),1)
  await fits(page)
  await capture(page,'import-hints-he-320')
  await page.evaluate(()=>{window.folderError='folder_changed'})
  await dialog.locator('.importHint button').click()
  await dialog.getByRole('alert').waitFor()
  assert.equal(await dialog.locator('.folderPreview').count(),0)
  assert.equal(await modalButton(page,'צירוף הקבצים').count(),0)
  assert.deepEqual((await folderCalls(page)).filter(o=>o.names).map(o=>o.names),[dispatchPaths.slice(0,3),dispatchPaths])
  assert.deepEqual(await editCommands(page),[])
  assert.deepEqual(errors,[])
})

test('folder limits, path aliases and malformed reads never extend the selection',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  const dialog=page.getByRole('dialog')
  const extras=[{name:'tests/large.ts',size:16385},{name:'src/big.ts',size:49153},
    {name:'SRC/x.ts',text:'const x=3'},...Array.from({length:13},(_,i)=>({name:'util/x'+i+'.ts',size:i<4?49152:1}))]
  await browseFolder(page,false,[...dispatchFiles,...extras])
  await roleFor(page,extras[0].name).selectOption('test')
  await dialog.getByRole('alert').waitFor()
  assert.equal(await roleFor(page,extras[0].name).inputValue(),'')
  await roleFor(page,extras[1].name).selectOption('dependency')
  assert.equal(await roleFor(page,extras[1].name).inputValue(),'')
  await selectDispatch(page)
  await roleFor(page,extras[2].name).selectOption('dependency')
  assert.match(await dialog.getByRole('alert').innerText(),/capitalization/)
  for(let i=0;i<4;i++)await roleFor(page,'util/x'+i+'.ts').selectOption('dependency')
  assert.equal(await roleFor(page,'util/x3.ts').inputValue(),'')
  assert.match(await dialog.getByRole('alert').innerText(),/160 KiB/)
  for(let i=4;i<13;i++)await roleFor(page,'util/x'+i+'.ts').selectOption('dependency')
  assert.equal(await roleFor(page,'util/x12.ts').inputValue(),'')
  assert.match(await dialog.getByRole('alert').innerText(),/12 helpers/)
  assert.deepEqual(await folderCalls(page),[{op:'choose_folder'}])
  await modalButton(page,'Choose another folder').click()
  await selectDispatch(page)
  await page.evaluate(()=>{window.reverseFiles=true})
  await modalButton(page,'Preview selected files').click()
  await dialog.getByRole('alert').waitFor()
  assert.equal(await modalButton(page,'Attach files').count(),0)
  await page.keyboard.press('Escape')
  assert.deepEqual(await editCommands(page),[])
  assert.deepEqual(errors,[])
})

test('dismissed folder operations release late tickets and ignore stale file bytes',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await shippingDraft(page)
  await page.evaluate(()=>{window.delayPicker=true})
  await browseFolder(page)
  await page.waitForFunction(()=>!!window.resumePicker)
  await page.keyboard.press('Escape')
  await page.evaluate(()=>{window.delayPicker=false;window.resumePicker()})
  await page.waitForFunction(()=>window.folderCalls.at(-1).op==='release_folder')
  await browseFolder(page)
  await page.evaluate(()=>{window.delayRead=true})
  await selectDispatch(page)
  await modalButton(page,'Preview selected files').click()
  await page.waitForFunction(()=>!!window.resumeRead)
  await modalButton(page,'Use separate files').click()
  await page.evaluate(()=>window.resumeRead())
  await page.getByRole('dialog').getByText('shipping.ts',{exact:true}).waitFor()
  assert.equal(await page.locator('.folderPreview').count(),0)
  assert.deepEqual((await folderCalls(page)).map(x=>x.op),['choose_folder','release_folder','choose_folder','read_folder','release_folder'])
  await page.evaluate(()=>{window.folder=null})
  await modalButton(page,'Choose folder').click()
  await modalButton(page,'Attach files').click()
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  const [create]=await editCommands(page)
  assert.equal(create.input.target,'shipping.ts')
  assert.equal('tree' in create.input,false)
  assert.deepEqual(errors,[])
})

test('a single tree test works without a regression and a later unapproved suite disables controls',async t=>{
  const {page,errors}=await browserPage(t)
  await dispatchDraft(page,false)
  await button(page,'Review permissions').click()
  assert.doesNotMatch(await page.getByRole('dialog').innerText(),/regression/i)
  await modalButton(page,'Approve and run').click()
  await button(page,'Review changes').waitFor()
  assert.equal(await page.locator('.checkRows .row').count(),2)
  await page.evaluate(()=>{
    window.testData.tasks[0].checks[1].test_name='tests/other.ts'
    window.dispatchEvent(new Event('focus'))
  })
  await page.getByText(/incompatible response/).waitFor()
  assert(await button(page,'Review changes').isDisabled())
  assert.deepEqual(errors,[])
})

test('built-in no-model example loads the two actual files without overwriting or executing a draft',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  const composer=page.locator('.composer textarea')
  const load=button(page,'Load a no-model example')
  await load.waitFor()
  await composer.fill('Keep my work')
  assert.equal(await load.count(),0)
  await composer.fill('')
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:640})
  await fits(page)
  await capture(page,'sample-he-320')
  await button(page,'טעינת דוגמה ללא מודל').click()
  await button(page,'ללא מודל').waitFor()
  assert.match(await composer.inputValue(),/ערכים שליליים/)
  await fits(page)
  assert.deepEqual(await editCommands(page),[])
  await button(page,'יצירת משימה').click()
  await page.locator('.taskMode').waitFor()
  const [request,...rest]=await editCommands(page)
  assert.deepEqual(rest,[])
  assert.equal(request.op,'create')
  assert.equal(request.no_model,true)
  assert.equal(request.input.source,await readFile('../../examples/repair/timecode.ts','utf8'))
  assert.equal(request.input.test,await readFile('../../examples/repair/timecode.test.ts','utf8'))
  assert.deepEqual(errors,[])
})

async function shippingDraft(page) {
  await button(page,'Attached input').click()
  const dialog=page.getByRole('dialog')
  const inputs=dialog.locator('input[type=file]')
  await inputs.nth(0).setInputFiles('../../examples/repair/shipping.ts')
  await dialog.getByText('shipping.ts',{exact:true}).waitFor()
  await inputs.nth(1).setInputFiles('../../examples/repair/shipping.test.ts')
  await dialog.getByText('shipping.test.ts',{exact:true}).waitFor()
  await modalButton(page,'Attach files').click()
  await page.locator('.composer textarea').fill('Apply free shipping at the threshold')
}

test('No model works with a missing manifest and binds the choice to the approved local task',async t=>{
  const {page,errors}=await browserPage(t)
  const dialog=page.getByRole('dialog')
  await page.getByText('Test runtime').waitFor()
  await page.evaluate(()=>{
    window.testData.runtime.available=false
    window.testData.runtime.model='gemma4:12b'
    window.dispatchEvent(new Event('focus'))
  })
  await page.locator('.wideNav').getByText('gemma4:12b').waitFor()
  await shippingDraft(page)
  await button(page,'Local model').click()
  await dialog.getByText(/manifest not detected/).waitFor()
  assert.equal(await modalButton(page,'Local model').getAttribute('aria-pressed'),'true')
  assert(await modalButton(page,'No model').isEnabled())
  await capture(page,'task-mode')
  await page.setViewportSize({width:320,height:640})
  await fits(page)
  await capture(page,'task-mode-en-320')
  await modalButton(page,'No model').click()
  await button(page,'No model').waitFor()
  await page.locator('.timeline').getByText(/No model will run/).waitFor()
  assert.deepEqual(await editCommands(page),[])
  await capture(page,'no-model-composer-en-320')
  await button(page,'Create task').click()
  await page.locator('.taskMode strong').getByText('No model',{exact:true}).waitFor()
  await button(page,'Local model').waitFor()
  const [create]=await editCommands(page)
  assert.equal(create.no_model,true)
  assert.equal('no_model' in create.input,false)
  assert.equal(create.input.target,'shipping.ts')
  assert.equal(create.input.test_name,'shipping.test.ts')
  await button(page,'Review permissions').click()
  const scope=await dialog.innerText()
  assert.match(scope,/No model will run/)
  assert.match(scope,/c{64}/)
  assert.doesNotMatch(scope,/gemma|local inference|selected model|remote fallback/i)
  await fits(page)
  assert(await modalButton(page,'Approve and run').evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight))
  await capture(page,'no-model-approval-en-320')
  await page.keyboard.press('Escape')
  await button(page,'Interface language').click()
  await button(page,'סקירת הרשאות').click()
  assert.match(await dialog.innerText(),/לא יופעל מודל/)
  assert.doesNotMatch(await dialog.innerText(),/gemma|המודל שנבחר/i)
  await fits(page)
  assert(await modalButton(page,'אישור והרצה').evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight))
  await capture(page,'no-model-approval-he-320')
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create'])
  await modalButton(page,'אישור והרצה').click()
  await button(page,'סקירת השינויים').click()
  await page.locator('#pane .modeValue').getByText('ללא מודל',{exact:true}).waitFor()
  await fits(page)
  await capture(page,'no-model-changes-he-320')
  assert.deepEqual((await editCommands(page)).slice(1),[{op:'run',id:'case-1',digest:'c'.repeat(64),attempt:0}])
  await button(page,'שפת הממשק').click()
  await page.setViewportSize({width:1430,height:930})
  await tab(page,'Execution').click()
  assert.equal(await page.locator('.taskMode strong').innerText(),'No model')
  assert.equal(await page.locator('.usage dt:has-text("Tokens") + dd').innerText(),'0')
  assert.equal(await page.locator('.usage dt:has-text("Input") + dd').innerText(),'0 / 0')
  await capture(page,'no-model-review')
  assert.deepEqual(errors,[])
})

test('No model stays with the unsent project draft through removal, RTL and explicit Sandbox switching',async t=>{
  const {page,errors}=await browserPage(t)
  const dialog=page.getByRole('dialog')
  await page.getByText('Test runtime').waitFor()
  await shippingDraft(page)
  await button(page,'Local model').click()
  await modalButton(page,'No model').click()
  await createProject(page,'Work')
  await button(page,'Local model').waitFor()
  assert.equal(await page.locator('.composer textarea').inputValue(),'')
  await button(page,'Switch project').click()
  await modalButton(page,'Local workspace').click()
  await button(page,'No model').waitFor()
  assert.equal(await page.locator('.attachment bdi').innerText(),'shipping.ts')
  await button(page,'Attached input').click()
  await modalButton(page,'Remove files').click()
  await button(page,'No model').waitFor()
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:640})
  await button(page,'ללא מודל').click()
  assert.equal(await modalButton(page,'ללא מודל').getAttribute('aria-pressed'),'true')
  await fits(page)
  await capture(page,'task-mode-he-320')
  await page.keyboard.press('Escape')
  await button(page,'שימוש בדוגמת החשבונית').click()
  await dialog.getByText(/תחליף את הטיוטה/).waitFor()
  await fits(page)
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('.composer textarea').inputValue(),'Apply free shipping at the threshold')
  await button(page,'ללא מודל').waitFor()
  await button(page,'שפת הממשק').click()
  await button(page,'Use the invoice example').click()
  await modalButton(page,'Use the invoice example').click()
  await button(page,'Local model').click()
  assert(await modalButton(page,'No model').isDisabled())
  await page.keyboard.press('Escape')
  await button(page,'Create task').click()
  await button(page,'Review permissions').click()
  assert.match(await dialog.innerText(),/local inference/)
  const [demo]=await editCommands(page)
  assert.equal(demo.op,'create')
  assert.equal('no_model' in demo,false)
  assert.equal('input' in demo,false)
  assert.deepEqual(await page.evaluate(()=>Object.keys(localStorage).sort()),['ui_language','workspace_id'])
  assert.deepEqual(errors,[])
})

test('an unsupported No model repair ends without a fallback and offers a separate manual draft',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await page.evaluate(()=>{window.noModelFailure=true})
  await button(page,'Local model').click()
  await modalButton(page,'No model').click()
  const source='export function adjust(n:number) { return n }\n'
  await makeEditorDraft(page,source)
  await button(page,'Review permissions').click()
  await modalButton(page,'Approve and run').click()
  await page.locator('.timeline').getByText(/No fix was verified/).waitFor()
  assert.equal(await button(page,'Review and retry').count(),0)
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','run'])
  await capture(page,'no-model-failed')
  await button(page,'Edit a copy').click()
  await page.getByRole('textbox',{name:'Source copy'}).fill(source.replace('return n','return n + 2'))
  await modalButton(page,'Create verification task').click()
  await button(page,'Original task').waitFor()
  await button(page,'Review permissions').click()
  await modalButton(page,'Approve verification').waitFor()
  const [manual,failed]=await page.evaluate(()=>window.testData.tasks)
  assert.equal(manual.manual,true)
  assert.equal('no_model' in manual,false)
  assert.equal(failed.no_model,true)
  assert.equal(failed.state,'failed')
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','run','source','branch'])
  assert.deepEqual(errors,[])
})

test('a dropped No model flag or contradictory model counters invalidate an open approval',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await shippingDraft(page)
  await button(page,'Local model').click()
  await modalButton(page,'No model').click()
  await button(page,'Create task').click()
  await button(page,'Review permissions').click()
  const confirm=modalButton(page,'Approve and run')
  const refresh=async (hide,input)=>{
    await page.evaluate(([hide,tokens])=>{
      window.hideMode=hide
      window.testData.tasks[0].usage.input=tokens
      window.dispatchEvent(new Event('focus'))
    },[hide,input])
    await page.waitForFunction(blocked=>document.querySelector('dialog footer .primary').disabled===blocked,hide||!!input)
  }
  await refresh(true,0)
  assert(await confirm.isDisabled())
  await refresh(false,0)
  assert(await confirm.isEnabled())
  await refresh(false,1)
  assert(await confirm.isDisabled())
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create'])
  assert.deepEqual(errors,[])
})

async function makeEditorDraft(page,source) {
  await page.getByText('Test runtime').waitFor()
  await button(page,'Choose local files').first().click()
  const dialog=page.getByRole('dialog')
  const files=dialog.locator('input[type=file]')
  const testCode="import assert from 'node:assert/strict'\nimport {adjust} from './rates.ts'\nassert.equal(adjust(3),5)"
  await files.nth(0).setInputFiles(uploadText('rates.ts',source))
  await dialog.getByText('rates.ts',{exact:true}).waitFor()
  await files.nth(1).setInputFiles(uploadText('rates.test.ts',testCode))
  await dialog.getByText('rates.test.ts',{exact:true}).waitFor()
  await files.nth(2).setInputFiles(uploadText('policy.ts','export const offset = 2'))
  await dialog.getByText('policy.ts',{exact:true}).waitFor()
  await modalButton(page,'Attach files').click()
  await page.locator('.composer textarea').fill('Apply the adjustment to the price')
  await button(page,'Create task').click()
  await button(page,'Edit a copy').waitFor()
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create'])
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(window.testData)),/export function|node:assert|export const offset/)
}

test('copy editor preserves BOM and CRLF, protects unsaved work and creates a no-model verification draft',async t=>{
  const {page,errors}=await browserPage(t)
  const text="import {offset} from './policy.ts'\n// שינוי מחיר\nexport function adjust(n:number) {\n  return n - offset\n}\n"
  const corrected=text.replace('n - offset','n + offset')
  const wire=value=>'\uFEFF'+value.replaceAll('\n','\r\n')
  await makeEditorDraft(page,wire(text))
  // A missing model must not prevent explicit verification of a user edit.
  await page.evaluate(()=>{
    window.testData.runtime.model='gemma4:12b'
    window.testData.runtime.available=false
    window.dispatchEvent(new Event('focus'))
  })
  await page.locator('.wideNav').getByText('gemma4:12b').waitFor()
  const parent=await page.evaluate(()=>window.testData.tasks[0])
  const dialog=page.getByRole('dialog')
  const editor=dialog.getByRole('textbox',{name:'Source copy'})
  const save=modalButton(page,'Create verification task')
  await button(page,'Edit a copy').click()
  assert.equal(await editor.inputValue(),text)
  assert(await save.isDisabled())
  await editor.fill(corrected)
  await page.waitForFunction(()=>window.editorGuard===true)
  await modalButton(page,'Original').click()
  assert.equal(await editor.inputValue(),text)
  assert.equal(await editor.isEditable(),false)
  assert(await save.isDisabled())
  await modalButton(page,'Edited copy').click()
  assert.equal(await editor.inputValue(),corrected)
  await modalButton(page,'Reset').click()
  assert.equal(await editor.inputValue(),text)
  assert(await save.isDisabled())
  await modalButton(page,'Undo').click()
  assert.equal(await editor.inputValue(),corrected)
  await modalButton(page,'First change at line 4').click()
  assert.equal(await editor.evaluate(node=>node.selectionStart),corrected.indexOf('  return'))
  await capture(page,'copy-editor')
  await modalButton(page,'Cancel').click()
  await dialog.getByText(/have not been saved/).waitFor()
  await modalButton(page,'Keep editing').click()
  assert.equal(await editor.inputValue(),corrected)
  await page.evaluate(()=>window.dispatchEvent(new Event('souldex-close-copy')))
  await modalButton(page,'Keep editing').click()
  assert.equal(await editor.inputValue(),corrected)
  await page.keyboard.press('Escape')
  await modalButton(page,'Discard changes').click()
  await dialog.waitFor({state:'hidden'})
  await page.waitForFunction(()=>window.editorGuard===false)
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','source'])
  await button(page,'Edit a copy').click()
  assert.equal(await editor.inputValue(),text)
  await editor.fill(corrected)
  await page.evaluate(()=>{window.concurrentSibling=true})
  await save.click()
  await button(page,'Original task').waitFor()
  await page.waitForFunction(()=>window.editorGuard===false)
  const [sibling,child,unchanged]=await page.evaluate(()=>window.testData.tasks)
  assert.deepEqual(unchanged,parent)
  assert.equal(sibling.parent_id,parent.id)
  assert.notEqual(sibling.id,child.id)
  assert.equal(child.manual,true)
  assert.equal(child.parent_id,parent.id)
  assert.equal(child.state,'draft')
  assert.notEqual(child.base,parent.base)
  assert.deepEqual((await editCommands(page)).slice(1),[
    {op:'source',id:parent.id,digest:parent.base},
    {op:'source',id:parent.id,digest:parent.base},
    {op:'branch',id:parent.id,digest:parent.base,replacement:wire(corrected)},
  ])
  await button(page,'Edit a copy').click()
  assert.equal(await editor.inputValue(),corrected)
  assert(await save.isDisabled())
  await modalButton(page,'Original').click()
  assert.equal(await editor.inputValue(),text)
  await modalButton(page,'Cancel').click()
  await dialog.waitFor({state:'hidden'})
  await button(page,'Review permissions').click()
  const approval=await dialog.innerText()
  assert.match(approval,/No model will run/)
  assert.doesNotMatch(approval,/gemma|local inference|selected model|remote fallback/i)
  assert(!approval.includes(sibling.id) && !approval.includes(sibling.base))
  for(const field of ['rates.ts','rates.test.ts','policy.ts',child.base,child.id,parent.id])assert(approval.includes(field))
  assert.equal(await modalButton(page,'Approve and run').count(),0)
  assert.deepEqual((await editCommands(page)).at(-1),{op:'source',id:child.id,digest:child.base})
  await capture(page,'manual-approval')
  await modalButton(page,'Approve verification').click()
  await button(page,'Pause').waitFor()
  assert.deepEqual((await editCommands(page)).filter(m=>m.op==='run'),[{op:'run',id:child.id,digest:child.base,attempt:0}])
  await button(page,'Pause').click()
  await button(page,'Resume').waitFor()
  await button(page,'Original task').click()
  await button(page,'Review permissions').waitFor()
  await button(page,'Edit a copy').click()
  assert.equal(await editor.inputValue(),text)
  await modalButton(page,'Cancel').click()
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify([window.testData,window.localStorage])),/export function|node:assert|export const offset/)
  assert.deepEqual(errors,[])
})

test('Hebrew copy editor at 320px rejects invalid files, previews replacements and preserves missing terminal newline',async t=>{
  const {page,errors}=await browserPage(t)
  const original="import {offset} from './policy.ts'\nexport function adjust(n:number) { return n - offset }"
  const corrected=original.replace('n - offset','n + offset')
  await makeEditorDraft(page,original)
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:640})
  await button(page,'עריכת עותק').click()
  const dialog=page.getByRole('dialog')
  const editor=dialog.getByRole('textbox',{name:'עותק קובץ המקור'})
  const input=dialog.locator('input[type=file]')
  const save=modalButton(page,'יצירת משימת בדיקה')
  await editor.fill('   ')
  await dialog.getByRole('alert').waitFor()
  assert(await save.isDisabled())
  await editor.fill('א'.repeat(48*1024+1))
  assert.match(await dialog.getByRole('alert').innerText(),/96 KiB/)
  assert(await save.isDisabled())
  await modalButton(page,'איפוס').click()
  for (const body of [Buffer.from([0xff]),'a\0b','a\r\nb\nc',Buffer.alloc(96*1024+1,65)]) {
    await input.setInputFiles(uploadText('invalid.ts',body))
    await dialog.getByRole('alert').waitFor()
    assert.equal(await editor.inputValue(),original)
    assert(await save.isDisabled())
    await fits(page)
    await modalButton(page,'סגירת ההודעה').click()
  }
  await input.setInputFiles(uploadText('fixed.ts',corrected+'\n'))
  await dialog.getByText('fixed.ts',{exact:true}).waitFor()
  assert.equal(await editor.inputValue(),corrected+'\n')
  assert.deepEqual(await editor.evaluate(e=>[getComputedStyle(e).direction,getComputedStyle(e).textAlign]),['ltr','left'])
  assert.equal(await editor.evaluate(e=>e.scrollLeft),0)
  await fits(page)
  const box=await save.boundingBox()
  assert(box.y>=0 && box.y+box.height<=640 && box.x>=0 && box.x+box.width<=320)
  await capture(page,'copy-editor-he')
  await save.click()
  await button(page,'משימת המקור').waitFor()
  assert.equal((await editCommands(page)).at(-1).replacement,corrected)
  await button(page,'סקירת הרשאות').click()
  await modalButton(page,'אישור הבדיקה').waitFor()
  assert.match(await dialog.innerText(),/לא יופעל מודל/)
  assert.doesNotMatch(await dialog.innerText(),/Test runtime|Gemma/i)
  await fits(page)
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','source','branch'])
  assert.deepEqual(errors,[])
})

async function createProject(page,name) {
  const dialog=page.getByRole('dialog')
  await button(page,'Switch project').click()
  await dialog.getByRole('textbox',{name:'Project name'}).fill(name)
  await modalButton(page,'Create project').click()
  await dialog.waitFor({state:'hidden'})
  await page.locator('.wideNav .workspaceName').getByText(name,{exact:true}).waitFor()
  await page.getByText('Test runtime').waitFor()
}

async function addPersonalNote(page,text) {
  await button(page,'Add note').first().click()
  await page.locator('.note').fill(text)
  await modalButton(page,'Save note').click()
  await page.locator('.knowledge').getByText(text,{exact:true}).waitFor()
}

test('project switching isolates notes, saved work, attachments and unsaved text with validated bilingual names',async t=>{
  const {page,errors}=await browserPage(t)
  const dialog=page.getByRole('dialog')
  const draft=page.locator('.composer textarea')
  const source="import {offset} from './policy.ts'\nexport function adjust(n:number) { return n - offset }\n"
  await makeEditorDraft(page,source)
  assert.equal(await button(page,'Find a previous fix').count(),0)
  await addPersonalNote(page,'Local note only')
  await button(page,'New task').click()
  await button(page,'Attached input').click()
  const choices=dialog.locator('input[type=file]')
  await choices.nth(0).setInputFiles('../../examples/repair/shipping.ts')
  await dialog.getByText('shipping.ts',{exact:true}).waitFor()
  await choices.nth(1).setInputFiles('../../examples/repair/shipping.test.ts')
  await dialog.getByText('shipping.test.ts',{exact:true}).waitFor()
  await modalButton(page,'Attach files').click()
  await draft.fill('My private local draft')
  await button(page,'Switch project').click()
  assert.equal(await modalButton(page,'Local workspace').getAttribute('aria-current'),'true')
  const field=dialog.getByRole('textbox',{name:'Project name'})
  const submit=modalButton(page,'Create project')
  assert(await submit.isDisabled())
  for(const invalid of ['..','a/b','a\\b','name\u202elist','n\u200bame','\ufeffabc','א'.repeat(41),'LOCAL workspace','סביבת עבודה מקומית']){
    await field.fill(invalid)
    await dialog.getByRole('alert').waitFor()
    assert(await submit.isDisabled(),invalid)
  }
  await field.fill('א'.repeat(40))
  assert(await submit.isEnabled())
  await field.fill('  Atlas  ')
  await submit.click()
  await dialog.waitFor({state:'hidden'})
  await page.locator('.wideNav .workspaceName').getByText('Atlas',{exact:true}).waitFor()
  await page.getByText('Test runtime').waitFor()
  assert.equal(await draft.inputValue(),'')
  assert.doesNotMatch(await page.locator('.workspace').innerText(),/Local note only|shipping\.ts|Apply the adjustment/)
  await addPersonalNote(page,'Atlas note only')
  await page.locator('.fixture button').click()
  await draft.fill('Atlas billing task')
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  await draft.fill('Atlas draft only')
  await button(page,'Switch project').click()
  await field.fill('aTLAs')
  assert(await submit.isDisabled())
  await dialog.getByRole('alert').waitFor()
  await field.clear()
  assert.equal(await modalButton(page,'Atlas').getAttribute('aria-current'),'true')
  await capture(page,'project-picker')
  await modalButton(page,'Local workspace').click()
  await page.getByText('Local note only',{exact:true}).waitFor()
  assert.equal(await draft.inputValue(),'My private local draft')
  assert.equal(await page.locator('.attachment bdi').innerText(),'shipping.ts')
  assert.doesNotMatch(await page.locator('.workspace').innerText(),/Atlas note only|Atlas billing task/)
  await button(page,'Interface language').click()
  await button(page,'החלפת פרויקט').click()
  await dialog.getByRole('textbox',{name:'שם הפרויקט'}).fill('תיקוני חשבוניות')
  await page.setViewportSize({width:320,height:640})
  await fits(page)
  await capture(page,'project-picker-he')
  await modalButton(page,'יצירת פרויקט').click()
  await dialog.waitFor({state:'hidden'})
  await page.setViewportSize({width:1350,height:880})
  await page.locator('.wideNav .workspaceName').getByText('תיקוני חשבוניות').waitFor()
  assert.equal(await draft.inputValue(),'')
  await button(page,'החלפת פרויקט').click()
  await modalButton(page,'Atlas').click()
  await page.getByText('Atlas note only',{exact:true}).waitFor()
  assert.equal(await draft.inputValue(),'Atlas draft only')
  assert.equal(await page.locator('.recent bdi').innerText(),'Atlas billing task')
  assert.doesNotMatch(await page.locator('.workspace').innerText(),/Local note only|shipping\.ts|Apply the adjustment/)
  const activity=await page.evaluate(()=>window.routes.filter(r=>['create','remember'].includes(r.op)))
  assert.deepEqual(activity.map(r=>r.op),['create','remember','remember','create'])
  assert.deepEqual(activity.slice(0,2).map(r=>r.workspace),['local','local'])
  assert.match(activity[2].workspace,/^[0-9a-f]{24}$/)
  assert.equal(activity[3].workspace,activity[2].workspace)
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(window.localStorage)),/draft|Atlas|shipping\.ts|note only/)
  assert.deepEqual(errors,[])
})

// Synthetic history supplied to the mock transport only. The engine has its
// own receipt and replay validation tests against disposable SQLite stores.
async function seedHistory(page,kind) {
  await page.evaluate(mode=>{
    const data=window.testData
    const parent=data.tasks[0]
    const patch='--- a/rates.ts\n+++ b/rates.ts\n@@ -1,2 +1,2 @@\n import {offset} from \'./policy.ts\'\n-export function adjust(n:number) { return n - offset }\n+export function adjust(n:number) { return n + offset }\n'
    const origin={...parent,id:'earlier',artifact:'9'.repeat(64),patch,state:'review',attempt:1,
      title:'Earlier verified adjustment',base:'b'.repeat(64),created:parent.created-1,
      events:[{at:parent.created-1,kind:'evidence',detail:'Earlier result only'}]}
    data.tasks=[parent,origin]
    data.memory=[{id:'1'.repeat(24),source:'verified-tool',text:'Earlier check passed.',task_id:origin.id,artifact:origin.artifact}]
    if(mode==='conflict'){
      data.tasks.push({...origin,id:'second',title:'Other adjustment',artifact:'8'.repeat(64),created:origin.created-1,
        events:[{at:origin.created-1,kind:'evidence',detail:'Second result only'}],
        patch:patch.replace('n + offset','offset + n')})
      data.memory.push({...data.memory[0],id:'2'.repeat(24),task_id:'second',artifact:'8'.repeat(64)})
    }
    if(mode==='rejected')data.tasks.push({...parent,id:'failed',parent_id:parent.id,manual:true,state:'failed',attempt:1})
    window.dispatchEvent(new Event('focus'))
  },kind)
}

test('project recall previews one verified change without executing it and binds a fresh approval to its ticket',async t=>{
  const {page,errors}=await browserPage(t)
  const dialog=page.getByRole('dialog')
  const find=button(page,'Find a previous fix')
  const reuse=modalButton(page,'Create verification task')
  await createProject(page,'Accounts')
  await makeEditorDraft(page,"import {offset} from './policy.ts'\nexport function adjust(n:number) { return n - offset }\n")
  await seedHistory(page,'ready')
  await page.locator('.recent').getByText('Earlier verified adjustment').waitFor()
  await find.click()
  await reuse.waitFor()
  assert.match(await dialog.innerText(),/Different request · Test changed/)
  assert.match(await dialog.locator('.diff .add').innerText(),/n \+ offset/)
  assert.match(await dialog.locator('.diff .del').innerText(),/n - offset/)
  assert.match(await dialog.innerText(),/No model will run/)
  await dialog.getByText('Verification details',{exact:true}).click()
  assert.match(await dialog.innerText(),/9{64}/)
  assert.match(await dialog.innerText(),/earlier/)
  await capture(page,'recall-proof')
  await modalButton(page,'Open source task').click()
  await page.getByText('Earlier result only',{exact:true}).waitFor()
  assert.equal(await tab(page,'Evidence').getAttribute('aria-selected'),'true')
  await page.locator('.recent').getByText('Apply the adjustment to the price').click()
  await find.click()
  await reuse.waitFor()
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','recall','recall'])
  await capture(page,'recall-preview')
  await reuse.click()
  await button(page,'Original task').waitFor()
  const [child,parent,origin]=await page.evaluate(()=>window.testData.tasks)
  assert.equal(child.state,'draft')
  assert.equal(child.manual,true)
  assert.equal(child.parent_id,parent.id)
  assert.equal(child.reuse.origin,origin.id)
  assert.equal(child.reuse.artifact,origin.artifact)
  assert.deepEqual((await editCommands(page)).at(-1),{op:'reuse',id:parent.id,digest:parent.base,ticket:'e'.repeat(64)})
  assert.equal(await find.count(),0)
  await button(page,'Previous evidence').click()
  await page.getByText('Earlier result only',{exact:true}).waitFor()
  await page.locator('.recent button').filter({hasText:'Project suggestion'}).click()
  await button(page,'Review permissions').click()
  await modalButton(page,'Approve verification').waitFor()
  await dialog.locator('.diff .add').waitFor()
  assert.match(await dialog.locator('.diff .add').innerText(),/n \+ offset/)
  assert.deepEqual((await editCommands(page)).at(-1),{op:'recall',id:parent.id,digest:parent.base})
  const approval=await dialog.innerText()
  for(const value of ['Accounts','No model','rates.test.ts',child.base,origin.id,origin.artifact])assert(approval.includes(value),value)
  assert.doesNotMatch(approval,/Test runtime|gemma|local inference/i)
  assert.equal((await editCommands(page)).some(m=>['run','resume','branch','source','export'].includes(m.op)),false)
  await capture(page,'recall-approval')
  await modalButton(page,'Approve verification').click()
  await button(page,'Pause').waitFor()
  assert.deepEqual((await editCommands(page)).filter(m=>m.op==='run'),[{op:'run',id:child.id,digest:child.base,attempt:0}])
  await button(page,'Pause').click()
  await button(page,'Resume').waitFor()
  assert.deepEqual(errors,[])
})

test('missing, conflicting and rejected project evidence offer no reuse and the Hebrew diff fits 320px',async t=>{
  const {page,errors}=await browserPage(t)
  const dialog=page.getByRole('dialog')
  const find=button(page,'Find a previous fix')
  await createProject(page,'חישובי משלוח')
  await makeEditorDraft(page,"import {offset} from './policy.ts'\nexport function adjust(n:number) { return n - offset }\n")
  for(const [kind,title] of [['none','No matching change'],['conflict','Conflicting changes'],['rejected','Previous change failed']]) {
    if(kind!=='none')await seedHistory(page,kind)
    await find.click()
    await dialog.getByText(title,{exact:true}).waitFor()
    assert.equal(await dialog.locator('.diff').count(),0)
    assert.equal(await modalButton(page,'Create verification task').count(),0)
    await modalButton(page,'Cancel').click()
  }
  await seedHistory(page,'ready')
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:640})
  await button(page,'חיפוש תיקון קודם').click()
  await modalButton(page,'יצירת משימת בדיקה').waitFor()
  assert.match(await dialog.innerText(),/הבקשה השתנתה · הבדיקה השתנתה/)
  const checkActions=async()=>{
    const bounds=await dialog.boundingBox()
    for(const name of ['ביטול','יצירת משימת בדיקה']) {
      const box=await modalButton(page,name).boundingBox()
      assert(box.y>=bounds.y && box.y+box.height<=Math.min(640,bounds.y+bounds.height),name)
      assert(box.x>=bounds.x && box.x+box.width<=Math.min(320,bounds.x+bounds.width),name)
    }
  }
  await fits(page)
  await checkActions()
  assert.equal(await dialog.locator('.diff pre').evaluate(el=>getComputedStyle(el).direction),'ltr')
  await capture(page,'recall-preview-he')
  await dialog.getByText('פרטי האימות',{exact:true}).click()
  await fits(page)
  await checkActions()
  await modalButton(page,'ביטול').click()
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','recall','recall','recall','recall'])
  assert.deepEqual(errors,[])
})

test('forgetting the source record blocks a pending suggestion at approval without running it',async t=>{
  const {page,errors}=await browserPage(t)
  const dialog=page.getByRole('dialog')
  const find=button(page,'Find a previous fix')
  await createProject(page,'Revocation')
  await makeEditorDraft(page,"import {offset} from './policy.ts'\nexport function adjust(n:number) { return n - offset }\n")
  await seedHistory(page,'ready')
  await find.click()
  await modalButton(page,'Create verification task').click()
  await button(page,'Original task').click()
  await find.click()
  await dialog.getByText('Verification details',{exact:true}).click()
  await modalButton(page,'Forget').click()
  await dialog.getByText('Forget this record?',{exact:true}).waitFor()
  await modalButton(page,'Forget').click()
  await page.getByText('No saved observations').waitFor()
  await page.locator('.recent button').filter({hasText:'Project suggestion'}).click()
  await button(page,'Review permissions').click()
  await dialog.getByText(/no longer supported/).waitFor()
  assert(await modalButton(page,'Approve verification').isDisabled())
  assert.equal(await dialog.locator('.diff').count(),0)
  const calls=await editCommands(page)
  assert.deepEqual(calls.find(m=>m.op==='forget'),{op:'forget',id:'1'.repeat(24)})
  assert.deepEqual(calls.map(m=>m.op),['create','recall','reuse','recall','forget','recall'])
  assert.deepEqual(errors,[])
})

// Large histories are isolated in this browser. Underlying Rust coverage
// uses independent stores and the actual guest in tests/views.rs.
async function loadHistory(page,count=125) {
  await page.getByText('Test runtime').waitFor()
  await page.evaluate(count=>{
    const data=window.testData
    const id=n=>n.toString(16).padStart(24,'0')
    for(let n=count;n>0;n--) {
      const events=Array.from({length:n===1?181:1},(_,i)=>({
        kind:'check',detail:'Private trace '+n+' step '+(i+1),at:1740000000+i,
      }))
      data.tasks.push({id:id(n),title:n===1?'הזמנה ראשונה':'Order '+n,project:'Local files',target:'order'+n+'.ts',
        test_name:'order'+n+'.test.ts',dependencies:n===1?['rates.ts']:[],state:'review',attempt:1,created:1740000000+n,
        base:'a'.repeat(64),artifact:'c'.repeat(64),patch:'--- a/item.ts\n+++ b/item.ts\n@@ -1 +1 @@\n-before\n+private edit '+n+'\n',
        usage:{input:0,output:0,cpu_ms:22,elapsed_ms:30,peak_bytes:5000},events})
      data.memory.push({id:id(n+500),text:'Warehouse note '+n,source:'user'})
    }
    data.memory.push({id:'v1-'+'f'.repeat(64),text:'Old verified order',source:'verified-tool',target:'order1.ts',
      task_id:id(1),test_name:'order1.test.ts',artifact:'c'.repeat(64),attempt:1})
    window.dispatchEvent(new Event('focus'))
  },count)
  await page.locator('h1').filter({hasText:'Order '+count}).waitFor()
}

test('status search in either language finds the same task at 40 and 41 records',async t=>{
  for(const count of [40,41]) {
    const {page,errors}=await browserPage(t)
    await loadHistory(page,count)
    if(count===41)await button(page,'Interface language').click()
    await page.keyboard.press('Control+k')
    const box=page.getByRole('combobox')
    for(const label of ['מוכנה לסקירה','Ready for REVIEW']){
      await box.fill('order1.ts '+label)
      await page.getByRole('option').filter({hasText:'הזמנה ראשונה'}).waitFor()
      assert.equal(await page.getByRole('option').count(),1)
      await box.fill('order1.ts ממתינה לאישור')
      await page.getByText(/No matching tasks|לא נמצאו משימות מתאימות/).waitFor()
    }
    await box.fill('order1.ts לסקירה')
    await page.getByRole('option').filter({hasText:'הזמנה ראשונה'}).waitFor()
    await box.press('Enter')
    await page.locator('h1').filter({hasText:'הזמנה ראשונה'}).waitFor()
    assert.deepEqual(errors,[])
  }
})

test('task paging, stale search responses, missing pages and deep event history stay scoped',async t=>{
  const {page,errors}=await browserPage(t)
  await loadHistory(page)
  assert.equal(await page.locator('.recent bdi').count(),40)
  await button(page,'Browse all tasks').click()
  const box=page.getByRole('combobox')
  await button(page,'Older tasks').click()
  await page.getByRole('option').filter({hasText:'Order 85'}).waitFor()
  await box.press('PageDown')
  await page.getByRole('option').filter({hasText:'Order 45'}).waitFor()
  await box.press('PageUp')
  await page.getByRole('option').filter({hasText:'Order 85'}).waitFor()
  await page.evaluate(()=>window.rejectOnce=true)
  await box.fill('Order 66')
  await button(page,'Try again').click()
  await page.getByRole('option').filter({hasText:'Order 66'}).waitFor()
  await box.fill('ש'.repeat(257))
  await page.getByRole('alert').filter({hasText:'512'}).waitFor()
  await page.evaluate(()=>window.stall='Order 123')
  await box.fill('Order 123')
  await page.waitForFunction(()=>!!window.releaseRead)
  await box.fill('הזמנה rates.ts')
  await page.getByRole('option').filter({hasText:'הזמנה ראשונה'}).waitFor()
  await page.evaluate(()=>window.releaseRead())
  await box.press('Enter')
  await page.locator('h1').filter({hasText:'הזמנה ראשונה'}).waitFor()
  assert.equal(await page.locator('.diff .add').innerText().then(s=>s.trim()),'+private edit 1')
  await tab(page,'Evidence').click()
  await page.getByText('Private trace 1 step 181',{exact:true}).waitFor()
  assert.equal(await page.locator('.evidence li').count(),80)
  await button(page,'Older events').click()
  await page.getByText('Private trace 1 step 22',{exact:true}).waitFor()
  await button(page,'Older events').click()
  await page.getByText('Private trace 1 step 1',{exact:true}).waitFor()
  assert.equal(await page.locator('.evidence li').count(),21)
  assert(await button(page,'Older events').isDisabled())
  await page.setViewportSize({width:320,height:640})
  await button(page,'Interface language').click()
  await fits(page)
  await capture(page,'event-page-he')
  await button(page,'אירועים חדשים יותר').click()
  await page.getByText('Private trace 1 step 101',{exact:true}).waitFor()
  await button(page,'אירועים חדשים יותר').click()
  await page.getByText('Private trace 1 step 181',{exact:true}).waitFor()
  await page.keyboard.press('Meta+k')
  await page.getByRole('combobox').waitFor()
  await button(page,'משימות ישנות יותר').click()
  await page.getByRole('option').filter({hasText:'Order 85'}).waitFor()
  await fits(page)
  await capture(page,'task-page-he')
  assert.deepEqual(await editCommands(page),[])
  assert.deepEqual(errors,[])
})

test('memory search and filtering resolve off-page proofs and remove older notes',async t=>{
  const {page,errors}=await browserPage(t)
  await loadHistory(page)
  const pane=page.locator('.wideInspector .knowledge')
  await button(pane,'Older records').click()
  await pane.getByText('Warehouse note 85',{exact:true}).waitFor()
  await button(pane,'Newer records').click()
  await pane.getByText('Warehouse note 125',{exact:true}).waitFor()
  const search=pane.getByLabel('Search memory')
  await search.fill('Warehouse 9')
  await pane.getByText('Warehouse note 9',{exact:true}).click()
  await button(pane,'Forget').click()
  await modalButton(page,'Forget').click()
  await pane.getByText('Warehouse note 9',{exact:true}).waitFor({state:'detached'})
  await search.clear()
  await button(pane,'Verified').click()
  await pane.locator('summary').filter({hasText:'order1.test.ts'}).click()
  await button(pane,'Open task').click()
  await page.getByText('Private trace 1 step 181',{exact:true}).waitFor()
  assert.equal(await tab(page,'Evidence').getAttribute('aria-selected'),'true')
  await page.setViewportSize({width:320,height:640})
  await button(page,'Interface language').click()
  await button(page,'פרטי המשימה').click()
  await modalButton(page,'רשומות ישנות יותר').click()
  await page.getByRole('dialog').getByText('Warehouse note 85',{exact:true}).waitFor()
  await fits(page)
  await capture(page,'memory-page-he')
  assert.deepEqual((await editCommands(page)).map(x=>x.op),['forget'])
  assert.deepEqual(errors,[])
})

test('a late task response cannot replace another selection or disclose a summary patch',async t=>{
  const {page,errors}=await browserPage(t)
  await loadHistory(page)
  await page.evaluate(()=>window.stall=(124).toString(16).padStart(24,'0'))
  await page.locator('.recent').getByText('Order 124',{exact:true}).click()
  await page.waitForFunction(()=>!!window.releaseRead)
  await page.locator('.recent').getByText('Order 123',{exact:true}).click()
  await page.locator('h1').filter({hasText:'Order 123'}).waitFor()
  await page.evaluate(()=>window.releaseRead())
  await tab(page,'Changes').click()
  await page.locator('.diff .add').filter({hasText:'private edit 123'}).waitFor()
  await page.evaluate(()=>{window.corruptView=true;window.dispatchEvent(new Event('focus'))})
  await page.getByRole('alert').waitFor()
  assert(!((await page.locator('body').innerText()).includes('unrequested patch')))
  assert(await button(page,'Export patch').isDisabled())
  await page.evaluate(()=>{window.corruptView=false;window.dispatchEvent(new Event('focus'))})
  await page.getByRole('alert').waitFor({state:'hidden'})
  assert.deepEqual(await editCommands(page),[])
  assert.deepEqual(errors,[])
})

// Only the ordered public check records identify the failure. The raw
// journal intentionally mentions an earlier check and ends in a usage event.
async function publishChecks(page,rows,state='failed'){
  await page.evaluate(({rows,state})=>{
    const task=window.testData.tasks[0]
    task.state=state
    task.attempt=1
    task.checks=rows.map(([passed,kind,line],i)=>({
      stage:i<2?'baseline':'candidate',passed,cpu_ms:10+i,
      test_name:i%2?task.regression_name:task.test_name,
      ...(kind?{diagnostic:{kind,...(line===undefined?{}:{line})}}:{}),
    }))
    task.events=[
      {kind:'evidence',detail:'Earlier failure in tests/quote.test.ts:999',at:1732169208},
      {kind:'usage',detail:'Raw usage record <img src="invalid">',at:1732169209},
    ]
    window.dispatchEvent(new Event('focus'))
  },{state,rows})
}

test('check diagnostics explain a blocked original in Hebrew, including when both tests fail',async t=>{
  const {page,errors}=await browserPage(t)
  await dispatchDraft(page)
  await publishChecks(page,[[false,'assertion',10],[false,'assertion',5]],'blocked')
  const banner=page.locator('#pane .checkFeedback')
  await banner.getByText('Line 5',{exact:true}).waitFor()
  assert.equal(await banner.locator('bdi').innerText(),dispatchPaths[2])
  const inspector=await page.locator('.wideInspector .review p').innerText()
  assert(inspector.includes(dispatchPaths[2])&&inspector.includes('Line 5'))
  assert.match(await banner.innerText(),/failed on the original/)
  assert.doesNotMatch(await page.locator('#pane').innerText(),/Raw usage|999|No fix was verified/)
  assert.deepEqual(await page.locator('.checkDetail').allTextContents(),['Assertion failed · Line 10','Assertion failed · Line 5'])
  await capture(page,'check-original')
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:640})
  await banner.scrollIntoViewIfNeeded()
  await fits(page)
  assert.match(await banner.innerText(),/בדיקת הרגרסיה נכשלה כבר על המקור/)
  assert.match(await banner.innerText(),/שורה 5/)
  assert.equal(await banner.locator('bdi').getAttribute('dir'),'ltr')
  assert.doesNotMatch(await banner.innerText(),/שורה 10|999/)
  await capture(page,'check-original-he-320')
  await button(page,'הצגת פרטי הבדיקות').click()
  await page.locator('.evidence .checkFeedback').waitFor()
  assert.equal(await banner.locator('.checkLine').innerText(),'שורה 5')
  const raw=page.locator('.technicalEvents pre').last()
  assert(!(await raw.isVisible()))
  await fits(page)
  await capture(page,'check-evidence-he-320')
  await page.locator('.technicalEvents summary').click()
  assert.equal(await raw.innerText(),'Raw usage record <img src="invalid">')
  assert.equal(await page.locator('.technicalEvents img').count(),0)
  await button(page,'שפת הממשק').click()
  await banner.getByText('Line 5',{exact:true}).waitFor()
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create'])
  assert.deepEqual(errors,[])
})

test('check diagnostics use the last candidate pair and never attribute an earlier pass to it',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  const fixture=dispatchFiles.map((f,i)=>i===2?{...f,text:f.text+'\nassert.equal(freightCents(1,0,0),70)'}:f)
  await browseFolder(page,false,fixture)
  await selectDispatch(page)
  await modalButton(page,'Preview selected files').click()
  await modalButton(page,'Attach files').click()
  await page.locator('.composer textarea').fill('Preserve the existing price for one pallet')
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  const before=[[false,'assertion',5],[true],[false,'assertion',10],[true]]
  await publishChecks(page,[...before,[true],[false,'assertion',9]])
  const banner=page.locator('#pane .checkFeedback')
  await banner.getByText('Line 9',{exact:true}).waitFor()
  assert.match(await banner.innerText(),/passed the primary test/)
  assert.match(await banner.innerText(),/Proposed change 2/)
  assert.equal(await banner.locator('bdi').innerText(),dispatchPaths[2])
  assert.equal(await page.locator('.checkRows .row').count(),6)
  await capture(page,'check-candidate')
  await page.setViewportSize({width:320,height:640})
  await banner.scrollIntoViewIfNeeded()
  await fits(page)
  await capture(page,'check-candidate-en-320')
  await button(page,'Interface language').click()
  assert.match(await banner.innerText(),/התיקון עבר את הבדיקה הראשית ונכשל בבדיקת הרגרסיה/)
  await fits(page)
  await capture(page,'check-candidate-he-320')
  await publishChecks(page,[...before,[false,'assertion',13],[true]])
  await banner.getByText('שורה 13',{exact:true}).waitFor()
  assert.equal(await banner.locator('bdi').innerText(),dispatchPaths[1])
  assert.match(await banner.innerText(),/נכשל בבדיקה הראשית/)
  assert.doesNotMatch(await banner.innerText(),/עבר את הבדיקה הראשית|שורה 9/)
  await publishChecks(page,[...before,[false,'assertion',12],[false,'assertion',9]])
  await banner.getByText(/שתי הבדיקות נכשלו/).waitFor()
  assert.doesNotMatch(await banner.innerText(),/עבר את הבדיקה הראשית/)
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create'])
  assert.deepEqual(errors,[])
})

test('check diagnostics distinguish test errors and limits, suppress invalid lines and respect cancellation',async t=>{
  const {page,errors}=await browserPage(t)
  await dispatchDraft(page)
  const banner=page.locator('#pane .checkFeedback')
  await publishChecks(page,[[false,'assertion',5],[true]])
  await banner.getByText(/reproduced the original failure/).waitFor()
  assert.match(await banner.innerText(),/add more examples/)
  assert.doesNotMatch(await page.locator('.timeline').innerText(),/No fix was verified/)
  await publishChecks(page,[[false,'test_error'],[true]],'blocked')
  await banner.getByText(/could not run correctly/).waitFor()
  assert.match(await banner.innerText(),/node:assert/)
  assert.equal(await banner.locator('.checkLine').count(),0)
  await publishChecks(page,[[false,'assertion',5],[false,'budget']],'blocked')
  await banner.getByText(/reached its execution limit/).waitFor()
  assert.equal(await banner.locator('bdi').innerText(),dispatchPaths[2])
  assert.doesNotMatch(await banner.innerText(),/Line 5|broke the regression/)
  await button(page,'Interface language').click()
  await banner.getByText(/מגבלת ההרצה/).waitFor()
  await page.setViewportSize({width:320,height:640})
  await banner.scrollIntoViewIfNeeded()
  await fits(page)
  await capture(page,'check-budget-he-320')
  for(const [i,invalid] of [0,-4,2.5,'5',Number.MAX_SAFE_INTEGER+1].entries()){
    await publishChecks(page,[[false,'assertion',i+1],[true],[false,'assertion',invalid],[true]])
    await page.locator('.checkDetail').first().getByText('התוצאה שונה מהצפוי · שורה '+(i+1),{exact:true}).waitFor()
    assert.equal(await banner.locator('.checkLine').count(),0)
    assert.doesNotMatch(await page.locator('.checkDetail').last().innerText(),/שורה/)
  }
  await publishChecks(page,[[false,'assertion',5],[true],[true],[false,'assertion',6]],'cancelled')
  await page.locator('.checkFeedback').waitFor({state:'hidden'})
  await tab(page,'ראיות').click()
  await page.locator('.evidence').getByText(/המשימה בוטלה/).waitFor()
  assert.equal(await page.locator('.checkDetail,.checkLine,.technicalEvents').count(),0)
  assert.doesNotMatch(await page.locator('.evidence').innerText(),/999|Raw usage|שורה 6/)
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create'])
  assert.deepEqual(errors,[])
})

// Reproduce the public dispatch example's two incompatible assertions. A
// frame in the middle of the multiline call still points to its opening line.
async function prepareConflictDisplay(page,allowModel=false){
  await page.getByText('Test runtime').waitFor()
  const fixture=dispatchFiles.map((file,i)=>i===2?
    {...file,text:file.text+'\nassert.equal(freightCents(1,0,0),70)'}:file)
  await browseFolder(page,false,fixture)
  await selectDispatch(page)
  await modalButton(page,'Preview selected files').click()
  await modalButton(page,'Attach files').click()
  if(!allowModel){
    await button(page,'Local model').click()
    await modalButton(page,'No model').click()
  }
  await page.locator('.composer textarea').fill('Check the expected rate for one pallet')
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  return page.evaluate(()=>{
    const task=window.testData.tasks[0]
    return {...task,state:'failed',attempt:1,checks:[
      {stage:'baseline',test_name:task.test_name,passed:false,cpu_ms:12,diagnostic:{kind:'assertion',line:6}},
      {stage:'baseline',test_name:task.regression_name,passed:true,cpu_ms:13},
    ],conflict:{function:'freightCents',args:[1,0,0],primary_line:5,primary_expected:95,regression_line:9,regression_expected:70},
    events:[{kind:'failed',at:1732169209,detail:'No local edit was attempted.'}],
    usage:{input:0,output:0,cpu_ms:25,elapsed_ms:59,peak_bytes:22000000}}
  })
}

test('grounded test conflict compares the same call across both tests and fits 320px in either language',async t=>{
  const {page,errors}=await browserPage(t)
  const probe=await prepareConflictDisplay(page)
  await page.evaluate(task=>{window.testData.tasks[0]=task;window.dispatchEvent(new Event('focus'))},probe)
  const card=page.locator('#pane .testConflict')
  const cases=card.locator('.conflictCase')
  const call=card.locator('.conflictCall')
  const reopen=button(card,'Review tests in a new draft')
  await reopen.waitFor()
  assert.equal(await call.innerText(),'freightCents(1, 0, 0)')
  assert.equal(await call.getAttribute('dir'),'ltr')
  assert.deepEqual(await cases.locator(':scope > bdi').allTextContents(),dispatchPaths.slice(1,3))
  assert.deepEqual(await cases.locator('.conflictValue bdi').allTextContents(),['95','70'])
  assert.deepEqual(await cases.locator('.conflictMeta span').allTextContents(),['Line 5','Line 9'])
  assert.match(await card.innerText(),/No edit was attempted/)
  assert.doesNotMatch(await page.locator('#pane').innerText(),/Use Edit a copy|No fix was verified|add more examples|one pallet plus the minimum/)
  assert.equal(await page.locator('#pane .checkFeedback').count(),0)
  const desktop=await cases.evaluateAll(rows=>rows.map(row=>row.getBoundingClientRect().top))
  assert.equal(desktop[0],desktop[1])
  await card.evaluate(el=>el.scrollIntoView({block:'center'}))
  await capture(page,'check-conflict')
  await page.setViewportSize({width:320,height:680})
  for(const he of [false,true]){
    if(he)await button(page,'Interface language').click()
    await card.evaluate(el=>el.scrollIntoView({block:'center'}))
    await fits(page)
    assert(await card.evaluate(el=>[el,...el.querySelectorAll('*')].every(node=>node.scrollWidth<=node.clientWidth+1)))
    const rowBoxes=await cases.evaluateAll(rows=>rows.map(row=>row.getBoundingClientRect().top))
    assert(rowBoxes[1]>rowBoxes[0])
    const cta=button(card,he?'סקירת הבדיקות בטיוטה חדשה':'Review tests in a new draft')
    const bounds=await cta.boundingBox()
    assert(bounds&&bounds.x>=0&&bounds.x+bounds.width<=320)
    assert.deepEqual(await cases.locator('.conflictMeta span').allTextContents(),he?['שורה 5','שורה 9']:['Line 5','Line 9'])
    assert.equal(await call.innerText(),'freightCents(1, 0, 0)')
    assert.deepEqual(await cases.locator('.conflictValue bdi').allTextContents(),['95','70'])
    await capture(page,he?'check-conflict-he-320':'check-conflict-en-320')
  }
  assert.match(await card.innerText(),/לא בוצעה עריכה/)
  await tab(page,'ראיות').click()
  await page.locator('.evidence .testConflict').waitFor()
  assert.equal(await call.innerText(),'freightCents(1, 0, 0)')
  await button(card,'סקירת הבדיקות בטיוטה חדשה').waitFor()
  await fits(page)
  await capture(page,'check-conflict-evidence-he-320')
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create'])
  assert.deepEqual((await folderCalls(page)).filter(op=>op.op==='read_folder').length,1)
  // Ordinary refreshes cannot supply original source or keep an enabled
  // action on an untrustworthy response.
  await page.evaluate(()=>{
    window.testData.saved_input={source:'UNREQUESTED_SOURCE'}
    window.dispatchEvent(new Event('focus'))
  })
  await page.getByRole('alert').waitFor()
  assert(await button(card,'סקירת הבדיקות בטיוטה חדשה').isDisabled())
  assert.doesNotMatch(await page.locator('body').innerText(),/UNREQUESTED_SOURCE/)
  assert.deepEqual(errors,[])
})

test('cross-file conflict before inference leads to both originals and retires stale guidance',async t=>{
  const {page,errors}=await browserPage(t)
  const probe=await prepareConflictDisplay(page,true)
  const original=await page.evaluate(()=>window.testData.tasks[0])
  assert.equal(probe.no_model,undefined)
  await showQuestion(page,probe)
  const review=page.locator('.wideInspector .review')
  const card=page.locator('#pane .testConflict')
  await card.waitFor()
  assert.equal(await review.locator('button.primary').innerText(),'Review both tests')
  assert.ok(await button(review,'Review and retry').isEnabled())
  assert.match(await card.innerText(),/regression test must pass on the original code/)
  assert.equal(await page.locator('.exampleQuestion').count(),0)
  await button(review,'Review both tests').click()
  const modal=page.getByRole('dialog')
  await modal.locator('.savedCheck').nth(1).waitFor()
  assert.deepEqual(await modal.locator('mark').allTextContents(),
    ['assert.strictEqual(','assert.equal(freightCents(1,0,0),70)'])
  await showQuestion(page,{...probe,conflict:{...probe.conflict,regression_expected:71}})
  await modal.getByRole('alert').waitFor()
  assert.equal(await modal.locator('.savedCheck').count(),0)
  assert.equal(await modal.getByRole('button',{name:'Use in new draft'}).count(),0)
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'hidden'})
  await showQuestion(page,original)
  await card.waitFor({state:'hidden'})
  for(const delta of [{usage:{...probe.usage,input:1}},
    {model_calls:[{finish:'refused',elapsed_ms:2,required:100,limit:90,out_limit:10}]}]){
    await showQuestion(page,{...probe,...delta})
    await page.getByText(/incompatible response/).waitFor()
    assert.equal(await page.locator('.testConflict').count(),0)
    await showQuestion(page,original)
    await page.getByRole('alert').waitFor({state:'hidden'})
  }
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot'])
  assert.deepEqual(errors,[])
})

test('grounded test conflict rejects unbound results, private snapshots and malformed arithmetic',async t=>{
  const {page,errors}=await browserPage(t)
  const probe=await prepareConflictDisplay(page)
  const original=await page.evaluate(()=>window.testData.tasks[0])
  const [primary,regression]=probe.checks
  const bad=[
    ...[{function:'bad()'},{function:'a'.repeat(129)},{args:[]},{args:[1,2,3,4]},{args:[1.25]},
      {args:[-1_000_001]},{primary_expected:70},{regression_expected:Number.MAX_SAFE_INTEGER+1},
      {primary_line:0},{primary_line:7},{regression_line:16_385},{source:'UNREQUESTED_SOURCE'}]
      .map(change=>({conflict:{...probe.conflict,...change}})),
    {state:'cancelled'},{no_model:undefined},{blocked_reason:'worker_unavailable'},{patch:'UNREQUESTED_SOURCE'},
    {checks:[{...primary,diagnostic:{kind:'test_error',line:6}},regression]},
    {checks:[primary,{...regression,passed:false}]},
    {checks:[primary,regression,{...primary,stage:'candidate'},{...regression,stage:'candidate'}]},
    {saved_input:{source:'UNREQUESTED_SOURCE'}},
  ]
  const publish=task=>page.evaluate(task=>{window.testData.tasks[0]=task;window.dispatchEvent(new Event('focus'))},task)
  for(const delta of bad){
    await publish({...probe,...delta})
    await page.getByText(/incompatible response/).waitFor()
    assert.equal(await page.locator('.testConflict').count(),0)
    assert.doesNotMatch(await page.locator('body').innerText(),/UNREQUESTED_SOURCE|freightCents\(1, 0, 0\)/)
    await publish(original)
    await page.getByRole('alert').waitFor({state:'hidden'})
  }
  await page.evaluate(()=>{
    const task=window.testData.tasks[0]
    for(let i=1;i<=41;i++)window.testData.tasks.push({...task,id:'other-'+i,title:'Other draft '+i})
    const invoke=window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke=async(name,args)=>{
      const result=await invoke(name,args)
      if(args?.view?.before)result.saved_input={source:'UNREQUESTED_SOURCE'}
      return result
    }
    window.dispatchEvent(new Event('focus'))
  })
  await button(page,'Browse all tasks').waitFor()
  await page.keyboard.press('Control+k')
  await modalButton(page,'Older tasks').click()
  await modalButton(page,'Try again').waitFor()
  assert.equal(await page.getByRole('dialog').getByRole('option').count(),0)
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create'])
  assert.deepEqual(errors,[])
})

test('saved files keep the existing composer until confirmed and never execute a new task',async t=>{
  const {page,errors}=await browserPage(t)
  const probe=await prepareConflictDisplay(page)
  await page.evaluate(task=>{window.testData.tasks[0]=task;window.dispatchEvent(new Event('focus'))},probe)
  const composer=page.locator('.composer textarea')
  const open=button(page,'Review tests in a new draft')
  await open.waitFor()
  await composer.fill('Existing draft')
  await open.click()
  const dialog=page.getByRole('dialog')
  await dialog.locator('.savedCheck').first().waitFor()
  assert.deepEqual(await dialog.locator('mark').allTextContents(),['assert.strictEqual(','assert.equal(freightCents(1,0,0),70)'])
  const apply=modalButton(page,'Use in new draft')
  assert(await apply.isDisabled())
  await capture(page,'saved-files')
  await modalButton(page,'Cancel').click()
  assert.equal(await composer.inputValue(),'Existing draft')
  await open.click()
  const guard=dialog.locator('.savedCheck').nth(1)
  const pick=guard.locator('input[type=file]')
  await pick.setInputFiles(uploadText('wrong.ts','more checks'))
  await dialog.getByRole('alert').waitFor()
  assert.equal(await guard.locator('.savedVersions').count(),0)
  const guardText=dispatchFiles[2].text+'\nassert.equal(freightCents(1,0,0),70)\nassert.equal(minimumCents(),20)'
  await pick.setInputFiles(uploadText('retained.test.ts',guardText))
  await modalButton(page,'Restore saved test').waitFor()
  assert.equal(await guard.locator('pre').textContent(),guardText)
  await modalButton(page,'Saved').click()
  assert.equal(await guard.locator('mark').innerText(),'assert.equal(freightCents(1,0,0),70)')
  await modalButton(page,'Restore saved test').click()
  assert.equal(await guard.locator('.savedVersions').count(),0)
  await pick.setInputFiles(uploadText('retained.test.ts',guardText))
  await modalButton(page,'New version').waitFor()
  await dialog.getByRole('checkbox').check()
  await apply.click()
  const first=await editCommands(page)
  assert.deepEqual(first.map(x=>x.op),['create','snapshot','snapshot'])
  assert.equal(await composer.inputValue(),probe.title)
  await button(page,'No model').waitFor()
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  const commands=await editCommands(page)
  assert.deepEqual(commands.map(x=>x.op),['create','snapshot','snapshot','create'])
  assert.equal(commands[3].no_model,true)
  assert.deepEqual(commands[3].input,{...commands[0].input,regression:{name:dispatchPaths[2],text:guardText}})
  assert.deepEqual(await page.evaluate(()=>window.testData.tasks[1]),probe)
  assert.deepEqual(errors,[])
})

test('saved files in Hebrew at 320 pixels and incorrect scope never disclose the stale reply',async t=>{
  const {page,errors}=await browserPage(t)
  await dispatchDraft(page)
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:680})
  const open=button(page,'שימוש חוזר בקבצים')
  await open.click()
  const dialog=page.getByRole('dialog')
  await dialog.locator('.savedCheck').first().waitFor()
  await fits(page)
  await capture(page,'saved-files-he-320')
  await page.keyboard.press('Escape')
  await page.evaluate(()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke=async(name,args)=>{
      const answer=await invoke(name,args)
      if(args?.message?.op==='snapshot'){
        answer.saved_input.input.test='forbidden preview'
        if(window.bad==='workspace')answer.workspace='another'
        else if(window.bad==='digest')answer.saved_input.digest='b'.repeat(64)
        else if(window.bad==='attempt')answer.saved_input.attempt++
        else if(window.bad==='path')answer.saved_input.input.test_name='tests/unapproved.ts'
        else if(window.bad==='mode')answer.saved_input.no_model=false
        else if(window.bad==='late')return new Promise(resolve=>{window.finishSaved=()=>resolve(answer)})
        else answer.saved_input.input.replacement='unexpected'
      }
      return answer
    }
  })
  for(const bad of ['workspace','digest','attempt','path','mode','replacement']){
    await page.evaluate(bad=>{window.bad=bad},bad)
    await open.click()
    await dialog.getByRole('alert').waitFor()
    assert.doesNotMatch(await dialog.innerText(),/forbidden preview/)
    assert.equal(await dialog.locator('.savedCheck').count(),0)
    await page.keyboard.press('Escape')
  }
  await page.evaluate(()=>{window.bad='late'})
  await open.click()
  await page.waitForFunction(()=>!!window.finishSaved)
  await page.keyboard.press('Escape')
  await page.evaluate(()=>window.finishSaved())
  await page.locator('.composer textarea').fill('משימה חדשה')
  assert.equal(await dialog.count(),0)
  assert.doesNotMatch(await page.locator('body').innerText(),/forbidden preview/)
  assert.deepEqual((await editCommands(page)).filter(x=>x.op!=='snapshot').map(x=>x.op),['create'])
  assert.deepEqual(errors,[])
})

test('pending create protects the submitted draft until success or rejection',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await shippingDraft(page)
  await button(page,'Local model').click()
  await modalButton(page,'No model').click()
  await page.evaluate(()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke
    window.createCount=0
    window.__TAURI_INTERNALS__.invoke=async(name,args)=>{
      if(args?.message?.op==='create'){
        window.createCount++
        const proceed=await new Promise(resolve=>{window.finishCreate=resolve})
        if(!proceed)return {ok:false,error:'fixture_retry'}
      }
      return invoke(name,args)
    }
  })
  const composer=page.locator('.composer textarea')
  const goal=await composer.inputValue()
  for(const count of [1,2]){
    await button(page,'Create task').click()
    await page.waitForFunction(n=>window.createCount===n,count)
    assert.equal(await composer.isEditable(),false)
    for(const name of ['Attached input','Replace','No model','Sandbox','Create task']){
      assert(await button(page,name).isDisabled(),name)
    }
    await composer.focus()
    await page.keyboard.type('unintended edit')
    await page.keyboard.press('Control+o')
    assert.equal(await page.getByRole('dialog').count(),0)
    assert.equal(await composer.inputValue(),goal)
    await page.evaluate(success=>window.finishCreate(success),count===2)
    if(count===1){
      await page.getByText('fixture_retry',{exact:true}).waitFor()
      assert(await composer.isEditable())
      assert.equal(await composer.inputValue(),goal)
      assert.equal(await page.locator('.attachment bdi').innerText(),'shipping.ts')
      assert(await button(page,'No model').isEnabled())
    }
  }
  await button(page,'Review permissions').waitFor()
  assert(await composer.isEditable())
  assert.equal(await composer.inputValue(),'')
  const [created]=await editCommands(page)
  assert.equal(created.goal,goal)
  assert.equal(created.input.target,'shipping.ts')
  assert.equal(created.no_model,true)
  assert.deepEqual(errors,[])
})

test('first Sandbox navigation requires confirmation before replacing a reopened local model draft',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await shippingDraft(page)
  await button(page,'Create task').click()
  await button(page,'Reuse files').click()
  const dialog=page.getByRole('dialog')
  const revised=(await editCommands(page))[0].input.test+'\n// Revised test for the next task\n'
  await dialog.locator('input[type=file]').setInputFiles(uploadText('shipping.test.ts',revised))
  await modalButton(page,'Restore saved test').waitFor()
  await modalButton(page,'Use in new draft').click()
  const draft=page.locator('.composer textarea')
  await draft.fill('My revised shipping request')
  await button(page,'Sandbox').click()
  await dialog.getByText(/unfinished request and attachments/).waitFor()
  await modalButton(page,'Go back').click()
  assert.equal(await draft.inputValue(),'My revised shipping request')
  await button(page,'Interface language').click()
  await button(page,'סביבת ניסוי').click()
  await dialog.getByText(/תחליף את הבקשה/).waitFor()
  await page.setViewportSize({width:320,height:640})
  await fits(page)
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('.attachment bdi').innerText(),'shipping.ts')
  await button(page,'מודל מקומי').waitFor()
  await button(page,'יצירת משימה').click()
  await button(page,'סקירת הרשאות').waitFor()
  const next=(await editCommands(page)).at(-1)
  assert.equal(next.goal,'My revised shipping request')
  assert.equal(next.input.test,revised)
  assert(!('no_model' in next))
  await button(page,'שפת הממשק').click()
  await page.setViewportSize({width:1200,height:840})
  await draft.fill('Text only')
  await button(page,'Sandbox').click()
  await modalButton(page,'Use the invoice example').click()
  assert.equal(await page.locator('.attachment bdi').innerText(),'invoice.ts')
  assert.match(await draft.inputValue(),/invoice/)
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot','create'])
  assert.deepEqual(errors,[])
})

async function interruptSavedReview(page){
  await page.evaluate(()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke
    window.dropPoll=true
    window.__TAURI_INTERNALS__.invoke=(name,args)=>{
      if(window.dropPoll && args?.message?.op==='list')throw 'engine_missing'
      return invoke(name,args)
    }
    window.dispatchEvent(new Event('focus'))
  })
}

test('a transient poll failure preserves revised checks and the pending replacement decision',async t=>{
  const {page,errors}=await browserPage(t)
  await dispatchDraft(page)
  await page.locator('.composer textarea').fill('Existing unfinished work')
  await button(page,'Reuse files').click()
  const dialog=page.getByRole('dialog')
  const guard=dialog.locator('.savedCheck').nth(1)
  const revised=dispatchFiles[2].text+'\nassert.equal(minimumCents(),20)\n'
  await guard.locator('input[type=file]').setInputFiles(uploadText('retained.test.ts',revised))
  await modalButton(page,'Restore saved test').waitFor()
  await dialog.getByRole('checkbox').check()
  await interruptSavedReview(page)
  await dialog.getByText(/Leave this dialog open/).waitFor()
  assert(await modalButton(page,'Use in new draft').isDisabled())
  assert.equal(await dialog.locator('.savedTest').count(),0)
  assert.equal(await page.locator('.composer textarea').inputValue(),'Existing unfinished work')
  await page.evaluate(()=>{window.dropPoll=false;window.dispatchEvent(new Event('focus'))})
  await modalButton(page,'Restore saved test').waitFor()
  assert.equal(await guard.locator('pre').textContent(),revised)
  assert(await dialog.getByRole('checkbox').isChecked())
  await modalButton(page,'Use in new draft').click()
  await button(page,'No model').waitFor()
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  const commands=await editCommands(page)
  assert.deepEqual(commands.map(c=>c.op),['create','snapshot','create'])
  assert.equal(commands.at(-1).input.regression.text,revised)
  assert.equal(commands.at(-1).no_model,true)
  assert.deepEqual(errors,[])
})

test('reconnecting to a different attempt cannot restore the stale saved-file selection',async t=>{
  const {page,errors}=await browserPage(t)
  await dispatchDraft(page)
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:640})
  const dialog=page.getByRole('dialog')
  await button(page,'שימוש חוזר בקבצים').click()
  await dialog.locator('.savedCheck').first().waitFor()
  await interruptSavedReview(page)
  await dialog.getByText(/החיבור למנוע המקומי נותק/).waitFor()
  await fits(page)
  assert(await modalButton(page,'העברה לטיוטה חדשה').isDisabled())
  await page.evaluate(()=>{
    window.testData.tasks[0].attempt++
    window.dropPoll=false
    window.dispatchEvent(new Event('focus'))
  })
  await dialog.getByRole('alert').waitFor()
  assert.equal(await dialog.locator('.savedTest').count(),0)
  assert.equal(await modalButton(page,'העברה לטיוטה חדשה').count(),0)
  assert.deepEqual((await editCommands(page)).map(c=>c.op),['create','snapshot'])
  assert.deepEqual(errors,[])
})

const [postageModule,postageTest]=await Promise.all(['postage.ts','postage.test.ts'].map(name=>
  readFile(new URL('../../../examples/repair/postage/'+name,import.meta.url),'utf8')))

async function preparePostageQuestion(page,{tree=false,testCode=postageTest,noModel=true}={}){
  await page.getByText('Test runtime').waitFor()
  const dialog=page.getByRole('dialog')
  if(tree){
    const files=[
      {name:'src/postage.ts',text:postageModule},
      {name:'tests/postage.test.ts',text:testCode},
      {name:'tests/retained.test.ts',text:"import assert from 'node:assert/strict'\nimport {postage} from '../src/postage.ts'\nassert.equal(postage(0,0),0)\n"},
    ]
    await browseFolder(page,false,files)
    for(const [i,role] of ['source','test','regression'].entries())await roleFor(page,files[i].name).selectOption(role)
    await modalButton(page,'Preview selected files').click()
  }else{
    await button(page,'Attached input').click()
    const files=dialog.locator('input[type=file]')
    await files.nth(0).setInputFiles(uploadText('postage.ts',postageModule))
    await dialog.getByText('postage.ts',{exact:true}).waitFor()
    await files.nth(1).setInputFiles(uploadText('postage.test.ts',testCode))
    await dialog.getByText('postage.test.ts',{exact:true}).waitFor()
  }
  await modalButton(page,'Attach files').click()
  if(noModel){
    await button(page,'Local model').click()
    await modalButton(page,'No model').click()
  }
  await page.locator('.composer textarea').fill('Calculate postage for boxes and letters')
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  return page.evaluate(tree=>{
    const task=window.testData.tasks[0]
    const checks=[{stage:'baseline',test_name:task.test_name,passed:false,cpu_ms:16,diagnostic:{kind:'assertion',line:5}}]
    if(tree)checks.push({stage:'baseline',test_name:task.regression_name,passed:true,cpu_ms:11})
    return {...task,state:'failed',attempt:1,checks,
      question:{function:'postage',args:tree?[0,1]:[1,0],parameters:['boxes','letters'],rank:1,unknowns:2,examples:4,
        primary_line:5,assertion:tree?'same':'assert.equal',callee:'price'},
      events:[{kind:'failed',at:1732169209,detail:'No edit proposed.'}],
      usage:{input:0,output:0,cpu_ms:tree?27:16,elapsed_ms:39,peak_bytes:22000000}}
  },tree)
}

const showQuestion=(page,task)=>page.evaluate(value=>{
  window.testData.tasks[0]=value
  window.dispatchEvent(new Event('focus'))
},task)

test('distinguishing example requests a local alias and appends only the confirmed safe integer to a fresh No model draft',async t=>{
  const {page,errors}=await browserPage(t)
  const testCode='\uFEFF'+postageTest.replaceAll('\n','\r\n')
  const task=await preparePostageQuestion(page,{testCode})
  await showQuestion(page,task)
  const card=page.locator('#pane .exampleQuestion')
  const add=button(card,'Add an example')
  await add.waitFor()
  assert.equal(await card.locator('.conflictTitle').innerText(),'Another example needed')
  assert.equal(await page.locator('.taskHead .badge').innerText(),'Needs an example')
  assert.equal(await page.locator('.wideInspector .review h3').innerText(),'Needs an example')
  assert.match(await page.locator('.recent [aria-current=true] small').innerText(),/Failed/)
  assert.equal(await page.locator('.checkRows strong').innerText(),'Failed')
  assert.equal(await card.locator('code').innerText(),'price(1, 0)')
  assert.match(await card.innerText(),/boxes = 1/)
  assert.match(await card.innerText(),/letters = 0/)
  assert.match(await card.innerText(),/1 \/ 2/)
  assert.doesNotMatch(await page.locator('#pane').innerText(),/No fix was verified|assert\.equal\(|No edit proposed/)
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create'])
  await card.evaluate(e=>e.scrollIntoView({block:'center'}))
  await capture(page,'example-question')
  await page.setViewportSize({width:320,height:680})
  await card.evaluate(e=>e.scrollIntoView({block:'center'}))
  await fits(page)
  await capture(page,'example-question-en-320')
  await add.click()
  const dialog=page.getByRole('dialog')
  const result=dialog.getByRole('textbox',{name:'Expected result'})
  const apply=modalButton(page,'Use in new draft')
  const line=dialog.locator('.examplePreview code')
  const primary=dialog.locator('.savedCheck').first()
  assert.equal(await result.inputValue(),'')
  assert.equal(await line.count(),0)
  assert(await apply.isDisabled())
  for(const invalid of ['-0','+1','01','-01','4.5','1e2',' 10','10 ','0xFF','9007199254740992','-9007199254740992','10); run()']){
    await result.fill(invalid)
    assert(await apply.isDisabled(),invalid)
    assert.equal(await line.count(),0)
    assert.equal(await result.getAttribute('aria-invalid'),'true')
  }
  for(const n of ['0','-7','9007199254740991','-9007199254740991','10']){
    await result.fill(n)
    assert.equal(await line.innerText(),'assert.equal(price(1, 0), '+n+')')
    assert(await apply.isEnabled(),n)
  }
  await result.press('Enter')
  assert.equal(await primary.locator('mark').innerText(),'assert.equal(price(1, 0), 10)')
  assert(await primary.locator('input[type=file]').isDisabled())
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot'])
  await fits(page)
  await capture(page,'example-answer-en-320')
  await page.setViewportSize({width:1440,height:940})
  await capture(page,'example-answer')
  await modalButton(page,'Restore saved test').click()
  assert.equal(await result.inputValue(),'')
  assert(await apply.isDisabled())
  assert(await primary.locator('input[type=file]').isEnabled())
  await result.fill('10')
  await apply.click()
  await page.waitForFunction(()=>!window.editorGuard)
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot'])
  await button(page,'No model').waitFor()
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  const commands=await editCommands(page)
  assert.deepEqual(commands.map(m=>m.op),['create','snapshot','create'])
  assert.deepEqual(commands[2].input,{...commands[0].input,test:testCode+'assert.equal(price(1, 0), 10)\r\n'})
  assert.equal(commands[2].no_model,true)
  assert.deepEqual(await page.evaluate(()=>window.testData.tasks[1]),task)
  assert.deepEqual(errors,[])
})

test('distinguishing example in Hebrew protects unsent answers, existing drafts and the independent regression test',async t=>{
  const {page,errors}=await browserPage(t)
  const testCode=postageTest.trimEnd().replace("import assert from 'node:assert/strict'","import { strictEqual as same } from 'node:assert'")
    .replace('./postage.ts','../src/postage.ts').replaceAll('assert.equal','same')
  const task=await preparePostageQuestion(page,{tree:true,testCode})
  await showQuestion(page,task)
  await button(page,'Add an example').waitFor()
  const composer=page.locator('.composer textarea')
  await composer.fill('שימור הטיוטה שלי')
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:680})
  await tab(page,'ראיות').click()
  const card=page.locator('.evidence .exampleQuestion')
  await card.waitFor()
  assert.equal(await page.locator('.taskHead .badge').innerText(),'דרושה דוגמה')
  assert.equal(await page.locator('.checkRows strong').first().innerText(),'נכשלה')
  await button(page,'פרטי המשימה').click()
  assert.equal(await page.locator('dialog .review h3').innerText(),'דרושה דוגמה')
  await modalButton(page,'סגירה').click()
  assert.equal(await card.locator('code').innerText(),'price(0, 1)')
  assert.equal(await card.locator('code').getAttribute('dir'),'ltr')
  await fits(page)
  await capture(page,'example-question-he-320')
  await button(card,'הוספת דוגמה').click()
  const dialog=page.getByRole('dialog')
  const result=dialog.getByRole('textbox',{name:'תוצאה צפויה'})
  const apply=modalButton(page,'העברה לטיוטה חדשה')
  await result.fill('3')
  await page.waitForFunction(()=>window.editorGuard===true)
  assert.equal(await dialog.locator('.examplePreview code').innerText(),'same(price(0, 1), 3)')
  assert(await apply.isDisabled())
  await fits(page)
  await capture(page,'example-answer-he-320')
  await page.keyboard.press('Escape')
  await modalButton(page,'המשך עריכה').click()
  assert.equal(await result.inputValue(),'3')
  await page.evaluate(()=>window.dispatchEvent(new Event('souldex-close-copy')))
  await modalButton(page,'ויתור על התשובה').click()
  await page.waitForFunction(()=>!window.editorGuard)
  assert.equal(await composer.inputValue(),'שימור הטיוטה שלי')
  await button(card,'הוספת דוגמה').click()
  assert.equal(await result.inputValue(),'')
  await result.fill('3')
  await interruptSavedReview(page)
  await dialog.getByText(/החיבור למנוע המקומי נותק/).waitFor()
  assert(await apply.isDisabled())
  await page.evaluate(()=>{window.dropPoll=false;window.dispatchEvent(new Event('focus'))})
  await result.waitFor()
  assert.equal(await result.inputValue(),'3')
  await dialog.getByRole('checkbox').check()
  await apply.click()
  await button(page,'ללא מודל').waitFor()
  await button(page,'יצירת משימה').click()
  await button(page,'סקירת הרשאות').click()
  assert.match(await dialog.innerText(),/לא יופעל מודל/)
  const commands=await editCommands(page)
  assert.deepEqual(commands.map(m=>m.op),['create','snapshot','snapshot','create'])
  assert.deepEqual(commands.at(-1).input,{...commands[0].input,test:testCode+'\nsame(price(0, 1), 3)\n'})
  assert.equal(commands.at(-1).no_model,true)
  assert.deepEqual(errors,[])
})

test('distinguishing example rejects unsafe or stale questions without reading unauthorized test contents',async t=>{
  const {page,errors}=await browserPage(t)
  const task=await preparePostageQuestion(page)
  const original=await page.evaluate(()=>window.testData.tasks[0])
  for(const delta of [{assertion:'assert.equal); foo('},{callee:'price()'},{primary_line:6},{rank:2},{args:[1.5,0]},{answer:10}]){
    await showQuestion(page,{...task,question:{...task.question,...delta}})
    await page.getByText(/incompatible response/).waitFor()
    assert.equal(await page.locator('.exampleQuestion').count(),0)
    await showQuestion(page,original)
    await page.getByRole('alert').waitFor({state:'hidden'})
  }
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create'])
  await showQuestion(page,task)
  await button(page,'Add an example').click()
  const dialog=page.getByRole('dialog')
  const result=dialog.getByRole('textbox',{name:'Expected result'})
  await result.fill('10')
  await showQuestion(page,{...task,question:{...task.question,args:[0,1]}})
  await dialog.getByRole('alert').waitFor()
  assert.equal(await dialog.locator('.savedTest,.examplePreview').count(),0)
  assert.equal(await modalButton(page,'Use in new draft').count(),0)
  await page.keyboard.press('Escape')
  await modalButton(page,'Discard answer').click()
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot'])
  assert.deepEqual(errors,[])
})

test('distinguishing example enforces the UTF-8 cap and supports a separate revised primary test',async t=>{
  const {page,errors}=await browserPage(t)
  const fitsExactly='assert.equal(price(1, 0), 10)\n'
  const prefix=postageTest+'// בדיקה '
  const testCode=prefix+'x'.repeat(16*1024-Buffer.byteLength(prefix+fitsExactly)-1)+'\n'
  await showQuestion(page,await preparePostageQuestion(page,{testCode}))
  await button(page,'Add an example').click()
  const dialog=page.getByRole('dialog')
  const result=dialog.getByRole('textbox',{name:'Expected result'})
  const apply=modalButton(page,'Use in new draft')
  await result.fill('10')
  assert(await apply.isEnabled())
  await result.fill('100')
  await dialog.getByText(/16 KiB test limit/).waitFor()
  assert(await apply.isDisabled())
  assert.equal(await dialog.locator('.examplePreview').count(),0)
  await modalButton(page,'Clear answer').click()
  const manual=postageTest+'assert.equal(price(0, 1), 3)\n'
  await dialog.locator('input[type=file]').setInputFiles(uploadText('postage.test.ts',manual))
  await modalButton(page,'Restore saved test').waitFor()
  assert(await result.isDisabled())
  assert(await apply.isEnabled())
  await apply.click()
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  const commands=await editCommands(page)
  assert.deepEqual(commands.map(m=>m.op),['create','snapshot','create'])
  assert.equal(commands.at(-1).input.test,manual)
  assert.deepEqual(errors,[])
})

async function showModelCalls(page,calls) {
  await page.evaluate(rows=>{
    const task=window.testData.tasks[0]
    task.attempt=1
    task.model_calls=rows
    task.state='failed'
    task.events=[{kind:'failed',detail:'No verified change was produced.',at:1732169220}]
    task.usage_pending=rows.some(row=>row.finish==='interrupted')?'model':undefined
    const total=key=>rows.reduce((sum,row)=>sum+(row[key]??0),0)
    task.usage={
      input:total('input'),output:total('output'),elapsed_ms:total('elapsed_ms')+255,
      cpu_ms:total('model_cpu_ms')+75,peak_bytes:Math.max(50581504,...rows.map(row=>row.model_peak_bytes??0)),
    }
    window.dispatchEvent(new Event('focus'))
  },calls)
}

test('model calls separate chat timing, process counters and a retry in English and narrow Hebrew',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await page.locator('.fixture button').click()
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  assert.equal(await page.locator('.modelCalls').count(),0)
  await showModelCalls(page,[
    {finish:'length',elapsed_ms:16403,limit:7168,out_limit:1024,input:440,output:1024,
     cold_ms:4028,first_ms:245,prefill_ms:208,decode_ms:11977,wall_ms:12210,
     model_cpu_ms:8764,model_peak_bytes:2**31,runtime_bytes:2**30,accelerator_bytes:2**29},
    {finish:'stop',elapsed_ms:1060,limit:7168,out_limit:1024,input:672,output:45,cold_ms:0,decode_ms:804},
  ])
  const inspector=page.locator('.wideInspector .usage')
  const calls=inspector.getByRole('group',{name:'Model calls'})
  await calls.waitFor()
  const entries=calls.locator('details')
  assert.equal(await entries.count(),2)
  assert.match(await inspector.locator('.readings').innerText(),/1,112 \/ 1,069/)
  const first=entries.first()
  await first.locator('summary').focus()
  await page.keyboard.press('Enter')
  assert.match(await first.innerText(),/Output limit reached/)
  assert.deepEqual(await first.locator('dd').allInnerTexts(),[
    '4.028 s','12.21 s','245 ms','208 ms','11.977 s','440 / 7,168','1,024 / 1,024',
    '8.764 s','2 GiB','1 GiB','512 MiB',
  ])
  assert.match(await first.innerText(),/can overlap/)
  await calls.evaluate(el=>el.scrollIntoView({block:'start'}))
  await capture(page,'model-calls-en')
  const second=entries.last()
  await second.locator('summary').click()
  assert.match(await second.innerText(),/Call 2 · Retry/)
  assert.deepEqual(await second.locator('dd').allInnerTexts(),['0 ms','804 ms','672 / 7,168','45 / 1,024'])
  assert.doesNotMatch(await second.innerText(),/Chat duration|First token|Prompt processing|Local worker processes|Memory allocations/)
  await tab(page,'Evidence').click()
  const journal=page.locator('.evidence .modelCalls')
  await journal.locator('summary').first().click()
  assert.equal(await journal.locator('details').first().innerText(),await first.innerText())
  await fits(page)
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:720})
  await button(page,'פרטי המשימה').click()
  const narrow=page.getByRole('dialog').getByRole('group',{name:'פניות למודל'})
  await narrow.locator('summary').first().click()
  await narrow.evaluate(el=>el.scrollIntoView({block:'start'}))
  assert.match(await narrow.innerText(),/הזמן עד לטוקן הראשון נמדד מתחילת השיחה/)
  assert.match(await narrow.innerText(),/פנייה 2 · ניסיון נוסף/)
  assert.ok(await narrow.evaluate(el=>[el,...el.querySelectorAll('details,summary,dl,dd')].every(n=>n.scrollWidth<=n.clientWidth+1)))
  await fits(page)
  await capture(page,'model-calls-he-320')
  assert.deepEqual(errors,[])
})

test('model calls label preflight refusal and interrupted inference without inventing usage',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await page.locator('.fixture button').click()
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  await showModelCalls(page,[{finish:'refused',elapsed_ms:18,limit:7168,out_limit:1024,required:7500}])
  const calls=page.locator('.wideInspector .modelCalls')
  await calls.locator('summary').click()
  assert.match(await calls.innerText(),/Input too long/)
  assert.match(await calls.innerText(),/No inference ran/)
  assert.deepEqual(await calls.locator('dd').allInnerTexts(),['7,168','1,024','7,500','332'])
  assert.doesNotMatch(await calls.innerText(),/Tokens used|First token|Local worker processes/)
  await calls.evaluate(el=>el.scrollIntoView({block:'center'}))
  await capture(page,'model-calls-refused')
  await showModelCalls(page,[{finish:'interrupted',elapsed_ms:9203,limit:7168,out_limit:1024}])
  await calls.getByText('Interrupted',{exact:true}).waitFor()
  await calls.getByText(/call ended before token/).waitFor()
  assert.equal(await page.locator('.wideInspector .readings dd').nth(3).innerText(),'—')
  assert.deepEqual(await calls.locator('dd').allInnerTexts(),['7,168','1,024'])
  assert.doesNotMatch(await calls.innerText(),/Tokens used|No inference ran|First token|Local worker processes/)
  assert.deepEqual(errors,[])
})

test('model calls reject leaked, unbound or inconsistent measurements',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await page.locator('.fixture button').click()
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  const original=await page.evaluate(()=>window.testData.tasks[0])
  const call={finish:'stop',elapsed_ms:500,limit:7168,out_limit:1024,input:300,output:12}
  const usage={input:300,output:12,cpu_ms:241,elapsed_ms:715,peak_bytes:50581504}
  const task={...original,state:'failed',attempt:1,usage,model_calls:[call]}
  const publish=item=>page.evaluate(row=>{
    window.testData.tasks[0]=row
    window.dispatchEvent(new Event('focus'))
  },item)
  for(const bad of [
    {model_calls:[{...call,prompt:'UNREQUESTED_PROMPT'}]},
    {usage:{...usage,input:301}},{usage:{...usage,output:13}},
    {state:'cancelled'},{attempt:0},{no_model:true},{manual:true},
  ]){
    await publish({...task,...bad})
    await page.getByText(/incompatible response/).waitFor()
    assert.equal(await page.locator('.modelCalls').count(),0)
    assert.doesNotMatch(await page.locator('body').innerText(),/UNREQUESTED_PROMPT/)
    await publish(original)
    await page.getByRole('alert').waitFor({state:'hidden'})
  }
  await publish(task)
  await page.locator('.wideInspector .modelCalls').waitFor()
  await publish({...task,state:'cancelled',model_calls:undefined})
  await page.locator('.wideInspector .modelCalls').waitFor({state:'detached'})
  await tab(page,'Evidence').click()
  assert.equal(await page.locator('.modelCalls').count(),0)
  assert.deepEqual(errors,[])
})

async function showMemorySnapshot(page,bytes,pages,refresh=true){
  await page.evaluate(({bytes,pages,refresh})=>{
    window.testData.runtime.host={arch:'arm64',version:'0.2.15',memory_bytes:bytes,parallelism:10,pressure:'normal',pages}
    if(refresh)window.dispatchEvent(new Event('focus'))
  },{bytes,pages,refresh})
}

test('memory snapshot shows separate rounded gaps on 24 GiB Macs in English and narrow Hebrew',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  const GiB=2**30, pages={free:GiB,file_backed:6.5*GiB-1,wired:3.5*GiB,compressed:5*GiB+1}
  await showMemorySnapshot(page,24*GiB,pages,false)
  await button(page,'Settings').click()
  const dialog=page.getByRole('dialog')
  const snapshot=dialog.locator('.memorySnapshot')
  await snapshot.getByText('Memory snapshot').click()
  assert.deepEqual(await snapshot.locator('.memoryGaps dd').allInnerTexts(),['2,561 MiB','1,537 MiB'])
  assert.match(await snapshot.innerText(),/Do not add the gaps/)
  assert.match(await snapshot.innerText(),/partly reclaimable/)
  await snapshot.evaluate(el=>el.scrollIntoView({block:'center'}))
  await capture(page,'memory-snapshot-en')
  await modalButton(page,'עברית').click()
  await page.setViewportSize({width:320,height:700})
  await snapshot.getByText('תמונת מצב הזיכרון').waitFor()
  await snapshot.evaluate(el=>el.scrollIntoView({block:'center'}))
  assert.ok(await snapshot.evaluate(el=>[el,...el.querySelectorAll('dl,dt,dd')].every(n=>n.scrollWidth<=n.clientWidth+1)))
  await fits(page)
  await capture(page,'memory-snapshot-he-320')
  await showMemorySnapshot(page,24*GiB,{free:2*GiB,file_backed:8*GiB,wired:3*GiB,compressed:4*GiB})
  await snapshot.getByText('0 MiB').first().waitFor()
  assert.deepEqual(await snapshot.locator('.memoryGaps dd').allInnerTexts(),['0 MiB','0 MiB'])
  assert.match(await snapshot.innerText(),/אינו מבטיח/)
  await showMemorySnapshot(page,32*GiB,pages)
  await dialog.getByText('32.0 GiB').waitFor()
  assert.equal(await snapshot.locator('dd').count(),4)
  assert.deepEqual(await editCommands(page),[])
  assert.deepEqual(errors,[])
})

test('memory snapshot rejects invalid byte counts and unexpected fields',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  const bytes=24*2**30, pages={free:0,file_backed:123,compressed:8192,wired:4096}
  for(const delta of [{wired:bytes+1},{free:-1},{compressed:1.5},{file_backed:undefined},{extra:123}]){
    await showMemorySnapshot(page,bytes,{...pages,...delta})
    await page.getByText(/incompatible response/).waitFor()
    await showMemorySnapshot(page,bytes,pages)
    await page.getByRole('alert').waitFor({state:'hidden'})
  }
  assert.deepEqual(errors,[])
})

test('labels example loads a bilingual no-model draft with the original public files and waits for approval',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  const composer=page.locator('.composer textarea')
  const samples=page.locator('.repairExamples')
  const load=button(page,'Load the labels example')
  await load.waitFor()
  assert.equal(await samples.locator('button').count(),6)
  assert.equal(await page.locator('#sampleHeading').textContent(),'Examples without a model')
  assert.equal(await button(samples,'Load the postage example').count(),1)
  assert.match(await samples.innerText(),/Convert time to seconds/)
  assert.match(await samples.innerText(),/Remove duplicates/)
  await capture(page,'labels-choice-en')
  await composer.fill('Keep the existing draft')
  assert.equal(await samples.count(),0)
  await composer.fill('')
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:640})
  const translated=button(page,'טעינת דוגמת התוויות')
  await translated.waitFor()
  assert.match(await samples.innerText(),/הסרת כפילויות/)
  assert.ok(await translated.evaluate(el=>el.getBoundingClientRect().bottom<=document.querySelector('.composer').getBoundingClientRect().top))
  await fits(page)
  await capture(page,'labels-choice-he-320')
  await translated.focus()
  await page.keyboard.press('Enter')
  await button(page,'ללא מודל').waitFor()
  assert.match(await composer.inputValue(),/תוויות ריקות.*רווחים בקצוות.*הכתיב הראשון/)
  await fits(page)
  assert.deepEqual(await editCommands(page),[])
  await button(page,'שפת הממשק').click()
  await page.setViewportSize({width:1586,height:994})
  await composer.fill('')
  assert.equal(await samples.count(),0)
  await button(page,'Attached input').click()
  await modalButton(page,'Remove files').click()
  await load.click()
  await button(page,'No model').waitFor()
  const goal=await composer.inputValue()
  assert.match(goal,/empty labels.*first trimmed spelling/)
  assert.deepEqual(await editCommands(page),[])
  await capture(page,'labels-draft-en')
  await button(page,'Create task').click()
  await button(page,'Review permissions').click()
  const approval=await page.getByRole('dialog').innerText()
  assert.match(approval,/No model will run/)
  assert.doesNotMatch(approval,/local inference|arithmetic or boundary/)
  assert.deepEqual(await editCommands(page),[{
    op:'create',goal,locale:'en',no_model:true,
    input:{
      target:'labels.ts',source:await readFile('../../examples/repair/labels/labels.ts','utf8'),
      test_name:'labels.test.ts',test:await readFile('../../examples/repair/labels/labels.test.ts','utf8'),
    },
  }])
  assert.deepEqual(errors,[])
})

const [labelsModule,labelsSuite]=await Promise.all(['labels.ts','labels.test.ts'].map(name=>
  readFile(new URL('../../../examples/repair/labels/'+name,import.meta.url),'utf8')))
const ambiguousLabels=labelsSuite.split('\n').filter((_,i)=>i<5||i>=8).join('\n')
const nfcCall='uniqueLabels(["é","e\\u0301"])'
const nfcLine='assert.deepEqual('+nfcCall+', ["é"])'

async function prepareListQuestion(page,testCode=ambiguousLabels){
  await page.getByText('Test runtime').waitFor()
  await button(page,'Attached input').click()
  const dialog=page.getByRole('dialog')
  const input=dialog.locator('input[type=file]')
  await input.nth(0).setInputFiles(uploadText('labels.ts',labelsModule))
  await dialog.getByText('labels.ts',{exact:true}).waitFor()
  await input.nth(1).setInputFiles(uploadText('labels.test.ts',testCode))
  await dialog.getByText('labels.test.ts',{exact:true}).waitFor()
  await modalButton(page,'Attach files').click()
  await button(page,'Local model').click()
  await modalButton(page,'No model').click()
  await page.locator('.composer textarea').fill('Remove duplicate labels')
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  return page.evaluate(()=>{
    const task=window.testData.tasks[0]
    return {...task,state:'failed',attempt:1,
      checks:[{stage:'baseline',test_name:task.test_name,passed:false,cpu_ms:9,diagnostic:{kind:'assertion',line:4}}],
      question:{kind:'text_set',function:'uniqueLabels',callee:'uniqueLabels',assertion:'assert.deepEqual',
        examples:4,primary_line:4,probe:'nfc',rules:2},
      events:[{kind:'failed',at:1732169209,detail:'No edit proposed.'}],
      usage:{input:0,output:0,cpu_ms:9,elapsed_ms:65,peak_bytes:17500000}}
  })
}

test('text list clarification asks about Unicode, preserves CRLF and appends only an explicit choice',async t=>{
  const {page,errors}=await browserPage(t)
  const testCode='\uFEFF'+ambiguousLabels.replaceAll('\n','\r\n')
  const task=await prepareListQuestion(page,testCode)
  await showQuestion(page,task)
  const card=page.locator('#pane .exampleQuestion')
  await card.waitFor()
  assert.equal(await card.locator('code').innerText(),nfcCall)
  assert.match(await card.innerText(),/two Unicode forms/)
  assert.match(await card.innerText(),/Matching rules 2/)
  assert.doesNotMatch(await card.innerText(),/calculations|Independent conditions/)
  await card.evaluate(el=>el.scrollIntoView({block:'center'}))
  await capture(page,'text-question-en')
  await button(card,'Add an example').click()
  const dialog=page.getByRole('dialog')
  const apply=modalButton(page,'Use in new draft')
  const radios=dialog.getByRole('radio')
  await radios.last().waitFor()
  assert.equal(await radios.count(),2)
  assert.equal(await dialog.getByRole('textbox').count(),0)
  assert.equal(await dialog.locator('input:checked,.examplePreview').count(),0)
  assert.ok(await apply.isDisabled())
  assert.deepEqual(await dialog.locator('.textAnswers code').allTextContents(),['["é","e\\u0301"]','["é"]'])
  await capture(page,'text-choices-en')
  await radios.first().check()
  await page.waitForFunction(()=>window.editorGuard)
  assert.equal(await dialog.locator('.examplePreview code').innerText(),'assert.deepEqual('+nfcCall+', ["é","e\\u0301"])')
  assert.ok(await dialog.locator('input[type=file]').isDisabled())
  await modalButton(page,'Clear answer').click()
  assert.ok(await apply.isDisabled())
  assert.equal(await dialog.locator('input:checked,.examplePreview').count(),0)
  await dialog.getByRole('radio',{name:'Keep only the first form',exact:true}).check()
  assert.equal(await dialog.locator('.examplePreview code').innerText(),nfcLine)
  assert.equal(await dialog.locator('mark').innerText(),nfcLine)
  await capture(page,'text-answer-en')
  await page.keyboard.press('Escape')
  await modalButton(page,'Keep editing').click()
  assert.ok(await radios.last().isChecked())
  await apply.click()
  await button(page,'No model').waitFor()
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot'])
  await button(page,'Create task').click()
  await button(page,'Review permissions').click()
  assert.match(await dialog.innerText(),/No model will run/)
  const commands=await editCommands(page)
  assert.deepEqual(commands.map(m=>m.op),['create','snapshot','create'])
  assert.equal(commands.at(-1).no_model,true)
  assert.equal(commands[0].input.test,testCode)
  assert.deepEqual(commands.at(-1).input,{...commands[0].input,test:testCode+nfcLine+'\r\n'})
  assert.deepEqual(errors,[])
})

test('text list clarification supports all static probes, a revised primary test and narrow Hebrew',async t=>{
  const {page,errors}=await browserPage(t)
  const task=await prepareListQuestion(page)
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:700})
  const card=page.locator('#pane .exampleQuestion')
  const dialog=page.getByRole('dialog')
  const radios=dialog.getByRole('radio')
  const apply=modalButton(page,'העברה לטיוטה חדשה')
  for(const [probe,assertion,keep,change] of [
    ['trim','same','[" A "]','["A"]'],
    ['empty','assert.strict.deepEqual','[""]','[]'],
    ['case','assert.deepStrictEqual','["A","a"]','["A"]'],
    ['nfc','assert.deepEqual','["é","e\\u0301"]','["é"]'],
  ]){
    const call='uniqueLabels('+keep+')'
    await showQuestion(page,{...task,question:{...task.question,probe,assertion}})
    await card.getByText(call,{exact:true}).waitFor()
    if(probe==='nfc'){
      await card.evaluate(el=>el.scrollIntoView({block:'center'}))
      await capture(page,'text-question-he-320')
    }
    await button(card,'הוספת דוגמה').click()
    await radios.last().waitFor()
    assert.ok(await apply.isDisabled())
    for(const [index,value] of [keep,change].entries()){
      await radios.nth(index).check()
      assert.equal(await dialog.locator('.examplePreview code').textContent(),assertion+'('+call+', '+value+')')
      assert.ok(await apply.isEnabled())
    }
    await fits(page)
    assert.ok(await dialog.locator('.exampleAnswer').evaluate(el=>[el,...el.querySelectorAll('fieldset,label,code')].every(n=>n.scrollWidth<=n.clientWidth+1)))
    if(probe==='nfc'){
      await dialog.evaluate(el=>el.scrollTop=0)
      await capture(page,'text-answer-he-320')
    }
    await modalButton(page,'ניקוי התשובה').click()
    assert.ok(await apply.isDisabled())
    if(probe!=='nfc'){
      await page.keyboard.press('Escape')
      await dialog.waitFor({state:'hidden'})
    }
  }
  await dialog.locator('input[type=file]').setInputFiles(uploadText('labels.test.ts',labelsSuite))
  await modalButton(page,'שחזור הבדיקה השמורה').waitFor()
  assert.ok(await radios.first().isDisabled())
  assert.ok(await apply.isEnabled())
  await apply.click()
  await button(page,'יצירת משימה').click()
  await button(page,'סקירת הרשאות').waitFor()
  const commands=await editCommands(page)
  assert.equal(commands.at(-1).input.test,labelsSuite)
  assert.equal(commands.at(-1).no_model,true)
  assert.deepEqual(errors,[])
})

test('text list clarification rejects untrusted probes and invalidates a changed question',async t=>{
  const {page,errors}=await browserPage(t)
  const task=await prepareListQuestion(page)
  const original=await page.evaluate(()=>window.testData.tasks[0])
  for(const change of [
    {probe:'__proto__'},{kind:'other'},{assertion:'assert.equal'},{assertion:'a.deepEqual()'},
    {assertion:'assert.strict.deepEqual.run'},{assertion:'if'},{assertion:'uniqueLabels.deepEqual'},
    {callee:'bad()'},{function:'return'},{primary_line:5},{examples:2},{examples:129},
    {rules:1},{rules:17},{rules:2.5},{answer:'INJECTED_OUTPUT'},
  ]){
    await showQuestion(page,{...task,question:{...task.question,...change}})
    await page.getByText(/incompatible response/).waitFor()
    assert.equal(await page.locator('.exampleQuestion').count(),0)
    assert.doesNotMatch(await page.locator('body').innerText(),/INJECTED_OUTPUT/)
    await showQuestion(page,original)
    await page.getByRole('alert').waitFor({state:'hidden'})
  }
  await showQuestion(page,task)
  await button(page,'Add an example').click()
  const dialog=page.getByRole('dialog')
  await dialog.getByRole('radio').last().check()
  await showQuestion(page,{...task,question:{...task.question,probe:'case'}})
  await dialog.getByRole('alert').waitFor()
  assert.equal(await dialog.locator('.savedTest,.examplePreview,input[type=radio]').count(),0)
  assert.equal(await modalButton(page,'Use in new draft').count(),0)
  await page.keyboard.press('Escape')
  await modalButton(page,'Discard answer').click()
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot'])
  assert.deepEqual(errors,[])
})

test('saved helper revision validates the selected leaf and stages a fresh approval without touching other files',async t=>{
  const {page,errors}=await browserPage(t)
  await dispatchDraft(page)
  const before=await folderCalls(page)
  const original=(await editCommands(page))[0].input
  await button(page,'Reuse files').click()
  const dialog=page.getByRole('dialog')
  const helper=dialog.locator('.savedHelper')
  const apply=modalButton(page,'Use in new draft')
  await helper.locator('summary').click()
  const pick=dialog.getByLabel('Load revised helper src/policy/base.ts',{exact:true})
  const view=helper.locator('pre')
  assert.equal(await view.textContent(),original.dependencies[0].text)
  for(const file of [
    uploadText('BASE.ts','name mismatch'),uploadText('base.ts',''),uploadText('base.ts','\n \t'),
    uploadText('base.ts','bad\r\nmixed\n'),uploadText('base.ts','bad\0content'),
    uploadText('base.ts',Buffer.from([0xc0,0xaf])),
    uploadText('base.ts','ע'.repeat(24*1024+1)),
    uploadText('base.ts',original.dependencies[0].text),
    uploadText('base.ts','const secret = "DO_NOT_PREVIEW"'),
  ]){
    await pick.setInputFiles(file)
    await dialog.getByRole('alert').waitFor()
    assert.ok(await apply.isDisabled())
    assert.equal(await view.textContent(),original.dependencies[0].text)
    assert.doesNotMatch(await dialog.innerText(),/DO_NOT_PREVIEW/)
    await modalButton(page,'Dismiss message').click()
  }
  const changed='\uFEFFexport const floorCents = 25\r\n'
  await pick.setInputFiles(uploadText('base.ts',changed))
  await modalButton(page,'Restore saved helper').waitFor()
  await page.waitForFunction(()=>window.editorGuard===true)
  assert.equal(await view.textContent(),changed)
  await button(helper,'Saved').click()
  assert.equal(await view.textContent(),original.dependencies[0].text)
  await button(helper,'New version').click()
  assert.equal(await view.textContent(),changed)
  await modalButton(page,'Restore saved helper').click()
  await page.waitForFunction(()=>window.editorGuard===false)
  assert.equal(await view.textContent(),original.dependencies[0].text)
  await pick.setInputFiles(uploadText('base.ts',changed))
  await modalButton(page,'Restore saved helper').waitFor()
  await pick.setInputFiles(uploadText('wrong.ts','wrong'))
  await dialog.getByRole('alert').waitFor()
  assert.ok(await apply.isDisabled())
  assert.equal(await view.textContent(),changed)
  await modalButton(page,'Dismiss message').click()
  await helper.evaluate(el=>el.scrollIntoView({block:'center'}))
  await capture(page,'helper-revision-en')
  await page.evaluate(()=>window.dispatchEvent(new Event('souldex-close-copy')))
  await modalButton(page,'Discard file changes').waitFor()
  await modalButton(page,'Keep editing').click()
  await helper.locator('summary').click()
  assert.equal(await view.textContent(),changed)
  await apply.click()
  await page.waitForFunction(()=>window.editorGuard===false)
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot'])
  await button(page,'No model').waitFor()
  await button(page,'Create task').click()
  await button(page,'Review permissions').click()
  assert.match(await dialog.innerText(),/src\/policy\/base\.ts/)
  assert.match(await dialog.innerText(),/No model will run/)
  const commands=await editCommands(page)
  assert.deepEqual(commands.map(m=>m.op),['create','snapshot','create'])
  assert.equal(commands[2].no_model,true)
  assert.deepEqual(commands[2].input,{...original,dependencies:[{name:dispatchPaths[3],text:changed}]})
  assert.equal(commands[0].input.dependencies[0].text,dispatchFiles[3].text)
  assert.deepEqual(await folderCalls(page),before)
  assert.deepEqual(errors,[])
})

test('saved helper revision refuses ambiguous leaves and discards stale edits in Hebrew at 320px',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  const twin={name:'src/other/BASE.ts',text:'export const minimum = 70\n'}
  const independent={name:'src/other/fees.ts',text:'export const fees = 4\n'}
  await browseFolder(page,false,[...dispatchFiles,twin,independent])
  await selectDispatch(page)
  for(const file of [twin,independent])await roleFor(page,file.name).selectOption('dependency')
  await modalButton(page,'Preview selected files').click()
  await modalButton(page,'Attach files').click()
  const composer=page.locator('.composer textarea')
  await composer.fill('Keep the original load order')
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  await composer.fill('Existing draft')
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:680})
  await button(page,'שימוש חוזר בקבצים').click()
  const dialog=page.getByRole('dialog')
  const helpers=dialog.locator('.savedHelper')
  for(const file of [dispatchFiles[3],twin]){
    const helper=helpers.filter({hasText:file.name})
    await helper.locator('summary').click()
    assert.equal(await helper.locator('pre').textContent(),file.text)
    assert.equal(await helper.locator('input').count(),0)
    await helper.getByText(/קובץ נוסף באותו שם/).waitFor()
  }
  const helper=helpers.filter({hasText:independent.name})
  await helper.locator('summary').click()
  const revised='export const fees = 12\n'
  await dialog.getByLabel('טעינת קובץ עזר מעודכן '+independent.name,{exact:true}).setInputFiles(uploadText('fees.ts',revised))
  await modalButton(page,'שחזור קובץ העזר השמור').waitFor()
  assert.equal(await helper.locator('pre').textContent(),revised)
  await helper.evaluate(el=>el.scrollIntoView({block:'center'}))
  assert.ok(await modalButton(page,'העברה לטיוטה חדשה').isDisabled())
  await fits(page)
  await capture(page,'helper-revision-he-320')
  await page.keyboard.press('Escape')
  await modalButton(page,'ויתור על השינויים בקבצים').waitFor()
  await modalButton(page,'המשך עריכה').click()
  await interruptSavedReview(page)
  await dialog.getByText(/החיבור למנוע המקומי נותק/).waitFor()
  assert.equal(await helpers.count(),0)
  await page.evaluate(()=>{window.dropPoll=false;window.dispatchEvent(new Event('focus'))})
  await helper.locator('summary').click()
  assert.equal(await helper.locator('pre').textContent(),revised)
  await page.evaluate(()=>{window.testData.tasks[0].attempt++;window.dispatchEvent(new Event('focus'))})
  await dialog.getByRole('alert').waitFor()
  assert.equal(await helpers.count(),0)
  assert.equal(await modalButton(page,'העברה לטיוטה חדשה').count(),0)
  await page.waitForFunction(()=>!window.editorGuard)
  assert.equal(await composer.inputValue(),'Existing draft')
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot'])
  assert.deepEqual(errors,[])
})

test('saved helper revision enforces the combined cap even after restoring a larger saved helper',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await shippingDraft(page)
  await button(page,'Attached input').click()
  const dialog=page.getByRole('dialog')
  const big='x'.repeat(48*1024)
  const small='s'.repeat(16*1024)
  await dialog.locator('input[multiple]').setInputFiles([big,big,big,small].map((text,i)=>uploadText('helper'+i+'.ts',text)))
  await dialog.locator('.dependency').nth(3).waitFor()
  await modalButton(page,'Attach files').click()
  await button(page,'Create task').click()
  await button(page,'Reuse files').click()
  const helpers=dialog.locator('.savedHelper')
  const short=helpers.filter({hasText:'helper3.ts'})
  const long=helpers.filter({hasText:'helper0.ts'})
  await short.locator('summary').click()
  const apply=modalButton(page,'Use in new draft')
  const pick=short.locator('input')
  await pick.setInputFiles(uploadText('helper3.ts',small+'x'))
  await dialog.getByRole('alert').getByText(/160 KiB/).or(dialog.getByRole('alert').filter({hasText:'160 KiB'})).first().waitFor()
  assert.ok(await apply.isDisabled())
  await modalButton(page,'Dismiss message').click()
  await long.locator('summary').click()
  await long.locator('input').setInputFiles(uploadText('helper0.ts',small))
  await button(long,'Restore saved helper').waitFor()
  await pick.setInputFiles(uploadText('helper3.ts',big))
  await button(short,'Restore saved helper').waitFor()
  assert.ok(await apply.isEnabled())
  await button(long,'Restore saved helper').click()
  await dialog.getByRole('alert').filter({hasText:'160 KiB'}).waitFor()
  assert.ok(await apply.isDisabled())
  await button(short,'Restore saved helper').click()
  assert.ok(await apply.isEnabled())
  await long.locator('input').setInputFiles(uploadText('helper0.ts','export const rate = 2'))
  await button(long,'Restore saved helper').waitFor()
  await modalButton(page,'Cancel').click()
  await modalButton(page,'Discard file changes').click()
  await page.waitForFunction(()=>!window.editorGuard)
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot'])
  assert.deepEqual(errors,[])
})

test('saved helper disclosure keeps the path and file control in view without moving focus',async t=>{
  const {page,errors}=await browserPage(t)
  await dispatchDraft(page)
  const dialog=page.getByRole('dialog')
  const helper=dialog.locator('.savedHelper')
  const summary=helper.locator('summary')
  const preview=helper.locator('pre')
  const picker=helper.locator('input[type=file]')
  // Reproduce the last visible row immediately above the sticky footer.
  // Pointer clicks use coordinates so Playwright cannot fix the scroll for us.
  const expand=async(keyboard,edge=true)=>{
    await summary.focus()
    const before=await summary.evaluate((row,edge)=>{
      const dialog=row.closest('dialog')
      const top=dialog.querySelector('.shell>header').getBoundingClientRect().bottom
      const end=dialog.querySelector('.shell>footer').getBoundingClientRect().top
      const r=row.getBoundingClientRect()
      dialog.scrollTop+=edge?r.bottom-end+4:r.top-top-15
      const {left,width,top:y,height,bottom}=row.getBoundingClientRect()
      return {offset:dialog.scrollTop,x:left+width/2,y:y+height/2,gap:end-bottom}
    },edge)
    if(edge)assert.ok(before.gap>=2&&before.gap<=6)
    if(keyboard)await page.keyboard.press('Enter')
    else await page.mouse.click(before.x,before.y)
    await page.waitForFunction(()=>{
      const helper=document.querySelector('dialog .savedHelper[open]')
      if(!helper)return false
      const dialog=helper.closest('dialog')
      const top=dialog.querySelector('.shell>header').getBoundingClientRect().bottom
      const end=dialog.querySelector('.shell>footer').getBoundingClientRect().top
      const path=helper.querySelector('summary bdi').getBoundingClientRect()
      const action=helper.querySelector('input[type=file]').getBoundingClientRect()
      return path.top>=top&&path.bottom<=end&&action.top>=top&&action.bottom<=end
    })
    assert.ok(await summary.evaluate(el=>document.activeElement===el))
    const shift=await dialog.evaluate(d=>d.scrollTop)-before.offset
    if(edge)assert.ok(shift>0&&shift<=await helper.evaluate(el=>el.offsetHeight),String(shift))
    else assert.ok(Math.abs(shift)<2,'a visible helper should stay put')
    await fits(page)
  }
  await page.setViewportSize({width:1100,height:650})
  await button(page,'Reuse files').click()
  await expand(false)
  assert.equal(await preview.textContent(),dispatchFiles[3].text)
  await capture(page,'helper-visible-en')
  await page.keyboard.press('Enter')
  await page.setViewportSize({width:1100,height:1350})
  await expand(true,false)
  await page.keyboard.press('Tab')
  assert.ok(await picker.evaluate(el=>document.activeElement===el))
  await modalButton(page,'Cancel').click()

  await page.locator('.composer textarea').fill('Keep this draft')
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:640})
  await button(page,'שימוש חוזר בקבצים').click()
  await expand(true)
  await capture(page,'helper-visible-he-320')
  const revised='export const floorCents = 25\n'+'// another line\n'.repeat(160)+'// end\n'
  await picker.setInputFiles(uploadText('base.ts',revised))
  await modalButton(page,'שחזור קובץ העזר השמור').waitFor()
  await summary.click()
  await expand(true)
  assert.equal(await preview.textContent(),revised)
  assert.ok(await preview.evaluate(el=>el.tabIndex===0&&el.clientHeight<170&&el.scrollHeight>el.clientHeight))
  await capture(page,'helper-tall-he-320')
  await preview.focus()
  await page.keyboard.press('End')
  await page.waitForFunction(()=>{
    const pre=document.querySelector('.savedHelper pre')
    return pre.scrollHeight-pre.scrollTop<=pre.clientHeight+2
  })
  assert.equal(await page.evaluate(()=>window.editorGuard),true)
  await page.keyboard.press('Escape')
  await modalButton(page,'ויתור על השינויים בקבצים').click()
  assert.equal(await page.locator('.composer textarea').inputValue(),'Keep this draft')
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot','snapshot'])
  assert.deepEqual(errors,[])
})

const groupedList=task=>({...task,question:{...task.question,probe:'empty',rules:8,extra:['trim','nfc']}})

test('grouped list clarification protects partial answers and stages three checks once in Hebrew',async t=>{
  const {page,errors}=await browserPage(t)
  const original=ambiguousLabels.replaceAll('\n','\r\n')
  await showQuestion(page,groupedList(await prepareListQuestion(page,original)))
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:700})
  await button(page,'הוספת דוגמאות').click()
  const dialog=page.getByRole('dialog')
  const radios=dialog.getByRole('radio')
  const apply=modalButton(page,'העברה לטיוטה חדשה')
  await radios.nth(5).waitFor()
  assert.equal(await radios.count(),6)
  assert.equal(await dialog.locator('input:checked').count(),0)
  assert.ok(await apply.isDisabled())
  await radios.nth(0).check()
  await page.waitForFunction(()=>window.editorGuard===true)
  await page.keyboard.press('Escape')
  await modalButton(page,'המשך עריכה').click()
  assert.ok(await radios.nth(0).isChecked())
  await radios.nth(3).check()
  assert.ok(await apply.isDisabled())
  await radios.nth(5).check()
  const lines=['assert.deepEqual(uniqueLabels([""]), [""])','assert.deepEqual(uniqueLabels([" A "]), ["A"])',nfcLine]
  const preview=dialog.locator('.examplePreview code')
  assert.deepEqual(await preview.allTextContents(),[lines.join('\n')])
  await radios.nth(1).check()
  lines[0]='assert.deepEqual(uniqueLabels([""]), [])'
  assert.deepEqual(await preview.allTextContents(),[lines.join('\n')])
  assert.deepEqual(await dialog.locator('mark').allTextContents(),[lines.join('\n')])
  assert.ok(await apply.isEnabled())
  await preview.evaluate(el=>el.scrollIntoView({block:'center'}))
  await fits(page)
  await capture(page,'grouped-list-he-320')
  await apply.click()
  await button(page,'ללא מודל').waitFor()
  assert.deepEqual((await editCommands(page)).map(c=>c.op),['create','snapshot'])
  await button(page,'יצירת משימה').click()
  await button(page,'סקירת הרשאות').click()
  const commands=await editCommands(page)
  assert.deepEqual(commands.map(c=>c.op),['create','snapshot','create'])
  assert.equal(commands[0].input.test,original)
  assert.equal(commands[2].no_model,true)
  assert.deepEqual(commands[2].input,{...commands[0].input,test:original+lines.join('\r\n')+'\r\n'})
  assert.deepEqual(errors,[])
})

test('grouped list clarification rejects malformed probe groups and invalidates stale choices',async t=>{
  const {page,errors}=await browserPage(t)
  const task=groupedList(await prepareListQuestion(page))
  const original=await page.evaluate(()=>window.testData.tasks[0])
  const publish=delta=>showQuestion(page,{...task,question:{...task.question,...delta}})
  for(const delta of [{extra:[]},{extra:['trim','trim']},{extra:['empty','trim']},{extra:['trim','other']},
    {extra:['trim','case','nfc','empty']},{rules:4},{extra:['nfc','trim']}]){
    await publish(delta)
    await page.getByText(/incompatible response/).waitFor()
    assert.equal(await button(page,'Add examples').count(),0)
    await showQuestion(page,original)
    await page.getByRole('alert').waitFor({state:'hidden'})
  }
  await publish({})
  await button(page,'Add examples').waitFor()
  assert.equal(await page.locator('.taskHead .badge').innerText(),'Needs examples')
  assert.match(await page.locator('.recent [aria-current=true] small').innerText(),/Failed/)
  assert.match(await page.locator('.wideInspector .review p').innerText(),/independent/)
  await button(page,'Add examples').click()
  const dialog=page.getByRole('dialog')
  await dialog.getByRole('radio').nth(5).check()
  await capture(page,'grouped-list-en')
  await publish({extra:['trim','case']})
  await dialog.getByRole('alert').waitFor()
  assert.equal(await dialog.locator('.savedTest,.examplePreview,input[type=radio]').count(),0)
  assert.equal(await modalButton(page,'Use in new draft').count(),0)
  assert.deepEqual((await editCommands(page)).map(c=>c.op),['create','snapshot'])
  assert.deepEqual(errors,[])
})

async function prepareTariffQuestion(page){
  const [source,original]=await Promise.all(['tariff.ts','tariff.test.ts'].map(name=>
    readFile(new URL('../../../examples/repair/tariff/'+name,import.meta.url),'utf8')))
  await page.getByText('Test runtime').waitFor()
  await button(page,'Attached input').click()
  const dialog=page.getByRole('dialog')
  const files=dialog.locator('input[type=file]')
  await files.nth(0).setInputFiles(uploadText('tariff.ts',source))
  await dialog.getByText('tariff.ts',{exact:true}).waitFor()
  const test='\uFEFF'+original.replaceAll('\n','\r\n')
  await files.nth(1).setInputFiles(uploadText('tariff.test.ts',test))
  await dialog.getByText('tariff.test.ts',{exact:true}).waitFor()
  await modalButton(page,'Attach files').click()
  await button(page,'Local model').click()
  await modalButton(page,'No model').click()
  await page.locator('.composer textarea').fill('Calculate a separate price for boxes, letters and tubes')
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  const draft=await page.evaluate(()=>window.testData.tasks[0])
  const task={...draft,state:'failed',attempt:1,
    checks:[{stage:'baseline',test_name:draft.test_name,passed:false,cpu_ms:9,diagnostic:{kind:'assertion',line:5}}],
    question:{function:'tariff',callee:'quote',parameters:['boxes','letters','tubes'],assertion:'assert.equal',
      rank:1,unknowns:3,examples:4,primary_line:5,args:[1,0,0],more:[[0,1,0]]},
    events:[{kind:'failed',at:1732169209,detail:'No edit proposed.'}],
    usage:{input:0,output:0,cpu_ms:9,elapsed_ms:65,peak_bytes:17500000}}
  return {draft,task,test}
}

test('grouped numeric clarification guards each exact integer and stages one reviewed CRLF copy',async t=>{
  const {page,errors}=await browserPage(t)
  const {task,test}=await prepareTariffQuestion(page)
  await showQuestion(page,task)
  const card=page.locator('#pane .exampleQuestion')
  await card.waitFor()
  assert.deepEqual(await card.locator('code').allTextContents(),['quote(1, 0, 0)','quote(0, 1, 0)'])
  assert.match(await card.innerText(),/Several calculations/)
  assert.equal(await card.locator('.validationTag').count(),0)
  assert.equal(await page.locator('.taskHead .badge').innerText(),'Needs examples')
  await card.evaluate(el=>el.scrollIntoView({block:'center'}))
  await capture(page,'numeric-group-en')
  await button(card,'Add examples').click()
  const dialog=page.getByRole('dialog')
  const field=i=>dialog.getByRole('textbox',{name:'Expected result '+i,exact:true})
  const apply=modalButton(page,'Use in new draft')
  const preview=dialog.locator('.examplePreview code')
  for(const n of [1,2]){
    assert.equal(await field(n).inputValue(),'')
    assert.equal(await field(n).getAttribute('dir'),'ltr')
    assert.equal(await field(n).getAttribute('type'),'text')
  }
  assert.match(await dialog.locator('.numberQuestion').first().innerText(),/boxes = 1/)
  assert.match(await dialog.locator('.numberQuestion').last().innerText(),/letters = 1/)
  assert.ok(await apply.isDisabled())
  await field(2).fill('3')
  await page.waitForFunction(()=>window.editorGuard===true)
  assert.ok(await apply.isDisabled())
  assert.ok(await dialog.locator('input[type=file]').isDisabled())
  await page.keyboard.press('Escape')
  await modalButton(page,'Keep editing').click()
  assert.equal(await field(2).inputValue(),'3')
  for(const invalid of ['-0','+1','01','-01','4.5','1e2',' 10','10 ','0xFF','9007199254740992','-9007199254740992','10); run()']){
    await field(1).fill(invalid)
    assert.equal(await field(1).getAttribute('aria-invalid'),'true')
    assert.equal(await field(2).getAttribute('aria-invalid'),'false')
    assert.equal(await preview.count(),0)
    assert.ok(await apply.isDisabled())
  }
  await field(1).fill('-9007199254740991')
  await field(2).fill('0')
  assert.ok(await apply.isEnabled())
  await field(2).fill('-0')
  assert.equal(await field(2).getAttribute('aria-invalid'),'true')
  assert.ok(await apply.isDisabled())
  await field(1).clear()
  await field(2).clear()
  await page.waitForFunction(()=>window.editorGuard===false)
  await field(1).fill('10')
  await field(2).fill('3')
  const lines=['assert.equal(quote(1, 0, 0), 10)','assert.equal(quote(0, 1, 0), 3)']
  assert.deepEqual(await preview.allTextContents(),[lines.join('\n')])
  assert.deepEqual(await dialog.locator('mark').allTextContents(),[lines.join('\n')])
  await capture(page,'numeric-group-answer-en')
  await apply.click()
  await button(page,'No model').waitFor()
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot'])
  await button(page,'Create task').click()
  await button(page,'Review permissions').click()
  assert.match(await dialog.innerText(),/No model will run/)
  const commands=await editCommands(page)
  assert.deepEqual(commands.map(m=>m.op),['create','snapshot','create'])
  assert.equal(commands[0].input.test,test)
  assert.equal(commands[2].no_model,true)
  assert.deepEqual(commands[2].input,{...commands[0].input,test:test+lines.join('\r\n')+'\r\n'})
  assert.deepEqual(errors,[])
})

test('grouped numeric clarification labels trailing cross-checks and protects partial answers at 320px in Hebrew',async t=>{
  const {page,errors}=await browserPage(t)
  const testCode=postageTest.replace('assert.equal(price(0, 0), 0)','').split('\n').slice(0,5).join('\n')
  const task=await preparePostageQuestion(page,{testCode})
  await showQuestion(page,{...task,question:{...task.question,examples:1,more:[[0,1]],validation:1}})
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:700})
  const card=page.locator('#pane .exampleQuestion')
  await card.waitFor()
  assert.equal(await card.locator('.validationTag').count(),1)
  assert.equal(await card.locator('.exampleCall').last().locator('.validationTag').innerText(),'לאימות בלבד')
  await card.evaluate(el=>el.scrollIntoView({block:'center'}))
  await fits(page)
  await capture(page,'numeric-check-he-320')
  await button(card,'הוספת דוגמאות').click()
  const dialog=page.getByRole('dialog')
  const first=dialog.getByRole('textbox',{name:'תוצאה צפויה 1',exact:true})
  const last=dialog.getByRole('textbox',{name:'תוצאה צפויה 2',exact:true})
  const apply=modalButton(page,'העברה לטיוטה חדשה')
  await first.fill('10')
  assert.equal(await last.inputValue(),'')
  assert.ok(await apply.isDisabled())
  await page.keyboard.press('Escape')
  await modalButton(page,'המשך עריכה').click()
  assert.equal(await first.inputValue(),'10')
  await last.fill('3')
  assert.equal(await dialog.locator('.numberQuestion').last().locator('.validationTag').innerText(),'לאימות בלבד')
  assert.equal(await dialog.locator('mark').innerText(),'assert.equal(price(1, 0), 10)\nassert.equal(price(0, 1), 3)')
  await dialog.evaluate(d=>d.scrollTop=0)
  await fits(page)
  await capture(page,'numeric-check-answer-he-320')
  await apply.click()
  await button(page,'יצירת משימה').click()
  await button(page,'סקירת הרשאות').click()
  assert.match(await dialog.innerText(),/לא יופעל מודל/)
  const commands=await editCommands(page)
  assert.deepEqual(commands.map(m=>m.op),['create','snapshot','create'])
  assert.equal(commands[2].input.test,testCode+'\nassert.equal(price(1, 0), 10)\nassert.equal(price(0, 1), 3)\n')
  assert.deepEqual(errors,[])
})

test('grouped numeric clarification distinguishes a single validation-only request and supports a revised test',async t=>{
  const {page,errors}=await browserPage(t)
  const testCode=postageTest.split('\n').slice(0,3).join('\n')+'\nassert.equal(price(1, 0), 8)\nassert.equal(price(0, 1), 3)\n'
  const task=await preparePostageQuestion(page,{testCode})
  await showQuestion(page,{...task,question:{...task.question,rank:2,examples:2,args:[1,1],validation:1}})
  const card=page.locator('#pane .exampleQuestion')
  await card.waitFor()
  assert.match(await card.innerText(),/Check the calculation/)
  assert.doesNotMatch(await card.innerText(),/Several calculations|Independent conditions/)
  assert.equal(await card.locator('.validationTag').innerText(),'Cross-check only')
  await button(card,'Add an example').click()
  const dialog=page.getByRole('dialog')
  const result=dialog.getByRole('textbox',{name:'Expected result',exact:true})
  assert.equal(await result.inputValue(),'')
  await result.fill('11')
  assert.equal(await dialog.locator('mark').innerText(),'assert.equal(price(1, 1), 11)')
  await modalButton(page,'Clear answer').click()
  const manual=testCode+'assert.equal(price(2, 1), 19)\n'
  await dialog.locator('input[type=file]').setInputFiles(uploadText('postage.test.ts',manual))
  await modalButton(page,'Restore saved test').waitFor()
  assert.ok(await result.isDisabled())
  await modalButton(page,'Use in new draft').click()
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  assert.equal((await editCommands(page)).at(-1).input.test,manual)
  assert.deepEqual(errors,[])
})

test('grouped numeric clarification rejects malformed arguments and invalidates a changed row',async t=>{
  const {page,errors}=await browserPage(t)
  const {draft,task}=await prepareTariffQuestion(page)
  const publish=delta=>showQuestion(page,{...task,question:{...task.question,...delta}})
  for(const delta of [
    {more:[]},{more:[[1,0,0]]},{more:[[0,1,0],[0,1,0]]},{more:[[0,1]]},{more:[[0,1.5,0]]},
    {more:[[0,-1000001,0]]},{more:[[0,1,'2']]},{more:[[0,1,0],[0,0,1],[1,1,1],[3,1,1]]},
    {validation:0},{validation:1},{validation:3},{rank:3},{answers:[10,3]},
    {more:[[2,0,0]]},{args:[0,0,0]},{assertion:'eval'},{callee:'return'},{function:'export'},
    {parameters:['a','b','await']},{args:[1,0,0],unknowns:4,more:[[2,0,0],[3,0,0]]},
  ]){
    await publish(delta)
    await page.getByText(/incompatible response/).waitFor()
    assert.equal(await button(page,'Add examples').count(),0)
    await showQuestion(page,draft)
    await page.getByRole('alert').waitFor({state:'hidden'})
  }
  await publish({})
  await button(page,'Add examples').click()
  const dialog=page.getByRole('dialog')
  await dialog.getByRole('textbox',{name:'Expected result 2',exact:true}).fill('3')
  await publish({more:[[0,0,1]]})
  await dialog.getByRole('alert').waitFor()
  assert.equal(await dialog.locator('.savedTest,.examplePreview,.numberQuestion').count(),0)
  assert.equal(await modalButton(page,'Use in new draft').count(),0)
  await page.keyboard.press('Escape')
  await modalButton(page,'Discard answers').click()
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot'])
  assert.deepEqual(errors,[])
})

test('postage sample is a local copy with a clean composer and no automatic approval',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  const load=button(page,'Load the postage example')
  const composer=page.locator('.composer textarea')
  await load.waitFor()
  await capture(page,'tariff-menu-en')
  await composer.fill('Existing draft')
  assert.equal(await load.count(),0)
  await composer.fill('')
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:640})
  const translated=button(page,'טעינת דוגמת התעריפים')
  await translated.waitFor()
  await translated.focus()
  await fits(page)
  await capture(page,'tariff-menu-he-320')
  await page.keyboard.press('Enter')
  await button(page,'ללא מודל').waitFor()
  const goal=await composer.inputValue()
  assert.match(goal,/לחבילות, למכתבים ולגלילים/)
  assert.deepEqual(await editCommands(page),[])
  await button(page,'יצירת משימה').click()
  await button(page,'סקירת הרשאות').click()
  const dialog=page.getByRole('dialog')
  await dialog.getByText('tariff.test.ts',{exact:true}).first().waitFor()
  const [source,test]=await Promise.all(['tariff.ts','tariff.test.ts'].map(name=>
    readFile(new URL('../../../examples/repair/tariff/'+name,import.meta.url),'utf8')))
  assert.deepEqual(await editCommands(page),[{
    op:'create',goal,locale:'he',no_model:true,
    input:{target:'tariff.ts',source,test_name:'tariff.test.ts',test}
  }])
  await fits(page)
  assert.deepEqual(errors,[])
})

const interruptedTrace={phase:'load',before:'normal',guard:'warning',after:'normal',samples:322}
const interruptedCall={finish:'interrupted',elapsed_ms:12905,limit:7168,out_limit:1024,trace:interruptedTrace}

test('interrupted model trace distinguishes the guard stop from follow-up readings and incomplete counters',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await page.locator('.fixture button').click()
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  const first={finish:'length',elapsed_ms:6480,limit:7168,out_limit:1024,input:370,output:1024,model_cpu_ms:4060,model_peak_bytes:2**30}
  const publish=delta=>page.evaluate(([previous,current])=>{
    const pressure=['warning','critical'].includes(current.trace.guard)
    if(current.trace.phase==='preflight')current.elapsed_ms=0
    Object.assign(window.testData.tasks[0],{
      state:'blocked',attempt:1,blocked_reason:pressure?'memory_pressure':'worker_unavailable',
      model_calls:[previous,current],usage_pending:'model',
      events:[{kind:'blocked',detail:'The local worker was interrupted.',at:1732169220}],
      usage:{input:previous.input,output:previous.output,cpu_ms:previous.model_cpu_ms+75,
        elapsed_ms:previous.elapsed_ms+current.elapsed_ms+255,peak_bytes:previous.model_peak_bytes},
    })
    window.dispatchEvent(new Event('focus'))
  },[first,{...interruptedCall,trace:{...interruptedTrace,...delta}}])
  await publish({})
  const calls=page.locator('.wideInspector .modelCalls')
  await calls.locator('summary').last().click()
  const trace=calls.getByRole('group',{name:'Memory pressure readings'})
  assert.equal(await calls.locator('details').first().locator('.callTrace').count(),0)
  assert.deepEqual(await trace.locator('dt').allTextContents(),
    ['Last reported phase','Initial reading','Guard stop','Follow-up','Guard checks'])
  assert.deepEqual(await trace.locator('dd').allTextContents(),['Loading model','Normal','Warning','Normal','322'])
  assert.match(await trace.innerText(),/after the worker exited/)
  const reason=page.locator('.blockReason')
  assert.match(await reason.innerText(),/Memory pressure warning stopped the run/)
  assert.match(await reason.innerText(),/Loading model/)
  assert.doesNotMatch(await reason.innerText(),/could not report/)
  assert.match(await page.locator('.wideInspector .readings').innerText(),/≥ 1,394/)
  await calls.evaluate(el=>el.scrollIntoView({block:'start'}))
  await capture(page,'interruption-warning-en')
  await publish({phase:'release'})
  await trace.getByText('Shutting down runtime',{exact:true}).waitFor()
  assert.deepEqual(await trace.locator('dd').allTextContents(),['Shutting down runtime','Normal','Warning','Normal','322'])
  await capture(page,'interruption-release-en')
  await tab(page,'Evidence').click()
  const events=page.locator('.evidence .modelCalls')
  await events.locator('summary').last().click()
  assert.deepEqual(await events.locator('.callTrace dd').allTextContents(),await trace.locator('dd').allTextContents())
  await publish({phase:'done',guard:'none',after:'critical',samples:10000})
  await trace.getByText('None recorded').waitFor()
  assert.deepEqual(await trace.locator('dd').allTextContents(),['Adapter returned','Normal','None recorded','Critical','10,000'])
  assert.equal(await trace.locator('.guardStop').count(),0)
  await publish({phase:'unavailable',guard:'unexpected',after:'missing'})
  await trace.getByText('Unrecognized value').waitFor()
  assert.doesNotMatch(await trace.innerText(),/Warning|Critical|shortage/)
  await publish({phase:'preflight',before:'missing',guard:'missing',after:'normal',samples:1})
  await trace.getByText('Before worker start').waitFor()
  assert.deepEqual(await trace.locator('dd').allTextContents(),['Before worker start','Counter unreadable','Counter unreadable','Normal','1'])
  assert.doesNotMatch(await trace.innerText(),/worker exited|Warning|Critical/)
  await tab(page,'Execution').click()
  assert.match(await reason.innerText(),/could not report memory pressure/)
  assert.doesNotMatch(await reason.innerText(),/warning|critical/i)
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:700})
  await button(page,'פרטי המשימה').click()
  const narrow=page.getByRole('dialog').locator('.modelCalls')
  await narrow.locator('summary').last().focus()
  await page.keyboard.press('Enter')
  const narrowTrace=narrow.getByRole('group',{name:'מדידות לחץ זיכרון'})
  await narrowTrace.waitFor()
  assert.equal(await narrowTrace.locator('.guardStop').innerText(),'קריאת המונה נכשלה')
  assert.doesNotMatch(await narrowTrace.innerText(),/אזהרה|קריטי|מחסור/)
  await narrow.evaluate(el=>el.scrollIntoView({block:'start'}))
  await fits(page)
  assert.ok(await narrowTrace.evaluate(el=>[el,...el.querySelectorAll('dl,dt,dd')].every(n=>n.scrollWidth<=n.clientWidth+1)))
  await capture(page,'interruption-missing-he-320')
  await publish({phase:'release'})
  await narrowTrace.getByText('סגירת סביבת הריצה',{exact:true}).waitFor()
  assert.equal(await narrowTrace.locator('.guardStop').innerText(),'אזהרה')
  assert.ok(await narrowTrace.evaluate(el=>[...el.querySelectorAll('dt,dd,p')].every(n=>
    parseFloat(getComputedStyle(n).fontSize)>=14&&n.scrollWidth<=n.clientWidth+1)))
  await fits(page)
  await capture(page,'interruption-release-he-320')
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create'])
  assert.deepEqual(errors,[])
})

test('interrupted model trace rejects malformed or unrelated readings and clears on retry or cancellation',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await page.locator('.fixture button').click()
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  const original=await page.evaluate(()=>window.testData.tasks[0])
  const task={...original,attempt:1,state:'blocked',usage_pending:'model',model_calls:[interruptedCall]}
  const publish=row=>page.evaluate(item=>{
    window.testData.tasks[0]=item
    window.dispatchEvent(new Event('focus'))
  },row)
  const completed={...interruptedCall,finish:'stop',input:440,output:77}
  for(const delta of [
    ...[null,[],{phase:'secret_phase'},{before:'warning'},{after:'low'},{guard:'normal'},
      {guard:'unknown'},{after:undefined},{samples:0},{samples:1.25},{samples:10001},{prompt:'PRIVATE_TRACE'},
      {phase:'preflight',guard:'none',samples:2},{phase:'preflight',before:'critical',samples:1},
      {phase:'preflight',before:'missing',guard:'none',samples:1},
    ].map(patch=>({model_calls:[{...interruptedCall,trace:!patch||Array.isArray(patch)?patch:{...interruptedTrace,...patch}}]})),
    {blocked_reason:'worker_unavailable'},
    {usage_pending:'guest'},{usage_pending:undefined},{state:'cancelled'},
    {model_calls:[completed],usage:{...task.usage,input:440,output:77}},
    {model_calls:[{...interruptedCall,finish:'refused',required:7600}]},
  ]){
    await publish({...task,...delta})
    await page.getByText(/incompatible response/).waitFor()
    assert.equal(await page.locator('.callTrace').count(),0)
    assert.doesNotMatch(await page.locator('body').innerText(),/PRIVATE_TRACE|secret_phase/)
    await publish(original)
    await page.getByRole('alert').waitFor({state:'hidden'})
  }
  const calls=page.locator('.wideInspector .modelCalls')
  await publish(task)
  await calls.locator('summary').click()
  await calls.locator('.guardStop').waitFor()
  const {trace,...legacy}=interruptedCall
  await publish({...task,attempt:2,model_calls:[legacy]})
  await calls.locator('.callTrace').waitFor({state:'detached'})
  assert.equal(await calls.locator('details[open]').count(),0)
  await calls.locator('summary').click()
  await calls.getByText(/call ended before token/).waitFor()
  await publish({...task,attempt:2})
  await calls.locator('.guardStop').waitFor()
  await publish({...task,attempt:2,state:'cancelled',model_calls:undefined})
  await calls.waitFor({state:'detached'})
  await tab(page,'Evidence').click()
  assert.equal(await page.locator('.modelCalls').count(),0)
  assert.deepEqual(errors,[])
})

const approvalGiB=2**30
const approvalGaps={free:approvalGiB,file_backed:6.5*approvalGiB-1,wired:3.5*approvalGiB,compressed:5*approvalGiB+1}
async function approvalHost(page,pressure,pages,capacity=24){
  await page.evaluate(({pressure,pages,capacity})=>{
    window.testData.runtime.host={arch:'arm64',version:'0.2.21',parallelism:10,memory_bytes:capacity*2**30,pressure,pages}
    window.dispatchEvent(new Event('focus'))
  },{pressure,pages,capacity})
}

test('memory advisory uses the current approval snapshot without changing approve, resume or export',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await page.locator('.fixture button').click()
  await button(page,'Create task').click()
  await button(page,'Review permissions').click()
  const dialog=page.getByRole('dialog')
  const notice=dialog.locator('.memoryAdvisory')
  const run=modalButton(page,'Approve and run')
  assert.equal(await notice.count(),0)
  assert.equal(await modalButton(page,'Create draft without a model').count(),0)
  await approvalHost(page,'normal',approvalGaps)
  await notice.waitFor()
  assert.deepEqual(await notice.locator('dd').allInnerTexts(),['2,561 MiB','1,537 MiB'])
  assert.match(await notice.innerText(),/Do not add them/)
  assert.equal(await run.isEnabled(),true)
  await capture(page,'approval-memory-en')
  const exact={free:2*approvalGiB,file_backed:8*approvalGiB,wired:3*approvalGiB,compressed:4*approvalGiB}
  await approvalHost(page,'normal',exact)
  await notice.waitFor({state:'detached'})
  await approvalHost(page,'normal',{...exact,wired:exact.wired+1})
  await notice.getByText('1 MiB').waitFor()
  assert.deepEqual(await notice.locator('dd').allInnerTexts(),['1 MiB'])
  assert.match(await notice.innerText(),/Wired \+ compressor/)
  assert.doesNotMatch(await notice.innerText(),/overlap/)
  await approvalHost(page,'normal',approvalGaps,32)
  await notice.waitFor({state:'detached'})
  await approvalHost(page,'elevated',approvalGaps,32)
  await notice.getByText('Memory pressure is elevated').waitFor()
  assert.equal(await notice.locator('dd').count(),0)
  await approvalHost(page,'unknown')
  await notice.getByText('Memory pressure reading unavailable').waitFor()
  assert.doesNotMatch(await notice.innerText(),/MiB|elevated|shortage/)
  assert.deepEqual((await editCommands(page)).map(c=>c.op),['create'])
  await run.click()
  await button(page,'Pause').click()
  await button(page,'Resume').click()
  await notice.getByText('Memory pressure reading unavailable').waitFor()
  await modalButton(page,'Approve and resume').click()
  await button(page,'Review changes').click()
  await button(page,'Export patch').click()
  await modalButton(page,'Export patch').waitFor()
  assert.equal(await notice.count(),0)
  assert.deepEqual((await editCommands(page)).map(c=>c.op),['create','run','pause','resume'])
  assert.deepEqual(errors,[])
})

test('memory advisory keeps both Hebrew approval controls visible at 320px with real file roles',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await approvalHost(page,'elevated',approvalGaps)
  await makeEditorDraft(page,'export function adjust(n:number){ return n - 2 }\n')
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:700})
  await button(page,'סקירת הרשאות').click()
  const dialog=page.getByRole('dialog')
  const notice=dialog.locator('.memoryAdvisory')
  await notice.getByText('לחץ הזיכרון גבוה').waitFor()
  assert.match(await notice.innerText(),/אין לחבר/)
  assert.deepEqual(await notice.locator('dd').allInnerTexts(),['2,561 MiB','1,537 MiB'])
  assert.ok(await modalButton(page,'אישור והרצה').isEnabled())
  const controls=dialog.locator('footer button')
  const reachable=()=>controls.evaluateAll(buttons=>buttons.length===2&&buttons.every(b=>{
    const rect=b.getBoundingClientRect()
    return b.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2))
  }))
  assert.ok(await reachable())
  assert.ok(await notice.evaluate(node=>[node,...node.querySelectorAll('dt,dd,p')].every(n=>n.scrollWidth<=n.clientWidth+1)))
  await fits(page)
  await capture(page,'approval-memory-he-320')
  await dialog.evaluate(node=>node.scrollTop=node.scrollHeight)
  assert.ok(await reachable())
  for(const name of ['rates.ts','rates.test.ts','policy.ts'])assert.ok((await dialog.innerText()).includes(name))
  assert.deepEqual((await editCommands(page)).map(c=>c.op),['create'])
  assert.deepEqual(errors,[])
})

test('memory advisory stays absent from No model and manual verification approvals',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await approvalHost(page,'elevated',approvalGaps)
  await button(page,'Local model').click()
  await modalButton(page,'No model').click()
  const source='export function adjust(n:number){ return n - 2 }\n'
  await makeEditorDraft(page,source)
  await button(page,'Review permissions').click()
  const dialog=page.getByRole('dialog')
  await modalButton(page,'Approve and run').waitFor()
  assert.equal(await dialog.locator('.memoryAdvisory').count(),0)
  assert.equal(await modalButton(page,'Create draft without a model').count(),0)
  await page.keyboard.press('Escape')
  await button(page,'Edit a copy').click()
  await dialog.getByRole('textbox',{name:'Source copy'}).fill(source.replace('n - 2','n + 2'))
  await modalButton(page,'Create verification task').click()
  await button(page,'Original task').waitFor()
  await button(page,'Review permissions').click()
  await modalButton(page,'Approve verification').waitFor()
  assert.equal(await dialog.locator('.memoryAdvisory').count(),0)
  assert.equal(await modalButton(page,'Create draft without a model').count(),0)
  assert.deepEqual((await editCommands(page)).map(c=>c.op),['create','source','branch'])
  assert.deepEqual(errors,[])
})

test('initials sample preserves drafts and loads the public no-model files from a responsive six-choice menu',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  const composer=page.locator('.composer textarea')
  const menu=page.getByRole('group',{name:'Examples without a model'})
  const load=button(page,'Load the initials example')
  await load.waitFor()
  for(const width of [1586,1180,1024]){
    await page.setViewportSize({width,height:940})
    const [time,labels,tariff,initials,bounds,filenames]=await menu.locator('button').evaluateAll(bs=>bs.map(b=>{
      const {x,y,right}=b.getBoundingClientRect()
      return {x,y,right}
    }))
    assert.ok(time.x<labels.x&&time.y===labels.y)
    const wide=await menu.evaluate(el=>el.clientWidth>=680)
    if(wide){
      assert.ok(labels.x<tariff.x&&time.y===tariff.y&&initials.y>time.y)
      assert.ok(time.x===initials.x&&labels.x===bounds.x&&tariff.x===filenames.x)
      assert.ok(bounds.y===initials.y&&filenames.y===bounds.y)
    }else{
      assert.ok(time.x===tariff.x&&labels.x===initials.x&&tariff.y===initials.y&&time.y<tariff.y)
      assert.ok(bounds.y>initials.y&&bounds.x===time.x&&filenames.y===bounds.y&&filenames.right===initials.right)
    }
    await fits(page)
    if(width===1586)await capture(page,'initials-menu-en')
  }
  await composer.fill('Keep the current draft')
  assert.equal(await load.count(),0)
  await composer.fill('')
  await page.setViewportSize({width:320,height:640})
  for(const he of [false,true]){
    if(he)await button(page,'Interface language').click()
    const group=page.getByRole('group',{name:he?'דוגמאות ללא מודל':'Examples without a model'})
    await group.waitFor()
    assert.ok(await group.locator('button').evaluateAll(bs=>bs.length===6&&bs.every(b=>{
      const r=b.getBoundingClientRect()
      return r.top>=document.querySelector('#pane').getBoundingClientRect().top&&
        r.bottom<=document.querySelector('.composer').getBoundingClientRect().top&&r.height>=44
    })))
    await fits(page)
    await capture(page,he?'initials-menu-he-320':'initials-menu-en-320')
  }
  await button(page,'טעינת דוגמת ראשי התיבות').focus()
  await page.keyboard.press('Enter')
  await button(page,'ללא מודל').waitFor()
  assert.match(await composer.inputValue(),/ראשי תיבות.*התו הראשון.*אות גדולה.*בלי מפרידים/)
  assert.equal(await page.locator('.attachment bdi').innerText(),'initials.ts')
  await fits(page)
  await composer.fill('')
  assert.equal(await page.locator('.repairExamples').count(),0)
  await button(page,'שפת הממשק').click()
  await page.setViewportSize({width:1586,height:940})
  await button(page,'Attached input').click()
  await modalButton(page,'Remove files').click()
  await load.click()
  await button(page,'No model').waitFor()
  const goal='Return the uppercase first character of each nonempty whitespace-separated word, in order, joined without separators.'
  assert.equal(await composer.inputValue(),goal)
  assert.match(await page.locator('.timeline').innerText(),/word formatting/)
  assert.deepEqual(await editCommands(page),[])
  await capture(page,'initials-draft-en')
  await button(page,'Create task').click()
  await button(page,'Review permissions').click()
  const modal=page.getByRole('dialog')
  assert.match(await modal.innerText(),/No model will run/)
  assert.equal(await modal.locator('.memoryAdvisory').count(),0)
  const [source,test]=await Promise.all(['initials.ts','initials.test.ts'].map(name=>
    readFile(new URL('../../../examples/repair/initials/'+name,import.meta.url),'utf8')))
  assert.deepEqual(await editCommands(page),[{
    op:'create',goal,locale:'en',no_model:true,
    input:{target:'initials.ts',source,test_name:'initials.test.ts',test}
  }])
  assert.deepEqual(errors,[])
})

async function prepareWordQuestion(page){
  const [source,suite]=await Promise.all(['initials.ts','choice.test.ts'].map(name=>
    readFile(new URL('../../../examples/repair/initials/'+name,import.meta.url),'utf8')))
  const text=suite.trimEnd().replaceAll('\n','\r\n')
  await page.getByText('Test runtime').waitFor()
  await button(page,'Attached input').click()
  const dialog=page.getByRole('dialog')
  const input=dialog.locator('input[type=file]')
  for(const [i,name,data] of [[0,'initials.ts',source],[1,'choice.test.ts',text]]){
    await input.nth(i).setInputFiles(uploadText(name,data))
    await dialog.getByText(name,{exact:true}).waitFor()
  }
  await modalButton(page,'Attach files').click()
  await button(page,'Local model').click()
  await modalButton(page,'No model').click()
  await page.locator('.composer textarea').fill('Join the first letter of each word.')
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  const original=await page.evaluate(()=>window.testData.tasks[0])
  const task={...original,state:'failed',attempt:1,
    checks:[{stage:'baseline',test_name:original.test_name,passed:false,cpu_ms:9,diagnostic:{kind:'assertion',line:4}}],
    question:{kind:'words',function:'initials',callee:'shorten',assertion:'check',
      rules:3,examples:4,primary_line:4,probe:'blue ROAD'},
    events:[{kind:'failed',at:1732169209,detail:'No edit proposed.'}],
    usage:{input:0,output:0,cpu_ms:9,elapsed_ms:65,peak_bytes:17500000}}
  return {task,original,text}
}

test('word clarification preserves reviewed whitespace, rejects executable input and requires a fresh approval',async t=>{
  const {page,errors}=await browserPage(t)
  const {task,text}=await prepareWordQuestion(page)
  await showQuestion(page,task)
  const card=page.locator('#pane .exampleQuestion')
  await card.waitFor()
  assert.equal(await card.locator('code').innerText(),'shorten("blue ROAD")')
  assert.match(await card.innerText(),/Matching rules 3/)
  assert.doesNotMatch(await card.innerText(),/calculations|bR|BR|br\b/)
  await button(card,'Add an example').click()
  const modal=page.getByRole('dialog')
  const apply=modalButton(page,'Use in new draft')
  const answer=modal.getByRole('textbox',{name:'Expected result'})
  await answer.waitFor()
  assert.equal(await answer.inputValue(),'')
  assert.ok(await apply.isDisabled())
  assert.equal(await modal.locator('.examplePreview, [role=option], input[type=radio]').count(),0)
  for(const value of ['   ','BR")','B;log()', 'a'.repeat(25),'A\u202eB']){
    await answer.fill(value)
    await modal.locator('#answerHint[role=alert]').waitFor()
    assert.equal(await modal.locator('.examplePreview').count(),0)
    assert.ok(await apply.isDisabled())
  }
  await answer.fill(' B-R ')
  await page.waitForFunction(()=>window.editorGuard)
  const preview=modal.locator('.examplePreview code')
  assert.equal(await preview.textContent(),'check(shorten("blue ROAD"), " B-R ")')
  await modalButton(page,'Clear answer').click()
  assert.ok(await apply.isDisabled())
  await answer.fill('BR')
  const line='check(shorten("blue ROAD"), "BR")'
  assert.equal(await preview.textContent(),line)
  assert.equal(await modal.locator('mark').textContent(),line)
  await capture(page,'word-answer-en')
  await page.keyboard.press('Escape')
  await modalButton(page,'Keep editing').click()
  assert.equal(await answer.inputValue(),'BR')
  await apply.click()
  await button(page,'No model').waitFor()
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot'])
  await button(page,'Create task').click()
  await button(page,'Review permissions').click()
  const commands=await editCommands(page)
  assert.deepEqual(commands.map(m=>m.op),['create','snapshot','create'])
  assert.equal(commands[0].input.test,text)
  assert.deepEqual(commands[2].input,{...commands[0].input,test:text+'\r\n'+line+'\r\n'})
  assert.ok(commands[2].no_model)
  assert.match(await modal.innerText(),/No model will run/)
  assert.deepEqual(errors,[])
})

test('word clarification rejects shifted bindings and protects a Hebrew draft at 320px',async t=>{
  const {page,errors}=await browserPage(t)
  const {task,original}=await prepareWordQuestion(page)
  for(const change of [{probe:'OTHER'},{assertion:'check.deepEqual'},{callee:'eval'},
    {rules:1},{rules:10},{examples:64},{answer:'LEAKED_RESULT'},{primary_line:5}]){
    await showQuestion(page,{...task,question:{...task.question,...change}})
    await page.getByText(/incompatible response/).waitFor()
    assert.doesNotMatch(await page.locator('body').innerText(),/LEAKED_RESULT/)
    await showQuestion(page,original)
    await page.getByRole('alert').waitFor({state:'hidden'})
  }
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create'])
  await showQuestion(page,task)
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:700})
  const card=page.locator('#pane .exampleQuestion')
  await button(card,'הוספת דוגמה').click()
  const modal=page.getByRole('dialog')
  const answer=modal.getByRole('textbox',{name:'תוצאה צפויה'})
  await answer.fill('bR')
  await modal.locator('.examplePreview').waitFor()
  assert.equal(await modal.locator('.examplePreview code').textContent(),'check(shorten("blue ROAD"), "bR")')
  await fits(page)
  await modal.evaluate(el=>el.scrollTop=0)
  await capture(page,'word-answer-he-320')
  await showQuestion(page,{...task,question:{...task.question,rules:2}})
  await modalButton(page,'העברה לטיוטה חדשה').waitFor({state:'detached'})
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot'])
  assert.deepEqual(errors,[])
})

test('staged patch wraps long code in English and Hebrew without editing the diff',async t=>{
  const {page,errors}=await browserPage(t)
  await button(page,'Load the initials example').click()
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  const patch=[
    '--- a/initials.ts','+++ b/initials.ts','@@ -1,3 +1,3 @@',
    ' export function initials(name: string): string {',
    '-  return name.charAt(0).toUpperCase()',
    String.raw`+  return (name.match(/\S+/gu) ?? []).map(word => ([...word].at(0) ?? '').toUpperCase()).join("")`,
    ' }',' '+ 'a'.repeat(200),'',
  ].join('\n')
  await page.evaluate(patch=>{
    Object.assign(window.testData.tasks[0],{state:'review',attempt:1,artifact:'a'.repeat(64),patch})
    window.dispatchEvent(new Event('focus'))
  },patch)
  const diff=page.locator('#pane .diff pre')
  await diff.waitFor()
  for(const [width,he] of [[1350,false],[1350,true],[320,true]]){
    if(he&&width===1350)await button(page,'Interface language').click()
    await page.setViewportSize({width,height:width===320?700:880})
    assert.equal(await diff.textContent(),patch)
    assert.ok(await diff.evaluate(el=>[el,...el.children].every(n=>n.clientWidth+1>=n.scrollWidth)))
    assert.ok(await diff.locator('.add').evaluate(n=>{
      const s=getComputedStyle(n)
      return s.direction==='ltr'&&s.unicodeBidi==='isolate'&&s.textAlign==='left'&&
        n.getBoundingClientRect().height>=2*parseFloat(s.lineHeight)-1
    }))
    await fits(page)
    await diff.evaluate(el=>el.scrollIntoView({block:'center'}))
    if(he)await capture(page,'words-wrap-he-'+width)
  }
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create'])
  assert.deepEqual(errors,[])
})

async function prepareInputComparison(page) {
  await createProject(page,'Price adjustments')
  await makeEditorDraft(page,"import {offset} from './policy.ts'\nexport function adjust(n:number) { return n - offset }\n")
  await seedHistory(page,'ready')
  await page.locator('.recent').getByText('Earlier verified adjustment').waitFor()
}

test('recall input comparison requires explicit access in the preview and the Hebrew approval at 320px',async t=>{
  const {page,errors}=await browserPage(t)
  await prepareInputComparison(page)
  const dialog=page.getByRole('dialog')
  const [parent,origin]=await page.evaluate(()=>window.testData.tasks)
  const current=(await editCommands(page))[0].input.test
  const previous="import assert from 'node:assert/strict'\r\nimport {adjust} from './rates.ts'\r\n"+
    'assert.equal(adjust(2),4) // <b id="prior-check">old</b>\r\n'
  const request={op:'compare',id:parent.id,digest:parent.base,ticket:'e'.repeat(64)}
  for(const he of [false,true]){
    if(he){
      await button(page,'Original task').waitFor()
      await button(page,'Interface language').click()
      await page.setViewportSize({width:320,height:700})
      await button(page,'סקירת הרשאות').click()
    }else await button(page,'Find a previous fix').click()
    await dialog.locator('.diff .add').waitFor()
    const compare=modalButton(page,he?'השוואת קלט':'Compare inputs')
    await compare.waitFor()
    assert.equal((await editCommands(page)).filter(m=>m.op==='compare').length,he?1:0)
    assert.equal(await dialog.locator('.comparisonRow').count(),0)
    assert.doesNotMatch(await dialog.textContent(),/prior-check|node:assert/)
    await compare.click()
    const group=dialog.getByRole('group',{name:he?'השוואת הקלט':'Input comparison',exact:true})
    await group.waitFor()
    assert.equal(await group.locator('.comparisonRow').count(),4)
    assert.equal(await group.locator('pre').count(),0)
    const helper=group.locator('.comparisonRow').filter({hasText:'policy.ts'})
    assert.match(await helper.innerText(),he?/קובץ עזר לקריאה בלבד/:/Read-only helper/)
    assert.match(await helper.innerText(),he?/זהה/:/Unchanged/)
    assert.equal(await helper.locator('summary').count(),0)
    assert.doesNotMatch(await group.textContent(),/export const offset|export function adjust/)
    if(!he){
      const goal=group.locator('.comparisonGoal')
      await goal.locator('summary').click()
      await goal.locator('pre').last().waitFor()
      assert.deepEqual(await goal.locator('pre').allTextContents(),[origin.title,parent.title])
      await goal.locator('summary').click()
    }
    const row=group.locator('.comparisonRow').filter({hasText:'rates.test.ts'})
    assert.match(await row.innerText(),he?/הבדל ראשון בשורה 1/:/First difference on line 1/)
    await row.locator('summary').click()
    await row.locator('pre').last().waitFor()
    assert.deepEqual(await row.locator('pre').allTextContents(),[previous,current])
    assert.equal(await row.locator('#prior-check').count(),0)
    assert.deepEqual(await row.locator('.comparisonVersion small bdi').allTextContents(),['CRLF','LF'])
    assert.match(await row.locator('.comparisonVersion').first().innerText(),he?/יש ירידת שורה בסוף/:/Final newline/)
    assert.match(await row.locator('.comparisonVersion').last().innerText(),he?/אין ירידת שורה בסוף/:/No final newline/)
    assert(await row.locator('pre').evaluateAll(boxes=>boxes.every(el=>getComputedStyle(el).direction==='ltr')))
    assert.equal(await dialog.locator('.diff .add').count(),1)
    await fits(page)
    await row.evaluate(el=>el.scrollIntoView({block:'center'}))
    await capture(page,he?'recall-comparison-he-320':'recall-comparison-en')
    const action=modalButton(page,he?'אישור הבדיקה':'Create verification task')
    assert(await action.isEnabled())
    if(!he)await action.click()
  }
  const calls=await editCommands(page)
  assert.deepEqual(calls.map(m=>m.op),['create','recall','compare','reuse','recall','compare'])
  assert.deepEqual(calls.filter(m=>m.op==='compare'),[request,request])
  const views=await page.evaluate(()=>window.views.filter(r=>r.op==='compare'))
  assert.deepEqual(views,[{op:'compare',focus:parent.id},{op:'compare',focus:parent.id}])
  assert.equal(await page.evaluate(()=>window.testData.tasks[0].state),'draft')
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify([window.localStorage,window.testData])),/prior-check|node:assert/)
  assert.deepEqual(errors,[])
})

test('recall input comparison rejects malformed and failed reads without exposing bytes or allowing reuse',async t=>{
  const {page,errors}=await browserPage(t)
  await prepareInputComparison(page)
  const dialog=page.getByRole('dialog')
  const find=button(page,'Find a previous fix')
  await page.evaluate(()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke=async(name,args)=>{
      const answer=await invoke(name,args)
      if(args?.message?.op!=='compare')return answer
      const c=answer.comparison
      const test=c.files.find(file=>file.role==='test')
      switch(window.badComparison){
        case 'error':throw 'UNREQUESTED_BYTES'
        case 'workspace':answer.workspace='local';break
        case 'ticket':c.ticket='a'.repeat(64);break
        case 'digest':c.digest='9'.repeat(64);break
        case 'origin':c.origin='different-task';break
        case 'fact':c.fact='8'.repeat(24);break
        case 'goal':c.current_goal='UNREQUESTED_BYTES';break
        case 'path':test.name='outside.test.ts';break
        case 'status':test.changed=false;delete test.previous;delete test.current;break
        case 'helper':c.files.find(file=>file.role==='dependency').current='UNREQUESTED_BYTES';break
        case 'snapshot':answer.saved_input={source:'UNREQUESTED_BYTES'};break
        default:throw Error('unknown comparison fixture')
      }
      return answer
    }
  })
  const reject=async(kind,action)=>{
    await page.evaluate(bad=>{window.badComparison=bad},kind)
    await dialog.locator('.diff .add').waitFor()
    await modalButton(page,'Compare inputs').click()
    await dialog.getByRole('alert').first().waitFor()
    await dialog.locator('.diff').waitFor({state:'hidden'})
    assert(await dialog.isVisible(),kind)
    assert.equal(await dialog.locator('.comparisonRow').count(),0,kind)
    assert.doesNotMatch(await dialog.textContent(),/prior-check|UNREQUESTED_BYTES|node:assert|n \+ offset/,kind)
    const confirm=modalButton(page,action)
    assert(await confirm.count()===0||await confirm.isDisabled(),kind)
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
  }
  const cases=['error','workspace','ticket','digest','origin','fact','goal','path','status','helper','snapshot']
  for(const kind of cases){
    await find.click()
    await reject(kind,'Create verification task')
  }
  await find.click()
  await modalButton(page,'Create verification task').click()
  await button(page,'Original task').waitFor()
  await button(page,'Review permissions').click()
  await reject('ticket','Approve verification')
  const commands=await editCommands(page)
  assert.equal(commands.filter(m=>m.op==='compare').length,cases.length+1)
  assert.deepEqual(commands.filter(m=>!['recall','compare'].includes(m.op)).map(m=>m.op),['create','reuse'])
  assert.equal(await page.evaluate(()=>window.testData.tasks[0].state),'draft')
  assert.deepEqual(errors,[])
})

test('withdrawn proof clears an open preview and prevents approval after refocus',async t=>{
  const {page,errors}=await browserPage(t)
  await prepareInputComparison(page)
  const dialog=page.getByRole('dialog')
  await button(page,'Find a previous fix').click()
  await modalButton(page,'Create verification task').click()
  await button(page,'Review permissions').click()
  await modalButton(page,'Compare inputs').click()
  await dialog.locator('.comparisonRow').first().waitFor()
  await page.evaluate(()=>{
    window.testData.memory=[]
    window.dispatchEvent(new Event('focus'))
  })
  await dialog.getByRole('alert').filter({hasText:/no longer supported/}).waitFor()
  assert.equal(await dialog.locator('.comparisonRow,.diff').count(),0)
  assert(await modalButton(page,'Approve verification').isDisabled())
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','recall','reuse','recall','compare','recall'])
  assert.deepEqual(errors,[])
})

test('withdrawn proof locks the editor, retaining the unsaved edit guard and original navigation',async t=>{
  const {page,errors}=await browserPage(t)
  await prepareInputComparison(page)
  const dialog=page.getByRole('dialog')
  await button(page,'Find a previous fix').click()
  await modalButton(page,'Create verification task').click()
  await button(page,'Edit a copy').click()
  const editor=dialog.getByRole('textbox',{name:'Source copy'})
  await editor.fill('export function adjust(n:number){return n + 44}')
  await page.waitForFunction(()=>window.editorGuard)
  await page.evaluate(()=>{
    window.testData.memory=[]
    window.testData.tasks[0].reuse_withdrawn=true
    window.dispatchEvent(new Event('focus'))
  })
  await dialog.getByText(/no longer supported/).waitFor()
  assert(await editor.isHidden())
  assert.equal(await page.evaluate(()=>window.editorGuard),true)
  await page.keyboard.press('Escape')
  await modalButton(page,'Discard changes').click()
  await page.waitForFunction(()=>!window.editorGuard)
  assert.equal(await button(page,'Edit a copy').count(),0)
  assert.equal(await button(page,'Review permissions').count(),0)
  await button(page,'Original task').click()
  await button(page,'Find a previous fix').waitFor()
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','recall','reuse','source'])
  assert.deepEqual(errors,[])
})

test('stale comparison cannot populate a reopened dialog for the same task',async t=>{
  const {page,errors}=await browserPage(t)
  await prepareInputComparison(page)
  const dialog=page.getByRole('dialog')
  const find=button(page,'Find a previous fix')
  await page.evaluate(()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke=async(name,args)=>{
      const answer=await invoke(name,args)
      if(args?.message?.op!=='compare')return answer
      return new Promise(resolve=>{window.deliverComparison=()=>resolve(answer)})
    }
  })
  await find.click()
  await modalButton(page,'Compare inputs').click()
  await page.waitForFunction(()=>!!window.deliverComparison)
  assert(await modalButton(page,'Create verification task').isDisabled())
  await page.keyboard.press('Escape')
  await find.click()
  await dialog.locator('.diff').waitFor()
  await page.evaluate(async()=>{
    window.deliverComparison()
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
  })
  assert(await modalButton(page,'Compare inputs').isEnabled())
  assert.equal(await dialog.locator('.comparisonRow').count(),0)
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','recall','compare','recall'])
  assert.deepEqual(errors,[])
})

test('approval recovery creates an independent No model tree draft and preserves the unsent composer',async t=>{
  const {page,errors}=await browserPage(t)
  await createProject(page,'Freight')
  await browseFolder(page)
  await selectDispatch(page)
  await modalButton(page,'Preview selected files').click()
  await modalButton(page,'Attach files').click()
  const goal='Check the freight quote and minimum'
  const composer=page.locator('.composer textarea')
  await composer.fill(goal)
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  const parent=await page.evaluate(()=>window.testData.tasks[0])
  await shippingDraft(page)
  const unfinished=await composer.inputValue()
  await page.locator('.recent').getByText(goal,{exact:true}).click()
  await button(page,'Review permissions').click()
  const dialog=page.getByRole('dialog')
  const copy=modalButton(page,'Create draft without a model')
  await copy.waitFor()
  assert(await modalButton(page,'Approve and run').isEnabled())
  assert.equal(await dialog.locator('.retryReview').count(),0)
  await copy.evaluate(node=>node.scrollIntoView({block:'center'}))
  await capture(page,'rules-copy-approval-en')
  await copy.click()
  await dialog.waitFor({state:'hidden'})
  await page.locator('.taskMode strong').getByText('No model',{exact:true}).waitFor()
  const [fresh,original]=await page.evaluate(()=>window.testData.tasks)
  assert.deepEqual(original,parent)
  assert.equal(fresh.title,goal)
  assert.equal(fresh.no_model,true)
  assert.equal(fresh.state,'draft')
  assert.equal(fresh.attempt,0)
  assert.notEqual(fresh.id,parent.id)
  assert.notEqual(fresh.base,parent.base)
  assert.deepEqual([fresh.target,fresh.test_name,fresh.regression_name,...fresh.dependencies],dispatchPaths)
  for(const key of ['parent_id','manual','reuse','model_calls','usage_pending'])assert.equal(fresh[key],undefined)
  assert.equal(await composer.inputValue(),unfinished)
  assert.equal(await page.locator('.composer .attachment bdi').innerText(),'shipping.ts')
  assert.equal(await page.locator('.composer .model').innerText(),'Local model')
  await button(page,'Review permissions').click()
  const scope=await dialog.innerText()
  for(const name of [...dispatchPaths,fresh.id,fresh.base,'No model will run'])assert(scope.includes(name),name)
  assert.doesNotMatch(scope,/Test runtime|export function|node:assert/)
  assert.equal(await copy.count(),0)
  assert(await modalButton(page,'Approve and run').isEnabled())
  const [create,...commands]=await editCommands(page)
  assert.equal(create.op,'create')
  assert.deepEqual(commands,[{op:'rules_copy',id:parent.id,digest:parent.base,attempt:0,state:'draft'}])
  assert.deepEqual(await page.evaluate(()=>window.views.filter(x=>x.op==='rules_copy')),
    [{op:'rules_copy',focus:parent.id}])
  assert.deepEqual(await page.evaluate(()=>window.routes.filter(x=>x.op==='rules_copy')),
    [{op:'rules_copy',workspace:await page.evaluate(()=>window.testData.workspace)}])
  assert.deepEqual(errors,[])
})

test('approval recovery refreshes only the current memory reading and offers a separate Hebrew draft at 320px',async t=>{
  const {page,errors}=await browserPage(t)
  await makeEditorDraft(page,'export function adjust(n:number) { return n - 2 }\n')
  const parent=await page.evaluate(([call,pages])=>{
    const data=window.testData
    data.runtime.host={arch:'arm64',version:'0.2.23',parallelism:10,memory_bytes:24*2**30,pressure:'elevated',pages}
    const task=Object.assign(data.tasks[0],{
      state:'blocked',attempt:2,blocked_reason:'memory_pressure',usage_pending:'model',model_calls:[call],
      events:[{kind:'blocked',detail:'Model interrupted.',at:1732169220}],
      usage:{input:0,output:0,cpu_ms:75,elapsed_ms:call.elapsed_ms+200,peak_bytes:34000000},
    })
    window.dispatchEvent(new Event('focus'))
    return task
  },[interruptedCall,approvalGaps])
  await button(page,'Review and retry').click()
  const dialog=page.getByRole('dialog')
  const review=dialog.locator('.retryReview')
  const previous=review.locator('.retryPrevious')
  const current=review.locator('.retryCurrent output')
  await current.getByText('Elevated',{exact:true}).waitFor()
  const stopped=await previous.innerText()
  assert.match(stopped,/Attempt 2/)
  assert.match(stopped,/Memory pressure warning stopped the run/)
  assert.match(stopped,/Loading model/)
  assert.deepEqual(await dialog.locator('.memoryAdvisory dd').allInnerTexts(),['2,561 MiB','1,537 MiB'])
  assert.equal(await modalButton(page,'Approve and run').count(),0)
  assert(await modalButton(page,'Approve new attempt').isEnabled())
  await capture(page,'retry-memory-en')
  const refresh=modalButton(page,'Refresh memory reading')
  const prior=await page.evaluate(()=>{
    window.stall=window.testData.tasks[0].id
    window.testData.runtime.host.pressure='normal'
    delete window.testData.runtime.host.pages
    return window.calls.length
  })
  await refresh.click()
  await page.waitForFunction(()=>!!window.releaseRead)
  assert(await refresh.isDisabled())
  assert.equal(await refresh.getAttribute('aria-busy'),'true')
  await page.evaluate(()=>window.releaseRead())
  await current.getByText('Normal',{exact:true}).waitFor()
  assert.equal(await previous.innerText(),stopped)
  assert.equal(await dialog.locator('.memoryAdvisory').count(),0)
  const refreshes=await page.evaluate(start=>window.calls.slice(start),prior)
  assert.ok(refreshes.length>0&&refreshes.every(m=>m.op==='list'))
  await page.keyboard.press('Escape')
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:700})
  await button(page,'סקירה וניסיון נוסף').click()
  const create=modalButton(page,'יצירת טיוטה ללא מודל')
  const confirm=modalButton(page,'אישור ניסיון חדש')
  await modalButton(page,'רענון מדידת הזיכרון').waitFor()
  await approvalHost(page,'unknown',undefined)
  await current.getByText('לא זמין',{exact:true}).waitFor()
  assert.match(await previous.innerText(),/טעינת המודל/)
  assert.match(await previous.innerText(),/אזהרת לחץ זיכרון/)
  assert.match(await review.locator('.memoryAdvisory').innerText(),/מדידת לחץ הזיכרון אינה זמינה/)
  assert.ok(await review.evaluate(el=>[el,...el.querySelectorAll('button,output,p')].every(n=>n.scrollWidth<=n.clientWidth+1)))
  assert(await create.isEnabled())
  assert(await confirm.isEnabled())
  await fits(page)
  await review.evaluate(el=>el.scrollIntoView({block:'center'}))
  await capture(page,'retry-memory-he-320')
  assert.ok(await confirm.evaluate(el=>{
    const r=el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))
  }))
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create'])
  await create.click()
  await page.locator('.taskMode strong').getByText('ללא מודל',{exact:true}).waitFor()
  assert.deepEqual(await page.evaluate(()=>window.testData.tasks[1]),parent)
  assert.deepEqual((await editCommands(page)).slice(1),[
    {op:'rules_copy',id:parent.id,digest:parent.base,state:'blocked',attempt:2},
  ])
  assert.deepEqual(errors,[])
})

test('approval recovery rejects stale attempt controls and a No model draft that loses its restriction',async t=>{
  const {page,errors}=await browserPage(t)
  await makeEditorDraft(page,'export function adjust(n:number) { return n - 2 }\n')
  const copy=modalButton(page,'Create draft without a model')
  const dialog=page.getByRole('dialog')
  const change=async(state,attempt)=>{
    await page.evaluate(([state,attempt])=>{
      Object.assign(window.testData.tasks[0],{state,attempt})
      window.dispatchEvent(new Event('focus'))
    },[state,attempt])
    await page.locator('.taskHead .badge').getByText(taskLabels.en[state],{exact:true}).waitFor()
  }
  await change('failed',1)
  await button(page,'Review and retry').click()
  await copy.waitFor()
  assert(await copy.isEnabled())
  assert.equal(await dialog.locator('.retryReview').count(),0)
  await change('paused',2)
  for(const action of [copy,modalButton(page,'Approve and run')])assert(!await action.count()||await action.isDisabled())
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create'])
  await page.keyboard.press('Escape')
  await button(page,'Resume').click()
  await modalButton(page,'Approve and resume').waitFor()
  await page.evaluate(()=>{window.hideMode=true})
  await copy.click()
  await page.waitForFunction(()=>window.testData.tasks.length===2)
  await page.getByText(/incompatible response/).first().waitFor()
  if(await dialog.isVisible())await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  const original=await page.evaluate(()=>window.testData.tasks[1])
  assert.equal(original.state,'paused')
  assert.ok(!await button(page,'Resume').count()||await button(page,'Resume').isDisabled())
  assert.ok(!await button(page,'Review permissions').count()||await button(page,'Review permissions').isDisabled())
  assert.deepEqual((await editCommands(page)).slice(1),[
    {op:'rules_copy',id:original.id,digest:original.base,state:'paused',attempt:2},
  ])
  assert.deepEqual(errors,[])
})

test('approval recovery binds a retry to the reviewed attempt even when another window finishes first',async t=>{
  const {page,errors}=await browserPage(t)
  await makeEditorDraft(page,'export function adjust(n:number) { return n - 2 }\n')
  const first=await page.evaluate(call=>{
    const row=window.testData.tasks[0]
    Object.assign(row,{state:'blocked',attempt:1,blocked_reason:'memory_pressure',
      usage_pending:'model',model_calls:[call]})
    window.dispatchEvent(new Event('focus'))
    return row
  },interruptedCall)
  await button(page,'Review and retry').click()
  await modalButton(page,'Approve new attempt').waitFor()
  // Commit without a focus change, so the old dialog still looks current.
  await page.evaluate(()=>{window.testData.tasks[0].attempt++})
  await modalButton(page,'Approve new attempt').click()
  await page.waitForFunction(()=>window.calls.some(m=>m.op==='run'))
  const [request]= (await editCommands(page)).filter(m=>m.op==='run')
  assert.deepEqual(request,{op:'run',id:first.id,digest:first.base,attempt:1})
  assert.deepEqual(await page.evaluate(()=>window.testData.tasks[0]),{...first,attempt:2})
  assert.deepEqual(errors,[])
})

async function prepareConflictEvidence(page,third=false){
  await createProject(page,'Accounts')
  await makeEditorDraft(page,"import {offset} from './policy.ts'\nexport function adjust(n:number) { return n - offset }\n")
  await seedHistory(page,'conflict')
  if(third)await page.evaluate(()=>{
    const data=window.testData
    const seed=data.tasks[1]
    const oldest={...seed,id:'third',artifact:'7'.repeat(64),title:'Oldest adjustment',created:seed.created-2,
      patch:seed.patch.replace('n + offset','n + Number(offset)')}
    data.tasks.push(oldest)
    data.memory.push({...data.memory[0],id:'3'.repeat(24),task_id:oldest.id,artifact:oldest.artifact})
    window.dispatchEvent(new Event('focus'))
  })
  await page.locator('.recent').getByText('Other adjustment',{exact:true}).waitFor()
  return page.evaluate(()=>window.testData.tasks[0])
}

for(const he of [false,true])test('conflict evidence shows only two original patches on request and opens the source in '+(he?'Hebrew at 320px':'English'),async t=>{
  const {page,errors}=await browserPage(t)
  const task=await prepareConflictEvidence(page,!he)
  if(he){
    await button(page,'Interface language').click()
    await page.setViewportSize({width:320,height:700})
  }
  await button(page,he?'חיפוש תיקון קודם':'Find a previous fix').click()
  const dialog=page.getByRole('dialog')
  const reveal=modalButton(page,he?'השוואת שינויים קודמים':'Compare earlier changes')
  await reveal.waitFor()
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','recall'])
  assert.equal(await dialog.locator('.diff,.conflictChoices').count(),0)
  assert.doesNotMatch(await dialog.textContent(),/Earlier verified adjustment|Other adjustment|offset \+ n|n \+ offset/)
  await reveal.click()
  const cards=dialog.locator('.conflictChoice')
  await cards.nth(1).waitFor()
  assert.equal(await cards.count(),2)
  assert.deepEqual(await cards.locator('.choiceTitle').allTextContents(),['Earlier verified adjustment','Other adjustment'])
  assert.deepEqual(await cards.locator('.choiceDigest').allTextContents(),['9'.repeat(12),'8'.repeat(12)])
  assert.deepEqual(await cards.locator('.choiceFlags').allTextContents(),he?
    ['הבקשה השתנתה · הבדיקה השתנתה','הבקשה השתנתה · אותה בדיקה']:
    ['Different request · Test changed','Different request · Same test'])
  assert.match(await dialog.innerText(),he?/אי אפשר להחיל/:/No change can be applied/)
  if(he)assert.equal(await dialog.locator('.choicePartial').count(),0)
  else assert.equal(await dialog.locator('.choicePartial').innerText(),'Showing 2 of 3 changes.')
  assert.doesNotMatch(await dialog.textContent(),/Oldest adjustment|Number\(offset\)/)
  assert.match(await cards.first().locator('.diff .add').innerText(),/n \+ offset/)
  assert.match(await cards.last().locator('.diff .add').innerText(),/offset \+ n/)
  assert.ok(await cards.locator('.diff pre').evaluateAll(nodes=>nodes.length===2&&nodes.every(n=>
    getComputedStyle(n).direction==='ltr'&&n.scrollWidth<=n.clientWidth+1)))
  for(const label of he?['יצירת משימת בדיקה','מחיקה','אישור הבדיקה']:['Create verification task','Forget','Approve verification']){
    assert.equal(await modalButton(page,label).count(),0)
  }
  const [a,b]=await cards.evaluateAll(els=>els.map(el=>{
    const {top,left,right,bottom}=el.getBoundingClientRect()
    return {top,left,right,bottom}
  }))
  assert.ok(he?a.bottom<=b.top:a.right<=b.left)
  await fits(page)
  await dialog.evaluate(el=>el.scrollTop=0)
  await capture(page,he?'conflict-evidence-he-320':'conflict-evidence-en')
  const selected=he?1:0
  const card=cards.nth(selected)
  await card.locator('.choiceSource summary').click()
  assert.deepEqual(await card.locator('.choiceSource dd').allTextContents(),
    he?['second','8'.repeat(64)]:['earlier','9'.repeat(64)])
  await fits(page)
  await modalButton(page,he?'פתיחת הראיות לשינוי 2':'Open evidence for change 1').click()
  await dialog.waitFor({state:'hidden'})
  await page.locator('.evidence').getByText(he?'Second result only':'Earlier result only',{exact:true}).waitFor()
  assert.equal(await tab(page,he?'ראיות':'Evidence').getAttribute('aria-selected'),'true')
  assert.equal(await page.locator('.taskHead h1').textContent(),he?'Other adjustment':'Earlier verified adjustment')
  assert.deepEqual((await editCommands(page)).slice(1),[
    {op:'recall',id:task.id,digest:task.base},
    {op:'conflicts',id:task.id,digest:task.base,attempt:task.attempt,state:task.state,count:he?2:3,pair:[1,2]},
  ])
  assert.deepEqual(await page.evaluate(()=>window.views.filter(v=>v.op==='conflicts')),[{op:'conflicts',focus:task.id}])
  assert.deepEqual(errors,[])
})

for(const he of [false,true])test('conflict pair picker compares any two changes and opens the requested origin in '+(he?'Hebrew':'English'),async t=>{
  const {page,errors}=await browserPage(t)
  await prepareConflictEvidence(page,true)
  if(he){
    await button(page,'Interface language').click()
    await page.setViewportSize({width:320,height:700})
  }
  await button(page,he?'חיפוש תיקון קודם':'Find a previous fix').click()
  await modalButton(page,he?'השוואת שינויים קודמים':'Compare earlier changes').click()
  const dialog=page.getByRole('dialog')
  const first=dialog.getByRole('combobox',{name:he?'שינוי ראשון':'First change'})
  const second=dialog.getByRole('combobox',{name:he?'שינוי שני':'Second change'})
  const confirm=modalButton(page,he?'השוואה':'Compare')
  await first.waitFor()
  assert.ok(await confirm.isDisabled())
  await first.selectOption('2')
  assert.ok(await confirm.isDisabled())
  await dialog.getByRole('alert').waitFor()
  await first.selectOption('3')
  assert.equal((await editCommands(page)).filter(m=>m.op==='conflicts').length,1)
  assert.doesNotMatch(await dialog.textContent(),/Oldest adjustment/)
  await confirm.click()
  const cards=dialog.locator('.conflictChoice')
  await dialog.getByText('Oldest adjustment',{exact:true}).waitFor()
  assert.deepEqual(await cards.locator('.choiceTitle').allTextContents(),['Oldest adjustment','Other adjustment'])
  assert.equal(await cards.count(),2)
  assert.doesNotMatch(await dialog.textContent(),/Earlier verified adjustment/)
  await fits(page)
  await dialog.evaluate(el=>el.scrollTop=0)
  await capture(page,he?'pair-selected-he-320':'pair-selected-en')
  await second.selectOption('1')
  await confirm.click()
  await dialog.getByText('Earlier verified adjustment',{exact:true}).waitFor()
  assert.deepEqual(await cards.locator('.choiceTitle').allTextContents(),['Oldest adjustment','Earlier verified adjustment'])
  const messages=(await editCommands(page)).filter(m=>m.op==='conflicts')
  assert.deepEqual(messages.map(m=>m.pair),[[1,2],[3,2],[3,1]])
  assert.match(messages[1].commitment,/^[a-f0-9]{64}$/)
  assert.equal(messages[1].commitment,messages[2].commitment)
  assert.equal(messages[0].commitment,undefined)
  await modalButton(page,he?'פתיחת הראיות לשינוי 3':'Open evidence for change 3').click()
  await dialog.waitFor({state:'hidden'})
  assert.equal(await page.locator('.taskHead h1').textContent(),'Oldest adjustment')
  assert.equal(await tab(page,he?'ראיות':'Evidence').getAttribute('aria-selected'),'true')
  assert.deepEqual(errors,[])
})

test('conflict pair picker rejects same-count drift, swapped order, stale pins and cross-slot substitutions',async t=>{
  const {page,errors}=await browserPage(t)
  await prepareConflictEvidence(page,true)
  await page.evaluate(()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke=async(name,args)=>{
      const response=await invoke(name,args)
      if(args?.message?.op==='conflicts'&&args.message.commitment){
        const c=response.conflicts
        if(window.case==='order')c.pair.reverse()
        if(window.case==='commitment')c.commitment='c'.repeat(64)
        if(window.case==='origin')c.choices.reverse()
        if(window.case==='missing')delete c.commitment
        if(window.case==='extra')c.unexpected='PRIVATE_REPLY'
      }
      return response
    }
  })
  for(const name of ['order','commitment','origin','missing','extra','replaced']){
    await button(page,'Find a previous fix').click()
    await modalButton(page,'Compare earlier changes').click()
    await page.getByRole('combobox',{name:'Second change'}).selectOption('3')
    await page.evaluate(name=>{
      window.case=name
      if(name==='replaced')window.testData.memory.find(row=>row.task_id==='third').id='4'.repeat(24)
    },name)
    await modalButton(page,'Compare').click()
    await invalidConflict(page)
  }
  assert.deepEqual(errors,[])
})

async function invalidConflict(page){
  const dialog=page.getByRole('dialog')
  await dialog.getByRole('alert').first().waitFor()
  assert.equal(await dialog.locator('.conflictChoices,.diff,.choiceSource').count(),0)
  assert.doesNotMatch(await dialog.textContent(),/PRIVATE_REPLY|offset \+ n|n \+ offset|Earlier verified adjustment|Other adjustment/)
  assert.equal(await dialog.getByRole('button',{name:/Open evidence|Create verification|Forget|Approve/}).count(),0)
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
}

test('conflict evidence rejects foreign, stale and malformed replies without revealing private changes',async t=>{
  const {page,errors}=await browserPage(t)
  await prepareConflictEvidence(page)
  await page.evaluate(()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke=async(name,args)=>{
      const result=await invoke(name,args)
      if(args?.message?.op!=='conflicts')return result
      const c=result.conflicts
      const [first,second]=c.choices
      switch(window.badConflict){
        case 'error':throw 'PRIVATE_REPLY'
        case 'workspace':result.workspace='local';break
        case 'id':c.id='another';break
        case 'digest':c.digest='f'.repeat(64);break
        case 'count':c.count++;break
        case 'state':c.state='paused';break
        case 'attempt':c.attempt++;break
        case 'missing':c.choices.pop();break
        case 'origin':second.origin=first.origin;break
        case 'artifact':second.artifact=first.artifact;break
        case 'flag':second.test_changed='false';break
        case 'preview':first.preview='';break
        case 'path':first.preview=first.preview.replace('a/rates.ts','a/other.ts');break
        case 'ticket':first.ticket='b'.repeat(64);break
        case 'private':result.saved_input={source:'PRIVATE_REPLY'};break
        default:throw Error('unknown malformed conflict fixture')
      }
      return result
    }
  })
  const cases=['error','workspace','id','digest','count','state','attempt','missing','origin','artifact','flag','preview','path','ticket','private']
  for(const kind of cases){
    await page.evaluate(kind=>{window.badConflict=kind},kind)
    await button(page,'Find a previous fix').click()
    await modalButton(page,'Compare earlier changes').click()
    await invalidConflict(page)
  }
  const calls=await editCommands(page)
  assert.equal(calls.filter(m=>m.op==='conflicts').length,cases.length)
  assert.deepEqual(calls.filter(m=>!['recall','conflicts'].includes(m.op)).map(m=>m.op),['create'])
  assert.deepEqual(errors,[])
})

test('conflict evidence requires a fresh request when the origins change at the same count',async t=>{
  const {page,errors}=await browserPage(t)
  await prepareConflictEvidence(page,true)
  await page.evaluate(()=>{
    const data=window.testData
    window.otherProof=data.memory.find(f=>f.task_id==='third')
    data.memory=data.memory.filter(f=>f!==window.otherProof)
  })
  await button(page,'Find a previous fix').click()
  const reveal=modalButton(page,'Compare earlier changes')
  const dialog=page.getByRole('dialog')
  await reveal.click()
  await dialog.getByText('Other adjustment',{exact:true}).waitFor()
  await page.evaluate(()=>{
    const data=window.testData
    data.memory=data.memory.filter(f=>f.task_id!=='second').concat(window.otherProof)
    window.dispatchEvent(new Event('focus'))
  })
  await reveal.waitFor()
  assert.equal(await dialog.locator('.diff,.conflictChoices').count(),0)
  assert.equal((await editCommands(page)).filter(m=>m.op==='conflicts').length,1)
  await reveal.click()
  await dialog.getByText('Oldest adjustment',{exact:true}).waitFor()
  assert.doesNotMatch(await dialog.textContent(),/Other adjustment|offset \+ n/)
  assert.deepEqual((await editCommands(page)).filter(m=>m.op==='conflicts').map(m=>m.count),[2,2])
  assert.deepEqual(errors,[])
})

test('conflict evidence disappears on refocus if a withdrawal changes the match count or resolves the conflict',async t=>{
  const {page,errors}=await browserPage(t)
  await prepareConflictEvidence(page,true)
  for(const removed of ['third','second']){
    await button(page,'Find a previous fix').click()
    await modalButton(page,'Compare earlier changes').click()
    await page.getByRole('dialog').locator('.conflictChoice').nth(1).waitFor()
    await page.evaluate(id=>{
      const data=window.testData
      data.memory=data.memory.filter(f=>f.task_id!==id)
      window.dispatchEvent(new Event('focus'))
    },removed)
    await invalidConflict(page)
  }
  const calls=await editCommands(page)
  assert.deepEqual(calls.filter(m=>m.op==='conflicts').map(m=>m.count),[3,2])
  assert.deepEqual(calls.filter(m=>!['recall','conflicts'].includes(m.op)).map(m=>m.op),['create'])
  assert.deepEqual(errors,[])
})

test('staged review compares only revised files and submits the exact primary, regression and helper copies',async t=>{
  const {page,errors}=await browserPage(t)
  await dispatchDraft(page)
  const before=await folderCalls(page)
  const original=(await editCommands(page))[0].input
  const primary=original.test+'assert.equal(quote(2, 0, 0), 170)\n'
  const regression=original.regression.text+'assert.equal(freightCents(0, 0, 1), 19)'
  const dependency='\uFEFFexport const floorCents = 20 as const\r\n'
  await button(page,'Reuse files').click()
  const dialog=page.getByRole('dialog')
  const review=dialog.locator('.stagedReview')
  const rows=review.locator('details.comparisonRow')
  const helper=dialog.locator('.savedHelper')
  const checks=dialog.locator('.savedCheck')
  await helper.locator('summary').click()
  assert.equal(await review.count(),0)
  const load=()=>helper.locator('input[type=file]').setInputFiles(uploadText('base.ts',dependency))
  await load()
  await rows.first().waitFor()
  assert.equal(await rows.count(),1)
  await button(helper,'Restore saved helper').click()
  await review.waitFor({state:'detached'})
  await load()
  await button(helper,'Restore saved helper').waitFor()
  // The saved view is read-only. Switching to it must not undo a staged change.
  await button(helper,'Saved').click()
  await checks.last().locator('input[type=file]').setInputFiles(uploadText('retained.test.ts',regression))
  await button(checks.last(),'Restore saved test').waitFor()
  await checks.first().locator('input[type=file]').setInputFiles(uploadText('quote.test.ts',primary))
  await rows.nth(2).waitFor()
  assert.equal(await rows.count(),3)
  assert.equal(await review.locator('details[open],pre').count(),0)
  await modalButton(page,'Review changes (3)').click()
  assert.ok(await rows.first().locator('summary').evaluate(el=>document.activeElement===el))
  assert.doesNotMatch(await review.innerText(),/src\/rates\/total\.ts/)
  const names=dispatchPaths.slice(1)
  const previews=[]
  for(const [i,[role,saved,draft,line]] of [
    ['Primary test',original.test,primary,original.test.split('\n').length],
    ['Regression test',original.regression.text,regression,original.regression.text.split('\n').length],
    ['Read-only helper',original.dependencies[0].text,dependency,1],
  ].entries()){
    const row=rows.nth(i)
    const summary=row.locator('summary')
    const label=await summary.innerText()
    for(const value of [role,names[i],'First difference on line '+line])assert.ok(label.includes(value),label)
    await summary.click()
    const versions=row.locator('.comparisonVersion pre')
    await versions.last().waitFor()
    assert.deepEqual(await versions.allTextContents(),[saved,draft])
    previews.push(await versions.last().textContent())
    if(i===1)assert.match(await row.locator('.comparisonVersion').last().innerText(),/No final newline/)
    if(i<2)await summary.click()
  }
  const latest=rows.last().locator('.comparisonVersion').last()
  assert.match(await latest.innerText(),/BOM/)
  assert.match(await latest.innerText(),/CRLF/)
  assert.ok(await rows.last().evaluate(el=>{
    const modal=el.closest('dialog')
    const rect=el.getBoundingClientRect()
    return rect.top>=modal.querySelector('header').getBoundingClientRect().bottom&&
      rect.bottom<=modal.querySelector('footer').getBoundingClientRect().top
  }))
  await fits(page)
  await capture(page,'staged-review-en')
  await modalButton(page,'Use in new draft').click()
  await button(page,'No model').waitFor()
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot'])
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  const calls=await editCommands(page)
  assert.deepEqual(calls.map(m=>m.op),['create','snapshot','create'])
  assert.equal(calls[2].no_model,true)
  assert.deepEqual(calls[2].input,{...original,test:previews[0],
    regression:{name:names[1],text:previews[1]},dependencies:[{name:names[2],text:previews[2]}]})
  assert.deepEqual(calls[0].input,original)
  assert.deepEqual(await folderCalls(page),before)
  assert.deepEqual(errors,[])
})

test('staged review in Hebrew at 320px reflects only complete grouped answers and preserves BOM and CRLF',async t=>{
  const {page,errors}=await browserPage(t)
  const {task,test}=await prepareTariffQuestion(page)
  await showQuestion(page,task)
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:700})
  await button(page,'הוספת דוגמאות').click()
  const dialog=page.getByRole('dialog')
  const review=dialog.locator('.stagedReview')
  const row=review.locator('details.comparisonRow')
  const first=dialog.getByRole('textbox',{name:'תוצאה צפויה 1',exact:true})
  const last=dialog.getByRole('textbox',{name:'תוצאה צפויה 2',exact:true})
  await first.fill('10')
  assert.equal(await review.count(),0)
  await last.fill('4')
  await row.waitFor()
  assert.equal(await row.locator('pre').count(),0)
  await last.clear()
  await review.waitFor({state:'detached'})
  await last.fill('3')
  const summary=row.locator('summary')
  const label=await summary.innerText()
  for(const text of ['בדיקה ראשית','tariff.test.ts','הבדל ראשון בשורה '+test.split('\n').length])assert.ok(label.includes(text),label)
  await modalButton(page,'סקירת שינויים (1)').click()
  assert.ok(await summary.evaluate(el=>document.activeElement===el))
  await page.keyboard.press('Enter')
  const versions=row.locator('.comparisonVersion pre')
  await versions.last().waitFor()
  const draft=test+'assert.equal(quote(1, 0, 0), 10)\r\nassert.equal(quote(0, 1, 0), 3)\r\n'
  assert.deepEqual(await versions.allTextContents(),[test,draft])
  assert.deepEqual(await row.locator('.comparisonVersion small bdi').allTextContents(),['CRLF','CRLF'])
  assert.ok(await versions.evaluateAll(nodes=>nodes.every(n=>getComputedStyle(n).direction==='ltr'&&n.scrollWidth<=n.clientWidth+1)))
  assert.ok(await row.evaluate(el=>{
    const modal=el.closest('dialog')
    const top=modal.querySelector('header').getBoundingClientRect().bottom
    const bottom=modal.querySelector('footer').getBoundingClientRect().top
    return el.querySelector('summary').getBoundingClientRect().top>=top &&
      el.querySelector('.comparisonVersion:last-of-type pre').getBoundingClientRect().top<bottom
  }))
  await fits(page)
  await capture(page,'staged-review-he-320')
  await modalButton(page,'העברה לטיוטה חדשה').click()
  await button(page,'ללא מודל').waitFor()
  await button(page,'יצירת משימה').click()
  await button(page,'סקירת הרשאות').waitFor()
  const calls=await editCommands(page)
  assert.deepEqual(calls.map(m=>m.op),['create','snapshot','create'])
  assert.deepEqual(calls[2].input,{...calls[0].input,test:draft})
  assert.equal(calls[2].no_model,true)
  assert.deepEqual(errors,[])
})

const revisionRef=({id,base,attempt,state})=>({id,digest:base,attempt,state})
const revisionReads=async page=>(await editCommands(page)).filter(m=>m.op==='revision')

async function compareRevisionRow(review,path,before,after){
  // The previous file can import this exact path in its body.
  const summary=review.getByText(path,{exact:true}).locator('xpath=ancestor::summary')
  const row=summary.locator('..')
  const bodies=row.locator('.comparisonVersion pre')
  assert.equal(await bodies.count(),0)
  await summary.click()
  await bodies.last().waitFor()
  assert.deepEqual(await bodies.allTextContents(),[before,after])
  assert.ok(await bodies.evaluateAll(nodes=>nodes.every(n=>getComputedStyle(n).direction==='ltr'&&n.scrollWidth<=n.clientWidth+1)))
  return row
}

test('revision review follows the selected project through drafting, approval and an explicit Evidence read',async t=>{
  const {page,errors}=await browserPage(t)
  await page.setViewportSize({width:1586,height:1160})
  await createProject(page,'Freight')
  await dispatchDraft(page)
  const dialog=page.getByRole('dialog')
  const [origin,workspace]=await page.evaluate(()=>[window.testData.tasks[0],window.testData.workspace])
  const input=(await editCommands(page))[0].input
  const guard=input.regression.text+'assert.equal(freightCents(0, 0, 1), 19)'
  const helper='\uFEFFexport const floorCents = 20 as const\r\n'
  await button(page,'Reuse files').click()
  await dialog.locator('.savedCheck').last().locator('input[type=file]').setInputFiles(uploadText('retained.test.ts',guard))
  await modalButton(page,'Restore saved test').waitFor()
  await dialog.locator('.savedHelper summary').click()
  await dialog.locator('.savedHelper input[type=file]').setInputFiles(uploadText('base.ts',helper))
  await modalButton(page,'Restore saved helper').waitFor()
  await modalButton(page,'Use in new draft').click()
  const detach=button(page,'Remove source link')
  await detach.waitFor()
  const title='Verify the minimum and rebate separately'
  await page.locator('.composer textarea').fill(title)
  const switchTo=async name=>{
    await button(page,'Switch project').click()
    await modalButton(page,name).click()
    await dialog.waitFor({state:'hidden'})
    await page.locator('.wideNav .workspaceName').getByText(name,{exact:true}).waitFor()
    await page.getByText('Test runtime').waitFor()
  }
  await switchTo('Local workspace')
  assert.equal(await detach.count(),0)
  assert.equal(await page.locator('.composer textarea').inputValue(),'')
  await switchTo('Freight')
  await detach.waitFor()
  assert.equal(await page.locator('.composer textarea').inputValue(),title)
  await button(page,'Create task').click()
  await button(page,'Review permissions').click()
  const compare='Compare with source task'
  const source='Open source task'
  await modalButton(page,compare).waitFor()
  const [draft,untouched]=await page.evaluate(()=>window.testData.tasks)
  assert.deepEqual(untouched,origin)
  assert.deepEqual(draft.revision,revisionRef(origin))
  assert.notEqual(draft.id,origin.id)
  assert.equal(draft.no_model,true)
  const calls=await editCommands(page)
  assert.deepEqual(calls.map(m=>m.op),['create','snapshot','create'])
  assert.deepEqual(calls[2].revision,revisionRef(origin))
  assert.deepEqual(calls[2].input,{...input,regression:{name:dispatchPaths[2],text:guard},
    dependencies:[{name:dispatchPaths[3],text:helper}]})
  assert.equal(await dialog.locator('.comparisonRow').count(),0)
  assert.doesNotMatch(await dialog.textContent(),/floorCents = 20 as const|node:assert/)
  await modalButton(page,compare).click()
  const review=dialog.locator('.revisionReview')
  await review.locator('.comparisonRow').first().waitFor()
  for(const path of dispatchPaths){
    const row=review.locator('.comparisonRow').filter({hasText:path})
    await row.waitFor()
    if(path===input.target||path===input.test_name)assert.equal(await row.locator('summary').count(),0)
  }
  assert.equal(await modalButton(page,source).count(),0)
  const regression=await compareRevisionRow(review,dispatchPaths[2],input.regression.text,guard)
  await regression.locator('summary').click()
  await compareRevisionRow(review,dispatchPaths[3],input.dependencies[0].text,helper)
  await review.evaluate(el=>el.scrollIntoView({block:'center'}))
  await fits(page)
  await capture(page,'revision-review-en')
  const request={op:'revision',...revisionRef(draft),source:revisionRef(origin)}
  assert.deepEqual(await revisionReads(page),[request])
  assert(await modalButton(page,'Approve and run').isEnabled())
  await page.keyboard.press('Escape')
  // A later attempt on the origin leaves the approved attachment bytes intact.
  // The revision reference still describes the original selection, not that attempt.
  await page.evaluate(()=>Object.assign(window.testData.tasks[1],{attempt:1,state:'failed'}))
  await switchTo('Local workspace')
  assert.doesNotMatch(await page.locator('.workspace').textContent(),/floorCents|retained\.test|Verify the minimum/)
  await switchTo('Freight')
  await tab(page,'Evidence').click()
  await button(page,compare).waitFor()
  assert.equal(await button(page,source).count(),0)
  assert.equal(await page.locator('.revisionReview .comparisonRow').count(),0)
  assert.deepEqual(await revisionReads(page),[request])
  await button(page,compare).click()
  await button(page,source).waitFor()
  await compareRevisionRow(page.locator('.revisionReview'),dispatchPaths[3],input.dependencies[0].text,helper)
  await button(page,source).click()
  await page.locator('.taskHead h1').getByText(origin.title,{exact:true}).waitFor()
  assert.equal(await page.locator('.revisionReview .comparisonRow').count(),0)
  assert.deepEqual(await revisionReads(page),[request,request])
  assert.deepEqual(await page.evaluate(()=>window.views.filter(v=>v.op==='revision')),
    Array(2).fill({op:'revision',focus:draft.id}))
  assert.deepEqual(await page.evaluate(()=>window.routes.filter(v=>v.op==='revision')),
    Array(2).fill({op:'revision',workspace}))
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot','create','revision','revision'])
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify([localStorage,window.testData])),/floorCents|node:assert/)
  assert.deepEqual(errors,[])
})

test('revision review preserves grouped examples byte for byte in Hebrew at 320px and hides them on refocus',async t=>{
  const {page,errors}=await browserPage(t)
  const {task,test}=await prepareTariffQuestion(page)
  await showQuestion(page,task)
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:1040})
  await button(page,'הוספת דוגמאות').click()
  const modal=page.getByRole('dialog')
  await modal.getByRole('textbox',{name:'תוצאה צפויה 1',exact:true}).fill('10')
  await modal.getByRole('textbox',{name:'תוצאה צפויה 2',exact:true}).fill('3')
  await modalButton(page,'העברה לטיוטה חדשה').click()
  await button(page,'הסרת הקישור למקור').waitFor()
  await fits(page)
  await button(page,'יצירת משימה').click()
  await button(page,'סקירת הרשאות').waitFor()
  await tab(page,'ראיות').click()
  const compare=button(page,'השוואה למשימת המקור')
  const open=button(page,'פתיחת משימת המקור')
  await compare.waitFor()
  const calls=await editCommands(page)
  const current=test+'assert.equal(quote(1, 0, 0), 10)\r\nassert.equal(quote(0, 1, 0), 3)\r\n'
  assert.deepEqual(calls.map(m=>m.op),['create','snapshot','create'])
  assert.deepEqual(calls[2].revision,revisionRef(task))
  assert.equal(calls[2].input.test,current)
  assert.equal(await open.count(),0)
  await compare.click()
  await open.waitFor()
  const review=page.locator('.revisionReview')
  const row=await compareRevisionRow(review,'tariff.test.ts',test,current)
  assert.deepEqual(await row.locator('.comparisonVersion small bdi').allTextContents(),['CRLF','CRLF'])
  assert.equal(await review.locator('details.comparisonRow').count(),1)
  await review.evaluate(el=>el.scrollIntoView({block:'center'}))
  await fits(page)
  await capture(page,'revision-review-he-320')
  const draft=await page.evaluate(()=>window.testData.tasks[0])
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await row.waitFor({state:'detached'})
  assert.equal(await open.count(),0)
  assert.doesNotMatch(await page.locator('#pane').textContent(),/assert.equal\(quote/)
  assert.deepEqual(await revisionReads(page),[{op:'revision',...revisionRef(draft),source:revisionRef(task)}])
  assert.deepEqual(errors,[])
})

test('revision review clears the source link on explicit removal or replacement of the attachment',async t=>{
  const {page,errors}=await browserPage(t)
  await makeEditorDraft(page,'export function adjust(n:number) { return n - 2 }\n')
  const original=(await editCommands(page))[0].input
  const dialog=page.getByRole('dialog')
  const unlink=button(page,'Remove source link')
  const newSource=original.source.replace('n - 2','n - 3')
  for(const replace of [false,true]){
    await button(page,'Reuse files').click()
    await modalButton(page,'Use in new draft').click()
    await unlink.waitFor()
    if(replace){
      await button(page,'Attached input').click()
      await dialog.locator('input[type=file]').first().setInputFiles(uploadText(original.target,newSource))
      await modalButton(page,'Attach files').click()
    }else await unlink.click()
    await unlink.waitFor({state:'hidden'})
    assert.equal(await page.locator('.composer textarea').inputValue(),'Apply the adjustment to the price')
    await button(page,'Create task').click()
    await button(page,'Review permissions').click()
    await modalButton(page,'Approve and run').waitFor()
    assert.equal(await modalButton(page,'Compare with source task').count(),0)
    const request=(await editCommands(page)).at(-1)
    assert.equal(request.op,'create')
    assert(!('revision' in request))
    assert.deepEqual(request.input,{...original,source:replace?newSource:original.source})
    await page.keyboard.press('Escape')
  }
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot','create','snapshot','create'])
  assert.deepEqual(errors,[])
})

test('revision review locks approval during a private read and rejects stale, foreign or malformed results',async t=>{
  const {page,errors}=await browserPage(t)
  await makeEditorDraft(page,'export function adjust(n:number) { return n - 2 }\n')
  await button(page,'Reuse files').click()
  const dialog=page.getByRole('dialog')
  const revised=(await editCommands(page))[0].input.test+'\nassert.equal(adjust(9),11)\n'
  await dialog.locator('.savedCheck input[type=file]').setInputFiles(uploadText('rates.test.ts',revised))
  await modalButton(page,'Restore saved test').waitFor()
  await modalButton(page,'Use in new draft').click()
  await button(page,'Remove source link').waitFor()
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  await page.evaluate(()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke=async(name,args)=>{
      const result=await invoke(name,args)
      if(args?.message?.op!=='revision')return result
      const r=result.revision_review
      switch(window.badRevision){
        case 'late':return new Promise(resolve=>{window.releaseRevision=()=>resolve(result)})
        case 'error':throw 'PRIVATE_REPLY'
        case 'workspace':result.workspace='1'.repeat(24);break
        case 'id':r.id=r.source.id;break
        case 'attempt':r.attempt++;break
        case 'state':r.state='failed';break
        case 'digest':r.digest=r.source.digest;break
        case 'origin':r.source.id='another';break
        case 'previous':r.source.digest='e'.repeat(64);break
        case 'sourceAttempt':r.source.attempt++;break
        case 'mode':r.current_no_model=!r.current_no_model;break
        case 'goal':r.current_goal='PRIVATE_REPLY';break
        case 'name':r.files[1].name='outside.test.ts';break
        case 'body':r.files[2].current='PRIVATE_REPLY';break
        case 'source':Object.assign(r.files[0],{changed:true,previous:'saved',current:'PRIVATE_REPLY'});break
        case 'equal':r.files[1].current=r.files[1].previous;break
        case 'extra':result.saved_input={source:'PRIVATE_REPLY'};break
        default:throw Error('unknown revision fixture')
      }
      return result
    }
  })
  const compare=modalButton(page,'Compare with source task')
  const confirm=modalButton(page,'Approve and run')
  const open=async()=>{
    await button(page,'Review permissions').click()
    await compare.waitFor()
    assert(await confirm.isEnabled())
  }
  const close=async()=>{
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
  }
  await page.evaluate(()=>{window.badRevision='late'})
  await open()
  await compare.click()
  await page.waitForFunction(()=>!!window.releaseRevision)
  assert(await confirm.isDisabled())
  await close()
  await open()
  await page.evaluate(async()=>{
    window.releaseRevision()
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
  })
  assert.equal(await dialog.locator('.revisionReview .comparisonRow').count(),0)
  assert(await compare.isEnabled())
  await close()
  await page.evaluate(()=>{delete window.releaseRevision})
  await open()
  await compare.click()
  await page.waitForFunction(()=>!!window.releaseRevision)
  await page.evaluate(()=>{window.dispatchEvent(new Event('focus'));window.releaseRevision()})
  await dialog.getByText('The comparison was interrupted. Compare again before approving.').waitFor()
  assert(await confirm.isDisabled())
  assert(await compare.isEnabled())
  assert.equal(await dialog.locator('.revisionReview .comparisonRow').count(),0)
  await close()
  const cases=['error','workspace','id','attempt','state','digest','origin','previous','sourceAttempt',
    'mode','goal','name','body','source','equal','extra']
  for(const bad of cases){
    await page.evaluate(kind=>{window.badRevision=kind},bad)
    await open()
    await compare.click()
    await dialog.getByRole('alert').first().waitFor()
    assert(await confirm.isDisabled(),bad)
    assert.equal(await dialog.locator('.comparisonRow').count(),0,bad)
    assert.doesNotMatch(await dialog.textContent(),/PRIVATE_REPLY|node:assert|adjust\(9\)/,bad)
    await close()
  }
  assert.equal((await revisionReads(page)).length,cases.length+2)
  assert.deepEqual((await editCommands(page)).filter(m=>m.op!=='revision').map(m=>m.op),['create','snapshot','create'])
  assert.deepEqual(errors,[])
})

test('revision review binds unchanged copies to the immediate source only and rejects disclosures in ordinary polls',async t=>{
  const {page,errors}=await browserPage(t)
  await makeEditorDraft(page,'export function adjust(n:number) { return n - 2 }\n')
  const input=(await editCommands(page))[0].input
  for(let i=0;i<2;i++){
    const source=await page.evaluate(()=>window.testData.tasks[0])
    await button(page,'Reuse files').click()
    await modalButton(page,'Use in new draft').click()
    await button(page,'Remove source link').waitFor()
    await button(page,'Create task').click()
    await button(page,'Review permissions').waitFor()
    const latest=(await editCommands(page)).at(-1)
    assert.deepEqual(latest.input,input)
    assert.deepEqual(latest.revision,revisionRef(source))
  }
  const [latest,parent]=await page.evaluate(()=>window.testData.tasks)
  await tab(page,'Evidence').click()
  await button(page,'Compare with source task').click()
  const open=button(page,'Open source task')
  await open.waitFor()
  assert.equal(await page.locator('.revisionReview details.comparisonRow,.revisionReview pre').count(),0)
  assert.deepEqual(await revisionReads(page),[{op:'revision',...revisionRef(latest),source:revisionRef(parent)}])
  const index=await page.evaluate(()=>window.views.length)
  await open.click()
  await page.waitForFunction(([index,id])=>window.views.slice(index).some(v=>v.op==='list'&&v.focus===id),[index,parent.id])
  await page.locator('.revisionReview .comparisonRow').first().waitFor({state:'detached'})
  await page.evaluate(()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke=async(name,args)=>{
      const r=await invoke(name,args)
      if(args?.message?.op==='list'&&window.leak) {
        const target=window.leak==='root'?r:r.tasks.find(t=>t.summary)
        target.revision_review={previous_goal:'PRIVATE_REPLY'}
      }
      return r
    }
  })
  const alert=page.locator('.workspace .alert[role=alert]').first()
  for(const scope of ['root','summary']){
    await page.evaluate(kind=>{window.leak=kind;window.dispatchEvent(new Event('focus'))},scope)
    await alert.waitFor()
    assert.doesNotMatch(await page.locator('body').textContent(),/PRIVATE_REPLY|node:assert/)
    await page.evaluate(()=>{window.leak='';window.dispatchEvent(new Event('focus'))})
    await alert.waitFor({state:'hidden'})
  }
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot','create','snapshot','create','revision'])
  assert.deepEqual(errors,[])
})

test('revision review retries a lost acknowledgement with the same linked draft ID and no duplicate',async t=>{
  const {page,errors}=await browserPage(t)
  await makeEditorDraft(page,'export function adjust(n:number) { return n - 2 }\n')
  const parent=await page.evaluate(()=>window.testData.tasks[0])
  const input=(await editCommands(page))[0].input
  const revised=input.test+'\nassert.equal(adjust(7),9)\n'
  await button(page,'Reuse files').click()
  await page.getByRole('dialog').locator('.savedCheck input[type=file]').setInputFiles(uploadText('rates.test.ts',revised))
  await modalButton(page,'Restore saved test').waitFor()
  await modalButton(page,'Use in new draft').click()
  await button(page,'Local model').click()
  await modalButton(page,'No model').click()
  const composer=page.locator('.composer textarea')
  const goal='Keep the revised adjustment checks'
  await composer.fill(goal)
  await page.evaluate(()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke
    let lost=false
    window.__TAURI_INTERNALS__.invoke=async(name,args)=>{
      const result=await invoke(name,args)
      if(!lost&&args?.message?.op==='create'&&args.message.revision){
        lost=true
        throw 'engine_missing'
      }
      return result
    }
  })
  const create=button(page,'Create task')
  await create.click()
  await page.waitForFunction(()=>window.testData.tasks.length===2&&document.querySelector('.composer').getAttribute('aria-busy')==='false')
  const first=(await editCommands(page)).at(-1)
  assert.match(first.draft_id,/^[0-9a-f]{24}$/)
  assert.deepEqual(first.revision,revisionRef(parent))
  assert.deepEqual(first.input,{...input,test:revised})
  assert.equal(first.no_model,true)
  assert.equal(await composer.inputValue(),goal)
  assert.equal(await page.locator('.composer .attachment bdi').textContent(),input.target)
  await button(page,'Remove source link').waitFor()
  await button(page,'No model').waitFor()
  const committed=await page.evaluate(()=>window.testData.tasks)
  assert.equal(committed[0].id,first.draft_id)
  assert.deepEqual(committed[1],parent)
  await create.click()
  await button(page,'Review permissions').waitFor()
  assert.equal(await composer.inputValue(),'')
  assert.equal(await button(page,'Remove source link').count(),0)
  const calls=await editCommands(page)
  assert.deepEqual(calls.map(m=>m.op),['create','snapshot','create','create'])
  assert.deepEqual(calls[3],first)
  assert.deepEqual(await page.evaluate(()=>window.testData.tasks),committed)
  assert.deepEqual(errors,[])
})

test('revision review rejects an earlier valid acknowledgement and gives an edited request a fresh draft ID',async t=>{
  const {page,errors}=await browserPage(t)
  await makeEditorDraft(page,'export function adjust(n:number) { return n - 2 }\n')
  const parent=await page.evaluate(()=>window.testData.tasks[0])
  const composer=page.locator('.composer textarea')
  const goal='Check the adjusted price'
  const submit=async()=>{
    await button(page,'Reuse files').click()
    await modalButton(page,'Use in new draft').click()
    await button(page,'Remove source link').waitFor()
    await composer.fill(goal)
    await button(page,'Create task').click()
  }
  // Same project, source, goal, files and mode. Only the earlier request ID
  // distinguishes this well-formed result from the acknowledgement we need.
  await page.evaluate(()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke
    let previous,n=0
    window.__TAURI_INTERNALS__.invoke=async(name,args)=>{
      const result=await invoke(name,args)
      if(args?.message?.op==='create'&&args.message.revision){
        n++
        if(n===1)previous=structuredClone(result)
        if(n===2)return previous
      }
      return result
    }
  })
  await submit()
  await button(page,'Review permissions').waitFor()
  await page.locator('.recent').getByText(parent.title,{exact:true}).click()
  await page.locator('.taskHead h1').getByText(parent.title,{exact:true}).waitFor()
  await submit()
  await page.waitForFunction(()=>window.testData.tasks.length===3&&document.querySelector('.composer').getAttribute('aria-busy')==='false')
  assert.equal(await composer.inputValue(),goal)
  await button(page,'Remove source link').waitFor()
  const corrected='Check the adjustment for every price'
  await composer.fill(corrected)
  await button(page,'Create task').click()
  await page.locator('.taskHead h1').getByText(corrected,{exact:true}).waitFor()
  assert.equal(await composer.inputValue(),'')
  const calls=await editCommands(page)
  assert.deepEqual(calls.map(m=>m.op),['create','snapshot','create','snapshot','create','create'])
  const linked=calls.filter(m=>m.revision)
  assert.deepEqual(linked[1],{...linked[0],draft_id:linked[1].draft_id})
  assert.deepEqual(linked[2],{...linked[1],draft_id:linked[2].draft_id,goal:corrected})
  const ids=linked.map(m=>m.draft_id)
  assert.equal(new Set(ids).size,3)
  for(const id of ids)assert.match(id,/^[0-9a-f]{24}$/)
  const tasks=await page.evaluate(()=>window.testData.tasks)
  assert.deepEqual(tasks.map(t=>t.id),[ids[2],ids[1],ids[0],parent.id])
  assert.deepEqual(tasks.at(-1),parent)
  assert.deepEqual(errors,[])
})

for(const he of [false,true])test('bounds example loads the exact files without inference in '+(he?'Hebrew at 320px':'English'),async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await page.evaluate(()=>{
    window.testData.runtime.available=false
    window.dispatchEvent(new Event('focus'))
  })
  if(he){
    await button(page,'Interface language').click()
    await page.setViewportSize({width:320,height:640})
  }
  const composer=page.locator('.composer textarea')
  const group=page.getByRole('group',{name:he?'דוגמאות ללא מודל':'Examples without a model'})
  const load=button(group,he?'טעינת דוגמת האחוזים':'Load the percentage example')
  await load.waitFor()
  await composer.fill('Do not replace my files')
  assert.equal(await load.count(),0)
  await composer.clear()
  await load.waitFor()
  const hint=await load.getAttribute('aria-describedby')
  assert.equal(await page.locator('#'+hint).textContent(),he?'טווח של 0 עד 100':'Limit values to 0–100')
  assert.ok(await load.evaluate(el=>{
    const r=el.getBoundingClientRect()
    return r.height>=44&&r.left>=0&&r.right<=innerWidth&&r.bottom<=document.querySelector('.composer').getBoundingClientRect().top&&
      el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))
  }))
  await fits(page)
  await capture(page,he?'bounds-example-he-320':'bounds-example-en')
  await button(group,he?'טעינת דוגמת ראשי התיבות':'Load the initials example').focus()
  await page.keyboard.press('Tab')
  assert.ok(await load.evaluate(el=>document.activeElement===el))
  await page.keyboard.press(he?'Enter':'Space')
  await button(page,he?'ללא מודל':'No model').waitFor()
  const goal=he?'להגביל אחוזים לטווח שבין 0 ל־100, כולל שני הגבולות. להשאיר כל ערך בטווח ללא שינוי.':
    'Keep percentages between 0 and 100, inclusive. Preserve every value inside the range.'
  assert.equal(await composer.inputValue(),goal)
  assert.equal(await page.locator('.attachment bdi').innerText(),'bounds.ts')
  assert.equal(await group.count(),0)
  assert.deepEqual(await editCommands(page),[])
  await fits(page)
  await button(page,he?'יצירת משימה':'Create task').click()
  await button(page,he?'סקירת הרשאות':'Review permissions').click()
  const dialog=page.getByRole('dialog')
  await modalButton(page,he?'אישור והרצה':'Approve and run').waitFor()
  const scope=await dialog.innerText()
  for(const value of ['bounds.ts','bounds.test.ts',he?'לא יופעל מודל':'No model will run'])assert(scope.includes(value),value)
  assert.doesNotMatch(scope,/Test runtime|Gemma/i)
  await fits(page)
  const [source,test]=await Promise.all(['bounds.ts','bounds.test.ts'].map(name=>
    readFile(new URL('../../../examples/repair/bounds/'+name,import.meta.url),'utf8')))
  assert.deepEqual(await editCommands(page),[{
    op:'create',goal,locale:he?'he':'en',no_model:true,
    input:{target:'bounds.ts',source,test_name:'bounds.test.ts',test}
  }])
  assert.deepEqual(await folderCalls(page),[])
  assert.deepEqual(errors,[])
})

const pressureMemory={
  wired_at_stop:1.5*2**30,compressed_at_stop:368*2**20,
  wired_after:-24*2**20,compressed_after:0,to_stop_ms:11744,cleanup_ms:286,
}

test('pressure memory reports signed whole-Mac changes and independent timing in English and narrow Hebrew',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await page.locator('.fixture button').click()
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  await page.evaluate(call=>{
    Object.assign(window.testData.tasks[0],{
      attempt:1,state:'blocked',usage_pending:'model',blocked_reason:'memory_pressure',model_calls:[call],
      events:[{kind:'blocked',detail:'Local worker interrupted.',at:1732169220}],
      usage:{input:0,output:0,elapsed_ms:call.elapsed_ms+210,cpu_ms:31,peak_bytes:50581504},
    })
    window.dispatchEvent(new Event('focus'))
  },{...interruptedCall,memory:pressureMemory})
  await button(page,'Review and retry').waitFor()
  await tab(page,'Evidence').click()
  assert.equal(await page.locator('.eventHeading span').innerText(),'1 event')
  const values=['11.744 s','+1.5 GiB','+368 MiB','286 ms','−24 MiB','0 B']
  for(const he of [false,true]){
    if(he){
      await button(page,'Interface language').click()
      await page.getByText('אירוע אחד',{exact:true}).waitFor()
      await page.setViewportSize({width:320,height:720})
      await button(page,'פרטי המשימה').click()
    }
    const root=he?page.getByRole('dialog'):page.locator('.evidence')
    const calls=root.locator('.modelCalls')
    await calls.locator('summary').focus()
    await page.keyboard.press('Enter')
    const panel=calls.getByRole('group',{name:he?'שינויים בזיכרון של המק כולו':'Memory changes across this Mac'})
    await panel.waitFor()
    assert.match(await panel.locator('p').innerText(),he?/לפני טעינת המודל.*יישומים אחרים/:/before model loading.*other apps/)
    assert.deepEqual(await panel.locator('h6').allTextContents(),he?
      ['בעת זיהוי לחץ הזיכרון','לאחר עצירת התהליך']:['At pressure detection','After stopping the worker'])
    assert.deepEqual(await panel.locator('dd bdi').allTextContents(),values)
    assert.deepEqual((await panel.locator('.deltaDirection').allTextContents()).map(s=>s.trim()),
      he?['עלייה','עלייה','ירידה','ללא שינוי']:['Increase','Increase','Decrease','No change'])
    assert.ok(await panel.locator('bdi').evaluateAll(nodes=>nodes.every(n=>getComputedStyle(n).direction==='ltr')))
    assert.ok(await panel.evaluate(el=>[el,...el.querySelectorAll('h5,h6,p,dl,dt,dd')].every(n=>
      n.scrollWidth<=n.clientWidth+1&&parseFloat(getComputedStyle(n).fontSize)>=14)))
    assert.equal(await calls.locator('.callTrace .guardStop').innerText(),he?'אזהרה':'Warning')
    await (he?panel:calls).evaluate(el=>el.scrollIntoView({block:'center'}))
    await fits(page)
    await capture(page,he?'pressure-memory-he-320':'pressure-memory-en')
  }
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create'])
  assert.deepEqual(errors,[])
})

test('pressure memory discards malformed or unrelated samples and preserves the interruption trace',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  await page.locator('.fixture button').click()
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  const calls=page.locator('.wideInspector .modelCalls')
  const trace=calls.locator('.callTrace')
  const panel=calls.locator('.callMemory')
  let samples=11
  const publish=async(memory,change={},elapsed_ms=interruptedCall.elapsed_ms)=>{
    const latest={...interruptedTrace,samples:samples++,...change}
    await showModelCalls(page,[{...interruptedCall,trace:latest,memory,elapsed_ms}])
    await trace.locator('dd').last().getByText(String(latest.samples),{exact:true}).waitFor()
    assert.equal(await page.locator('.workspace .alert[role=alert]').count(),0)
    assert.doesNotMatch(await calls.textContent(),/PRIVATE_COUNTER/)
  }
  await showModelCalls(page,[{...interruptedCall,memory:pressureMemory}])
  await calls.locator('summary').click()
  await panel.waitFor()
  const limit=2**50
  const {wired_after,...missing}=pressureMemory
  for(const value of [undefined,null,[],missing,
    { ...pressureMemory,extra:'PRIVATE_COUNTER' },
    ...[{wired_at_stop:limit+1},{wired_after:-limit-1},{compressed_at_stop:2.25},
      {compressed_after:'PRIVATE_COUNTER'},{to_stop_ms:-1},{to_stop_ms:86400001},{cleanup_ms:1.5},
      {cleanup_ms:86400001},{cleanup_ms:interruptedCall.elapsed_ms-pressureMemory.to_stop_ms+1}]
      .map(patch=>({...pressureMemory,...patch})),
  ]){
    await publish(value)
    assert.equal(await panel.count(),0)
    assert.equal(await trace.locator('.guardStop').innerText(),'Warning')
  }
  await publish({...pressureMemory,wired_after:-limit,compressed_after:limit,to_stop_ms:86400000,cleanup_ms:0},{guard:'critical'},86400000)
  assert.equal(await trace.locator('.guardStop').innerText(),'Critical')
  assert.deepEqual((await panel.locator('dd bdi').allTextContents()).slice(3),['0 ms','−1,048,576 GiB','+1,048,576 GiB'])
  for(const change of [{samples:1},{guard:'none'},{guard:'missing'},{guard:'unexpected'},
    {phase:'preflight',before:'warning',samples:1}]){
    await publish(pressureMemory,change)
    assert.equal(await panel.count(),0)
  }
  const {trace:unused,...legacy}=interruptedCall
  await showModelCalls(page,[{...legacy,memory:pressureMemory}])
  await trace.waitFor({state:'detached'})
  assert.equal(await panel.count(),0)
  await showModelCalls(page,[{...legacy,finish:'stop',input:22,output:9,memory:pressureMemory}])
  await calls.getByText('Completed',{exact:true}).waitFor()
  assert.equal(await panel.count(),0)
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create'])
  assert.deepEqual(errors,[])
})

const originalChecks={stage:'baseline',primary:'assertion',regression:'pass',passed:false}
const revisedChecks={stage:'candidate',primary:'pass',regression:'pass',passed:true}
const checkedSource={status:'recorded',attempt:1,stages:[originalChecks,revisedChecks]}
const noAttempt={status:'empty',attempt:0,stages:[]}

async function prepareOutcomeRevision(page,helper=false,primary=false){
  await dispatchDraft(page)
  if(helper){
    await button(page,'Review permissions').click()
    await modalButton(page,'Approve and run').click()
    await button(page,'Review changes').waitFor()
  }else{
    await page.evaluate(()=>{
      Object.assign(window.testData.tasks[0],{state:'blocked',attempt:1})
      window.dispatchEvent(new Event('focus'))
    })
    await button(page,'Review and retry').waitFor()
  }
  await button(page,'Reuse files').click()
  const dialog=page.getByRole('dialog')
  if(primary){
    const test=dispatchFiles[1].text+'assert.equal(quote(2, 0, 0), 170)\n'
    await dialog.locator('.savedCheck input[type=file]').first().setInputFiles(uploadText('quote.test.ts',test))
    await modalButton(page,'Restore saved test').waitFor()
  }
  if(helper){
    await dialog.locator('.savedHelper summary').click()
    await dialog.locator('.savedHelper input[type=file]').setInputFiles(uploadText('base.ts','export const floorCents = 25\n'))
    await modalButton(page,'Restore saved helper').waitFor()
  }
  await modalButton(page,'Use in new draft').click()
  await button(page,'Remove source link').waitFor()
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
}

test('revision outcomes bind the captured source attempt and distinguish a changed helper from a failed regression',async t=>{
  const {page,errors}=await browserPage(t)
  await prepareOutcomeRevision(page,true)
  await page.evaluate(outcomes=>{window.revisionOutcomes=outcomes},{previous:checkedSource,current:noAttempt})
  const dialog=page.getByRole('dialog')
  await button(page,'Review permissions').click()
  const compare=modalButton(page,'Compare with source task')
  await compare.waitFor()
  assert.equal((await revisionReads(page)).length,0)
  assert.equal(await dialog.locator('.revisionOutcomes').count(),0)
  await compare.click()
  const approval=dialog.locator('.revisionOutcomes')
  await approval.locator('[data-side=current][data-status=empty][data-attempt="0"]').waitFor()
  assert.equal(await approval.locator('[data-side=current] .outcomeStage').count(),0)
  assert.equal(await approval.locator('.outcomeRegressionChange').count(),0)
  assert.equal(await approval.locator('[data-side=previous][data-attempt="1"] .outcomeStage').count(),2)
  assert.deepEqual((await editCommands(page)).map(c=>c.op),['create','run','snapshot','create','revision'])
  await page.evaluate(current=>{window.brokenRegression='baseline';window.revisionOutcomes.current=current},
    {status:'recorded',attempt:1,stages:[{...originalChecks,regression:'assertion'}]})
  await modalButton(page,'Approve and run').click()
  await button(page,'Review and retry').waitFor()
  await tab(page,'Evidence').click()
  const panel=page.locator('#pane .revisionOutcomes')
  assert.equal(await panel.count(),0)
  await button(page,'Compare with source task').click()
  await panel.waitFor()
  assert.equal(await panel.locator('.outcomeScope[data-tests=same][data-helpers=changed]').count(),1)
  assert.equal(await panel.locator('.outcomeRegressionChange').innerText(),
    'The regression test passed on the source input and failed on the current input before any edit.')
  const prior=panel.locator('[data-side=previous]')
  const current=panel.locator('[data-side=current]')
  assert.equal(await prior.getAttribute('data-attempt'),'1')
  assert.equal(await current.getAttribute('data-attempt'),'1')
  assert.deepEqual(await prior.locator('[data-role]').allTextContents(),['Assertion failed','Passed','Passed','Passed'])
  assert.deepEqual(await current.locator('[data-role]').allTextContents(),['Assertion failed','Assertion failed'])
  assert.equal(await current.locator('[data-stage=candidate]').count(),0)
  assert.equal(await panel.locator('[data-passed=true]').count(),1)
  await panel.evaluate(el=>el.scrollIntoView({block:'center'}))
  await fits(page)
  await capture(page,'revision-outcomes-en')
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:980})
  await panel.getByText('תוצאות הבדיקות',{exact:true}).waitFor()
  assert.equal(await panel.locator('.outcomeRegressionChange').innerText(),
    'בדיקת הרגרסיה עברה בקלט המקורי ונכשלה בקלט הנוכחי עוד לפני התיקון.')
  assert.deepEqual(await prior.locator('[data-role]').allTextContents(),['כשל בהשוואה','עברה','עברה','עברה'])
  assert.deepEqual(await current.locator('[data-role]').allTextContents(),['כשל בהשוואה','כשל בהשוואה'])
  assert.ok(await panel.evaluate(el=>[el,...el.querySelectorAll('h5,h6,p,dl,dt,dd')].every(n=>
    n.scrollWidth<=n.clientWidth+1&&parseFloat(getComputedStyle(n).fontSize)>=14)))
  await panel.evaluate(el=>el.scrollIntoView({block:'center'}))
  await fits(page)
  await capture(page,'revision-outcomes-he-320')
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await panel.waitFor({state:'detached'})
  assert.deepEqual((await revisionReads(page)).map(r=>[r.source.attempt,r.attempt]),[[1,0],[1,1]])
  assert.deepEqual(errors,[])
})

test('revision outcomes distinguish a shared budget stop, unavailable evidence and old input-only comparisons',async t=>{
  const {page,errors}=await browserPage(t)
  await prepareOutcomeRevision(page)
  await page.evaluate(()=>{
    window.testData.tasks[1].attempt=2
    window.dispatchEvent(new Event('focus'))
  })
  await tab(page,'Evidence').click()
  const panel=page.locator('.revisionOutcomes')
  const show=async outcomes=>{
    await page.evaluate(value=>{window.revisionOutcomes=value},outcomes)
    await button(page,'Compare with source task').click()
    await button(page,'Open source task').waitFor()
  }
  await show({previous:{...checkedSource,stages:[originalChecks,{...revisedChecks,shared_budget:true,passed:false}]},current:noAttempt})
  const stopped=panel.locator('[data-stage=candidate]')
  assert.equal(await panel.locator('[data-side=previous]').getAttribute('data-attempt'),'1')
  assert.equal(await stopped.getAttribute('data-passed'),'false')
  assert.equal(await stopped.locator('[data-result=pass]').count(),2)
  assert.match(await stopped.locator('.outcomeBudget').innerText(),/Combined check budget exhausted/)
  assert.equal(await panel.locator('.outcomeScope[data-tests=same][data-helpers=same]').count(),1)
  await button(page,'Hide comparison').click()
  await show({previous:{attempt:1,status:'unavailable',stages:[]},current:noAttempt})
  await panel.locator('[data-side=previous][data-status=unavailable]').waitFor()
  assert.equal(await panel.locator('.outcomeStage').count(),0)
  await button(page,'Hide comparison').click()
  await show(undefined)
  assert.equal(await panel.count(),0)
  assert.ok(await page.locator('.revisionReview .comparisonRow').count()>0)
  assert.deepEqual((await editCommands(page)).map(c=>c.op),['create','snapshot','create','revision','revision','revision'])
  assert.deepEqual(errors,[])
})

test('revision outcomes suppress baseline conclusions when tests changed or an assertion was not observed',async t=>{
  const {page,errors}=await browserPage(t)
  await prepareOutcomeRevision(page,false,true)
  await page.evaluate(()=>{
    Object.assign(window.testData.tasks[0],{state:'blocked',attempt:1})
    window.dispatchEvent(new Event('focus'))
  })
  await button(page,'Review and retry').waitFor()
  await tab(page,'Evidence').click()
  const panel=page.locator('.revisionOutcomes')
  for(const regression of ['assertion','error','budget']){
    const current={attempt:1,status:'recorded',stages:[{...originalChecks,regression}]}
    await page.evaluate(pair=>{window.revisionOutcomes=pair},{previous:checkedSource,current})
    await button(page,'Compare with source task').click()
    await panel.locator('.outcomeScope[data-tests=changed][data-helpers=same]').waitFor()
    assert.equal(await panel.locator('.outcomeRegressionChange').count(),0)
    assert.equal(await panel.locator('[data-side=current] [data-role=regression]').getAttribute('data-result'),regression)
    await button(page,'Hide comparison').click()
  }
  assert.deepEqual(errors,[])
})

test('revision outcomes explain when a revised test passes on unchanged code',async t=>{
  const {page,errors}=await browserPage(t)
  await prepareOutcomeRevision(page,false,true)
  const current={attempt:1,status:'recorded',stages:[{...revisedChecks,stage:'baseline'}]}
  const previous={attempt:1,status:'recorded',stages:[originalChecks]}
  await page.evaluate(pair=>{
    const task=window.testData.tasks[0]
    const checks=[task.test_name,task.regression_name].map(test_name=>({
      stage:'baseline',test_name,passed:true,cpu_ms:15,
    }))
    Object.assign(task,{state:'unchanged',attempt:1,checks})
    window.revisionOutcomes=pair
    window.dispatchEvent(new Event('focus'))
  },{previous,current})
  await page.getByText('Both tests passed on the original. No patch was created.',{exact:true}).first().waitFor()
  await tab(page,'Evidence').click()
  await button(page,'Compare with source task').click()
  const panel=page.locator('.revisionOutcomes')
  await panel.locator('.outcomeScope[data-tests=changed][data-helpers=same]').waitFor()
  assert.match(await panel.locator('.outcomeOriginalPass').innerText(),/original code passes the revised tests without an edit/)
  assert.equal(await panel.locator('.outcomeRegressionChange,[data-stage=candidate]').count(),0)
  await panel.evaluate(el=>el.scrollIntoView({block:'center'}))
  await capture(page,'revision-test-changed-en')
  await button(page,'Hide comparison').click()
  await page.evaluate(()=>{window.revisionOutcomes.previous.stages[0].primary='error'})
  await button(page,'Compare with source task').click()
  await panel.waitFor()
  assert.equal(await panel.locator('.outcomeOriginalPass').count(),0)
  assert.deepEqual(errors,[])
})

test('revision outcomes show two candidates for an automatic task and omit regression for a single test',async t=>{
  const {page,errors}=await browserPage(t)
  await makeEditorDraft(page,'export function adjust(n:number) { return n - 2 }\n')
  await page.evaluate(()=>{
    Object.assign(window.testData.tasks[0],{state:'failed',attempt:3})
    window.dispatchEvent(new Event('focus'))
  })
  await button(page,'Review and retry').waitFor()
  await button(page,'Reuse files').click()
  await modalButton(page,'Use in new draft').click()
  await button(page,'Remove source link').waitFor()
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  await tab(page,'Evidence').click()
  const stages=['assertion','error','budget'].map((primary,i)=>({primary,stage:i?'candidate':'baseline',passed:false}))
  await page.evaluate(pair=>{window.revisionOutcomes=pair},{previous:{attempt:3,status:'recorded',stages},current:noAttempt})
  await button(page,'Compare with source task').click()
  const panel=page.locator('.revisionOutcomes')
  await panel.waitFor()
  assert.deepEqual(await panel.locator('.outcomeStage strong').allTextContents(),['Before editing','Edit 1','Edit 2'])
  assert.deepEqual(await panel.locator('[data-role=primary]').allTextContents(),['Assertion failed','Test error','Budget exhausted'])
  assert.equal(await panel.locator('[data-role=regression],.outcomeRegressionChange').count(),0)
  assert.deepEqual((await editCommands(page)).map(c=>c.op),['create','snapshot','create','revision'])
  assert.deepEqual(errors,[])
})

test('revision outcomes reject impossible or stale check histories privately and hold approval',async t=>{
  const {page,errors}=await browserPage(t)
  await prepareOutcomeRevision(page)
  const dialog=page.getByRole('dialog')
  const baseline=originalChecks
  const candidate=revisedChecks
  const pair={previous:checkedSource,current:noAttempt}
  const invalid=[
    null,{},[pair],{...pair,extra:'PRIVATE_OUTCOME'},
    {...pair,current:{...noAttempt,status:'unavailable'}},
    {...pair,current:{...checkedSource,attempt:0}},
    {...pair,current:{...noAttempt,attempt:1}},
    ...[{attempt:2},{attempt:'1'},{status:'empty'},{status:'unavailable'},{status:'other'},{stages:[]},
      {stages:null},{detail:'PRIVATE_OUTCOME'}].map(patch=>({...pair,previous:{...checkedSource,...patch}})),
    ...[
      [null],[candidate],[baseline,baseline],[{stage:'baseline',primary:'assertion',passed:false}],
      [{...baseline,regression:'PRIVATE_OUTCOME'}],[{...baseline,passed:true}],[{...baseline,passed:0}],
      [{...baseline,shared_budget:false}],[{...baseline,extra:'PRIVATE_OUTCOME'}],
      [baseline,{...candidate,primary:'error',passed:false},candidate],
      [{...baseline,regression:'assertion'},candidate],[{...baseline,primary:'error'},candidate],
      [{...baseline,primary:'pass',passed:true},candidate],[{...baseline,primary:'budget'},candidate],
      [{...baseline,shared_budget:true},candidate],[baseline,{...candidate,shared_budget:true}],
      [{...baseline,primary:'budget',shared_budget:true}],
    ].map(stages=>({...pair,previous:{...checkedSource,stages}})),
  ]
  for(const [i,value] of invalid.entries()){
    await page.evaluate(pair=>{window.revisionOutcomes=pair},value)
    await button(page,'Review permissions').click()
    await modalButton(page,'Compare with source task').click()
    await dialog.locator('.revisionReview [role=alert]').waitFor()
    assert.equal(await dialog.locator('.revisionOutcomes,.comparisonRow').count(),0,'invalid reply '+i)
    assert.doesNotMatch(await dialog.textContent(),/PRIVATE_OUTCOME|floorCents|node:assert/)
    assert.ok(await modalButton(page,'Approve and run').isDisabled())
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
  }
  assert.equal((await revisionReads(page)).length,invalid.length)
  assert.deepEqual((await editCommands(page)).filter(c=>c.op!=='revision').map(c=>c.op),['create','snapshot','create'])
  assert.deepEqual(errors,[])
})

const composerOps=page=>page.evaluate(()=>window.composerCalls.filter(m=>m.op!=='composer_info'))
const guardedDraft=(page,dirty)=>page.waitForFunction(value=>window.composerGuard===value,dirty)
async function reloadComposer(page){
  await page.evaluate(()=>window.checkpointMockTasks())
  await page.reload()
  await page.getByText('Test runtime').waitFor()
  assert.equal(await page.locator('.composer textarea').inputValue(),'')
  assert.deepEqual(await composerOps(page),[])
  assert.ok(await page.evaluate(()=>window.composerCalls.every(m=>Object.keys(m).sort().join()==='op,workspace')))
}

test('local draft restores a linked no-model submission after reload and keeps the saved slot until confirmed deletion',async t=>{
  const {page,errors}=await browserPage(t)
  await page.evaluate(()=>{window.nextMockTaskId='1'.repeat(24)})
  await makeEditorDraft(page,'export function adjust(n:number) { return n - 2 }\n')
  const parent=await page.evaluate(()=>window.testData.tasks[0])
  const original=(await editCommands(page))[0].input
  const input={...original,test:'\uFEFF'+original.test.replaceAll('\n','\r\n')+'\r\nassert.equal(adjust(7),9)\r\n'}
  await button(page,'Reuse files').click()
  const dialog=page.getByRole('dialog')
  await dialog.locator('.savedCheck input[type=file]').setInputFiles(uploadText(input.test_name,input.test))
  await modalButton(page,'Restore saved test').waitFor()
  await modalButton(page,'Use in new draft').click()
  await button(page,'Remove source link').waitFor()
  await button(page,'Local model').click()
  await modalButton(page,'No model').click()
  const composer=page.locator('.composer textarea')
  const text='Double-check the adjusted total'
  await composer.fill(text)
  await guardedDraft(page,true)
  assert.equal(await page.evaluate(()=>window.editorGuard),false)
  await page.keyboard.press('Meta+s')
  await page.getByRole('dialog',{name:'Local draft',exact:true}).waitFor()
  await modalButton(page,'Save draft').waitFor()
  assert.deepEqual(await composerOps(page),[])
  await capture(page,'local-draft-en')
  await modalButton(page,'Save draft').click()
  await dialog.waitFor({state:'hidden'})
  await guardedDraft(page,false)
  assert.equal(await composer.inputValue(),text)
  const [saved]=await composerOps(page)
  const draft_id=saved.content.draft_id
  assert.match(draft_id,/^[0-9a-f]{24}$/)
  assert.deepEqual(saved,{workspace:'local',op:'composer_save',expected:'',content:{
    text,demo:false,no_model:true,locale:'en',input,revision:revisionRef(parent),draft_id,
  }})
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot'])
  await reloadComposer(page)
  await button(page,'Local draft').click()
  await modalButton(page,'Restore draft').waitFor()
  assert.deepEqual(await composerOps(page),[])
  assert.doesNotMatch(await dialog.textContent(),/Double-check|node:assert|adjust\(7\)|policy\.ts/)
  await modalButton(page,'Restore draft').click()
  await dialog.waitFor({state:'hidden'})
  await button(page,'Remove source link').waitFor()
  await button(page,'No model').waitFor()
  assert.equal(await composer.inputValue(),text)
  await guardedDraft(page,false)
  assert.deepEqual(await editCommands(page),[])
  assert.deepEqual(await folderCalls(page),[])
  const [read]=await composerOps(page)
  assert.match(read.token,/^[0-9a-f]{24}$/)
  assert.deepEqual(read,{op:'composer_read',workspace:'local',token:read.token})
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  assert.deepEqual(await editCommands(page),[{op:'create',goal:text,locale:'en',input,no_model:true,
    revision:revisionRef(parent),draft_id}])
  assert.deepEqual(await composerOps(page),[read])
  await button(page,'Local draft').click()
  await modalButton(page,'Delete saved draft').click()
  await modalButton(page,'Confirm deletion').waitFor()
  assert.deepEqual(await composerOps(page),[read])
  await modalButton(page,'Confirm deletion').click()
  await page.waitForFunction(()=>window.composerCalls.some(m=>m.op==='composer_delete'))
  await modalButton(page,'Confirm deletion').waitFor({state:'hidden'})
  assert(await dialog.isVisible())
  assert.deepEqual(await composerOps(page),[read,{...read,op:'composer_delete'}])
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage])),/Double-check|policy\.ts|node:assert|adjust\(7\)/)
  assert.deepEqual(errors,[])
})

test('local draft separates project slots across reload and restores Hebrew at 320px on request only',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  const dialog=page.getByRole('dialog')
  const composer=page.locator('.composer textarea')
  const local='Personal delivery request'
  const named='לבדוק את מחיר המשלוח'
  await composer.fill(local)
  await button(page,'Local draft').click()
  await modalButton(page,'Save draft').click()
  await dialog.waitFor({state:'hidden'})
  await createProject(page,'Quotes')
  const workspace=await page.evaluate(()=>window.testData.workspace)
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:680})
  await composer.fill(named)
  await button(page,'טיוטה מקומית').click()
  await page.getByRole('dialog',{name:'טיוטה מקומית',exact:true}).waitFor()
  await modalButton(page,'שמירת טיוטה').waitFor()
  assert.doesNotMatch(await dialog.textContent(),/Personal delivery/)
  await fits(page)
  await capture(page,'local-draft-he-320')
  await modalButton(page,'שמירת טיוטה').click()
  await dialog.waitFor({state:'hidden'})
  await guardedDraft(page,false)
  const saves=await composerOps(page)
  assert.deepEqual(saves.map(m=>[m.workspace,m.op,m.expected,m.content.text,m.content.locale]),[
    ['local','composer_save','',local,'en'],[workspace,'composer_save','',named,'he'],
  ])
  await page.setViewportSize({width:1250,height:810})
  await reloadComposer(page)
  await button(page,'טיוטה מקומית').click()
  await modalButton(page,'שחזור טיוטה').waitFor()
  assert.deepEqual(await composerOps(page),[])
  assert.doesNotMatch(await dialog.textContent(),/Personal delivery|מחיר המשלוח/)
  await modalButton(page,'שחזור טיוטה').click()
  await dialog.waitFor({state:'hidden'})
  assert.equal(await composer.inputValue(),named)
  await button(page,'שפת הממשק').click()
  await button(page,'Switch project').click()
  await modalButton(page,'Local workspace').click()
  await page.locator('.wideNav .workspaceName').getByText('Local workspace',{exact:true}).waitFor()
  assert.equal(await composer.inputValue(),'')
  await button(page,'Local draft').click()
  await modalButton(page,'Restore draft').click()
  await dialog.waitFor({state:'hidden'})
  assert.equal(await composer.inputValue(),local)
  const reads=await composerOps(page)
  assert.deepEqual(reads.map(m=>[m.workspace,m.op]),[[workspace,'composer_read'],['local','composer_read']])
  assert.notEqual(reads[0].token,reads[1].token)
  assert.deepEqual(await editCommands(page),[])
  assert.deepEqual(errors,[])
})

test('local draft guard protects unsent edits and requires confirmation for replacement, restore and discard',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  const composer=page.locator('.composer textarea')
  const dialog=page.getByRole('dialog')
  const local=button(page,'Local draft')
  const requestClose=()=>page.evaluate(()=>window.dispatchEvent(new Event('souldex-close-composer')))
  const first='First text'
  const second='New saved text'
  await composer.fill(first)
  await guardedDraft(page,true)
  await requestClose()
  await modalButton(page,'Keep editing').click()
  await dialog.waitFor({state:'hidden'})
  assert.equal(await composer.inputValue(),first)
  assert.deepEqual(await composerOps(page),[])
  await local.click()
  await modalButton(page,'Save draft').click()
  await dialog.waitFor({state:'hidden'})
  await guardedDraft(page,false)
  await composer.fill(second)
  await guardedDraft(page,true)
  await local.click()
  await modalButton(page,'Replace saved draft').click()
  await modalButton(page,'Confirm replacement').waitFor()
  assert.equal((await composerOps(page)).length,1)
  await modalButton(page,'Confirm replacement').click()
  await dialog.waitFor({state:'hidden'})
  await guardedDraft(page,false)
  const saves=await composerOps(page)
  assert.deepEqual(saves.map(m=>m.content.text),[first,second])
  assert.match(saves[1].expected,/^[0-9a-f]{24}$/)
  await composer.fill('Unsent update')
  await guardedDraft(page,true)
  await local.click()
  await modalButton(page,'Restore draft').click()
  await modalButton(page,'Confirm replacement').waitFor()
  assert.equal(await composer.inputValue(),'Unsent update')
  await modalButton(page,'Confirm replacement').click()
  await dialog.waitFor({state:'hidden'})
  assert.equal(await composer.inputValue(),second)
  await guardedDraft(page,false)
  const [, ,read]=await composerOps(page)
  assert.equal(read.op,'composer_read')
  assert.notEqual(read.token,saves[1].expected)
  await composer.fill('Discard only this change')
  await guardedDraft(page,true)
  await requestClose()
  await modalButton(page,'Discard unsaved draft').click()
  await modalButton(page,'Confirm discard').waitFor()
  assert.equal(await composer.inputValue(),'Discard only this change')
  await guardedDraft(page,true)
  await modalButton(page,'Confirm discard').click()
  await dialog.waitFor({state:'hidden'})
  await guardedDraft(page,false)
  assert.equal(await composer.inputValue(),'')
  assert.deepEqual((await composerOps(page)).map(m=>m.op),['composer_save','composer_save','composer_read'])
  await local.click()
  await modalButton(page,'Restore draft').click()
  await dialog.waitFor({state:'hidden'})
  assert.equal(await composer.inputValue(),second)
  assert.deepEqual(await editCommands(page),[])
  assert.deepEqual(errors,[])
})

test('local draft rejects a changed token without overwriting another window or dropping unsent text',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  const composer=page.locator('.composer textarea')
  const dialog=page.getByRole('dialog')
  await composer.fill('Originally saved')
  await button(page,'Local draft').click()
  await modalButton(page,'Save draft').click()
  await dialog.waitFor({state:'hidden'})
  await composer.fill('My unsent text')
  await button(page,'Local draft').click()
  await modalButton(page,'Replace saved draft').click()
  await page.evaluate(()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke=async(name,args)=>{
      const m=args?.message
      if(m?.op==='composer_save'&&!window.otherToken){
        const other=await window.mockComposer({workspace:args.workspace,message:{
          op:'composer_save',expected:m.expected,content:{...m.content,text:'Other window saved first'},
        }})
        window.otherToken=other.composer.token
      }
      return invoke(name,args)
    }
  })
  await modalButton(page,'Confirm replacement').click()
  await dialog.getByRole('alert').first().waitFor()
  assert.equal(await composer.inputValue(),'My unsent text')
  await guardedDraft(page,true)
  assert.doesNotMatch(await dialog.textContent(),/Other window saved first/)
  await modalButton(page,'Refresh').click()
  await modalButton(page,'Restore draft').click()
  await modalButton(page,'Confirm replacement').click()
  await dialog.waitFor({state:'hidden'})
  assert.equal(await composer.inputValue(),'Other window saved first')
  const calls=await composerOps(page)
  assert.deepEqual(calls.map(m=>m.op),['composer_save','composer_save','composer_read'])
  assert.equal(calls[2].token,await page.evaluate(()=>window.otherToken))
  assert.notEqual(calls[2].token,calls[1].expected)
  assert.deepEqual(await editCommands(page),[])
  assert.deepEqual(errors,[])
})

test('local draft rejects unrequested content, stale read tokens and foreign or malformed read replies',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  const composer=page.locator('.composer textarea')
  const dialog=page.getByRole('dialog')
  await composer.fill('Local draft under test')
  await button(page,'Local draft').click()
  await modalButton(page,'Save draft').click()
  await dialog.waitFor({state:'hidden'})
  await reloadComposer(page)
  await page.evaluate(()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke=async(name,args)=>{
      const reply=await invoke(name,args)
      if(args?.message?.op!=='composer_read')return reply
      reply.composer_content.text='PRIVATE_DRAFT'
      switch(window.badDraft){
        case 'workspace':reply.workspace='c'.repeat(24);break
        case 'token':reply.composer.token='f'.repeat(24);break
        case 'time':reply.composer.saved_at=-1;break
        case 'mode':reply.composer_content.no_model='false';break
        case 'demo':Object.assign(reply.composer_content,{demo:true,no_model:true});break
        case 'revision':reply.composer_content.draft_id='e'.repeat(24);break
        case 'input':reply.composer_content.input={target:'../outside.ts'};break
        case 'extra':reply.saved_input={source:'PRIVATE_DRAFT'};break
        default:throw Error('unknown draft response')
      }
      return reply
    }
  })
  const cases=['workspace','token','time','mode','demo','revision','input','extra']
  for(const kind of cases){
    await page.evaluate(kind=>{window.badDraft=kind},kind)
    await button(page,'Local draft').click()
    await modalButton(page,'Restore draft').click()
    await dialog.getByRole('alert').first().waitFor()
    assert.equal(await composer.inputValue(),'',kind)
    assert.doesNotMatch(await page.locator('body').textContent(),/PRIVATE_DRAFT|outside\.ts/,kind)
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
  }
  const calls=await composerOps(page)
  assert.equal(calls.length,cases.length)
  assert.ok(calls.every(m=>m.op==='composer_read'&&m.workspace==='local'))
  assert.deepEqual(await editCommands(page),[])
  assert.deepEqual(errors,[])
})

test('local draft protects the composer before a committed deletion loses its reply',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  const composer=page.locator('.composer textarea')
  const dialog=page.getByRole('dialog')
  const text='Keep this text after deleting the saved copy'
  await composer.fill(text)
  await guardedDraft(page,true)
  await button(page,'Local draft').click()
  await modalButton(page,'Save draft').click()
  await dialog.waitFor({state:'hidden'})
  await guardedDraft(page,false)
  await page.evaluate(()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke=async(name,args)=>{
      const deleting=args?.message?.op==='composer_delete'
      if(deleting)window.guardedAtDelete=window.composerGuard
      const reply=await invoke(name,args)
      if(deleting&&reply.ok&&reply.composer.token===''){
        await new Promise(resolve=>{window.loseDeleteReply=resolve})
        throw 'engine_missing'
      }
      return reply
    }
  })
  await button(page,'Local draft').click()
  await modalButton(page,'Delete saved draft').click()
  await modalButton(page,'Confirm deletion').click()
  await page.waitForFunction(()=>!!window.loseDeleteReply)
  assert.equal(await page.evaluate(()=>window.guardedAtDelete&&window.composerGuard),true)
  assert.equal(await composer.inputValue(),text)
  await page.evaluate(()=>window.loseDeleteReply())
  await modalButton(page,'Refresh').waitFor()
  await dialog.getByRole('alert').waitFor()
  assert.equal(await composer.inputValue(),text)
  await modalButton(page,'Refresh').click()
  await dialog.getByText('No draft saved in this project.',{exact:true}).waitFor()
  assert.equal(await modalButton(page,'Restore draft').count(),0)
  await modalButton(page,'Keep editing').click()
  await dialog.waitFor({state:'hidden'})
  await guardedDraft(page,true)
  await page.evaluate(()=>window.dispatchEvent(new Event('souldex-close-composer')))
  await modalButton(page,'Discard unsaved draft').waitFor()
  assert.equal(await composer.inputValue(),text)
  assert.deepEqual((await composerOps(page)).map(m=>m.op),['composer_save','composer_delete'])
  assert.deepEqual(await editCommands(page),[])
  assert.deepEqual(errors,[])
})

test('local draft close warning opens the other dirty project only on request',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  const composer=page.locator('.composer textarea')
  const secret='Private local composer text'
  await composer.fill(secret)
  await guardedDraft(page,true)
  await createProject(page,'Elsewhere')
  assert.equal(await composer.inputValue(),'')
  await guardedDraft(page,true)
  await page.evaluate(()=>window.dispatchEvent(new Event('souldex-close-composer')))
  await page.getByRole('dialog',{name:'Local draft',exact:true}).waitFor()
  const visit=modalButton(page,'Open that project')
  await visit.waitFor()
  assert.equal((await page.locator('body').textContent()).includes(secret),false)
  assert.equal(await composer.inputValue(),'')
  assert.equal(await modalButton(page,'Discard unsaved draft').count(),0)
  await page.locator('.wideNav .workspaceName').getByText('Elsewhere',{exact:true}).waitFor()
  await visit.click()
  await page.locator('.wideNav .workspaceName').getByText('Local workspace',{exact:true}).waitFor()
  assert.equal(await composer.inputValue(),secret)
  await guardedDraft(page,true)
  assert.deepEqual(await composerOps(page),[])
  assert.deepEqual(await editCommands(page),[])
  assert.deepEqual(errors,[])
})

test('local draft repeats the token-bound read before restoring without a retried source link',async t=>{
  const {page,errors}=await browserPage(t)
  await page.evaluate(()=>{window.nextMockTaskId='1'.repeat(24)})
  await makeEditorDraft(page,'export function adjust(n:number) { return n - 2 }\n')
  await page.evaluate(()=>{
    Object.assign(window.testData.tasks[0],{state:'failed',attempt:1})
    window.dispatchEvent(new Event('focus'))
  })
  await button(page,'Review and retry').waitFor()
  const parent=await page.evaluate(()=>window.testData.tasks[0])
  const original=(await editCommands(page))[0].input
  const input={...original,test:original.test+'\nassert.equal(adjust(7),9)\n'}
  const dialog=page.getByRole('dialog')
  const composer=page.locator('.composer textarea')
  await button(page,'Reuse files').click()
  await dialog.locator('.savedCheck input[type=file]').setInputFiles(uploadText(input.test_name,input.test))
  await modalButton(page,'Restore saved test').waitFor()
  await modalButton(page,'Use in new draft').click()
  await button(page,'Remove source link').waitFor()
  await button(page,'Local model').click()
  await modalButton(page,'No model').click()
  const text='Retain the revised checks without a stale source'
  await composer.fill(text)
  await button(page,'Local draft').click()
  await modalButton(page,'Save draft').click()
  await dialog.waitFor({state:'hidden'})
  await guardedDraft(page,false)
  const [saved]=await composerOps(page)
  assert.deepEqual(saved.content.revision,revisionRef(parent))
  assert.match(saved.content.draft_id,/^[0-9a-f]{24}$/)
  assert.deepEqual(saved.content.input,input)
  await page.evaluate(()=>{window.testData.tasks[0].attempt++})
  await reloadComposer(page)
  await page.evaluate(()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke=async(name,args)=>{
      const reply=await invoke(name,args)
      return args?.message?.op==='composer_read'?{...reply,composer_detached:true}:reply
    }
  })
  await button(page,'Local draft').click()
  await modalButton(page,'Restore draft').click()
  await modalButton(page,'Restore without source link').waitFor()
  assert.equal(await composer.inputValue(),'')
  assert.doesNotMatch(await dialog.textContent(),/adjust\(7\)|node:assert/)
  const [read]=await composerOps(page)
  assert.match(read.token,/^[0-9a-f]{24}$/)
  assert.deepEqual(await composerOps(page),[{op:'composer_read',workspace:'local',token:read.token}])
  assert.deepEqual(await editCommands(page),[])
  await modalButton(page,'Restore without source link').click()
  await dialog.waitFor({state:'hidden'})
  await button(page,'No model').waitFor()
  assert.equal(await button(page,'Remove source link').count(),0)
  assert.equal(await composer.inputValue(),text)
  assert.deepEqual(await composerOps(page),[read,read])
  assert.deepEqual(await editCommands(page),[])
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  assert.deepEqual(await editCommands(page),[{op:'create',goal:text,locale:'en',input,no_model:true}])
  assert.deepEqual(await folderCalls(page),[])
  assert.deepEqual(errors,[])
})

test('local draft close retries a stale native guard after a successful save',async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  const composer=page.locator('.composer textarea')
  const text='Keep this saved text during guard recovery'
  await composer.fill(text)
  await guardedDraft(page,true)
  await page.evaluate(()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke
    let saved=false
    window.clearTries=0
    window.__TAURI_INTERNALS__.invoke=async(name,args)=>{
      if(saved&&name==='composer_guard'&&args.dirty===false&&++window.clearTries===1)throw 'guard_unavailable'
      const reply=await invoke(name,args)
      if(args?.message?.op==='composer_save'&&reply.ok)saved=true
      return reply
    }
  })
  await button(page,'Local draft').click()
  await modalButton(page,'Save draft').click()
  await page.getByRole('dialog').waitFor({state:'hidden'})
  await page.waitForFunction(()=>window.clearTries===1)
  await guardedDraft(page,true)
  await page.evaluate(()=>window.dispatchEvent(new Event('souldex-close-composer')))
  await guardedDraft(page,false)
  assert.ok(await page.evaluate(()=>window.clearTries>=2))
  assert.equal(await composer.inputValue(),text)
  assert.deepEqual((await composerOps(page)).map(m=>m.op),['composer_save'])
  assert.deepEqual(await editCommands(page),[])
  assert.deepEqual(errors,[])
})

async function sameTestFixture(page,{tree=false,noModel=false,earlier=false,inline=false}={}){
  const other='assert.equal(postage(1, 1), 10)'
  const expected=inline&&earlier?-137:13
  const lines=[
    (inline?'\uFEFF':'')+"import assert from 'node:assert/strict'",
    "import { postage } from '"+(tree?'../src/':'./')+"postage.ts'",
    inline?'// דמי משלוח · 13 או 10':'',earlier?other:'assert.equal(postage(0, 0), 0)',
    'assert.equal(','  postage(1, 1),','  '+expected,')',
  ]
  if(!earlier)lines.push(...Array(11).fill(''),other)
  const testCode=lines.join('\r\n')+'\r\n'
  const {question,...task}=await preparePostageQuestion(page,{tree,noModel,testCode})
  task.checks[0].diagnostic.line=6
  task.inconsistency={function:'postage',args:[1,1],primary_line:5,primary_expected:expected,
    other_line:earlier?4:20,other_expected:10}
  if(inline){
    const bytes=Buffer.from(testCode)
    task.expectation_sites={
      primary:bytes.indexOf('\r\n  '+expected+'\r\n')+4,other:bytes.indexOf(', 10)')+2,
      test_sha256:createHash('sha256').update(bytes).digest('hex'),
    }
  }
  return {task,testCode,other,question}
}

test('same-test conflict shows both expected results before inference and links only the original assertions',async t=>{
  const {page,errors}=await browserPage(t)
  const {task,testCode,other}=await sameTestFixture(page)
  await showQuestion(page,task)
  const card=page.locator('#pane .testConflict.sameTestConflict')
  const open=button(card,'Review test in a new draft')
  await open.waitFor()
  assert.equal(await card.locator('.conflictPath').innerText(),'postage.test.ts')
  assert.equal(await card.locator('.conflictCall').innerText(),'postage(1, 1)')
  assert.deepEqual(await card.locator('.conflictMeta span').allTextContents(),['Line 5','Line 20'])
  assert.deepEqual(await card.locator('.conflictValue bdi').allTextContents(),['13','10'])
  assert.match(await card.innerText(),/No change was proposed/)
  assert.doesNotMatch(await card.innerText(),/regression|passed/i)
  assert.match(await page.locator('.checkDetail').innerText(),/inside the assertion · Line 6/)
  assert.match(await page.locator('.wideInspector .review').innerText(),/Line 20/)
  const inspect=page.locator('.wideInspector .review')
  assert.equal(await inspect.locator('button.primary').innerText(),'Review both lines')
  assert.ok(await button(inspect,'Review and retry').isEnabled())
  const retryBox=await button(inspect,'Review and retry').boundingBox()
  const evidenceBox=await button(inspect,'View evidence').boundingBox()
  assert.ok(evidenceBox.x>=retryBox.x+retryBox.width+10||evidenceBox.y>=retryBox.y+retryBox.height)
  assert.ok(await button(page,'Edit a copy').isEnabled())
  assert.equal(await page.locator('.checkFeedback,.exampleQuestion').count(),0)
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create'])
  await card.evaluate(el=>el.scrollIntoView({block:'center'}))
  await capture(page,'same-test-en')
  await button(inspect,'Review both lines').click()
  const dialog=page.getByRole('dialog')
  const links=dialog.locator('.savedLineLinks button')
  const test=dialog.locator('.savedTest')
  await links.first().waitFor()
  assert.deepEqual(await test.locator('mark').allTextContents(),['assert.equal(',other])
  assert.equal(await test.locator('[data-active=true]').getAttribute('data-line'),'5')
  assert.equal(await test.textContent(),testCode.replaceAll('\r\n','\n'))
  await links.last().press('Enter')
  await test.locator('[data-line="20"][data-active=true]').waitFor()
  assert.ok(await test.evaluate(el=>{
    const rect=el.getBoundingClientRect()
    const mark=el.querySelector('[data-active=true]').getBoundingClientRect()
    return el.scrollTop>0&&mark.top>=rect.top&&mark.bottom<=rect.bottom
  }))
  assert.equal(await links.last().getAttribute('aria-pressed'),'true')
  const revised=testCode.replace('  13','  10')
  await dialog.locator('.savedCheck input[type=file]').setInputFiles(uploadText(task.test_name,revised))
  await modalButton(page,'New version').waitFor()
  assert.equal(await dialog.locator('.savedLineLinks,.savedTest mark').count(),0)
  assert.equal(await test.textContent(),revised)
  await modalButton(page,'Saved').click()
  await links.first().waitFor()
  assert.equal(await test.locator('mark').count(),2)
  await modalButton(page,'New version').click()
  await modalButton(page,'Use in new draft').click()
  await dialog.waitFor({state:'hidden'})
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot'])
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  const commands=await editCommands(page)
  assert.deepEqual(commands.map(m=>m.op),['create','snapshot','create'])
  assert.deepEqual(commands[2].input,{...commands[0].input,test:revised})
  assert.deepEqual(commands[2].revision,revisionRef(task))
  assert.equal(commands[2].no_model,undefined)
  assert.deepEqual(await page.evaluate(()=>window.testData.tasks[1]),task)
  assert.deepEqual(errors,[])
})

test('same-test in Hebrew keeps the passing guard separate and supports an earlier assertion at 320px',async t=>{
  const {page,errors}=await browserPage(t)
  const {task,other}=await sameTestFixture(page,{tree:true,noModel:true,earlier:true})
  await showQuestion(page,task)
  await button(page,'Review test in a new draft').waitFor()
  assert.ok(await button(page,'Review both lines').isEnabled())
  assert.equal(await button(page,'Review and retry').count(),0)
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:680})
  await tab(page,'ראיות').click()
  const card=page.locator('.evidence .sameTestConflict')
  const open=button(card,'סקירת הבדיקה בטיוטה חדשה')
  await open.waitFor()
  assert.deepEqual(await card.locator('.conflictMeta span').allTextContents(),['שורה 5','שורה 4'])
  assert.deepEqual(await card.locator('.conflictValue bdi').allTextContents(),['13','10'])
  assert.equal(await card.locator('.conflictPath').innerText(),'tests/postage.test.ts')
  assert.equal(await card.locator('.conflictCall').getAttribute('dir'),'ltr')
  assert.match(await card.innerText(),/לא הוצע תיקון/)
  assert.doesNotMatch(await card.innerText(),/retained|רגרסיה/)
  assert.deepEqual(await page.locator('.checkRows strong').allTextContents(),['נכשלה','עברה'])
  assert.equal(await page.locator('.technicalEvents').count(),1)
  await card.evaluate(el=>el.scrollIntoView({block:'center'}))
  const rect=await open.boundingBox()
  assert.ok(rect&&rect.x>=0&&rect.x+rect.width<=320)
  await fits(page)
  await capture(page,'same-test-he-320')
  await open.click()
  const dialog=page.getByRole('dialog')
  const links=dialog.locator('.savedLineLinks button')
  await links.last().click()
  assert.deepEqual(await dialog.locator('.savedTest mark').allTextContents(),[other,'assert.equal('])
  assert.equal(await dialog.locator('mark[data-active=true]').textContent(),other)
  assert.equal(await dialog.locator('.savedCheck').last().locator('.savedLineLinks').count(),0)
  await fits(page)
  await capture(page,'same-test-lines-he-320')
  await modalButton(page,'ביטול').click()
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot'])
  assert.deepEqual(errors,[])
})

test('same-test rejects ambiguous or ungrounded evidence and revokes stale line links',async t=>{
  const {page,errors}=await browserPage(t)
  const {task,question}=await sameTestFixture(page,{tree:true})
  const original=await page.evaluate(()=>window.testData.tasks[0])
  const [primary,guard]=task.checks
  const bad=[
    ...[{args:[]},{args:[1,1,1,1]},{args:[0.5]},{args:[-1000001]},{function:'injected()'},
      {other_expected:13},{other_expected:Number.MAX_SAFE_INTEGER+1},{primary_expected:'13'},
      {other_line:5},{other_line:6},{other_line:16385},{primary_line:7},{primary_line:0},{source:'PRIVATE_LINE'}]
      .map(change=>({inconsistency:{...task.inconsistency,...change}})),
    {inconsistency:null},{question,no_model:true},{manual:true,parent_id:'another'},{patch:'PRIVATE_LINE'},
    {attempt:0},{state:'cancelled'},{usage:{...task.usage,input:1}},{artifact:'b'.repeat(64)},
    {model_calls:[{finish:'refused',elapsed_ms:2,required:100,limit:90,out_limit:10}]},
    {no_model:true,conflict:{function:'postage',args:[1,1],primary_line:5,primary_expected:13,regression_line:3,regression_expected:10}},
    {checks:[{...primary,diagnostic:{kind:'test_error',line:6}},guard]},
    {checks:[{...primary,diagnostic:{kind:'assertion'}},guard]},
    {checks:[primary,{...guard,passed:false}]},{checks:[primary]},
    {checks:[primary,guard,{...primary,stage:'candidate'}]},
  ]
  for(const delta of bad){
    await showQuestion(page,{...task,...delta})
    await page.getByText(/incompatible response/).waitFor()
    assert.equal(await page.locator('.testConflict').count(),0)
    assert.doesNotMatch(await page.locator('body').innerText(),/PRIVATE_LINE|postage\(1, 1\)/)
    await showQuestion(page,original)
    await page.getByRole('alert').waitFor({state:'hidden'})
  }
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create'])
  await showQuestion(page,task)
  await button(page,'Review test in a new draft').click()
  const dialog=page.getByRole('dialog')
  await dialog.locator('.savedLineLinks').waitFor()
  await showQuestion(page,{...task,inconsistency:{...task.inconsistency,other_expected:11}})
  await dialog.getByRole('alert').waitFor()
  assert.equal(await dialog.locator('.savedLineLinks,.savedTest').count(),0)
  assert.equal(await modalButton(page,'Use in new draft').count(),0)
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot'])
  assert.deepEqual(errors,[])
})

async function verifyExpectationDraft(page,task,testCode,revision,he=false){
  const dialog=page.getByRole('dialog')
  const row=dialog.locator('.stagedReview details.comparisonRow')
  assert.equal(await row.count(),1)
  await row.locator('summary').click()
  const versions=row.locator('.comparisonVersion pre')
  await versions.last().waitFor()
  assert.deepEqual(await versions.allTextContents(),[testCode,revision])
  assert.deepEqual(await row.locator('.comparisonVersion small bdi').allTextContents(),['CRLF','CRLF'])
  await modalButton(page,he?'העברה לטיוטה חדשה':'Use in new draft').click()
  await dialog.waitFor({state:'hidden'})
  await page.waitForFunction(()=>!window.editorGuard)
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot'])
  await button(page,he?'יצירת משימה':'Create task').click()
  await button(page,he?'סקירת הרשאות':'Review permissions').waitFor()
  const commands=await editCommands(page)
  assert.deepEqual(commands.map(m=>m.op),['create','snapshot','create'])
  assert.equal(commands[0].input.test,testCode)
  assert.deepEqual(commands[2].input,{...commands[0].input,test:revision})
  assert.equal(commands[2].no_model,task.no_model)
  assert.deepEqual(commands[2].revision,revisionRef(task))
  assert.deepEqual(await page.evaluate(()=>window.testData.tasks[1]),task)
  assert.equal(await page.evaluate(()=>window.testData.tasks[0].state),'draft')
}

test('inline expectation accepts only an explicit matching integer and stages the exact multiline edit',async t=>{
  const {page,errors}=await browserPage(t)
  const {task,testCode}=await sameTestFixture(page,{inline:true})
  await showQuestion(page,task)
  await button(page,'Review test in a new draft').click()
  const dialog=page.getByRole('dialog')
  const editor=dialog.locator('.expectationEditor')
  const input=editor.locator('input[type=text]')
  const links=dialog.locator('.savedLineLinks button')
  const upload=dialog.locator('.savedCheck input[type=file]')
  const apply=modalButton(page,'Use in new draft')
  assert.equal(await input.inputValue(),'')
  assert.equal(await links.first().getAttribute('aria-pressed'),'true')
  assert.equal(await dialog.locator('.savedLiteral').textContent(),'13')
  assert.equal(await dialog.locator('.savedAssertions').textContent(),testCode.replaceAll('\r\n','\n'))
  assert.equal(await dialog.locator('.stagedReview').count(),0)
  assert.ok(await apply.isEnabled()&&await upload.isEnabled())
  for(const value of ['13','11','-0','010','+10','10.0','1e1',' 10','10 ','9007199254740992','10)']){
    await input.fill(value)
    assert.ok(await apply.isDisabled(),value)
    assert.ok(await upload.isDisabled()&&await links.last().isDisabled(),value)
    assert.equal(await dialog.locator('.stagedReview').count(),0,value)
  }
  await editor.locator('button').click()
  assert.equal(await input.inputValue(),'')
  await page.waitForFunction(()=>!window.editorGuard)
  assert.ok(await upload.isEnabled()&&await links.last().isEnabled())
  await input.fill('10')
  await dialog.locator('.stagedReview').waitFor()
  await input.fill('10 ')
  assert.ok(await apply.isDisabled())
  assert.equal(await dialog.locator('.stagedReview').count(),0)
  await input.fill('10')
  await page.waitForFunction(()=>window.editorGuard)
  assert.ok(await apply.isEnabled()&&await upload.isDisabled()&&await links.last().isDisabled())
  assert.match(await editor.locator('pre').innerText(),/\b10\b/)
  await editor.evaluate(el=>el.scrollIntoView({block:'center'}))
  await capture(page,'inline-expectation-en')
  await verifyExpectationDraft(page,task,testCode,testCode.replace('\r\n  13\r\n','\r\n  10\r\n'))
  assert.deepEqual(errors,[])
})

test('inline expectation edits the other assertion with a negative number in Hebrew at 320px',async t=>{
  const {page,errors}=await browserPage(t)
  const {task,testCode,other}=await sameTestFixture(page,{inline:true,tree:true,noModel:true,earlier:true})
  await showQuestion(page,task)
  await button(page,'Review test in a new draft').waitFor()
  await button(page,'Interface language').click()
  await page.setViewportSize({width:320,height:700})
  await button(page,'סקירת הבדיקה בטיוטה חדשה').click()
  const dialog=page.getByRole('dialog')
  const links=dialog.locator('.savedLineLinks button')
  const editor=dialog.locator('.expectationEditor')
  const input=editor.locator('input[type=text]')
  assert.equal(await input.inputValue(),'')
  await links.last().press('Enter')
  assert.equal(await links.last().getAttribute('aria-pressed'),'true')
  assert.equal(await input.inputValue(),'')
  assert.equal(await dialog.locator('.stagedReview').count(),0)
  assert.equal(await dialog.locator('.savedLiteral').textContent(),'10')
  assert.equal(await dialog.locator('.savedAssertions').textContent(),testCode.replaceAll('\r\n','\n'))
  await input.fill('-137')
  await dialog.locator('.stagedReview').waitFor()
  assert.equal(await input.evaluate(el=>getComputedStyle(el).direction),'ltr')
  assert.ok(await links.first().isDisabled())
  assert.ok(await dialog.locator('.savedCheck').first().locator('input[type=file]').isDisabled())
  const replacement=other.replace(', 10)',', -137)')
  assert.ok((await editor.locator('pre').textContent()).includes(replacement))
  await editor.evaluate(el=>el.scrollIntoView({block:'center'}))
  await fits(page)
  assert.ok(await editor.evaluate(el=>[el,...el.querySelectorAll('input,button,pre')].every(node=>{
    const r=node.getBoundingClientRect()
    return r.left>=0&&r.right<=innerWidth+1&&node.scrollWidth<=node.clientWidth+1
  })))
  await capture(page,'inline-expectation-he-320')
  await verifyExpectationDraft(page,task,testCode,testCode.replace(other,replacement),true)
  assert.deepEqual(errors,[])
})

test('inline expectation keeps legacy snapshots read-only and protects partial edits without WebCrypto',async t=>{
  const {page,errors}=await browserPage(t)
  const {task}=await sameTestFixture(page,{inline:true})
  const {expectation_sites,...legacy}=task
  await showQuestion(page,{...legacy,title:'Legacy failure'})
  const open=button(page,'Review test in a new draft')
  await open.click()
  const dialog=page.getByRole('dialog')
  const input=dialog.locator('.expectationEditor input')
  await dialog.locator('.savedLineLinks').waitFor()
  assert.equal(await input.count(),0)
  assert.ok(await dialog.locator('.savedCheck input[type=file]').isEnabled())
  await modalButton(page,'Cancel').click()
  await page.evaluate(()=>{Object.defineProperty(window.crypto,'subtle',{configurable:true,value:undefined})})
  await showQuestion(page,task)
  await page.locator('.taskHead h1').filter({hasText:task.title}).waitFor()
  await open.click()
  await input.fill('-')
  await page.waitForFunction(()=>window.editorGuard)
  await page.keyboard.press('Escape')
  await modalButton(page,'Keep editing').click()
  assert.equal(await input.inputValue(),'-')
  await input.fill('10')
  await dialog.locator('.stagedReview').waitFor()
  await page.evaluate(()=>window.dispatchEvent(new Event('souldex-close-copy')))
  await modalButton(page,'Discard file changes').click()
  await dialog.waitFor({state:'hidden'})
  await page.waitForFunction(()=>!window.editorGuard)
  assert.equal(await page.locator('.composer textarea').inputValue(),'')
  await open.click()
  assert.equal(await input.inputValue(),'')
  assert.equal(await dialog.locator('.stagedReview').count(),0)
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','snapshot','snapshot','snapshot'])
  assert.deepEqual(errors,[])
})

test('inline expectation rejects malformed sites, mismatched bytes and stale addresses without applying a change',async t=>{
  const {page,errors}=await browserPage(t)
  const {task}=await sameTestFixture(page,{inline:true})
  const original=await page.evaluate(()=>window.testData.tasks[0])
  const sites=task.expectation_sites
  const invalid=[
    {inconsistency:undefined},{expectation_sites:null},{expectation_sites:{}},
    ...[{primary:-1},{other:16384},{primary:3.5},{other:String(sites.other)},
      {primary:sites.other},{primary:sites.other-1},{primary:sites.other,other:sites.primary},
      {test_sha256:'A'.repeat(64)},{test_sha256:'f'.repeat(63)},{detail:'PRIVATE_TEST_DATA'}]
      .map(delta=>({expectation_sites:{...sites,...delta}})),
  ]
  for(const delta of invalid){
    await showQuestion(page,{...task,...delta})
    await page.getByText(/incompatible response/).waitFor()
    assert.equal(await page.locator('.sameTestConflict,.expectationEditor').count(),0)
    assert.doesNotMatch(await page.locator('body').innerText(),/PRIVATE_TEST_DATA|דמי משלוח/)
    await showQuestion(page,original)
    await page.getByRole('alert').waitFor({state:'hidden'})
  }
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create'])
  const dialog=page.getByRole('dialog')
  const open=button(page,'Review test in a new draft')
  for(const delta of [{test_sha256:'f'.repeat(64)},{primary:sites.primary+1},{other:sites.other-1}]){
    await showQuestion(page,{...task,expectation_sites:{...sites,...delta}})
    await open.click()
    await dialog.getByRole('alert').waitFor()
    assert.equal(await dialog.locator('.expectationEditor,.savedTest,.stagedReview').count(),0)
    assert.equal(await modalButton(page,'Use in new draft').count(),0)
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
    await showQuestion(page,original)
    await open.waitFor({state:'hidden'})
  }
  await showQuestion(page,task)
  await page.evaluate(()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke=async(name,args)=>{
      const reply=await invoke(name,args)
      if(args?.message?.op==='snapshot'){
        if(window.badSites==='omitted')delete reply.saved_input.expectation_sites
        if(window.badSites==='different')reply.saved_input.expectation_sites.test_sha256='e'.repeat(64)
      }
      return reply
    }
  })
  for(const kind of ['omitted','different']){
    await page.evaluate(kind=>{window.badSites=kind},kind)
    await open.click()
    await dialog.getByRole('alert').waitFor()
    assert.equal(await dialog.locator('.expectationEditor,.savedTest').count(),0)
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
  }
  await page.evaluate(()=>{delete window.badSites})
  await open.click()
  await dialog.locator('.expectationEditor input').fill('10')
  await dialog.locator('.stagedReview').waitFor()
  await showQuestion(page,{...task,expectation_sites:{...sites,other:sites.other-1}})
  await dialog.getByRole('alert').waitFor()
  assert.equal(await dialog.locator('.expectationEditor,.savedTest,.stagedReview').count(),0)
  assert.equal(await modalButton(page,'Use in new draft').count(),0)
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create',...Array(6).fill('snapshot')])
  assert.deepEqual(errors,[])
})

test('conflict navigation reaches change 101 and returns to an off-page requesting task without rereading patches',async t=>{
  const {page,errors}=await browserPage(t)
  const parent=await prepareConflictEvidence(page)
  await page.evaluate(()=>{
    const data=window.testData
    const request=data.tasks.shift()
    const seed=data.tasks[0]
    for(let n=3;n<=101;n++){
      const id='archive-'+n
      const artifact=n.toString(16).padStart(64,'0')
      const created=seed.created-n
      data.tasks.push({...seed,id,artifact,created,title:'Archived adjustment '+n,
        patch:seed.patch.replace('n + offset','n + offset + '+n),
        events:[{at:created,kind:'evidence',detail:'Archived proof '+n}]})
      data.memory.push({...data.memory[0],id:n.toString(16).padStart(24,'0'),task_id:id,artifact})
    }
    // Both the requester and change 101 are outside the 40 recent tasks.
    data.tasks.push(request)
    window.dispatchEvent(new Event('focus'))
  })
  const recent=page.locator('.recent')
  await recent.getByText('Archived adjustment 40',{exact:true}).waitFor()
  assert.equal(await recent.getByText('Archived adjustment 101',{exact:true}).count(),0)
  const dialog=page.getByRole('dialog')
  const find=button(page,'Find a previous fix')
  const inspect=modalButton(page,'Compare earlier changes')
  await find.click()
  await inspect.click()
  const first=dialog.getByRole('textbox',{name:'First change'})
  const compare=modalButton(page,'Compare')
  await first.fill('102')
  assert(await compare.isDisabled())
  await first.fill('101')
  await compare.click()
  await dialog.getByText('Archived adjustment 101',{exact:true}).waitFor()
  assert.deepEqual(await dialog.locator('.choiceTitle').allTextContents(),['Archived adjustment 101','Other adjustment'])
  await modalButton(page,'Open evidence for change 101').click()
  await page.locator('.evidence').getByText('Archived proof 101',{exact:true}).waitFor()
  assert.equal(await tab(page,'Evidence').getAttribute('aria-selected'),'true')
  assert.equal(await recent.getByText(parent.title,{exact:true}).count(),0)
  await button(page,'Back to requesting task').click()
  await page.locator('.taskHead h1').getByText(parent.title,{exact:true}).waitFor()
  await find.waitFor()
  assert.equal(await dialog.count(),0)
  assert.equal(await page.locator('.conflictChoices,.choiceSource').count(),0)
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','recall','conflicts','conflicts'])
  await find.click()
  await inspect.waitFor()
  assert.equal(await dialog.locator('.diff,.conflictChoices').count(),0)
  assert.equal((await editCommands(page)).filter(m=>m.op==='conflicts').length,2)
  await inspect.click()
  await dialog.getByText('Earlier verified adjustment',{exact:true}).waitFor()
  const reads=(await editCommands(page)).filter(m=>m.op==='conflicts')
  assert.deepEqual(reads.map(m=>m.pair),[[1,2],[101,2],[1,2]])
  assert(reads.every(m=>m.id===parent.id&&m.count===101))
  assert.match(reads[1].commitment,/^[a-f0-9]{64}$/)
  assert.equal(reads[2].commitment,undefined)
  assert.equal(await first.inputValue(),'1')
  assert.doesNotMatch(await dialog.textContent(),/Archived adjustment 101/)
  assert.deepEqual(errors,[])
})

test('conflict navigation drops a delayed follow-up after dismissal and reopening the same comparison',async t=>{
  const {page,errors}=await browserPage(t)
  await prepareConflictEvidence(page,true)
  await page.evaluate(()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke=async(name,args)=>{
      const response=await invoke(name,args)
      if(args?.message?.op==='conflicts'&&args.message.commitment){
        return new Promise(resolve=>{window.releaseFollowup=()=>resolve(response)})
      }
      return response
    }
  })
  const dialog=page.getByRole('dialog')
  const open=async()=>{
    await button(page,'Find a previous fix').click()
    await modalButton(page,'Compare earlier changes').click()
    await dialog.getByText('Earlier verified adjustment',{exact:true}).waitFor()
  }
  await open()
  const first=dialog.getByRole('combobox',{name:'First change'})
  await first.selectOption('3')
  await modalButton(page,'Compare').click()
  await page.waitForFunction(()=>!!window.releaseFollowup)
  assert.equal(await dialog.locator('.diff,.choiceSource').count(),0)
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  await open()
  await page.evaluate(async()=>{
    window.releaseFollowup()
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
  })
  assert.deepEqual(await dialog.locator('.choiceTitle').allTextContents(),['Earlier verified adjustment','Other adjustment'])
  assert.equal(await first.inputValue(),'1')
  assert.doesNotMatch(await dialog.textContent(),/Oldest adjustment|Number\(offset\)/)
  assert.deepEqual((await editCommands(page)).filter(m=>m.op==='conflicts').map(m=>m.pair),[[1,2],[3,2],[1,2]])
  assert.deepEqual(errors,[])
})

test('conflict navigation invalidates a visible cancelled origin on an ordinary idle poll',async t=>{
  const {page,errors}=await browserPage(t)
  // Install before mounting the named workspace so its actual idle poll can
  // fire without a manual refresh, visibility change or window focus event.
  await page.clock.install()
  await page.reload()
  const task=await prepareConflictEvidence(page,true)
  await button(page,'Find a previous fix').click()
  await modalButton(page,'Compare earlier changes').click()
  const dialog=page.getByRole('dialog')
  await dialog.getByRole('combobox',{name:'First change'}).selectOption('3')
  await modalButton(page,'Compare').click()
  await dialog.getByText('Oldest adjustment',{exact:true}).waitFor()
  const start=await page.evaluate(()=>{
    const row=window.testData.tasks.find(t=>t.id==='third')
    row.state='cancelled'
    row.patch=''
    return window.views.length
  })
  await page.clock.fastForward(10001)
  await page.waitForFunction(([index,id])=>window.views.slice(index).some(v=>v.op==='list'&&v.focus===id),[start,task.id])
  await invalidConflict(page)
  const calls=await editCommands(page)
  assert.deepEqual(calls.filter(m=>m.op!=='conflict_status').map(m=>m.op),['create','recall','conflicts','conflicts'])
  assert.ok(calls.filter(m=>m.op==='conflict_status').length<=1)
  assert.deepEqual(errors,[])
})

async function openOffPageConflict(page,he=false){
  await page.clock.install()
  await page.reload()
  const task=await prepareConflictEvidence(page)
  if(he){
    await button(page,'Interface language').click()
    await page.setViewportSize({width:320,height:700})
  }
  await page.evaluate(()=>{
    const data=window.testData
    const seed=data.tasks[1]
    for(let i=0;i<43;i++){
      data.memory.unshift({id:'new-note-'+i,text:'Unrelated note '+i,source:'user'})
      data.tasks.splice(1,0,{...seed,id:'new-task-'+i,target:'other.ts',title:'Unrelated record '+i})
    }
  })
  await button(page,he?'חיפוש תיקון קודם':'Find a previous fix').click()
  await modalButton(page,he?'השוואת שינויים קודמים':'Compare earlier changes').click()
  await page.locator('.conflictChoice').nth(1).waitFor()
  return task
}

for(const he of [true,false])test('conflict status expires a replaced off-page proof without reading another patch '+(he?'he':'en'),async t=>{
  const {page,errors}=await browserPage(t)
  const task=await openOffPageConflict(page,he)
  await page.clock.fastForward(10001)
  await page.waitForFunction(()=>window.calls.some(m=>m.op==='conflict_status'))
  assert.equal(await page.locator('.conflictChoice').count(),2)
  const status=(await editCommands(page)).at(-1)
  const {commitment,...scope}=status
  assert.match(commitment,/^[a-f0-9]{64}$/)
  assert.deepEqual(scope,{op:'conflict_status',id:task.id,digest:task.base,state:task.state,attempt:task.attempt,count:2,pair:[1,2]})
  await page.evaluate(()=>{
    const proof=window.testData.memory.find(f=>f.task_id==='second')
    proof.id='6'.repeat(24)
  })
  await page.clock.fastForward(10001)
  await page.getByRole('dialog').getByRole('alert').first().waitFor()
  await fits(page)
  const dialog=page.getByRole('dialog')
  assert.equal(await dialog.locator('.conflictChoices,.diff,.choiceSource').count(),0)
  await capture(page,he?'expired-pair-he-320':'expired-pair-en')
  await modalButton(page,he?'רענון התיקונים':'Refresh matches').click()
  await modalButton(page,he?'השוואת שינויים קודמים':'Compare earlier changes').waitFor()
  assert.equal(await dialog.locator('.diff').count(),0)
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  await page.clock.fastForward(20001)
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create','recall','conflicts','conflict_status','conflict_status','recall'])
  assert.deepEqual(errors,[])
})

test('conflict status rejects malformed receipts and unexpected data',async t=>{
  const {page,errors}=await browserPage(t)
  await openOffPageConflict(page)
  await page.evaluate(()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke=async(name,args)=>{
      const result=await invoke(name,args)
      if(args?.message?.op!=='conflict_status')return result
      const row=result.conflict_status
      switch(window.badStatus){
        case 'scope':result.workspace='local';break
        case 'order':row.pair.reverse();break
        case 'count':row.count++;break
        case 'revision':row.attempt++;break
        case 'pin':row.commitment='0'.repeat(64);break
        case 'leak':row.preview='PRIVATE_REPLY';break
        case 'extra':result.tasks=[];break
        default:throw Error('bad fixture')
      }
      return result
    }
  })
  for(const kind of ['scope','order','count','revision','pin','leak','extra']){
    if(kind!=='scope'){
      await button(page,'Find a previous fix').click()
      await modalButton(page,'Compare earlier changes').click()
      await page.locator('.conflictChoice').nth(1).waitFor()
    }
    await page.evaluate(kind=>window.badStatus=kind,kind)
    await page.clock.fastForward(10001)
    await invalidConflict(page)
  }
  assert.equal((await editCommands(page)).filter(m=>m.op==='conflict_status').length,7)
  assert.deepEqual(errors,[])
})

test('conflict status timeout closes the old preview and late failure cannot expire the next one',async t=>{
  const {page,errors}=await browserPage(t)
  await openOffPageConflict(page)
  await page.evaluate(()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke=async(name,args)=>{
      const result=await invoke(name,args)
      if(args?.message?.op==='conflict_status'&&!window.lateStatus){
        await new Promise(resolve=>{window.lateStatus=resolve})
        throw Error('PRIVATE_REPLY')
      }
      return result
    }
  })
  await page.clock.fastForward(10001)
  await page.waitForFunction(()=>!!window.lateStatus)
  await page.clock.fastForward(5001)
  await invalidConflict(page)
  await button(page,'Find a previous fix').click()
  await modalButton(page,'Compare earlier changes').click()
  await page.locator('.conflictChoice').nth(1).waitFor()
  await page.evaluate(()=>window.lateStatus())
  await page.clock.fastForward(10001)
  await page.waitForFunction(()=>window.calls.filter(m=>m.op==='conflict_status').length===2)
  assert.equal(await page.locator('.conflictChoice').count(),2)
  assert.equal(await page.getByRole('dialog').getByRole('alert').count(),0)
  assert.deepEqual(errors,[])
})

for(const he of [false,true])test('filename workflow starts with real bilingual examples and separate approval '+(he?'he':'en'),async t=>{
  const {page,errors}=await browserPage(t)
  await page.getByText('Test runtime').waitFor()
  if(he){
    await button(page,'Interface language').click()
    await page.setViewportSize({width:320,height:640})
  }
  const load=button(page,he?'טעינת דוגמת שמות הקבצים':'Load the filenames example')
  const draft=page.locator('.composer textarea')
  await draft.fill('Existing text')
  assert.equal(await load.count(),0)
  await draft.clear()
  await load.waitFor()
  await button(page,he?'טעינת דוגמת האחוזים':'Load the percentage example').focus()
  await page.keyboard.press('Tab')
  assert(await load.evaluate(b=>document.activeElement===b))
  await fits(page)
  await capture(page,he?'filenames-choices-he-320':'filenames-choices-en')
  await page.keyboard.press('Enter')
  await button(page,he?'ללא מודל':'No model').waitFor()
  const goal=await draft.inputValue()
  assert.match(goal,he?/שם הקובץ.*סיומת.*קווים תחתונים/:/filename.*extension.*underscores/)
  assert.deepEqual(await editCommands(page),[])
  assert.equal(await page.locator('.attachment bdi').innerText(),'filenames.ts')
  await fits(page)
  await button(page,he?'יצירת משימה':'Create task').click()
  await button(page,he?'סקירת הרשאות':'Review permissions').click()
  const dialog=page.getByRole('dialog')
  await dialog.getByText('filenames.test.ts',{exact:true}).first().waitFor()
  const permission=await dialog.innerText()
  assert.match(permission,he?/לא יופעל מודל/:/No model will run/)
  const [source,test]=await Promise.all(['filenames.ts','filenames.test.ts'].map(file=>
    readFile(new URL('../../../examples/repair/filenames/'+file,import.meta.url),'utf8')))
  assert.deepEqual(await editCommands(page),[{
    op:'create',goal,locale:he?'he':'en',no_model:true,
    input:{target:'filenames.ts',source,test_name:'filenames.test.ts',test},
  }])
  await fits(page)
  await capture(page,he?'filenames-permission-he-320':'filenames-permission-en')
  assert.deepEqual(errors,[])
})

async function filenameLesson(page){
  await page.getByText('Test runtime').waitFor()
  await button(page,'Load the filenames example').click()
  const draft=page.locator('.composer textarea')
  const all=await draft.inputValue()
  const practice=button(page,'Try an incomplete test')
  await practice.click()
  await page.locator('.fixture').getByText('choices.test.ts',{exact:true}).waitFor()
  const partial=await draft.inputValue()
  assert.notEqual(all,partial)
  await button(page,'Use the complete test').click()
  assert.equal(await draft.inputValue(),all)
  await practice.click()
  assert.equal(await draft.inputValue(),partial)
  await draft.fill('Personal edit')
  assert.equal(await button(page,'Use the complete test').count(),0)
  await draft.fill(partial)
  assert.deepEqual(await editCommands(page),[])
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  const original=await page.evaluate(()=>window.testData.tasks[0])
  const [source,test]=await Promise.all(['filenames.ts','choices.test.ts'].map(name=>
    readFile(new URL('../../../examples/repair/filenames/'+name,import.meta.url),'utf8')))
  const created=(await editCommands(page))[0]
  assert.deepEqual(created.input,{target:'filenames.ts',test_name:'choices.test.ts',source,test})
  assert.equal(created.no_model,true)
  return {original,test,task:{...original,state:'failed',attempt:1,
    checks:[{stage:'baseline',test_name:'choices.test.ts',passed:false,cpu_ms:8,diagnostic:{kind:'assertion',line:4}}],
    question:{kind:'filename',function:'documentName',callee:'documentName',assertion:'assert.equal',
      examples:6,primary_line:4,rules:2,probe:'Report_Q2.pdf',answers:['Report Q2','Report_Q2']},
    events:[{kind:'failed',at:1732169209,detail:'No edit proposed.'}],
    usage:{input:0,output:0,cpu_ms:8,elapsed_ms:92,peak_bytes:1700000}}}
}

for(const he of [false,true])test('filename teaching selects a literal and preserves the original '+(he?'he':'en'),async t=>{
  const {page,errors}=await browserPage(t)
  const {task,test}=await filenameLesson(page)
  await showQuestion(page,task)
  if(he){
    await button(page,'Interface language').click()
    await page.setViewportSize({width:320,height:720})
  }
  const card=page.locator('#pane .exampleQuestion')
  await card.waitFor()
  assert.equal(await card.locator('code').innerText(),'documentName("Report_Q2.pdf")')
  await button(card,he?'הוספת דוגמה':'Add an example').click()
  const modal=page.getByRole('dialog')
  const apply=modalButton(page,he?'העברה לטיוטה חדשה':'Use in new draft')
  await modal.locator('.filenameAnswers').waitFor()
  assert.equal(await modal.locator('.projectExamples').count(),0)
  assert.equal(await modal.getByRole('radio').count(),2)
  assert.equal(await modal.locator('input:checked').count(),0)
  assert.ok(await apply.isDisabled())
  await modal.locator('input[value="Report_Q2"]').focus()
  await page.keyboard.press('Space')
  await modal.locator('.examplePreview').waitFor()
  const line='assert.equal(documentName("Report_Q2.pdf"), "Report_Q2")'
  assert.equal(await modal.locator('.examplePreview code').textContent(),line)
  assert.ok(await apply.isEnabled())
  await fits(page)
  await modal.locator('.filenameAnswers').evaluate(el=>el.scrollIntoView({block:'center'}))
  await capture(page,he?'filenames-lesson-he-320':'filenames-lesson-en')
  await apply.click()
  await button(page,he?'יצירת משימה':'Create task').click()
  await button(page,he?'סקירת הרשאות':'Review permissions').click()
  const commands=await editCommands(page)
  assert.deepEqual(commands.map(m=>m.op),['create','snapshot','create'])
  assert.equal(commands[0].input.test,test)
  assert.equal(commands[2].input.test,test+line+'\n')
  assert.equal(commands[2].no_model,true)
  assert.equal(commands[2].revision.id,task.id)
  assert.deepEqual(errors,[])
})

test('filename teaching rejects changed scope and malformed or nonliteral options',async t=>{
  const {page,errors}=await browserPage(t)
  const {original,task}=await filenameLesson(page)
  for(const change of [
    {answers:['Report Q2','Report Q2']},{answers:['Report_Q2','Report Q2']},
    {answers:['Report Q2','private reply']},{answers:['A','B']},
    {answers:['Report Q2','Report_Q2','Report_Q2.pdf']},{rules:7},
    {extra:['Report_Q2.pdf']},{probe:'private reply'},{examples:64},
    {callee:'eval'},{assertion:'check.deepEqual'},{primary_line:5},
  ]){
    await showQuestion(page,{...task,question:{...task.question,...change}})
    await page.getByText(/incompatible response/).waitFor()
    assert.doesNotMatch(await page.locator('body').innerText(),/private reply/)
    await showQuestion(page,original)
    await page.getByRole('alert').waitFor({state:'hidden'})
  }
  assert.deepEqual((await editCommands(page)).map(m=>m.op),['create'])
  assert.deepEqual(errors,[])
})

async function projectExampleDialog(page,he=false) {
  await page.getByText('Test runtime').waitFor()
  await createProject(page,'Documents')
  const {task,test}=await filenameLesson(page)
  await showQuestion(page,task)
  if(he)await button(page,'Interface language').click()
  const modal=page.getByRole('dialog')
  await button(page.locator('#pane .exampleQuestion'),he?'הוספת דוגמה':'Add an example').click()
  const check=modalButton(page,he?'בדיקת דוגמאות מהפרויקט':'Check project examples')
  await check.waitFor()
  const workspace=await page.evaluate(()=>window.testData.workspace)
  await page.evaluate(()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke
    window.evidenceCalls=[]
    window.__TAURI_INTERNALS__.invoke=async(name,args)=>{
      if(name!=='request'||args?.message?.op!=='filename_hint')return invoke(name,args)
      window.evidenceCalls.push(structuredClone(args))
      if(window.holdLookup)return new Promise(resolve=>window.releaseLookup=resolve)
      return structuredClone(window.hintReply)
    }
  })
  const match={answer:'Report Q2',origin:'1'.repeat(24),artifact:'c'.repeat(64),function:'prettyName',examples:6}
  const {id,base:digest,attempt,state}=task
  const scope={id,digest,attempt,state}
  const hint={...scope,probe:task.question.probe,matches:[match]}
  const wrap=filename_hint=>({ok:true,workspace,filename_hint})
  const respond=value=>page.evaluate(v=>window.hintReply=v,value)
  const refresh=modalButton(page,he?'בדיקה חוזרת':'Check again')
  const panel=modal.locator('.projectExamples')
  return {task,test,workspace,scope,modal,check,panel,match,hint,wrap,respond,refresh}
}

for(const he of [false,true])test('project examples are optional, explain conflicting answers and never select one '+(he?'he':'en'),async t=>{
  const {page,errors}=await browserPage(t)
  const {test,workspace,scope,modal,check,panel,match,hint,wrap,respond,refresh}=await projectExampleDialog(page,he)
  if(he)await page.setViewportSize({width:320,height:720})
  assert.equal(await page.evaluate(()=>window.evidenceCalls.length),0)
  await respond(wrap(hint))
  await check.click()
  await panel.getByText(he?'דוגמה קודמת':'Earlier example',{exact:true}).waitFor()
  assert.deepEqual(await page.evaluate(()=>window.evidenceCalls),[
    {workspace,view:{focus:scope.id},message:{op:'filename_hint',...scope}}])
  assert.equal(await panel.locator('code').innerText(),'prettyName("Report_Q2.pdf") → "Report Q2"')
  assert.equal(await modal.locator('input:checked').count(),0)
  const apply=modalButton(page,he?'העברה לטיוטה חדשה':'Use in new draft')
  assert.ok(await apply.isDisabled())
  await capture(page,he?'project-example-he-320':'project-example-en')
  await panel.locator('summary').click()
  assert.ok((await panel.innerText()).includes(match.origin))
  await fits(page)
  const other={...match,answer:'Report_Q2',function:'otherName',origin:'2'.repeat(24),artifact:'d'.repeat(64)}
  await respond(wrap({...hint,matches:[match,other]}))
  await refresh.click()
  await panel.getByText(he?'דוגמאות סותרות':'Conflicting examples',{exact:true}).waitFor()
  assert.equal(await panel.locator('code').count(),2)
  assert.equal(await modal.locator('input:checked').count(),0)
  assert.ok(await apply.isDisabled())
  await panel.scrollIntoViewIfNeeded()
  await capture(page,he?'project-conflict-he-320':'project-conflict-en')
  await fits(page)
  await modal.locator('input[value="Report_Q2"]').check()
  await respond(wrap({...hint,matches:[]}))
  await refresh.click()
  await panel.getByText(he?'לא נמצאו דוגמאות מתאימות':'No matching examples',{exact:true}).waitFor()
  assert.equal(await panel.locator('code').count(),0)
  assert.ok(await modal.locator('input[value="Report_Q2"]').isChecked())
  await apply.click()
  await button(page,he?'יצירת משימה':'Create task').click()
  await page.waitForFunction(()=>window.calls.filter(m=>m.op==='create').length===2)
  const commands=await editCommands(page)
  assert.deepEqual(commands.map(m=>m.op),['create','snapshot','create'])
  const next=commands.at(-1)
  assert.equal(next.input.test,test+'assert.equal(documentName("Report_Q2.pdf"), "Report_Q2")\n')
  assert.equal(next.revision.id,scope.id)
  assert.doesNotMatch(JSON.stringify(next),/1{24}|prettyName|otherName|2{24}/)
  assert.deepEqual(errors,[])
})

test('project examples reject malformed private responses and late disclosures',async t=>{
  const {page,errors}=await browserPage(t)
  const {task,modal,check,panel,match,hint,wrap,respond,refresh}=await projectExampleDialog(page)
  const mutations=[{origin:task.id},{origin:'old/name'},{origin:'short'},{function:'eval'},{function:'x();'},
    {answer:'private body'},{examples:0},{examples:129},{artifact:'bad'},{ticket:'unexpected'}]
  for(const [i,reply] of [
    {ok:true,workspace:'local',filename_hint:hint},{...wrap(hint),tasks:[]},
    ...[{digest:'b'.repeat(64)},{id:'another'},{state:'paused'},{attempt:2},{probe:'ReadMe.txt'},
      {matches:[match,match]},{matches:[match,{...match,answer:'Report_Q2'}]},
      {matches:[{...match,answer:'Report_Q2',origin:'3'.repeat(24)},match]},
      ...mutations.map(bad=>({matches:[{...match,...bad}]}))].map(fields=>wrap({...hint,...fields}))
  ].entries()){
    await respond(reply)
    await (i?refresh:check).click()
    await panel.getByRole('alert').waitFor()
    assert.equal(await panel.locator('code').count(),0)
    assert.doesNotMatch(await modal.innerText(),/private body|prettyName/)
  }
  await respond(wrap(hint))
  await refresh.click()
  await panel.locator('code').waitFor()
  await page.evaluate(()=>window.dispatchEvent(new Event('blur')))
  await panel.locator('code').waitFor({state:'detached'})
  await page.evaluate(()=>window.holdLookup=true)
  await refresh.click()
  await page.waitForFunction(()=>!!window.releaseLookup)
  await modalButton(page,'Cancel').click()
  await button(page.locator('#pane .exampleQuestion'),'Add an example').click()
  await check.waitFor()
  await page.evaluate(data=>window.releaseLookup(data),wrap(hint))
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
  assert.equal(await panel.locator('code').count(),0)
  assert.ok(await check.isEnabled())
  assert.deepEqual(errors,[])
})

async function listEvidenceDialog(page,he=false){
  await page.getByText('Test runtime').waitFor()
  await createProject(page,'Labels')
  await button(page,'Load the labels example').click()
  const exercise=button(page,'Try an incomplete test')
  await exercise.click()
  const choices=await readFile('../../examples/repair/labels/choices.test.ts','utf8')
  const composer=page.locator('.composer textarea')
  const goal=await composer.inputValue()
  await button(page,'Use the complete test').click()
  assert.notEqual(await composer.inputValue(),goal)
  await exercise.click()
  await composer.fill(goal+' Preserve me')
  assert.equal(await button(page,'Use the complete test').count(),0)
  await composer.fill(goal)
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  const commands=await editCommands(page)
  assert.equal(commands[0].no_model,true)
  assert.deepEqual(commands[0].input,{source:labelsModule,test:choices,target:'labels.ts',test_name:'choices.test.ts'})
  const task=await page.evaluate(()=>{
    const task=window.testData.tasks[0]
    return {...task,state:'failed',attempt:1,
      checks:[{stage:'baseline',test_name:task.test_name,passed:false,cpu_ms:8,diagnostic:{kind:'assertion',line:4}}],
      question:{kind:'text_set',function:'uniqueLabels',callee:'uniqueLabels',assertion:'assert.deepEqual',
        examples:3,primary_line:4,probe:'empty',extra:['trim','nfc'],rules:8},
      events:[{kind:'failed',at:1732169209,detail:'Needs examples.'}],
      usage:{input:0,output:0,cpu_ms:8,elapsed_ms:92,peak_bytes:1700000}}
  })
  const workspace=await page.evaluate(()=>{
    const send=window.__TAURI_INTERNALS__.invoke
    window.evidenceCalls=[]
    window.__TAURI_INTERNALS__.invoke=(method,args)=>{
      if(method!=='request'||args?.message?.op!=='list_hint')return send(method,args)
      window.evidenceCalls.push(structuredClone(args))
      return Promise.resolve(structuredClone(window.ruleReply))
    }
    return window.testData.workspace
  })
  await showQuestion(page,task)
  if(he){
    await button(page,'Interface language').click()
    await page.setViewportSize({width:320,height:730})
  }
  await button(page.locator('#pane .exampleQuestion'),he?'הוספת דוגמאות':'Add examples').click()
  const dialog=page.getByRole('dialog')
  const panel=dialog.locator('.projectExamples')
  await panel.waitFor()
  assert.equal(await page.evaluate(()=>window.evidenceCalls.length),0)
  const match={answers:[true,true,true],origin:'1'.repeat(24),artifact:'c'.repeat(64),function:'priorLabels',examples:7}
  const {id,base:digest,state,attempt}=task
  const scope={id,digest,state,attempt}
  const hint={...scope,matches:[match],probes:['empty','trim','nfc'],excluded:null}
  const check=modalButton(page,he?'בדיקת דוגמאות מהפרויקט':'Check project examples')
  const refresh=modalButton(page,he?'בדיקה חוזרת':'Check again')
  const send=async(fields,first=false,envelope={})=>{
    await page.evaluate(data=>window.ruleReply=data,{ok:true,workspace,list_hint:{...hint,...fields},...envelope})
    await (first?check:refresh).click()
  }
  return {workspace,scope,task,choices,dialog,panel,match,send,apply:modalButton(page,he?'העברה לטיוטה חדשה':'Use in new draft')}
}

for(const he of [false,true])test('list evidence compares independent choices and exposes only current contradictory line '+(he?'he':'en'),async t=>{
  const {page,errors}=await browserPage(t)
  const {workspace,scope,choices,dialog,panel,match,send,apply}=await listEvidenceDialog(page,he)
  await send({},true)
  await panel.locator('.projectList').waitFor()
  assert.deepEqual(await page.evaluate(()=>window.evidenceCalls),[
    {workspace,view:{focus:scope.id},message:{op:'list_hint',...scope}}])
  assert.equal(await dialog.locator('input:checked').count(),0)
  assert.ok(await apply.isDisabled())
  assert.equal(await panel.locator('li').count(),3)
  await panel.evaluate(el=>el.scrollIntoView({block:'center'}))
  await capture(page,he?'list-transfer-he-320':'list-transfer-en')
  const alt={...match,answers:[false,true,false],origin:'2'.repeat(24),artifact:'d'.repeat(64),function:'otherLabels'}
  await send({matches:[alt,match],excluded:{role:'test',line:4}})
  await panel.locator('.ruleExcluded summary').click()
  assert.equal(await panel.locator('.ruleExcluded pre').textContent(),choices.split('\n')[3])
  assert.equal(await panel.locator('li').count(),6)
  const radios=dialog.getByRole('radio')
  assert.equal(await radios.count(),6)
  await radios.nth(0).check()
  assert.equal(await panel.locator('[data-match=true]').count(),1)
  assert.equal(await panel.locator('[data-diff=true]').count(),1)
  await radios.nth(3).check()
  await radios.nth(5).check()
  assert.equal(await panel.locator('[data-match=true]').count(),0)
  assert.equal(await panel.locator('[data-diff=true]').count(),2)
  assert.equal(await panel.getByRole('img',{name:he?'בחירה שונה':'Different choice'}).count(),2)
  assert.ok(await apply.isEnabled())
  await panel.evaluate(el=>el.scrollIntoView({block:'center'}))
  await capture(page,he?'list-divergence-he-320':'list-divergence-en')
  await fits(page)
  const selected='assert.deepEqual(uniqueLabels([""]), [""])\nassert.deepEqual(uniqueLabels([" A "]), ["A"])\n'+nfcLine+'\n'
  assert.equal(await dialog.locator('.examplePreview code').textContent(),selected.trim())
  await send({matches:[],excluded:null})
  await panel.getByText(he?'לא נמצאו דוגמאות מתאימות':'No matching examples',{exact:true}).waitFor()
  assert.equal(await dialog.locator('input:checked').count(),3)
  assert.equal(await panel.locator('.ruleExcluded').count(),0)
  await apply.click()
  await button(page,he?'יצירת משימה':'Create task').click()
  await page.waitForFunction(()=>window.calls.filter(m=>m.op==='create').length===2)
  const commands=await editCommands(page)
  assert.deepEqual(commands.map(m=>m.op),['create','snapshot','create'])
  assert.equal(commands.at(-1).input.test,choices+selected)
  assert.equal(commands.at(-1).revision.id,scope.id)
  assert.doesNotMatch(JSON.stringify(commands.at(-1)),/priorLabels|otherLabels|list_hint/)
  assert.deepEqual(errors,[])
})

test('list evidence withholds invalid vectors, changed bindings and private fields',async t=>{
  const {page,errors}=await browserPage(t)
  const {task,panel,match,send,apply}=await listEvidenceDialog(page)
  const bad=[
    {attempt:0},{state:'ready'},{digest:'d'.repeat(64)},{probes:['empty','nfc','trim']},
    {probes:['empty','trim','nfc','case']},{excluded:{role:'regression',line:4}},
    {excluded:{role:'test',line:3}},{excluded:{role:'test',line:200}},
    {excluded:{role:'test',line:4,raw:'private row'}},{matches:[match,match]},
    ...[{origin:task.id},{function:'eval'},{answers:[1,true,true]},{answers:[false]},
      {answers:[false,true,true,false]},{answer:'private answer'}].map(fields=>({matches:[{...match,...fields}]})),
    {matches:[match,{...match,origin:'2'.repeat(24),answers:[false,true,false]}]},
    {matches:[match,{...match,origin:'2'.repeat(24)}]},
  ]
  for(const [i,fields] of bad.entries()){
    await send(fields,!i)
    await panel.getByRole('alert').waitFor()
    assert.equal(await panel.locator('code,li,pre').count(),0)
    assert.doesNotMatch(await panel.innerText(),/private row|private answer|priorLabels/)
  }
  await send({},false,{filename_hint:{}})
  await panel.getByRole('alert').waitFor()
  await send({matches:[],excluded:{role:'test',line:5}})
  await panel.locator('.ruleExcluded').waitFor()
  assert.equal(await panel.locator('.projectRule').count(),0)
  assert.ok(await apply.isDisabled())
  await page.evaluate(()=>window.dispatchEvent(new Event('blur')))
  await panel.locator('.ruleExcluded').waitFor({state:'detached'})
  assert.deepEqual(errors,[])
})

async function mixedReader(page,task,workspace,codes){
  const {id,base:digest,state,attempt,question:q}=task
  const scope={id,digest,state,attempt}
  const valid={ok:true,workspace,list_choices:{...scope,probes:[q.probe,...(q.extra??[])],codes}}
  await page.evaluate(value=>{
    const request=window.__TAURI_INTERNALS__.invoke
    window.mixedRequests=[]
    window.mixedReply=value
    window.__TAURI_INTERNALS__.invoke=(method,args)=>{
      if(method!=='request'||args?.message?.op!=='list_choices')return request(method,args)
      window.mixedRequests.push(structuredClone(args))
      if(!window.mixedReply)return new Promise(resolve=>window.finishMixed=resolve)
      return Promise.resolve(structuredClone(window.mixedReply))
    }
  },valid)
  return {valid,scope}
}

const mixedLine=output=>'assert.deepEqual(uniqueLabels([""," A ","B","b","é","e\\u0301"]), '+output+')'

for(const he of [false,true])test('combined list accepts one literal across modules and preserves separate draft approval '+(he?'he':'en'),async t=>{
  const {page,errors}=await browserPage(t)
  const {workspace,scope,task,dialog,choices,send,match,panel,apply}=await listEvidenceDialog(page,he)
  const codes=[8,9,10,11,12,13,14,15]
  await mixedReader(page,task,workspace,codes)
  const open=modalButton(page,he?'השוואת תוצאות משולבות':'Compare combined results')
  const group=dialog.locator('.combinedChoices')
  await open.click()
  await group.waitFor()
  assert.deepEqual(await page.evaluate(()=>window.mixedRequests),[
    {workspace,view:{focus:scope.id},message:{op:'list_choices',...scope}}])
  assert.deepEqual(await group.getByRole('radio').evaluateAll(rows=>rows.map(r=>Number(r.value))),codes)
  assert.equal(await dialog.locator('input:checked').count(),0)
  assert.ok(await apply.isDisabled())
  await fits(page)
  await capture(page,he?'combined-choices-he-320':'combined-choices-en')
  await modalButton(page,he?'מענה בנפרד':'Answer separately').click()
  assert.equal(await dialog.getByRole('radio').count(),6)
  await open.click()
  await group.locator('input[value="8"]').check()
  assert.equal(await dialog.locator('.examplePreview code').textContent(),mixedLine('[""," A ","B","é","e\\u0301"]'))
  await send({},true)
  await panel.locator('.projectList').waitFor()
  assert.equal(await panel.locator('[data-diff=true]').count(),3)
  await group.locator('input[value="15"]').check()
  assert.equal(await panel.locator('[data-match=true]').count(),1)
  assert.ok(await apply.isEnabled())
  const line=mixedLine('["A","B","é"]')
  assert.deepEqual(await dialog.locator('mark').allTextContents(),[line])
  await dialog.locator('.examplePreview').evaluate(el=>el.scrollIntoView({block:'center'}))
  await fits(page)
  await capture(page,he?'combined-review-he-320':'combined-review-en')
  await apply.click()
  assert.deepEqual((await editCommands(page)).map(c=>c.op),['create','snapshot'])
  await button(page,he?'יצירת משימה':'Create task').click()
  await page.waitForFunction(()=>window.calls.filter(c=>c.op==='create').length===2)
  const calls=await editCommands(page)
  assert.deepEqual(calls.map(c=>c.op),['create','snapshot','create'])
  assert.equal(calls.at(-1).input.test,choices+line+'\n')
  assert.equal(calls.at(-1).revision.id,scope.id)
  assert.doesNotMatch(JSON.stringify(calls.at(-1)),/list_choices|priorLabels|combined/)
  assert.deepEqual(errors,[])
})

test('combined list keeps code zero and invalidates a changed question',async t=>{
  const {page,errors}=await browserPage(t)
  const task=groupedList(await prepareListQuestion(page,ambiguousLabels.replaceAll('\n','\r\n')))
  task.question.extra=['trim','case','nfc']
  task.question.rules=16
  await showQuestion(page,task)
  await button(page,'Add examples').click()
  const modal=page.getByRole('dialog')
  await mixedReader(page,task,'local',Array.from({length:16},(_,i)=>i))
  await modalButton(page,'Compare combined results').click()
  const radios=modal.locator('.combinedChoices input')
  await radios.first().waitFor()
  assert.equal(await radios.count(),16)
  const rows=await modal.locator('.combinedChoices label code').allTextContents()
  assert.equal(new Set(rows).size,16)
  for(let i=0;i<16;i++){
    const data=['',' A ','B','b','é','e\u0301']
    const seen=new Set()
    const expected=[]
    for(const raw of data){
      const label=i&1?raw.trim():raw
      if(!label&&(i&2))continue
      let key=i&4?label.normalize('NFC'):label
      if(i&8)key=key.toLowerCase()
      if(!seen.has(key))expected.push(label)
      seen.add(key)
    }
    assert.deepEqual(JSON.parse(rows[i]),expected)
  }
  await radios.first().check()
  const preview=modal.locator('.examplePreview code')
  assert.equal(await preview.textContent(),mixedLine(rows[0]))
  await modalButton(page,'Clear and answer separately').click()
  assert.equal(await modal.getByRole('radio').count(),8)
  assert.ok(await modalButton(page,'Use in new draft').isDisabled())
  await modalButton(page,'Compare combined results').click()
  await radios.last().check()
  await showQuestion(page,{...task,question:{...task.question,rules:8,extra:['trim','case']}})
  await modal.getByRole('alert').waitFor()
  assert.equal(await preview.count(),0)
  assert.equal(await modalButton(page,'Use in new draft').count(),0)
  assert.deepEqual(errors,[])
})

test('combined list refuses stale, forged and late replies and keeps the independent path',async t=>{
  const {page,errors}=await browserPage(t)
  const {dialog,task,workspace,apply}=await listEvidenceDialog(page)
  const {valid}=await mixedReader(page,task,workspace,[8,9,10,11,12,13,14,15])
  const open=modalButton(page,'Compare combined results')
  const invalid=[{...valid,workspace:'local'},{...valid,raw:'private field'},
    ...[{id:'1'.repeat(24)},{attempt:2},{probes:['trim','empty','nfc']},{codes:[8,9]},
      {codes:[0,2,4,6,8,10,12,14]},{codes:[0,1,2,3,4,5,6,16]},{codes:[8,9,10,11,12,13,14,14]},
      {codes:[8,10,9,11,12,13,14,15]},{codes:[8,9,10,11,12,13,14,'15']},{raw:'private field'}]
      .map(s=>({...valid,list_choices:{...valid.list_choices,...s}}))]
  for(const reply of invalid){
    await page.evaluate(r=>window.mixedReply=r,reply)
    await open.click()
    await dialog.locator('.combinedToggle [role=alert]').waitFor()
    assert.equal(await dialog.getByRole('radio').count(),6)
    assert.doesNotMatch(await dialog.innerText(),/private field/)
    assert.ok(await apply.isDisabled())
  }
  await page.evaluate(()=>window.mixedReply=null)
  await open.click()
  await modalButton(page,'Answer separately').click()
  await dialog.getByRole('radio').nth(1).check()
  await page.evaluate(r=>window.finishMixed(r),valid)
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(r)))
  assert.equal(await dialog.locator('.combinedChoices').count(),0)
  assert.equal(await dialog.locator('input:checked').count(),1)
  assert.ok(await apply.isDisabled())
  assert.deepEqual(errors,[])
})

test('combined list retains CRLF and a missing final newline through manual staging',async t=>{
  const {page,errors}=await browserPage(t)
  const original=ambiguousLabels.trimEnd().replaceAll('\n','\r\n')
  const task=groupedList(await prepareListQuestion(page,original))
  await showQuestion(page,task)
  await button(page,'Add examples').click()
  const modal=page.getByRole('dialog')
  await mixedReader(page,task,'local',[8,9,10,11,12,13,14,15])
  await modalButton(page,'Compare combined results').click()
  await modal.locator('.combinedChoices input[value="8"]').check()
  await modalButton(page,'Use in new draft').click()
  await button(page,'Create task').click()
  await page.waitForFunction(()=>window.calls.filter(m=>m.op==='create').length===2)
  const commands=await editCommands(page)
  assert.equal(commands.at(-1).input.test,original+'\r\n'+mixedLine('[""," A ","B","é","e\\u0301"]')+'\r\n')
  assert.deepEqual(errors,[])
})

async function reviewedList(page,he=false,eol='\n'){
  const file=await readFile('../../examples/repair/labels/choices.test.ts','utf8')
  const before=file.trimEnd().replaceAll('\n',eol)+eol
  const submitted=before+mixedLine('["A","B","é"]')+eol
  await prepareListQuestion(page,before)
  await button(page,'Reuse files').click()
  const modal=page.getByRole('dialog')
  await modal.locator('.savedCheck input[type=file]').first().setInputFiles(uploadText('labels.test.ts',submitted))
  await modalButton(page,'Restore saved test').waitFor()
  await modalButton(page,'Use in new draft').click()
  await button(page,'Remove source link').waitFor()
  await button(page,'Create task').click()
  await button(page,'Review permissions').waitFor()
  const task=await page.evaluate(()=>{
    const t=window.testData.tasks[0]
    return {...t,state:'review',attempt:1,patch:'--- labels.ts\n+++ labels.ts\n@@ -1 +1 @@\n-old\n+new\n',
      artifact:'8'.repeat(64),checks:[
        {stage:'baseline',passed:false,cpu_ms:2,test_name:t.test_name,diagnostic:{kind:'assertion',line:4}},
        {stage:'candidate',passed:true,cpu_ms:2,test_name:t.test_name}],
      events:[{kind:'review',detail:'Reviewed patch',at:1732169225}],
      usage:{input:0,output:0,cpu_ms:4,elapsed_ms:8,peak_bytes:56600}}
  })
  assert.ok(task.revision)
  await showQuestion(page,task)
  await button(page,'Review changes').first().waitFor()
  const scope={id:task.id,digest:task.base,state:'review',attempt:1}
  const valid={ok:true,workspace:'local',revise_list:{...scope,previous:15,codes:[8,9,10,11,12,13,14,15],line:7}}
  await page.evaluate(value=>{
    const original=window.__TAURI_INTERNALS__.invoke
    window.reviewRequests=[]
    window.reviewReply=value
    window.__TAURI_INTERNALS__.invoke=(op,args)=>{
      if(op!=='request'||args?.message?.op!=='revise_list')return original(op,args)
      window.reviewRequests.push(structuredClone(args))
      if(!window.reviewReply)return new Promise(resolve=>window.releaseReview=()=>resolve(value))
      return Promise.resolve(structuredClone(window.reviewReply))
    }
  },valid)
  if(he){
    await button(page,'Interface language').click()
    await page.setViewportSize({width:320,height:730})
  }
  await button(page,he?'שימוש חוזר בקבצים':'Reuse files').first().click()
  const open=modalButton(page,he?'שינוי התוצאה ברשימה':'Change list result')
  await open.waitFor()
  assert.deepEqual(await page.evaluate(()=>window.reviewRequests),[])
  return {open,scope,task,before,submitted,modal,valid,group:modal.locator('.listRevision'),
    apply:modalButton(page,he?'העברה לטיוטה חדשה':'Use in new draft')}
}

for(const he of [false,true])test('revisit list replaces only the saved result after two proof reads '+(he?'he':'en'),async t=>{
  const {page,errors}=await browserPage(t)
  const eol=he?'\r\n':'\n'
  const {open,scope,before,submitted,modal,group,apply}=await reviewedList(page,he,eol)
  await open.click()
  const radios=group.getByRole('radio')
  await radios.first().waitFor()
  assert.equal(await radios.count(),7)
  assert.equal(await group.locator('input:checked,input[value="15"]').count(),0)
  assert.ok(await apply.isDisabled())
  assert.equal(await modal.locator('mark').textContent(),mixedLine('["A","B","é"]'))
  const request={message:{op:'revise_list',...scope},workspace:'local',view:{focus:scope.id}}
  assert.deepEqual(await page.evaluate(()=>window.reviewRequests),[request])
  await fits(page)
  await capture(page,he?'revisit-choices-he-320':'revisit-choices-en')
  const choice=group.locator('input[value="11"]')
  await choice.focus()
  await page.keyboard.press('Space')
  const line=mixedLine('["A","B","é","e\\u0301"]')
  assert.equal(await group.locator('.examplePreview code').textContent(),line)
  assert.equal(await modal.locator('mark').textContent(),line)
  assert.ok(await apply.isEnabled())
  assert.ok(await modal.locator('.savedCheck input[type=file]').first().isDisabled())
  await group.locator('.examplePreview').evaluate(el=>el.scrollIntoView({block:'center'}))
  await fits(page)
  await capture(page,he?'revisit-change-he-320':'revisit-change-en')
  await page.keyboard.press('Escape')
  await modalButton(page,he?'המשך עריכה':'Keep editing').click()
  assert.ok(await choice.isChecked())
  await apply.click()
  await modal.waitFor({state:'hidden'})
  assert.deepEqual(await page.evaluate(()=>window.reviewRequests),[request,request])
  assert.equal((await editCommands(page)).filter(c=>c.op==='create').length,2)
  await button(page,he?'יצירת משימה':'Create task').click()
  await page.waitForFunction(()=>window.calls.filter(c=>c.op==='create').length===3)
  const calls=(await editCommands(page)).filter(c=>c.op==='create')
  assert.equal(calls[1].input.test,submitted)
  assert.deepEqual(calls[2].input,{...calls[1].input,test:before+line+eol})
  assert.deepEqual(calls[2].revision,scope)
  assert.ok(calls[2].no_model)
  assert.doesNotMatch(JSON.stringify(calls[2]),/revise_list|codes|previous/)
  assert.deepEqual(errors,[])
})

test('revisit list rejects changed bindings and preserves choice on failed final proof',async t=>{
  const {page,errors}=await browserPage(t)
  const {open,valid,modal,group,apply}=await reviewedList(page)
  const respond=r=>page.evaluate(value=>window.reviewReply=value,r)
  for(const r of [{...valid,workspace:'other'},{...valid,extra:'private'},
    ...[{state:'complete'},{digest:'6'.repeat(64)},{attempt:2},{line:6},{previous:14},
      {codes:[8,9]},{codes:[14,15,15]},{codes:[15,14]},{codes:[0,'15']},{raw:'private'}]
      .map(s=>({...valid,revise_list:{...valid.revise_list,...s}}))]){
    await respond(r)
    await open.click()
    await group.getByRole('alert').waitFor()
    assert.equal(await group.getByRole('radio').count(),0)
    assert.doesNotMatch(await group.innerText(),/private/)
    assert.ok(await apply.isEnabled())
  }
  await respond(valid)
  await open.click()
  await group.locator('input[value="13"]').check()
  await respond({...valid,revise_list:{...valid.revise_list,codes:[13,15]}})
  await apply.click()
  await group.getByRole('alert').waitFor()
  assert.ok(await group.locator('input[value="13"]').isChecked())
  assert.ok(await modal.isVisible())
  assert.equal((await editCommands(page)).filter(c=>c.op==='create').length,2)
  await modalButton(page,'Restore saved test').click()
  await open.waitFor()
  assert.equal(await modal.locator('.stagedReview').count(),0)
  assert.ok(await modal.locator('.savedCheck input[type=file]').first().isEnabled())
  assert.deepEqual(errors,[])
})

test('revisit list ignores late confirmation when the user restores the saved result',async t=>{
  const {page,errors}=await browserPage(t)
  const {open,modal,group,apply,task}=await reviewedList(page)
  await open.click()
  await group.locator('input[value="14"]').check()
  await page.evaluate(()=>window.reviewReply=null)
  await apply.click()
  await page.waitForFunction(()=>!!window.releaseReview)
  assert.ok(await apply.isDisabled())
  await modalButton(page,'Keep saved result').click()
  await page.evaluate(()=>window.releaseReview())
  await open.waitFor()
  assert.ok(await modal.isVisible())
  assert.equal(await group.getByRole('radio').count(),0)
  assert.equal(await modal.locator('.stagedReview').count(),0)
  await showQuestion(page,{...task,state:'complete'})
  await modal.getByRole('alert').waitFor()
  assert.equal(await apply.count(),0)
  assert.deepEqual(errors,[])
})
