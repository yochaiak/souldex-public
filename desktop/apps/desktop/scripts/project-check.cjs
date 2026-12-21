'use strict'
// Parse files only. None of the supplied modules or configuration scripts
// are required, linked, evaluated, compiled to disk or run by this process.
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const {stripTypeScriptTypes} = require('node:module')
const errors = []
const configured = process.argv[1] === 'configured'
let syntax = 0
function parse(file, text, ext) {
  if (ext === '.json') {
    // The compiler accepts JSON with comments and trailing commas.
    if (configured && /^tsconfig(?:\.[^.]+)*\.json$/i.test(path.basename(file))) return
    return JSON.parse(text)
  }
  if (ext.endsWith('ts')) {
    if (configured && /\.d\.[cm]?ts$/.test(file)) return
    text = stripTypeScriptTypes(text, {mode:'transform'})
  }
  if (ext !== '.cjs' && ext !== '.cts') {
    try {
      new vm.SourceTextModule(text)
      return
    } catch (e) {
      if (ext === '.mjs' || ext === '.mts') throw e
    }
  }
  vm.compileFunction(text, ['exports', 'require', 'module', '__filename', '__dirname'])
}
for (const file of fs.readdirSync('.', {recursive:true}).sort()) {
  const ext = path.extname(file).toLowerCase()
  if (!/^\.(?:[cm]?[jt]s|json)$/.test(ext) || !fs.statSync(file).isFile()) continue
  syntax++
  try {
    parse(file, fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'') ,ext)
  } catch (e) {
    if (errors.length<8) errors.push(file.slice(0,140)+': '+String(e.message).replace(/\s+/g,' ').slice(0,130))
  }
}
process.stdout.write(JSON.stringify({syntax,errors}))
