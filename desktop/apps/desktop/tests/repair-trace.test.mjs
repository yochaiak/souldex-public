import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {test} from 'node:test'
import {build} from 'vite'

const bundle=await build({configFile:false,logLevel:'error',plugins:[{
  name:'repair-test',enforce:'pre',
  resolveId(name){
    if(name==='trace-test'||name==='@tauri-apps/api/core')return '\0'+name
  },
  load(id){
    if(id==='\0trace-test')return 'export * from "/src/chat/repairTrace.ts";export * from "/src/chat/projectWork.ts"'
    if(id==='\0@tauri-apps/api/core')
      return 'export class Channel{}; export const invoke=(name,packet)=>globalThis.traceTest(name,packet.message)'
  }
}],build:{write:false,minify:false,rollupOptions:{
  input:'trace-test',preserveEntrySignatures:'strict',output:{format:'es'}
}}})
const {createProject,repairTrace}=await import('data:text/javascript;base64,'+
  Buffer.from(bundle.output[0].code+'\n//# sourceURL=repair-trace-test.mjs').toString('base64'))

const heading='\nEarlier verified module vs current source (advisory)\n'
const values="['Willow', 'Ash']"
const use="  document.querySelector('output').textContent = names.join(', ')"
const script=declaration=>[declaration,'function select(){',use,'}',"document.querySelector('button').onclick = select"].join('\n')
const old=script('const names = '+values+';')
const moved=script('const panel = {names:'+values+', selected:null};')
const markup='<button>Open</button><output></output><script src="shelf.js"></script>'
const stack='ReferenceError: names is not defined\n    at HTMLButtonElement.select (/shelf.js:3:50)'
const issue='Step 2 failed: see Willow\n'+stack+'\nVisible controls ["Open"]\nOpen'
const files=source=>({'index.html':markup,'shelf.js':source})
const receipt=log=>({kind:'static',status:'failed',ok:false,issue:log.slice(0,1000),
  receipts:[{action:'browser',ok:false,output:log.slice(-1000)}]})
const inspect=(source=moved,before=old,log=issue,workflow=receipt(log))=>
  repairTrace(files(before),files(source),'shelf.js',log,workflow)
const detail=hint=>JSON.parse(hint.split(heading)[1])

test('a precise stack and retained live use identify a removed binding and direct data member without any literal',()=>{
  const hint=inspect()
  assert.deepEqual(detail(hint),{path:'shelf.js',earlierDeclarationLine:1,stillUsedAtLine:3,
    missingBinding:'names',identicalLiteralNowAt:'panel.names'})
  assert.doesNotMatch(hint,/Willow|Ash|selected|Open|select|querySelector|join/)
  assert.ok(Buffer.byteLength(hint)<480)
  assert.equal(detail(inspect(script('const trees = [ "Willow", "Ash" ];'))).identicalLiteralNowAt,undefined)
  assert.equal(detail(inspect(script("let trees = ['Willow','Ash'];"))).identicalLiteralNowAt,'trees')
  const prefix='// First line\n/* unchanged */\n'
  const multiline=inspect(prefix+moved,prefix+old,issue.replace(':3:50',':5:50'))
  assert.equal(detail(multiline).earlierDeclarationLine,3)
  const long=issue+'x'.repeat(1200)
  assert.equal(inspect(moved,old,long),hint)
})

test('ambiguity in the initializer can never suggest a replacement',()=>{
  for(const decl of [
    'const row = '+values+', duplicate = '+values+';',
    'const row = '+values+'; const second = ["Willow","Ash",];',
    'const row = {list:'+values+',list:[]};',
    'const row = {list:'+values+'}.list;',
    'const row = {list:'+values+'}; row.list = [];',
    'const row = '+values+'; function local(row){return row}',
    'const row = {list:'+values+',...rest};',
    'const row = {list:'+values+',["list"]:[]};',
    'const row = {child:{list:'+values+'}};',
    'const row = load('+values+');',
    'const row = '+values+'.reverse();',
    'const row = {list: ["changed"]};',
    'const row = [];',
    'const row = {password:'+values+'};'
  ]){
    const data=detail(inspect(script(decl)))
    assert.equal(data.missingBinding,'names')
    assert.equal(data.identicalLiteralNowAt,undefined,decl)
  }
  assert.equal(detail(inspect(moved,old+'\nconst extra = '+values)).identicalLiteralNowAt,undefined)
  assert.equal(detail(inspect(script('const spare=[];'),script('const names=[];'))).identicalLiteralNowAt,undefined)
})

test('unbound messages, labels, mismatched frames and exception-shaped page prose yield no evidence',()=>{
  for(const log of [
    issue.replace(/\n    at .+\n/,'\n'),issue.replace(':3:50',':3:49'),issue.replace(':3:50',':2:50'),
    issue.replace('/shelf.js','/foreign/shelf.js'),issue.replace('/shelf.js','/../shelf.js'),
    issue.replace('/shelf.js','/shelf.js?x=1'),issue.replace('names','another'),
    issue.replace('ReferenceError:','Step 1 failed: click ReferenceError:'),
    issue.replace(stack,'Server output\n'+stack),issue.replace(stack,stack+'\n'+stack),
    'Step 2 failed: see Willow\nVisible controls ["Open"]\n'+stack,stack,
    issue.replace('    at','    at trigger (/other.js:2:9)\n    at')
  ])assert.equal(inspect(moved,old,log),'',log)
  assert.equal(inspect(moved,old,issue,{...receipt(issue),ok:true}),'')
  assert.equal(inspect(moved,old,issue,receipt(issue+'unexpected')),'')
  const malicious=receipt(issue)
  malicious.receipts[0].steps=[{target:'x\n'+stack}]
  assert.equal(inspect(moved,old,issue,malicious),'')
})

test('comments, strings, shadows, surviving declarations, changed use and oversized files cannot establish a removal',()=>{
  for(const before of [
    script('// const names = '+values),script('/* const names = '+values+' */'),
    script('const note = "const names = '+values+'";'),script('function other(){const names='+values+'}'),
    script('const a = '+values),old.replace(use,'  return 1'),old+'\n'+' '.repeat(66000),
    old+'\nfunction helper(names){return names}'
  ])assert.equal(inspect(moved,before),'')
  for(const now of [
    old+'\n// other change',moved+'\nlet names;',moved+'\nconst {names}=panel;',
    moved+'\nfunction helper(names){return names}',moved.replace('names.join','some.names.join'),
    moved.replace(use,'//'+use.slice(2)),moved.replace(use,"  /*"+use.slice(4)+"*/")
  ])assert.equal(inspect(now),'')
  assert.equal(repairTrace({},files(moved),'shelf.js',issue,receipt(issue)),'')
})

test('Python requires the innermost local frame, actual source line and final NameError',()=>{
  const previous={'list.py':"names = ['Cedar']\nprint(names)"}
  const now={'list.py':"trees = ['Cedar']\nprint(names)"}
  const err='Traceback (most recent call last):\n  File "./list.py", line 2, in <module>\n    print(names)\n          ^^^^^\nNameError: name \'names\' is not defined\n'
  const attempt=log=>{
    const issue='python list.py exited 1\n'+log
    return repairTrace(previous,now,'list.py',issue,{kind:'command',issue,status:'failed',ok:false,
      receipts:[{action:'run',exitCode:1,ok:false,output:log}]})
  }
  assert.equal(detail(attempt(err)).identicalLiteralNowAt,'trees')
  assert.doesNotMatch(attempt(err),/Cedar|print/)
  for(const log of [err.replace('list.py','other.py'),err.replace('print(names)','print(wrong)'),
    err.replace('line 2','line 1'),err.replace('NameError:','AnotherError:'),err.split('\n').at(-2),
    err.replace('    print(names)','  File "./other.py", line 2, in show\n    print(names)')])
    assert.equal(attempt(log),'')
})

// The bridge sends real browser requests to the local, offline preview
// worker. Generation is scripted. A successful edit still has to pass both
// checks in new browser contexts, with no extra generation or model lease.
test('a regression in a verified click receives one bounded private hint and both checks run again',async t=>{
  function worker(){
    const child=spawn(process.execPath,['scripts/preview.cjs'],{cwd:new URL('../',import.meta.url),stdio:['pipe','pipe','inherit']})
    const end=once(child,'close'),lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
    t.after(async()=>{child.stdin.end();assert.deepEqual(await end,[0,null])})
    return {child,lines}
  }
  t.after(()=>{delete globalThis.traceTest})
  const calls=[],journeys=[],recorded=[],prompts=[]
  let active
  globalThis.traceTest=async(name,q)=>{
    if(name==='infer'&&q.op==='models')return {models:['local']}
    if(name==='studio'&&q.op==='execute'&&q.action==='discover')
      return {ok:true,exitCode:0,output:'',tools:{},packages:[],elapsedMs:1}
    if(name==='studio'&&q.op==='runtime_end')return {ok:true}
    assert.equal(name,'browser_tool')
    if(q.op==='open')active=worker()
    active.child.stdin.write(JSON.stringify(q)+'\n')
    const result=JSON.parse((await active.lines.next()).value)
    assert.ok(result.ok,result.error)
    if(q.op==='exercise')journeys.push([q.steps[0].target,!result.errors.length])
    return result
  }
  const roadmap={architecture:'One list.',design:'Labeled controls.',milestones:[
    {title:'Explore',objective:'List tree names',proof:'See Willow',requirements:[1,2]},
    {title:'Count',objective:'Count the trees',proof:'See total',requirements:[3,4]}]}
  let stage=0
  const goal='Make a field guide.\n- List trees.\n- Read names.\n- Count trees.\n- Keep the list.'
  const messages=[{role:'user',content:goal}]
  const edit=(find,content)=>JSON.stringify({edits:[{find,content}]})
  const work={signal:new AbortController().signal,phase(){},ui:s=>s,evidence:row=>recorded.push(JSON.stringify(row)),
    diagnostic:s=>recorded.push(s),call:async(purpose,turns)=>{
      const text=turns.at(-1).content
      calls.push(purpose)
      if(purpose==='project_roadmap')return JSON.stringify(roadmap)
      if(purpose==='project_blueprint'){
        const n=stage++
        return JSON.stringify({connections:[],summary:roadmap.milestones[n].title,
          files:['index.html','shelf.js'].map(path=>({path,purpose:'Guide'})),
          execution:{kind:'static',usesModel:false,command:[],steps:[
            {action:'click',target:n?'Count':'Open'},{action:'see',expectedText:n?'Total 2':'Willow'}]}})
      }
      if(purpose==='project_file')return text.includes('Write only "index.html"')?markup:old
      if(purpose==='project_extend'){
        if(text.includes('\nExtend index.html'))return edit('<output>','<button id="count">Count</button><output>')
        return edit(old.split('\n')[0],moved.split('\n')[0]+
          "\ndocument.querySelector('#count').onclick=()=>document.querySelector('output').textContent='Total '+panel.names.length")
      }
      assert.equal(purpose,'project_patch')
      prompts.push(text)
      return edit('names.join','panel.names.join')
    }}
  const result=await createProject({model:'local',policy:'off',messages},messages,work,
    async()=>({ok:true,syntax:1,tests:0,kind:'syntax',errors:[]}),s=>recorded.push(s))
  assert.deepEqual(journeys,[['Open',true],['Open',false],['Open',true],['Count',true]])
  assert.equal(result.result.stage,'verified')
  assert.deepEqual(calls,['project_roadmap','project_blueprint','project_file','project_file',
    'project_blueprint','project_extend','project_extend','project_patch'])
  assert.equal(prompts.length,1)
  const trace=prompts[0].split(heading)[1]?.split('\n')[0]
  assert.equal(JSON.parse(trace).identicalLiteralNowAt,'panel.names')
  assert.doesNotMatch(trace,/Willow|Ash/)
  const others=prompts[0].split('\nOther interfaces\n')[1].split('\nTarget ')[0]
  assert.ok(Buffer.byteLength(heading+trace+others)<=2300)
  assert.ok(recorded.every(text=>!text.includes('identicalLiteralNowAt')&&!text.includes('earlierDeclarationLine')))
})
