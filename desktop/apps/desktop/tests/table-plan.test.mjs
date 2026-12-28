// "Analyze data": a model writes the plan, and a plan that loses a condition of the question gives the sum of all rows.
// The stand-in for the data program calculates for real, in whole cents, so that a lost condition shows as a wrong number.
import assert from 'node:assert/strict'
import {before,after,test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

let app
before(async()=>{
  const chat=name=>fileURLToPath(new URL('../src/chat/'+name+'.ts',import.meta.url))
  const bundle=await rolldown({input:'plans',platform:'node',logLevel:'silent',plugins:[{name:'stand-ins',
    resolveId:id=>id==='plans'?'\0app':id==='@tauri-apps/api/core'?'\0ipc':undefined,
    load:id=>id==='\0app'?'export * from '+JSON.stringify(chat('dataTurn')):
      id==='\0ipc'?'export class Channel{}; export const invoke=(cmd,{message})=>globalThis.planTest(cmd,message)':undefined}]})
  const {output}=await bundle.generate({format:'es'});await bundle.close()
  app=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))
})
after(()=>{delete globalThis.planTest})

// day, supplier, number, net in cents, VAT in cents, paid
const bought=[['2026-01-05','North Power','A-1',52000,9360,'yes'],['2026-01-12','Blue Water','A-2',21050,3789,'no'],['2026-02-03','North Power','A-3',48000,8640,'yes'],['2026-02-17','City Tax','A-4',99400,0,'yes'],
  ['2026-03-02','Blue Water','A-5',18990,3418,'yes'],['2026-03-09','North Power','A-6',53075,9554,'no'],['2026-03-30','City Tax','A-7',99400,0,'no'],['2026-04-14','Blue Water','A-8',22000,3960,'yes']]
const heads={en:['date','supplier','invoice','net','vat','total','paid'],he:['תאריך','ספק','חשבונית','נטו','מעמ','סך הכול','שולם']}
const types=['DATE','VARCHAR','VARCHAR','DECIMAL(38,12)','DECIMAL(38,12)','DECIMAL(38,12)','VARCHAR']
const rowsIn=he=>bought.map(([d,s,id,net,vat,paid])=>[d,s,id,net,vat,net+vat,he?paid==='yes'?'כן':'לא':paid])
const point=n=>{const s=String(Math.abs(n)).padStart(3,'0');return (n<0?'-':'')+s.slice(0,-2)+'.'+s.slice(-2)}
const sum=(test=()=>true)=>point(bought.filter(test).reduce((n,r)=>n+r[3]+r[4],0))
const open=r=>r[5]==='no',from=name=>r=>r[1]===name,both=(...f)=>r=>f.every(x=>x(r)),everything=sum()

/** What the data program does with a plan, for the few operations of these tests. */
function calculate(p,he,rows=rowsIn(he),names=heads[he?'he':'en']){
  const at=name=>{const i=names.indexOf(name.toLowerCase().replace(/^t0\./,''));assert.ok(i>=0,'no column '+name);return i},cents=i=>i>2&&i<6
  const own=rows.filter(r=>p.filters.every(({column,op,value})=>{
    const i=at(column),x=r[i],y=cents(i)?Math.round(Number(value)*100):value
    return {'=':x===y,'!=':x!==null&&x!==y,'>':x>y,'<':x<y,'>=':x>=y,'<=':x<=y,contains:String(x).toLowerCase().includes(String(value).toLowerCase()),is_null:x===null,not_null:x!==null}[op]??assert.fail('operation '+op)
  }))
  const group=p.group.map(g=>{const m=/^month\((.+)\)$/.exec(g),i=at(m?m[1]:g);return r=>m?r[i].slice(0,7)+'-01':cents(i)?point(r[i]):r[i]})
  const text=(i,n)=>cents(i)?point(n):String(n)
  const metric=m=>list=>{
    if(m.op==='count')return String(list.length)
    const i=at(m.column),v=list.map(r=>r[i]).filter(x=>x!==null)
    if(m.op==='sum')return text(i,v.reduce((a,b)=>a+b,0))
    if(m.op==='avg')return String(v.reduce((a,b)=>a+b,0)/v.length/100)
    const [least,most]=[[...v].sort((a,b)=>a<b?-1:1)[0],[...v].sort((a,b)=>a<b?1:-1)[0]]
    return text(i,m.op==='min'?least:most)
  }
  let columns,out
  if(p.metrics.length||group.length){
    const found=new Map(group.length?[]:[['',own]])
    if(group.length)for(const r of own){const k=JSON.stringify(group.map(g=>g(r)));found.set(k,[...(found.get(k)??[]),r])}
    columns=[...p.group,...p.metrics.map(m=>m.op==='count'?'count':`${m.op}(${m.column})`)]
    out=[...found].map(([k,list])=>[...(group.length?JSON.parse(k):[]),...p.metrics.map(m=>metric(m)(list))])
  }else{columns=['__row',...names];out=own.map(r=>[String(rows.indexOf(r)+2),...r.map((x,i)=>cents(i)?point(x):x)])}
  if(p.sort){const i=columns.indexOf(p.sort),n=x=>Number.isFinite(Number(x))?Number(x):x;assert.ok(i>=0,'sort '+p.sort);out.sort((a,b)=>(n(a[i])<n(b[i])?-1:1)*(p.descending?-1:1))}
  const limit=p.limit||100
  return {columns,rows:out.slice(0,limit),limited:out.length>limit,matched:String(own.length),total:String(rows.length)}
}
const ref={id:'a'.repeat(32),version:'c'.repeat(64),name:'invoices.csv',bytes:9000,files:1}
/** One conversation. plans: what the model answers, one after the other. */
function conversation(he,{total,fails,unknown,rows,names=heads[he?'he':'en'],file=ref.name}={}){
  const c={id:'b'.repeat(32),datasets:[ref],messages:[],policy:'auto'},queries=[],asked=[]
  const catalog={version:ref.version,skipped:0,total:1,partial:false,tables:[{id:'t0',kind:'table',name:file,warnings:[],header:true,generatedRow:true,columnCount:8,
    columns:[{name:'__row',type:'BIGINT'},...names.map((name,i)=>({name,type:types[i]}))]}]}
  let busy=false
  globalThis.planTest=async(cmd,m)=>{
    if(cmd==='studio')return {memoryPressure:'unknown'}
    if(m.op==='list')return c.datasets
    if(m.op==='inspect')return catalog
    assert.equal(m.op,'query');queries.push(m.plan)
    // As the app: one query at a time, a second one beside it is refused, and an error is a plain text.
    if(busy)throw 'data_busy'
    busy=true;await new Promise(done=>setImmediate(done));busy=false
    if(fails&&queries.length>1)throw fails
    if(unknown&&m.plan.metrics.some(x=>x.column!=='*'&&!heads[he?'he':'en'].includes(x.column)))throw Error('data_column')
    const d=calculate(m.plan,he,rows,names)
    return {version:ref.version,plan:m.plan,...d,...(total?{total:String(total),...(m.plan.filters.length?{}:{matched:String(total)})}:{}),counts:[{id:'t0',rows:String(total??d.total)}],elapsedMs:2,peakBytes:2048,sql:'SELECT 1',parameters:[],
      complete:true,approximate:false,cached:false,warnings:[],citations:[],sources:[ref.name]}
  }
  async function ask(content,...plans){
    asked.length=queries.length=0
    c.messages.push({role:'user',content,datasets:c.datasets})
    const answer=await app.analyzeData(c,he?'he':'en',{signal:new AbortController().signal,phase(){},ui:a=>a,hasModel:true,
      call:(purpose,messages)=>{if(purpose!=='data_plan')assert.fail('unexpected '+purpose);assert.ok(plans.length,'the model was asked too often');asked.push(messages.at(-1).content);return JSON.stringify(plans.shift())}})
    c.messages.push({role:'assistant',state:'done',...answer});c.messages=JSON.parse(JSON.stringify(c.messages))
    return {...answer,all:answer.content+'\n'+JSON.stringify(answer.data?.rows??[]),asked:asked.length,hint:asked.at(-1),queries:[...queries]}
  }
  return {ask}
}
const metric=(op,column)=>({op,column,other:''})
const plan=(metrics=[],filters=[],more)=>({kind:'query',table:'t0',join:'',left:'',right:'',group:[],filters:filters.map(([column,op,value])=>({column,op,value})),metrics,sort:'',descending:false,limit:100,terms:'',format:'none',explain:false,...more})
const total=metric('sum','total'),totalHe=metric('sum','סך הכול'),notPaid=['paid','=','no']
const numbers=text=>text.match(/\d+\.\d\d/g)??[]

test('a lost condition: the model is asked once more with the missing words, and only the right sum is shown',async()=>{
  const question='Which invoices are not paid yet, and how much is that together?'
  const r=await conversation(false).ask(question,plan([total]),plan([total],[notPaid]))
  assert.equal(r.asked,2)
  // The words and the right filter come last, and the wrong plan is not repeated: a model writes that one again.
  assert.match(r.hint,/\n[^\n]*left out these words[^\n]*"not paid yet"[^\n]*"filters":\[\{"column":"paid","op":"=","value":"no"\}\]$/)
  assert.doesNotMatch(r.hint,/"filters":\[\]/)
  assert.ok(r.all.includes(sum(open)),r.all)
  assert.ok(!r.all.includes(everything))
  assert.equal(r.data.matched,'3')
  const he=await conversation(true).ask('כמה עוד לא שולם?',plan([totalHe]),plan([totalHe],[['שולם','=','לא']]))
  assert.equal(he.asked,2)
  assert.match(he.hint,/"[^"]*לא שולם[^"]*"[^\n]*"column":"שולם","op":"=","value":"לא"/)
  assert.ok(he.all.includes(sum(open))&&!he.all.includes(everything),he.all)
})

test('a condition that is lost twice gives no number, but the words that were not understood',async()=>{
  for(const [he,question,said,filters=[]] of [[false,'Which invoices are not paid yet, and how much is that together?',/“not paid yet”/],[true,'כמה עוד לא שולם?',/״[^״]*לא שולם״/],
    [false,'How much did we spend in March?',/“in March”|“March”/],[true,'כמה הוצאנו במרץ?',/״במרץ״|״מרץ״/],[false,'How much did we pay to Blue Water?',/“Blue Water”/],
    [false,'How much is not paid yet?',/“not paid yet”/,[['paid','=','NO']]],[false,'How much did we spend in March?',/March/,[['date','>=','2025-03-01'],['date','<=','2025-03-31']]],
    [false,'How much did we pay to Blue Water?',/Blue Water/,[['supplier','=','City Tax'],['paid','=','yes']]]]){
    const wrong=plan([he?totalHe:total],filters),r=await conversation(he).ask(question,wrong,wrong)
    assert.equal(r.asked,2,question)
    assert.match(r.content,said)
    assert.equal(r.data,undefined,question)
    assert.deepEqual(numbers(r.content),[],r.content)
    assert.match(r.content,he?/לא הבנתי.*לא נתתי מספר/:/did not understand.*did not give a number/)
    assert.match(r.content,he?/״צירוף קבצים״/:/“Attach files”/)
  }
})

test('a name that is not in the table is said, and never answered with everything',async()=>{
  const paid=plan([total],[['paid','=','yes']]),r=await conversation(false).ask('How much did we pay to Amazon?',paid,paid)
  assert.match(r.content,/“Amazon”/)
  assert.equal(r.data,undefined)
})

test('a name that only the model wrote finds nobody, and that is no answer',async()=>{
  const blue=sum(from('Blue Water')),rest=sum(r=>r[1]!=='Blue Water'),north=sum(from('North Power'))
  for(const [question,wrong,right,figure] of [
    ['What is the total for Blue Water?',['supplier','=','Blue-Water'],['supplier','=','Blue Water'],blue],
    ['What is the total for Blue Water?',['supplier','=','Blue Watre'],['supplier','=','Blue Water'],blue],
    ['What is the total for blue water?',['supplier','=','blue water'],['supplier','=','Blue Water'],blue],
    ['What is the total for North?',['supplier','=','North'],['supplier','=','North Power'],north],
    ['What is the total without Blue Water?',['supplier','!=','Blue-Water'],['supplier','!=','Blue Water'],rest]]){
    const once=await conversation().ask(question,plan([total],[wrong]),plan([total],[right])),twice=await conversation().ask(question,plan([total],[wrong]),plan([total],[wrong]))
    assert.equal(once.asked,2,question);assert.ok(once.hint.includes(JSON.stringify(right[2])),once.hint);assert.ok(once.all.includes(figure),once.all)
    assert.equal(twice.data,undefined,question);assert.ok(!twice.content.includes(everything)&&!/\d/.test(twice.content),twice.content)
  }
  const he=await conversation(true,{rows:rowsIn(true).map(r=>r.with(1,r[1]==='Blue Water'?'דנה כהן':r[1]))}).ask('מה הסכום של דנה כהן?',plan([totalHe],[['ספק','=','דנה כה-ן']]),plan([totalHe],[['ספק','=','דנה כהן']]))
  assert.equal(he.asked,2);assert.ok(he.all.includes(blue),he.all)
  // Nobody of this name is in the table: no rows are the answer.
  const none=await conversation().ask('What is the total for Amazon?',plan([total],[['supplier','=','Amazon']]))
  assert.equal(none.asked,1);assert.equal(none.data.matched,'0')
})
test('a name that the question says and nobody has finds no rows, and takes none from the others',async()=>{
  const amazon=['supplier','=','Amazon'],twice=(o,question,...filters)=>conversation(false,o).ask(question,plan([total],filters),plan([total],filters))
  // That these rows have to be paid changes nothing, and is no reason to refuse.
  const none=await conversation().ask('How much did we pay Amazon?',plan([total],[amazon]))
  assert.equal(none.asked,1);assert.equal(none.data.matched,'0')
  // "Amazon or Blue Water" still has the rows of Blue Water.
  for(const filters of [[amazon],[['supplier','contains','Amazon']],[amazon,['supplier','=','Blue Water']]])for(const names of ['Amazon or Blue Water','Blue Water and Amazon']){
    const r=await twice({},`What is the total for ${names}?`,...filters)
    assert.equal(r.asked,2,names);assert.equal(r.data,undefined,names)
  }
  // An empty cell is not Amazon either, and "!=" loses it.
  assert.equal((await twice({rows:rowsIn().map((r,i)=>i?r:r.with(1,null))},'What is the total without Amazon?',['supplier','!=','Amazon'])).data,undefined)
  for(const words of ['without','outside'])assert.equal((await twice({},`What is the total ${words} Amazon?`,['supplier','!=','Amazon'])).data.matched,'8')
  // The table has "Desk", so "desks" is no name that nobody has.
  assert.equal((await twice({rows:rowsIn().map(r=>r.with(1,r[1]==='Blue Water'?'Desk':r[1]))},'What is the total for desks?',['supplier','=','desks'])).data,undefined)
})
test('a name of single letters is no small matter',async()=>{
  for(const [question,word] of [['How much did R&D spend?','R&D'],['How much did we spend at H&M?','H&M'],['How much did group B spend?','B']]){
    const r=await conversation(false).ask(question,plan([total]),plan([total]))
    assert.equal(r.data,undefined,question);assert.ok(r.content.includes('“'+word+'”'),r.content)
  }
  // The table knows it, and the plan has it.
  const rows=[['2026-01-05','R&D','A-1',50000,0,50000,'yes'],['2026-01-06','Beta','A-2',30000,0,30000,'yes']]
  assert.ok((await conversation(false,{rows}).ask('How much did R&D spend?',plan([total],[['supplier','=','R&D']]))).all.includes('500.00'))
})
test('words about the form of the answer are no condition, and a doubtful word is only named',async()=>{
  const right=plan([total],[],{group:['supplier']}),rightHe=plan([totalHe],[],{group:['ספק']})
  for(const question of ['Total per supplier, sorted from high to low','Give me the total per supplier in a bar chart','I need the total per supplier for my accountant','Total per supplier without decimals','Group the rows by supplier','Compare the suppliers by total',
    'סיכום מסודר לפי ספק','סיכום לפי ספק בגרף','סיכום לפי ספק לישיבה','ניתוח ההוצאות לפי ספק','סיכום לפי ספק בסדר יורד']){
    const he=/[א-ת]/.test(question),r=await conversation(he).ask(question,he?rightHe:right)
    assert.ok(r.data,question+' '+r.content)
    assert.doesNotMatch(r.content,/did not choose|לא נבחרו/,question)
  }
  const euros=await conversation(false).ask('Total per supplier in euros',right)
  assert.ok(euros.data)
  assert.match(euros.content,/“euros” did not choose any rows here/)
  // A word that limits the rows costs the number.
  for(const question of ['How many urgent invoices do we have?','How much did we spend in cash?','Total without shipping','כמה חשבוניות דחופות יש?','כמה הוצאנו במזומן?']){
    const he=/[א-ת]/.test(question),p=plan([he?totalHe:total]),r=await conversation(he).ask(question,p,p)
    assert.equal(r.data,undefined,question)
  }
})

test('a question about mistakes hears that nobody looked for them, and gets its sums',async()=>{
  const r=await conversation(false).ask('Add up the amounts for each supplier and tell me if something is wrong.',plan([total],[],{group:['supplier']}))
  assert.equal(r.data.rows.length,3)
  assert.match(r.content,/did not look for mistakes/)
  const he=await conversation(true).ask('תסכם את הסכומים לכל ספק ותגיד לי אם משהו לא בסדר',plan([totalHe],[],{group:['ספק']}))
  assert.equal(he.data.rows.length,3)
  assert.match(he.content,/טעויות בטבלה לא נבדקו כאן/)
  assert.doesNotMatch((await conversation(false).ask('How much per supplier?',plan([total],[],{group:['supplier']}))).content,/mistakes/)
})

test('a second question about another name needs another plan, in Hebrew too',async()=>{
  const names={'Blue Water':'מים כחולים','North Power':'כוח הצפון','City Tax':'ארנונה'},rows=rowsIn(true).map(r=>r.with(1,names[r[1]])),of=(...v)=>plan([totalHe],v.map(x=>['ספק','=',x]))
  for(const question of ['ועל כוח הצפון?','וכוח הצפון?','ומה עם כוח הצפון?'])for(const wrong of [of('מים כחולים'),of()]){
    const talk=conversation(true,{rows})
    assert.ok((await talk.ask('כמה הוצאנו על מים כחולים?',of('מים כחולים'))).all.includes(sum(from('Blue Water'))))
    assert.equal((await talk.ask(question,wrong,wrong)).data,undefined,question)
    const right=await talk.ask(question,of('כוח הצפון'));assert.equal(right.asked,1,question);assert.ok(right.all.includes(sum(from('North Power'))),right.all)
  }
  const small=conversation(),is=v=>plan([total],[['supplier','=',v]])
  await small.ask('What is the total for Blue Water?',is('Blue Water'))
  assert.equal((await small.ask('and what about north power?',is('Blue Water'),is('Blue Water'))).data,undefined)
})
test('a condition that nobody asked for is a wrong plan too',async()=>{
  const paid=plan([total],[['paid','=','yes']]),r=await conversation(false).ask('How much is everything together?',paid,plan([total]))
  assert.equal(r.asked,2)
  assert.ok(r.all.includes(everything)&&!r.all.includes(sum(x=>!open(x))),r.all)
  const twice=await conversation(false).ask('How much is everything together?',paid,paid)
  assert.equal(twice.data,undefined)
  assert.match(twice.content,/condition that is not in your question/)
})

test('another column, another calculation or a lost group is asked again as well',async()=>{
  const wrong=[['What is the average invoice?',plan([total]),plan([metric('avg','total')])],['How much per supplier?',plan([total]),plan([total],[],{group:['supplier']})],
    ['How much is not paid yet?',plan([metric('sum','net')],[notPaid]),plan([total],[notPaid])],['What is the most expensive invoice?',plan([],[],{limit:1}),plan([],[],{sort:'total',descending:true,limit:1})]]
  for(const [question,first,second] of wrong){
    const r=await conversation(false).ask(question,first,second)
    assert.equal(r.asked,2,question)
    assert.ok(r.data,r.content)
    assert.equal((await conversation(false).ask(question,first,first)).data,undefined,question)
  }
})

test('several steps for a clear question, the same figure twice, and a second plan that does not work',async()=>{
  const question='Which invoices are not paid yet, and how much is that together?',steps=plan([],[],{kind:'investigate'})
  // Nobody compares the conditions of a longer analysis. A question of which every word is clear needs one query.
  const r=await conversation(false).ask(question,steps,plan([total],[notPaid]))
  assert.equal(r.asked,2)
  assert.match(r.hint,/"kind":"query"/)
  assert.ok(r.all.includes(sum(open)),r.all)
  // Steps that one query can say are that query. The question then costs no second request.
  const said=await conversation(false).ask('How much per supplier?',{...steps,group:['supplier'],metrics:[total],explain:true})
  assert.equal(said.asked,1)
  assert.deepEqual(said.queries.map(q=>q.kind),['query'])
  assert.equal(said.data.rows.length,3)
  const lostToo=await conversation(false).ask(question,{...steps,metrics:[total]},plan([total],[notPaid]))
  assert.equal(lostToo.asked,2)
  assert.ok(lostToo.all.includes(sum(open))&&!lostToo.all.includes(everything),lostToo.all)
  const never=await conversation(false).ask(question,steps,steps)
  assert.equal(never.data,undefined)
  assert.match(never.content,/did not understand “not paid yet”/)
  const twice=await conversation(false).ask(question,plan([total,total],[notPaid]))
  assert.equal(twice.data.columns.length,1)
  assert.ok(twice.all.includes(sum(open)))
  const broken=plan([{op:'sum',column:'unpaid',other:''}],[notPaid]),lost=await conversation(false,{unknown:true}).ask(question,plan([total]),broken,broken)
  assert.equal(lost.data,undefined)
  assert.match(lost.content,/did not understand “not paid yet”/)
  assert.deepEqual(numbers(lost.content),[],lost.content)
})

test('other rows are a wrong plan too when there are as many of them',async()=>{
  // Two invoices in January and two in February, three of each supplier.
  for(const [he,question,wrong,right,own] of [[false,'How much did we spend in February?',[['date','>=','2026-01-01'],['date','<=','2026-01-31']],[['date','>=','2026-02-01'],['date','<','2026-03-01']],r=>r[0].startsWith('2026-02')],
    [false,'How much did we spend on Blue Water?',[['supplier','=','North Power']],[['supplier','=','Blue Water']],from('Blue Water')],[true,'כמה הוצאנו בפברואר?',[['תאריך','>=','2026-01-01'],['תאריך','<=','2026-01-31']],[['תאריך','>=','2026-02-01'],['תאריך','<=','2026-02-28']],r=>r[0].startsWith('2026-02')]]){
    const m=[he?totalHe:total],twice=await conversation(he).ask(question,plan(m,wrong),plan(m,wrong)),r=await conversation(he).ask(question,plan(m,wrong),plan(m,right))
    assert.equal(twice.data,undefined,question)
    assert.deepEqual(numbers(twice.content),[],twice.content)
    assert.equal(r.asked,2,question)
    assert.ok(r.all.includes(sum(own)),question+' '+r.all)
  }
})

test('a currency in the question is a condition, and a plan may always keep the currencies apart',async()=>{
  const names=['date','supplier','currency','net','vat','total','paid'],coins=['ILS','USD','USD','EUR','ILS','USD','EUR','ILS'],rows=rowsIn(false).map((r,i)=>r.with(2,coins[i])),ask=(question,...plans)=>conversation(false,{rows,names}).ask(question,...plans)
  const usd=['currency','=','USD'],over=['total','>','300'],count=metric('count','*'),dollars=r=>coins[bought.indexOf(r)]==='USD'
  const inDollars=await ask('How much did we spend in dollars?',plan([total],[usd]))
  assert.equal(inDollars.asked,1)
  assert.ok(inDollars.all.includes(sum(both(dollars))),inDollars.all)
  // "Over 300 dollars" lost the currency without a word.
  for(const question of ['How many invoices are over 300 dollars?','How many invoices are over $300?','How many invoices are over 300USD?']){
    const r=await ask(question,plan([count],[over]),plan([count],[over,usd]))
    assert.equal(r.asked,2,question)
    assert.match(r.hint,/"column":"currency","op":"=","value":"USD"/,question)
    assert.deepEqual(r.data.rows,[['2']],question)
    assert.equal((await ask(question,plan([count],[over]),plan([count],[over]))).data,undefined,question)
  }
  for(const [question,p] of [['How much did we spend in total?',plan([total],[],{group:['currency']})],['How much per supplier?',plan([total],[],{group:['supplier','currency']})],['How many invoices are not in dollars?',plan([count],[['currency','!=','USD']])]]){
    const r=await ask(question,p)
    assert.equal(r.asked,1,question)
    assert.ok(r.data,question+' '+r.content)
  }
  for(const [question,p] of [['How much did we spend in dollars?',plan([total],[['currency','=','EUR']])],['How many invoices are not in dollars?',plan([count],[usd])],['How much did we spend in pounds?',plan([total],[usd])]]){
    const r=await ask(question,p,p)
    assert.equal(r.data,undefined,question+' '+r.content)
  }
  // The data program knows these names too. Without such a column the amounts have one currency, and the word chooses nothing.
  for(const name of ['currency_code','CCY','קוד מטבע'])assert.ok((await conversation(false,{rows,names:names.with(2,name.toLowerCase())}).ask('How much per supplier?',plan([total],[],{group:['supplier',name.toLowerCase()]}))).data,name)
  const plain=await conversation(false).ask('How much did we spend in shekels?',plan([total]))
  assert.ok(plain.all.includes(everything),plain.all)
  assert.match(plain.content,/“shekels” did not choose any rows here/)
  // The next question asks for the same in another currency.
  const talk=conversation(false,{rows,names})
  await talk.ask('How much did we spend in dollars?',plan([total],[usd]))
  assert.equal((await talk.ask('And in euros?',plan([total],[usd]),plan([total],[usd]))).data,undefined)
  assert.ok((await talk.ask('And in euros?',plan([total],[['currency','=','EUR']]))).data)
})

test('a right plan is taken at once, and costs no further query unless the question speaks of paying or spending',async()=>{
  const right=[['How much is everything together?',plan([total])],['How much per supplier?',plan([total],[],{group:['supplier']})],['How much per month?',plan([total],[],{group:['month(date)']})],
    ['How many invoices are from Blue Water?',plan([metric('count','*')],[['supplier','=','Blue Water']])],['Which invoices are over 900?',plan([],[['total','>','900']])],
    ['What is the average invoice?',plan([metric('avg','total')])],
    ['Which supplier costs the most?',plan([total],[],{group:['supplier'],sort:'sum(total)',descending:true,limit:1})],
    // The data program knows a column with its table in front and in capital letters, too.
    ['Which invoices are over 900?',plan([metric('sum','t0.total')],[['t0.total','>','900']])],['How much is everything together?',plan([metric('sum','TOTAL')])],['How much per month?',plan([metric('sum','t0.total')],[],{group:['month(t0.date)']})]]
  for(const [question,p] of right){
    const r=await conversation(false).ask(question,p)
    assert.ok(r.data,question+' '+r.content)
    assert.equal(r.queries.length,1,question)
  }
  for(const [question,p] of [['How much is not paid yet?',plan([total],[notPaid])],['How much is not paid yet?',plan([total],[['paid','!=','yes']])],['How much is paid, and how much is open?',plan([total],[],{group:['paid']})],
    ['How much did we pay to Blue Water?',plan([total],[['supplier','=','Blue Water'],['paid','=','yes']])],
    // The table could hold what came in as well.
    ['What is the most expensive invoice?',plan([],[],{sort:'total',descending:true,limit:1})],
    ['How much did we spend in March 2026?',plan([total],[['date','>=','2026-03-01'],['date','<','2026-04-01']])]]){
    const r=await conversation(false).ask(question,p)
    assert.ok(r.data,question+' '+r.content)
    assert.ok(r.queries.length<=4,question)
  }
})

test('two questions in one, and the two ends of a list, need a plan for both',async()=>{
  // One filter for each: North Power in March and Blue Water in January would be counted too, or only the first question answered.
  const question='How much did we spend at North Power in January and at Blue Water in March?',january=[['date','>=','2026-01-01'],['date','<=','2026-01-31']]
  for(const half of [plan([total],[['supplier','=','North Power'],...january]),plan([total],[['date','>=','2026-01-01'],['date','<=','2026-03-31']])]){
    const r=await conversation(false).ask(question,half,half)
    assert.equal(r.asked,2)
    assert.deepEqual(numbers(r.content),[],r.content)
    assert.match(r.content,/did not understand.*North Power.*Blue Water.*did not give a number/)
  }
  const ends='Which supplier has the highest total and which has the lowest?',list={group:['supplier'],sort:'sum(total)',descending:true},first=await conversation(false).ask(ends,plan([total],[],{...list,limit:1}),plan([total],[],list))
  assert.equal(first.asked,2)
  assert.ok(first.all.includes(sum(from('North Power')))&&first.all.includes(sum(from('Blue Water'))),first.all)
  assert.equal((await conversation(false).ask(ends,plan([total],[],list))).asked,1)
  // "חוץ מ… ו…" leaves out both names.
  const others='כמה הוצאנו חוץ מ-North Power ומ-Blue Water?',without=plan([totalHe],[['ספק','!=','North Power'],['ספק','!=','Blue Water']])
  const r=await conversation(true).ask(others,plan([totalHe],[['ספק','!=','North Power'],['ספק','=','Blue Water']]),without)
  assert.equal(r.asked,2)
  assert.ok(r.all.includes(sum(from('City Tax'))),r.all)
  assert.equal((await conversation(true).ask(others,without)).asked,1)
})
test('the next question keeps the condition of the one before when it says so',async()=>{
  const {ask}=conversation(false),water=both(open,from('Blue Water'))
  assert.ok((await ask('Which invoices are not paid?',plan([total],[notPaid]))).all.includes(sum(open)))
  const lost=await ask('And how much of that is from Blue Water?',plan([total],[['supplier','=','Blue Water']]),plan([total],[['supplier','=','Blue Water'],notPaid]))
  assert.equal(lost.asked,2)
  assert.ok(lost.all.includes(sum(water))&&!lost.all.includes(sum(from('Blue Water'))),lost.all)
  // Without "of that" both are meant by people: the rows of before, or all of them.
  for(const filters of [[notPaid],[]]){
    const next=conversation(false)
    await next.ask('Which invoices are not paid?',plan([total],[notPaid]))
    assert.ok((await next.ask('How much per supplier?',plan([total],filters,{group:['supplier']}))).data)
  }
})

test('names that are small words, and the money that went out, are conditions here too',async()=>{
  // date, supplier, invoice, net, vat, total, paid: a bank statement with names that are also words
  const rows=[['2026-01-05','US','B-1',90000,0,90000,'yes'],['2026-01-09','IT','B-2',-50000,0,-50000,'yes'],['2026-02-11','IT','B-3',-1200,0,-1200,'yes'],['2026-02-20','Will','B-4',30000,0,30000,'yes']]
  const asks=async(question,...plans)=>conversation(false,{rows}).ask(question,...plans),out=['total','<','0']
  for(const [question,right,sum] of [['How much came from the US?',plan([total],[['supplier','=','US']]),'900.00'],['How much is it for IT?',plan([total],[['supplier','=','IT']]),'-512.00'],['How much did we spend?',plan([total],[out]),'-512.00'],
    ['What was the biggest expense?',plan([metric('min','total')],[out]),'-500.00']]){
    const lost=await asks(question,plan([metric(question.includes('biggest')?'max':'sum','total')]),right)
    assert.equal(lost.asked,2,question)
    assert.ok(lost.all.includes(sum),question+' '+lost.all)
    // The right plan is taken at once.
    const once=await asks(question,right)
    assert.equal(once.asked,1,question)
    assert.ok(once.all.includes(sum),question+' '+once.all)
  }
  assert.ok((await asks('How much is everything together?',plan([total]))).all.includes('688.00'))
  // The table writes the name in another way, or does not know it.
  for(const [name,question,word] of [['USA','How much did we sell in the US?','US'],['United States','How much came from US customers?','US'],['Information technology','How much did IT cost us?','IT'],['Alpha','How much did we sell in the US?','US']]){
    const known=name!=='Alpha',lands=[['2026-01-05',name,'C-1',50000,0,50000,'yes'],['2026-01-09','Germany','C-2',30000,0,30000,'yes'],['2026-02-11',name,'C-3',25000,0,25000,'yes']],says=(...plans)=>conversation(false,{rows:lands}).ask(question,...plans)
    const lost=await says(plan([total]),plan([total])),right=await says(plan([total],[['supplier','=',name]]))
    assert.equal(lost.data,undefined,question)
    assert.ok(lost.content.includes('“'+word+'”'),lost.content)
    if(known)assert.ok(right.asked===1&&right.all.includes('750.00'),question+' '+right.all)
  }
})
test('an everyday word that is a name chooses rows here too',async()=>{
  const row=(who,total,i)=>['2026-01-0'+(i+1),who,'B-'+i,total,0,total,'yes']
  for(const [name,question] of [['Will Smith','How much did Will buy in total?'],['Max Weber','How much came from Max?'],['שלי כהן','כמה קנתה שלי?'],['לי כהן','כמה קנתה לי?']]){
    const rows=[row(name,50000,0),row('Beta',30000,1),row(name,25000,2)],right=plan([total],[['supplier','=',name]]),all=plan([total]),asks=(...plans)=>conversation(false,{rows}).ask(question,...plans)
    const once=await asks(right),twice=await asks(all,all)
    assert.equal(once.asked,1,question);assert.ok(once.all.includes('750.00'),question)
    assert.equal(twice.data,undefined,question)
  }
})
test('a minus is a cost or a credit note here too, as the rows say',async()=>{
  const row=(who,total,i)=>['2026-01-0'+(i+1),who,'B-'+i,total,0,total,'yes'],out=['total','<','0']
  for(const [names,question,right,wrong,sum] of [
    // One cost of 700 among six rows, and two suppliers with a credit note.
    [[['Alpha',100000],['Beta',50000],['Landlord',-70000],['Gamma',30000]],'How much did we spend?',plan([total],[out]),plan([total]),'-700.00'],
    [[['Alpha',10000],['Beta',25000],['Beta',-5000],['Gamma',30000],['Alpha',-2000]],'How much did we spend?',plan([total]),plan([total],[out]),'580.00'],
    [[['Alpha',10000],['Beta',25000],['Gamma',30000],['Beta',20000],['Delta',-4000]],'How much did we spend?',plan([total]),plan([total],[out]),'810.00']]){
    const asks=async(...plans)=>conversation(false,{rows:names.map(([who,n],i)=>row(who,n,i))}).ask(question,...plans)
    const once=await asks(right),again=await asks(wrong,right)
    assert.deepEqual([once.asked,again.asked],[1,2],question+' '+sum)
    for(const x of [once,again])assert.ok(x.all.includes(sum),x.all)
  }
  // One of six, and no word says whether it is a cost or a correction: no number, whatever the plan counts.
  const names=heads.en.with(1,'description'),rows=[['Alpha',1000],['Beta',500],['Gamma',300],['Alpha',200],['Beta',100],['Rent',-700]].map(([who,n],i)=>row(who,n*100,i)),called=file=>conversation(false,{rows,names,file})
  for(const p of [plan([total]),plan([total],[out])]){
    const r=await called('2026.csv').ask('How much did we spend?',p,p)
    assert.equal(r.data,undefined)
    assert.match(r.content,/“spend”/)
  }
  assert.ok((await called('2026.csv').ask('What is the sum of the amounts below zero?',plan([total],[out]))).all.includes('-700.00'))
  assert.ok((await called('cash book.csv').ask('How much did we spend?',plan([total],[out]))).all.includes('-700.00'))
})
test('a plan may leave out what came back, and one that adds it up is asked again',async()=>{
  const row=(kind,total,i)=>['2026-01-0'+(i+1),kind,'B-'+i,total,0,total,'yes'],names=heads.en.with(1,'type'),question='How much did we sell?'
  const asks=(kinds,...plans)=>conversation(false,{rows:kinds.map(([kind,n],i)=>row(kind,n*100,i)),names}).ask(question,...plans)
  for(const [good,bad] of [['Sale','Return'],['Invoice','Credit note'],['Completed','Cancelled'],['חשבונית','זיכוי']]){
    const kinds=[[good,240],[bad,90],[good,45]],all=plan([total])
    for(const filter of [['type','=',good],['type','!=',bad]]){
      const once=await asks(kinds,plan([total],[filter])),again=await asks(kinds,all,plan([total],[filter]))
      assert.deepEqual([once.asked,again.asked],[1,2],bad)
      for(const x of [once,again])assert.ok(x.all.includes('285.00'),x.all)
    }
    const never=await asks(kinds,all,all)
    assert.equal(never.data,undefined);assert.match(never.content,/“sell”/)
  }
  const how='How many did we sell?',count=metric('count','*'),sold=[['Sale',240],['Return',90],['Sale',45]],counted=await conversation(false,{rows:sold.map(([kind,n],i)=>row(kind,n*100,i)),names}).ask(how,plan([count]),plan([count],[['type','!=','Return']]))
  assert.equal(counted.asked,2);assert.equal(counted.data.rows[0].at(-1),'2')
  // Orders that are still on their way: both ways to leave out the cancelled ones are fine, an empty cell is never lost by a hint, and "= Pending" is a condition that nobody asked for.
  const orders=[['Completed',240],['Cancelled',90],['Pending',45]]
  for(const [filter,sum] of [[['type','=','Completed'],'240.00'],[['type','!=','Cancelled'],'285.00']])assert.ok((await asks(orders,plan([total],[filter]))).all.includes(sum),sum)
  const pending=plan([total],[['type','=','Pending']]);assert.equal((await asks(orders,pending,pending)).data,undefined)
  const gap=await asks([['Sale',240],['Return',90],[null,45]],plan([total]));assert.equal(gap.asked,1);assert.ok(gap.all.includes('375.00'))
  // With a minus the sum of all rows is right.
  assert.ok((await asks([['Invoice',240],['Credit note',-90],['Invoice',45],['Invoice',60],['Invoice',30]],plan([total]))).all.includes('285.00'))
})
test('"without" loses no row with an empty cell',async()=>{
  const row=(who,n,i)=>['2026-01-0'+(i+1),who,'B-'+i,n,0,n,'yes'],without=plan([total],[['supplier','!=','Beta']])
  const asks=(last,...plans)=>conversation(false,{rows:[['Beta',24000],['Alpha',9000],[last,4500],['Alpha',6000]].map(([who,n],i)=>row(who,n,i))}).ask('How much did we spend without Beta?',...plans)
  const lost=await asks(null,without,without)
  assert.equal(lost.data,undefined,lost.all);assert.match(lost.content,/did not understand “(?:without )?Beta”/)
  const full=await asks('Gamma',without);assert.equal(full.asked,1);assert.ok(full.all.includes('195.00'))
  // Only "Cancelled" is written down, and the plan that takes the empty cells is right.
  const orders=['Cancelled',null,null].map((s,i)=>['2026-01-0'+(i+1),'Tom',s,[24000,9000,4500][i],0,[24000,9000,4500][i],'yes']),right=await conversation(false,{rows:orders,names:['date','customer','status','net','vat','total','paid']}).ask('How much is it without the cancelled orders?',plan([total],[['status','is_null','']]))
  assert.equal(right.asked,1,right.all);assert.ok(right.all.includes('135.00'))
})
test('an everyday word in a longer name is asked about, and never forgotten',async()=>{
  // date, supplier, invoice, net, vat, total, paid
  const rows=[['2026-01-05','Alpha','Bank fee',1200,0,1200,'yes'],['2026-01-09','Beta','Office rent',50000,0,50000,'yes'],['2026-02-11','Beta','Bank fee',1300,0,1300,'yes'],['2026-02-12','Alpha','Paper',900,0,900,'yes'],['2026-02-13','Alpha','Paper',800,0,800,'yes']]
  const {all}=await conversation(false,{rows}).ask('How much did the bank cost?',plan([total]),plan([total]))
  assert.doesNotMatch(all,/542\.00/,all);assert.match(all,/“bank”/)
  assert.match((await conversation(false,{rows}).ask('How much are the bank fees?',plan([total],[['invoice','=','Bank fee']]))).all,/25\.00/)
})
test('a plan has to add up the column that the question is about',async()=>{
  // The columns 4 to 6 are the amounts of the stand-in.
  const at=(names,...rows)=>conversation(false,{names:['date','item','number',...names,'note'],rows:rows.map(([item,...n],i)=>['2026-01-0'+(i+1),item,'N-'+(i+1),...n.map(x=>Math.round(x*100)),''])}),sum=name=>plan([metric('sum',name)])
  const shop=()=>at(['price','rating','pages'],['Mug',12.5,4.5,3],['Lamp',49.9,4.1,2],['Rug',120,3.9,1])
  const right=await shop().ask('How much did I spend?',sum('price'));assert.equal(right.asked,1,right.all);assert.ok(right.all.includes('182.40'),right.all)
  const second=await shop().ask('How much did I spend?',sum('rating'),sum('price'));assert.equal(second.asked,2);assert.ok(second.all.includes('182.40')&&!second.all.includes('12.50'),second.all)
  const never=await shop().ask('How much did I spend?',sum('rating'),sum('rating'));assert.equal(never.data,undefined,never.all);assert.doesNotMatch(never.all,/12\.50/)
  // "Rooms" and "Power" are things or costs, and only their numbers say it. Both have the same type in a CSV file.
  const flats=()=>at(['rent','rooms'],['Oak Street',1200.5,3],['Hill Road',1850.25,4],['Mill Lane',990,2]),bills=()=>at(['rent','power'],['January',1200.5,80.35],['February',1200.5,95.1],['March',1250,71.45])
  const rooms=await flats().ask('What is the total?',sum('rooms'),sum('rent'));assert.equal(rooms.asked,2,rooms.all);assert.match(rooms.all,/4,?040\.75/)
  for(const [name,total] of [['rent',/3,?651/],['power',/246\.9/]]){const open=await bills().ask('What is the total?',sum(name));assert.equal(open.asked,1,open.all);assert.match(open.all,total);assert.ok(open.content.includes(name)||open.all.includes(name),open.all)}
  // A price can be for one night, and then its sum is no total.
  for(const name of ['price','rating']){
    const trip=await at(['price','nights','rating'],['Astoria',120,3,4.5],['Bristol',95.5,2,4.1]).ask('What is the total?',sum(name),sum(name))
    assert.equal(trip.data,undefined,trip.all);assert.doesNotMatch(trip.all,/215\.50|8\.60/)
  }
})
test('income and expenses: a plan for "spend" adds up the expenses',async()=>{
  const at=()=>conversation(false,{names:['date','month','number','income','expenses','savings','note'],rows:[['January',5000,3200.5,800],['February',5100,2900,900],['March',4800,3500,300]].map(([m,...n],i)=>['2026-0'+(i+1)+'-01',m,'N-'+(i+1),...n.map(x=>Math.round(x*100)),''])}),sum=name=>plan([metric('sum',name)])
  const spent=await at().ask('How much did we spend?',sum('expenses'));assert.equal(spent.asked,1,spent.all);assert.ok(spent.all.includes('9600.50')||spent.all.includes('9,600.50'),spent.all)
  const again=await at().ask('How much did we spend?',sum('income'),sum('expenses'));assert.equal(again.asked,2,again.all);assert.doesNotMatch(again.all,/14,?900/)
  const never=await at().ask('How much did we spend?',sum('income'),sum('income'));assert.equal(never.data,undefined,never.all);assert.doesNotMatch(never.all,/14,?900/)
  // "The total" can be both, and the answer names its column.
  const open=await at().ask('What is the total?',sum('income'));assert.ok(open.data&&open.content.includes('income'),open.all)
  const earned=await at().ask('How much did we earn?',sum('income'));assert.equal(earned.asked,1,earned.all);assert.match(earned.all,/14,?900/)
})
test('a plan for "spend" never adds up the income, and may add up the other amounts',async()=>{
  const at=()=>conversation(false,{names:['date','month','number','income','rent','food','note'],rows:[['January',5000,1200,450.5],['February',5100,1200,380.2],['March',4800,1250,410]].map(([m,...n],i)=>['2026-0'+(i+1)+'-01',m,'N-'+(i+1),...n.map(x=>Math.round(x*100)),''])}),sums=(...names)=>plan(names.map(name=>metric('sum',name)))
  const never=await at().ask('How much did we spend?',sums('income'),sums('income'));assert.equal(never.asked,2,never.all);assert.equal(never.data,undefined,never.all);assert.doesNotMatch(never.all,/14,?900/)
  const second=await at().ask('How much did we spend?',sums('income'),sums('rent','food'));assert.equal(second.asked,2,second.all);assert.ok(/3,?650/.test(second.all)&&/1,?240\.7/.test(second.all),second.all)
  const earned=await at().ask('How much did we earn?',sums('income'));assert.equal(earned.asked,1,earned.all);assert.match(earned.all,/14,?900/)
})
test('a question that is not about figures stays as it was',async()=>{
  for(const question of ['Show me the table','Compare the suppliers with each other','Is there anything that I should look at?'])
    assert.ok((await conversation(false).ask(question,plan([total],[],{group:['supplier']}))).data,question)
})

test('large tables are not searched for names, and a small query that fails does not cost the answer',async()=>{
  const r=await conversation(false,{total:2_000_000}).ask('How much per supplier for the big customers?',plan([total],[],{group:['supplier']}))
  assert.equal(r.queries.length,1)
  const amazon=plan([total]),big=await conversation(false,{total:2_000_000}).ask('How much did we spend at Amazon?',amazon,amazon)
  assert.equal(big.data,undefined)
  assert.match(big.content,/Amazon/)
  for(const fails of ['data_memory',Error('data_memory'),'data_busy'])assert.ok((await conversation(false,{fails}).ask('How much is not paid yet?',plan([total],[notPaid]))).data)
})
test('the small queries follow each other, because the app takes one at a time',async()=>{
  const at=(names,...rows)=>conversation(false,{names:['date','month','number',...names,'note'],rows:rows.map(([month,...n],i)=>['2026-0'+(i+1)+'-01',month,'N-'+(i+1),...n.map(x=>Math.round(x*100)),''])})
  // "Power" can be a thing or a cost, so all three columns are asked for their numbers, in one query.
  const house=await at(['rent','power','water'],['January',1200,80.35,31],['February',1200,95.1,28.5],['March',1200,71.45,30]).ask('How much was the rent in total?',plan([metric('sum','rent')]))
  assert.match(house.all,/3,?600/);assert.equal(house.asked,1,house.all);assert.equal(house.queries.length,2);assert.equal(house.queries[1].metrics.length,9)
  // A bank statement: what is below zero and what is above it are two queries.
  const bank=await at(['amount','fee','rate'],['Salary',5000,0,1],['Rent',-1200,0,1],['Food',-450.5,0,1]).ask('How much did we spend?',plan([metric('sum','amount')],[['amount','<','0']]))
  assert.ok(bank.data,bank.all);assert.match(bank.all,/1,?650\.5/);assert.ok(bank.queries.length>3)
})
