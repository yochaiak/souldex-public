import assert from 'node:assert/strict'
import {test} from 'node:test'
import {projectDocument} from '../src/chat/document.ts'
import {cssText, checkRevision, receiptFor} from '../src/chat/artifacts.ts'
import {lineDiff} from '../src/chat/versionDiff.ts'
import {parse} from 'parse5'

function elements(source){
  const doc=parse(source)
  const walk=n=>[n,...(n.childNodes??[]).flatMap(walk)]
  return walk(doc).filter(n=>n.tagName)
}

test('the runtime links both source files exactly once, including body fragments',()=>{
  for(const input of [
    '<button>המשך</button>',
    '<!DOCTYPE html><html lang="he" dir="rtl"><head><link href="./style.css" rel="stylesheet"></head><body><script src="/app.js" defer></script><button>המשך</button></body></html>',
    '<html><head><script type="module" src="old.js"></script></head><body><button>המשך</button>',
  ]){
    const source=projectDocument(input)
    const els=elements(source)
    const asset=(tag,attr)=>els.filter(e=>e.tagName===tag).map(e=>e.attrs.find(a=>a.name===attr)?.value)
    assert.deepEqual(asset('link','href'),['style.css'])
    assert.deepEqual(asset('script','src'),['app.js'])
    assert.ok(els.some(e=>e.tagName==='button'))
    assert.equal(projectDocument(source),source)
  }
  assert.throws(()=>projectDocument('<p onclick="go()">Button</p>'),/handlers/)
  assert.throws(()=>projectDocument('<script>go()</script>'),/inline/)
})

test('double-escaped declaration breaks are repaired without changing content or comments',()=>{
  const css='.card {padding:1rem;\\n border-radius:8px;\\n} /* ;\\n color:red */ .label{content:"x;\\n color:y"}'
  assert.equal(cssText(css),'.card {padding:1rem;\n border-radius:8px;\n} /* ;\\n color:red */ .label{content:"x;\\n color:y"}')
})
test('the prior interaction is compared only for the same control on a style edit',()=>{
  const browser={button:'Switch',changed:true,controls:['Switch'],body:'Text'}
  const prior={browser}
  const now={...browser,changed:false}
  assert.equal(checkRevision('style',prior,now).length,1)
  assert.deepEqual(checkRevision('logic',prior,now),[])
  assert.deepEqual(checkRevision('style',prior,{...now,button:'Next'}),[])
  assert.deepEqual(checkRevision('style',prior,browser),[])
})

test('form receipts retain observed outcomes without copying the random input into project history',()=>{
  const screen={controls:['Title','Create'],text:'Initial state'}
  const inspection={clicked:'Create',changed:true,form:{field:'Title',displayed:true,removed:true,persisted:true}}
  const browser=receiptFor(screen,{inspection,text:'Random probe value'})
  assert.deepEqual(browser.form,inspection.form)
  assert.equal(browser.body,screen.text)
  assert.doesNotMatch(JSON.stringify(browser),/Random/)
  const check=form=>checkRevision('style',{browser},{...browser,form:{...browser.form,...form}})
  assert.match(check({displayed:false})[0],/submitted value/)
  assert.match(check({persisted:false})[0],/reload/)
  assert.deepEqual(check({persisted:undefined}),[])
  assert.match(check({removed:false})[0],/Removal/)
  assert.deepEqual(check({removed:undefined}),[])
  assert.deepEqual(check({field:'Another field',removed:false}),[])
})
test('a source comparison preserves exact versions and stays bounded',()=>{
  const before='a\r\nb\nc',after='z\r\nb\nc\n'
  const {blocks}=lineDiff(before,after)
  const lines=blocks.flatMap(b=>b.rows)
  const without=kind=>lines.filter(l=>l.kind!==kind).map(l=>l.text).join('')
  assert.equal(without('removed'),after)
  assert.equal(without('added'),before)
  assert.equal(lineDiff('a\n'.repeat(10000),after),null)
})

test('fresh script diagnostics catch unavailable dialogs and recover a damaged declaration after a comment',async()=>{
  const {scriptProblems,scriptText}=await import('../src/chat/artifacts.ts')
  const broken='// Load values\function init() {\n  update()\n}'
  const fixed=scriptText(broken)
  assert.equal(fixed,'// Load values\nfunction init() {\n  update()\n}')
  assert.deepEqual(scriptProblems(fixed),[])
  assert.equal(scriptText('const label="\function init() {"'),'const label="\function init() {"')
  assert.equal(scriptText('/* //\function f(){ */'),'/* //\function f(){ */')
  assert.ok(scriptProblems('if (confirm("Reset?")) reset()').length)
  assert.deepEqual(scriptProblems('// show confirm()\nconst text="confirm()"'),[])
})
