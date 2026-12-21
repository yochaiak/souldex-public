import assert from 'node:assert/strict'
import {test} from 'node:test'
import {build} from 'vite'
import {compact,expand} from '../src/chat/journal.ts'
import {validPath,validateProject,previewFiles} from '../src/chat/projectFiles.ts'

const buildResult=await build({configFile:false,logLevel:'error',build:{
  write:false,minify:false,ssr:true,rollupOptions:{
    input:'src/chat/changeSet.ts',output:{format:'es'}
  }
}})
const {applyEdits,pack,packSemantic,coversSource,parseProposal,restoreCloser}=await import(
  'data:text/javascript;base64,'+Buffer.from(buildResult.output[0].code).toString('base64'))
const proposal=edits=>parseProposal(JSON.stringify({summary:'',edits}))
const op=(op,path,content='',find='')=>({op,path,content,find})

test('closing delimiter recovery is confined to a single exact declaration and parser error',()=>{
  const name='lib/sort.ts'
  const find='export const projectedItems=items.map(item=>{const key=item.name;return normalize(key)})'
  const content=find.slice(0,-1).replace('item.name','item.displayName')
  const files={[name]:find+'\r\n'},errors=[name+': Unexpected end of input']
  const edit=op('replace',name,content,find)
  const repaired=restoreCloser(files,proposal([edit]),errors)
  assert.equal(repaired.edits[0].content,content+')')
  assert.equal(edit.content,content)
  assert.equal(applyEdits(files,repaired,pack(files,[name],'sort'),true).files[name],content+')\r\n')
  for(const [tree,edits,diagnostics] of [
    [files,[edit],[]],[files,[edit],errors.concat(errors)],
    [files,[edit],['other.ts: Invalid declaration']],
    [files,[edit,edit],errors], [files,[{...edit,op:'write'}],errors],
    [files,[{...edit,content:content+')'}],errors],
    [files,[{...edit,content:content.slice(0,-1)}],errors],
    [files,[{...edit,content:'// '+content}],errors],
    [files,[{...edit,content:content.replace('const key','\nconst key')}],errors],
    [{[name]:find+';'},[edit],errors],[{[name]:find+'\n'+find},[edit],errors],
    [{'lib/old.test.ts':find},[{...edit,path:'lib/old.test.ts'}],['lib/old.test.ts: unexpected EOF']]
  ])assert.equal(restoreCloser(tree,proposal(edits),diagnostics),undefined)
})

test('reject unsafe or aliased project entries before editing',()=>{
  for(const name of ['/.temp','../x','src//odd','src/../x','src/secrets.json','x.env','x/..','node_modules/x','x\\y','src/./file','__proto__','a/CON.txt']){
    assert.equal(validPath(name),false,name)
  }
  for(const tree of [{'x':'1','x/other':'2'},{'src/a':'1','SRC/b':'2'},{'café.ts':'','cafe\u0301.ts':''}]){
    assert.throws(()=>validateProject(tree))
  }
  validateProject({'src/ממשק/קובץ ראשי.ts':'export const a=1','test/a.test.js':''})
})
test('multi-file edits are atomic, require a unique visible match and preserve original tests',()=>{
  const files=Object.freeze({'src/old.ts':'foo bar foo','src/x.js':'export const n=1','test/a.test.js':'assert(n===2)'})
  const shown=pack(files,Object.keys(files),'foo')
  const insert=op('create','src/new.ts','export const y=3')
  for(const bad of [op('replace','src/old.ts','n','foo'),op('write','test/a.test.js',''),op('delete','test/a.test.js'),op('create','src/x.js','')]){
    assert.throws(()=>applyEdits(files,proposal([insert,bad]),shown,true))
  }
  const result=applyEdits(files,proposal([insert,op('replace','src/x.js','n=2','n=1'),op('move','src/old.ts','src/nested/a.ts')]),shown,true)
  assert.equal(result.files['src/x.js'],'export const n=2')
  assert.equal(result.files['src/nested/a.ts'],'foo bar foo')
  assert.equal(files['src/new.ts'],undefined)
  assert.equal(files['src/x.js'],'export const n=1')
  assert.equal(result.changed.length,4)
})
test('bounded context never grants a whole-file overwrite on a partial excerpt',()=>{
  const files={'src/large.ts':'// a\n'.repeat(4500)+'const value=45'}
  const shown=pack(files,Object.keys(files),'value',950)
  assert.equal(shown[0].complete,false)
  assert.ok(shown[0].text.includes('value'))
  assert.throws(()=>applyEdits(files,proposal([op('write','src/large.ts','shortened')]),shown,true))
  const result=applyEdits(files,proposal([op('replace','src/large.ts','value=47','value=45')]),shown,true)
  assert.ok(result.files['src/large.ts'].endsWith('value=47'))
})
test('compiler context can cover separated references without authorizing unseen source',()=>{
  const path='src/consumer.ts',first='const first=convert(2)',second='const second=convert(7)',hidden='const unrelated=42'
  const source=first+'\n'+'// retained context\n'.repeat(350)+hidden+'\n'+'// retained context\n'.repeat(350)+second+'\n'
  const files={[path]:source,'src/alias.ts':'export {parse as convert} from "./core"\n'}
  const ranges=[first,second].map(text=>({start:source.indexOf(text),end:source.indexOf(text)+text.length}))
  const shown=packSemantic(files,[path,'src/alias.ts'],'convert',new Map([[path,ranges]]),new Map([[path,ranges[0].start]]),new Set(),900)
  const views=shown.filter(row=>row.path===path)
  assert.ok(ranges.every(range=>coversSource(source,views,range)))
  assert.equal(views.length,2)
  assert.ok(views.every(row=>!row.complete&&!row.text.includes(hidden)))
  const result=applyEdits(files,proposal([op('replace',path,'const first=convert({value:2})',first),op('replace',path,'const second=convert({value:7})',second)]),shown,true)
  assert.match(result.files[path],/const first=convert\(\{value:2\}\)/u)
  assert.match(result.files[path],/const second=convert\(\{value:7\}\)/u)
  assert.throws(()=>applyEdits(files,proposal([op('replace',path,'const unrelated=0',hidden)]),shown,true))
  assert.throws(()=>applyEdits(files,proposal([op('write',path,'shortened')]),shown,true))
  assert.throws(()=>applyEdits(files,proposal([op('replace',path,'changed',source)]),shown,true))
  const hugeSources={'one.ts':'export function parse(){\n'+'// a retained line\n'.repeat(300)+'return 1\n}',
    'two.ts':'export function use(){\n'+'// another retained line\n'.repeat(300)+'return parse()\n}'}
  const hugeRanges=new Map(Object.entries(hugeSources).map(([name,text])=>[name,[{start:0,end:text.length}]]))
  const bounded=packSemantic(hugeSources,Object.keys(hugeSources),'parse',hugeRanges,new Map([['one.ts',16],['two.ts',hugeSources['two.ts'].lastIndexOf('parse')]]),new Set(),1000)
  assert.deepEqual(new Set(bounded.map(row=>row.path)),new Set(Object.keys(hugeSources)))
  assert.ok(bounded.every(row=>!coversSource(hugeSources[row.path],[row],hugeRanges.get(row.path)[0])))
})
test('the private journal shares unchanged bodies and restores nonconsecutive parents',()=>{
  const a={'docs/a.md':'text','src/chat/client.ts':'source'}
  const chat={id:'chat',versions:[{id:'a',project:true,files:a},
    {id:'b',parent:'a',project:true,files:{...a,'docs/a.md':'v2'}},
    {id:'c',parent:'a',project:true,files:{'src/chat/client.ts':'source'}}]}
  const stored=compact(chat)
  assert.equal(stored.dictionary.length,3)
  assert.equal(JSON.stringify(expand(JSON.parse(JSON.stringify(stored)))),JSON.stringify(chat))
  stored.versions[0].contents[0][1]=99
  assert.throws(()=>expand(stored))
  assert.equal(previewFiles(a),undefined)
})

test('single-line insertion requires a visible unique anchor and preserves line endings',()=>{
  const path='src/module.js'
  const source="function label(s) {\r\n  return s\r\n}"
  const files={[path]:source}
  const apply=(opName,find,visible=pack(files,[path],'label'))=>applyEdits(files,
    proposal([op(opName,path,"  if(!s)return ''\n",find)]),visible,true).files[path]
  assert.equal(apply('insert_before','return s'),"function label(s) {\r\n  if(!s)return ''\r\n  return s\r\n}")
  assert.equal(apply('insert_after','function label(s) {'),apply('insert_before','return s'))
  assert.equal(apply('insert_after','}'),source+"\r\n  if(!s)return ''")
  assert.throws(()=>apply('insert_before','return s',[{path,text:'// return s',complete:false,start:1}]))
  assert.throws(()=>apply('insert_before','return'))
  const dup={[path]:'  return s\nreturn s'}
  assert.throws(()=>applyEdits(dup,proposal([op('insert_after',path,'anything','return s')]),pack(dup,[path],''),true))
})

test('narrowing echoed context requires an unchanged exact unique line on both sides',()=>{
  const path='src/footer.js'
  const source='// original header\nconst oldTitle = read()\nrender(oldTitle)\n'
  const run=(body,find,content)=>applyEdits({[path]:body},proposal([op('replace',path,content,find)]),
    pack({[path]:body},[path],''),true)
  const find=source.replace('original','incorrect copy of')
  const content=find.replace('render(','track()\nrender(')
  const edit=run(source,find,content)
  assert.deepEqual(edit.narrowed,[path])
  assert.equal(edit.files[path],source.replace('render(','track()\nrender('))
  assert.throws(()=>run(source+source,find,content))
  assert.throws(()=>run(source.replace('oldTitle =','newTitle ='),find,content))
  assert.throws(()=>run(source.replace('render(','draw('),find,content))
})
