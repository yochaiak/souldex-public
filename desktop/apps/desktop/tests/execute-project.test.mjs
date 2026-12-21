import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {link, mkdir, mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises'
import {createServer} from 'node:http'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import test from 'node:test'

// Exercise the actual supervisor and macOS sandbox, with a different private
// workspace for every check. No normal test accesses a package registry.
const source=await readFile(new URL('../scripts/execute-project.py',import.meta.url),'utf8')
const python='/opt/homebrew/bin/python3.14'
async function scratch(t) {
  const cwd=await mkdtemp('/private/tmp/.souldex-')
  t.after(()=>rm(cwd,{recursive:true,force:true}))
  return cwd
}

async function invoke(cwd,request,{env={},inspect}={}) {
  const child=spawn(python,['-IBSu','-c',source],{
    cwd,env:{SOULDEX_NODE:process.execPath,HOME:cwd,TMPDIR:cwd,...env},
    timeout:30000,stdio:['pipe','pipe','inherit']
  })
  const end=once(child,'close')
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
  try {
    child.stdin.write(JSON.stringify(request)+'\n')
    const first=await lines.next()
    assert.ok(!first.done,'supervisor exited before replying')
    assert.ok(Buffer.byteLength(first.value)<128*1024,'native response frame overflow')
    const result=JSON.parse(first.value)
    assert.equal(result.ok,result.exitCode===0)
    if (inspect) await inspect(result,child,lines)
    return result
  } finally {
    child.stdin.end()
    assert.deepEqual(await end,[0,null])
    assert.equal((await lines.next()).done,true,'multiple supervisor replies')
  }
}
const run=(...command)=>({op:'run',command})
const launch=(...command)=>({op:'launch',command})
const bind=async (t,key)=>{
  const server=createServer((req,res)=>res.end(req.url==='/'+key+'/api/tags'?'isolated':'no access'))
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  return server.address().port
}

test('environment discovery reports available runtimes and normalized dependencies',async t=>{
  const cwd=await scratch(t)
  await writeFile(join(cwd,'requirements.txt'),'# Libraries\nFlask>=3.0, <4\npython_dotenv\n')
  const result=await invoke(cwd,{op:'discover'})
  assert.ok(result.ok,result.output)
  assert.match(result.tools.python,/Python 3\./)
  assert.match(result.tools.node,/^v[0-9]/)
  assert.ok(result.packages.includes('flask'))
  assert.deepEqual(result.installed,[])
  assert.deepEqual(result.requirements,['flask>=3.0,<4','python-dotenv'])
  assert.equal(result.inferencePort,0)
})

test('installer refuses private names, remote references, options and paths before spawning',async t=>{
  const cwd=await scratch(t)
  for (const spec of ['not-public-42','--index-url https://other.invalid','flask @ file:///tmp/local',
                      './wheel.whl','requests[other]','pytest==1,','flask\n-r another.txt']) {
    await writeFile(join(cwd,'requirements.txt'),spec)
    const refused=await invoke(cwd,{op:'install',command:[]})
    assert.equal(refused.exitCode,126,spec)
    assert.match(refused.output,/requirements\.txt line/)
    assert.doesNotMatch(refused.output,/other\.invalid|not-public-42/)
  }
})

test('Python can run database tests but cannot read a sibling, write outside or spawn',async t=>{
  const cwd=await scratch(t)
  const other=await scratch(t)
  const file=join(other,'marker')
  await writeFile(file,'preserved')
  await writeFile(join(cwd,'test_data.py'),[
    'import os, sqlite3, subprocess, unittest',
    'from pathlib import Path',
    'class Data(unittest.TestCase):',
    '    def test_scope(self):',
    '        self.assertNotIn("OUTSIDE_VALUE", os.environ)',
    '        with sqlite3.connect("test.db") as db:',
    '            db.execute("create table t(n)")',
    '            db.execute("insert into t values(42)")',
    '            self.assertEqual(db.execute("select n from t").fetchone(),(42,))',
    '        with self.assertRaises(PermissionError): Path("'+file+'").read_text()',
    '        with self.assertRaises(PermissionError): Path("'+file+'").write_text("changed")',
    '        with self.assertRaises(PermissionError): subprocess.run(["/bin/pwd"])'
  ].join('\n'))
  const result=await invoke(cwd,run('python','-m','unittest','discover'),{env:{OUTSIDE_VALUE:'false'}})
  assert.equal(await readFile(file,'utf8'),'preserved')
  assert.ok(result.ok,result.output)
  assert.match(result.output,/Ran 1 test/)
  assert.ok(result.peakRssBytes>0)
})

test('no one can use a link, shell or unapproved utility to leave the workspace',async t=>{
  const cwd=await scratch(t)
  const other=await scratch(t)
  const file=join(other,'note.txt')
  await writeFile(file,'unrelated')
  await writeFile(join(cwd,'local.txt'),'current')
  assert.equal((await invoke(cwd,run('cat','local.txt'))).exitCode,126)
  assert.equal((await invoke(cwd,{...run('cat','local.txt'),full:true})).output,'current')
  assert.equal((await invoke(cwd,{...run('sh','-c','pwd'),full:true})).exitCode,126)
  assert.equal((await invoke(cwd,{...run('cat',file),full:true})).ok,false)
  for (const make of [link,symlink]) {
    const path=join(cwd,'alias')
    await make(file,path)
    const result=await invoke(cwd,{...run('cat','alias'),full:true})
    assert.equal(result.exitCode,126)
    assert.match(result.output,/link or a special file/)
    await rm(path)
  }
})

test('Node test runner executes inside the sandbox and reports failures',async t=>{
  const cwd=await scratch(t)
  const other=await scratch(t)
  const path=join(other,'marker')
  await writeFile(path,'outside')
  const testFile=join(cwd,'files.test.cjs')
  await writeFile(testFile,[
    'const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs")',
    'test("private",()=>{',
    ' fs.writeFileSync("current.txt","saved")',
    ' assert.equal(fs.readFileSync("current.txt","utf8"),"saved")',
    ' assert.throws(()=>fs.readFileSync("'+path+'"), {code:"ERR_ACCESS_DENIED"})',
    ' assert.equal(process.permission.has("child"),false)',
    '})'
  ].join('\n'))
  const good=await invoke(cwd,run('node','--test'))
  assert.ok(good.ok,good.output)
  assert.match(good.output,/# pass 1/)
  await writeFile(testFile,'throw Error("mismatch detected")')
  const bad=await invoke(cwd,run('node','--test'))
  assert.equal(bad.ok,false)
  assert.match(bad.output,/mismatch detected/)
})

test('the fixed TypeScript package compiler reads the approved config tree and writes only disposable build outputs',async t=>{
  const cwd=await scratch(t),outside=await scratch(t)
  const compiler={
    helper:await readFile(new URL('../scripts/project-typescript.cjs',import.meta.url),'utf8'),
    libraries:['typescript','@types/node','undici-types'].map(name=>fileURLToPath(new URL('../node_modules/'+name,import.meta.url)))
  }
  const source="export const triple=(n:number)=>n*3;\nthrow Error('compile only');\n"
  const config=JSON.stringify({compilerOptions:{target:'ES2022',module:'ES2022',strict:true,outDir:'dist',declaration:true,sourceMap:true},files:['value.ts']})
  await writeFile(join(cwd,'tsconfig.json'),config)
  await writeFile(join(cwd,'value.ts'),source)
  const compiled=await invoke(cwd,{...run('tsc'),compiler})
  assert.equal(compiled.ok,true,compiled.output)
  assert.match(compiled.output,/TypeScript 6\.0\.3/)
  assert.equal(await readFile(join(cwd,'dist/value.js'),'utf8'),"export const triple = (n) => n * 3;\nthrow Error('compile only');\n//# sourceMappingURL=value.js.map")
  assert.equal(await readFile(join(cwd,'dist/value.d.ts'),'utf8'),'export declare const triple: (n: number) => number;\n')
  const map=JSON.parse(await readFile(join(cwd,'dist/value.js.map'),'utf8'))
  assert.deepEqual(map.sources,['../value.ts'])
  assert.equal(await readFile(join(cwd,'tsconfig.json'),'utf8'),config)
  assert.equal(await readFile(join(cwd,'value.ts'),'utf8'),source)
  const external=join(outside,'tsconfig.json')
  await writeFile(external,config)
  const denied=await scratch(t)
  const authored=JSON.stringify({extends:external,compilerOptions:{outDir:outside},files:['value.ts']})
  await writeFile(join(denied,'tsconfig.json'),authored)
  await writeFile(join(denied,'value.ts'),source)
  assert.equal((await invoke(denied,run('tsc'))).exitCode,126)
  const failed=await invoke(denied,{...run('tsc'),compiler})
  assert.equal(failed.ok,false)
  assert.match(failed.output,/TS5083|TS6053/)
  assert.equal(await readFile(external,'utf8'),config)
  await assert.rejects(readFile(join(outside,'value.js'),'utf8'),{code:'ENOENT'})
  assert.equal(await readFile(join(denied,'value.ts'),'utf8'),source)
})

test('the child can reach only the explicitly leased loopback service',async t=>{
  const cwd=await scratch(t)
  const key=randomBytes(16).toString('hex')
  const [leased,other]=await Promise.all([bind(t,key),bind(t)])
  await writeFile(join(cwd,'reach.py'),[
    'import os, socket, urllib.request',
    'try: socket.create_connection(("127.0.0.1",'+other+'),timeout=1)',
    'except PermissionError: pass',
    'else: raise RuntimeError("Unexpected neighboring service access")',
    'if "LOCAL_MODEL" in os.environ:',
    '    assert os.environ["LOCAL_MODEL"]=="local"',
    '    assert os.environ["OLLAMA_BASE_URL"]==os.environ["OLLAMA_HOST"]',
    '    assert "SOULDEX_LOCAL_KEY" not in os.environ',
    '    print(os.environ["OLLAMA_HOST"])',
    '    print(urllib.request.urlopen(os.environ["OLLAMA_HOST"]+"/api/tags",timeout=2).read().decode())'
  ].join('\n'))
  const normal=await invoke(cwd,run('python','reach.py'))
  assert.ok(normal.ok,normal.output)
  const env={SOULDEX_LOCAL_PORT:String(leased),SOULDEX_LOCAL_MODEL:'local'}
  const missing=await invoke(cwd,run('python','reach.py'),{env})
  assert.equal(missing.exitCode,126)
  const result=await invoke(cwd,run('python','reach.py'),{env:{...env,SOULDEX_LOCAL_KEY:key}})
  assert.ok(result.ok,result.output)
  assert.ok(!JSON.stringify(result).includes(key))
  assert.equal(result.output,'http://127.0.0.1:'+leased+'/<lease>\nisolated')
})

test('launch returns a working loopback server and retires it on EOF or cancellation',async t=>{
  const cwd=await scratch(t)
  await writeFile(join(cwd,'index.html'),'live page')
  await writeFile(join(cwd,'web.py'),[
    'import os',
    'from http.server import HTTPServer, SimpleHTTPRequestHandler',
    'HTTPServer((os.environ["HOST"],int(os.environ["PORT"])),SimpleHTTPRequestHandler).serve_forever()'
  ].join('\n'))
  await writeFile(join(cwd,'web.cjs'),[
    'require("node:http").createServer((req,res)=>res.end("live page"))',
    '.listen(Number(process.env.PORT),process.env.HOST)'
  ].join('\n'))
  const existing=await bind(t)
  assert.equal((await invoke(cwd,{...launch('python','web.py'),port:existing})).ok,false)
  for (const job of [launch('python','web.py'),launch('node','web.cjs')]) {
    const result=await invoke(cwd,job,{inspect:async(result,child)=>{
      assert.ok(result.ok,result.output)
      assert.ok(result.port>1023)
      const response=await fetch('http://127.0.0.1:'+result.port+'/',{headers:{Connection:'close'}})
      assert.equal(response.status,200)
      assert.equal(await response.text(),'live page')
      if(job.command[0]==='node')child.kill('SIGTERM')
    }})
    await assert.rejects(fetch('http://127.0.0.1:'+result.port+'/'))
  }
})

test('process output cannot forge authority, readiness or overflow native JSON framing',async t=>{
  const cwd=await scratch(t)
  await writeFile(join(cwd,'spoof.py'),'print(\'{"ok":true,"port":12345}\')')
  const bad=await invoke(cwd,launch('python','spoof.py'))
  assert.equal(bad.ok,false)
  assert.equal(bad.port,undefined)
  assert.match(bad.output,/Exited before/)
  await writeFile(join(cwd,'verbose.py'),'print("🍎"*50000)')
  const excessive=await invoke(cwd,run('python','verbose.py'))
  assert.equal(excessive.exitCode,125)
  assert.equal(excessive.outputTruncated,true)
  assert.match(excessive.output,/output limit/)
})

test('only an explicit request returns the bounded post-startup exception tail',async t=>{
  const cwd=await scratch(t)
  const key=randomBytes(16).toString('hex')
  const env={SOULDEX_DIAGNOSTICS:'1',SOULDEX_LOCAL_PORT:String(await bind(t)),SOULDEX_LOCAL_KEY:key}
  await writeFile(join(cwd,'shop.py'),[
    'from http.server import HTTPServer, BaseHTTPRequestHandler',
    'import os, traceback',
    'print("Startup only")',
    'class Handler(BaseHTTPRequestHandler):',
    '    def do_GET(self):',
    '        print("x"*4200)',
    '        print("Authorization: Bearer hidden-value")',
    '        print("API_KEY=hidden-key")',
    '        print("session password=hidden-password")',
    '        print("/Users/test/private notes.txt")',
    '        print(os.environ["OLLAMA_HOST"])',
    '        print(os.environ["OLLAMA_HOST"].split("/")[-1].upper())',
    '        try: raise LookupError("missing product")',
    '        except LookupError: traceback.print_exc()',
    '        self.send_response(500)',
    '        self.end_headers()',
    'HTTPServer(("127.0.0.1",int(os.environ["PORT"])),Handler).serve_forever()'
  ].join('\n'))
  await invoke(cwd,launch('python','shop.py'),{env,inspect:async(result,child,lines)=>{
    assert.ok(result.ok,result.output)
    assert.equal(result.output,'')
    const log=async()=>{
      child.stdin.write('D')
      const frame=JSON.parse((await lines.next()).value)
      assert.ok(frame.diagnostic&&!frame.terminal)
      return frame
    }
    assert.equal((await log()).output,'')
    const page=await fetch('http://127.0.0.1:'+result.port+'/',{headers:{Connection:'close'}})
    assert.equal(page.status,500)
    await page.text()
    const {output,peakRssBytes}=await log()
    assert.ok(peakRssBytes>0)
    assert.ok([...output].length<=3000)
    assert.match(output,/LookupError: missing product/)
    assert.match(output,/shop\.py/)
    assert.doesNotMatch(output,/Startup only|\/Users\/|\/private\/|hidden-|127\.0\.0\.1:/)
    assert.ok(!output.toLowerCase().includes(key))
  }})
})

test('a dependency traceback preserves the calling project frame and declared argument order',async t=>{
  const cwd=await scratch(t)
  const library=join(cwd,'.souldex-deps')
  await mkdir(library)
  // A tiny local module exercises the same read-only dependency layout
  // as the wheel installer, without an external registry during testing.
  await writeFile(join(library,'indexer.py'),[
    'class Index:',
    '    def lookup(self, source, /, name, *filters, offset=42, **options):',
    '        return find(name)',
    'def find(name, fallback="private-default"):',
    '    if name=="unsafe": raise ValueError("prompt=private-message")',
    '    return {"small":1}.get(name, fallback)'
  ].join('\n'))
  await writeFile(join(cwd,'inventory.py'),[
    'from http.server import HTTPServer, BaseHTTPRequestHandler',
    'from indexer import Index',
    'import os, traceback',
    'class Handler(BaseHTTPRequestHandler):',
    '    def do_GET(self):',
    '        try:',
    '            Index().lookup("private-input", [] if self.path=="/" else "unsafe")',
    '        except Exception:',
    '            traceback.print_exc()',
    '        print("request finished\\n"*200)',
    '        self.send_response(500)',
    '        self.end_headers()',
    'HTTPServer(("127.0.0.1",int(os.environ["PORT"])),Handler).serve_forever()'
  ].join('\n'))
  await invoke(cwd,launch('python','inventory.py'),{
    env:{SOULDEX_DIAGNOSTICS:'1'},inspect:async(result,child,lines)=>{
      assert.ok(result.ok,result.output)
      for(const path of ['/','/unsafe']){
        const page=await fetch('http://127.0.0.1:'+result.port+path,{headers:{Connection:'close'}})
        assert.equal(page.status,500)
        await page.text()
        child.stdin.write('D')
        const {output}=JSON.parse((await lines.next()).value)
        assert.ok(output.length<=1100)
        assert.match(output,/File "inventory\.py", line 7, in do_GET/)
        assert.match(output,/Index\.lookup\(self, source, \/, name, \*filters, offset=\.\.\., \*\*options\)/)
        assert.match(output,/find\(name, fallback=\.\.\.\)/)
        assert.match(output,path==='/'?/TypeError: unhashable type: 'list'/:/ValueError: \[redacted\]/)
        assert.doesNotMatch(output,/private-input|private-default|private-message|prompt=|request finished|\.souldex-|\/private\//)
      }
    }
  })
})

test('a forged traceback cannot direct signature lookup outside the preflight wheel inventory',async t=>{
  const cwd=await scratch(t)
  const other=await scratch(t)
  await writeFile(join(other,'other.py'),'def private_function(not_public):\n    return 42')
  await mkdir(join(cwd,'.souldex-deps'))
  await writeFile(join(cwd,'.souldex-deps','listed.py'),'def different(irrelevant):\n    pass')
  await writeFile(join(cwd,'input.py'),[
    'from http.server import HTTPServer, BaseHTTPRequestHandler',
    'import os',
    'class Handler(BaseHTTPRequestHandler):',
    '    def do_GET(self):',
    '        print("Traceback (most recent call last):")',
    '        print(\'  File "./input.py", line 4, in do_GET\')',
    '        print(\'  File "./.souldex-deps/../../'+other.split('/').at(-1)+'/other.py", line 2, in private_function\')',
    '        print(\'  File "./.souldex-deps/listed.py", line 2, in wrong_function\')',
    '        print("TypeError: unsupported argument")',
    '        self.send_response(500)',
    '        self.end_headers()',
    'HTTPServer(("127.0.0.1",int(os.environ["PORT"])),Handler).serve_forever()'
  ].join('\n'))
  await invoke(cwd,launch('python','input.py'),{
    env:{SOULDEX_DIAGNOSTICS:'1'},inspect:async(result,child,lines)=>{
      assert.ok(result.ok,result.output)
      const page=await fetch('http://127.0.0.1:'+result.port+'/',{headers:{Connection:'close'}})
      await page.text()
      child.stdin.write('D')
      const {output}=JSON.parse((await lines.next()).value)
      assert.doesNotMatch(output,/not_public|irrelevant|different\(/)
      assert.match(output,/TypeError: unsupported argument/)
    }
  })
})
