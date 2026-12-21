'use strict'

// Compiler child only. All project paths are names in a virtual tree.
// The test child never inherits this process or its compiler read grants.
const fs = require('node:fs')
const path = require('node:path')
const [compiler, nodeTypes, undici, mode, project='tsconfig.json', lookupKind, lookupPath, lookupSymbol, lookupLine, lookupColumn] = process.argv.slice(1)
const runTests = mode === 'tests'
const packageBuild = mode === 'package-build'
const ts = require(path.join(compiler, 'lib/typescript.js'))
const base = '/project'
const normalize = file => path.resolve(base, file)
const sources = new Map()
const dirs = new Map()
function index(root, folder, allow) {
  const entries = { files: [], directories: [] }
  dirs.set(root, entries)
  for (const item of fs.readdirSync(folder, {withFileTypes: true})) {
    const name = item.name
    const real = path.join(folder, name)
    const file = path.join(root, name)
    if (item.isDirectory()) {
      entries.directories.push(name)
      index(file, real, allow)
    } else if (item.isFile() && allow(name)) {
      entries.files.push(name)
      sources.set(file, real)
    }
  }
}
const declarations = name => name.endsWith('.d.ts') || name === 'package.json'
index(base, '.', () => true)
const projectSources = new Set([...sources.keys()].filter(file => /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(file)))
index('/tslib', path.join(compiler, 'lib'), name => /^lib[.a-z0-9-]*\.d\.ts$/.test(name))
index('/project/node_modules/@types/node', nodeTypes, declarations)
index('/project/node_modules/undici-types', undici, declarations)
dirs.set('/project/node_modules', {files: [], directories: ['@types', 'undici-types']})
dirs.set('/project/node_modules/@types', {files: [], directories: ['node']})

const errors = []
function diagnose(d) {
  if (errors.length >= 8 || d.category !== ts.DiagnosticCategory.Error) return
  let where = project
  if (d.file) {
    const p = d.file.getLineAndCharacterOfPosition(d.start || 0)
    where = d.file.fileName.replace(/^\/project\//, '') + ':' + (p.line+1) + ':' + (p.character+1)
  }
  const reason = ts.flattenDiagnosticMessageText(d.messageText, ' ').replaceAll('/project/', '').replace(/\s+/g,' ')
  errors.push((where.slice(0,150) + ' · TS' + d.code + ' ' + reason.slice(0,250)))
}
const entries = dir => dirs.get(normalize(dir)) || {files: [], directories: []}
const host = {
  getCurrentDirectory: () => base, realpath: normalize,
  fileExists: file => sources.has(normalize(file)),
  directoryExists: dir => dirs.has(normalize(dir)),
  getDirectories: dir => entries(dir).directories,
  readFile(file) {
    const name = sources.get(normalize(file))
    return name === undefined ? undefined : fs.readFileSync(name, 'utf8').replace(/^\uFEFF/, '')
  },
  readDirectory(dir, extensions, excludes, includes, depth) {
    return ts.matchFiles(dir, extensions, excludes, includes, true, base, depth, entries, normalize)
  }
}

function readConfig(name=project) {
  const config = ts.getParsedCommandLineOfConfigFile(normalize(name), {}, {
    ...host, useCaseSensitiveFileNames: true, onUnRecoverableConfigFileDiagnostic: diagnose
  })
  config?.errors.forEach(diagnose)
  if (config?.projectReferences?.length) errors.push(project + ' · Building referenced projects is unavailable.')
  return config
}

function symbols() {
  const empty=(status,reason,files=0)=>({compiler:ts.version,status,reason,files,total:0,rows:[]})
  if(ts.version!=='6.0.3')return empty('unsupported','compiler')
  const file=normalize(lookupPath)
  if(!projectSources.has(file))return empty('unsupported','language')
  // Honor the single root compiler configuration. With no config, use a
  // virtual JS/TS project with ordinary local module resolution.
  const configName=/\.[cm]?jsx?$/i.test(file)&&sources.has(normalize('jsconfig.json'))?'jsconfig.json':
    sources.has(normalize(project))?project:sources.has(normalize('jsconfig.json'))?'jsconfig.json':undefined
  const config=configName?readConfig(configName):undefined
  if(configName&&(!config||errors.length||config.projectReferences?.length))return empty('unsupported','configuration')
  const options=config?{...config.options,noEmit:true,skipLibCheck:true,plugins:[],traceResolution:false,generateTrace:undefined}:
    {allowJs:true,checkJs:false,noEmit:true,skipLibCheck:true,types:[],target:ts.ScriptTarget.ES2022,
     module:ts.ModuleKind.ESNext,moduleResolution:ts.ModuleResolutionKind.Bundler,jsx:ts.JsxEmit.Preserve}
  const names=config?config.fileNames.filter(p=>projectSources.has(p)):[...projectSources]
  const snapshots=new Map()
  const service=ts.createLanguageService({
    ...host,getCompilationSettings:()=>options,getScriptFileNames:()=>names,getScriptVersion:()=>'0',
    getDefaultLibFileName:()=>'/tslib/'+ts.getDefaultLibFileName(options),useCaseSensitiveFileNames:()=>true,
    getScriptSnapshot(name){
      const normalized=normalize(name),real=sources.get(normalized)
      if(!real)return
      if(!snapshots.has(normalized))snapshots.set(normalized,ts.ScriptSnapshot.fromString(fs.readFileSync(real,'utf8')))
      return snapshots.get(normalized)
    }
  })
  try {
    const program=service.getProgram()
    const source=program?.getSourceFile(file)
    const files=program?.getSourceFiles().filter(sf=>projectSources.has(sf.fileName)).length??0
    if(!source)return empty('unsupported','outside',files)
    const line=Number(lookupLine),column=Number(lookupColumn)
    const candidates=[]
    const visit=node=>{
      if(ts.isIdentifier(node)&&node.text===lookupSymbol){
        const offset=node.getStart(source),position=source.getLineAndCharacterOfPosition(offset)
        if(source.text.slice(offset,node.end)===lookupSymbol&&(!line||position.line+1===line)&&(!column||position.character+1===column))candidates.push(node)
      }
      ts.forEachChild(node,visit)
    }
    visit(source)
    if(!candidates.length)return empty('anchor_missing','anchor',files)
    const checker=program.getTypeChecker()
    const declarations=candidates.filter(node=>ts.isDeclarationName(node))
    const possible=!line&&declarations.length?declarations:candidates
    const binding=checker.getSymbolAtLocation(possible[0])
    const location=(name,span,definition,write,contextSpan)=>{
      if(!projectSources.has(name))return
      const sf=program.getSourceFile(name)
      if(!sf||span.length<1||span.length>240||span.start<0||span.start+span.length>sf.text.length)return
      const p=sf.getLineAndCharacterOfPosition(span.start)
      const contains=section=>section&&section.start>=0&&section.length>0&&section.start<=span.start&&
        section.start+section.length>=span.start+span.length&&section.start+section.length<=sf.text.length
      let context=contains(contextSpan)?contextSpan:undefined
      // ReferenceEntry can omit contextSpan on calls. Take the actual
      // enclosing statement or class member from the same compiler tree.
      if(!context){
        let node=ts.getTokenAtPosition(sf,span.start)
        while(node&&node!==sf){
          if(ts.isStatement(node)||ts.isMethodDeclaration(node)||ts.isPropertyDeclaration(node)||ts.isMethodSignature(node)||ts.isPropertySignature(node)){
            const section={start:node.getStart(sf),length:node.end-node.getStart(sf)}
            if(contains(section)){context=section;break}
          }
          node=node.parent
        }
      }
      context??=span
      return {path:name.slice(base.length+1),offset:span.start,length:span.length,line:p.line+1,column:p.character+1,
        name:sf.text.slice(span.start,span.start+span.length),definition,write,contextOffset:context.start,contextLength:context.length}
    }
    const anchorRow=node=>location(file,{start:node.getStart(source),length:node.end-node.getStart(source)},ts.isDeclarationName(node),false)
    if(possible.length>1&&(!binding||possible.some(node=>checker.getSymbolAtLocation(node)!==binding))) {
      return {compiler:ts.version,status:'ambiguous',reason:'anchor',files,total:possible.length,rows:possible.slice(0,60).map(anchorRow)}
    }
    const anchor=anchorRow(possible[0])
    if(!binding)return {...empty('unresolved','binding',files),anchor}
    const entries=new Map()
    let incomplete=false
    const add=(name,span,definition,write,context)=>{
      const row=location(name,span,definition,write,context)
      if(!row){if(projectSources.has(name))incomplete=true;return}
      const key=name+'|'+span.start+'|'+span.length,old=entries.get(key)
      if(old){
        old.definition ||=definition;old.write ||=write
        if(row.contextLength>old.contextLength){old.contextOffset=row.contextOffset;old.contextLength=row.contextLength}
      }
      else entries.set(key,row)
    }
    if(lookupKind==='definitions'){
      for(const def of service.getDefinitionAtPosition(file,anchor.offset)??[])add(def.fileName,def.textSpan,true,false,def.contextSpan)
    }else{
      for(const group of service.findReferences(file,anchor.offset)??[]){
        for(const ref of group.references)add(ref.fileName,ref.textSpan,ref.isDefinition===true,ref.isWriteAccess===true,ref.contextSpan)
      }
    }
    if(incomplete)return empty('unsupported','limits',files)
    const all=[...entries.values()].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:a.offset-b.offset||a.length-b.length)
    if(!all.length)return {...empty('unresolved','binding',files),anchor}
    return {compiler:ts.version,status:'ok',reason:'',files,anchor,total:all.length,rows:all.slice(0,60)}
  } finally { service.dispose() }
}

function makeProgram(config, options) {
  return ts.createProgram(config.fileNames, options, {
    ...host,
    getSourceFile(file, target) {
      const text = host.readFile(file)
      if (text !== undefined) return ts.createSourceFile(file, text, target)
    },
    getDefaultLibFileName: options => '/tslib/' + ts.getDefaultLibFileName(options),
    getCanonicalFileName: file => file, useCaseSensitiveFileNames: () => true,
    getNewLine: () => packageBuild && options.newLine === ts.NewLineKind.CarriageReturnLineFeed ? '\r\n' : '\n',
    writeFile() { throw Error('Unexpected write') }
  })
}

function implementations(program) {
  return new Set(program.getSourceFiles().filter(f => !f.isDeclarationFile && f.fileName.startsWith('/project/') &&
    /\.[cm]?tsx?$/.test(f.fileName)).map(f => f.fileName))
}

function check() {
  const config = readConfig()
  if (!config) return {count:0}
  if (errors.length) return {count:0}

  // Use compiler options for resolution and checking. Never run package
  // scripts, plugins, transformers or write outputs selected by a project.
  const options = {
    types: ['node'], ...config.options, noCheck: false, skipLibCheck: true,
    noEmit: !runTests, rewriteRelativeImportExtensions: true,
    outDir: '/build', declaration: false, declarationMap: false,
    declarationDir: undefined, emitDeclarationOnly: false, isolatedDeclarations: false,
    sourceMap: false, inlineSourceMap: false, inlineSources: false,
    composite: false, incremental: false, tsBuildInfoFile: undefined,
    plugins: [], traceResolution: false, generateTrace: undefined
  }
  const program = makeProgram(config, options)
  const checked = implementations(program)
  const count = checked.size
  ts.getPreEmitDiagnostics(program).forEach(diagnose)
  if (!count && !errors.length) errors.push('tsconfig.json · No TypeScript implementation was selected.')
  if (errors.length || !runTests) return {count}

  // Preserve source-relative paths in a separate disposable test tree.
  // Only return JS from a single eligible source, never a configured path.
  const output = Object.create(null)
  const emitted = program.emit(undefined, (target, text, _bom, _onError, files) => {
    if (!/\.[cm]?js$/.test(target) || files?.length !== 1 || !checked.has(files[0].fileName)) return
    const name = files[0].fileName.slice(base.length + 1)
    output[name] = text
  })
  emitted.diagnostics.forEach(diagnose)
  if (emitted.emitSkipped && !errors.length) errors.push('TypeScript could not produce JavaScript for tests.')
  return {count, output}
}

// Package builds preserve the authored single-project compiler settings.
// The validated virtual output names are the only filesystem writes by
// this child, within fresh sandboxed dist/build directories.
const buildFolder = value => typeof value === 'string' &&
  /^\/project\/(?:dist|build)(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*$/u.test(normalize(value))

function build() {
  if (ts.version !== '6.0.3') {
    errors.push('The pinned TypeScript 6.0.3 compiler is unavailable.')
    return
  }
  const config = readConfig()
  if (!config && !errors.length) errors.push(project + ' · Configuration could not be read.')
  if (!config || errors.length) return
  const options = config.options
  if (options.noEmit || options.noCheck || options.composite || options.incremental || options.tsBuildInfoFile ||
      options.plugins?.length || options.generateTrace || options.traceResolution || options.outFile) {
    errors.push(project + ' · This build requires a supported single-project configuration with type checking and file emission.')
    return
  }
  if (!buildFolder(options.outDir) || options.declarationDir && !buildFolder(options.declarationDir)) {
    errors.push(project + ' · Build output directories must be inside dist or build in this project.')
    return
  }
  const program = makeProgram(config, options)
  const checked = implementations(program)
  ts.getPreEmitDiagnostics(program).forEach(diagnose)
  if (!checked.size && !errors.length) errors.push(project + ' · No TypeScript implementation was selected.')
  if (errors.length) return

  const files = new Map(), names = new Set()
  let total = 0
  const result = program.emit(undefined, (target, text, bom) => {
    const file = normalize(target)
    const relative = file.slice(base.length + 1)
    const identity = relative.toLowerCase()
    if (!file.startsWith(base+'/') || !/^(?:dist|build)(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)+$/u.test(relative) ||
        relative.length > 512 || relative.split('/').length > 20 || sources.has(file) || names.has(identity)) {
      throw Error('Invalid compiler output path')
    }
    const content = (bom ? '\uFEFF' : '') + text
    const size = Buffer.byteLength(content)
    total += size
    if (total > 64*1024*1024 || size > 32*1024*1024 || names.size >= 128) throw Error('Compiler output limit')
    names.add(identity)
    files.set(relative, content)
  })
  result.diagnostics.forEach(diagnose)
  if (result.emitSkipped || !total) errors.push('TypeScript did not emit a nonempty build.')
  if (errors.length) return
  for (const [relative, content] of files) {
    fs.mkdirSync(path.dirname(relative), {recursive:true})
    fs.writeFileSync(relative, content, {flag:'wx'})
  }
  process.stdout.write('TypeScript '+ts.version+' checked '+checked.size+' implementation files and emitted '+files.size+' build files.\n')
}

if(mode==='symbols'){
  try{process.stdout.write(JSON.stringify(symbols()))}
  catch{process.stdout.write(JSON.stringify({compiler:ts.version,status:'unsupported',reason:'limits',files:0,total:0,rows:[]}))}
} else if (packageBuild) {
  try {
    build()
  } catch {
    errors.push('TypeScript could not produce a complete build within the approved output limits.')
  }
  if (errors.length) {
    process.stdout.write(errors.join('\n')+'\n')
    process.exitCode = 1
  }
} else process.stdout.write(JSON.stringify({...check(), errors}))
