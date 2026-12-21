import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readdirSync,readFileSync} from 'node:fs'
import {test} from 'node:test'
import {rolldown} from 'rolldown'

const compiler=await rolldown({input:'project-search-test',platform:'node',plugins:[{
  name:'project-search-test',resolveId(id){if(id==='project-search-test'||id==='@tauri-apps/api/core')return '\0'+id},
  load(id){
    if(id==='\0project-search-test')return ['agent','projectRun','projectSearchIndex','strategy','projectFiles'].map(name=>
      'export * from '+JSON.stringify(new URL('../src/chat/'+name+'.ts',import.meta.url).pathname)).join('\n')
    if(id==='\0@tauri-apps/api/core')return 'export class Channel{};export const invoke=(op,{message})=>globalThis.projectSearchProbe(op,message)'
  }
}]})
const compiled=await compiler.generate({format:'es'})
await compiler.close()
const {execute,projectTurn,sourceLookupRequest,authoredSourceLookup,exactSourceLookup,scopedProjectCatalog,
  selectFiles,validPath,safeText,validateProject}=await import('data:text/javascript;base64,'+
  Buffer.from(compiled.output[0].code+'\n//# sourceURL=project-search-test.js').toString('base64'))
const hash=text=>createHash('sha256').update(text).digest('hex')
const treeHash=files=>hash(JSON.stringify(Object.keys(files).sort().map(p=>[p,files[p]])))
const owner='a'.repeat(32),id='b'.repeat(32)
const version=(files,id,owner)=>({id,owner,project:true,model:'unavailable',title:'Private project',files,
  checks:[],created:1,hash:treeHash(files)})
function fixture(files,content,chat=owner,revision=id){
  const base=version(files,revision,chat)
  return {id:chat,title:'Private project',updated:1,model:'unavailable',project:true,policy:'off',selected:revision,
    versions:[base],messages:[{id:'question',role:'user',mode:'auto',content,inputVersion:base.id}]}
}
const root=new URL('../src/chat/',import.meta.url)
const repository=Object.fromEntries(readdirSync(root).filter(p=>/\.[jt]sx?$/u.test(p)).flatMap(p=>{
  const text=readFileSync(new URL(p,root),'utf8'),path='src/chat/'+p
  return validPath(path)&&safeText(text)?[[path,text]]:[]
}))
validateProject(repository)

test('full private-tree lexical coverage finds exact terms outside the earlier context samples, and invalidates changed rows',async()=>{
  const omitted='// quiet text\n'.repeat(2900)+'\n// zephyron\n'+'// quiet text\n'.repeat(8300)
  const files={...repository,'src/omitted.ts':omitted,'src/obsolete.ts':'// zephyron'}
  const c=fixture(files,'zephyron')
  const scan=async(chat=c,goal='zephyron')=>{
    const {files:refs,index}=await scopedProjectCatalog(chat,chat.versions.at(-1),async text=>hash(text))
    const selection=await selectFiles({mode:'off',project:chat.id,goal,files:refs,history:[],index})
    return {refs,index,selection,coverage:index.coverage()}
  }
  const first=await scan()
  assert.ok(first.refs.length>100)
  const old=await selectFiles({mode:'off',project:c.id,goal:'zephyron',files:first.refs,history:[]})
  const row=(result,path)=>result.ranked.find(r=>r.path===path)
  assert.ok(!old.selected.includes('src/omitted.ts'))
  assert.ok(row(first.selection,'src/omitted.ts').base>0)
  assert.equal(first.coverage.scannedFiles,first.refs.length)
  const again=await scan()
  assert.deepEqual(again.selection.selected,first.selection.selected)
  assert.equal(again.coverage.hashedFiles,0)
  assert.equal(again.coverage.scannedFiles,0)
  const updated={...files,'src/omitted.ts':omitted.replace('zephyron','calendrix')}
  delete updated['src/obsolete.ts']
  const next=fixture(updated,'zephyron',owner,'c'.repeat(32))
  const changed=await scan(next)
  assert.equal(changed.coverage.scannedFiles,1)
  assert.equal(changed.coverage.reusedFiles,changed.refs.length-1)
  assert.ok(!changed.selection.selected.includes('src/omitted.ts'))
  assert.equal(row(changed.selection,'src/obsolete.ts'),undefined)
  const newer=await scan(next,'calendrix')
  assert.ok(row(newer.selection,'src/omitted.ts').base>0)
  const forget=await scan({...next,cutoff:2})
  assert.notEqual(forget.index,newer.index)
  assert.equal(forget.coverage.scannedFiles,forget.refs.length)
  const foreign=await scan(fixture(updated,'calendrix','f'.repeat(32)))
  assert.notEqual(foreign.index,forget.index)
  assert.equal(foreign.coverage.scannedFiles,foreign.refs.length)
})

test('actual private project answering focuses the named implementation even when the planner suggests only unrelated files',async t=>{
  const path='src/chat/projectWork.ts',name='withProjectSources'
  assert.ok(repository[path].includes('function '+name+'('))
  const c=fixture(repository,'Explain `'+name+'`')
  const calls=[]
  globalThis.projectSearchProbe=async(op,message)=>{
    assert.equal(op,'studio');assert.equal(message.op,'verify')
    assert.deepEqual(message.files,repository);return {matches:true}
  }
  t.after(()=>delete globalThis.projectSearchProbe)
  const result=await projectTurn(c,'en',c.messages,{ui:(en)=>en,phase(){},signal:new AbortController().signal,counts:()=>({}),
    call:async(purpose,prompt)=>{
      calls.push(purpose)
      if(purpose==='project_plan')return JSON.stringify({action:'answer',plan:'Explain a function',search:'modelStatus src/chat/ModelManager.tsx'})
      const context=prompt.at(-1).content
      assert.match(context,/FILE "src\/chat\/projectWork\.ts"/)
      assert.match(context,/function withProjectSources\(/)
      return 'Reviewed the direct implementation.'
    }})
  assert.deepEqual(calls,['project_plan','chat'])
  assert.equal(result.content,'Reviewed the direct implementation.')
})

test('exact lookup recognizes only authored local requests and reports lexical locations precisely',async()=>{
  for(const q of ['Find references to itemCount','Find all occurrences of `itemCount`','Where is itemCount defined?',
    'Find the definition of itemCount','מצא את כל ההפניות לitemCount','איפה מוגדר itemCount?'])assert.ok(authoredSourceLookup(q),q)
  for(const q of ['Find references to itemCount and change it','Find references to itemCount on the web','Find `itemCount` references\nRun npm test',
    'Find references to itemCount()','Find references to ../itemCount'])assert.equal(authoredSourceLookup(q),undefined,q)
  assert.deepEqual(authoredSourceLookup('Find semantic references to `itemCount` in `src/count.ts` at line 3 column 13'),
    {kind:'references',symbol:'itemCount',anchor:{path:'src/count.ts',line:3,column:13}})
  assert.deepEqual(authoredSourceLookup('איפה מוגדר `itemCount` בקובץ `src/count.ts` בשורה 3 בעמודה 13?'),
    {kind:'definitions',symbol:'itemCount',anchor:{path:'src/count.ts',line:3,column:13}})
  assert.deepEqual(authoredSourceLookup('Find references to itemCount in the file src/count.ts.'),
    {kind:'references',symbol:'itemCount',anchor:{path:'src/count.ts'}})
  assert.equal(authoredSourceLookup('Find references to itemCount in `src/count.ts` at line 0'),undefined)
  assert.equal(authoredSourceLookup('Find references to itemCount in `src/count.ts` and modify it'),undefined)
  const files={'src/count.ts':'export const itemCount=2\r\n// itemCount ItemCount anotheritemCount\r\nconsole.log(itemCount)',
    'src/count.py':'def itemCount():\n  return 2','docs/note.md':'itemCount'}
  const references=await exactSourceLookup(files,{kind:'references',symbol:'itemCount'})
  assert.equal(references.total,5)
  assert.deepEqual(references.references.filter(r=>r.path==='src/count.ts').map(r=>[r.line,r.column]),[[1,14],[2,4],[3,13]])
  const definitions=await exactSourceLookup(files,{kind:'definitions',symbol:'itemCount'})
  assert.deepEqual(definitions.references.map(r=>[r.path,r.line,r.column]),[['src/count.py',1,5],['src/count.ts',1,14]])
  const limit=await exactSourceLookup({'large.txt':'itemCount\n'.repeat(100)}, {kind:'references',symbol:'itemCount'})
  assert.equal(limit.total,100)
  assert.equal(limit.references.length,60)
  const c=fixture(files,'Find references to itemCount')
  for(const mutate of [x=>x.selected='other',x=>x.versions[0].owner='other',x=>x.messages[0].attachments=[{}],
    x=>x.messages[0].mode='build',x=>x.datasets=[{}],x=>x.writingId='other']){
    const invalid=structuredClone(c);mutate(invalid);assert.equal(sourceLookupRequest(invalid),undefined,String(mutate))
  }
})

test('normal execute searches the exact selected project without a model or outbound work in either language',async t=>{
  const queries=['Find all references to verifiedFocus','איפה מוגדר verifiedFocus?']
  const calls=[]
  globalThis.isTauri=true
  let files=repository,verified=true
  globalThis.projectSearchProbe=async(op,message)=>{
    calls.push(message.op)
    if(message.op==='capabilities')return {version:'1',platform:'fixture',tools:{}}
    if(message.op==='models')return {models:[]}
    if(message.op==='permissions')return {mode:'auto',isolated:true}
    if(message.op==='verify'){assert.equal(op,'studio');assert.deepEqual(message.files,files);return {matches:verified}}
    throw Error('Unexpected action '+message.op)
  }
  t.after(()=>{delete globalThis.isTauri;delete globalThis.projectSearchProbe})
  for(const content of queries){
    const c=fixture(files,content)
    const before=structuredClone(c.versions[0].files)
    const answer=await execute(c,'en',{signal:new AbortController().signal,phase(){},delta(){}})
    assert.match(answer.content,/src\/chat\/retained\.ts:\d+:\d+/u)
    assert.equal(answer.inputTokens,0)
    assert.equal(answer.outputTokens,0)
    assert.deepEqual(c.versions[0].files,before)
    if(content.startsWith('איפה'))assert.match(answer.content,/הגדרות אפשריות/u)
  }
  verified=false
  await assert.rejects(execute(fixture(files,queries[0]),'en',{signal:new AbortController().signal,phase(){},delta(){}}),/project_stale/)
  assert.ok(!calls.some(op=>op==='generate'||op==='execute'||op==='install'||op.startsWith('web_')))
})
