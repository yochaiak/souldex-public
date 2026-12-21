import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {createInterface} from 'node:readline'

const worker=await readFile(new URL('../scripts/execute-project.py',import.meta.url),'utf8')
// The allowlist is unmodified. All installed-looking files below are local
// fictional stubs, and Python -S excludes host site packages. Never install.
const stub=[
  'try:',
  '    import orjson',
  'except ImportError as reason:',
  '    raise ImportError("Fictional renderer requires an extra") from reason',
  'class Typeline: pass'
].join('\n')
const via='from h11.folio import Typeline'
const expected={provider:'h11',missing:'orjson'}

async function entry(t,options={}){
  const root=await mkdtemp('/private/tmp/.souldex-')
  t.after(()=>rm(root,{recursive:true,force:true}))
  const deps='.souldex-deps'
  const write=async(path,data)=>{
    const file=join(root,path)
    await mkdir(join(file,'..'),{recursive:true})
    await writeFile(file,data)
  }
  await mkdir(join(root,deps,'h11-0.0.1.dist-info'),{recursive:true})
  await write('requirements.txt',options.manifest??'h11\n')
  await write(deps+'/h11/__init__.py','')
  await write(deps+'/h11/folio.py',options.body??stub)
  const module=options.module
  const path=module?module.replaceAll('.','/')+'.py':'main.py'
  await write(path,options.entry??via)
  for(const [file,source] of Object.entries(options.extra??{}))await write(file,source)
  const command=module?['python','-m',module]:['python','main.py']
  const child=spawn('/opt/homebrew/bin/python3.14',['-IBSu','-c',worker],{
    cwd:root,env:{HOME:root,TMPDIR:root,SOULDEX_DIAGNOSTICS:options.disabled?'0':'1'},
    timeout:10000,stdio:['pipe','pipe','inherit']
  })
  const end=once(child,'close')
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
  try{
    child.stdin.write(JSON.stringify({op:options.op??'launch',command})+'\n')
    const row=await lines.next()
    assert.equal(row.done,false)
    assert.ok(Buffer.byteLength(row.value)<128*1024)
    return JSON.parse(row.value)
  }finally{
    child.stdin.end()
    assert.deepEqual(await end,[0,null])
    assert.equal((await lines.next()).done,true)
  }
}

test('a declared provider can require a second absent module at import',async t=>{
  const result=await entry(t)
  assert.equal(result.exitCode,1,result.output)
  assert.match(result.output,/ModuleNotFoundError: No module named 'orjson'/)
  assert.match(result.output,/ImportError: Fictional renderer/)
  assert.deepEqual(result.importEvidence,expected,result.output)
})

for(const namespace of [false,true])test('python -m through a named facade with '+(namespace?'an isolated namespace':'an inert initializer'),async t=>{
  const result=await entry(t,{module:'press.render',entry:'from h11.feature import Print',
    extra:{'.souldex-deps/h11/feature.py':'from .folio import Typeline as Print',
      ...(namespace?{}:{'press/__init__.py':'"No executable initialization"\npass'})}})
  assert.equal(result.exitCode,1,result.output)
  assert.match(result.output,/<frozen runpy>.*_run_module_as_main/)
  assert.match(result.output,/<frozen runpy>.*_run_code/)
  assert.deepEqual(result.importEvidence,expected,result.output)
})

for(const [label,options] of [
  ['inactive diagnostics',{disabled:true}],
  ['run action',{op:'run'}],
  ['already declared',{manifest:'h11\norjson\n'}],
  ['conflicting local module',{extra:{'orjson.py':'raise ModuleNotFoundError("No module named \'orjson\'")'}}],
  ['fallback branch',{body:stub.replace('raise ImportError("Fictional renderer requires an extra") from reason','pass'),
      entry:via+'\nraise AssertionError("independent failure")'}],
  ['constructor assertion',{body:'class Typeline:\n    def __init__(self):\n        raise AssertionError("missing optional feature")',entry:via+'\nTypeline()'}],
  ['executable initializer',{module:'press.render',extra:{'press/__init__.py':'build=2'}}],
  ['competing namespace',{module:'press.render',extra:{'.souldex-deps/press/other.py':'pass'}}],
  ['ambiguous re-export',{entry:'from h11.feature import Print',extra:{
    '.souldex-deps/h11/feature.py':'from .folio import Typeline as Print\nPrint=None'}}]
])test(label+' passes through the actual failure without import evidence',async t=>{
  const result=await entry(t,options)
  assert.equal(result.exitCode,1,result.output)
  assert.ok(result.output.includes('Traceback'),result.output)
  assert.equal(Object.hasOwn(result,'importEvidence'),false)
})

// The actual import still fails in the child. Vary only how the exception
// is printed, as a formatter may omit or misquote a source excerpt.
const formatted=expression=>[
  'import sys, traceback',
  'def report(*error):',
  '    text = "".join(traceback.format_exception(*error))',
  '    sys.stderr.write('+expression+')',
  'sys.excepthook = report',
  via
].join('\n')

for(const [label,entryText,body] of [
  ['multiline source','from h11.folio import (\n    Typeline,\n)',
      stub.replace('("Fictional renderer requires an extra")','(\n        "Fictional renderer requires an extra"\n    )')],
  ['inline comment',via+'  # local feature'],
  ['missing source excerpts',formatted('"\\n".join(line for line in text.splitlines() if not line.startswith("    "))+"\\n"')]
])test(label+' retains an independently matched provider and missing package',async t=>{
  const result=await entry(t,{entry:entryText,body})
  assert.equal(result.exitCode,1,result.output)
  assert.deepEqual(result.importEvidence,expected,result.output)
})

for(const [label,alter] of [
  ['project import','text.replace("from h11.folio import Typeline", "import math")'],
  ['provider import','text.replace("import orjson", "import json")'],
  ['provider error','text.replace("raise ImportError", "raise ValueError")'],
  ['second error','text.replace("ImportError: Fictional", "ValueError: unrelated\\nImportError: Fictional")']
])test('contradictory '+label+' does not identify a dependency',async t=>{
  const result=await entry(t,{entry:formatted(alter)})
  assert.equal(result.exitCode,1,result.output)
  assert.match(result.output,/ImportError: Fictional renderer/)
  assert.equal(Object.hasOwn(result,'importEvidence'),false)
})

for(const binding of ['del Print','try: pass\nexcept Exception as Print: pass',
  'match 1:\n    case Print: pass','match []:\n    case [*Print]: pass',
  'match {}:\n    case {**Print}: pass']){
  test('a facade with another binding is ambiguous · '+binding.split('\n').at(-1).trim(),async t=>{
    const result=await entry(t,{entry:'from h11.feature import Print',extra:{
      '.souldex-deps/h11/feature.py':'from .folio import Typeline as Print\n'+binding}})
    assert.equal(result.exitCode,1,result.output)
    assert.match(result.output,/ImportError: Fictional renderer/)
    assert.equal(Object.hasOwn(result,'importEvidence'),false)
  })
}

// The manifest owns h11. A second local stub has its own installation
// identity but no direct declaration. It must never replace the provider.
const api='from h11.feature import Print'
const forward='from anyio.glyph import Typeline as Print'
const transit=({root='anyio',installed=true,facade=forward,body=stub,extra={},...options}={})=>({
  entry:api,...options,
  extra:{
    '.souldex-deps/h11/feature.py':facade,
    ['.souldex-deps/'+root+'/__init__.py']:'',
    ['.souldex-deps/'+root+'/glyph.py']:body,
    ...(installed?{['.souldex-deps/'+root+'-0.0.2.dist-info/METADATA']:'Name: '+root+'\nVersion: 0.0.2\n'}:{}),
    ...extra
  }
})

for(const [label,options] of [
  ['module',{}],
  ['package',{entry:'from h11 import Print',extra:{'.souldex-deps/h11/__init__.py':forward}}],
  ['dotted entry and normalized distribution',{module:'catalog.view',root:'typing_extensions',
    facade:'from typing_extensions.glyph import Typeline as Print'}]
])test('one independently installed public re-export retains the declared owner · '+label,async t=>{
  const result=await entry(t,transit(options))
  assert.equal(result.exitCode,1,result.output)
  assert.match(result.output,/ModuleNotFoundError: No module named 'orjson'/)
  assert.match(result.output,/ImportError: Fictional renderer/)
  assert.deepEqual(result.importEvidence,expected,result.output)
})

for(const [label,options] of [
  ['no second installation identity',{installed:false}],
  ['declared but no installed identity',{installed:false,manifest:'h11\nanyio\n'}],
  ['two installation identities',{extra:{'.souldex-deps/anyio-0.0.3.dist-info/METADATA':''}}],
  ['not in the public catalog',{root:'fictionalink',facade:forward.replace('anyio','fictionalink')}],
  ['local namespace collision',{extra:{'anyio/unrelated.py':'pass'}}],
  ['local module alias collision',{extra:{'AnyIO.pyc':'unrelated'}}],
  ['missing package already declared',{manifest:'h11\norjson\n'}],
  ['shadowed exported binding',{facade:forward+'\ndel Print'}],
  ['different named import',{facade:forward.replace('as Print','as Another')}],
  ['wildcard',{facade:'from anyio.glyph import *'}],
  ['second hop',{facade:'from anyio.indirect import Print',extra:{'.souldex-deps/anyio/indirect.py':forward}}],
  ['changed facade excerpt',{entry:formatted('text.replace("from anyio.glyph import Typeline", "from another import Typeline")').replace(via,api)}],
  ['changed guarded source excerpt',{entry:formatted('text.replace("import orjson","import json")').replace(via,api)}],
  ['changed raise site',{entry:formatted('text.replace("line 4, in <module>", "line 3, in <module>")').replace(via,api)}],
  ['unexpected intermediate exception',{entry:formatted('text.replace("ImportError: Fictional","ValueError: unknown\\nImportError: Fictional")').replace(via,api)}]
])test('withhold external re-export evidence · '+label,async t=>{
  const result=await entry(t,transit(options))
  assert.equal(result.exitCode,1,result.output)
  assert.match(result.output,/ImportError: Fictional renderer/)
  assert.equal(Object.hasOwn(result,'importEvidence'),false,result.output)
})

test('an exact failing first import is independent of unreachable initialization',async t=>{
  const body=stub.replace('    import orjson','    import orjson\n    if hasattr(orjson,"convert"):\n        convert = orjson.convert')
  const result=await entry(t,{body})
  assert.deepEqual(result.importEvidence,expected,result.output)
})

for(const [name,init] of [['earlier statement','    x=0\n    import orjson'],['shared line','    import orjson; x=0']])
  test('do not infer a direct import after ambiguous initialization · '+name,async t=>{
    const result=await entry(t,{body:stub.replace('    import orjson',init)})
    assert.equal(result.exitCode,1)
    assert.equal(result.importEvidence,undefined)
  })
