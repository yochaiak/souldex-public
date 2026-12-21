import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'vite'
const {output}=await build({configFile:false,logLevel:'error',plugins:[{
  name:'asset-advisory',resolveId:id=>id==='test-links'?'\0test-links':undefined,
  load:id=>id==='\0test-links'?'export * from "/src/chat/browserLinks.ts";export * from "/src/chat/projectAudit.ts";export * from "/src/chat/projectContracts.ts"':undefined
}],build:{write:false,minify:false,rollupOptions:{input:'test-links',preserveEntrySignatures:'strict',output:{format:'es'}}}})
const {unlinkedBrowserAssets,projectAudit,missingInputBindings,integrationFindings}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))
const page='<script type="module" src="./src/main.js?v=2"></script><link href="/css/base.css" rel="stylesheet">'
const files={'index.html':page,'src/main.js':'export const enabled = true','css/base.css':'body { margin: 0 }',
  'src/panel.js':'export function mount() {}','css/panel.css':'article { max-width: 40em }'}
const expected=['src/panel.js','css/panel.css']
const findings=(update={},wanted=expected,kind='static')=>unlinkedBrowserAssets({...files,...update},wanted,kind)
const missing=(...args)=>findings(...args).map(r=>r.asset)

test('baseline only warns for missing static imports, not existing unconnected files or missing HTML and CSS links',()=>{
  assert.deepEqual(projectAudit(files),[])
  assert.deepEqual(missingInputBindings(files),[])
  assert.match(projectAudit({'main.js':"export * from './absent.js'"})[0],/No local source/)
  assert.deepEqual(projectAudit({'index.html':'<script src="absent.js"></script>','base.css':'@import "absent.css";'}),[])
  assert.deepEqual(projectAudit({'main.js':"import('./absent.js')"}),[])
})
test('only explicitly expected existing local assets are suggested, once, without changing source',()=>{
  const original=structuredClone(files)
  const rows=unlinkedBrowserAssets(Object.freeze(files),[...expected,...expected,'absent.js'],'static')
  assert.deepEqual(rows.map(r=>r.asset),expected)
  assert.equal(rows[0].entry,'index.html')
  assert.deepEqual(rows[0].roots,['src/main.js','css/base.css'])
  assert.deepEqual(files,original)
  assert.deepEqual(missing({},[]),[])
  assert.deepEqual(missing({},expected,'server'),[])
})
test('nested mounts, relative imports, root links, query strings, fragments, re-exports and cycles resolve',()=>{
  const nested=Object.fromEntries(Object.entries({...files,
    'src/main.js':'import "./sub/helpers.mjs?rev=2"',
    'src/sub/helpers.mjs':'export {mount} from "../panel.js#init"',
    'src/panel.js':'import "./main.js"; export function mount() {}',
    'css/base.css':'@import url("./panel.css?rev=3") layer(theme);',
    'css/panel.css':'@import "/css/base.css";'
  }).map(([k,v])=>['web/'+k,v]))
  assert.deepEqual(unlinkedBrowserAssets(nested,expected.map(k=>'web/'+k),'static'),[])
  nested['web/src/main.js']='export const id=2'
  assert.deepEqual(unlinkedBrowserAssets(nested,expected.map(k=>'web/'+k),'static').map(r=>r.asset),['web/src/panel.js'])
})
test('inline modules, literal lazy imports and stylesheet imports count, with no required names or directory layout',()=>{
  for(const source of ["import './src/panel.js'","export * from './src/panel.js'","import('./src/panel.js')","import(\x60./src/panel.js\x60)"]){
    assert.deepEqual(missing({'index.html':'<script type="module">'+source+'</script><style>@import url(css/panel.css);</style>'}),[])
    assert.deepEqual(missing({'index.html':'<script type="module">'+source+'</script>'}),['css/panel.css'])
  }
  assert.deepEqual(missing({'index.html':'<script src="/src/panel.js"></script><link rel=stylesheet href="css/panel.css">'}),[])
})
test('comments, descriptions, preloads and imports visible only inside an unreachable module are not executed edges',()=>{
  const update={
    'index.html':page+'<!-- <script src="src/panel.js"></script> --><link rel=preload href="css/panel.css" as=style>',
    'src/main.js':"// import './panel.js'\nconst note = \x60import './panel.js'\x60; document.createElement('li')",
    'css/base.css':'/* @import "panel.css" */ x::after {content: "panel.css"}',
    'unlinked.js':"import './src/panel.js'"}
  assert.deepEqual(missing(update),expected)
})
test('dynamic loaders and incomplete or alternate source graphs abstain instead of duplicating a missing-reference warning',()=>{
  for(const update of [
    {'index.html':page+'<base href="/ui/">'},
    {'index.html':page+'<script type="importmap">{}</script>'},
    {'index.html':page+'<script src="{{resource}}"></script>'},
    {'index.html':page+'<iframe srcdoc=""></iframe>'},
    {'index.html':page+'<script src="missing.js"></script>'},
    {'alternate.html':'Other page'},
    {'src/main.js':"import './missing.js'"},
    {'src/main.js':'import(name)'},
    {'src/main.js':'import("./"+part+".js")'},
    {'src/main.js':'document.createElement("script")'},
    {'src/main.js':'document.createElement(type)'},
    {'src/main.js':'document.getElementById("theme").href = style'},
    {'css/base.css':'@import url(var(--path));'},
    {'src/main.js':'export * from "package"'}
  ])assert.deepEqual(missing(update),[],JSON.stringify(update))
})
test('the static preview limits are honored',()=>{
  assert.deepEqual(missing({'css/panel.css':' '.repeat(2*1024*1024)}),[])
  const excess=Object.fromEntries(Array.from({length:60},(_,i)=>['extra/'+i+'.js','']))
  assert.deepEqual(missing(excess),[])
})

test('one missing connection is reported independently of the other in 96 paired static fixtures',()=>{
  const scripts=[
    {'index.html':'<script src="src/panel.js"></script>'},
    {'index.html':'<script type="module">import "/src/panel.js"</script>'},
    {'src/main.js':'import "./panel.js"'},
    {'src/main.js':'export {mount} from "./panel.js"'}
  ]
  const styles=[
    {'index.html':'<link href="css/panel.css" rel="stylesheet">'},
    {'index.html':'<style>@import "css/panel.css";</style>'},
    {'css/base.css':'@import url(./panel.css);'}
  ]
  let cases=0
  for(const root of ['','nested/app/'])for(const script of scripts)for(const style of styles){
    for(const omitScript of [false,true])for(const omitStyle of [false,true]){
      const tree={...files}
      for(const [omit,links] of [[omitScript,script],[omitStyle,style]])
        if(!omit)for(const [key,value] of Object.entries(links))tree[key]+='\n'+value
      const mounted=Object.fromEntries(Object.entries(tree).map(([k,v])=>[root+k,v]))
      const targets=expected.map(name=>root+name)
      const result=unlinkedBrowserAssets(mounted,targets,'static')
      assert.deepEqual(result.map(r=>r.asset),targets.filter((_,i)=>i?omitStyle:omitScript))
      cases++
    }
  }
  assert.equal(cases,96)
})
test('a declared plugin points to a live importer, unrelated sources create no work',()=>{
  const plan={execution:{kind:'static',steps:[]},connections:[
    {caller:'src/main.js',provider:'src/panel.js',contract:'mount()'}]}
  const issues=integrationFindings(files,plan)
  assert.equal(issues.length,1)
  assert.equal(issues[0].path,'src/main.js')
  assert.equal(issues[0].related,'src/panel.js')
  assert.deepEqual(integrationFindings(files,{...plan,connections:undefined}),[])
})
