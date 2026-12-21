import type {Files} from './kinds'

export function testRunner(command:string[]){
  const [tool,...initial]=command
  const [entry,module]=tool==='node'&&initial[0]==='--experimental-transform-types'?initial.slice(1):initial
  if(/^python(?:3(?:\.1[34])?)?$/.test(tool)&&entry==='-m'&&module==='unittest')return 'unittest'
  if(tool==='node'&&entry==='--test')return 'node'
}

function count(value:string|undefined){
  if(value===undefined||!/^\d+$/.test(value))return
  const n=Number(value)
  if(Number.isSafeInteger(n))return n
}

// The supported Python runner can exit cleanly with every test skipped or
// expected to fail. Count only the successful cases in the terminal summary.
function unittestPasses(output:string){
  const [separator,summary,blank,outcome]=output.trimEnd().split(/\r?\n/).slice(-4)
  if(separator!=='-'.repeat(70)||blank!=='')return
  const ran=count(/^Ran (\d+) tests? in \d+(?:\.\d+)?s$/.exec(summary)?.[1])
  const ok=/^OK(?: \(([^()]+)\))?$/.exec(outcome)
  if(ran===undefined||!ok)return
  const omitted=new Map<string,number>()
  for(const field of ok[1]?.split(', ')??[]){
    const item=/^(skipped|expected failures)=(\d+)$/.exec(field)
    const n=count(item?.[2])
    if(!item||n===undefined||omitted.has(item[1]))return
    omitted.set(item[1],n)
  }
  const skipped=(omitted.get('skipped')??0)+(omitted.get('expected failures')??0)
  if(Number.isSafeInteger(skipped)&&skipped<=ran)return ran-skipped
}

// Match the native static test check's TAP constraints. The runner in
// isolation=none also reports a synthetic pass named after a file that
// registered no tests. That file executed, but no test case passed.
function nodePasses(output:string,files:Files){
  const lines=output.trimEnd().split(/\r?\n/)
  const totals=(prefix:string)=>{
    const values=lines.filter(line=>line.startsWith(prefix))
    return values.length===1?count(values[0].slice(prefix.length)):undefined
  }
  const tests=totals('# tests '),pass=totals('# pass '),skip=totals('# skipped '),todo=totals('# todo '),plan=totals('1..')
  const duration=Number(/^# duration_ms (\S+)$/.exec(lines.at(-1)??'')?.[1])
  if(tests===undefined||pass===undefined||skip===undefined||todo===undefined||plan===undefined||!plan||
    pass+skip+todo!==tests||totals('# fail ')!==0||totals('# cancelled ')!==0||
    lines.filter(line=>line.startsWith('ok ')).length!==plan||
    lines.filter(line=>line==='TAP version 13').length!==1||!Number.isFinite(duration)||duration<0)return
  const implicit=lines.filter(line=>{
    const name=/^# Subtest: (.+\.[cm]?[jt]s)$/.exec(line)?.[1]
    return !!name&&Object.hasOwn(files,name.replace(/^\.\//,''))
  }).length
  return Math.max(0,pass-implicit)
}

// Output is untrusted diagnostic evidence. A complete, consistent runner
// summary is necessary for a test proof and grants no execution authority.
export function testPasses(command:string[],output:string,files:Files){
  switch(testRunner(command)){
    case 'unittest':return unittestPasses(output)
    case 'node':return nodePasses(output,files)
  }
}

export function positiveTestCount(value:unknown){
  return typeof value==='number'&&Number.isSafeInteger(value)&&value>0
}
