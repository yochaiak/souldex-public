import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'vite'

async function bundle(name){
  const {output}=await build({configFile:false,ssr:{noExternal:['parse5','entities']},logLevel:'error',build:{write:false,ssr:true,minify:false,
    rollupOptions:{input:'src/chat/'+name+'.ts',output:{format:'es'}}}})
  return import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))
}
const [{integrationFindings,integrationFeedback},{assembleProject,priorInterfaces}]=await Promise.all([
  bundle('projectContracts'),bundle('projectAssembly')])

const pair={'units.py':'scale = float("42")\ndef convert(x): return x * scale\n',
  'measure.py':'from units import scale, adjust as transform, limit\nprint(transform(scale))\n'}
const plan={summary:'Measure',files:Object.keys(pair).map(path=>({path,purpose:'measurement'})),
  execution:{kind:'command',command:['python','measure.py'],usesModel:false,steps:[]}}

test('one diagnostic identifies missing imports together and exposes no literal module values',()=>{
  const results=integrationFindings(pair,plan)
  assert.equal(results.length,1)
  assert.match(results[0].reason,/adjust, limit/)
  assert.match(results[0].reason,/scale, convert/)
  assert.match(integrationFeedback(pair,'units.py',plan),/measure.py/)
  assert.equal(integrationFeedback(pair,'unrelated.py',plan),'')
  const prior=priorInterfaces(pair,'measure.py')
  assert.match(prior,/module value scale/)
  assert.doesNotMatch(prior,/42/)
  for(const source of ['def __getattr__(name): pass','from elsewhere import *','from vendor import adjust, scale, limit'])
    assert.deepEqual(integrationFindings({...pair,'units.py':source},plan),[])
})

test('a fixed model address differs from a fallback and markup checks respect planned controls',()=>{
  const live={...plan,execution:{...plan.execution,kind:'server',usesModel:true,
    steps:[{action:'fill',target:'#volume',value:'5'}]}}
  const files={'reading.py':'base = "http://localhost:11434"',
    'web.html':'<script src="https://example.invalid/code.js"></script><input id="amount"><script src="volume.js"></script>',
    'volume.js':"const input=document.getElementById('volume').value"}
  const warnings=integrationFindings(files,live)
  assert.ok(warnings.some(w=>w.path==='reading.py'&&w.reason.includes('OLLAMA_HOST')))
  assert.ok(warnings.some(w=>w.path==='web.html'&&w.reason.includes('External assets')))
  assert.ok(warnings.some(w=>w.path==='volume.js'&&w.related==='web.html'))
  const resolved={'reading.py':'base = os.environ.get("OLLAMA_HOST", "http://localhost:11434")',
    'web.html':'<input id="volume"><script src="volume.js"></script>','volume.js':files['volume.js']}
  assert.deepEqual(integrationFindings(resolved,live),[])
})

async function assemble(replies){
  const calls=[],checkpoints=[]
  const result=await assembleProject({
    request:[{role:'user',content:'Run the measurement'}],environment:'Local tools only',
    signal:new AbortController().signal,progress(){},issue(){},
    checkpoint:async files=>checkpoints.push(files),call:async(purpose,prompt)=>{
      calls.push({purpose,prompt})
      if(!replies.length)throw Error('worker_unexpected')
      const next=replies.shift()
      return typeof next==='string'?next:JSON.stringify(next)
    }})
  return {calls,checkpoints,result}
}

test('only a measured reduction in mismatches can replace the existing provisional file',async()=>{
  const original=pair['measure.py']
  const good={edits:[{find:'adjust as transform, limit',content:'convert as transform'}]}
  const r=await assemble([plan,...Object.values(pair),good])
  assert.deepEqual(r.calls.map(c=>c.purpose),['project_manifest','project_file','project_file','project_patch'])
  assert.equal(r.checkpoints[1]['measure.py'],original)
  assert.equal(r.checkpoints[2]['units.py'],pair['units.py'])
  assert.match(r.checkpoints[2]['measure.py'],/convert as transform/)
  assert.deepEqual(r.result.plan,plan)
  const bad=await assemble([plan,...Object.values(pair),{edits:[{find:'scale))',content:'123))'}]}])
  assert.equal(bad.checkpoints.length,2)
  assert.equal(bad.result.proposal.edits[1].content,original)
})

test('an unlaunchable plan is corrected before writing files and clean work needs no additional calls',async()=>{
  const entry={...plan,execution:{...plan.execution,command:['python','absent.py']}}
  const r=await assemble([entry,plan,pair['units.py'],'from units import scale\nprint(scale)'])
  assert.deepEqual(r.calls.map(c=>c.purpose),['project_manifest','project_manifest','project_file','project_file'])
  assert.match(r.calls[1].prompt.at(-1).content,/entry script listed/)
})

const server={...plan,execution:{...plan.execution,kind:'server',command:['python','main.py']}}
const handler=[
  'app = Flask(__name__)',
  '@app.route("/api/jobs/<int:key>", methods=["POST", "PATCH"])',
  'def update(key):',
  '    data = request.get_json() or {}',
  '    entry = store(key, data["title"], data.get("note"))',
  '    return jsonify({"record": entry})'
].join('\n')
const request=[
  'const API = "/api";',
  'async function update(key) {',
  '  const result = await fetch(\x60${API}/jobs/${encodeURIComponent(key)}?q=${filter}\x60, {',
  '    method: "PATCH", body: JSON.stringify({title, tags: form.keys(a, b)})',
  '  });',
  '  const saved = await result.json();',
  '  view.textContent = saved.record;',
  '}'
].join('\n')
const compare=(source=request,python=handler)=>integrationFindings({'main.py':python,'page.js':source},server)

test('parameterized requests compare concrete method, route, submitted keys and rendered JSON fields',()=>{
  assert.deepEqual(compare(),[])
  const changed=request.replace('{title,','{name,').replace('saved.record','saved.caption')
  const [issue]=compare(changed)
  assert.equal(issue.path,'page.js')
  assert.equal(issue.related,'main.py')
  assert.match(issue.reason,/PATCH \/api\/jobs\/\{\}.*sends name, tags.*reads title.*reads caption.*returns record/)
  assert.doesNotMatch(issue.reason,/note|filter|encodeURIComponent/)
  const files={'main.py':handler,'page.js':changed}
  assert.match(integrationFeedback(files,'main.py',server),/page.js.*reads title/)
  const [wrongVerb]=compare(request.replace('PATCH','PUT'))
  assert.match(wrongVerb.reason,/PUT .*accepts POST, PATCH/)
  const [wrongPath]=compare(request.replace('/jobs/','/projects/'))
  assert.match(wrongPath.reason,/PATCH \/api\/projects.*PATCH \/api\/jobs\/<int:key>/)
  const local=request.split('\n').slice(1).join('\n').replace('const result','const API = "/v2"\n  const result')
  assert.match(compare(local)[0].reason,/PATCH \/v2\/jobs/)
  const fastapi=handler.replace('app = Flask(__name__)','app = FastAPI()')
    .replace(/@app\.route[^\n]+/,'@app.patch("/api/jobs/{key}")')
    .replace('def update','async def update').replace('request.get_json() or {}','await request.json()')
    .replace('jsonify({"record": entry})','{"record": entry}')
  assert.deepEqual(compare(request,fastapi),[])
  assert.match(compare(changed,fastapi)[0].reason,/reads title.*returns record/)
})

test('inline fetch and direct local writes produce evidence without loading a project',()=>{
  const files={'main.py':handler,'index.html':'<script>fetch("/api/jobs/9",{method:"delete"})</script>'}
  assert.match(integrationFindings(files,server)[0].reason,/DELETE \/api\/jobs\/9/)
  assert.deepEqual(integrationFindings(files,plan),[])
  const corrected='<script src="/page.js"></script>'
  assert.deepEqual(integrationFindings({...files,'index.html':corrected,'page.js':request,
    'old-client.js':'fetch("/gone",{method:"DELETE"})'},server),[])
})

test('incomplete route sets, unresolved requests and optional shapes abstain',()=>{
  const wrong=request.replace('/jobs/','/elsewhere/')
  for(const uncertain of [
    handler+'\napp.add_url_rule("/dynamic", view_func=handle)',
    handler+'\napp.register_blueprint(api)',
    handler+'\n@app.route(another_path)\ndef more(): pass',
    handler+'\n@app.route("/<path:rest>")\ndef forward(): pass',
    handler+'\n@other.get("/api")\ndef extra(): pass'
  ])assert.deepEqual(compare(wrong,uncertain),[])
  for(const unresolved of [
    'fetch("/styles.css")',
    'fetch("https://outside.invalid/items", {method:"POST"})',
    '/* fetch("/nowhere", {method:"POST"}) */',
    'const quoted = \x27fetch("/nowhere", {method:"POST"})\x27',
    wrong.replace('"/api"','getApiRoot()'),
    wrong.replace('update(key)','update(key,API)'),
    wrong.replace('"PATCH"','verb'),
    wrong.replace('method:','...options, method:'),
    request.replace('{title,','{...fields,'),
    request.replace('saved.record','saved.caption || saved.record')
  ])assert.deepEqual(compare(unresolved),[])
  const dynamic=handler.replace('return jsonify','if hidden:\n        return fallback\n    return jsonify')
  assert.deepEqual(compare(request.replace('saved.record','saved.unknown'),dynamic),[])
  assert.deepEqual(compare(request.replace('saved.record','saved.unknown'),handler.replace('"record"','field_name')),[])
  assert.deepEqual(compare(request.replace('{title,','{other,'),handler.replace('entry = store','if "title" in data:\n        entry = store')),[])
})

test('shadowed Python helpers and duplicate Flask endpoints are distinct from safe aliases and stacked routes',()=>{
  const imported='from service import calculate as store\n'
  const collision=imported+handler.replace('def update','def store')
  assert.match(compare('',collision)[0].reason,/Handler store.*shadows.*calls store/)
  assert.deepEqual(compare('',imported+handler),[])
  assert.deepEqual(compare('',collision.replace('entry = store','entry = service.store')),[])
  const duplicate=handler+'\n@app.get("/archive")\ndef update(): return {}'
  assert.match(compare('',duplicate)[0].reason,/Flask handlers.*share endpoint update/)
  assert.deepEqual(compare('',duplicate.replace('Flask(__name__)','FastAPI()')),[])
  assert.deepEqual(compare('',handler.replace('@app.route','@app.get("/archive")\n@app.route')),[])
  assert.deepEqual(compare('',duplicate.replace('"/archive"','"/archive", endpoint="read_archive"')),[])
})

test('wire context is available before either the page or the handler is written',()=>{
  const backend=priorInterfaces({'main.py':handler},'page.js')
  assert.match(backend,/PATCH \/api\/jobs\/<int:key>.*update reads title,note returns record/)
  const client=priorInterfaces({'index.html':'<script>'+request+'</script>'},'main.py')
  assert.match(client,/fetch PATCH \/api\/jobs\/\{\} sends title,tags reads record/)
  assert.doesNotMatch(client,/encodeURIComponent|filter|form\.keys/)
  assert.ok(Buffer.byteLength(priorInterfaces({'page.js':request},'main.py',135))<=135)
})

test('generation sees actual HTTP fields and compares the corrected client with the unmodified handler',async()=>{
  const files=['main.py','page.js'].map(path=>({path,purpose:'local job editor'}))
  const steps=[{action:'click',target:'#submit'},{action:'see',expectedText:'Saved job 24'}]
  const p={...server,files,execution:{...server.execution,steps}}
  const good=await assemble([p,handler,request])
  assert.deepEqual(good.calls.map(c=>c.purpose),['project_manifest','project_file','project_file'])
  assert.match(good.calls[2].prompt.at(-1).content,/PATCH .*reads title,note returns record/)
  const mismatch=request.replace('saved.record','saved.other')
  const fix={edits:[{find:'saved.other',content:'saved.record'}]}
  const corrected=await assemble([p,handler,mismatch,fix])
  assert.equal(corrected.calls.at(-1).purpose,'project_patch')
  assert.match(corrected.calls.at(-1).prompt.at(-1).content,/reads other.*returns record/)
  assert.deepEqual(corrected.checkpoints.at(-1),{'main.py':handler,'page.js':request})
  assert.deepEqual(corrected.result.plan,good.result.plan)
})
