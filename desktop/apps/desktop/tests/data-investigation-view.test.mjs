import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {build} from 'vite'
import {compact,expand} from './fixtures/journal.mjs'

// Render the real receipt twice to catch references accidentally resolving
// against another turn. No desktop bridge, network or system clipboard.
let browser,script,css
before(async()=>{
  const entry='investigation-view'
  const {output}=await build({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,
    logLevel:'error',plugins:[{name:entry,resolveId:id=>id===entry?'\0'+entry:undefined,
      load:id=>id==='\0'+entry?[
        "import '/src/styles.css'; import '/src/chat/Chat.css'; import '/src/chat/reader.css'",
        "import {createElement as h} from 'react'; import {createRoot} from 'react-dom/client'",
        "import {DataAnswer,DataView} from '/src/chat/DataView.tsx'",
        "import {readableAnswer} from '/src/chat/documentContext.ts'",
        "const {d,text,locale}=window.props",
        "window.exported=readableAnswer([],{content:text,data:d},locale)",
        "createRoot(document.querySelector('.sdThread')).render([1,2].map(key=>h('article',{key,className:'sdResponse'},",
        "h(DataAnswer,{d,text,locale}),h(DataView,{d,locale,owner:'local',sources:[{version:d.version}]}))))"
      ].join('\n'):undefined}],
    build:{write:false,cssCodeSplit:false,rollupOptions:{input:entry,output:{format:'iife'}}}})
  script=output.find(r=>r.isEntry).code
  css=output.find(r=>r.fileName.endsWith('.css')).source
  browser=await chromium.launch(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'})
})
after(async()=>{await browser?.close()})

const unsafe='<img src="https://example.invalid"><a href="data:">text</a>'
const first={title:'Aggregate sales',columns:['Area','Total'],rows:[['=1+2','9007199254740993.20'],['West','-0.20']],
  limited:true,total:'193',approximate:false,sources:['June.parquet'],counts:[{id:'t0',rows:'10000000001'}],
  warnings:['Only the first records are visible.'],elapsedMs:15,sql:'SELECT area, sum(amount) FROM t0 GROUP BY area'}
const last={...first,title:'השוואת אזורים',columns:['אזור','שינוי'],rows:[['מזרח','-2.50'],['מערב','7.50']],
  limited:false,total:'2',approximate:true,warnings:[],inputRows:'193',program:'out = rows\n# '+unsafe}
const d={...last,plan:{kind:'investigate',group:[],metrics:[]},version:'a'.repeat(64),parameters:[],
  complete:false,cached:false,investigation:{steps:[first,last],stop:'Missing comparison period.'},
  citations:[{id:'t1',name:'Notes.pdf',location:'page 6',text:unsafe}]}

async function render(t,locale,d,text){
  const he=locale==='he',errors=[]
  const page=await browser.newPage({offline:true,viewport:{width:he?320:950,height:800}})
  page.setDefaultTimeout(3000)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('request',r=>errors.push(r.url()))
  t.after(async()=>{await page.close();assert.deepEqual(errors,[])})
  await page.setContent('<div class="sdChat" dir="'+(he?'rtl':'ltr')+'"><div class="sdConversation">'+
    '<div class="sdScroller"><div class="sdThread"></div></div></div></div>')
  await page.evaluate(props=>{
    window.props=props
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{window.copied=value}}})
  },{d,locale,text})
  await page.addStyleTag({content:css})
  await page.addScriptTag({content:script})
  const turns=page.locator('.sdResponse'),answer=turns.last()
  await answer.locator('.sdDataResult').waitFor()
  return {page,turns,answer,he}
}

for(const locale of ['en','he'])for(const discovered of [false,true])test('an acquired relationship evaluation is explicitly conditional in '+locale+(discovered?' after discovery':''),async t=>{
  const he=locale==='he',columns=he?['X · קלט היפותטי','Y · תוצאה מותנית']:['X · hypothetical input','Y · conditional result']
  const values=discovered?[['4','11/3'],['0','-5/3']]:[['8','17/3'],['-4','-7/3']]
  const relation={version:1,input:'X',output:'Y',population:'4',distinctInputs:'4',reused:true}
  const proof=discovered?{polynomial:{...relation,degree:2,coefficients:['1','0','-5','3']}}:{affine:{...relation,coefficients:['2','1','3']}}
  const receipt={...d,columns,rows:values,complete:true,cached:true,total:'2',matched:'2',limited:false,approximate:false,
    plan:{kind:'investigate',group:[],metrics:[]},sql:'',investigation:undefined,warnings:[],citations:[],sources:['table.csv'],
    verification:{operations:0,identities:0,sourceTables:1,...proof}}
  const negative=values[1][1]
  const {page,answer}=await render(t,locale,receipt,(he?'חישוב מותנה':'Conditional evaluation of the verified relationship.')+` **${negative}**`)
  const panel=answer.getByRole('region',{name:he?'חישובים מותנים':'Conditional evaluations'})
  assert.deepEqual(await panel.locator('th').allTextContents(),columns)
  assert.deepEqual(await panel.locator('td').allTextContents(),values.flat())
  assert.equal(await panel.locator('td[dir=ltr][data-numeric=true]').count(),4)
  assert.equal(await answer.locator('strong[dir=ltr]').filter({hasText:negative}).count(),1)
  assert.equal(await answer.locator('.sdSourceRows,.sdDataBars').count(),0)
  await panel.getByRole('button',{name:he?'העתקת החישובים המותנים':'Copy conditional evaluations'}).click()
  assert.equal(await page.evaluate(()=>window.copied),columns.join('\t')+'\n'+values[0].join('\t')+'\n'+values[1][0]+"\t'"+negative)
  await panel.locator('summary').click()
  assert.equal(await panel.locator('dd').first().textContent(),'4')
  if(discovered){
    assert.equal(await panel.getByText(he?'מעלת הפולינום שנלמד':'Discovered polynomial degree',{exact:true}).count(),1)
    assert.equal(await panel.locator('dd').last().textContent(),'2')
  }
  assert.match(await page.evaluate(()=>window.exported),he?/תוצאה מותנית/u:/conditional result/u)
})

for(const locale of ['en','he'])for(const composite of [false,true])test((composite?'Two-column':'Single-column')+' cross-schema discovery and exact financial reconciliation retain key and amount provenance in '+locale,async t=>{
  const he=locale==='he',relation={version:composite?2:1,left:{table:'t0',name:'invoices.csv',key:'InvoiceToken',eligible:4,columns:4,type:'VARCHAR'},
    right:{table:'t1',name:'settlements.csv',key:'SettlementReference',eligible:4,columns:4,type:'VARCHAR'},population:'128',candidates:2,acquiredTurn:'prior'}
  if(composite){relation.left.second={key:'OfficeCode',type:'VARCHAR'};relation.right.second={key:'Division',type:'VARCHAR'}}
  const keyValues=[relation.left.name,composite?'InvoiceToken + OfficeCode':'InvoiceToken',relation.right.name,composite?'SettlementReference + Division':'SettlementReference','128']
  const result={...d,columns:['left_column','right_column','left_rows','matched_rows'],rows:[['0','0','128','128'],['1','1','128','2']],
    citations:[],sources:['invoices.csv','settlements.csv'],complete:true,limited:false,approximate:false,total:'2',matched:'2',warnings:[],
    verification:{operations:3,identities:2,sourceTables:2,relation},investigation:undefined}
  const first=await render(t,locale,result,he?'התאמה מבנית שאומתה':'Verified structural correspondence')
  const panel=first.answer.locator('.sdDataResult')
  assert.deepEqual(await panel.locator('table').first().locator('td').allTextContents(),keyValues)
  await panel.getByRole('button',{name:he?'העתקת התוצאות':'Copy results'}).click()
  assert.ok((await first.page.evaluate(()=>window.copied)).includes(keyValues.join('\t')))
  await panel.locator('summary').click()
  assert.match(await panel.innerText(),he?/משמעותם העסקית/u:/confirm business meaning/u)
  const columns=['joined_rows','matched_rows','valid_rows','left_total_minor','right_total_minor','difference_minor','equal_rows','different_rows',
    'absolute_difference_minor','first_excess_minor','second_excess_minor']
  const rows=[['128','128','128','9007199254740993','9007199254740995','-2','126','2','48','23','25']]
  const money={...result,columns,rows,total:'1',matched:'1',verification:{operations:2,identities:2,sourceTables:2,
    relation:{...relation,reused:true,reconciliation:{currency:'USD',leftAmount:'BilledMinor',rightAmount:'PaidMinor',leftCurrency:'Currency',rightCurrency:'CCY',...(composite?{reusedTotals:[{side:0,total:'9007199254740995',fromTurn:'verified'}]}:{})}}}}
  const second=await render(t,locale,money,he?'הותאמו כל השורות':'Every key reconciled')
  const view=second.answer.locator('.sdDataResult')
  assert.deepEqual(await view.locator('table').first().locator('td').allTextContents(),rows[0])
  assert.equal(await view.locator('th').filter({hasText:he?'סכום ראשון':'First total'}).count(),1)
  assert.equal(await view.locator('td[dir=ltr][data-numeric=true]').count(),11)
  await view.locator('summary').click()
  assert.match(await view.innerText(),he?/התאמת מפתחות שאומתה קודם/u:/Previously verified key correspondence/u)
  if(composite){
    assert.match(await view.innerText(),/OfficeCode/u);assert.match(await view.innerText(),/Division/u)
    assert.match(await view.innerText(),he?/סכום מקור שאומת קודם/u:/Previously verified source total/u)
  }
  assert.match(await view.innerText(),/USD/);assert.match(await view.innerText(),/BilledMinor/);assert.match(await view.innerText(),/PaidMinor/)
  assert.match(await view.innerText(),he?/אומתו באופן עצמאי/u:/independently checked/u)
  await view.getByRole('button',{name:he?'העתקת התוצאות':'Copy results'}).click()
  assert.equal(await second.page.evaluate(()=>window.copied),columns.join('\t')+'\n'+rows[0].join('\t'))
  assert.match(await second.page.evaluate(()=>window.exported),/9007199254740995/u)
})

for(const locale of ['en','he'])test('investigation controls and local evidence in '+locale,async t=>{
  const {page,turns,answer,he}=await render(t,locale,d,'**7.50** [Q1] [Q2] [S1] [Q3] '+unsafe)
  assert.equal(await answer.locator('button.sdCite').count(),3)
  assert.equal(await answer.locator('strong').first().innerText(),'7.50')
  assert.equal(await answer.locator('.sdSourceRows').count(),0)
  assert.match(await answer.innerText(),/Missing comparison period/)
  const bars=answer.locator('.sdDataBars')
  assert.deepEqual(await bars.locator('bdi').allTextContents(),last.rows.flat())
  const sizes=await bars.locator('i').evaluateAll(items=>items.map(x=>[x.style.insetInlineStart,x.style.width]))
  assert.deepEqual(sizes,[['0%','25%'],['25%','75%']])
  await answer.getByRole('button',{name:he?'טבלה':'Table',exact:true}).click()
  assert.deepEqual(await answer.locator('td').allTextContents(),last.rows.flat())
  for(const id of ['Q1','Q2','S1']){
    await answer.locator('[data-reference="'+id+'"]').press('Enter')
    const step=answer.locator('[data-evidence="'+id+'"]')
    await step.locator('summary:focus').waitFor()
    assert.equal(await turns.first().locator('details[open]').count(),0)
    if(id==='S1'){
      assert.equal(await step.locator('p').textContent(),unsafe)
      continue
    }
    await step.locator('table').waitFor()
    assert.deepEqual(await step.locator('td').allTextContents(),(id==='Q1'?first:last).rows.flat())
    assert.equal(await step.locator('dd').textContent(),first.counts[0].rows)
    if(id==='Q1'){
      assert.equal(await step.locator('pre').textContent(),first.sql)
      await step.getByRole('button',{name:he?'העתקת התוצאות':'Copy results',exact:true}).click()
      assert.equal(await page.evaluate(()=>window.copied),"Area\tTotal\n'=1+2\t9007199254740993.20\nWest\t-0.20")
    }else{
      assert.equal(await step.locator('pre').last().textContent(),last.program)
      assert.match(await step.innerText(),/193/)
    }
  }
  assert.equal(await answer.locator('img,a').count(),0)
  const printed=await page.evaluate(()=>window.exported)
  assert.match(printed,/\[Q1\] Aggregate sales/)
  assert.match(printed,/9007199254740993\.20/)
  assert.match(printed.slice(printed.indexOf('[S1] Notes.pdf')),/\\<img/)
  assert.ok(await answer.locator('.sdDataResult,.sdDataStep').evaluateAll(items=>items.every(x=>x.scrollWidth<=x.clientWidth+1)))
})

for(const locale of ['en','he'])test('grouped saved source excerpts in '+locale,async t=>{
  const name='Annual–סקירה–comparative–results–and–methodology–2025.pdf'
  const citations=[['t1',name],['t2',name],['t3','Summary.pdf'],['t1',name],['t2',name],['t1',name]]
    .map(([id,name],i)=>({id,name,location:'page '+(i+1),text:'Saved excerpt '+(i+1),ocr:i===4}))
  const receipt={...d,citations}
  const content='Evidence [S5] [S1] [S3] [S6]'
  const saved=JSON.stringify(compact({versions:[],messages:[{role:'assistant',state:'done',content,data:receipt}]}))
  const message=expand(JSON.parse(saved)).messages[0]
  const {answer,turns,he}=await render(t,locale,message.data,message.content)
  const heading=answer.locator('.sdDataPassageHeading')
  assert.match(await heading.innerText(),he?/קטעי המקור השמורים/:/Saved source excerpts/)
  assert.match(await heading.innerText(),he?/6 קטעים.*3 מקורות/:/6 excerpts.*3 sources/)
  const rows=answer.locator('.sdDataPassages > details')
  assert.equal(await rows.count(),3)
  assert.equal(await rows.locator('details[data-evidence]').count(),5)
  const groups=answer.locator('.sdDataDocument')
  assert.equal(await groups.count(),2)
  assert.deepEqual(await groups.first().locator('details[data-evidence]').evaluateAll(xs=>xs.map(x=>x.dataset.evidence)),['S1','S4','S6'])
  assert.deepEqual(await groups.last().locator('details[data-evidence]').evaluateAll(xs=>xs.map(x=>x.dataset.evidence)),['S2','S5'])
  assert.match(await groups.first().locator(':scope > summary').innerText(),he?/3 קטעים/:/3 excerpts/)
  await answer.locator('[data-reference=S5]').press('Enter')
  const target=answer.locator('[data-evidence=S5]')
  await target.locator('summary:focus').waitFor()
  assert.equal(await groups.first().getAttribute('open'),null)
  assert.notEqual(await groups.last().getAttribute('open'),null)
  assert.equal(await target.locator('p').textContent(),'Saved excerpt 5')
  assert.match(await target.locator('summary').innerText(),he?/עמוד 5.*OCR/:/page 5.*OCR/)
  assert.equal(await target.locator('summary').getAttribute('aria-label'),'S5 · '+name+' · '+(he?'עמוד 5 · זיהוי תווים (OCR)':'page 5 · OCR'))
  const singleton=answer.locator('.sdDataPassages > details[data-evidence=S3]')
  await singleton.locator('summary').press('Enter')
  assert.equal(await singleton.locator('p:visible').textContent(),'Saved excerpt 3')
  await answer.locator('[data-reference=S6]').click()
  await answer.locator('[data-evidence=S6] summary:focus').waitFor()
  assert.equal(await answer.locator('[data-evidence=S6] p:visible').textContent(),'Saved excerpt 6')
  assert.equal(await turns.first().locator('details[open]').count(),0)
  assert.ok(await answer.locator('.sdDataPassages,.sdDataDocument,.sdDataPassages details[open]').evaluateAll(items=>items.every(x=>x.scrollWidth<=x.clientWidth+1)))
})

const changes=[
  {field:'Price',before:'10.00',after:'12.00',delta:'2.00'},
  {field:'Units',before:'100',after:'80',delta:'-20'},
  {field:'Sales',before:'1000.00',after:'960.00',delta:'-40.00'}]
const effects={metric:'Sales',first:'Price',second:'Units',firstEffect:'180.00',secondEffect:'-220.00'}
const precise={field:'Sales',before:'9007199254740993.200',after:'9007199254740993.201',delta:'0.001'}
const comparison={step:1,axis:'Year',before:'2024',after:'2025',groups:[
  {label:'צפון',changes,effects},{label:unsafe,changes:[precise]}]}
const sourceStep={...first,title:'Yearly totals',limited:false,warnings:[],total:'4',
  sql:'SELECT region, year, price, units, sales FROM t0 ORDER BY region, year',
  columns:['Region','Year','Price','Units','Sales'],
  rows:[['צפון','2024','10.00','100','1000.00'],['צפון','2025','12.00','80','960.00'],
    [unsafe,'2024',null,null,precise.before],[unsafe,'2025',null,null,precise.after]]}

test('a reopened 46-step receipt keeps source navigation and execution mode for every calculation',async t=>{
  const steps=Array.from({length:46},(_,i)=>({...last,title:'Calculation '+(i+1),programMode:'stream',batches:9,
    sql:'SELECT amount FROM t0 WHERE branch = '+(i+1),passageIds:[i+1]}))
  const citations=steps.map((_,i)=>({...d.citations[0],text:'Evidence '+(i+1)}))
  const data={...d,citations,investigation:{steps}}
  const content=steps.map((_,i)=>'[Q'+(i+1)+']').join(' ')
  const saved=JSON.stringify(compact({versions:[],messages:[{role:'assistant',state:'done',content,data}]}))
  const message=expand(JSON.parse(saved)).messages[0]
  const {answer,turns}=await render(t,'en',message.data,message.content)
  assert.equal(await answer.locator('.sdCite').count(),46)
  for(const n of [1,12,32,46]){
    await answer.locator('[data-reference="Q'+n+'"]').click()
    const step=answer.locator('[data-evidence="Q'+n+'"]')
    await step.locator('summary:focus').waitFor()
    assert.equal(await step.locator('pre').first().textContent(),steps[n-1].sql)
    assert.match(await step.innerText(),/Streaming · Batches · 9/)
  }
  await answer.getByRole('combobox',{name:'Go to step'}).selectOption('Q24')
  await answer.locator('[data-evidence="Q24"] summary:focus').waitFor()
  await answer.getByRole('button',{name:'View source S24',exact:true}).click()
  await answer.locator('[data-evidence="S24"] summary:focus').waitFor()
  assert.equal(await answer.locator('[data-evidence="S24"] p').textContent(),'Evidence 24')
  assert.equal(await turns.first().locator('details[open]').count(),0)
})

for(const locale of ['en','he'])test('before and after values, symmetric attribution and linked source in '+locale,async t=>{
  const receipt={...d,comparison,investigation:{steps:[sourceStep,last]}}
  const {page,answer,turns,he}=await render(t,locale,receipt,'Sales changed [Q1]')
  const panel=answer.locator('.sdComparison')
  assert.equal(await panel.locator('table').isVisible(),false)
  await panel.locator('summary').press('Enter')
  assert.match(await panel.locator('summary').innerText(),/Year/)
  assert.deepEqual(await panel.locator('thead bdi').allTextContents(),['2024','2025'])
  assert.deepEqual(await panel.locator('tbody th').allTextContents(),changes.map(x=>x.field))
  assert.deepEqual(await panel.locator('td').allTextContents(),changes.flatMap(x=>[x.before,x.after,x.delta]))
  assert.deepEqual(await panel.locator('dd').allTextContents(),['180.00','-220.00'])
  assert.deepEqual(await panel.locator('code').allTextContents(),['ΔA × (B₀ + B₁) / 2','ΔB × (A₀ + A₁) / 2'])
  assert.match(await panel.locator('small').innerText(),he?/אינו מוכיח קשר סיבתי/:/does not establish causation/)
  await panel.getByRole('button',{name:he?'העתקת ההשוואה':'Copy comparison'}).click()
  assert.match(await page.evaluate(()=>window.copied),/Sales\t1000\.00\t960\.00\t-40\.00/)
  assert.ok(await panel.evaluate(x=>x.scrollWidth<=x.clientWidth+1))
  await panel.getByRole('combobox').selectOption('1')
  assert.equal(await panel.locator('.sdAttribution').count(),0)
  assert.equal(await panel.locator('img,a').count(),0)
  assert.deepEqual(await panel.locator('td').allTextContents(),[precise.before,precise.after,precise.delta])
  assert.ok(await panel.evaluate(x=>x.scrollWidth<=x.clientWidth+1))
  const exported=await page.evaluate(()=>window.exported)
  assert.ok(exported.includes(precise.delta)&&exported.includes(effects.secondEffect))
  await panel.getByRole('button',{name:he?'הצגת שלב המקור Q1':'View source step Q1'}).click()
  await answer.locator('[data-evidence="Q1"] summary:focus').waitFor()
  await answer.locator('[data-evidence="Q1"] table').waitFor()
  assert.equal(await turns.first().locator('details[open]').count(),0)
  assert.deepEqual(await answer.locator('[data-evidence="Q1"] td').allTextContents(),sourceStep.rows.flat().map(x=>x??'∅'))
})

test('continued receipts keep four-digit Q references scoped to this answer in UI and copy',async t=>{
  const data={...d,comparison:{...comparison,step:1001},investigation:{steps:[sourceStep,last],offset:1000}}
  const {page,answer,turns}=await render(t,'en',data,'Sales changed [Q1001] [Q1002] [Q1] [Q1003]')
  assert.equal(await answer.locator('.sdCite').count(),2)
  await answer.locator('[data-reference="Q1002"]').click()
  await answer.locator('[data-evidence="Q1002"] summary:focus').waitFor()
  await answer.locator('.sdComparison summary').click()
  await answer.getByRole('button',{name:'View source step Q1001'}).click()
  await answer.locator('[data-evidence="Q1001"] summary:focus').waitFor()
  assert.equal(await turns.first().locator('details[open]').count(),0)
  const copied=await page.evaluate(()=>window.exported)
  assert.match(copied,/\[Q1001\] Yearly totals/)
  assert.match(copied,/\[Q1002\] השוואת אזורים/)
})

test('large histories page their step controls and open cited steps directly on any page',async t=>{
  const steps=Array.from({length:128},(_,i)=>({...last,title:'Calculation '+(i+1),sql:'SELECT '+(i+1)+' FROM t0'}))
  const data={...d,comparison:{...comparison,step:1103},investigation:{steps,offset:1000}}
  const {answer,turns}=await render(t,'he',data,'[Q1128] [Q1001]')
  assert.equal(await answer.locator('.sdDataStep').count(),50)
  await answer.locator('[data-reference="Q1128"]').click()
  await answer.locator('[data-evidence="Q1128"] summary:focus').waitFor()
  assert.equal(await answer.locator('.sdDataStep').count(),28)
  assert.equal(await answer.locator('[data-evidence="Q1128"] pre').first().textContent(),'SELECT 128 FROM t0')
  await answer.getByRole('combobox',{name:'טווח שלבים'}).selectOption('1')
  await answer.getByRole('combobox',{name:'מעבר לשלב'}).selectOption('Q1099')
  await answer.locator('[data-evidence="Q1099"] summary:focus').waitFor()
  await answer.locator('[data-reference="Q1001"]').click()
  await answer.locator('[data-evidence="Q1001"] summary:focus').waitFor()
  await answer.locator('.sdComparison summary').click()
  await answer.getByRole('button',{name:'הצגת שלב המקור Q1103'}).click()
  await answer.locator('[data-evidence="Q1103"] summary:focus').waitFor()
  assert.equal(await turns.first().locator('details[open]').count(),0)
  assert.ok(await answer.locator('.sdDataResult,.sdDataStep').evaluateAll(items=>items.every(x=>x.scrollWidth<=x.clientWidth+1)))
})

const decision={
  ...d,investigation:undefined,limited:false,complete:true,plan:{kind:'search',group:[],metrics:[]},
  decision:{files:7,binding:'direct',formula:'3 × 20 × 12.50 = EUR 750',values:[
    {label:'קיימים',value:'700'},{label:'נדרשים',value:'760'},{label:'עלות כוללת',value:'EUR 750'}]},
  citations:[
    {id:'t0',name:'רשימת ציוד לעבודה.xlsx · Equipment',location:'C2:C3 · C4',
      text:'A1=Key | B1=שם | C1=Count\nA2=T-97 | B2=מקלדת | C2=9007199254740993.265\nC3=20\nC4=9007199254741013.265 [saved SUM(C2:C3)]'},
    {id:'t1',name:'מכתב אישור.txt',location:'line 13',text:'t-97 · אישור נוסף\n'+unsafe},
    {id:'t2',name:'message.eml',location:'body line 8 – body line 17',text:'First line\nA\nB\nRoom | Status\n'+'Test | Open\n'.repeat(15)+'Last line'},
    {id:'t3',name:'Page number.pdf',location:'page 5 · +120',text:'A1=1 | A2=2\nThis is prose.'},
    {id:'t4',name:'Notes.json',location:'JSON · page 12',text:'Amount = 44'},
  ],warnings:[],verification:{operations:8,identities:0,sourceTables:7},elapsedMs:840
}
for(const locale of ['he','en'])test('decision evidence mounts on demand, navigates in '+locale+' and preserves raw data',async t=>{
  const {page,turns,answer,he}=await render(t,locale,decision,'**Summary** [S1] [S2] [S5]')
  assert.equal(await page.locator('.sdCellGrid,.sdSourceModal').count(),0)
  const first=answer.locator('[data-reference="S1"]')
  await first.press('Enter')
  const modal=answer.getByRole('dialog')
  await modal.waitFor()
  assert.equal(await turns.first().locator('dialog').count(),0)
  assert.equal(await modal.locator('.sdCellGrid tr').count(),4)
  assert.equal(await modal.locator('tr[data-linked=true]').count(),1)
  assert.match(await modal.innerText(),/9007199254740993\.265/)
  assert.match(await modal.innerText(),/SUM\(C2:C3\)/)
  assert.match(await modal.innerText(),he?/נוסחה שמורה/:/Saved formula/)
  assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().right<=innerWidth))
  assert.ok(await modal.locator('header strong').evaluate(el=>{
    const r=el.getBoundingClientRect()
    return r.left>=0&&r.right<=innerWidth&&[...el.closest('header').querySelectorAll('button')].every(button=>{
      const b=button.getBoundingClientRect()
      return b.right<=r.left||b.left>=r.right
    })
  }))
  const next=modal.getByRole('button',{name:he?'המקור הבא':'Next source'})
  await next.click()
  await modal.locator('mark').waitFor()
  assert.equal(await modal.locator('mark').textContent(),'t-97')
  assert.equal(await modal.locator('img,a').count(),0)
  await modal.getByRole('button',{name:he?'העתקת הקטע עם פרטי המקור':'Copy excerpt with source'}).click()
  assert.equal(await page.evaluate(()=>window.copied),'[S2] מכתב אישור.txt · '+(he?'שורה 13':'line 13')+'\n'+decision.citations[1].text)
  await next.press(he?'ArrowLeft':'ArrowRight')
  await modal.getByText('Last line',{exact:true}).waitFor()
  assert.match(await modal.locator('header').innerText(),he?/שורה בגוף ההודעה 17/:/body line 17/)
  const selector=modal.getByRole('combobox',{name:he?'מעבר למקור':'Go to source'})
  await selector.selectOption('3')
  assert.match(await modal.locator('header').innerText(),he?/עמוד 5 · \+120/:/page 5 · \+120/)
  assert.match(await modal.innerText(),/This is prose/)
  await selector.selectOption('4')
  assert.match(await modal.locator('header').innerText(),/JSON · page 12/)
  assert.equal(await next.isDisabled(),true)
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'detached'})
  assert.equal(await first.evaluate(el=>document.activeElement===el),true)
  await answer.locator('.sdDecisionSources button[aria-expanded=false]').click()
  await answer.locator('.sdDecisionSources button[aria-haspopup=dialog]').last().click()
  assert.match(await modal.locator('header').innerText(),/Notes.json/)
  await modal.getByRole('button',{name:he?'סגירת המקור':'Close evidence'}).click()
  await answer.locator('.sdDataProof summary').click()
  assert.match(await answer.locator('.sdDataProof').innerText(),he?/פעולות שנבדקו · 8/:/Operations checked · 8/)
  assert.ok(await answer.locator('.sdDecision,.sdDecisionDetails').evaluateAll(items=>items.every(x=>x.scrollWidth<=x.clientWidth+1)))
})

test('Hebrew receipt notices localize worker metadata but retain fields, source positions and exact text',async t=>{
  const warnings=['3 saved formula results may be stale.','amount_usd: 29 null values excluded',
    'Excerpts available from 6 of 23 matching documents.','Future unknown warning.']
  const {answer}=await render(t,'he',{...d,warnings,investigation:undefined,
    verification:{operations:1,identities:0,sourceTables:1,schemaReused:true}},'נבדק [S1]')
  const original=answer.locator('.sdDataNotes li')
  assert.deepEqual(await original.evaluateAll(l=>l.map(x=>x.title)),warnings)
  const body=await answer.innerText()
  assert.match(body,/לא עדכניות · 3/)
  assert.match(body,/amount_usd · 29/)
  assert.match(body,/מתוך 6 מבין 23/)
  assert.match(body,/Future unknown warning/)
  assert.match(body,/עמוד 6/)
  assert.doesNotMatch(body,/saved formula|page 6|values excluded/)
  await answer.locator('.sdDataProof summary').click()
  assert.match(await answer.locator('.sdDataChecks').innerText(),/בדיקת גרסאות המקורות/)
  await answer.locator('[data-reference="S1"]').click()
  assert.equal(await answer.locator('[data-evidence="S1"] p').textContent(),unsafe)
})

function queryReceipt(metrics,columns,row,group=[]){
  return {version:'8'.repeat(64),plan:{kind:'query',group,filters:[],metrics},rows:[row],columns,
    sql:'SELECT sum("Net_sales") FROM t0',parameters:[],sources:['מכירות July.csv'],
    warnings:[],citations:[],cached:false,complete:true,elapsedMs:90,matched:'13',total:'13'}
}
const metric=(op,column,other='')=>({op,column,other})

for(const locale of ['en','he'])test('aggregate captions and exact numeric directions in '+locale,async t=>{
  const he=locale==='he'
  const fields=['count','count(Amount)','missing(Amount)','sum(Net_sales)','quantile(עלות, 0.995)']
  const values=['13','10','3','-9007199254740993.20','0.00250']
  const query=queryReceipt([metric('count','*'),metric('count','Amount'),metric('missing','Amount'),
    metric('sum','Net_sales'),metric('quantile','עלות','0.995')],fields,values)
  const text=fields.map((f,i)=>f.replaceAll('_',' ')+' · **'+values[i]+'**').join('\n\n')+
    '\n\nQuoted sum(Net sales) · **3**'
  const {answer,page}=await render(t,locale,query,text)
  const translated=['מספר הרשומות','מספר הערכים שאינם חסרים (Amount)','מספר הערכים החסרים (Amount)',
    'סכום (Net_sales)','אחוזון 99.5 (עלות)']
  const headings=answer.locator('th')
  assert.deepEqual(await headings.allTextContents(),he?translated:fields)
  assert.deepEqual(await answer.locator('td').allTextContents(),values)
  const lines=answer.locator('.sdDataAnswer p')
  assert.deepEqual(await lines.allTextContents(),[...(he?translated:fields.map(f=>f.replaceAll('_',' '))).map(
    (f,i)=>f+' · '+values[i]),'Quoted sum(Net sales) · 3'])
  if(he){
    assert.deepEqual(await headings.evaluateAll(xs=>xs.map(el=>el.title)),fields)
    assert.equal(await lines.nth(3).evaluate(el=>getComputedStyle(el).direction),'rtl')
    assert.equal(await lines.nth(3).locator('bdi bdi').evaluate(el=>getComputedStyle(el).direction),'ltr')
    assert.equal(await lines.nth(4).locator('bdi bdi').evaluate(el=>getComputedStyle(el).direction),'rtl')
  }
  const negative=lines.nth(3).locator('strong')
  assert.equal(await negative.evaluate(el=>getComputedStyle(el).direction),'ltr')
  assert.ok(await negative.evaluate(el=>{
    const left=i=>{const r=document.createRange();r.setStart(el.firstChild,i);r.setEnd(el.firstChild,i+1);return r.getBoundingClientRect().left}
    return left(0)<left(1)
  }))
  await answer.getByRole('button',{name:he?'העתקת התוצאות':'Copy results',exact:true}).click()
  assert.equal(await page.evaluate(()=>window.copied),fields.join('\t')+'\n'+values.join('\t'))
  await answer.locator('.sdDataProof summary').click()
  assert.equal(await answer.locator('.sdDataProof pre').textContent(),query.sql)
  assert.deepEqual(await page.evaluate(()=>window.props.d),query)
  assert.ok(await answer.locator('.sdDataAnswer,.sdDataResult,header').evaluateAll(nodes=>
    nodes.every(el=>el.scrollWidth<=el.clientWidth+1)))
})

test('Hebrew chart and table distinguish original aliases from generated aggregates',async t=>{
  const query=queryReceipt([metric('avg','מחיר')],['sum(Amount)','avg(מחיר)'],['First','-12.300'],['sum(Amount)'])
  query.rows.push(['שני','17.400'])
  const {answer}=await render(t,'he',query,'בדיקה')
  const title='sum(Amount) · ממוצע (מחיר)'
  assert.equal(await answer.locator('.sdDataBars').getAttribute('aria-label'),title)
  assert.equal(await answer.locator('header>bdi').textContent(),title)
  await answer.getByRole('button',{name:'טבלה',exact:true}).click()
  assert.deepEqual(await answer.locator('th').allTextContents(),['sum(Amount)','ממוצע (מחיר)'])
  assert.deepEqual(await answer.locator('td').allTextContents(),query.rows.flat())
})

test('Hebrew keeps source headers and mismatched aliases, including names resembling functions',async t=>{
  const query=queryReceipt([metric('sum','Price')],['count','avg(Price)'],['12','8.20'],['count'])
  const {answer}=await render(t,'he',query,'count · **12**\n\navg(Price) · **8.20**')
  assert.deepEqual(await answer.locator('th').allTextContents(),query.columns)
  assert.deepEqual(await answer.locator('.sdDataAnswer p').allTextContents(),['count · 12','avg(Price) · 8.20'])
})

test('Hebrew forecast distinguishes prediction bounds and preserves the exact output',async t=>{
  const fields=['next_period','slope','R²','observations','95% PI lower','95% PI upper']
  const query=queryReceipt([metric('forecast','Total','Period')],fields,['3.01','1.00','0.85','6','0.60','5.42'])
  const {answer}=await render(t,'he',query,'next period · **3.01**')
  const columns=await answer.locator('th').allTextContents()
  assert.equal(columns[0],'תחזית לתקופה הבאה')
  assert.match(columns[4],/תחתון.*ניבוי.*95%/)
  assert.match(columns[5],/עליון.*ניבוי.*95%/)
  assert.equal(await answer.locator('.sdDataAnswer p').textContent(),'תחזית לתקופה הבאה · 3.01')
  assert.deepEqual(await answer.locator('td').allTextContents(),query.rows[0])
})

test('Hebrew scalar matching never assigns an ambiguous header or rounds an extreme percentile',async t=>{
  const query=queryReceipt([metric('sum','net_sales'),metric('quantile','amount','0.9999999999999999')],
    ['sum(net sales)','sum(net_sales)','quantile(amount, 0.9999999999999999)'],
    ['10','10','-4.20e-12'],['sum(net sales)'])
  const text='sum(net sales) · **10**\n\nsum(net sales) · **10**\n\nquantile(amount, 0.9999999999999999) · **-4.20e-12**'
  const {answer}=await render(t,'he',query,text)
  assert.deepEqual(await answer.locator('.sdDataAnswer p').allTextContents(),
    ['sum(net sales) · 10','sum(net sales) · 10','אחוזון 99.99999999999999 (amount) · -4.20e-12'])
  assert.equal(await answer.locator('.sdDataAnswer strong').last().getAttribute('dir'),'ltr')
})

const docs={sources:[],approximate:false,peakBytes:0,plan:{kind:'search',terms:'alpha',metrics:[],group:[]},version:'b'.repeat(64),sql:'',parameters:[],
  columns:[],rows:[],warnings:[],citations:d.citations,cached:false,complete:true,limited:true,elapsedMs:500,
  coverage:{documents:12345,matchedDocuments:73,representedDocuments:1,sections:40200,representedSections:1,
    passages:76000,matchedPassages:413},matched:'413',total:'76000',indexedFiles:12000,ingestMs:135000,
  verification:{operations:1,identities:0,sourceTables:0}}

for(const locale of ['en','he'])test('document scope, match count and selected evidence stay distinct in '+locale,async t=>{
  const {answer,he}=await render(t,locale,docs,'[S1]')
  const scope=answer.locator('.sdDocumentCoverage')
  assert.deepEqual(await scope.locator('bdi[dir=ltr]').allTextContents(),['12,345','73','1 / 73'])
  assert.match(await scope.innerText(),he?/מוצגים קטעים נבחרים בלבד/:/Selected excerpts only/)
  assert.doesNotMatch(await scope.innerText(),/Partial coverage|כיסוי חלקי|[Pp]ublication|פרסום/)
  assert.ok(await scope.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert.equal(await answer.locator('details[open]').count(),0)
  await answer.locator('[data-reference=S1]').click()
  await answer.locator('[data-evidence=S1] p').waitFor()
  await answer.locator('.sdDataProof>summary').click()
  const details=await answer.locator('.sdDataChecks').innerText()
  assert.match(details,/413 \/ 76,000/)
  assert.match(details,/1 \/ 40,200/)
  assert.match(details,he?/מסמכים שנוספו לאינדקס · 12,000/:/Newly indexed documents · 12,000/)
})

for(const locale of ['en','he'])test('withheld evidence needs an explicit status in '+locale,async t=>{
  const {answer,he}=await render(t,locale,{...docs,complete:false,limited:false,citations:[],
    plan:{...docs.plan,comparison:'publication'},coverage:{...docs.coverage,matchedDocuments:0,representedDocuments:0,
      representedSections:0,matchedPassages:0},matched:'0',
    verification:{...docs.verification,publication:{version:1,status:'withheld'}}},'…')
  const scope=answer.locator('.sdDocumentCoverage')
  assert.deepEqual(await scope.locator('strong').allTextContents(),he?
    ['אין די ראיות להשוואת מועדי הפרסום','כיסוי חלקי']:['Publication comparison withheld','Partial coverage'])
  assert.deepEqual(await scope.locator('bdi').allTextContents(),['12,345','0'])
  assert.ok(await scope.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
})

test('cached evidence does not imply a new search or a publication check',async t=>{
  for(const [status,expected] of [['verified','Publication evidence checked'],['reused','Saved publication evidence rechecked'],[undefined,null]]){
    const {answer}=await render(t,'en',{...docs,cached:true,indexedFiles:0,plan:{...docs.plan,comparison:'publication'},
      verification:{...docs.verification,publication:status?{version:1,status}:undefined}},'…')
    const scope=await answer.locator('.sdDocumentCoverage').innerText()
    if(expected)assert.ok(scope.includes(expected))
    else assert.doesNotMatch(scope,/publication/i)
    assert.match(await answer.locator('.sdDataProof>summary').innerText(),/Saved result/)
  }
})

test('the frequency union is separate from readable documents and search results',async t=>{
  const {answer}=await render(t,'he',{...docs,complete:false,limited:false,plan:{...docs.plan,comparison:'frequency'},
    frequency:{counts:[73],readable:12000,readers:1,byMatches:[[73]]}},'…')
  const scope=answer.locator('.sdDocumentCoverage')
  assert.deepEqual(await scope.locator('bdi').allTextContents(),['12,000 / 12,345','73','1 / 73'])
  assert.match(await scope.innerText(),/מסמכים עם לפחות ביטוי אחד/)
  assert.doesNotMatch(await scope.innerText(),/תואמים|קטעים נבחרים/)
})

test('the inventory row limit does not imply partial indexing',async t=>{
  const {answer}=await render(t,'en',{...docs,plan:{...docs.plan,kind:'overview',inventory:'documents'},
    coverage:undefined,citations:[],columns:['ID','Source','Passages'],matched:'80',total:'12345',
    rows:Array.from({length:80},(_,i)=>['t'+i,'Document '+i,'7']),
    documentStats:{files:12345,readable:12345,excluded:0,passages:76000,sections:40200,ocr:0}},'…')
  const scope=answer.locator('.sdDocumentCoverage')
  assert.deepEqual(await scope.locator('bdi').allTextContents(),['12,345 / 12,345','80 / 12,345'])
  assert.doesNotMatch(await scope.innerText(),/Partial coverage|Matching documents|excerpts/)
})

test('summary coverage reports searchable documents instead of a search match count',async t=>{
  const {answer}=await render(t,'he',{...docs,complete:false,plan:{...docs.plan,kind:'summary',terms:''},
    coverage:{...docs.coverage,matchedDocuments:12000,matchedPassages:76000},matched:'76000'},'[S1]')
  const scope=answer.locator('.sdDocumentCoverage')
  assert.deepEqual(await scope.locator('bdi').allTextContents(),['12,000 / 12,345','1 / 12,000','1 / 40,200'])
  assert.match(await scope.innerText(),/מסמכים זמינים לחיפוש/)
  assert.doesNotMatch(await scope.innerText(),/מסמכים תואמים/)
  await answer.locator('.sdDataProof>summary').click()
  assert.match(await answer.locator('.sdDataChecks').innerText(),/קטעים באינדקס · 76,000/)
})

test('final-step counts cannot describe an entire investigation',async t=>{
  const {answer}=await render(t,'en',{...d,coverage:docs.coverage},'[Q1]')
  assert.equal(await answer.locator('.sdDocumentCoverage').count(),0)
  await answer.locator('.sdDataProof>summary').click()
  assert.match(await answer.locator('.sdDataChecks').innerText(),/Final step · Documents represented · 1 \/ 12,345/)
})

test('Hebrew answer keeps exact tally operands and emphasized numeric fractions in their recorded order',async t=>{
  const data={...d,matched:'9007199254740993',total:'9007199254741000',
    investigation:{...d.investigation,compiled:true,offset:1000,remaining:98}}
  const exact=data.matched+' / '+data.total
  const compiled='1002 / 1100',formatted='1,702 / 1,802'
  const {answer,page}=await render(t,'he',data,'שורות תוצאה מוצגות · '+exact+
    '\n\nשאילתות שהושלמו · '+compiled+'\n\nמסמכים זמינים לחיפוש · **'+formatted+'**'+
    '\n\nשורות תוצאה מוצגות · 2 / 3')
  const paragraphs=answer.locator('.sdDataAnswer p')
  assert.deepEqual(await paragraphs.locator('bdi[dir=ltr]').allTextContents(),[exact,compiled])
  assert.equal(await paragraphs.nth(2).locator('strong[dir=ltr]').textContent(),formatted)
  assert.equal(await paragraphs.nth(3).locator('bdi').count(),0)
  assert.ok(await paragraphs.evaluateAll(nodes=>nodes.every(node=>node.scrollWidth<=node.clientWidth+1)))
  const copied=await page.evaluate(()=>window.exported)
  assert.ok(copied.includes(exact)&&copied.includes(compiled)&&copied.includes(formatted))
})

for(const locale of ['en','he'])test('reformulated retrieval records both verified search attempts in '+locale,async t=>{
  const receipt={version:'a'.repeat(64),plan:{kind:'search',table:'*',terms:'travel reimbursement',group:[],metrics:[],format:'none'},
    columns:[],rows:[],sql:'',parameters:[],matched:'3',total:'19',complete:true,cached:false,approximate:false,limited:false,
    elapsedMs:15,peakBytes:1024,sources:['Travel.pdf'],warnings:[],citations:[{id:'t0',name:'Travel.pdf',location:'page 1',text:'Travel reimbursement is available.'}],
    verification:{operations:2,identities:0,sourceTables:1,searchRetry:{initial:{terms:'החזר נסיעה',matched:'0'},
      alternate:{terms:'travel reimbursement',matched:'3',complete:true},status:'completed'}}}
  const {answer,he}=await render(t,locale,receipt,'Travel reimbursement is available. [S1]')
  await answer.locator('.sdDataProof > summary').click()
  const checks=answer.locator('.sdDataChecks')
  assert.match(await checks.innerText(),he?/חיפוש ראשוני/:/Initial search/)
  assert.match(await checks.innerText(),he?/חיפוש חלופי/:/Alternate search/)
  assert.deepEqual(await checks.locator('small').filter({hasText:/Initial search|חיפוש ראשוני/}).locator('bdi').allTextContents(),['החזר נסיעה','0'])
  assert.deepEqual(await checks.locator('small').filter({hasText:/Alternate search|חיפוש חלופי/}).locator('bdi').allTextContents(),['travel reimbursement','3'])
})

for(const locale of ['en','he'])test('derived mean shows exact operands and its actual verification in '+locale,async t=>{
  const receipt={version:'a'.repeat(64),plan:{kind:'investigate',table:'t0',group:[],metrics:[],format:'none'},
    columns:['Average · Amount'],rows:[['-19/3']],sql:'',parameters:[],matched:'1',total:'1',complete:true,
    cached:true,approximate:false,limited:false,elapsedMs:0,peakBytes:0,sources:['values.csv'],warnings:[],citations:[],
    verification:{operations:0,identities:1,sourceTables:1,composition:{version:1,kind:'mean',field:'Amount',population:'5',
      sum:{turn:'sum',sql:'SELECT sum(Amount) FROM t0',value:'-19'},
      count:{turn:'count',sql:'SELECT count(Amount) FROM t0',value:'3'}}}}
  const {answer,he}=await render(t,locale,receipt,'**-19/3**')
  const summary=answer.locator('.sdDataProof > summary')
  assert.match(await summary.innerText(),he?/חושב מתוצאות קודמות/:/Calculated from earlier results/)
  await summary.click()
  assert.match(await answer.locator('.sdDataChecks').innerText(),he?/שני חישובים קודמים/:/Two earlier verified calculations/)
  assert.deepEqual(await answer.locator('.sdDataCounts dd').allTextContents(),['-19','3','5'])
  assert.match(await answer.locator('.sdDataCounts').innerText(),/values\.csv/)
  assert.equal(await answer.locator('.sdDataProof pre').count(),0)
  assert.equal(await answer.locator('.sdDataResult td').textContent(),'-19/3')
})
