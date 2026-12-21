import assert from 'node:assert/strict'
import {test} from 'node:test'
import {rolldown} from 'rolldown'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
import {existsSync,mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createHash} from 'node:crypto'

const root=fileURLToPath(new URL('../../../',import.meta.url))
const python='/opt/homebrew/bin/python3.11'
const installed=existsSync(python)&&existsSync(join(root,'.private/data-1/duckdb'))
const bundle=await rolldown({input:'mixed-overview',platform:'node',plugins:[{name:'local-commands',
  resolveId:id=>id==='mixed-overview'?'\0app':id==='@tauri-apps/api/core'?'\0ipc':undefined,
  load:id=>id==='\0app'?['dataTurn','dataCollectionOverview','dataVerification'].map(k=>
    'export * from '+JSON.stringify(join(root,'apps/desktop/src/chat',k+'.ts'))).join('\n'):
    id==='\0ipc'?'export class Channel{}; export const invoke=(cmd,{message})=>globalThis.mixedIPC(cmd,message)':undefined}]})
const {output}=await bundle.generate({format:'es'});await bundle.close()
const {analyzeData,mixedOverview,DataVerifier,overviewPlan}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))

test('a broad mixed local question uses native receipts and the real worker even without a model',{skip:!installed},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'souldex-overview-'));t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const cache=join(dir,'cache'),scratch=join(dir,'scratch');mkdirSync(cache);mkdirSync(scratch)
  const inputs=[['brief.txt','The source records local observations.'],['amount.csv','label,amount\nA,2\nB,7\n']]
  const files=inputs.map(([name,body],i)=>{
    const path=join(dir,name);writeFileSync(path,body)
    return {id:'fixture'+i,name,path,bytes:Buffer.byteLength(body),version:createHash('sha256').update(body).digest('hex')}
  })
  const ref={id:'a'.repeat(32),version:'c'.repeat(64),name:'Mixed collection',bytes:files.reduce((n,f)=>n+f.bytes,0),
    files:2,formats:{txt:1,csv:1},formatBytes:{txt:files[0].bytes,csv:files[1].bytes},directory:true}
  for(const q of ['What does this data say?','Give me an overview of this collection.','מה הנתונים האלה אומרים?'])assert.ok(mixedOverview(q,[ref],1),q)
  for(const q of ['What does this data say about costs?','What is the sum of amount?','Summarize the documents.',
    'Describe this data and calculate the sum of amount.','Investigate this collection further'])assert.equal(mixedOverview(q,[ref],1),false,q)
  assert.equal(mixedOverview('What is in this data?',[{...ref,live:true}],1),false)
  const calls=[],receipts=new Map()
  let fail=false
  globalThis.mixedIPC=(command,m)=>{
    assert.equal(command,'data')
    assert.deepEqual(m.sources,[ref.id]);assert.deepEqual(m.versions,[ref.version])
    if(m.op==='list')return [ref]
    assert.equal(m.op,'query')
    calls.push(m.plan.inventory)
    if(m.plan.inventory==='collection'&&fail)throw Error('data_limit')
    if(receipts.has(m.plan.inventory))return structuredClone(receipts.get(m.plan.inventory))
    const boot="import sys,runpy;sys.path.extend(sys.argv[1:]);runpy.run_module('data_worker',run_name='__main__')"
    const job={op:'query',plan:m.plan,files,version:ref.version,cache,scratch,threads:1,memory:128<<20,maxSpill:64<<20}
    const p=spawnSync(python,['-IBS','-c',boot,join(root,'apps/desktop/scripts'),join(root,'.private/data-1'),join(root,'.private/office-1')],
      {cwd:dir,encoding:'utf8',timeout:10000,input:JSON.stringify(job)})
    assert.equal(p.status,0,p.stderr)
    const result=p.stdout.trim().split('\n').map(JSON.parse).find(x=>x.result)?.result
    assert.ok(result,p.stdout)
    receipts.set(m.plan.inventory,structuredClone(result))
    return result
  }
  t.after(()=>delete globalThis.mixedIPC)
  const ask=(content,locale='en')=>analyzeData({id:'b'.repeat(32),policy:'off',datasets:[ref],messages:[{role:'user',id:'u',content,datasets:[ref]}]},locale,
    {signal:new AbortController().signal,phase(){},ui:a=>a,hasModel:false,call(){assert.fail('unexpected model')}})
  const result=await ask('What does this data say?')
  assert.deepEqual(calls,['files','collection'])
  assert.deepEqual(result.data.rows,[['t1','amount.csv','2','2']])
  assert.equal(result.data.collectionOverview.documents,1)
  assert.equal(result.data.collectionOverview.tableFiles,1)
  assert.match(result.content,/amount\.csv · \*\*2\*\* rows/)
  assert.match(result.content,/Document evidence/)
  assert.match(result.content,/\[S1\]/)
  assert.match(result.content,/Investigate this collection further/)
  assert.equal(result.data.verification.operations,2)
  const he=await ask('מה הנתונים האלה אומרים?','he')
  assert.match(he.content,/נתונים מובנים/)
  assert.match(he.content,/ראיות ממסמכים/)
  assert.equal(he.data.verification.operations,2)
  for(const mutate of [d=>d.collectionOverview.tableFiles=99,d=>d.collectionOverview.selectedDocuments=7,
    d=>d.rows[0][3]='-1',d=>d.collectionOverview.schema[0].id='t0',d=>d.citations[0].id='t1',
    d=>d.collectionOverview.formats[0][1]='9']){
    const corrupt=structuredClone(receipts.get('collection'));mutate(corrupt)
    assert.throws(()=>new DataVerifier(ref.version,false).verify(corrupt,overviewPlan('collection')),/data_verification/)
  }
  fail=true
  const partial=await ask('What does this data say?')
  assert.equal(partial.data.plan.inventory,'files')
  assert.equal(partial.data.complete,false)
  assert.equal(partial.data.fallback,true)
  assert.match(partial.content,/could not be completed/)
})
