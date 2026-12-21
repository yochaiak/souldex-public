import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'vite'
async function bundle(name){
  const {output}=await build({configFile:false,ssr:{noExternal:['parse5','entities']},logLevel:'error',build:{write:false,ssr:true,minify:false,
    rollupOptions:{input:'src/chat/'+name+'.ts',output:{format:'es'}}}})
  return import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))
}
const [{assembleProject,priorInterfaces},{dependencyNames,parseRequirements,dependencyContext,renderRequirements}]=
  await Promise.all([bundle('projectAssembly'),bundle('projectDependencies')])
const available=['httpx','pillow','flask','beautifulsoup4','pydantic','pytest','pyyaml','python-dotenv']
const command=['python','inventory.py']

test('the bounded grammar accepts supported numeric declarations without losing identity on bad versions',()=>{
  const input='# Packages\nFlask >= 3.1, < 4 # local\npython_Dotenv\n'
  assert.deepEqual(parseRequirements(input),[{name:'flask',specifier:'>=3.1,<4'},{name:'python-dotenv',specifier:''}])
  assert.deepEqual(dependencyNames(input+'PILLOW==bogus\npillow~=3\n'),['flask','python-dotenv','pillow'])
  for(const text of ['requests @ https://example.invalid','-r other.txt','--trusted-host localhost','flask[extra]',
    'xyz == *','pytest>1,','uvicorn===2','../foo', 'pillow>=1.2.3.4.5','x'.repeat(17000)])
    assert.throws(()=>parseRequirements(text))
})

test('only relevant distributions are candidates, preserving aliases, imports and optional user requirements',()=>{
  const files={'inventory.py':'from PIL import Image\nimport json, httpx as web\nfrom flask import Flask\nimport yaml\nimport tools',
    'flask.py':'','tools/__init__.py':'import dotenv'}
  const context=dependencyContext(files,available,command,'Support pytest too')
  assert.deepEqual(context.required.sort(),['httpx','pillow','python-dotenv','pyyaml'])
  assert.deepEqual(context.choices.sort(),[...context.required,'pytest'].sort())
  assert.equal(dependencyContext({},available,['python','-m','pytest'],'').required[0],'pytest')
})

test('manifest rendering rejects filename headers, option injection, duplicates, omissions and copying a whole catalog',()=>{
  const context=dependencyContext({'inventory.py':'import httpx'},available,command,'')
  const payload=(...rows)=>JSON.stringify({packages:rows.map(([name,specifier=''])=>({name,specifier}))})
  assert.equal(renderRequirements(payload(['httpx','>=0.27, <1']),context),'httpx>=0.27,<1\n')
  for(const value of [payload(),payload(['httpx'],['requirements.txt']),payload(['httpx'],['flask']),
    payload(['httpx'],['HTTPX']),payload(['httpx','\n-o bad']),payload(['httpx','9']),payload(['httpx#any'])])
    assert.throws(()=>renderRequirements(value,context))
})

test('the caller of a future module supplies actual method and constructor calls, including aliases',()=>{
  const files={'screen.py':'from data.stock import Store as Ledger\nledger=Ledger(directory)\njsonify(ledger.find(code))',
    'data/jobs.py':'from .stock import Store\nself.db=Store(folder)\nself.db.adjust(key, count)'}
  const text=priorInterfaces(files,'data/stock.py')
  for(const item of ['Store(directory)','Store.find(code)','Store(folder)','Store.adjust(key, count)'])
    assert.ok(text.includes(item),text)
  assert.ok(Buffer.byteLength(priorInterfaces(files,'data/stock.py',160))<=160)
})

test('dependencies are generated after code without reordering or replacing the user plan',async()=>{
  const calls=[],seen=[]
  const paths=['requirements.txt','inventory.py']
  const plan={summary:'inventory',files:paths.map(path=>({path,purpose:'local'})),
    execution:{kind:'command',usesModel:false,command,steps:[]}}
  const built=await assembleProject({
    request:[{role:'user',content:'Build an inventory tool.'}],environment:'catalog',packages:available,
    progress(){},issue(){},signal:new AbortController().signal,checkpoint:async files=>seen.push(files),
    call:async(purpose,prompt)=>{
      calls.push(purpose)
      if(purpose==='project_manifest')return JSON.stringify(plan)
      if(purpose==='project_file')return 'from PIL import Image'
      assert.equal(purpose,'project_dependencies')
      const message=prompt.at(-1).content
      assert.match(message,/pillow/)
      assert.doesNotMatch(message,/beautifulsoup4/)
      return JSON.stringify({packages:[{name:'Pillow',specifier:''}]})
    }})
  assert.deepEqual(calls,['project_manifest','project_file','project_dependencies'])
  assert.deepEqual(built.plan,plan)
  assert.deepEqual(Object.keys(seen[0]),['inventory.py'])
  assert.equal(seen.at(-1)['requirements.txt'],'pillow\n')
})

