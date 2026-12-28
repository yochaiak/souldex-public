// Questions about a table from the paperclip: the program calculates, and what a model writes about the table is compared with it.
// The right answers are calculated here a second time, in whole cents and without the code under test.
import assert from 'node:assert/strict'
import {before,after,test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

let app
before(async()=>{
  const chat=name=>fileURLToPath(new URL('../src/chat/'+name+'.ts',import.meta.url))
  const bundle=await rolldown({input:'tables',platform:'node',logLevel:'silent',plugins:[{name:'stand-ins',
    resolveId:id=>id==='tables'?'\0app':id==='@tauri-apps/api/core'?'\0ipc':undefined,
    load:id=>id==='\0app'?'export * from '+JSON.stringify(chat('agent')):
      id==='\0ipc'?'export class Channel{}; export const invoke=(...a)=>globalThis.tableTest(...a)':undefined}]})
  const {output}=await bundle.generate({format:'es'});await bundle.close()
  app=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))
})
after(()=>{delete globalThis.tableTest})

const uid=()=>crypto.randomUUID().replaceAll('-','')
/** One conversation. model: what a local model answers, by purpose. Without it the test fails as soon as a model is asked. */
function conversation(model){
  const c={id:uid(),model:'test-model',policy:'auto',title:'',versions:[],messages:[],updated:1},asked=[],shown=[]
  globalThis.tableTest=async(name,{message:m,events})=>{
    if(name==='studio'){
      if(m.op==='capabilities')return {version:'1',tools:{data:true,soul:true,chat:true,writing:true,documents:true}}
      if(m.op==='permissions')return {mode:'auto',isolated:true}
      if(m.op==='write_document')return {name:'document.'+m.format,bytes:9,hash:'a'.repeat(64)}
      if(m.op==='verify_document')return {matches:true}
      if(m.op==='document_similarity')return null
    }
    if(name==='infer'&&m.op==='models')return {models:[c.model]}
    if(name==='infer'&&m.op==='stop')return {ok:true}
    if(name==='infer'&&m.op==='generate'){
      const text=model?.(m)
      assert.ok(text!==undefined,'a model was asked: '+m.purpose+' '+m.messages.at(-1).content.slice(-200))
      asked.push(m)
      if(m.purpose==='chat')events?.onmessage?.(text)
      return {type:'done',text,inputTokens:1,outputTokens:1,truncated:false}
    }
    throw Error('unexpected '+name+' '+m.op)
  }
  async function ask(content,...attachments){
    const answer={role:'assistant',state:'done',id:uid(),model:c.model}
    c.messages.push({role:'user',content,attachments,id:uid(),mode:'auto',localOnly:true})
    const r=await app.execute(c,/[א-ת]/u.test(content)?'he':'en',{installed:[c.model],signal:new AbortController().signal,phase(){},delta:s=>shown.push(s),
      evidence:d=>Object.assign(answer,d),checkpoint:async()=>{},savePlan:async()=>{},activity(){},usage(){},onCall(){},diagnostic(){},reject(){},rejected(){}})
    c.messages.push(Object.assign(answer,{content:r.content,...(r.writing?{writing:r.writing}:{})}))
    if(r.writing)c.writingId=r.writing.id
    return {...r,all:[r.content,r.check,r.writing?.title,r.writing?.body].filter(Boolean).join('\n')}
  }
  return {ask,asked,shown}
}

// The same purchases in five tables: day, supplier, number, net in cents, paid.
const names=[['North Power','כוח הצפון'],['Blue Water','מים כחולים'],['City Tax','ארנונה'],['Clean & Co','ניקיון ובניו']]
const bought=[['2026-01-05',0,'A-1',52000,1],['2026-01-12',1,'A-2',21050,0],['2026-02-03',0,'A-3',48000,1],['2026-02-17',2,'A-4',99400,1],['2026-03-02',1,'A-5',18990,1],['2026-03-09',0,'A-6',53075,0],
  ['2026-03-30',2,'A-7',99400,0],['2026-04-14',1,'A-8',22000,1],['2026-05-21',3,'A-9',171000,1],['2026-06-11',3,'A-10',171000,1],['2026-06-12',0,'A-3',48000,1]]
  .map(([day,who,id,net,paid])=>{const vat=who===2?0:Math.round(net*.18);return {day,who,id,net,vat,total:net+vat,paid:!!paid}})
bought[7].total+=1000 // this row does not add up
const sum=(rows,key='total')=>rows.reduce((n,r)=>n+r[key],0)
const cents=n=>{const s=String(Math.abs(n)).padStart(3,'0');return [n<0?'-':'',s.slice(0,-2),s.slice(-2)]}
const point=n=>{const [m,a,b]=cents(n);return m+a+'.'+b},grouped=n=>{const [m,a,b]=cents(n);return m+a.replace(/\B(?=(?:\d{3})+$)/g,',')+'.'+b}
const comma=n=>grouped(n).replace(/[.,]/g,c=>c==='.'?',':'.')
const day={iso:d=>d,point:d=>d.split('-').reverse().join('.'),us:d=>{const [y,m,x]=d.split('-');return m+'/'+x+'/'+y},slash:d=>d.split('-').reverse().join('/')}
const quoted=s=>/[",]/.test(s)?'"'+s.replaceAll('"','""')+'"':s
const csv=(head,rows,by=',')=>[head,...rows].map(r=>r.map(x=>by===','?quoted(String(x)):x).join(by)).join('\n')+'\n'
const sheet=(name,head,rows)=>name+'\n'+[head,...rows].map((r,i)=>r.map((x,j)=>x===''?'':String.fromCharCode(65+j)+(i+1)+': '+x).filter(Boolean).join('\t')).join('\n')
// A ledger with credit notes and an empty cell. The empty one has no amount and counts nowhere.
const ledger=[...bought.map(r=>({...r})),{day:'2026-04-20',who:1,id:'A-11',total:-5025,paid:true},{day:'2026-05-02',who:3,id:'A-12',total:-12000,paid:true},{day:'2026-05-03',who:0,id:'A-13',total:undefined,paid:false}]

const tables={
  'comma separated':he=>({show:grouped,rows:bought,file:{name:he?'חשבוניות.csv':'invoices.csv',text:csv(he?['תאריך','ספק','מספר חשבונית','סכום לפני מע״מ','מע״מ','סך הכול','שולם']:['date','supplier','invoice','net','vat','total','paid'],
    bought.map(r=>[r.day,names[r.who][he],r.id,point(r.net),point(r.vat),point(r.total),r.paid?['yes','כן'][he]:['no','לא'][he]]))}}),
  'decimal comma':he=>({show:comma,rows:bought,file:{name:he?'הוצאות.csv':'expenses.csv',text:'\ufeff'+csv(he?['תאריך','ספק','חשבונית','נטו','מע״מ','סה״כ','סטטוס']:['Date','Supplier','Invoice','Net','VAT','Total','Status'],
    bought.map(r=>[day.point(r.day),names[r.who][he],r.id,comma(r.net),comma(r.vat),comma(r.total),r.paid?['paid','שולם'][he]:['open','פתוח'][he]]),';').replaceAll('\n','\r\n')}}),
  'currency signs':he=>({show:n=>(he?'₪':'$')+grouped(n),rows:bought,file:{name:he?'קניות.csv':'purchases.csv',text:csv(he?['תאריך','ספק','חשבונית','סכום','סטטוס']:['Date','Supplier','Invoice','Amount','Status'],
    bought.map(r=>[(he?day.slash:day.us)(r.day),names[r.who][he],r.id,(he?'₪':'$')+grouped(r.total),r.paid?['Paid','שולם'][he]:['Unpaid','לא שולם'][he]]))}}),
  'negative and empty':he=>({show:grouped,rows:ledger,file:{name:he?'כרטסת.csv':'ledger.csv',text:csv(he?['תאריך','ספק','מסמך','סכום','שולם']:['Date','Supplier','Document','Amount','Paid'],
    ledger.map(r=>[r.day,names[r.who][he],r.id,r.total===undefined?'':point(r.total),r.paid?['yes','כן'][he]:['no','לא'][he]]))}}),
  'Excel':he=>({show:grouped,rows:bought,file:{name:he?'חשבוניות.xlsx':'invoices.xlsx',format:'xlsx',text:sheet(he?'גיליון':'Invoices',he?['תאריך','ספק','חשבונית','נטו','מע״מ','סה״כ','שולם']:['Date','Supplier','Invoice','Net','VAT','Total','Paid'],
    // A formula leaves the tail of binary arithmetic: 613.6 is stored as 613.5999999999999.
    bought.map(r=>[r.day,names[r.who][he],r.id,r.net/100,r.vat/100,r.id==='A-1'?'613.5999999999999':r.total/100,r.paid?'TRUE':'FALSE']))}})
}
const usual=[
  ['the sum of everything','How much is everything together?','כמה זה הכול ביחד?',({rows,show})=>[show(sum(rows))]],
  ['the sum per supplier','How much per supplier?','כמה לכל ספק?',({rows,show,he})=>names.map((n,i)=>new RegExp(n[he]+' \\| '+escaped(show(sum(rows.filter(r=>r.who===i))))))],
  ['what is not paid','Which invoices are not paid yet, and how much is that together?','אילו חשבוניות עוד לא שולמו, וכמה זה ביחד?',({all,rows,show})=>{const open=rows.filter(r=>!r.paid);return [String(all.filter(r=>!r.paid).length),show(sum(open)),...open.map(r=>r.id)]},({rows,show})=>[show(sum(rows))]],
  ['what is paid','How much is already paid?','כמה כבר שולם?',({rows,show})=>[show(sum(rows.filter(r=>r.paid)))],({rows,show})=>[show(sum(rows))]],
  ['how many of one supplier','How many invoices are from Blue Water?','כמה חשבוניות יש ממים כחולים?',({all})=>['**'+all.filter(r=>r.who===1).length+'**']],
  ['the average','What is the average invoice?','מה הסכום הממוצע של חשבונית?',({rows,show})=>[show(Math.round(sum(rows)/rows.length))]],
  ['the largest','What is the most expensive invoice?','מה החשבונית הכי יקרה?',({rows,show})=>[show(Math.max(...rows.map(r=>r.total))),'A-9','A-10']],
  ['the smallest','What is the lowest amount?','מה הסכום הכי נמוך?',({rows,show})=>[show(Math.min(...rows.map(r=>r.total)))]],
  ['above an amount','Which invoices are over 1,000?','אילו חשבוניות הן מעל 1,000?',({rows})=>rows.filter(r=>r.total>100000).map(r=>r.id),({rows})=>['A-1 ','A-5']],
  ['one month','How much did we spend in March?','כמה הוצאנו במרץ?',({rows,show})=>[show(sum(rows.filter(r=>r.day.slice(5,7)==='03')))],({rows,show})=>[show(sum(rows))]],
  ['what is wrong','Is anything wrong in this table?','יש משהו לא בסדר בטבלה הזאת?',({parts,he})=>['A-3',['twice','פעמיים'][he],...(parts?['A-8']:[])],()=>['✅']],
  ['not paid per supplier','How much is not paid yet per supplier?','כמה עוד לא שולם לכל ספק?',({rows,show,he})=>[0,1,2].map(i=>new RegExp(names[i][he]+' \\| '+escaped(show(sum(rows.filter(r=>r.who===i&&!r.paid))))))]
]
const escaped=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
const has=(text,want)=>want instanceof RegExp?want.test(text):text.includes(want)

for(const [kind,table] of Object.entries(tables))for(const he of [0,1])test(`twelve usual questions, ${kind}, ${he?'Hebrew':'English'}: right, and no model is asked`,async()=>{
  const {show,rows:all,file}=table(he),facts={all,rows:all.filter(r=>r.total!==undefined),show,he,parts:!['currency signs','negative and empty'].includes(kind)}
  for(const [what,english,hebrew,want,not] of usual){
    const {content}=await conversation().ask(he?hebrew:english,file)
    for(const x of want(facts))assert.ok(has(content,x),`${what}: ${x} is missing in\n${content}`)
    for(const x of not?.(facts)??[])assert.ok(!has(content,x),`${what}: ${x} is wrong in\n${content}`)
  }
})

const invoices=tables['comma separated'](0).file,open=bought.filter(r=>!r.paid)
const says=async(question,...lines)=>(await conversation().ask(question,{name:'table.csv',text:lines.join('\n')+'\n'})).content
test('an answer says which rows were counted, and what is strange about them',async()=>{
  const {content}=await conversation().ask('How much is not paid yet?',invoices)
  assert.match(content,/where “paid” is “no”/)
  assert.match(content,/3 of (?:the )?11 rows/)
  assert.match((await conversation().ask('How much did we pay to North Power?',invoices)).content,/A-3” is in the table twice/)
})
test('without the whole table there is no number',async()=>{
  const {file}=tables.Excel(0)
  // Rows 5 and 6 of the sheet are hidden, a second table begins further down, a row has more cells than the header.
  const hidden={...file,text:file.text.split('\n').filter((_,i)=>i!==5&&i!==6).join('\n')}
  const second={...file,text:file.text+'\nA20: Supplier\tB20: Budget\nA21: North Power\tB21: 9000'}
  const wider={...invoices,text:invoices.text+'2026-07-01,North Power,A-20,1,2,3,yes,4\n'}
  for(const cut of [hidden,second,wider]){
    const {content}=await conversation().ask('How much is everything together?',cut)
    assert.doesNotMatch(content,/\*\*[\d,.]+\*\*/)
    assert.match(content,/did not calculate/)
    assert.match(content,/Analyze data/)
  }
})
test('a row without an amount is named beside the sum',async()=>{
  const {content}=await conversation().ask('How much is everything together?',{...invoices,text:invoices.text+'2026-07-01,North Power,A-20'})
  assert.ok(content.includes('**'+grouped(sum(bought))+'**'),content)
  assert.match(content,/no “total”[^\n]*A-20|A-20[^\n]*no “total”/)
})
test('a word that nobody understands gives no number, but its name',async()=>{
  for(const [question,word] of [['How much did we pay to Amazon?','amazon'],['How much is from Blue Water in Haifa?','haifa'],['כמה שילמנו לאמזון?','אמזון']]){
    const {content}=await conversation().ask(question,question.startsWith('כ')?tables['comma separated'](1).file:invoices)
    assert.match(content.toLowerCase(),new RegExp(word),question)
    assert.doesNotMatch(content,/\*\*[\d,.]+\*\*/,question)
  }
})
test('words about the form of the answer do not get in the way',async()=>{
  for(const [he,questions] of [[0,['Total per supplier, sorted from high to low','I need the total per supplier for my accountant','Total per supplier without decimals','Break the costs down per supplier','Compare the suppliers by total']],
    [1,['סיכום מסודר לפי ספק','סיכום לפי ספק לישיבה','ניתוח ההוצאות לפי ספק','סיכום לפי ספק מהגבוה לנמוך','דירוג הספקים לפי סכום']]])for(const question of questions){
    const {content}=await conversation().ask(question,tables['comma separated'](he).file)
    names.forEach((n,i)=>assert.ok(content.includes(`| ${n[he]} | ${grouped(sum(bought.filter(r=>r.who===i)))} |`),question+'\n'+content))
  }
})
test('a request for a chart gets the right figures, and no drawing with made up ones',async()=>{
  for(const [he,question] of [[0,'Draw a bar graph of the totals per supplier'],[0,'Draw a pie of the expenses'],[1,'צייר גרף של ההוצאות לפי ספק']])for(const later of [false,true]){
    const {ask}=conversation(),{file}=tables['comma separated'](he)
    if(later)await ask(he?'כמה זה הכול ביחד?':'How much is everything together?',file)
    const {content,illustration}=await ask(question,...later?[]:[file])
    names.forEach((n,i)=>assert.ok(content.includes(`| ${n[he]} | ${grouped(sum(bought.filter(r=>r.who===i)))} |`),question+'\n'+content))
    assert.match(content,he?/אי אפשר לצייר כאן תרשים/:/cannot draw a chart/)
    assert.equal(illustration,undefined)
  }
})
test('a second question keeps or drops the condition as a person means it',async()=>{
  const {ask}=conversation(),water=r=>r.who===1
  assert.ok((await ask('Which invoices are not paid yet?',invoices)).content.includes(grouped(sum(open))))
  assert.ok((await ask('And how much of that is from Blue Water?')).content.includes('**'+grouped(sum(open.filter(water)))+'**'))
  assert.ok((await ask('How much is everything together?')).content.includes('**'+grouped(sum(bought))+'**'))
})
test('"and on" is one word in Hebrew, and no unknown one',async()=>{
  const he=tables['comma separated'](1).file,of=(...who)=>'**'+grouped(sum(bought.filter(r=>who.includes(r.who))))+'**'
  for(const question of ['כמה הוצאנו על מים כחולים ועל ארנונה?','כמה הוצאנו על מים כחולים וגם על ארנונה?'])assert.ok((await conversation().ask(question,he)).content.includes(of(1,2)),question)
  const {ask}=conversation()
  assert.ok((await ask('כמה הוצאנו על מים כחולים?',he)).content.includes(of(1)))
  for(const [question,who] of [['ועל כוח הצפון?',0],['ועם ארנונה?',2],['ושל מים כחולים?',1],['וגם על ניקיון ובניו?',3]]){const {content}=await ask(question);assert.ok(content.includes(of(who)),question+'\n'+content)}
})
test('a condition in front of the question, or taken from the one before it in the same message, is not lost',async()=>{
  const water=r=>r.who===1,month=m=>r=>r.day.slice(5,7)===m,bold=rows=>'**'+grouped(sum(rows))+'**'
  for(const [he,question,...sums] of [
    [0,'For Blue Water, how much is open?',open.filter(water)],[0,'Blue Water. How much is not paid yet?',open.filter(water)],[1,'מים כחולים. כמה עוד לא שולם?',open.filter(water)],
    [0,'In March, how much did we spend, and how much in April?',bought.filter(month('03')),bought.filter(month('04'))],
    [0,'How much is not paid in March, and how much in January?',open.filter(month('03')),open.filter(month('01'))],[1,'כמה לא שולם במרץ, וכמה בינואר?',open.filter(month('03')),open.filter(month('01'))],
    [0,'How much did we pay North Power and how much Blue Water?',bought.filter(r=>r.paid&&r.who===0),bought.filter(r=>r.paid&&water(r))],
    // Two questions or one? Both answers.
    [0,'How much is not paid, and how much from Blue Water?',open,open.filter(water),bought.filter(water)]]){
    const {content}=await conversation().ask(question,tables['comma separated'](he).file)
    assert.deepEqual([...content.matchAll(/\*\*[\d,.]+\*\*/g)].map(m=>m[0]),sums.map(bold),question+'\n'+content)
  }
  // "to each" is per supplier, and without a word for whom it is not understood.
  const each=(await conversation().ask('List the suppliers and how much we paid to each',invoices)).content
  names.forEach(([n],i)=>assert.ok(each.includes(`| ${n} | ${grouped(sum(bought.filter(r=>r.who===i&&r.paid)))} |`),each))
  for(const question of ['How much did each cost?','What does Blue Water still get?','Who paid everything?'])assert.doesNotMatch((await conversation().ask(question,invoices)).content,/\d\.\d\d/,question)
})
test('the month of May without a word before it, and what still has to be paid, are conditions too',async()=>{
  const file=tables['comma separated'](0).file,he=tables['comma separated'](1).file,all=grouped(sum(bought)),may=grouped(sum(bought.filter(r=>r.day.slice(5,7)==='05'))),due=grouped(sum(open)),blue=bought.filter(r=>r.who===1)
  const wants=[[file,may,'Total May','May total?','How much did we spend may?','May: how much?','What was the total of May?'],[file,due,'How much will we pay?','How much can I still pay?','How much should we pay?','How much may I still pay?'],
    [file,grouped(sum(blue.filter(r=>!r.paid))),'How much do we still pay Blue Water?'],[file,grouped(sum(blue)),'How much do we pay Blue Water?'],[file,grouped(sum(blue.filter(r=>r.paid))),'How much did we pay Blue Water?'],
    [he,due,'כמה עוד נשלם?','כמה יש לשלם?','כמה עוד אפשר לשלם?'],[he,grouped(sum(blue)),'כמה אנחנו משלמים למים כחולים?']]
  for(const [table,sum_,...questions] of wants)for(const q of questions){const {content}=await conversation().ask(q,table);assert.ok(content.includes('**'+sum_+'**'),q+'\n'+content)}
  // Here it is no month.
  for(const q of ['How much may that be together?','You may tell me the total.'])assert.ok((await conversation().ask(q,file)).content.includes(all),q)
})
test('the name of the file and polite words are no condition, and the highest total belongs to a supplier',async()=>{
  // The rows are from 2026, the name of the file says 2025.
  const named={...tables['comma separated'](0).file,name:'invoices 2025.csv'},he={...tables['comma separated'](1).file,name:'חשבוניות 2025.csv'},due='**'+grouped(sum(open))+'**',top=grouped(sum(bought.filter(r=>r.who===3)))
  for(const [file,want,...questions] of [
    [named,due,'How much is not paid in invoices 2025.csv?','I would appreciate it if you could tell me how much is not paid yet in the file "invoices 2025".','Please provide the sum of the invoices that are not marked as paid.'],
    [he,due,'אנא חשב כמה עוד לא שולם בקובץ חשבוניות 2025.csv','אשמח לדעת כמה עוד לא שולם','אודה לך אם תוכל לבדוק כמה עוד לא שולם'],
    [named,'**Clean & Co**: '+top,'Which supplier has the highest total invoice amount?','Who has the highest total?'],[he,'**ניקיון ובניו**: '+top,'למי יש את הסכום הכולל הכי גבוה?']])
    for(const q of questions){const {content}=await conversation().ask(q,file);assert.ok(content.includes(want),q+'\n'+content)}
  assert.match((await conversation().ask('What is the largest amount in invoices 2025.csv?',named)).content,/^The largest “total” is \*\*2,017\.80\*\*/)
  // One amount, several amounts, one invoice, and a condition that stays one.
  for(const [q,want] of [['What is the largest amount among all invoices?',/^The largest “total” is \*\*2,017\.80\*\*/],['What are the largest amounts of the invoices?',/^The 5 rows with the largest “total”/]])
    assert.match((await conversation().ask(q,named)).content,want,q)
  const he_=conversation();await he_.ask('אילו חשבוניות עוד לא שולמו?',he);assert.ok((await he_.ask('כמה כאלה יש?')).content.startsWith('**'+open.length+'**'))
  assert.match((await conversation().ask('Who sent the largest invoice?',named)).content,/^The largest “total” is/)
  assert.match((await conversation().ask('How much did we spend in 2025?',named)).content,/2025/)
})
test('the largest suppliers and those above a limit are sums per supplier, not single rows',async()=>{
  const per=i=>sum(bought.filter(r=>r.who===i)),order=names.map(([n],i)=>[n,per(i)]).sort((a,b)=>b[1]-a[1])
  for(const question of ['Top 2 suppliers','Which 2 suppliers cost the most?','The two largest suppliers'])
    assert.ok((await conversation().ask(question,invoices)).content.startsWith(`**${order[0][0]}**: ${grouped(order[0][1])} and **${order[1][0]}**: ${grouped(order[1][1])}`),question)
  const {content}=await conversation().ask('Which suppliers cost more than 2,000?',invoices),over=order.filter(([,n])=>n>200000)
  assert.ok(over.length>0&&over.length<4)
  assert.ok(content.startsWith('Where the sum of “total” is over 2,000: '+over.map(([n,x])=>`**${n}** (${grouped(x)})`).join(' and ')),content)
  // "Suppliers with invoices over 1,000" chooses rows, and "the first 3 rows" stand first in the file.
  assert.match((await conversation().ask('Which suppliers have invoices over 1,000?',invoices)).content,new RegExp(bought.filter(r=>r.total>100000).length+' of 11 rows, where “total” is over 1,000'))
  assert.match((await conversation().ask('Show me the first 3 rows',invoices)).content,new RegExp('^The first 3 of 11 rows[^]*'+escaped(grouped(sum(bought.slice(0,3))))+'[^]*A-1[^]*A-2[^]*A-3'))
})
test('a price is that of one piece, and a total that of all of them',async()=>{
  const shop=question=>says(question,'Order,Item,Quantity,Price,Total,City,Customer','1,Chair,2,40.50,81.00,Haifa,Dana','2,Desk,1,300.00,300.00,Eilat,Tom','3,Chair,10,40.50,405.00,Haifa,Noa','4,Lamp,3,12.00,36.00,Haifa,Dana')
  assert.match(await shop('What does a chair cost?'),/^“Price” is always \*\*40\.50\*\*\. .*2 of 4 rows/)
  assert.match(await shop('How much did the chairs cost?'),/\*\*486\.00\*\*/)
  assert.match(await shop('Which item is the most expensive?'),/^\*\*Desk\*\*: 300\.00/)
  assert.match(await shop('Which item brought in the most?'),/^\*\*Chair\*\*: 486\.00/)
  assert.doesNotMatch(await shop('Prices per item'),/352\.50|393\.00|81\.00/)
  assert.match(await shop('How many customers from Haifa?'),/^\*\*2\*\* different entries in “Customer”: Dana and Noa/)
  assert.match(await says('כמה לקוחות מחיפה?','הזמנה,סכום,עיר,לקוח','1,81.00,חיפה,דנה','2,300.00,אילת,תום','3,405.00,חיפה,נועה'),/^\*\*2\*\* ערכים שונים ב״לקוח״: דנה ונועה/)
})
test('the highest average is an average, and several calculations stand side by side',async()=>{
  const average=i=>{const own=bought.filter(r=>r.who===i);return grouped(Math.round(sum(own)/own.length))}
  for(const question of ['Which supplier has the highest average invoice?','What is the highest average per supplier?']){
    const {content}=await conversation().ask(question,invoices)
    assert.match(content,new RegExp('^\\*\\*Clean & Co\\*\\*: '+average(3).replace('.','\\.')+' on average'),question)
  }
  assert.match((await conversation().ask('Which supplier has the lowest average?',invoices)).content,new RegExp('^\\*\\*Blue Water\\*\\*: '+average(1)))
  const both=(await conversation().ask('What are the sum and the average per supplier?',invoices)).content
  names.forEach(([n],i)=>assert.ok(both.includes(`| ${n} | ${grouped(sum(bought.filter(r=>r.who===i)))} | ${average(i)} |`),both))
  assert.match((await conversation().ask('Which month was the most expensive?',invoices)).content,/^\*\*June 2026\*\*/)
  assert.match((await conversation().ask('How much per supplier, and which one is the most?',invoices)).content,/^\*\*Clean & Co\*\*/)
})

test('amounts that do not belong together are not added up',async()=>{
  const bank=['Date,Description,Debit,Credit,Balance','2026-01-02,Rent,3500.00,,10500.00','2026-01-05,Salary,,8000.00,18500.00','2026-01-09,Food,420.50,,18079.50']
  assert.match(await says('How much is the balance?',...bank),/its sum says nothing\. The last one is \*\*18,079\.50\*\* \(row 4\)/)
  assert.match(await says('What is the sum of Debit?',...bank),/\*\*3,920\.50\*\*/)
  const money=['Supplier,Amount,Currency','Alpha,100.00,USD','Beta,50.00,ILS','Beta,25.00,ILS']
  for(const question of ['How much is everything together?','How much per supplier?','What is the most expensive one?'])assert.match(await says(question,...money),/^I did not add these up: “Currency” holds several currencies/,question)
  for(const name of ['Currency Code','currency_code','CCY','קוד מטבע'])assert.match(await says('How much is everything together?','Supplier,Amount,'+name,...money.slice(1)),/^I did not add these up: “[^”]+” holds several currencies/,name)
  const apart=await says('How much per currency?',...money)
  assert.ok(apart.includes('| USD | 100.00 | 1 |')&&apart.includes('| ILS | 75.00 | 2 |')&&!apart.includes('175'),apart)
  const kinds=['Date,Type,Amount','2026-01-02,Income,500','2026-01-03,Expense,200','2026-01-04,Expense,100']
  assert.match(await says('How much did we spend?',...kinds),/^The sum of “Amount” is \*\*300\*\*\. That is 2 of 3 rows, where “Type” is “Expense”/)
  assert.match(await says('How much is everything together?',...kinds),/“Type” says “Income” and “Expense”, and all of them are added up here/)
})
test('a name that is also a small word is a condition when it is written like a name',async()=>{
  const lands=['Date,Customer,Country,Amount','2026-01-05,Nora Hill,US,500','2026-01-09,J. Park,UK,300','2026-02-11,Kim & Sons,US,250','2026-02-20,Lotte Bos,NL,900']
  for(const [question,right] of [['How much did we sell in the US?','750'],['how much did we sell in the us?','750'],['How much did we sell in US and UK?','1,050'],['Can you give us the total?','1,950'],['HOW MUCH DID WE SELL?','1,950']])
    assert.ok((await says(question,...lands)).startsWith(`The sum of “Amount” is **${right}**`),question)
  const teams=['Date,Department,Amount','2026-01-05,IT,1200','2026-01-09,HR,300','2026-02-11,IT,250']
  assert.match(await says('How much did IT spend?',...teams),/is \*\*1,450\*\*\. That is 2 of 3 rows/)
  assert.match(await says('How much is it all together?',...teams),/is \*\*1,750\*\*\. All 3 rows/)
  const people=['Name,Group,Pay','Will,A,160','Ann,B,140','Will,B,80','Mia,A,20']
  assert.match(await says('How much did we pay Will?',...people),/is \*\*240\*\*/)
  assert.match(await says('Will you tell me the total pay?',...people),/is \*\*400\*\*/)
  assert.match(await says('How much pay for A people?',...people),/is \*\*180\*\*|did not understand/)
  const staff=['Name,Date,Pay','May,2026-01-05,120','Ann,2026-05-09,140']
  assert.match(await says('How much did we pay May?',...staff),/is \*\*120\*\*/)
  assert.match(await says('How much did we pay in May?',...staff),/is \*\*140\*\*/)
  const goods=['Date,Item,Quantity,Total','2026-03-02,Table,2,800','2026-03-05,Chair,8,720','2026-03-20,Table,1,400']
  assert.match(await says('How many tables did we sell?',...goods),/^\*\*2\*\* of 3 rows, where “Item” is “Table”\. Their “Quantity” adds up to \*\*3\*\*/)
  assert.match(await says('How much is in this table?',...goods),/is \*\*1,920\*\*\. All 3 rows/)
  const metal=['תאריך,חומר,תיאור,מחיר','01/03/2026,כסף,טבעת,320','04/03/2026,זהב,טבעת,900','09/03/2026,כסף,צמיד,450']
  assert.match(await says('כמה מכרנו בכסף?',...metal),/הוא \*\*770\*\*/)
  assert.match(await says('כמה כסף יש כאן?',...metal),/הוא \*\*1,670\*\*/)
})
test('expenses are the money that went out, and the largest is the one furthest below zero',async()=>{
  const bank=['Date,Description,Amount','2026-01-05,Client Harbor,2400','2026-01-09,Office rent,-900','2026-02-11,Paper,-45','2026-02-20,Client City,800','2026-03-02,Office rent,-950','2026-03-12,Bank fee,-12']
  assert.match(await says('What was the biggest expense?',...bank),/is \*\*-950\*\*/)
  assert.match(await says('What was the smallest expense?',...bank),/is \*\*-12\*\*/)
  assert.match(await says('How much came in?',...bank),/is \*\*3,200\*\*/)
  assert.match(await says('How much money went out in February?',...bank),/is \*\*-45\*\*/)
  assert.match(await says('In which month did we spend the most?',...bank),/^\*\*March 2026\*\*: -962 \(the most\)/)
  const three=await says('Top 3 expenses',...bank)
  assert.ok(['-950','-900','-45'].every(x=>three.includes(x))&&!/2,400|\| -12 \|/.test(three),three)
  assert.match(await says('What is the highest amount?',...bank),/is \*\*2,400\*\*/)
  const hebrew=['תאריך,תיאור,סכום','05/01/2026,לקוח,2400','09/01/2026,שכירות,-900','11/02/2026,נייר,-45','20/02/2026,לקוח,800']
  assert.match(await says('מה ההוצאה הכי גדולה?',...hebrew),/-900/)
  assert.match(await says('כמה נכנס?',...hebrew),/הוא \*\*3,200\*\*/)
  const kinds=['Date,Type,Amount','2026-01-02,Income,500','2026-01-03,Expense,200','2026-02-04,Expense,100','2026-02-05,Income,40']
  assert.match(await says('How much are our expenses?',...kinds),/is \*\*300\*\*/)
  assert.match(await says('How many expenses were there?',...kinds),/^\*\*2\*\* of 4 rows/)
  assert.match(await says('What was the biggest expense?',...kinds),/is \*\*200\*\*/)
  assert.match(await says('How much did we sell?',...kinds),/is \*\*540\*\*/)
  // In a list of goods "sold" means out.
  const stock=['Date,Direction,Item,Quantity','2026-01-02,In,Mug,50','2026-01-03,Out,Mug,20','2026-02-04,Out,Mug,5']
  assert.doesNotMatch(await says('How many mugs did we sell?',...stock),/is “In”/)
  // Without income in the table every row is an expense.
  assert.match(await says('What was the biggest expense?','Date,Supplier,Amount','2026-01-02,Alpha,500','2026-01-03,Beta,200'),/is \*\*500\*\*/)
})
test('a limit in one currency, a part of a month and a named column are not lost',async()=>{
  const money=['Date,Supplier,Amount,Currency','2026-01-02,Alpha,120,ILS','2026-01-08,Beta,60,USD','2026-02-02,Gamma,300,USD','2026-02-11,Delta,150,EUR']
  for(const question of ['How many invoices are over 100 dollars?','Which invoices are over $100?'])assert.match(await says(question,...money),/^I did not understand “dollars”/,question)
  assert.match(await says('How many invoices are over 100?',...money),/^\*\*3\*\* of 4 rows/)
  assert.match(await says('Which invoices are over $100?','Supplier,Amount','Alpha,$120.00','Beta,$60.00'),/^1 of 2 rows|\*\*1\*\* of 2 rows/)
  const sales=['Date,Item,Total','2026-03-02,Table,800','2026-03-20,Table,400','2026-08-11,Lamp,55']
  assert.match(await says('How much did we sell in the second half of March?',...sales),/^I did not understand/)
  assert.match(await says('How much did we sell in the second half of the year?',...sales),/is \*\*55\*\*/)
  assert.match(await says('How many hammers are in stock?','Item,In stock,Price','Hammer,40,12.50','Saw,7,30.00'),/Their “In stock” adds up to \*\*40\*\*/)
  const bills=['Date,Customer,Net,VAT,Total,Status','2026-01-04,Alpha,100,18,118,Paid','2026-02-04,Beta,200,36,236,Open','2026-05-04,Beta,300,54,354,Open']
  assert.match(await says('How much VAT do I have to pay for the first quarter?',...bills),/is \*\*54\*\*\. That is 2 of 3 rows/)
  assert.match(await says('How much do I still have to pay?',...bills),/is \*\*590\*\*/)
  for(const question of ['How much did Alpha pay us so far?','How much did our customers pay in January?'])assert.match(await says(question,...bills),/is \*\*118\*\*/,question)
  assert.match(await says('How much do our customers still owe us?','Customer,Invoiced,Paid,Open','Alpha,900,400,500','Beta,300,300,0'),/^“Paid” holds amounts, not yes or no/)
})
test('nothing in a table or a message stops the answer',async()=>{
  assert.match(await says('Show me a chart','Task,Owner','Call the bank,Dana','Order paper,Tom'),/^I cannot draw a chart from an attached table/)
  assert.match(await says('How much is everything together?','Article,Amount','12E400,30','7E309,60'),/is \*\*90\*\*/)
  const pasted=Array.from({length:300},(_,i)=>`INV-${1000+i} from 2026-0${i%9+1}-11, ${i+10}.50`).join('\n')
  assert.ok((await conversation(()=>'I read the list.').ask('Is this list the same as the file?\n'+pasted,invoices)).content)
  assert.ok((await conversation(()=>'I read it.').ask('How much is \ue400 and \ue1ff?',invoices)).content)
  assert.match((await conversation(writes('chat','Dear Dana,\n\nplease look at the larger invoices.\n\nBest regards,\nTom')).ask('Write a short letter to Dana about the invoices over 500. I am Tom.',invoices)).content,/Dear Dana/)
})
test('ticks, crosses and amounts that are paid in part are read as a person means them',async()=>{
  const marks=['חשבונית,ספק,סכום,שולם','A-1,אלפא,100,V','A-2,ביתא,200,X','A-3,ביתא,300,V']
  assert.match(await says('כמה עוד לא שולם?',...marks),/^הסכום של ״סכום״ הוא \*\*200\*\*/)
  assert.match(await says('כמה שולם?',...marks),/^הסכום של ״סכום״ הוא \*\*400\*\*/)
  const part=['Invoice,Supplier,Amount,Paid amount','A-1,Alpha,100,100','A-2,Beta,200,50']
  assert.match(await says('How much was paid?',...part),/^The sum of “Paid amount” is \*\*150\*\*/)
  const open=await says('How much is not paid yet?',...part)
  assert.match(open,/holds amounts, not yes or no/)
  assert.doesNotMatch(open,/\*\*\d/)
})
test('a workbook with other tables beside, failed formulas or a hidden row gives no wrong number',async()=>{
  const book=(...rows)=>({name:'bills.xlsx',format:'xlsx',text:sheet('Bills',rows[0],rows.slice(1))}),ask=async(question,file)=>(await conversation().ask(question,file)).content
  const beside=book(['Supplier','Amount','','Customer','Balance'],['Alpha','100.1','','Dana','5'],['Beta','200.2','','Tom','6'],['','','','Avi','7'],['','','','Noa','8'])
  const two=await ask('How much is everything together?',beside)
  assert.match(two,/\*\*Bills \(columns A to B\)\*\*\n\nThe sum of “Amount” is \*\*300\.3\*\*\. All 2 rows[\s\S]*\*\*Bills \(columns D to E\)\*\*\n\nThe sum of “Balance” is \*\*26\*\*\. All 4 rows/)
  assert.doesNotMatch(await ask('How much is Dana?',beside),/100\.1/)
  assert.match(await ask('How much is everything together?',book(['Supplier','Amount'],['Alpha','10'],['Beta','#REF!'],['Gamma','5'])),/^I did not calculate this: “Amount” has no readable number in row 3\.$/)
  const formula={name:'bills.xlsx',format:'xlsx',text:'Bills\nA1: Supplier\tB1: Net\tC1: Total\nA2: Alpha\tB2: 10\tC2*: \nA3: Beta\tB3: 20\tC3*: '}
  assert.match(await ask('How much is everything together?',formula),/^I did not calculate this: “Total” has a formula without a saved result in rows 2 and 3\./)
  assert.match(await ask('How much is everything together?',{name:'bills.xlsx',format:'xlsx',text:'Bills\nA1: Supplier\tB1: Total\nA2: Alpha\tB2: 10\nA4: Beta\tB4: 20'}),/^Row 3 of “Bills” is empty or hidden/)
})
test('a row with its own number is no sum, even when it is as large as the others together',async()=>{
  for(const [question,...lines] of [
    ['How much did we spend?','No,Amount','1,100','2,200','3,300'],
    ['How much did we spend?','Invoice #,Supplier,Amount','1001,Bezeq,100','1002,Ikea,200','1003,,300'],
    ['What is the sum of Revenue?','Month,Revenue','1,100','2,200','3,300'],
    ['כמה הוצאנו?','מספר,ספק,סכום','1,בזק,100','2,איקאה,200','3,,300'],
  ]){
    const content=await says(question,...lines)
    assert.match(content,/\*\*600\*\*/,content);assert.doesNotMatch(content,/sum itself|עצמה סיכום/,content)
  }
  // Without a number, or when the numbers are added up or counted there, it is the sum of the others.
  for(const lines of [['No,Supplier,Amount','1,Bezeq,100','2,Ikea,200',',,300'],['No,Supplier,Amount','1,Bezeq,100','2,Ikea,200','2,,300'],['Invoice,Amount','1001,100','1002,200','2003,300'],['Supplier,Amount','Bezeq,100','Ikea,200',',300']])
    assert.match(await says('How much did we spend?',...lines),/\*\*300\*\*[\s\S]*Row 4 is a sum itself and was not counted/)
})

const quote=['Item,Quantity,Price,Total','Chair,2,40,80','Desk,1,300,300','Subtotal,,,380','VAT 18%,,,68.40','Total,,,448.40','Paid,,,200','Balance due,,,248.40']
test('what stands below the total is no part of it, and counts only when the question names it',async()=>{
  const spent=['2026-01-05,Bezeq,240.75','2026-01-09,Ikea,90','2026-02-11,Dana,45','2026-02-14,Ikea,60'],list=['Date,Supplier,Amount',...spent],plain=['Item,Amount','Rent,100','Power,200','Total,300']
  const state=['Date,Supplier,Amount,Paid',...spent.map((r,i)=>r+(i<2?',yes':',no')),'Total,,435.75,','Paid,,330.75,','Still open,,105,']
  for(const [question,right,...lines] of [
    // The column says which invoices are paid, and not the line "Paid".
    ['Which invoices are not paid?','105.00',...state],['How much is paid?','330.75',...state],['How many invoices are paid?','2',...state],
    ['What is the total?','448.40',...quote],['What is the balance due?','248.40',...quote],['How much was paid?','200.00',...quote],
    ['How much did we spend?','435.75',...list,',Total,435.75',',Average,108.94'],['What was the largest expense?','240.75',...list,'Total,,435.75','Budget,,500','Left,,64.25'],
    ['How much did we spend?','435.75','No,Supplier,Amount',...spent.map((r,i)=>r.replace(/^[^,]+/,i+1)),'Total,,435.75','Average,,108.94'],
    ['How much is everything together?','300',...plain,'Budget,500','Left,200'],['How much is everything together?','300',...plain,'Still open,120'],['כמה הכל ביחד?','300','פריט,סכום','כיסא,100','שולחן,200','סה"כ,300','היתרה לתשלום,120'],
    // "Total" under "No", with a further row below it.
    ['How much is everything together?','345','No,Supplier,Amount','1,Bezeq,100','2,Ikea,200','Total,,300','3,Dana,45'],['כמה הוצאנו?','435.75','תאריך,ספק,סכום',...spent,',סה"כ,435.75',',ממוצע,108.94'],
    ['How much did we spend in January?','330.75',...list,'Total,,435.75','Budget,,500','Left,,64.25'],
    ['What is the total revenue?','600','Month,Revenue,Costs','January,100,20','February,200,50','March,300,80','Total,600,150','Average,200,50'],
    // A further row of the list still counts, also when it is not paid yet, and VAT below a subtotal too.
    ['How much did we spend?','435.75','Date,Supplier,Amount,Paid',...spent.slice(0,2).map(r=>r+',yes'),',Total,330.75,',...spent.slice(2).map(r=>r.replace('Ikea','Tax office')+',')],
    ['How much is everything together?','345',...plain,'Payment to Dana,45'],['How much is everything together?','375.75','Supplier,Invoice,Amount,Status','Bezeq,A-1,240.75,paid','Ikea,A-2,90,paid','Total,,330.75,','Dana,,45,paid'],
    ['How much did we spend?','485.75',...list,',Total,435.75','2026-03-01,Ikea,50'],['How much is everything together?','410',...plain,'Food,50','Fun,60'],['What is the total?','448.40',...quote.slice(0,5)]]){
    const content=await says(question,...lines);assert.ok(content.includes('**'+right+'**'),right+'\n'+content)
  }
  assert.match(await says('What is the average?','No,Supplier,Amount',...spent.map((r,i)=>r.replace(/^[^,]+/,i+1)),'Total,,435.75','Average,,108.94'),/^“Average” is \*\*108\.94\*\* \(row 7\)\.$/)
  assert.match(await says('How much did we spend per month?',...list,'Total,,435.75','Average,,108.94'),/January 2026 \| 330\.75[\s\S]*Row 7 stands below the list and was not counted/)
})
test('the lines below a list are read as the end of it, and the answer says what they are',async()=>{
  const vat='VAT 18%',cents=quote.map(r=>r.replace(/,(\d+)$/,',$1.00')),invoice=(...rows)=>[...quote.slice(0,3),...rows],hebrew=['פריט,כמות,מחיר,סכום','כיסא,2,40,80','שולחן,1,300,300','סכום ביניים,,,380','"מע""מ 18%",,,68.40','"סה""כ",,,448.40','שולם,,,200','יתרה לתשלום,,,248.40']
  for(const [question,answer,...lines] of [
    // The list has whole prices, and the sum has none.
    ['What is the total?',`“Total” is **448.40** (row 6): 380.00 for the 2 rows of the list and 68.40 for “${vat}”. Below that the table says “Paid” 200.00 and “Balance due” 248.40.`,...quote],
    ['How much is everything together?',`“Total” is **448.40** (row 6): 380.00 for the 2 rows of the list and 68.40 for “${vat}”. Below that the table says “Paid” 200.00 and “Balance due” 248.40.`,...cents],
    ['What is the subtotal?','“Subtotal” is **380.00** (row 4).',...quote],['What is the VAT?',`“${vat}” is **68.40** (row 5).`,...quote],['What is the most expensive item?','**Desk**: 300 (the most).',...quote],['How many items are there?','**2** different entries in “Item”: Chair and Desk.',...quote],
    // Nobody wrote "Total" below the VAT.
    ['What is the total?',`Together that is **448.40**: 380.00 for the 2 rows of the list and 68.40 for “${vat}”.`,...quote.slice(0,5)],
    ...['How much is not paid yet?','How much did we pay?'].map(q=>[q,`No column of this table says what is paid. Below the list it says: “Subtotal” **380.00**, “${vat}” **68.40**, “Total” **448.40**, “Paid” **200.00** and “Balance due” **248.40**.`,...quote]),
    ['What is the total?',`The table says “Total” **484.40** (row 6), but 380.00 for the 2 rows of the list and 68.40 for “${vat}” are 448.40 together.`,...invoice('Subtotal,,,380','VAT 18%,,,68.40','Total,,,484.40')],
    ['What is the total?','“To pay” is **342** (row 5): 380 for the 2 rows of the list and -38 for “Discount”.',...invoice('Discount,,,38','To pay,,,342')],
    ['What is the total?','“Total” is **400** (row 6): 380 for the 2 rows of the list and 20 for “Delivery”.',...invoice('Subtotal,,,380','Delivery,,,20','Total,,,400')],
    ['What is the total?','“Total” is **354** (row 5): 300 for the one row of the list and 54 for “VAT”.','Item,Quantity,Price,Total','Desk,1,300,300','Net,,,300','VAT,,,54','Total,,,354'],
    // No sum stands directly below the list.
    ['What is the total?',`“Total” is **448.40** (row 5): 380.00 for the 2 rows of the list and 68.40 for “${vat}”.`,...invoice('VAT 18%,,,68.40','Total,,,448.40')],
    ...[['Item,Quantity,Price,Total','Chair,2,40,80','Desk,1,300,300','Discount,,,38','To pay,,,342'],['Item,Amount','Chair,80','Desk,300','Discount,38','To pay,342']].map(table=>['What is the total?','“To pay” is **342** (row 5): 380 for the 2 rows of the list and -38 for “Discount”.',...table]),
    ...[['Item,Quantity,Price,Total','Chair,2,40,80','Desk,1,300,300','Paid,,,200','Balance due,,,180'],['Item,Total','Chair,80','Desk,300','Paid,200','Balance due,180'],['Item,Total','Chair,80','Desk,300','Budget,500','Left,120']].map(table=>['What is the total?','The sum of “Total” is **380**. All 2 rows were counted.\n\nRows 4 and 5 stand below the list and were not counted.',...table]),
    ['What is the total?','The sum of “Amount” is **380**. All 2 rows were counted.\n\nRow 4 stands below the list and was not counted.','Item,Amount','Chair,80','Desk,300','Average,190'],
    // The rate stands beside the amount.
    ['What is the VAT?','“VAT” is **68.40** (row 5).',...invoice('Subtotal,,,380','VAT,,0.18,68.40','Total,,,448.40')],
    ['What was the average?','“Average” is **150.00** for “Revenue” and **35.50** for “Costs” (row 5).','Month,Revenue,Costs','January,100.00,20.50','February,200.00,50.50','Total,300.00,71.00','Average,150.00,35.50'],
    ['מה הסכום הכולל?','״סה"כ״ הוא **448.40** (שורה 6): 380.00 עבור 2 השורות ברשימה ו-68.40 עבור ״מע"מ 18%״. מתחתיו כתוב גם ״שולם״ 200.00 ו״יתרה לתשלום״ 248.40.',...hebrew],
    ['מה סכום הביניים?','״סכום ביניים״ הוא **380.00** (שורה 4).',...hebrew]]){
    const content=await says(question,...lines);assert.ok(content.startsWith(answer),answer+'\n'+content)
  }
  assert.match(await says('Is something wrong in this table?',...quote),/^I found nothing[\s\S]*I did not check anything else, for example whether an amount is right or whether “Paid” and “Balance due” fit\.$/)
  // Excel files have empty rows between the list and its end, and long saved values.
  const book={name:'invoice.xlsx',format:'xlsx',text:'Invoice\nA1: Item\tB1: Quantity\tC1: Price\tD1: Total\nA2: Chair\tB2: 2\tC2: 40\tD2*: 80\nA3: Desk\tB3: 1\tC3: 300\tD3*: 300\nA5: Subtotal\tD5*: 380\nA6: VAT 18%\tD6*: 68.399999999999991\nA8: Total\tD8*: 448.39999999999998'}
  assert.match((await conversation().ask('What is the total?',book)).content,/^“Total” is \*\*448\.4\*\* \(row 8\): 380\.0 for the 2 rows of the list and 68\.4 for “VAT 18%”\.$/)
})
test('rows of a list that are called like a closing line still count',async()=>{
  for(const [right,...lines] of [
    ['300','Amount,Status','50,paid','50,open','50,open','50,paid','50,open','50,paid'],['200','Amount,Status','100,paid','40,unpaid','60,open'],['73','Status,Invoices','Paid,65','Open,8'],
    ['650','Item,Amount','Rent,300','Food,200','Tax,50','Deposit,100'],['650','Item,Amount','Rent,300','Food,200','Deposit,100','Tax,50','Total,650'],['400','Item,Amount','Rent,300','Food,80','Shipping,20','Total,400'],
    ['460','Date,Supplier,Amount','2026-01-05,Bezeq,80','2026-01-09,Budget,300','2026-01-12,Balance,80'],
    // 300 is the sum of the others by chance.
    ['600','Date,Supplier,Amount,Status','2026-01-05,Bezeq,100,paid','2026-01-09,Ikea,200,paid','2026-01-12,Dana,300,due'],['600','Supplier,Amount,Status','Bezeq,100,paid','Ikea,200,paid','Dana,300,open'],
    ['600','Amount,Status','100,paid','200,paid','300,open'],['600','Amount,Status','100,sent','200,sent','300,paid'],['600','Item,Quantity,Price,Total','Chair,1,100,100','Desk,1,200,200','Balance,1,300,300'],
    ['600','Item,Amount','Rent,100','Food,200','Debt to the bank,300'],['600','Item,Amount','Rent,100','Food,200','Deposit,300'],['600','סעיף,סכום','שכירות,100','אוכל,200','חוב לבנק,300'],['430','Item,Quantity,Price,Total','Chair,2,40,80','Desk,1,300,300','Service fee,,,50'],['430','Date,Supplier,Amount','2026-01-05,Bezeq,80','2026-01-09,Ikea,300',',Tax,50']]){
    const content=await says('How much is everything together?',...lines);assert.ok(content.includes('**'+right+'**'),right+'\n'+content)
  }
})
test('a row that was added below the total counts, and the answer names it',async()=>{
  const list=['Item,Amount','Rent,100','Power,200','Total,300']
  for(const [right,note,...lines] of [
    ['345',/Row 5 stands below the sum and was counted too\./,...list,'Food,45'],['310',/Row 5 stands below the sum and was counted too\./,...list,'Reserved,10'],
    ['345',/Row 6 stands below the list and was not counted\./,...list,'Food,45','Average,115'],['1,807.72',/Row 5 stands below the sum and was counted too\./,'Item,Quantity,Price,Total','Desk,1,100,100','Lamp,2,122.505,245.01','Total,,,345.01','Target,3,487.57,1462.71'],
    // 3 is no sum of 1 and 2 here.
    ['585',/Row 5 stands below the sum and was counted too\./,'No,Supplier,Amount','1,Bezeq,100','2,Ikea,200','Total,,300','3,Due North Travel,285']]){
    const content=await says('How much is everything together?',...lines);assert.ok(content.includes('**'+right+'**'),right+'\n'+content);assert.match(content,note)
  }
  const top=await says('How much is everything together?','Item,Amount','Total,300','Rent,100','Power,200');assert.ok(top.includes('**300**')&&!top.includes('add up to'),top)
})
test('with and without VAT, shipping or a discount: the right total, or no number',async()=>{
  const works=['Work,Amount','Painting,80','Floor,300','VAT 18%,68.40','Total,448.40'],offer=['Item,Amount','Chair,80','Desk,300','Discount,-38','To pay,342']
  for(const [question,...lines] of [['How much is it including VAT?',...works],['How much is the total with VAT?',...works],['כמה זה כולל מע״מ?',...works]])assert.match(await says(question,...lines),/\*\*448\.40\*\*/,question)
  for(const [question,...lines] of [['How much is it without VAT?',...works],['What is the total before VAT?',...works],['כמה זה בלי מע״מ?',...works]])assert.match(await says(question,...lines),/\*\*380\.00\*\*/,question)
  assert.match(await says('What is the total before the discount?',...offer),/\*\*380\*\*/)
  assert.match(await says('What is the total after the discount?',...offer),/\*\*342\*\*/)
  // The VAT stands below the last total. Nobody can tell whether it is in it.
  const below=await says('How much is it including VAT?','Work,Amount','Painting,80','Floor,300','Total,380','VAT 18%,68.40')
  assert.match(below,/“Total” \*\*380(?:\.00)?\*\* and “VAT 18%” \*\*68\.40\*\*/)
  // In a table with a column for it "כולל" is no small word.
  const he={name:'חשבוניות.csv',text:'תאריך,ספק,סכום לפני מעמ,מעמ,סך הכול\n2026-01-05,בזק,100,18,118\n2026-02-03,דנה,200,36,236\n'}
  for(const [question,want] of [['מה הסכום כולל מע״מ?','354'],['מה הסכום לפני מע״מ?','300'],['מה הסכום הכולל?','354'],['כמה המע״מ?','54']])assert.ok((await conversation().ask(question,he)).content.includes('**'+want+'**'),question)
  // Shipping and a discount as columns: the rows show which column holds them.
  const orders=['Order,Customer,Amount,Shipping,Total','1,Dana,100,10,110','2,Tom,200,20,220','3,Dana,50,10,60','4,Dana,70,10,80','5,Tom,30,5,35','6,Tom,20,5,25'],items=['Item,Price,Discount,Total','Chair,100,10,90','Desk,300,30,270','Lamp,50,5,45','Bed,500,50,450','Sofa,400,20,380']
  for(const [question,want] of [['What is the total with shipping?',530],['What is the total without shipping?',470],['How much is the shipping?',60]])assert.match(await says(question,...orders),new RegExp('is \\*\\*'+want+'\\*\\*'),question)
  for(const [question,want] of [['What is the total after the discount?','1,235'],['What is the total before the discount?','1,350']])assert.match(await says(question,...items),new RegExp('is \\*\\*'+want+'\\*\\*'),question)
  assert.match(await says('What is the total with shipping?','Order,Customer,Amount,Shipping','1,Dana,100,10','2,Tom,200,20'),/^I did not understand “with Shipping” here/)
})
test('small words that choose rows are not lost: so far, as of today, different, income',async()=>{
  const next=new Date().getFullYear()+1,plans=['Date,Supplier,Amount','2020-03-05,Ikea,100','2021-04-06,Bezeq,200',next+'-01-07,Ikea,120'],he=['תאריך,ספק,סכום','2020-03-05,איקאה,100','2021-04-06,בזק,200',next+'-01-07,איקאה,120']
  for(const question of ['How much did we spend so far?','How much have we spent to date?','How much did we spend up to now?','How much did we already spend?','How much did we spend as of today?','How much did we spend until today?'])assert.match(await says(question,...plans),/is \*\*300\*\*\. That is 2 of 3 rows/,question)
  for(const question of ['כמה הוצאנו עד היום?','כמה הוצאנו עד עכשיו?','כמה הוצאנו נכון להיום?','כמה כבר הוצאנו?'])assert.match(await says(question,...he),/הוא \*\*300\*\*\. נספרו 2 מתוך 3 שורות/,question)
  // Without a later row the words change nothing.
  assert.match(await says('How much did we spend so far?',...plans.slice(0,3)),/is \*\*300\*\*\. All 2 rows were counted/)
  assert.match(await says('How much did we spend as of May 2021?',...plans),/^I did not understand “as of may 2021” here/)
  const twice=['Invoice,Supplier,Amount','A-1,Ikea,100','A-2,Bezeq,200','A-1,Ikea,100']
  assert.match(await says('How many different invoices are there?',...twice),/^\*\*2\*\* different entries in “Invoice”/)
  assert.match(await says('How many invoices are there?',...twice),/^The table has \*\*3\*\* rows/)
  for(const question of ['How much did the prices go up?','How much money came in?','How much did we make?'])assert.match(await says(question,...twice),/^I did not understand /,question)
})
test('a year holds for the whole list of months, and two questions in one are not mixed',async()=>{
  // Powers of two: the sum says which rows were counted.
  const now=new Date().getFullYear(),rows=[[now-1,5,'Bezeq'],[now-1,6,'Bezeq'],[now-1,7,'Ikea'],[now-1,11,'Ikea'],[now,1,'Bezeq'],[now,5,'Bezeq'],[now,6,'Ikea'],[now,7,'Bezeq']],table=['Date,Supplier,Amount',...rows.map(([y,m,s],i)=>`${y}-${String(m).padStart(2,'0')}-10,${s},${2**i}`)],one=[table[0],...table.slice(5)]
  for(const [question,want,lines=table] of [['How much did we spend in June last year?',2],['How much did we spend in June of this year?',64],[`How much did we spend in June and July ${now-1}?`,6],[`How much did we spend in May, June and July ${now-1}?`,7],['How much did we spend from May to July last year?',7],
    [`How much did we spend from November ${now-1} to January?`,24],['How much did we spend in June of this year?',64,one],['כמה הוצאנו ביוני בשנה שעברה?',2],[`כמה הוצאנו ביוני וביולי ${now-1}?`,6]])
    assert.match(await says(question,...lines),new RegExp('\\*\\*'+want+'\\*\\*'),question)
  // The table holds one year, and the question another one.
  for(const question of ['How much did we spend in June last year?',`How much did we spend in June and July ${now-1}?`])assert.match(await says(question,...one),/^There is no row where /,question)
  for(const question of [`How much did we spend in June ${now-1} and ${now}?`,`How much did we spend on Bezeq in ${now-1} and on Ikea in ${now}?`,`How much did we spend on Bezeq in May ${now} and on Ikea in June ${now}?`,'What is the largest expense of Bezeq and the smallest of Ikea?','Which expenses from Bezeq are above 10 and from Ikea below 10?'])
    assert.equal(await says(question,...table),'Please ask for one of them at a time.',question)
  assert.equal(await says(`כמה הוצאנו על Bezeq במאי ${now} ועל Ikea ביוני ${now}?`,...table),'שאלו על כל אחד מהם בנפרד.')
})
test('the most expensive and the cheapest one of a question are both suppliers',async()=>{
  const lines=['Supplier,Amount','Bezeq,10','Ikea,30','Bezeq,20','Dana,500','Ikea,40']
  for(const question of ['Which supplier is the most expensive and which is the cheapest?','Which supplier has the highest total, and which has the lowest?','Which supplier is the most expensive? And the cheapest?'])assert.match(await says(question,...lines),/^\*\*Dana\*\*: 500 \(the most\)\. \*\*Bezeq\*\*: 30 \(the least\)\./,question)
  assert.match(await says('איזה ספק הכי יקר ואיזה הכי זול?',...lines),/^\*\*Dana\*\*: 500 \(הכי הרבה\)\. \*\*Bezeq\*\*: 30 \(הכי מעט\)\./)
  assert.match(await says('Which supplier is the most expensive, and what is the smallest amount?',...lines),/The smallest “Amount” is \*\*10\*\*/)
})
test('every condition works in every form and in pairs, in both languages',async()=>{
  // Sixteen rows, amounts that are powers of two: the sum says which rows were counted.
  const suppliers=[['Bezeq','בזק'],['Ikea','איקאה'],['Dana Cohen','דנה כהן'],['Office Depot','אופיס דיפו']],cities=[['Haifa','חיפה'],['Eilat','אילת'],['Tel Aviv','תל אביב']]
  const rows=Array.from({length:16},(_,i)=>({s:(i*7+(i>>2))%4,c:(i*5+Math.floor(i/3))%3,p:(i*3+Math.floor(i/5))%2===0,m:1+(i*4+Math.floor(i/6))%8,a:2**i}))
  const conditions=[
    ['s',r=>r.s===0,['from Bezeq'],['של בזק','מבזק']],['s',r=>r.s<2,['from Bezeq and Ikea','from Bezeq or from Ikea'],['של בזק ואיקאה','מבזק ומאיקאה','של בזק או איקאה']],['s',r=>r.s!==0,['except Bezeq','without Bezeq','not from Bezeq'],['חוץ מבזק','בלי בזק','שלא מבזק','לא כולל בזק']],
    ['s',r=>r.s>1,['except Bezeq and Ikea','excluding Bezeq and Ikea'],['חוץ מבזק ואיקאה','למעט בזק ואיקאה','בלי בזק ובלי איקאה','חוץ מבזק ומאיקאה']],['c',r=>r.c===2,['in Tel Aviv'],['בתל אביב']],['c',r=>r.c!==0,['not in Haifa','outside Haifa'],['לא בחיפה','מחוץ לחיפה']],
    ['p',r=>r.p,['that are paid','that were paid'],['ששולמו','שכבר שולמו']],['p',r=>!r.p,['that are not paid yet','that are still unpaid'],['שלא שולמו','שעוד לא שולמו']],['m',r=>r.m===6,['in June','from June'],['ביוני','מחודש יוני']],['m',r=>r.m>=6,['since June'],['מאז יוני']],
    ['m',r=>r.m>2&&r.m<7,['between March and June'],['בין מרץ ליוני','ממרץ עד יוני']],['m',r=>r.m===2||r.m===5,['in February and May','in February or May'],['בפברואר ובמאי','בפברואר או במאי']],['a',r=>r.a>1000,['over 1,000','of more than 1000'],['מעל 1,000','של יותר מ-1000']],['a',r=>r.a<=1024,['of at most 1024'],['של לכל היותר 1024']],['a',r=>r.a>=100&&r.a<=5000,['between 100 and 5,000'],['בין 100 ל-5,000']],
  ]
  for(const he of [0,1]){
    const lines=[he?'מספר חשבונית,תאריך,ספק,עיר,שולם,סכום':'Invoice,Date,Supplier,City,Paid,Amount',...rows.map((r,i)=>[`INV-${100+i}`,`2026-0${r.m}-1${i%9}`,suppliers[r.s][he],cities[r.c][he],he?r.p?'כן':'לא':r.p?'yes':'no',r.a].join())],file={name:'table.csv',text:lines.join('\n')+'\n'}
    const check=async(list,begin=he?'מה הסכום של החשבוניות':'What is the total of the invoices')=>{
      const said=list.map(c=>c[1]).join(' '),question=`${begin} ${said}?`,own=rows.filter(r=>list.every(c=>c[0](r))),text=(await conversation().ask(question,file)).content
      const number=/\*\*([\d,]+)\*\*/.exec(text)?.[1].replaceAll(',','')
      assert.ok(own.length?Number(number)===own.reduce((n,r)=>n+r.a,0):/^(?:There is no row|אין שורה)/.test(text),question+'\n'+text)
    }
    for(const [i,[kind,test,...forms]] of conditions.entries()){
      for(const form of forms[he])await check([[test,form]])
      for(const [other,test2,...forms2] of conditions.slice(i+1))if(other!==kind)await check([[test,forms[he][i%forms[he].length]],[test2,forms2[he].at(-1)]])
    }
    // The same with verbs, and with the small words that belong to them.
    const [on,verbs]=he?[['על בזק','אצל בזק','עבור בזק','מול בזק'],['כמה הוצאנו','כמה כסף הוצאנו']]:[['on Bezeq','at Bezeq','to Bezeq','for Bezeq'],['How much did we spend','What did we spend']],bezeq=r=>r.s===0,open=r=>!r.p,june=r=>r.m>=6
    for(const verb of verbs){
      for(const form of on)await check([[bezeq,form]],verb)
      for(const form of he?['חוץ מבזק','על הכול חוץ מבזק']:['except to Bezeq','on everything except Bezeq'])await check([[r=>!bezeq(r),form]],verb)
      for(const form of he?['החל מיוני','החל מחודש יוני','מיוני','מאז יוני']:['since June','from June on','starting in June','beginning in June'])await check([[june,form],[bezeq,on[1]]],verb)
    }
    for(const verb of he?['כמה עוד לא שולם','כמה אנחנו עוד חייבים','כמה נשאר לשלם']:['How much is not paid yet','How much do we still have to pay','How much is still open'])await check([[r=>open(r)&&bezeq(r),he?'לבזק':'to Bezeq'],[june,he?'מאז יוני':'since June']],verb)
    // "Or" between two columns are the rows of both, and nobody adds them up in one answer.
    assert.match((await conversation().ask(he?'מה הסכום של החשבוניות מבזק או בחיפה?':'What is the total of the invoices from Bezeq or in Haifa?',file)).content,/^(?:I did not understand “or”|לא הבנתי כאן את ״או״)/)
  }
})
test('a large table is read in seconds',async()=>{
  const rows=Array.from({length:20000},(_,i)=>({day:`2026-0${i%9+1}-1${i%10}`,who:i%4,id:'B-'+i,total:1000+i%997,paid:i%9>0})),text=csv(['date','supplier','invoice','total','paid'],rows.map(r=>[r.day,names[r.who][0],r.id,point(r.total),r.paid?'yes':'no']))
  const from=performance.now(),{content}=await conversation().ask('How much is not paid yet?',{name:'large.csv',text})
  assert.ok(content.startsWith(`The sum of “total” is **${grouped(sum(rows.filter(r=>!r.paid)))}**.`),content.slice(0,200))
  assert.ok(performance.now()-from<15000,'it took '+Math.round(performance.now()-from)+' ms')
})

const route=action=>({purpose})=>purpose==='orchestrate'?JSON.stringify({steps:[{tool:action==='write'?'writing':'chat',argument:''}],scope:'structure',format:action==='write'?'docx':'none'}):JSON.stringify({action,scope:'structure',goal:''})
/** A model that gives these texts one after the other, and the last one again and again. */
function writes(action,...texts){
  const plan=route(action)
  return m=>['orchestrate','route'].includes(m.purpose)?plan(m):['chat','writing'].includes(m.purpose)?texts.length>1?texts.shift():texts[0]:undefined
}
const total=grouped(sum(open)),water=grouped(sum(open.filter(r=>r.who===1)))
test('a model gets the calculated figures, and wrong sentences about the table are left out',async()=>{
  const wrong=['Here is what an accountant would look at first.','','- **Open invoices:** '+total,'- **North Power:** 1,111.11','- 5 invoices are not paid.','','✅ No duplicate invoice numbers','Everything adds up correctly.','','Pay the open ones first, and ask about the rest.'].join('\n')
  const {ask,asked,shown}=conversation(writes('chat',wrong)),{content}=await ask('Please explain what an accountant would say about the invoices that are not paid.',invoices)
  assert.ok(asked.filter(m=>m.purpose==='chat').every(m=>m.messages.at(-1).content.includes(total)),'the figures are missing in the request')
  assert.ok(content.includes('Pay the open ones first')&&content.includes(total),content)
  for(const x of ['1,111.11','5 invoices','No duplicate','adds up','✅'])assert.ok(!content.includes(x)&&!shown.join('').includes(x),x+'\n'+content)
  assert.match(content,/I left out/)
})
test('a letter in a chat with a table stays a letter: right numbers stay, wrong ones are written again or left out',async()=>{
  const letter=(n,sum)=>`Subject: Open invoices\n\nDear Blue Water team,\n\nAccording to our records, ${n} is still open, together ${sum}. Please send us a copy.\n\nBest regards,\nDana`
  const question='Write a short email to Blue Water about the invoices that are not paid. I am Dana.'
  const right=await conversation(writes('chat',letter('1 invoice',water))).ask(question,invoices)
  assert.ok(right.content.includes(letter('1 invoice',water).split('\n\n')[2]),right.content)
  assert.doesNotMatch(right.all,/left out|unverified|could not independently/)
  const second=conversation(writes('chat',letter('3 invoices','999.00'),letter('1 invoice',water))),better=await second.ask(question,invoices)
  assert.equal(second.asked.filter(m=>m.purpose==='chat').length,2)
  assert.ok(better.content.includes(water)&&!better.content.includes('999.00'),better.content)
  const never=await conversation(writes('chat',letter('3 invoices','999.00'))).ask(question,invoices)
  assert.ok(!never.all.includes('999.00')&&!never.all.includes('3 invoices'),never.all)
})
/** What a person sees of the text that a model writes every time. */
const seen=async(question,text,file=invoices)=>(await conversation(writes('chat',text)).ask(question,file)).all
test('a letter about an invoice keeps its subtotal, the VAT, the total and what is paid',async()=>{
  const letter=text=>seen('Write a letter to our customer about this invoice.','Dear customer,\n\n'+text+'\n\nBest regards',{name:'invoice.csv',text:quote.join('\n')+'\n'})
  for(const text of ['The subtotal is 380.00, plus VAT of 68.40.','The total is 448.40.','You have paid 200.00.','The balance due is 248.40.','We have received 200.00, so 248.40 is still due.','The subtotal is 380.00, VAT is 68.40 and the total is 448.40.'])assert.ok((await letter(text)).includes(text),text)
  for(const text of ['The total is 896.80.','The total including VAT is 68.40.','The balance due is 200.00.','VAT is 86.40.','We have received 248.40, so 200.00 is still due.','The subtotal is 68.40 and VAT adds 380.00.'])assert.ok(!(await letter(text)).includes(text),text)
  for(const text of ['The total before VAT is 380.00.','The total including VAT of 68.40 is 448.40.','Of the total of 448.40, 200.00 was paid and 248.40 is still open.','Please transfer 248.40 to our account.','The chair and the desk cost 380.00, and the invoice is still open.'])assert.ok((await letter(text)).includes(text),text)
  for(const text of ['Row 7 shows that 200.00 was paid.','Row 6 is the total: 448.40.'])assert.ok((await letter(text)).includes(text),text)
  for(const text of ['Row 7 shows that 248.40 was paid.','Row 8 says that 200.00 is still due.','The total is 380.00.','The total including VAT is 380.00.','You have paid 448.40.','Please transfer 200.00 to our account.','The largest total is 380.00.'])assert.ok(!(await letter(text)).includes(text),text)
})
test('a right sentence stays: rows by their number, the words of the table, and the parts of one sentence',async()=>{
  const sums=bought[7],all=grouped(sum(bought)),north=grouped(sum(bought.filter(r=>r.who===0)))
  const right=['Row 9 (A-8) does not add up: net + vat is '+grouped(sums.net+sums.vat)+', but the total says '+grouped(sums.total)+', a difference of 10.00.','The number A-3 appears twice (rows 4 and 12).',
    'The total is '+all+', with '+open.length+' rows where “paid” is “no” totaling '+total+'.','North Power is at '+north+' (usually 17% VAT).']
  const wrong=['Row 5 (A-4) does not add up either.','A-9 appears twice as well.','“paid” is “yes” in '+open.length+' rows.','All North Power invoices together: '+all+'.','Everything else was checked and is correct.']
  const text=await seen('Explain to my partner in simple words what is unusual in this table.',[...right,...wrong].join('\n\n'))
  for(const x of [...right.slice(0,3),'North Power is at '+north])assert.ok(text.includes(x),x+'\n'+text)
  for(const x of [...wrong,'usually'])assert.ok(!text.includes(x),x+'\n'+text)
  // Nobody named a currency.
  assert.ok((await seen('Explain this table to my partner.','The total is $'+all+' in '+bought.length+' rows. Please ask me when something is not clear.')).includes('The total is '+all))
})
test('after a comparison the text is about all rows again, and a place, a month and a number of faults have to be the right ones',async()=>{
  const all=grouped(sum(bought)),of=who=>grouped(sum(bought.filter(r=>r.who===who))),month=m=>grouped(sum(bought.filter(r=>r.day.slice(5,7)===m)))
  const right=[
    ['Clean & Co is the largest supplier with '+of(3)+'. The total is '+all+'.','North Power is the second largest supplier with '+of(0)+'.','The highest month was June with '+month('06')+', and the lowest was April with '+month('04')+'. Together that is '+all+'.',
      'There are two issues in the table.','Largest invoice: '+grouped(bought[8].total),'Invoices not paid: 3','The most important step is to talk to Blue Water.','### 1. Suppliers with high costs',
      'There are 11 rows in total, but only 8 of them are marked as paid.','The number A-3 appears twice (in row 4 and in row 12).','**1. Open debts**\n* 3 invoices with '+total+'.\n\n**2. Suppliers**\n* City Tax: '+of(2)+' in 2 rows.'],
    ['ניקיון ובניו הוא הספק הגדול ביותר עם '+of(3)+'. הסכום הכולל הוא '+all+'.','כוח הצפון הוא הספק השני הכי גדול עם '+of(0)+'.','החודש היקר ביותר היה יוני עם '+month('06')+'. הסכום הכולל הוא '+all+'.','יש שתי טעויות בטבלה.','חשבוניות פתוחות: 3','הצעד העיקרי הוא לדבר עם מים כחולים.','### 2. הוצאות קטנות',
      'בסך הכל יש 11 שורות, אך רק 8 מהן מסומנות כ"שולם".','החשבונית A-3 מופיעה פעמיים (בשורה 4 ובשורה 12).','**1. חובות פתוחים**\n* 3 חשבוניות, ביחד '+total+'.\n\n**2. ספקים**\n* ארנונה: '+of(2)+' ב-2 שורות.']]
  const wrong=[
    ['City Tax is the second largest supplier with '+of(2)+'.','The highest month was May with '+month('05')+'.','There are three issues in the table.','Invoices not paid: 4','### 4 invoices not paid','There are 11 rows in total, but only 7 of them are marked as paid.','The number A-3 appears twice (in row 5 and in row 12).','Blue Water is the main supplier.','Clean & Co is the largest supplier. Its total is '+all+'.','Blue Water has 1 open invoice. The total outstanding amount is '+total+'.'],
    ['ארנונה היא הספק השני הכי גדול עם '+of(2)+'.','החודש היקר ביותר היה מאי עם '+month('05')+'.','יש שלוש טעויות בטבלה.','חשבוניות פתוחות: 4','בסך הכל יש 11 שורות, אך רק 7 מהן מסומנות כ"שולם".','החשבונית A-3 מופיעה פעמיים (בשורה 4 ובשורה 11).','הספק העיקרי הוא מים כחולים.']]
  for(const he of [0,1]){
    const file=tables['comma separated'](he).file,question=['Explain this table to my partner.','תסביר לשותף שלי את הטבלה.'][he],more=['Please ask me when something is not clear, then we look at the table together.','אפשר לשאול אותי אם משהו לא ברור, ואז נסתכל על הטבלה ביחד.'][he]
    for(const x of right[he])assert.ok((await seen(question,x+'\n\n'+more,file)).includes(x),x)
    for(const x of wrong[he]){const text=await seen(question,x+'\n\n'+more,file);assert.ok(text.includes(more)&&!text.includes(x),x+'\n'+text)}
  }
})
test('a text about the rows above an amount works, and has their sum',async()=>{
  const large=bought.filter(r=>r.total>50000),together=grouped(sum(large)),all=grouped(sum(bought)),he=tables['comma separated'](1).file
  for(const [q,text,right,wrong,file] of [
    ['Explain the invoices over 500 to my partner.',`There are ${large.length} invoices over 500. Together they are ${together}. Please ask me when something is not clear.`,
      [`All ${bought.length} invoices together are ${all}.`,`There are ${bought.length} invoices, and we still owe ${total}.`,'Blue Water has none of them.'],
      [`Together they are ${all}.`,`All ${bought.length} invoices together are ${together}.`,`Blue Water has 3 of them.`,'Blue Water has 3 invoices over 500.'],invoices],
    ['תסביר לשותף שלי את החשבוניות מעל 500.',`יש ${large.length} חשבוניות מעל 500. ביחד הן ${together}. אפשר לשאול אותי אם משהו לא ברור.`,
      [`כל ${bought.length} החשבוניות ביחד הן ${all}.`,`יש ${bought.length} חשבוניות, אבל ${open.length} מהן עוד לא שולמו.`],[`ביחד הן ${all}.`,`כל ${bought.length} החשבוניות ביחד הן ${together}.`],he]]){
    const some=conversation(writes('chat',text)),{content}=await some.ask(q,file);assert.ok(content.includes(text),content)
    assert.ok(some.asked.some(m=>m.messages.at(-1).content.includes(together)))
    for(const x of right)assert.ok((await seen(q,text+'\n\n'+x,file)).includes(x),x)
    for(const x of wrong)assert.ok(!(await seen(q,text+'\n\n'+x,file)).includes(x),x)
  }
})
test('a document, a column and a month in a text have to be the right ones, also when documents have plain numbers',async()=>{
  const rows=[[2041,'2026-01-14','Blue Water',3,'100.50','301.50','no'],[2042,'2026-02-03','City',1,'900.25','900.25','yes'],[2043,'2026-03-08','Blue Water',2,'410.10','820.20','no'],[2044,'2026-03-19','City',4,'55.00','220.00','no'],[2045,'2026-05-02','Harbor, Ltd',2,'350.40','700.80','yes']]
  const file={name:'orders.csv',text:csv(['order','date','customer','quantity','price','total','paid'],rows)},more='Please tell me before Friday when one of the deliveries will be late.'
  const letter='Write a reminder to Blue Water about their open orders. I am Dana.',note='Write a note about our orders.',three='Write a note about the two largest orders that are not paid.'
  for(const [q,right,wrong] of [
    [letter,['- 2041: 301.50\n- 2043: 820.20','Your orders 2041 and 2043 are still open, together 1,121.70.','| Order | Date | Total |\n| --- | --- | --- |\n| 2041 | 2026-01-14 | 301.50 |\n| 2043 | 2026-03-08 | 820.20 |'],
      ['- 2041: 820.20','Your orders 2041 and 2044 are still open.','| Order | Date | Total |\n| --- | --- | --- |\n| 2041 | 2026-01-14 | 820.20 |','| Order | Date | Total |\n| --- | --- | --- |\n| 2041 | 2026-01-15 | 301.50 |']],
    [note,['The largest order is 2042 with 900.25.','The largest order is 2042, followed by 2043.','Order 2043: 820.20','Order 2043, price 410.10, total 820.20','Order 2043: 2 x 410.10 = 820.20','In March and May we had 3 orders with 1,741.00.','From January to March we had 4 orders with 2,241.95.','All 5 orders together are 2,942.75, and 3 of them with 1,341.70 are open.'],
      ['The largest order is 2043.','The largest order is 2043 with 900.25.','The two largest orders are 2042 and 2045.','Order 2043: 410.10','Order 2043, total 410.10','In March and May we had 4 orders with 1,741.00.','All 5 orders together are 1,341.70.','Orders 2041 and 2043 are open. Together they are 1,341.70.']],
    [three,['The two largest open orders are 2043 and 2041. Together they are 1,121.70.','3 open orders come to 1,341.70.'],['The two largest open orders are 2043 and 2044.','The two largest open orders are together 1,341.70.']],
    ['Write a note about everything except City.',['Without City there are 3 orders with 1,822.50.','All orders that are not from City:\n\n- 2045: 700.80'],['Without City there are 3 orders with 2,942.75.']]]){
    for(const x of right){const text=await seen(q,x+'\n\n'+more,file);assert.ok(x.split(/\n+/u).every(l=>text.includes(l)),q+'\n'+x+'\n'+text)}
    for(const x of wrong){const text=await seen(q,x+'\n\n'+more,file),last=x.split(/\n+|(?<=open\.) /u).at(-1);assert.ok(text.includes(more)&&!text.includes(last),q+'\n'+x+'\n'+text)}
  }
  // The largest rows come with their sum, and equal ones at the end are all there.
  const {ask}=conversation();assert.match((await ask('Which are the two largest orders that are not paid yet?',file)).content,/^The 2 rows with the largest “total” are together \*\*1,121\.70\*\*\. That is among 3 of 5 rows/)
  assert.match((await conversation().ask('What are the 3 largest invoices?',invoices)).content,/^The 4 rows .* are together \*\*[\d,.]+\*\*\. The last ones are equal, so these are 4 rows and not 3\./)
})
test('a long table leaves the model room for its answer, and the person learns what the model did not read',async()=>{
  // Every digit is one token. A Mac with little free memory has 8,192 for the request and the answer together, and what is too long is cut without a word.
  const tokens=s=>s.match(/\d|[a-z]+|[^\w\s]/giu).length,request=c=>c.asked.find(m=>['chat','writing'].includes(m.purpose)).messages.map(m=>m.content).join('\n')
  const rows=Array.from({length:150},(_,i)=>({id:'N-'+(7000+i),day:`2026-0${i%9+1}-1${i%7}`,who:i%25===24?1:[0,2,3][i%3],total:10000+i*137,paid:i%8>0}))
  const long={name:'long.csv',text:csv(['date','supplier','invoice','net','vat','total','paid'],rows.map(r=>[r.day,names[r.who][0],r.id,point(r.total-1700),point(1700),point(r.total),r.paid?'yes':'no']))}
  const some=conversation(writes('chat','Please look at the open ones first.')),{content}=await some.ask('Where could we save?',long),sent=request(some),kept=sent.split('\n').filter(l=>l.startsWith('│ 2026-')).length
  assert.ok(tokens(sent)<5800,'tokens: '+tokens(sent));assert.ok(sent.includes(grouped(sum(rows)))&&sent.trimEnd().endsWith('Where could we save?'),sent.slice(-300))
  assert.ok(kept>50&&kept<150&&sent.includes(`Only ${kept} of the 150 rows are shown here`),kept+'\n'+sent.slice(-900));assert.match(content,new RegExp(`could read only ${kept} of the 150 rows`))
  // The rows that the request is about stay, also the last ones. Then nothing is missing.
  const blue=conversation(writes('chat','Please look at the open ones first.')),answer=await blue.ask('Explain the invoices of Blue Water to my partner.',long)
  for(const r of rows.filter(r=>r.who===1))assert.ok(request(blue).includes(r.id),r.id)
  assert.ok(tokens(request(blue))<5800);assert.doesNotMatch(answer.all,/could read only/)
  const file=await conversation(writes('write','# Overview\n\nPlease look at the open ones first.')).ask('Write a Word report about this table.',long)
  assert.match(file.content,/could read only \d+ of the 150 rows/);assert.doesNotMatch(file.writing.body,/could read only/)
  // The addresses of the cells of a workbook cost more than what is in them. Without them all rows fit.
  const orders={name:'orders.xlsx',format:'xlsx',text:sheet('Orders',['Order','Date','Customer','City','Product','Quantity','Price','Total','Paid'],rows.slice(0,60).map((r,i)=>[r.id,r.day,names[r.who][0],'Haifa','Chair',i%9+1,'389.5',(i%9+1)*389.5+(i%5?'':i%9%2?'.0000000001':'0000000001'),r.paid?'TRUE':'FALSE']))}
  const book=conversation(writes('chat','Please look at the open ones first.')),whole=await book.ask('Where could we save?',orders)
  assert.ok(tokens(request(book))<5800,'tokens: '+tokens(request(book)));assert.doesNotMatch(whole.all,/could read only/)
  for(const r of rows.slice(0,60))assert.ok(request(book).includes(r.id),r.id)
})
test('the bank, the business and the reader of a text are no names of the table',async()=>{
  const bank=['Date,Description,Amount,Balance','2026-01-02,Client payment Alpha,900.00,1400.00','2026-01-10,Bank fee,-12.50,1387.50','2026-02-03,Rent office,-700.00,687.50','2026-02-10,Bank fee,-10.00,677.50']
  for(const question of ['How much money do we have in the bank?','How much is in the bank?'])assert.doesNotMatch(await says(question,...bank),/22\.50/,question)
  assert.match(await says('How much were the bank fees?',...bank),/is \*\*-22\.50\*\*/)
  assert.match(await says('How much was the rent?',...bank),/is \*\*-700\.00\*\*/)
  const note=await seen('Write a short note about this bank statement for my accountant.','The statement shows the ordinary work of a small business.\n\nThe largest expense was 700.00.\n\nThe largest expense was 900.00.\n\nThe total is 177.50.\n\nThe total is -22.50.',{name:'bank.csv',text:bank.join('\n')+'\n'})
  for(const x of ['expense was 700.00.','total is 177.50.'])assert.ok(note.includes(x),x+'\n'+note)
  for(const x of ['expense was 900.00.','total is -22.50.'])assert.ok(!note.includes(x),x+'\n'+note)
  const costs=['Date,Category,Supplier,Amount','2026-01-05,Rent,City Homes,1200.00','2026-01-08,Accountant,Levi & Co,350.00','2026-01-15,Business cards,PrintHub,90.00']
  assert.doesNotMatch(await says('How much are our business expenses?',...costs),/\*\*90\.00\*\*/)
  assert.match(await says('How much did the business cards cost?',...costs),/is \*\*90\.00\*\*/)
  const file={name:'costs.csv',text:costs.join('\n')+'\n'},start='The table shows the ordinary work of a small business, one line for every payment.'
  for(const request of ['Write a short summary of this table for my accountant.','Summarize this file for my business partner.']){
    const text=await seen(request,start+'\n\nThe total is 1,640.00.\n\nThe table has 1 row.',file)
    assert.ok(text.includes('The total is 1,640.00.'),request+'\n'+text);assert.ok(!text.includes('has 1 row.'),request+'\n'+text)
  }
  const own=await seen('Write a note about the accountant costs.',start+'\n\nThe accountant cost 350.00.',file)
  assert.ok(own.includes('The accountant cost 350.00.'),own)
})
test('no duplicates stands in a text only when there are none, and no issues never',async()=>{
  const twice=['Date,Customer,Total','2026-01-02,Alpha,20.00','2026-01-03,Beta,30.00','2026-01-03,Beta,30.00','2026-02-05,Gamma,45.00','2026-02-07,Alpha,60.00'],once=twice.filter((_,i)=>i!==3)
  for(const [lines,right,wrong] of [[twice,[],['There are no duplicates.','No row is listed twice.','No issues were found during the check.','The review showed no problems.']],[once,['There are no duplicates.'],['No issues were found during the check.']]]){
    const text=await seen('Explain this table to my partner in simple words.',['Here is what the table says, one line for every sale of this year.',...right,...wrong,'Please check the prices once more.'].join('\n\n'),{name:'sales.csv',text:lines.join('\n')+'\n'})
    for(const x of [...right,'Please check the prices once more.'])assert.ok(text.includes(x),x+'\n'+text)
    for(const x of wrong)assert.ok(!text.includes(x),x+'\n'+text)
  }
})
test('open and overdue are two things when the table says so',async()=>{
  const file={name:'work.csv',text:'Invoice,Customer,Total,Status\nA-1,Alpha,100.00,Paid\nA-2,Beta,250.00,Open\nA-3,Beta,400.00,Overdue\nA-4,Gamma,120.00,Open\n'}
  const right=['The overdue invoices add up to 400.00.','The open invoices add up to 370.00.','Two invoices are open and one is overdue.','Three invoices are not paid, together 770.00.'],wrong=['The overdue invoices add up to 770.00.','The open invoices add up to 400.00.']
  const text=await seen('Explain this table to my partner in simple words.',['The table shows the ordinary work of a small business, one line for every invoice.',...right,...wrong].join('\n\n'),file)
  for(const x of right)assert.ok(text.includes(x),x+'\n'+text)
  for(const x of wrong)assert.ok(!text.includes(x),x+'\n'+text)
})
test('a payment reminder keeps its due dates and deadlines, and a day in May is one day',async()=>{
  const lines=['Invoice,Date,Due date,Client,Total,Status','A-301,05/01/2026,19/01/2026,Green Valley,1200.00,Paid','A-307,13/04/2026,27/04/2026,Green Valley,648.00,Open','A-324,20/05/2026,20/06/2026,Green Valley,2772.00,Overdue','A-330,28/05/2026,28/06/2026,Harbor,500.00,Open'],file={name:'client-invoices.csv',text:lines.join('\n')+'\n'}
  for(const [question,right,wrong] of [
    ['Write a letter to Green Valley about the open invoices.',['Invoice A-324 of 2,772.00 was due on 20 June 2026.','- Invoice A-307, due 27/04/2026: 648.00','Please transfer 3,420.00 no later than 15 January 2027.','As of 27 December 2026 you still owe us 3,420.00.'],
      ['Invoice A-324 of 2,772.00 was due on 20 May 2026.','- Invoice A-307, due 20/06/2026: 648.00','Please transfer 3,240.00 no later than 15 January 2027.']],
    ['Explain this table to my partner in simple words.',['Invoice A-301, due 19/01/2026, was 1,200.00.','Until 30 April 2026 we invoiced 1,848.00.','The invoices due in June 2026 come to 3,272.00.'],
      ['Until May 2026 we invoiced 3,272.00.','The invoices due in May 2026 come to 3,272.00.']]]){
    const text=await seen(question,['Here is what the table says, one line for every invoice of this year.',...right,...wrong,'Please tell me when something is missing.'].join('\n\n'),file)
    for(const x of right)assert.ok(text.includes(x),x+'\n'+text)
    for(const x of wrong)assert.ok(!text.includes(x),x+'\n'+text)
  }
  for(const [question,sum] of [['How much did we invoice on 20 May 2026?','2,772'],['How much did we invoice from 1 May to 20 May 2026?','2,772'],['How much was due on 20 June 2026?','2,772'],['How much was invoiced in May?','3,272'],['Total May','3,272'],['How much did we invoice on May 20?','2,772'],['How much do we have to pay by 20 June 2026?','3,420'],['How much do we still have to pay for April?','648']])assert.ok((await says(question,...lines)).includes('**'+sum+'.00**'),question)
  // לשלם ביוני is about the due dates, לשלם על יוני about the invoices of June.
  const bills=['חשבונית,תאריך,תאריך פירעון,לקוח,סכום,שולם','501,05/04/2026,05/05/2026,אלון,1200,כן','502,20/05/2026,20/06/2026,ברק,800,לא','503,21/05/2026,22/06/2026,אלון,150,לא','504,03/06/2026,03/07/2026,גל,650,לא']
  for(const [question,sum] of [['כמה צריך לשלם ביוני?','950'],['כמה צריך לשלם ביולי?','650'],['כמה עוד צריך לשלם על מאי?','950'],['כמה נשאר לשלם על יוני?','650'],['כמה צריך לשלם על החשבוניות של מאי?','950'],['כמה נשאר לשלם ממאי?','1,600']])assert.ok((await says(question,...bills)).includes('**'+sum+'**'),question)
})
test('a question about overdue invoices is only about these, and open can mean them too',async()=>{
  for(const [head,...cases] of [
    [['Invoice,Customer,Total,Status','A-1,Alpha,100.00,Paid','A-2,Beta,250.00,Open','A-3,Beta,400.00,Overdue','A-4,Gamma,120.00,Open'],
      ['How much is overdue?',/is \*\*400\.00\*\*.+“Status” is “Overdue”/],['How much is overdue and not paid yet?',/is \*\*400\.00\*\*/],['How much is open but not overdue?',/is \*\*370\.00\*\*/],['How much is not paid yet?',/is \*\*770\.00\*\*/],
      ['How much is open?',/is \*\*770\.00\*\*.+“Open” alone: \*\*2\*\* rows, together \*\*370\.00\*\*/],['How much is open or overdue?',/is \*\*770\.00\*\*/],['How much does Beta still owe us?',/is \*\*650\.00\*\*/],
      ['Total per status',/\| Overdue \| 400\.00 \| 1 \|/],['How many invoices are paid, open and overdue?',/one of them at a time/]],
    [['חשבונית,לקוח,סכום,סטטוס','A-1,אלון,100.00,שולם','A-2,ברק,250.00,פתוח','A-3,ברק,400.00,באיחור','A-4,גל,120.00,פתוח'],
      ['כמה באיחור?',/הוא \*\*400\.00\*\*/],['כמה פתוח?',/הוא \*\*770\.00\*\*.+רק ״פתוח״: \*\*2\*\* שורות, ביחד \*\*370\.00\*\*/],['כמה עוד לא שולם?',/הוא \*\*770\.00\*\*/],['כמה פתוח אבל לא באיחור?',/הוא \*\*370\.00\*\*/],['כמה לפי סטטוס?',/\| באיחור \| 400\.00 \| 1 \|/]]])
    for(const [question,right] of cases)assert.match(await says(question,...head),right,question)
})
test('how much money there is, is the last balance and never a sum',async()=>{
  const bank=[['2026-01-02','Client Alpha','900.00','1400.00'],['2026-01-10','Bank fee','-12.50','1387.50'],['2026-02-03','Rent office','-700.00','687.50'],['2026-02-10','Bank fee','-10.00','677.50']].map(r=>r.join(',')),head='Date,Description,Amount,Balance'
  for(const question of ['How much money do we have?','How much money do we have in the bank?','How much is left in our account?','What is the current balance?','כמה כסף יש לנו בבנק?'])for(const rows of [bank,[...bank].reverse()]){
    const answer=await says(question,head,...rows)
    assert.match(answer,/\*\*677\.50\*\*/,question);assert.doesNotMatch(answer,/177\.50|22\.50|4,?152\.50/,question)
  }
  assert.match(await says('How much money did we have in January?',head,...bank),/\*\*1,?387\.50\*\*/)
  // Without a balance nobody can say it, and "bank" is not the bank fee or a supplier.
  for(const rows of [['Date,Description,Amount','2026-01-02,Client Alpha,900.00','2026-01-10,Bank fee,-12.50','2026-02-03,Rent office,-700.00'],['Date,Supplier,Amount','2026-01-02,Bank Harbor,40.00','2026-01-10,Alpha,12.50']])
    assert.doesNotMatch(await says('How much money do we have in the bank?',...rows),/\*\*/)
  assert.match(await says('What did we pay the bank?',head,...bank),/Do you mean “Bank fee”\?/)
})
test('a text about money that came in and went out keeps the right sentences',async()=>{
  const file={name:'bank.csv',text:['Date,Description,Amount,Balance','2026-01-02,Client Alpha,900.00,1400.00','2026-01-10,Bank fee,-12.50,1387.50','2026-02-03,Rent office,-700.00,687.50','2026-02-10,Bank fee,-10.00,677.50','2026-02-12,Client Beta,300.00,977.50'].join('\n')+'\n'}
  const right=['2 payments came in, together 1,200.00.','You spent 722.50 in 3 payments.','1,200.00 came in and 722.50 went out.','The largest expense was 700.00.','The last balance is 977.50.'],wrong=['2 payments came in, together 722.50.','You spent 1,200.00.','722.50 came in and 1,200.00 went out.','The largest expense was 900.00.','The last balance is 677.50.']
  const text=await seen('Explain this bank statement to my partner in simple words.',['The statement shows the ordinary work of a small business, one line for every payment.',...right,...wrong].join('\n\n'),file)
  for(const x of right)assert.ok(text.includes(x),x+'\n'+text)
  for(const x of wrong)assert.ok(!text.includes(x),x+'\n'+text)
})
test('a credit note is no money that went out, and balances of two accounts are never added up',async()=>{
  const list=['Invoice,Date,Customer,Amount,Paid','B-1,2026-01-05,Alpha,100.00,yes','B-2,2026-01-09,Beta,250.00,yes','B-3,2026-02-11,Beta,-50.00,yes','B-4,2026-02-12,Gamma,300.00,no','B-5,2026-03-01,Alpha,-20.00,no','B-6,2026-03-04,Gamma,60.00,no']
  assert.match(await says('How much did we sell?',...list),/is \*\*640\.00\*\*/)
  assert.match(await says('How much is paid?',...list),/is \*\*300\.00\*\*/)
  assert.match(await says('What is our revenue?',...list),/\*\*640\.00\*\*/)
  assert.match(await says('How much did we receive?',...list),/did not understand “receive”/)
  const two=['Date,Account,Description,Amount,Balance','2026-01-02,Main,Client,900.00,1400.00','2026-01-03,Savings,Interest,10.00,5010.00','2026-01-10,Main,Fee,-12.50,1387.50','2026-02-03,Main,Rent,-700.00,687.50','2026-02-04,Savings,Interest,10.00,5020.00','2026-02-10,Main,Fee,-10.00,677.50']
  assert.match(await says('What is the balance of the Savings account?',...two),/\*\*5,020\.00\*\*/)
  for(const question of ['What is the total balance?','What is the balance of the Main account?','How much money do we have?'])assert.doesNotMatch(await says(question,...two),/14,?182\.50|4,?152\.50/,question)
  for(const [lines,right,wrong] of [[list,['Three invoices are paid, together 300.00.','Three rows are not paid yet, together 340.00.','Our revenue is 640.00.','They still have to pay 340.00.','Gamma still owes us 360.00.'],['Three invoices are paid, together 350.00.','Our revenue is 710.00.','They still have to pay 640.00.','Gamma still owes us 300.00.']],[two,['The balance of the Savings account is 5,020.00.'],['The balance of the Savings account is 10,030.00.','All balances together are 14,182.50.']]]){
    const text=await seen('Explain this table to my partner in simple words.',['Here is what the table says, one line for every row of this year.',...right,...wrong,'Please tell me when something is missing.'].join('\n\n'),{name:'list.csv',text:lines.join('\n')+'\n'})
    for(const x of right)assert.ok(text.includes(x),x+'\n'+text)
    for(const x of wrong)assert.ok(!text.includes(x),x+'\n'+text)
  }
})
test('a short name in capitals is a name, also when the table writes it in another way or does not know it',async()=>{
  const land=name=>['Date,Customer,Country,Amount','2026-01-05,Nora Hill,'+name+',500.00','2026-01-09,J. Park,Germany,300.00','2026-02-11,Kim & Sons,'+name+',250.00','2026-02-20,Lotte Bos,Netherlands,900.00']
  const says=async(question,lines)=>(await conversation().ask(question,{name:'2026.csv',text:lines.join('\n')+'\n'})).content
  for(const name of ['US','USA','U.S.','United States'])for(const question of ['How much did we sell in the US?','How much did US customers buy?','How much came from the U.S.?','How much did we sell in the us?','How much did we sell in the “US”?','HOW MUCH DID WE SELL IN THE US?','כמה מכרנו ב-US?'])
    assert.match(await says(question,land(name)),/\*\*750\.00\*\*/,name+' '+question)
  const team=name=>['Date,Department,Amount','2026-01-05,'+name+',1200.00','2026-01-09,Sales,300.00','2026-02-11,'+name+',250.00','2026-02-20,Office,90.00']
  for(const name of ['IT','IT support','Information technology'])for(const question of ['How much did IT spend?','How much did we spend on IT?','What is the total for the IT?'])
    assert.match(await says(question,team(name)),/\*\*1,450\.00\*\*/,name+' '+question)
  // Nothing in the table has this name, or two things have it: no number.
  for(const [question,word,lines] of [['How much did we sell in the US?','US',team('Law')],['How much came from US customers?','US',['Date,Customer,Amount','2026-01-05,Nora Hill,500.00','2026-01-09,J. Park,300.00']],['How much did IT spend?','IT',team('Law')],['How much did we sell in BE?','BE',land('Belgium')],
    ['How much did IT spend?','IT',[...team('IT support'),'2026-02-21,IT hardware,70.00']]]){
    const text=await says(question,lines)
    assert.ok(text.startsWith('I did not understand “'+word+'” here'),question+' '+text)
  }
  // The small words stay small words, also in a sentence in capitals, and a dollar is no country.
  for(const question of ['How much is it?','Give us the total.','How much is it all together?','HOW MUCH IS IT ALL TOGETHER?','OK, what is the total?','How much did we sell in US dollars?','Tell me the total in US$.'])
    assert.match(await says(question,['Date,Customer,Amount','2026-01-05,Nora Hill,$500.00','2026-01-09,J. Park,$300.00']),/\*\*\$800\.00\*\*/,question)
})
test('an everyday word that is a name is never forgotten, also when the table writes it longer or not at all',async()=>{
  const sold=name=>['Date,Customer,Amount','2026-01-05,'+name+',500','2026-01-09,Germany,300','2026-02-11,'+name+',250']
  for(const [name,...questions] of [['Will Smith','How much did Will buy?','What is Will\'s total?','How much did Will Smith buy?'],['Bill Harris','How much came from Bill?'],['Max Weber','How much did Max buy in total?'],['Exact Software','How much came from Exact?']])
    for(const question of questions)assert.match(await says(question,...sold(name)),/is \*\*750\*\*/,question)
  for(const [question,word] of [['How much did Will buy?','Will'],['How much came from Max?','Max']])
    assert.ok((await says(question,...sold('Alpha'))).startsWith('I did not understand “'+word+'” here'),question)
  // Two of them: the person says which one.
  assert.doesNotMatch(await says('How much did Will buy?',...sold('Will Smith'),'2026-03-01,Will Jones,40'),/\*\*/)
  for(const question of ['How much is it in total?','How much did they pay us?','Give us the total.','HOW MUCH IS IT IN TOTAL?','What is the sum of Total?'])assert.match(await says(question,...sold('Total cleaning')),/is \*\*1,050\*\*/,question)
  const hebrew=name=>['תאריך,לקוח,סכום','2026-01-05,'+name+',500','2026-01-09,דנה לוי,300','2026-02-11,'+name+',250']
  for(const [name,...questions] of [['שלי כהן','כמה קנתה שלי?','כמה שלי קנתה?','כמה קנתה שלי כהן?'],['שלי','כמה קנתה שלי?'],['לי כהן','כמה קנתה לי?']])for(const question of questions)assert.match(await says(question,...hebrew(name)),/\*\*750\*\*/,question)
  // Here it is no name.
  for(const question of ['כמה יצא לי ביחד?','תן לי את הסכום'])assert.match(await says(question,...hebrew('שלי כהן')),/\*\*1,050\*\*/,question)
})
test('the rows say whether a minus is a cost or a credit note, and without a word about it there is no number',async()=>{
  const plus=['2026-01-05,Alpha,1000','2026-01-09,Beta,500','2026-01-15,Gamma,300'],more=['2026-01-20,Alpha,200','2026-01-22,Beta,100']
  for(const [head,rows,spent,most,earned] of [
    // A cash book, also with a column of customers or invoices.
    ['Date,Customer,Amount,Description',[...plus.map(r=>r+',Payment'),'2026-01-12,,-700,Rent','2026-01-21,,-10,Bank fee'],'-710','-700','1,800'],
    ['Date,Customer,Amount',[...plus,'2026-01-12,City Homes,-700','2026-01-21,City Power,-90'],'-790','-700','1,800'],
    ['Date,Customer,Amount,Description',[...plus.map(r=>r+',Payment'),...more.map(r=>r+',Payment'),'2026-01-12,,-700,Rent'],'-700','-700','2,100'],
    ['Date,Customer,Amount,Balance',['2026-01-05,Alpha,1000,1000','2026-01-09,Alpha,500,1500','2026-01-10,Beta,500,2000','2026-01-11,Beta,500,2500','2026-01-12,Alpha,-700,1800'],'-700','-700'],
    // The small cash of an employee, and payments in both directions.
    ['Date,Employee,Description,Amount',['2026-01-05,Dana,From the bank,500','2026-01-06,Dana,Taxi,-30','2026-01-07,Dana,Coffee,-12'],'-42','-30'],
    ['Date,Invoice,Name,Description,Amount',['2026-01-05,R-1,Alpha,Payment,1000','2026-01-12,E-7,Landlord,Payment,-700','2026-01-15,R-2,Beta,Payment,500'],'-700','-700'],
    // Invoices of suppliers and costs with a credit note.
    ['Date,Supplier,Amount',[...plus,'2026-01-12,Beta,-50','2026-01-21,Alpha,-20'],'1,730','1,000'],
    ['Date,Supplier,Amount',[...plus,...more,'2026-01-21,Delta,-20'],'2,080','1,000'],
    ['Date,Description,Amount',[...plus,'2026-01-12,Refund flight,-200'],'1,600','1,000'],
    ['Date,Customer,Amount',[...plus,'2026-01-12,Beta,-50','2026-01-21,Alpha,-20'],'1,730','1,000','1,730'],
    // An order that a new customer cancelled, and a credit note without a customer.
    ['Date,Customer,Amount',[...plus,...more,'2026-01-23,Sigma,-80'],'2,020','1,000','2,020'],
    ['Date,Invoice,Description,Amount',['2026-01-05,A-1,Design,500','2026-01-06,A-2,Hosting,200','2026-01-07,A-3,Design,300','2026-01-08,A-4,Hosting,200','2026-01-09,A-5,Design,-50'],'1,150','500']]){
    const has=async(question,sum)=>{const text=await says(question,head,...rows);assert.ok(text.includes('**'+sum+'**'),[question,head,sum,text].join('\n'))}
    await has('How much did we spend?',spent)
    await has('What was our biggest expense?',most)
    if(earned)await has('How much did we earn?',earned)
  }
  const hebrew=['תאריך,תיאור,סכום','05/01/2026,לקוח אלון,1000','09/01/2026,לקוח ברק,500','15/01/2026,לקוח גל,300','20/01/2026,לקוח דן,200','22/01/2026,לקוח הדס,100']
  assert.match(await says('כמה הוצאנו?',...hebrew,'23/01/2026,החזר על טיסה,-200'),/\*\*1,900\*\*/)
  // A minus and no word about it: a cost in a cash book, or a correction in a list of costs. The name of the file can say which.
  const called=async(name,question,...lines)=>(await conversation().ask(question,{name,text:lines.join('\n')+'\n'})).content
  for(const [head,minus,all] of [['Description','Rent,-700','1,400'],['Item','Rent,-700','1,400'],['Description','Adjustment,-20','2,080'],['Description','Discount Bank,-7','2,093']]){
    const lines=['Date,'+head+',Amount',...plus,...more,'2026-01-12,'+minus]
    for(const question of ['How much did we spend?','What was our biggest expense?','How much did we earn?','How many expenses are over 100?'])assert.match(await says(question,...lines),/^Some amounts in this table are below zero, and I cannot tell whether these are costs or corrections\. [^\d]+$/,question+' '+minus)
    assert.ok((await says('What is the total?',...lines)).includes('**'+all+'**'),minus)
    assert.ok((await says('What is the sum of the amounts below zero?',...lines)).includes('**'+minus.split(',')[1]+'**'),minus)
    assert.ok((await called('cash book.csv','How much did we spend?',...lines)).includes('**'+minus.split(',')[1]+'**'),minus)
    assert.ok((await called('expenses.csv','How much did we spend?',...lines)).includes('**'+all+'**'),minus)
  }
  const both=['Date,Description,Amount','2026-01-05,Monday,300','2026-01-06,Tuesday,250','2026-01-07,Refund,-40','2026-01-08,Rent,-700']
  assert.match(await says('How much did we spend?',...both),/^Some amounts in this table are below zero/)
  assert.match(await called('cash 2026.csv','How much did we spend?',...both),/\*\*-740\*\*/)
  assert.ok((await called('sales 2026.csv','How much did we sell?','Date,Product,Amount',...plus,...more,'2026-01-12,Vase,-25')).includes('**2,075**'))
  // In a list of invoices "Balance" is what is still open.
  assert.ok((await says('What is our revenue?','Invoice,Date,Customer,Amount,Balance','B-1,2026-01-05,Alpha,1000,0','B-2,2026-01-09,Beta,500,500','B-3,2026-01-12,Beta,-50,0','B-4,2026-01-15,Gamma,300,300','B-5,2026-01-20,Alpha,200,0','B-6,2026-01-22,Beta,100,100')).includes('**2,050**'))
  // Who bought from us paid us, and who got money from us was paid by us.
  const sides=['Date,Customer,Amount',...plus,'2026-01-12,City Homes,-700','2026-01-21,City Power,-90']
  for(const [question,who] of [['Who bought the most from us?','**Alpha**: 1,000'],['Who got the most money from us?','**City Homes**: -700'],['Who received the most from us?','**City Homes**: -700'],['Who did we pay the most?','**City Homes**: -700']])assert.ok((await says(question,...sides)).startsWith(who),question)
  const loan=[...hebrew,'23/01/2026,החזר הלוואה,-700']
  assert.match(await says('כמה הוצאנו?',...loan),/^חלק מהסכומים בטבלה הזאת הם מתחת לאפס[^\d]+$/)
  assert.match(await says('מה סכום השורות שמתחת לאפס?',...loan),/-700/)
  assert.match(await called('תזרים.csv','כמה הוצאנו?',...loan),/-700/)
})
test('what came back or was cancelled is not sold, and a total says that it is in there',async()=>{
  const back=['Date,Customer,Type,Amount','2026-01-05,Dana,Sale,240','2026-01-09,Dana,Return,90','2026-02-11,Tom,Sale,45','2026-02-14,Ruth,Sale,60']
  for(const [question,right] of [['How much did we sell?','345'],['How much did we sell in January?','240'],['What is our revenue?','345'],['How much did Dana buy?','240']]){
    const answer=await says(question,...back)
    assert.ok(answer.startsWith(`The sum of “Amount” is **${right}**.`)&&answer.includes('“Type” is not “Return”'),question+'\n'+answer)
  }
  assert.match(await says('How many orders did Dana buy?',...back),/^\*\*1\*\* of 4 rows, where “Customer” is “Dana” and “Type” is not “Return”/)
  assert.match(await says('What is the total?',...back),/is \*\*435\*\*\. All 4 rows were counted\.\n+“Type” says “Sale” and “Return”, and all of them are added up here\./)
  assert.match(await says('How much did we sell per type?',...back),/90/)
  // Counting goes the same way, as long as it is about sold and not about received.
  assert.match(await says('How many did we sell?',...back),/\*\*3\*\* of 4 rows, where “Type” is not “Return”/)
  assert.match(await says('Which customers bought from us?','Date,Customer,Status,Amount','2026-01-05,Dana,Completed,240','2026-01-09,Tom,Cancelled,90','2026-02-11,Ruth,Pending,45'),/\*\*2\*\* different entries in “Customer”: Dana and Ruth\./)
  assert.match(await says('How many orders are there?','Date,Order,Status,Amount','2026-01-05,A1,Completed,240','2026-01-09,A2,Cancelled,90'),/The table has \*\*2\*\* rows/)
  const papers=['תאריך,סוג מסמך,סכום','05/01/2026,חשבונית,240','09/01/2026,חשבונית זיכוי,90','11/02/2026,חשבונית,45']
  assert.match(await says('כמה מכרנו?',...papers),/הוא \*\*285\*\*.*אינו ״חשבונית זיכוי״/)
  const orders=['Date,Status,Amount','2026-01-05,Completed,240','2026-01-09,Cancelled,90','2026-02-11,Pending,45']
  assert.match(await says('How much did we sell?',...orders),/is \*\*285\*\*.*“Status” is not “Cancelled”/)
  assert.match(await says('How much did we sell?','Date,Type,Amount','2026-01-05,Sale,240','2026-01-09,Return,90','2026-02-11,,45'),/is \*\*285\*\*\. That is 2 of 3 rows/)
  // A ticket is no return, a subscription was paid before somebody cancelled it, and a credit note with a minus makes the sum right by itself.
  assert.match(await says('How much did we sell?','Date,Status,Amount','2026-01-05,Active,240','2026-01-09,Cancelled,90'),/is \*\*330\*\*\. All 2 rows/)
  assert.match(await says('How much did we spend?','Date,Ticket,Amount','2026-01-05,One way,240','2026-01-09,Return,90'),/is \*\*330\*\*\. All 2 rows/)
  assert.match(await says('How much did we sell?','Date,Type,Amount','2026-01-05,Invoice,240','2026-01-09,Credit note,-90','2026-02-11,Invoice,60','2026-02-12,Invoice,20','2026-02-13,Invoice,10'),/is \*\*240\*\*\. All 5 rows were counted\.$/m)
})
test('a letter about some rows gets no figure of the others',async()=>{
  const question='Write a short email to Blue Water about the invoices that are not paid. I am Dana.',mine=open.find(r=>r.who===1),other=open.find(r=>r.who===0)
  const letter=(list,more='')=>`Dear Blue Water team,\n\nPlease send us a copy of your open invoice for our records.${more}\n\nThis is still open:\n${list.map(r=>'- '+r.id+': '+grouped(r.total)).join('\n')}\n\nBest regards,\nDana`
  const text=await seen(question,letter([mine,other],' All open invoices together are '+total+'.'))
  assert.ok(text.includes(mine.id+': '+grouped(mine.total))&&text.includes('Please send us a copy'),text)
  assert.ok(!text.includes(other.id)&&!text.includes(total),text)
  // The line above a list goes when nothing of the list is left.
  const none=await seen(question,letter([other]))
  assert.ok(none.includes('Please send us a copy')&&!none.includes('This is still open'),none)
})
test('a name in the letters of another language is the one of the table, and who writes is no condition',async()=>{
  const staff={name:'costs.csv',text:'date,employee,what,total,paid\n2026-01-05,Dana,Taxi,100.50,no\n2026-01-09,Tom,Hotel,200.25,no\n2026-02-03,Dana,Lunch,30.00,yes\n2026-02-11,Tom,Paper,40.00,yes\n'}
  const he=sum=>`שלום דנה,\n\nההוצאות הפתוחות שלך עדיין ממתינות לאישור, ביחד ${sum}. אפשר לשלוח לי את הקבלות השבוע?\n\nבברכה,\nתום`,en=sum=>`Hi Dana,\n\nYour open expenses are still waiting, together ${sum}. Can you send me the receipts this week?\n\nBest regards,\nTom`
  for(const [question,text] of [['תכתוב תזכורת לדנה על ההוצאות הפתוחות שלה. אני תום.',he],['Write a reminder to Dana about her open expenses. I am Tom.',en]]){
    assert.ok((await seen(question,text('100.50'),staff)).includes('100.50'),question)
    assert.ok(!(await seen(question,text('300.75'),staff)).includes('300.75'),question)
  }
})
const lines=(...rows)=>({name:'offer.csv',text:rows.join('\n')+'\n'}),goods=['Desk,800.00','Chair,450.50','Lamp,205.00']
/** What the program answers alone: no model is there. */
const alone=async(question,file)=>(await conversation().ask(question,file)).content
test('the total is found under every usual name, and what was paid takes nothing off it',async()=>{
  for(const name of ['Altogether','In total','Order total','Final price','Overall','Invoice amount','Gesamt','Montant total','בסך הכל','מחיר סופי','סכום כולל']){
    const he=/[א-ת]/.test(name),text=await alone(he?'מה הסכום הכולל?':'What is the total?',lines('Item,Amount',...goods,name+',1455.50'))
    assert.ok(text.includes('1,455.50')&&!text.includes('2,911.00'),name+'\n'+text)
  }
  const work=['Work,Cost','Paint,300.50','Brushes,45.25','Painting,620.00','Sum,965.75','Tax 20%,193.15']
  for(const name of ['Altogether','Final price','Order total'])assert.ok((await alone('What is the total?',lines(...work,name+',1158.90'))).startsWith(`“${name}” is **1,158.90**`),name)
  for(const [paid,rest] of [['Paid','Balance due'],['Less deposit','Still to pay'],['Prepaid','Rest'],['Payment received','Outstanding']])for(const minus of ['','-']){
    const file=lines('Item,Amount',...goods,'Total,1455.50',paid+','+minus+'500.00',rest+',955.50'),text=await alone('What is the total?',file)
    assert.equal(text.match(/\*\*([\d,.]+)\*\*/)?.[1],'1,455.50',paid+minus+'\n'+text)
    const open=await alone('How much is paid?',file);assert.ok(open.includes(paid)&&open.includes('500.00')&&!open.includes('1,955.50'),open)
  }
  for(const rest of ['יתר','יתרה לתשלום','נותר']){
    const text=await alone('מה הסכום הכולל?',lines('תיאור,סכום','שולחן,800.00','כיסא,450.50','מנורה,205.00','"סה""כ",1455.50','שולם,-500.00',rest+',955.50'))
    assert.equal(text.match(/\*\*([\d,.]+)\*\*/)?.[1],'1,455.50',rest+'\n'+text)
  }
  // A small number is the sum of the others by chance.
  assert.ok((await alone('What is the total?',lines('Item,Amount','Pens,2','Paper,3','Tape,1','Clips,6'))).includes('**12**'))
})
test('the amount of a list is its fee or its price, not the hours or the price per guest',async()=>{
  const jobs=await alone('What is the total?',lines('Job,Hours,Rate,Fee','Design,10,70.00,700.00','Cards,4,45.00,180.00','Banner,6,52.50,315.00'))
  assert.ok(jobs.includes('**1,195.00**'),jobs)
  const food=await alone('What is the total?',lines('Service,Guests,Price per guest,Price','Lunch,40,21.00,840.00','Drinks,40,6.50,260.00','Waiters,,,300.00'))
  assert.ok(food.includes('**1,400.00**'),food)
})
test('a text about an offer keeps the lines below the list apart, each by its own name',async()=>{
  const more='Please call us before Friday if something is not clear.',check=async(file,right,wrong,question='Write a letter to our customer about this.')=>{
    for(const x of right){const text=await seen(question,x+'\n\n'+more,file);assert.ok(text.includes(x),'cut: '+x+'\n'+text)}
    for(const x of wrong){const text=await seen(question,x+'\n\n'+more,file);assert.ok(text.includes(more)&&!text.includes(x),'shown: '+x+'\n'+text)}
  }
  await check(lines('Work,Cost','Paint,300.50','Brushes,45.25','Painting,620.00','Sum,965.75','Tax 20%,193.15','Altogether,1158.90'),
    ['The total cost is 1,158.90.','The work will cost 1,158.90.','The total cost is 1,158.90, and the biggest part is Painting at 620.00.','The total cost is 965.75 plus 193.15 tax.','965.75 + 193.15 = 1,158.90'],
    ['The total cost is 965.75.','The work will cost 965.75.','The total cost is 965.75, and the biggest part is Painting at 620.00.','The total cost is 1,158.90 plus 193.15 tax.','965.75 + 193.15 = 1,185.90','All amounts have been verified against the table.'])
  await check(lines('Job,Hours,Rate,Fee','Design,10,70.00,700.00','Cards,4,45.00,180.00','Banner,6,52.50,315.00','Subtotal,,,1195.00','Rebate 10%,,,-119.50','Total excl. VAT,,,1075.50','VAT 18%,,,193.59','Total incl. VAT,,,1269.09','Already paid,,,500.00','Still to pay,,,769.09'),
    ['Total excl. VAT: 1,075.50','VAT 18%: 193.59','Total incl. VAT: 1,269.09','18% of 1,075.50 is 193.59.','The VAT is 193.59, which is 18% of 1,075.50.','- Total incl. VAT, 1,269.09','What is left to pay is 769.09.','- Subtotal: 1,195.00\n- Rebate 10%: -119.50'],
    ['Total excl. VAT: 1,195.00','Total incl. VAT: 1,075.50','Subtotal: 1,075.50','VAT 18%: 119.50','18% of 1,075.50 is 215.10.','The VAT is 193.59, which is 18% of 1,195.00.','- Total incl. VAT, 1,075.50','What is left to pay is 1,269.09.','- Subtotal: 119.50\n- Rebate 10%: -1,195.00'])
  await check(lines('תיאור,סכום','ייעוץ,700.00','עיצוב,180.00','שלט,315.00','"סה""כ ביניים",1195.00','הנחה 10%,-119.50','"מע""מ 18%",193.59','"סה""כ לתשלום",1269.09','שולם עד היום,500.00','יתרה,769.09'),
    ['סה"כ לתשלום: 1,269.09','הסכום הכולל הוא 1,269.09, מתוכו שולמו 500.00 ונותרו לתשלום 769.09.','היתרה היא 769.09.','סה"כ ביניים: 1,195.00','מתוך הסכום הכולל שולם סכום של 500.00.','לאחר הוספת מע"מ, הסכום הכולל הוא 1,269.09.'],
    ['סה"כ לתשלום: 769.09','הסכום הכולל הוא 769.09, מתוכו שולמו 500.00 ונותרו לתשלום 1,269.09.','היתרה היא 1,269.09.','סה"כ ביניים: 1,269.09','מתוך הסכום הכולל שולם סכום של 1,269.09.','לאחר הוספת מע"מ, הסכום הכולל הוא 769.09.','ייתכן ש-193.59 הוא חישוב שגוי.'],'תכתוב מכתב ללקוח על החשבון הזה.')
})
test('nobody says that the tax is right, unless the program has checked it',async()=>{
  const more='Please ask me when something is not clear.',claims={en:['The tax is calculated correctly.','The tax is not calculated correctly.','All amounts are correct.','The total is correct.'],he:['המע"מ חושב נכון.','המע"מ לא חושב נכון.','כל הסכומים נכונים.','הסכום הסופי נכון.']}
  for(const right of [true,false])for(const he of [false,true]){
    const file=he?lines('תיאור,סכום','ייעוץ,700.00','עיצוב,180.00','"סה""כ ביניים",880.00','"מע""מ 18%",'+(right?'158.40':'185.40'),'"סה""כ לתשלום",'+(right?'1038.40':'1065.40')):lines('Job,Fee','Design,700.00','Cards,180.00','Subtotal,880.00','Tax 18%,'+(right?'158.40':'185.40'),'Total,'+(right?'1038.40':'1065.40'))
    const list=claims[he?'he':'en'],text=await seen(he?'תסביר לי את החשבון הזה.':'Explain this bill to me.',list.join('\n\n')+'\n\n'+more,file)
    assert.deepEqual(list.map(x=>text.includes(x)),[right,!right,false,false],text)
  }
})
test('a number of guests, a row number and a number of items are no amounts',async()=>{
  const file=lines('Service,Guests,Price per guest,Price','Lunch,40,21.00,840.00','Drinks,40,6.50,260.00','Waiters,,,300.00','Total,,,1400.00'),question='Write an offer for the party based on this table.',more='Please tell us before Friday.'
  for(const x of ['The offer is for 40 guests.','It is based on a guest count of 40.','Lunch for 40 guests: 840.00','The largest price is 840.00 for Lunch, and the smallest is 260.00 for Drinks, across the three items.','The highest amount is 840.00 (row 2).'])assert.ok((await seen(question,x+'\n\n'+more,file)).includes(x),x)
  for(const x of ['The offer is for 41 guests.','It is based on a guest count of 80.','Drinks for 40 guests: 840.00','The highest amount is 840.00 (row 3).'])assert.ok(!(await seen(question,x+'\n\n'+more,file)).includes(x),x)
})
test('a request for a list is written by the model, when the program cannot answer it completely',async()=>{
  const file=lines('Job,Hours,Rate,Fee','Design,10,70.00,700.00','Cards,4,45.00,180.00','Total,,,880.00'),he=lines('תיאור,סכום','ייעוץ,700.00','עיצוב,180.00','"סה""כ",880.00')
  for(const [question,text,f] of [['Make a list of all jobs and fees with the total at the end.','- Design: 700.00\n- Cards: 180.00\n- Total: 880.00',file],['תעשה רשימה של כל הסעיפים והסכומים עם הסיכום בסוף.','- ייעוץ: 700.00\n- עיצוב: 180.00\n- סה"כ: 880.00',he]]){
    const {ask,asked}=conversation(writes('chat',text)),{all}=await ask(question,f)
    assert.ok(asked.some(m=>m.purpose==='chat')&&all.includes(text.split('\n')[2]),all)
  }
  const bad=await seen('Make a list of all jobs and fees with the total at the end.','- Design: 700.00\n- Cards: 180.00\n- Total: 980.00',file)
  assert.ok(bad.includes('880.00')&&!bad.includes('980.00'),bad)
})
const hotels=['Hotel,Price,Nights','Astoria,120.00,3','Bristol,95.50,2','Central,80.00,5'],months=['Month,Income,Expenses','January,5000.00,3200.50','February,5100.00,2900.00','March,4800.00,3500.00'],monthsHe=['חודש,הכנסות,הוצאות','ינואר,5000.00,3200.50','פברואר,5100.00,2900.00']
test('the total is an amount, and never a measure or an extra beside it',async()=>{
  for(const [question,name,sum,...rows] of [
    ['How much did I spend?','Price','182.40','Product,Price,Rating','Mug,12.50,4.5','Lamp,49.90,4.1','Rug,120.00,3.9'],['What is the total?','Price','22.40','Book,Price,Pages','Emma,9.90,474','Dune,12.50,612'],
    ['What is the total?','Price','390,000.00','Flat,Price,Rooms','Oak Street,180000.00,3','Hill Road,210000.00,4'],
    ['How much is it in total?','Amount','99.80','Item,Amount,Discount','Bag,59.90,5.00','Hat,39.90,0.00']])
    assert.match(await says(question,...rows),new RegExp(`“${name}” is \\*\\*${escaped(sum)}\\*\\*`),rows[0])
  assert.match(await says('כמה הוצאתי?','מוצר,מחיר,דירוג','ספל,12.50,4.5','מנורה,49.90,4.1'),/״מחיר״ הוא \*\*62\.40\*\*/)
  // The largest and the smallest too.
  assert.match(await says('Which product is the most expensive?','Product,Price,Rating','Mug,12.50,4.5','Lamp,49.90,4.1'),/\*\*Lamp\*\*: 49\.90/)
})
test('when nobody can say which column is the total, two questions are offered that work',async()=>{
  for(const [name,...rows] of [['Nights',...hotels],['Late fee','Month,Price,Late fee','January,850.00,0.00','February,850.00,25.00'],['Shipping','Item,Price,Shipping','Mug,12.50,3.00','Lamp,49.90,5.00'],['Stock','Product,Price,Stock','Mug,12.50,40','Lamp,49.90,7'],['Hours','Job,Price,Hours','Paint,45.00,6','Clean,30.00,4']]){
    const answer=await says('What is the total?',...rows)
    assert.match(answer,/cannot tell which column holds the amounts/,rows[0]);assert.doesNotMatch(answer,/\*\*/)
    const offered=[...answer.matchAll(/“(What is the sum of [^”]+)”/g)].map(m=>m[1])
    assert.deepEqual(offered,['What is the sum of Price?',`What is the sum of ${name}?`])
    for(const q of offered)assert.match(await says(q,...rows),/^The sum of “[\w ]+” is \*\*[\d.,]+\*\*/,q)
  }
  assert.match(await says('מה הסכום הכולל?','מלון,מחיר,לילות','אסטוריה,120.00,3','בריסטול,95.50,2'),/אי אפשר לדעת.*״מה הסכום של מחיר\?״ או ״מה הסכום של לילות\?״/)
  // What one thing costs is still clear.
  assert.match(await says('Which hotel is the cheapest?',...hotels),/smallest “Price” is \*\*80\.00\*\*[^]*Central/)
  assert.match(await says('How much is Bristol?',...hotels),/95\.50/)
  assert.match(await says('Which hotels cost more than 90?',...hotels),/Astoria.*Bristol|2 of 3 rows/s)
})
test('income and expenses side by side: "spend" is the one, "earn" the other, and "the total" is open',async()=>{
  for(const [question,name,sum] of [['How much did we spend?','Expenses','9,600.50'],['How much went out in March?','Expenses','3,500.00'],['How much did we earn?','Income','14,900.00'],['How much came in in February?','Income','5,100.00'],['How much are the expenses?','Expenses','9,600.50']])
    assert.match(await says(question,...months),new RegExp(`“${name}” is \\*\\*${escaped(sum)}\\*\\*`),question)
  assert.match(await says('Which was the most expensive month?',...months),/\*\*March\*\*: 3,500\.00/)
  const open=await says('What is the total?',...months)
  assert.match(open,/cannot tell.*sum of Income\?.*sum of Expenses\?/);assert.doesNotMatch(open,/\*\*/)
  assert.match(await says('How much did we earn and spend?',...months),/one of them at a time/)
  // With a column "Profit", "what we made" can be that one.
  const profit=['Month,Revenue,Costs,Profit','January,5000.00,3200.50,1799.50','February,5100.00,2900.00,2200.00']
  assert.doesNotMatch(await says('How much did we make?',...profit),/\*\*/);assert.match(await says('What is our profit?',...profit),/“Profit” is \*\*3,999\.50\*\*/);assert.match(await says('How much came in?',...profit),/“Revenue” is \*\*10,100\.00\*\*/)
  for(const [question,name,sum] of [['כמה הוצאנו?','הוצאות','6,100.50'],['כמה הכנסנו?','הכנסות','10,100.00'],['מה סך ההוצאות?','הוצאות','6,100.50'],['כמה הוצאנו בינואר?','הוצאות','3,200.50']])
    assert.match(await says(question,...monthsHe),new RegExp(`״${name}״ הוא \\*\\*${escaped(sum)}\\*\\*`),question)
})
const house=['Month,Income,Rent,Food','January,5000.00,1200.00,450.50','February,5100.00,1200.00,380.20','March,4800.00,1250.00,410.00']
test('the income is never what somebody spent',async()=>{
  for(const [question,...rows] of [['How much did we spend?',...house],['How much did we spend in January?',...house],['How much did it cost?',...house],['How much did we pay?',...house],['How much did we spend?','Month,Income','January,5000.00','February,5100.00'],['How much did we spend?','Month,Sales,Rent','January,15000.00,1450.50','February,15100.00,1380.20'],['How much did we spend?','Date,Customer,Sales','2026-01-04,Blue Bay,500.00','2026-01-09,Oak Farm,320.00']]){
    const answer=await says(question,...rows)
    assert.match(answer,/^No column of this table says what was spent\. You can ask, for example: “What is the sum of /,rows[0]+question);assert.doesNotMatch(answer,/\*\*/)
  }
  assert.match(await says('כמה הוצאנו?','חודש,הכנסות,שכירות','ינואר,5000.00,1200.00','פברואר,5100.00,1200.00'),/^אין בטבלה הזאת עמודה שאומרת כמה כסף יצא\. אפשר לשאול למשל: ״מה הסכום של שכירות\?״/)
  assert.match(await says('How much did we earn?','Month,Expenses','January,5000.00','February,5100.00'),/^No column of this table says what was earned\./)
  // What has a column of its own, what came in, and what a customer spent stay clear.
  for(const [question,name,sum,...rows] of [['How much did we earn?','Income','14,900.00',...house],['How much did we pay for rent?','Rent','3,650.00',...house],['How much did we spend on food in March?','Food','410.00',...house],['What is the total income?','Income','14,900.00',...house],
    ['How much did Blue Bay spend?','Sales','680.00','Date,Customer,Sales','2026-01-04,Blue Bay,500.00','2026-01-09,Oak Farm,320.00','2026-02-02,Blue Bay,180.00']])
    assert.match(await says(question,...rows),new RegExp(`“${name}” is \\*\\*${escaped(sum)}\\*\\*`),question)
  // As a second question too, and there the first one is not repeated.
  for(const question of ['And how much did we spend?','How much did we spend?']){
    const talk=conversation();assert.match((await talk.ask('What is the total income?',lines(...house))).content,/14,900\.00/)
    const {content}=await talk.ask(question);assert.match(content,/^No column of this table says what was spent\./,question);assert.doesNotMatch(content,/\*\*/)
  }
  // Names that only end in such a word.
  const rental=['Month,Rental income,Living expenses','January,5000.50,1200.25','February,5100.75,1250.50']
  assert.match(await says('How much did we spend?',...rental),/“Living expenses” is \*\*2,450\.75\*\*/);assert.match(await says('How much did we earn?',...rental),/“Rental income” is \*\*10,101\.25\*\*/)
  assert.match(await says('What is the total?','Month,Income,Total cost','January,5000.50,1200.25','February,5100.75,1250.50'),/cannot tell.*sum of Income\?.*sum of Total cost\?/)
  // What Dana sold is not what she earned, and "Income" is.
  const sellers=['Seller,Sales,Commission','Dana,9000.00,900.00','Tom,7000.00,700.00','Dana,2000.00,200.00']
  for(const question of ['How much did Dana earn?','How much did Dana make?']){
    const answer=await says(question,...sellers);assert.match(answer,/^No column of this table says what was earned\..*“What is the sum of Commission\?”/);assert.doesNotMatch(answer,/\*\*/)
  }
  assert.match(await says('How much did Dana sell?',...sellers),/“Sales” is \*\*11,000\.00\*\*/)
  assert.match(await says('How much did Dana earn?','Name,Income,Tax','Dana,9000.00,900.00','Tom,7000.00,700.00'),/“Income” is \*\*9,000\.00\*\*/)
  // Beside other amounts it is not the total. Beside a count or a share of it, it is.
  assert.match(await says('What is the total?',...house),/cannot tell.*sum of Income\?.*sum of Rent\?.*sum of Food\?/)
  for(const cost of ['Insurance','Bank fees','Postage'])assert.match(await says('What is the total?','Month,Income,'+cost,'January,5000.50,12.25','February,5100.75,12.50'),new RegExp('cannot tell.*sum of Income\\?.*sum of '+cost+'\\?'),cost)
  for(const rows of [['Customer,Orders,Revenue','Blue Bay,5,3400.50','Oak Farm,12,1200.00'],['Region,Revenue,Target','North,3400.50,3000.00','South,1200.00,1500.00']])assert.match(await says('What is the total?',...rows),/“Revenue” is \*\*4,600\.50\*\*/)
})
test('a name such as "Power" or "Tickets" is a measure only when its numbers are no money',async()=>{
  for(const name of ['Power','Storage','Mileage','Rooms','Tickets','Stock','Employees','Doors'])for(const cents of ['.50','']){
    const answer=await says('What is the total?','Month,Rent,'+name,`January,1200${cents},180${cents}`,`February,1250${cents},95${cents}`)
    assert.match(answer,new RegExp(`cannot tell.*sum of Rent\\?.*sum of ${name}\\?`),name+cents);assert.doesNotMatch(answer,/\*\*/)
  }
  assert.match(await says('מה הסכום הכולל?','חודש,שכירות,כרטיסים','ינואר,1200.50,180.50','פברואר,1250.50,95.50'),/אי אפשר לדעת/)
  for(const [name,...rows] of [['Rent','Flat,Rent,Rooms','Oak Street,1200,3','Hill Road,1850,4'],['Rent','Flat,Rent,Rooms','Oak Street,1200.50,3','Hill Road,1849.50,4'],['Price','Laptop,Price,Memory,Storage','One,999,16,512','Two,2051,32,1024'],['Revenue','Country,Visitors,Revenue','Italy,12000,1500.50','Spain,9000,1549.50']])
    assert.match(await says('What is the total?',...rows),new RegExp(`“${name}” is \\*\\*3,050(?:\\.00)?\\*\\*`),rows[0])
})
test('a letter never says that the income was spent',async()=>{
  const question='Write a short summary of this table for my partner.',more='January was a normal month for the shop, and nothing special happened in it.',file=lines(...house)
  for(const wrong of ['We spent 14,900.00 in these months.','Our expenses were 14,900.00.','In January we spent 5,000.00.']){
    const {all}=await conversation(writes('chat',wrong+'\n\n'+more)).ask(question,file)
    assert.ok(!all.includes(wrong),all);assert.ok(all.includes(more),all)
  }
  for(const right of ['We earned 14,900.00 and spent 3,650.00 on rent.','Our income was 14,900.00.','We spent 1,240.70 on food.']){
    const {all}=await conversation(writes('chat',right+'\n\n'+more)).ask(question,file);assert.ok(all.includes(right),all)
  }
})
test('a letter about income and expenses gets both sums, and no exchanged ones',async()=>{
  const question='Write a short summary of this table for my partner.',more='January was a normal month for the shop, and nothing special happened in it.',file=lines(...months)
  const talk=conversation(writes('chat','We earned 14,900.00 and spent 9,600.50.\n\n'+more)),{all}=await talk.ask(question,file)
  assert.ok(all.includes('We earned 14,900.00 and spent 9,600.50.'),all)
  assert.match(talk.asked.at(-1).messages.at(-1).content,/“Income” is \*\*14,900\.00\*\*[\s\S]*“Expenses” is \*\*9,600\.50\*\*/)
  for(const wrong of ['We earned 9,600.50 and spent 14,900.00.','We spent 14,900.00.','The expenses were 14,900.00.','In March we spent 4,800.00, and 3,500.00 came in.'])assert.ok(!(await seen(question,wrong+'\n\n'+more,file)).includes(wrong),wrong)
  for(const right of ['We spent 9,600.50.','The income was 14,900.00 and the expenses were 9,600.50.','In March we spent 3,500.00, and 4,800.00 came in.'])assert.ok((await seen(question,right+'\n\n'+more,file)).includes(right),right)
  const he=lines(...monthsHe),ask='תכתוב סיכום קצר של הטבלה.',rest='ינואר היה חודש רגיל בחנות, ולא קרה בו שום דבר מיוחד.'
  assert.ok((await seen(ask,'ההכנסות היו 10,100.00 וההוצאות 6,100.50.\n\n'+rest,he)).includes('וההוצאות 6,100.50'))
  assert.ok(!(await seen(ask,'ההכנסות היו 6,100.50 וההוצאות 10,100.00.\n\n'+rest,he)).includes('וההוצאות 10,100.00'))
})
test('"How many orders?" adds up a column that counts them',async()=>{
  const orders=['Customer,Orders,Revenue','Green Valley,12,3400.50','Blue Bay,5,1890.00','Red Hill,9,2210.75']
  assert.match(await says('How many orders do we have?',...orders),/“Orders” is \*\*26\*\*/)
  assert.match(await says('How many orders did Blue Bay place?',...orders),/\*\*5\*\*/)
  assert.match(await says('Which customer has the most orders?',...orders),/\*\*Green Valley\*\*: 12/)
  assert.match(await says('How much did we sell?',...orders),/“Revenue” is \*\*7,501\.25\*\*/)
  assert.match(await says('כמה הזמנות יש?','לקוח,הזמנות','דנה,12','תום,5'),/\*\*17\*\*/)
  assert.match(await says('How many mugs do we have?','Product,Stock,Price,Value','Mug,40,12.50,500.00','Lamp,7,49.90,349.30'),/\*\*40\*\*/)
  assert.match(await says('How much is the stock worth?','Product,Stock,Price,Value','Mug,40,12.50,500.00','Lamp,7,49.90,349.30'),/“Value” is \*\*849\.30\*\*/)
  // With a day in each row the amounts under "Sales" are one sale each.
  assert.match(await says('How many sales were there in March?','Date,Customer,Sales','2026-03-02,Dana,1200','2026-03-05,Tom,850','2026-04-01,Dana,300'),/\*\*2\*\* of 3 rows/)
})
test('numbers that are names are not added up, and people are not counted by their rows',async()=>{
  const lots=['Lot,Estimate,Sold','1,100.00,yes','2,250.00,no','3,80.00,yes']
  assert.match(await says('How many lots are there?',...lots),/The table has \*\*3\*\* rows/)
  assert.match(await says('How many lots were sold?',...lots),/^\*\*2\*\* of 3 rows/)
  assert.match(await says('How many pieces are there?','Item,Quantity,Price','Chair,7,49.90','Lamp,5,19.90'),/“Quantity” is \*\*12\*\*/)
  assert.match(await says('כמה דירות יש?','דירה,דייר,חוב','1,כהן,0.00','2,לוי,500.00','3,מזרחי,300.00'),/\*\*3\*\* שורות/)
  const guests=['Name,Adults,Children,Confirmed','Cohen,2,3,yes','Levi,2,0,no']
  assert.match(await says('How many people are there?',...guests),/Which column do you mean: “Adults” or “Children”\?/)
  assert.match(await says('How many adults are there?',...guests),/“Adults” is \*\*4\*\*/)
  assert.match(await says('How many people confirmed?','Name,Guests,Confirmed','Cohen,2,yes','Levi,4,no'),/“Guests” is \*\*2\*\*/)
  // "How much bread did we buy?" is about the pieces in Hebrew.
  assert.match(await says('כמה לחם קנינו?','מוצר,כמות,מחיר,סה"כ','חלב,3,6.20,18.60','לחם,2,8.90,17.80'),/״כמות״ הוא \*\*2\*\*/)
  assert.match(await says('How many notebooks did I order?','Order ID,Title,Quantity,Item Total','A-101,Desk lamp,1,39.90','A-102,Notebooks,5,24.50'),/“Quantity” adds up to \*\*5\*\*/)
})
test('a fee is added up in every row, and nothing to add up is not 0.00',async()=>{
  const paypal=['Date,Name,Gross,Fee,Net','2026-05-01,Dana,120.00,-3.80,116.20','2026-05-03,Shop,-45.00,0.00,-45.00','2026-05-09,Tom,80.00,-2.60,77.40']
  assert.match(await says('How much did I pay in fees?',...paypal),/“Fee” is \*\*-6\.40\*\*\. All 3 rows/)
  assert.match(await says('How much went out?',...paypal),/“Gross” is \*\*-45\.00\*\*/)
  const empty=await says('How much is the kitchen?','Item,Cost','Kitchen,','Table,300.00','Chairs,240.00')
  assert.match(empty,/No amount stands in “Cost” there\./);assert.doesNotMatch(empty,/0\.00/)
})
test('the check knows what is there twice, and that a sum "per supplier" is not the sum of all of them',async()=>{
  const file=lines('Date,Supplier,Invoice,Net,VAT,Total','2026-01-05,Alpha,A-1,100.00,18.00,118.00','2026-01-09,Beta,A-2,200.00,36.00,236.00','2026-01-09,Beta,A-2,200.00,36.00,236.00','2026-02-11,Alpha,A-3,300.00,54.00,345.00')
  const question='Write a short note about these invoices for my accountant.',more='Please have a look at them when you have time, and tell me what you need.'
  for(const right of ['The invoice A-2 is there twice.','The amounts of A-3 do not add up.','The total for Alpha is 463.00.','The total for all suppliers is 935.00.'])assert.ok((await seen(question,right+'\n\n'+more,file)).includes(right),right)
  for(const wrong of ['The invoice A-3 is there twice.','The amounts of A-2 do not add up.','The total per supplier is 935.00.','The total per month is 935.00.'])assert.ok(!(await seen(question,wrong+'\n\n'+more,file)).includes(wrong),wrong)
})
test('a file about a table holds no wrong number, and no sentence for the chat',async()=>{
  const report=(n,sum)=>`# Open invoices\n\nThere are ${n} open invoices with a total of ${sum}.\n\nPlease pay them this week. The city is the most urgent one of them.`
  const question='Write a Word report about the invoices that are not paid.'
  const right=await conversation(writes('write',report(3,total))).ask(question,invoices)
  assert.ok(right.writing.body.includes(total),right.all)
  const second=await conversation(writes('write','# Open invoices\n\nThere are 7 open invoices with a total of 1,111.11.',report(3,total))).ask(question,invoices)
  assert.ok(second.writing.body.includes(total)&&!second.all.includes('1,111.11'),second.all)
  const never=await conversation(writes('write','# Open invoices\n\nThere are 7 open invoices with a total of 1,111.11.')).ask(question,invoices)
  assert.ok(never.writing.body.includes(total)&&!never.all.includes('1,111.11'),never.all)
  assert.doesNotMatch(never.writing.body,/local model/)
  assert.match(never.content,/The file holds the figures that I calculated/)
})
test('a contract beside the table is answered from its own text, and an Excel file is still written',async()=>{
  const contract={name:'contract.docx',format:'docx',text:'The rent is 3,200 shekels per month. The deposit is 4,500 shekels. Late payment costs 2 percent per month.'}
  const {ask,asked}=conversation(writes('chat','The deposit is 4,500 shekels.')),{content}=await ask('How much is the deposit in the contract?',invoices,contract)
  assert.ok(content.includes('The deposit is 4,500 shekels.'),content)
  assert.doesNotMatch(content,/left out|did not fit|compared with the attached table/)
  assert.ok(asked.some(m=>m.purpose==='chat'))
  // What the table can answer is still calculated.
  assert.ok((await conversation().ask('How much is not paid yet?',invoices,contract)).content.includes(total))
  const wrong=await conversation(writes('chat','The contract covers the rent, the deposit and what happens when a payment comes late. The rent is 3,200 shekels per month, and it does not depend on the invoices.\n\nAll invoices together are 9,999.00.')).ask('Explain the contract and the invoices to my partner.',invoices,contract)
  assert.ok(wrong.content.includes('3,200')&&!wrong.content.includes('9,999.00'),wrong.content)
  const file=conversation(writes('write','# Open invoices\n\n| Invoice | Total |\n| --- | --- |\n'+open.map(r=>`| ${r.id} | ${grouped(r.total)} |`).join('\n')))
  assert.equal((await file.ask('Make me a list of the open invoices as an Excel file',invoices)).writing?.format,'xlsx')
})
test('a general question later in the chat gets a general answer',async()=>{
  for(const [question,text] of [['How many days do I have to pay an invoice in Germany?','An invoice is due after 30 days.'],['What interest can I charge when an invoice is paid late?','You can charge 9 percentage points above the base rate.'],
    ['What time is it in New York when it is 5 pm in Tel Aviv?','It is 10 am in New York.'],['כמה זה 17 כפול 3?','17 כפול 3 הם 51.']]){
    const {ask}=conversation(writes('chat',text))
    await ask('How much is not paid yet?',invoices)
    const {content}=await ask(question)
    assert.ok(content.includes(text.split(' ').slice(0,4).join(' '))&&!/did not (?:understand|fit)|לא הבנתי|לא התאים|left out/.test(content),question+'\n'+content)
  }
  // A question about the rows is still calculated, or refused by name.
  const {ask}=conversation()
  await ask('How much is not paid yet?',invoices)
  assert.ok((await ask('And how much of that is from Blue Water?')).content.includes(water))
})
test('another topic after a table is an ordinary answer, and a chat without a table is as before',async()=>{
  const text='Paris is the capital of France. About 2.1 million people live in the city, in 20 districts.'
  const {ask,asked}=conversation(writes('chat',text))
  await ask('How much is not paid yet?',invoices)
  assert.equal(asked.length,0)
  assert.ok((await ask('What is the capital of France, and how many people live there?')).content.includes(text))
  assert.doesNotMatch(asked.at(-1).messages.at(-1).content,/calculated by the application/)
  const plain=conversation(writes('chat','You have 5 invoices, together 100.00. Everything adds up correctly.'))
  assert.match((await plain.ask('I have five invoices of 20.00 each. How much is that?')).content,/100\.00/)
})
