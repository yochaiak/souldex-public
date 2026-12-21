import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {build} from 'vite'

const root=fileURLToPath(new URL('../',import.meta.url))
const entry=root+'selection-test.ts'
const code=`
export {readFiles} from './src/chat/files'
export {candidates,collect} from './src/chat/folderSelection'
export {inspectSelection,readSelection} from './src/chat/projectIntake'
export {voice} from './src/chat/voice'
`
const {output}=await build({root,configFile:false,logLevel:'error',ssr:{noExternal:['@tauri-apps/api']},
  plugins:[{name:'selection-test',resolveId:id=>id===entry?entry:undefined,load:id=>id===entry?code:undefined}],
  build:{ssr:true,write:false,minify:false,rollupOptions:{input:entry,output:{format:'es'}}}})
const {readFiles,candidates,collect,inspectSelection,readSelection,voice}=
  await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))

function fixture(path,onRead=()=>{},text='safe source'){
  const data=new TextEncoder().encode(text)
  return {name:path.split('/').at(-1),webkitRelativePath:path.includes('/')?path:'',type:'text/plain',size:data.byteLength,
    async arrayBuffer(){onRead();return data.buffer}}
}

for(const marker of ['SOULDEX-EXCLUDE','.souldex-exclude']){
  test(marker+' filters ordinary attachments, project intake and folder suggestions before reading',async()=>{
    let reads=0
    const blocked=()=>reads++
    const list=[fixture('Example/skip/only-here.md',blocked,'protected text'),
      fixture('Example/skip/lib/module.ts',blocked),fixture('Example/skip/extra.pdf',blocked),
      fixture('Example/skip2/public.md'),fixture('Example/skip/'+marker,blocked,'')]
    const progress=[]
    const input=await readFiles(list,[],voice.en,{progress:n=>progress.push(n)})
    assert.deepEqual(input.items,[{name:'public.md',text:'safe source'}])
    assert.equal(input.warning,voice.en.excludedFile)
    assert.deepEqual(progress,['public.md'])
    const project=inspectSelection(list)
    assert.deepEqual(project.items.map(s=>s.name),['skip2/public.md'])
    assert.deepEqual(project.filtered,[])
    assert.equal(project.excluded,4)
    const signal=new AbortController().signal
    const copy=await readSelection(project.items,signal,()=>{})
    assert.deepEqual([...copy.keys()],['skip2/public.md'])
    const folder=candidates(list,'only-here')
    assert.deepEqual(folder.items.map(s=>s.path),['skip2/public.md'])
    assert.equal(folder.omitted,4)
    const attachment=await collect(folder.items,'note',[],signal)
    assert.ok(attachment.file.text.includes('safe source'))
    assert.doesNotMatch(JSON.stringify([input,project,attachment]),/only-here|protected text|module.ts|extra.pdf/)
    assert.equal(reads,0)
  })
}

test('markers beyond both scan limits still cover preceding files',()=>{
  const list=[fixture('Example/drop/first.ts'),fixture('Example/keep.ts'),
    ...Array(30000).fill(fixture('Example/.git/skip')),fixture('Example/drop/SOULDEX-EXCLUDE')]
  assert.deepEqual(candidates(list,'first').items.map(s=>s.path),['keep.ts'])
  assert.deepEqual(inspectSelection(list).items.map(s=>s.name),['keep.ts'])
})

test('flat marker selection fails closed before slot limits and ordinary filenames remain eligible',async()=>{
  let reads=0
  const list=['a.txt','b.txt','c.txt','d.txt','e.txt','SOULDEX-EXCLUDE'].map(name=>fixture(name,()=>reads++))
  const result=await readFiles(list,[],voice.he)
  assert.deepEqual(result,{items:[],warning:voice.he.excludedFile})
  assert.equal(reads,0)
  const ok=await readFiles([fixture('reference data.txt'),fixture('SOULDEX-EXCLUDE.txt')],[],voice.en)
  assert.equal(ok.items.length,2)
})
