import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {test} from 'node:test'
import {build} from 'vite'

const {output}=await build({configFile:false,logLevel:'error',ssr:{noExternal:['parse5','entities']},
  plugins:[{name:'style-extension-test',enforce:'pre',
    resolveId(name){if(name==='style-test')return '\0entry'},
    load(id){if(id==='\0entry')return 'export {assembleProject} from "/src/chat/projectAssembly.ts";export {styleExtension} from "/src/chat/styleExtension.ts"'}
  }],build:{write:false,ssr:true,minify:false,rollupOptions:{input:'style-test',preserveEntrySignatures:'strict',output:{format:'es'}}}})
const {assembleProject,styleExtension}=await import('data:text/javascript;base64,'+
  Buffer.from(output[0].code+'\n//# sourceURL=style-extension-test.mjs').toString('base64'))

const css='/* never include the old page theme */\r\n:root { --accent: #413522; }\r\n'+
  '.app { color: var(--accent); }\r\n'+'.app::before { content: "private-style }"; }'
const fragment='.panel { display: grid; gap: 1rem; }\n#expand:focus-visible { outline: 2px solid var(--accent) }\n'+
  '@media(max-width: 470px) { .panel button { white-space: normal; } }'
const markup='<link rel="stylesheet" href="style.css"><main class="app"><section class="panel">'+
  '<button id="expand" data-value="hidden-input">private-markup</button></section></main>'
const files={'index.html':markup,'style.css':css,'untouched.js':'const x = "not relevant"'}
const prior={kind:'static',usesModel:false,command:[],steps:[
  {action:'click',target:'Open',value:''},{action:'see',target:'Opened',value:''}]}
const next={...prior,steps:[{action:'click',target:'#expand'},{action:'see',expectedText:'Expanded'}]}
function run(replies,{base=files,paths=['style.css'],connections=[],resume,completedPaths=[]}={}){
  const calls=[],snapshots=[],issues=[]
  const plan={summary:'Expand panel',execution:next,connections,
    files:paths.map(path=>({path,purpose:'Style the expansion panel and keyboard focus'}))}
  const stage={base:Object.freeze({...base}),completedPaths,previous:prior,passed:[prior],direction:'Extend the compact panel.'}
  const pending=assembleProject({environment:'local-only facts',stage,signal:new AbortController().signal,
    request:[{role:'user',content:'Expand the panel.'}],resume:resume?{plan,files:resume}:undefined,
    progress(){},issue:reason=>issues.push(reason),
    checkpoint:async(tree,_,finished)=>snapshots.push({tree,finished}),
    call:async(purpose,turns)=>{
      calls.push({purpose,user:turns.at(-1).content,system:turns[0].content})
      if(purpose==='project_blueprint')return JSON.stringify(plan)
      const answer=replies.shift()
      if(answer instanceof Error)throw answer
      assert.notEqual(answer,undefined,'unexpected generation')
      return typeof answer==='string'?answer:JSON.stringify(answer)
    }})
  return {calls,snapshots,issues,pending}
}

test('the decoder uses a raw 1200-token allowance without calling an inference service',()=>{
  const code='import json,runpy; d=runpy.run_path("../../adapters/assistant.py");'+
    'q=dict(op="generate",id="test",model=next(iter(d["PINS"])),purpose="project_css",messages=[dict(role="user",content="test")]);'+
    'body=d["body"](q); print(json.dumps([body["options"]["num_predict"],"format" in body,d["PREDICT"]["project_extend"]]))'
  assert.deepEqual(JSON.parse(execFileSync('python3',['-IBS','-c',code],{encoding:'utf8'})),[1200,false,1200])
})

test('complete existing CSS receives only the additive rules, preserving prior bytes and the original workflow',async()=>{
  const {calls,pending,snapshots}=run([fragment])
  const built=await pending
  assert.deepEqual(calls.map(r=>r.purpose),['project_blueprint','project_css'])
  const {user,system}=calls[1]
  assert.match(user,/main\.app\n +section\.panel\n +button#expand/)
  assert.match(user,/--accent/)
  assert.doesNotMatch(user+system,/private-style|private-markup|hidden-input|#413522|never include|not relevant|Own the entire layout|Your file plan|complete raw contents/)
  assert.match(system,/only new CSS rules/)
  const appended=css+'\r\n'+fragment.replaceAll('\n','\r\n')+'\r\n'
  assert.deepEqual(snapshots,[{tree:{...files,'style.css':appended},finished:'style.css'}])
  assert.equal(files['style.css'],css)
  assert.equal(built.proposal.edits.find(row=>row.path==='style.css').content,appended)
  assert.deepEqual(built.plan.execution.steps.map(s=>s.target),['#expand','Expanded'])
})

test('the style fragment uses the newly updated markup in the same increment',async()=>{
  const addition='<output id="history">History</output>'
  const {pending,calls,snapshots}=run([
    {edits:[{op:'replace',find:'</section>',content:addition+'</section>'}]},
    '#history { min-width: 0 }'
  ],{paths:['style.css','index.html'],connections:[{caller:'index.html',provider:'style.css',contract:'Local page styles'}]})
  await pending
  assert.deepEqual(calls.map(c=>c.purpose),['project_blueprint','project_extend','project_css'])
  assert.match(calls.at(-1).user,/output#history/)
  assert.deepEqual(snapshots.map(s=>s.finished),['index.html','style.css'])
  assert.ok(snapshots.at(-1).tree['index.html'].includes(addition))
})

test('refuses unbalanced, truncated, broad, duplicate, invisible or remote changes atomically',()=>{
  const extension=styleExtension(css,'body\n main.app\n  section.panel\n   button#expand')
  const invalid=['',css,css+'\n'+fragment,'.panel {}','.panel { display:grid','.panel { display: }',
    '.panel { padding:calc(2rem + 3px; }','.panel[open { opacity:.8 }','.panel { color:red } }',
    '.panel { color:red; /* unfinished }','.panel { content:"open quote }','@media (width<500px) {}',
    '.panel { color:red; } trailing', 'body { margin:0 }','* { all:unset }','.panel, body {margin:0}',
    ':not(.panel) { display:none }','.unknown { display:grid }','.panel { color:red } .unknown { color:blue }',
    '@import "extra.css"; .panel{display:block}','@font-face {font-family: Other; src: url(local.woff2)}',
    '.panel { background:URL(//example.invalid/a) }','.panel { background:u/**/rl(other.svg) }',
    '.panel { background: u\\72l(foo) }','.panel { background: image-set("hidden.avif" 1x) }',
    '.panel{background:-webkit-image-set("hidden.avif" 1x)}','.panel{content:attr(title);background:src("file")}',
    '.panel { background-image: image("bad") }', '.panel { width:expression(1) }',
    '.panel { --art: url(data:image/png;base64,ABC) }','.panel { background:linear-gradient(red,blue); }\\',
    '.panel { color:red }'+' /* padding */'.repeat(700)]
  for(const bad of invalid)assert.equal(extension.append(bad),undefined,bad.slice(0,80))
  for(const good of ['.panel::after {content:"} ; /*";}', '/* { */ #expand:hover {color:#fff}',
    '.panel, #expand { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)) }',
    '@supports (display: grid) { @media (width < 450px) { .panel { display: grid } } }'])
    assert.ok(extension.append(good)?.startsWith(css),good)
})

test('missing DOM, an unclosed base and partial excerpts never select a raw append',async()=>{
  assert.equal(styleExtension(css,''),undefined)
  assert.equal(styleExtension('.panel { color:red','section.panel'),undefined)
  for(const base of [{...files,'index.html':''},{...files,'style.css':'.app { color:red'},
    {...files,'style.css':'.app {margin:0}\n'.repeat(600)}]){
    const {pending,calls}=run([Error('worker_unavailable')],{base})
    await assert.rejects(pending,/worker_unavailable/)
    assert.equal(calls[1].purpose,'project_extend')
    assert.doesNotMatch(calls[1].user,/Own the entire layout/)
  }
  const fresh=run([fragment],{base:{'index.html':markup}})
  await fresh.pending
  assert.equal(fresh.calls[1].purpose,'project_file')
})

test('a fragment gets one shared retry and cannot publish rejected content',async()=>{
  for(const first of ['.panel {background:url(//bad.invalid)}',Error('context_limit'),'.panel {background:']){
    const {pending,calls,snapshots}=run([first,fragment])
    await pending
    assert.deepEqual(calls.map(c=>c.purpose),['project_blueprint','project_css','project_css'])
    assert.doesNotMatch(calls[2].user,/bad.invalid|private-style|insertion/)
    assert.equal(snapshots.length,1)
    assert.doesNotMatch(snapshots[0].tree['style.css'],/bad.invalid/)
  }
  const failed=run(['.panel{','@import "bad.css";'])
  await assert.rejects(failed.pending,/project_extension_incomplete/)
  assert.equal(failed.calls.length,3)
  assert.deepEqual(failed.snapshots,[])
  const blocked=run([Error('permission_denied')])
  await assert.rejects(blocked.pending,/permission_denied/)
  assert.equal(blocked.calls.length,2)
  assert.deepEqual(blocked.snapshots,[])
})

test('three additions do not replenish the two shared file retries',async()=>{
  const paths=['style.css','compact.css','details.css']
  const base={...files,'compact.css':css,'details.css':css}
  const h=run(['.panel{',fragment,'.panel{',fragment,'.panel{'],{paths,base})
  await assert.rejects(h.pending,/project_extension_incomplete/)
  assert.equal(h.calls.filter(c=>c.purpose==='project_css').length,5)
  assert.deepEqual(h.snapshots.map(s=>s.finished),paths.slice(0,2))
  assert.equal(h.snapshots.at(-1).tree['details.css'],css)
})
