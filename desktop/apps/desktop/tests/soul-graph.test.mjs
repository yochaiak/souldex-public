import {test} from 'node:test'
import assert from 'node:assert/strict'
import {dependencyGraph} from '../src/chat/soulGraph.js'

test('only literal local imports can reach an existing unambiguous project path',()=>{
  const graph=dependencyGraph(new Map([
    ['a/index.ts',[
      "import {price as cost} from '../lib/quote'",
      "import {price} from '../lib/quote/index.ts'",
      "export * from './b.ts'; const {rate}=require('../rates.cjs')",
      "import type {X} from '../unused.ts'",
      "import {type Y} from '../unused.ts'",
      "import '../ambiguous'",
      "import '../../unused.ts'",
      "import 'unused.ts'",
      "import('..' + '/unused.ts')",
      "require('../unused.ts' + suffix)",
      "/* dead code\nimport '../unused.ts'\n*/",
      "\x60quoted source\nimport '../unused.ts'\n\x60",
      "// import '../unused.ts'",
    ].join('\n')],
    ['lib/quote/index.ts',''],['a/b.ts',''],['rates.cjs',''],
    ['unused.ts',''],['ambiguous.js',''],['ambiguous.ts','']
  ]))
  assert.deepEqual([...graph.imports('a/index.ts')],['lib/quote/index.ts','a/b.ts','rates.cjs'])
})

test('cycles terminate, the shortest path wins and stale or distant providers are ignored',()=>{
  const files=new Map([
    ['ui.ts',"import './a.ts'\nimport './b.ts'"],
    ['a.ts',"export * from './b.ts'"],
    ['b.ts',"import './ui.ts'\nexport * from './c.ts'"],
    ['c.ts',"import './d.ts'"],['d.ts',"import './e.ts'"],['e.ts','']
  ])
  const graph=dependencyGraph(files)
  const distance=path=>graph.distance('ui.ts',new Set([path]))
  assert.equal(distance('ui.ts'),0)
  assert.equal(distance('c.ts'),2)
  assert.equal(distance('d.ts'),3)
  assert.equal(distance('e.ts'),Infinity)
  assert.equal(distance('missing.ts'),Infinity)
  files.set('ui.ts','')
  assert.equal(dependencyGraph(files).distance('ui.ts',new Set(['b.ts'])),Infinity)
})
