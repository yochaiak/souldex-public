// A calculated number is shown with the digits of its column. Binary arithmetic leaves tails like 410881.429999999999, nobody should read those.
import assert from 'node:assert/strict'
import {before,after,test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

let app
before(async()=>{
  const chat=name=>fileURLToPath(new URL('../src/chat/'+name+'.ts',import.meta.url))
  const bundle=await rolldown({input:'digits',platform:'node',logLevel:'silent',plugins:[{name:'stand-ins',
    resolveId:id=>id==='digits'?'\0app':id==='@tauri-apps/api/core'?'\0ipc':undefined,
    load:id=>id==='\0app'?['dataTurn','dataDigits','dataReport','documentContext'].map(k=>'export * from '+JSON.stringify(chat(k))).join('\n'):
      id==='\0ipc'?'export class Channel{}; export const invoke=(cmd,{message})=>globalThis.digitsTest(cmd,message)':undefined}]})
  const {output}=await bundle.generate({format:'es'});await bundle.close()
  app=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))
})
after(()=>{delete globalThis.digitsTest})

const ref={id:'a'.repeat(32),version:'c'.repeat(64),name:'orders.xlsx',bytes:34,files:1}
const fields={__row:'BIGINT',Customer:'VARCHAR',Total:'DOUBLE',Rate:'DOUBLE',Pieces:'BIGINT'}
const catalog={version:ref.version,skipped:0,total:1,partial:false,tables:[{id:'t0',kind:'table',name:ref.name,warnings:[],header:true,generatedRow:true,
  columns:Object.entries(fields).map(([name,type])=>({name,type})),columnCount:5}]}
const plan=(metrics,group=[],more)=>({kind:'query',table:'t0',join:'',left:'',right:'',group,filters:[],metrics,sort:'',descending:false,limit:10,terms:'',format:'none',explain:false,...more})
const receipt=(p,columns,rows)=>({version:ref.version,plan:p,columns,rows,counts:[{id:'t0',rows:'60'}],total:'60',matched:'60',elapsedMs:2,peakBytes:2048,sql:'SELECT 1',parameters:[],
  complete:true,approximate:false,cached:false,warnings:[],limited:false,citations:[],sources:[ref.name]})
async function ask(content,p,columns,rows){
  const c={id:'b'.repeat(32),datasets:[ref],messages:[],policy:'auto'}
  globalThis.digitsTest=(cmd,m)=>cmd==='studio'?{memoryPressure:'unknown'}:m.op==='list'?c.datasets:m.op==='inspect'?catalog:receipt(m.plan,columns,rows)
  c.messages.push({role:'user',content,datasets:c.datasets})
  const answer=await app.analyzeData(c,/[א-ת]/.test(content)?'he':'en',{signal:new AbortController().signal,phase(){},ui:a=>a,hasModel:true,
    call:purpose=>purpose==='data_plan'?JSON.stringify(p):assert.fail('unexpected '+purpose)})
  return {c:{...c,messages:[...c.messages,{role:'assistant',state:'done',id:'d'.repeat(32),...answer}]},answer}
}
const sum=column=>({op:'sum',column,other:''}),average=column=>({op:'avg',column,other:''})

test('a sum of an Excel column is read without its binary tail, and the receipt keeps it',async()=>{
  for(const q of ['What is the sum of Total?','מה הסכום של Total?']){
    const {answer,c}=await ask(q,plan([sum('Total')]),['sum(Total)'],[['410881.429999999999']])
    assert.match(answer.content,/\*\*410881\.43\*\*/)
    assert.doesNotMatch(answer.content,/99999/)
    assert.deepEqual(answer.data.rows,[['410881.429999999999']],'later checks compare the exact text')
    const text=app.readableAnswer(c.messages,c.messages[1],'en')
    assert.match(text,/410881\.43/)
    assert.doesNotMatch(text,/99999/)
    assert.doesNotMatch(app.reportBody(answer.data,[answer.content],'en').replace(/"rows":.*/g,''),/410881\.4299/)
  }
})

test('all numbers of one column get the same digits',()=>{
  const p=plan([sum('Total'),{op:'count',column:'*',other:''}],['Customer'])
  const rows=[['Avi','8099.099999999999','4'],['Bar','120.5','2'],['Gil','77','1'],[null,null,'1']]
  assert.deepEqual(app.shownRows({columns:['Customer','sum(Total)','count'],rows,plan:p}),
    [['Avi','8099.10','4'],['Bar','120.50','2'],['Gil','77.00','1'],[null,null,'1']])
  assert.equal(rows[0][1],'8099.099999999999','the rows of the receipt stay as they are')
  // A whole sum of amounts with cents gets its cents too, a whole number stays as it is.
  const one=x=>app.shownRows({columns:['sum(Total)'],rows:[[x]],plan:plan([sum('Total')])})[0][0]
  assert.deepEqual(['35150.0000000000003','35150'].map(one),['35150.00','35150'])
  // A name that looks like a number is no number of the calculation.
  assert.deepEqual(app.shownRows({columns:['Customer','sum(Total)'],rows:[['1001.5','3.25'],['7','4']],plan:plan([sum('Total')],['Customer'])}),[['1001.5','3.25'],['7','4.00']])
})

test('averages get two digits, and small ones as many as they need',()=>{
  const p=plan([average('Total')],['Customer']),shown=rows=>app.shownRows({columns:['Customer','avg(Total)'],rows,plan:p}).map(r=>r[1])
  assert.deepEqual(shown([['Avi','1575.2428571428571'],['Bar','12.5']]),['1575.24','12.50'])
  assert.deepEqual(shown([['Avi','0.00012345678901']]),['0.0001235'])
  assert.deepEqual(shown([['Avi','0.0025'],['Bar','0.125']]),['0.0025','0.1250'])
  assert.deepEqual(shown([['Avi','0.33333333333333331']]),['0.3333'])
  assert.deepEqual(shown([['Avi','-0.004999999999999999']]),['-0.005'])
})

test('only a tail is cut, never a digit that says something',()=>{
  for(const [from,to] of [['410881.429999999999','410881.43'],['8099.099999999999','8099.1'],['0.30000000000000004','0.3'],['-12.000000000000002','-12'],['999.9999999999999','1000'],['-0.0000000000000001','-0.0000000000000001'],
    ['0.0004','0.0004'],['1234567.8901','1234567.8901'],['12.99999','12.99999'],['5000000','5000000'],['3.141592653589793','3.141592653589793'],['2026-01-05','2026-01-05'],['1.10','1.10'],['','']])
    assert.equal(app.withoutTail(from),to)
  // Half a cent goes up, as in the attached tables.
  assert.equal(app.atDigits('2.345',2),'2.35')
  assert.equal(app.atDigits('-2.345',2),'-2.35')
  assert.equal(app.atDigits('7',2),'7.00')
  assert.equal(app.atDigits('0.004',2),'0.00')
  assert.equal(app.atDigits('99.999',2),'100.00')
})

test('an exact fraction gets a number that a person can read',()=>{
  assert.equal(app.shownNumber('1102671/700'),'1575.24')
  assert.equal(app.shownNumber('1/3'),'0.3333')
  assert.equal(app.shownNumber('-2/3'),'-0.6667')
  assert.equal(app.shownNumber('9007199254740993'),'9007199254740993')
})
