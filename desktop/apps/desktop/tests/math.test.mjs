import assert from 'node:assert/strict'
import {test} from 'node:test'
import {execFileSync} from 'node:child_process'
import {existsSync,readFileSync} from 'node:fs'
import {build} from 'vite'
const {output}=await build({configFile:false,logLevel:'error',build:{
  write:false,minify:false,rollupOptions:{input:'src/chat/math.ts',
    preserveEntrySignatures:'strict',output:{format:'es'}}}})
const {mathTurn,mathIntent}=await import('data:text/javascript;base64,'+
  Buffer.from(output[0].code+'\n//# sourceURL=math.test-bundle.mjs').toString('base64'))
const question=(content,extra={})=>({role:'user',content,...extra})
const python='/opt/homebrew/bin/python3.11'
const worker=readFileSync(new URL('../scripts/calculate.py',import.meta.url),'utf8')
const local=existsSync(python)&&existsSync('/opt/homebrew/lib/python3.11/site-packages/sympy')
function compute(request){
  return JSON.parse(execFileSync(python,['-IBS','-c',worker],
    {input:JSON.stringify(request),encoding:'utf8',cwd:'/',env:{HOME:'/nonexistent',LANG:'en_US.UTF-8'},timeout:7000}))
}

test('only self-contained math requests trigger the local worker',()=>{
  for(const s of ['Generate a page for a math class','Solve this code issue',
    'Explain why 1 + 1 = 2','A?','Calculate the time between those events','2/10/2027',
    'Compute eval("1+2")','What is 1+1 in binary?','__import__("os")','sin.__class__'])
    assert.equal(mathIntent(question(s)),false,s)
  for(const extra of [{attachments:[{name:'file.txt',text:'7'}]},{mode:'build'},{role:'assistant'}])
    assert.equal(mathIntent(question('Compute 2 + 2',extra)),false)
})

test('Hebrew inventory arithmetic identifies one unambiguous change to the queried quantity',()=>{
  for(const content of [
    'יש לי שלוש מחברות וקניתי שתיים. כמה מחברות יש לי עכשיו? ענה בספרה אחת בלבד.',
    'היו לי ארבעה ספרים וקיבלתי שני ספרים. כמה ספרים יש לי כעת?',
    'היו לי שבע מחברות ומכרתי שתיים. כמה מחברות נשארו לי?',
    'יֵשׁ לִי 4 עפרונות וקניתי 7. כמה עפרונות יש לי בסך הכול?',
    'יש לי שלושה עציצים וקניתי שני עציצים. כמה עציצים יש לי עכשיו?',
  ])assert.equal(mathIntent(question(content)),true,content)
  for(const content of [
    'יש לי שלוש מחברות ואחותי קנתה שתיים. כמה מחברות יש לי עכשיו?',
    'יש לי שלוש מחברות וקניתי שני עפרונות. כמה מחברות יש לי עכשיו?',
    'יש לי שלוש מחברות וקניתי שתיים לאחותי. כמה מחברות יש לי עכשיו?',
    'יש לי שלוש מחברות וקניתי שתיים. כמה עפרונות יש לי עכשיו?',
    'יש לי שלוש מחברות ולא קניתי שתיים. כמה מחברות יש לי עכשיו?',
    'יש לי עכשיו שלוש מחברות וקניתי שתיים אתמול. כמה מחברות יש לי עכשיו?',
    'יש לי שלוש מחברות וקניתי שתיים. כמה מחברות היו לי לפני כן?',
    'יש לי שלוש מחברות וקניתי שתיים ואז מכרתי אחת. כמה מחברות יש לי עכשיו?',
    'יש לי שלוש מחברות וקניתי שתיים. כמה שקלים שילמתי?',
    'יש לי עשרה שקלים וקניתי שתיים. כמה שקלים יש לי עכשיו?',
    'היו לי 20 דולרים ומכרתי שתיים. כמה דולרים נשארו לי?',
    'יש לי 3 מטרים וקניתי 2. כמה מטרים יש לי עכשיו?',
    'יש לי שלושה עציצים וקניתי שניים. כמה עציצים יש לי עכשיו?',
    'יש לי 2\u0305 מחברות וקניתי שתיים. כמה מחברות יש לי עכשיו?',
    'היו לי שלוש מחברות ומכרתי חמש. כמה מחברות נשארו לי?',
    'יש לי שלוש מחברות וקניתי שתיים: כמה מחברות יש לי עכשיו?',
    'יש לי שלוש מחברות וקניתי שתיים. כמה מחברות יש לי עכשיו.',
  ])assert.equal(mathIntent(question(content)),false,content)
  const content='יש לי שלוש מחברות וקניתי שתיים. כמה מחברות יש לי עכשיו?'
  for(const extra of [{inputVersion:'project'},{inputWriting:'document'},{datasets:[{}]},{mode:'build'},{attachments:[{}]}])
    assert.equal(mathIntent(question(content,extra)),false,JSON.stringify(extra))
})

test('Hebrew quantities reach the exact worker with independent numeral formatting', {skip:!local},async t=>{
  const calls=[]
  globalThis.window={__TAURI_INTERNALS__:{invoke:async(op,{message})=>{
    assert.equal(op,'studio')
    assert.equal(message.op,'math')
    calls.push(message.request)
    return compute(message.request)
  }}}
  t.after(()=>delete globalThis.window)
  for(const [content,expression,answer] of [
    ['יש לי שלוש מחברות וקניתי שתיים. כמה מחברות יש לי עכשיו? ענה בספרה אחת בלבד.','3+2','5'],
    ['היו לי שבע מחברות ומכרתי שתיים. כמה מחברות נשארו לי? ענה במספר בלבד.','7-2','5'],
    ['היו לי שתי מחברות ונתתי שתיים. כמה מחברות נשארו לי? ענה בספרה אחת בלבד.','2-2','0'],
    ['היו לי ארבעה ספרים וקיבלתי שני ספרים. כמה ספרים יש לי כעת?','4+2','תוצאה\n\n$$\n6\n$$'],
    ['יש לי תשע מחברות וקניתי שתי מחברות. כמה מחברות יש לי עכשיו? ענה בספרה אחת בלבד.','9+2','התוצאה היא 11, ויש בה 2 ספרות.'],
  ]){
    const reply=await mathTurn(question(content),'he',{phase(){},signal:new AbortController().signal})
    assert.deepEqual(calls.at(-1),{action:'evaluate',expression})
    assert.deepEqual(reply,{content:answer,mathVerified:true,inputTokens:0,outputTokens:0},content)
  }
})

test('natural language calculations reach the actual isolated symbolic worker', {skip:!local},async t=>{
  let result
  globalThis.window={__TAURI_INTERNALS__:{invoke:async(op,{message})=>{
    assert.equal(op,'studio')
    assert.equal(message.op,'math')
    return result=compute(message.request)
  }}}
  t.after(()=>delete globalThis.window)
  for(const [content,exact] of [
    ['1/3 + 2/5','11/15'],['2^3^2','512'],['-2^2','-4'],['5! / 2','60'],['sin(π / 2)','1'],
    ['What is 12.5% of 160?','20'],['Calculate 0.1 + 0.2','3/10'],
    ['חשב את האינטגרל של x^2 מ-0 עד 1','1/3'],['Integrate sin(x) dx','-cos(x)'],
    ['מהי הנגזרת של x³ + 2x?','3*x**2 + 2'],['Solve 3x^2 - 5x + 2 = 0','{2/3, 1}'],
    ['Solve 2x + y = 5, x - y = 1','(Eq(x, 2), Eq(y, 1))'],
    ['Factor x² - 1','(x - 1)*(x + 1)'],['Find the determinant of [[1,2],[3,4]]','-2'],
    ['Inverse of [[1,2],[3,4]]','Matrix([[-2, 1], [3/2, -1/2]])'],
    ['Eigenvalues of [[2,0],[0,2]]','(2, 2)'],['ממוצע של 1,2,3','2'],
    ['Sample standard deviation of [1,2,3]','1']]){
    const he=/[א-ת]/u.test(content)
    const reply=await mathTurn(question(content),he?'he':'en',{phase(){},signal:new AbortController().signal})
    assert.equal(reply?.outputTokens,0,content)
    assert.equal(result.exact,exact,content)
    assert.ok(reply.content.includes('$$\n'+result.latex),content)
    if(he)assert.match(reply.content,/[א-ת]/u)
  }
})

test('the worker independently rejects unsupported syntax and oversized computations', {skip:!local},()=>{
  for(const expression of ['__import__("os")','sin.__class__','1e100000','2^2^100','50000!','(1+'+'1+'.repeat(200)+'2)'])
    assert.equal(compute({action:'evaluate',expression}).error,'invalid',expression)
  assert.equal(compute({action:'evaluate',expression:'1/0'}).error,'domain')
  assert.equal(compute({action:'solve',expression:'x/x = 1'}).error,'invalid')
  assert.equal(compute({action:'inverse',expression:'[[1,1],[1,1]]'}).error,'singular')
})
