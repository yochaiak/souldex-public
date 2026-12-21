import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createHash} from 'node:crypto'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {rolldown} from 'rolldown'

const compiler=await rolldown({input:'package-script-test',platform:'node',plugins:[{
  name:'local-package-script-test',resolveId(id){if(id==='package-script-test'||id==='@tauri-apps/api/core')return '\0'+id},
  load(id){
    if(id==='\0package-script-test')return ['agent','permissions','packageScripts'].map(name=>
      'export * from '+JSON.stringify(new URL('../src/chat/'+name+'.ts',import.meta.url).pathname)).join('\n')
    if(id==='\0@tauri-apps/api/core')return 'export class Channel{};export const invoke=(cmd,{message})=>globalThis.packageProbe(cmd,message)'
  }
}]})
const compiled=await compiler.generate({format:'es'})
await compiler.close()
const {execute,watchPermissions,permissionsSnapshot,authoredPackageCommand,packageCommand,readPackageEvidence}=await import(
  'data:text/javascript;base64,'+Buffer.from(compiled.output[0].code+'\n//# sourceURL=package-script.test.js').toString('base64'))
const hash=text=>createHash('sha256').update(text).digest('hex')
const owner='a'.repeat(32),id='b'.repeat(32)
const files={
  'package.json':JSON.stringify({type:'module',scripts:{build:'node scripts/build.mjs',test:'node --experimental-transform-types --test tests/value.test.ts'}}),
  'src/value.ts':'export enum Unit { Qty=3 }; export const count=2*Unit.Qty',
  'scripts/build.mjs':"import fs from 'node:fs';fs.mkdirSync('dist');fs.writeFileSync('dist/sample.txt',fs.readFileSync('src/data.txt'))",
  'src/data.txt':'real local build',
  'tests/value.test.ts':"import {test} from 'node:test';import {strictEqual} from 'node:assert';import {count} from '../src/value.ts';test('count',()=>strictEqual(count,6))"
}
const typedFiles={
  'package.json':JSON.stringify({type:'module',scripts:{build:'tsc -p tsconfig.build.json'}}),
  'tsconfig.build.json':JSON.stringify({extends:'./config/base.json',include:['src/**/*.ts']}),
  'config/base.json':JSON.stringify({compilerOptions:{strict:true,target:'ES2022',module:'NodeNext',
    rootDir:'../src',outDir:'../dist',declaration:true}}),
  'src/value.ts':'export const triple=(n:number)=>n*3;\n'
}
const version={id,owner,project:true,model:'unavailable',title:'Local package',files,checks:[],created:1,
  hash:hash(JSON.stringify(Object.keys(files).sort().map(p=>[p,files[p]])))}
const user=(id,content)=>({id,role:'user',content,mode:'auto',inputVersion:version.id})
function fixture(content,source=files,selected=id){
  return {id:owner,title:'Local package',updated:1,model:'unavailable',project:true,policy:'off',selected,
    versions:[{...version,id:selected,files:structuredClone(source),
      hash:hash(JSON.stringify(Object.keys(source).sort().map(p=>[p,source[p]])))}],
    messages:[{...user('question',content),inputVersion:selected}]}
}

test('only an explicitly authored package script can select the copied repo execution path',()=>{
  for(const q of ['npm test','Run npm run build','Please execute `npm run test:unit`','הרץ npm run build'])assert.ok(authoredPackageCommand(q))
  for(const q of ['Explain npm test','npm install','npm run build && rm -rf src','npm run build -- --mode prod','Run npm run $(cat secret)','npm run build\n npm test'])
    assert.equal(authoredPackageCommand(q),undefined,q)
  for(const mutate of [c=>delete c.selected,c=>c.versions[0].owner='other',c=>c.messages[0].mode='chat',
    c=>c.messages[0].attachments=[{name:'note',text:'npm test'}],c=>c.messages[0].inputVersion='other']){
    const c=fixture('npm test');mutate(c);assert.equal(packageCommand(c),undefined,String(mutate))
  }
  assert.equal(readPackageEvidence({name:'build',kind:'build',command:['node','scripts/other.mjs']},['npm','run','build'],files),undefined)
  assert.ok(readPackageEvidence({name:'build',kind:'build',command:['tsc','-p','tsconfig.build.json']},['npm','run','build'],typedFiles))
  assert.equal(readPackageEvidence({name:'build',kind:'build',command:['tsc','-p','missing.json']},['npm','run','build'],typedFiles),undefined)
})

const binary=process.env.SOULDEX_PACKAGE_TEST_BINARY
test('the normal chat executor runs only approved local package commands without a model and verifies actual outputs',{
  skip:!binary&&'requires the isolated native package command bridge',timeout:60000},async t=>{
  const child=spawn(binary,['--ignored','--exact','studio::execution::tests::offline_package_script_bridge','--nocapture','--test-threads=1'],
    {stdio:['pipe','pipe','pipe']})
  const responses=[]
  let waiting,stderr=''
  child.stderr.on('data',data=>{stderr+=data})
  const lines=createInterface({input:child.stdout})
  lines.on('line',line=>{
    if(!line.startsWith('PACKAGE_SCRIPT_RESULT='))return
    const result=JSON.parse(line.slice('PACKAGE_SCRIPT_RESULT='.length));responses.push(result)
    if(result.error)waiting.reject(Error(result.error))
    else waiting.resolve(result.reply)
    waiting=undefined
  })
  const close=new Promise(resolve=>child.on('close',resolve))
  const native=message=>new Promise((resolve,reject)=>{
    assert.equal(waiting,undefined)
    waiting={resolve,reject}
    child.stdin.write(JSON.stringify(message)+'\n')
  })
  child.on('error',error=>waiting?.reject(error))
  child.on('close',()=>waiting?.reject(Error(stderr||'Native bridge closed')))
  const calls=[],reviews=[]
  let allow=false,checkpoint={}
  globalThis.isTauri=true
  globalThis.packageProbe=async(op,q)=>{
    calls.push({op,...q})
    if(q.op==='capabilities')return {version:'1',platform:'test',tools:{node:true,typescript:true}}
    if(q.op==='models')return {models:[]}
    if(q.op==='permissions')return {mode:'auto',isolated:true}
    if(q.op==='verify')return {matches:true}
    assert.equal(op,'studio')
    assert.ok(['execute','runtime_end','revoke_approval'].includes(q.op),q.op)
    return native(q)
  }
  const unwatch=watchPermissions(()=>{
    const review=permissionsSnapshot().review
    if(review){reviews.push({command:review.command,resolved:review.resolvedCommand});queueMicrotask(()=>review.decide(allow))}
  })
  t.after(async()=>{
    unwatch();delete globalThis.isTauri;delete globalThis.packageProbe
    child.stdin.end();assert.equal(await close,0,stderr);lines.close()
  })
  let c=fixture('Run npm run build')
  const run=async()=>{
    checkpoint={}
    return execute(c,'en',{signal:new AbortController().signal,phase(){},delta(){},
      evidence:row=>Object.assign(checkpoint,row),savePlan:async()=>{}})
  }
  const append=(result,id)=>{
    c.messages.push({...result,...checkpoint,id,role:'assistant',state:'done'})
    c=JSON.parse(JSON.stringify(c))
  }
  const refused=await run()
  assert.match(refused.content,/paused until you approve/)
  assert.equal(checkpoint.packageRun.phase,'failed')
  assert.equal(checkpoint.packageRun.author,'question')
  append(refused,'denied')
  const recovery={...user('retry','Continue')}
  for(const mutate of [x=>x.versions[0].hash='c'.repeat(64),x=>x.messages[1].packageRun.owner='other',
    x=>x.messages[1].packageRun.command=['npm','run','test'],x=>x.messages.push(user('new','A different request'))]){
    const stale=structuredClone(c);mutate(stale)
    assert.equal(packageCommand(stale,recovery),undefined,String(mutate))
  }
  allow=true
  c.messages.push(recovery)
  const built=await run()
  assert.match(built.content,/Build artifacts verified/)
  assert.equal(checkpoint.packageRun.phase,'complete')
  assert.equal(checkpoint.packageRun.author,'question')
  assert.deepEqual(checkpoint.execution[0].packageScript.artifacts,[{path:'dist/sample.txt',bytes:16,sha256:hash('real local build')}])
  assert.deepEqual(reviews.map(r=>r.command),[['npm','run','build'],['npm','run','build']])
  assert.deepEqual(reviews[1].resolved,['node','scripts/build.mjs'])
  append(built,'built')
  assert.equal(packageCommand(c,user('again','Continue')),undefined)
  c.messages.push(user('test','npm test'))
  const tested=await run()
  assert.match(tested.content,/1 passing test cases/)
  assert.equal(checkpoint.execution[0].testPasses,1)
  assert.equal(checkpoint.packageRun.phase,'complete')
  assert.deepEqual(reviews[2].resolved,['node','--experimental-transform-types','--test','tests/value.test.ts'])
  assert.deepEqual(c.versions[0].files,files)
  c=fixture('Run npm run build',typedFiles,'c'.repeat(32))
  const compiled=await run()
  assert.match(compiled.content,/Build artifacts verified/)
  assert.match(compiled.content,/TypeScript 6\.0\.3/)
  assert.equal(checkpoint.packageRun.phase,'complete')
  assert.deepEqual(reviews[3].resolved,['tsc','-p','tsconfig.build.json'])
  const output={
    'dist/value.d.ts':'export declare const triple: (n: number) => number;\n',
    'dist/value.js':'export const triple = (n) => n * 3;\n'
  }
  assert.deepEqual(checkpoint.execution[0].packageScript.artifacts,Object.entries(output).map(([path,text])=>
    ({path,bytes:Buffer.byteLength(text),sha256:hash(text)})))
  assert.deepEqual(c.versions[0].files,typedFiles)
  c=fixture('Run npm run build',{...typedFiles,'src/value.ts':"export const triple=(n:number):number=>'wrong';"},'d'.repeat(32))
  const rejected=await run()
  assert.match(rejected.content,/TS2322/)
  assert.equal(checkpoint.packageRun.phase,'failed')
  assert.equal(checkpoint.execution[0].packageScript.artifacts,undefined)
  assert(!calls.some(q=>q.op==='generate'||q.op==='install'||q.action==='install'||q.op.startsWith('web_')))
  assert.equal(responses.filter(r=>r.reply?.packageScript).length,4)
})
