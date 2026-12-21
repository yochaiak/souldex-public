import assert from 'node:assert/strict'
import {test} from 'node:test'
import {htmlReplacementIssue as issue} from '../src/chat/fileFidelity.ts'

// Inert strings only. No generated application or browser runs here.
const page='<link rel="stylesheet" href="missing.css"><main><input><button>Send</button></main><script src="missing.js"></script>'
const html='<!doctype html><html><body><button>Go</button></body></html>'
const python='from framework import App\napp = App()\n@app.get("/")\ndef page():\n    return '
const js='const field=document.querySelector("input");\nfield.addEventListener("change", update)'
const missing='unrelated_internal_name'

test('a broken asset does not invalidate controls authored in an earlier page',()=>{
  for(const before of [page,'<textarea></textarea>','<select><option>א</option></select>',
    '<input id=x>', '<a href="list">List</a>', '{% block content %}<button>Go</button>{% endblock %}']){
    for(const script of [python+missing+'()',python+JSON.stringify(html),python+'f"""\n'+html+'\n"""',
      '#!/usr/bin/env python3\r\n'+python+'None', 'class App:\n    def start(self):\n        return 1']){
      const warning=issue('templates/report.HTML',before,script)
      assert.match(warning,/Python/)
      assert.ok(!warning.includes(missing))
    }
    for(const script of [js,'const app=require("node:http");\napp.createServer((q,r)=>r.end(\''+html+'\'))',
      'import { run } from "./ui.js"; export function start(){run()}',
      'const row=`'+html+'`;\ndocument.body.innerHTML=row'])
      assert.match(issue('form.htm',before,script),/JavaScript/)
  }
})

test('preserve inline code, examples, templates, quoted strings and plain-language repairs',()=>{
  const snippet=python+'render()'
  for(const text of [page,html,'<script type="module">'+js+'</script>','<pre><code>'+snippet+'</code></pre>',
    '<script type="text/python">'+snippet+'</script>', '<template>'+snippet+'</template>',
    '<!-- '+snippet+' --><output>42</output>', '{{ snippet | safe }}','{% include "page.html" %}',
    '<% render "layout" %>', '<?php echo $title ?>', 'Your changes were saved.', 'המשימה הושלמה.',
    'from a import b\nSyntax reference\ndef run():\n    return 1', 'const level = 2\nSee document.title for details.',
    'Code example\n'+snippet, snippet+'\n<a href="notes">Details</a>', 'const amount = 5',
    'import this','# Chapter 1\n'+snippet,'not markup',js+'\n&lt;button&gt;'])
    assert.equal(issue('index.html',page,text),undefined)
})

test('require a page repair with evidence of prior interactive HTML',()=>{
  for(const before of ['', 'No content', '<p>Information</p>', '<div hidden><button>Ignore</button></div>',
    '<input type=hidden>', '<script>const markup="<button>Example</button>"</script>',
    '<!-- <button>Ignore</button> -->','<pre><input></pre>', '<template><button>Not live</button></template>',
    python+JSON.stringify(html)])
    assert.equal(issue('index.html',before,js),undefined)
  for(const path of ['index.html.py','server.py','page.jsx','assets/ui.js','view.hbs','readme.md'])
    assert.equal(issue(path,page,js),undefined)
})

test('incomplete strings and over-limit inputs defer to existing verification',()=>{
  for(const body of [js+'\n"unfinished',python+'"""unfinished',js+'\n/*',js+' '.repeat(65536)])
    assert.equal(issue('main.html',page,body),undefined)
})
