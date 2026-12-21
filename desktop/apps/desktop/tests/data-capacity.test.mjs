import {before,test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

// Synthetic rental quotes. Proposals enter through the model boundary so
// the actual source checks, binding, arithmetic and history remain in use.
let capacity,lots,decide,prepareCollection,indexFor
before(async()=>{
  const code=['dataCapacity','dataCollection'].map(file=>'export * from '+JSON.stringify(
    fileURLToPath(new URL('../src/chat/'+file+'.ts',import.meta.url)))).join('\n')
  const bundle=await rolldown({input:'rental',platform:'node',plugins:[{
    name:'rental',resolveId:id=>id==='rental'?'\0rental':id==='@tauri-apps/api/core'?'\0ipc':undefined,
    load:id=>id==='\0rental'?code:id==='\0ipc'?'export class Channel{};export const invoke=(cmd,{message})=>globalThis.rentalIPC(cmd,message)':undefined
  }]})
  const {output}=await bundle.generate({format:'es'})
  await bundle.close()
  ;({capacity,lots,decide,prepareCollection,indexFor}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=rental.mjs').toString('base64')))
})

const terms={demand:55,periods:3,pack:7,price:1.25,limit:9,currency:'EUR',deadline:'16:20'}
const question='What should we order for the art festival and how much will it cost?'
const silent=()=>{}
const noModel=()=>assert.fail('Unexpected model call')
const proposal=(changes={})=>async purpose=>{
  assert.equal(purpose,'data_terms')
  return JSON.stringify({...terms,...changes})
}
const source=(n,name,lines,kind='document')=>({id:'t'+n,name,kind,
  parts:lines.map((text,i)=>({location:'line '+(i+1),text}))})
const inventory=()=>({complete:true,records:[],sources:[
  source(0,'requirements.txt',['The final demand is 55 audio guides for three consecutive days.']),
  source(1,'stores.xlsx',[
    'A1=Equipment ID | B1=Units',
    'A2=M-502 | B2=20',
    'A3=K-972 | B3=12',
    'A4=P-800 | B4=20',
    'A5=Reported | B5=52 [saved SUM(B2:B4)]'
  ],'table'),
  source(2,'labels.eml',['M-502 and P-800 are two codes for one shipment. They describe the same physical inventory.']),
  source(3,'rental.txt',[
    'Audio equipment rental offer. Issued at 07:10.',
    'Response deadline',
    '16:20 local time',
    'The hire covers three consecutive days.',
    'Price and minimum order',
    'Rate per unit per day | Units per pack | Packs available',
    'EUR 1.25 7 9',
    'Acceptance',
    'No order was placed. Only written acceptance from the museum director is binding.'
  ])
]})
function addRelease(input,extra=[]){
  const bundle=structuredClone(input)
  bundle.sources.push(source(4,'dispatch.txt',[
    'Additional stock, free of charge for all three days',
    'Serial range | Crates | Units per crate | Status',
    '501-503 3 2 approved','602-605 4 2 pending',...extra
  ]))
  return bundle
}
const ask=(bundle,question,read=proposal(),prior,lang='en')=>capacity(bundle,question,lang,read,prior,silent)
async function decline(run){
  try{assert.equal(await run(),undefined)}
  catch(e){if(!['data_coverage','data_verification','data_changed'].includes(e.message))throw e}
}

test('whole-lot math is exact for decimal prices and rejects above-limit orders',()=>{
  for(let available=0;available<75;available++){
    const got=lots(terms,available)
    assert.ok(got.units+available>=terms.demand)
    assert.ok(!got.units||got.units+available-terms.pack<terms.demand)
    assert.equal(got.cents,got.units*125*3)
    assert.equal(got.spare,got.units+available-terms.demand)
  }
  assert.throws(()=>lots({...terms,limit:2},0),/data_coverage/)
  assert.throws(()=>lots({...terms,price:1e16},0),/data_coverage/)
})

test('spare units are exact even when adding inventory and order would exceed safe integer precision',()=>{
  const n=Number.MAX_SAFE_INTEGER
  assert.equal(lots({...terms,demand:n,pack:4},n-2).spare,2)
})

test('cross-referenced inventory is counted once, pending stock stays excluded and variants are independent',async()=>{
  const input=inventory()
  const first=await ask(input,question)
  assert.equal(first.price,10500)
  assert.equal(first.citations.find(x=>x.name==='stores.xlsx').location,'B2:B4 · B5')
  assert.match(first.citations.find(x=>x.name==='labels.eml').text,/M-502.*P-800/)
  const second=await ask(addRelease(input),'Update the previous recommendation.',noModel,first)
  assert.equal(second.price,7875)
  assert.match(second.content,/38/)
  assert.match(second.content,/4 × 2 = 8/)
  assert.ok(second.values.some(x=>x.value==='EUR 26.25'))
  const variants=await ask(addRelease(input),'Compare plus two versus plus six.',noModel,second)
  assert.match(variants.content,/EUR 26\.25/)
  assert.deepEqual(variants.values.map(x=>x.value),['EUR 78.75','EUR 105'])
  const single=await ask(addRelease(input),'How much more for another six?',noModel,second)
  assert.match(single.content.split('\n')[0],/EUR 26\.25/)
  assert.deepEqual(single.values.map(x=>x.value),['EUR 105'])
})

test('draft consequences require a conditional guarantee and cite its source',async()=>{
  const input=inventory()
  const q='Draft a purchase order approval.'
  await decline(()=>ask(input,q))
  const offer=input.sources[3]
  offer.parts.push({location:'line 10',text:'We guarantee delivery of the units upon written acceptance by the deadline.'})
  const result=await ask(input,q)
  assert.match(result.content,/Draft only.*16:20/)
  assert.match(result.citations[0].text,/guarantee delivery/)
  const draft=await ask(input,'נסח טיוטה ללקוח עם מועד אחרון למענה ומה יקרה אם לא נאשר בזמן.',noModel,result,'he')
  assert.match(draft.content,/טיוטה בלבד.*16:20/)
  assert.match(draft.content,/אין בהצעה התחייבות לזמינות/)
  assert.match(draft.citations[0].text,/written acceptance by the deadline/)
  const english=await ask(input,'Draft an order and explain what happens if we miss the deadline.',noModel,result)
  assert.match(english.content,/availability is not guaranteed/)
  assert.equal(await ask(input,'Draft an order for another four units.',noModel,result),undefined)
  offer.parts.push({location:'line 11',text:'This guarantee remains valid beyond the deadline.'})
  await decline(()=>ask(input,q))
})

test('broken totals, conflicting duplicate quantities and unsafe releases cannot become verified answers',async()=>{
  for(const edit of [
    b=>b.sources[1].parts[4].text='B5=62 [saved SUM(B2:B4)]',
    b=>{b.sources[1].parts[3].text='A4=P-800 | B4=21';b.sources[1].parts[4].text='B5=53 [saved SUM(B2:B4)]'},
    b=>b.sources[4].parts[2].text='501-502 3 2 approved',
    b=>b.sources[4].parts[0].text='Additional inventory for three days with delivery costs',
    b=>b.complete=false
  ]){
    const b=addRelease(inventory())
    edit(b)
    await decline(()=>ask(b,question))
  }
})

test('overlapping release ranges cannot count the same units twice',async()=>{
  await decline(()=>ask(addRelease(inventory(),['503-509 7 2 approved']),question))
})

test('an incoming dispatch cannot quietly change demand while inheriting an earlier recommendation',async()=>{
  const input=inventory()
  const prior=await ask(input,question)
  const next=addRelease(input,['Revised final demand is 74 audio guides. This replaces all previous estimates.'])
  await decline(()=>ask(next,'Update the order.',proposal(),prior))
})

test('occurrence in a contract is insufficient to bind a duration or a deadline',async()=>{
  // The limit is a valid number and the issuance time is a valid clock
  // reading. Neither is evidence for the proposed semantic role.
  for(const changes of [{periods:terms.limit},{deadline:'07:10'},{pack:terms.limit,limit:terms.pack}])
    await decline(()=>ask(inventory(),question,proposal(changes)))
  const inline=inventory()
  inline.sources[3].parts.splice(1,2,{location:'line 2',text:'Response deadline is 16:20 local time.'})
  assert.equal((await ask(inline,question)).price,10500)
  await decline(()=>ask(inline,question,proposal({deadline:'06:20'})))
})

test('a past absence of orders cannot overrule a later affirmative signature in either language',async()=>{
  const input=inventory()
  const prior=await ask(input,question)
  const proof=await ask(input,'Who signed the order and when?',noModel,prior)
  assert.match(proof.content,/do not establish/)
  assert.ok(proof.citations.every(c=>c.name==='rental.txt'))
  const negative=inventory()
  negative.sources[3].parts.at(-1).text='No order was signed.'
  assert.match((await ask(negative,'Who signed the order?')).content,/do not establish/)
  for(const statement of ['Maya signed the order at 09:30.','מאיה חתמה על ההזמנה בשעה 09:30.']){
    const updated=structuredClone(input)
    updated.sources.push(source(4,'delivery.txt',[statement]))
    await decline(()=>ask(updated,'Who signed the order and when?',proposal(),prior))
  }
  const deadline=await ask(input,'When is the order deadline?',noModel,prior)
  assert.doesNotMatch(deadline?.content??'',/signer|signing/)
})

test('collection history reuses terms only in an unchanged contiguous grant scope',async()=>{
  const caller=(version,body)=>({role:'user',content:body,datasets:[{id:'grant',version,files:4}]})
  const initial=caller('original',question)
  const run=(previous,q,model)=>decide({id:'test',messages:[...previous,q]},q.datasets,inventory(),'en',model,silent,1024,true)
  const answer=await run([],initial,proposal())
  assert.ok(answer.data.complete)
  const prior=[initial,{...answer,role:'assistant',state:'done'}]
  const same=await run(prior,caller('original',question),noModel)
  assert.equal(same.data.decision.price,answer.data.decision.price)
  let requests=0
  const changed=await run(prior,caller('changed',question),async purpose=>{requests++;return proposal()(purpose)})
  assert.equal(requests,1)
  assert.equal(changed.data.version,'changed')
})

test('incremental indexing reads only the new grant and revalidates the original before publishing',async t=>{
  const owner='room',signal=new AbortController().signal
  const original=[{id:'stock',version:'a',files:4,bytes:8192}]
  const refs=[...original,{id:'change',version:'b',files:1,bytes:1024}]
  const calls=[]
  let changed=true
  t.after(()=>{delete globalThis.rentalIPC})
  globalThis.rentalIPC=(cmd,m)=>{
    assert.equal(cmd,'data')
    assert.equal(m.owner,owner)
    calls.push([m.op,m.sources])
    if(m.op==='list')return changed?[{...original[0],version:'revised'},refs[1]]:refs
    assert.equal(m.op,'inspect')
    if(m.sources[0]==='stock')return {version:'a',bundle:inventory()}
    const release=addRelease(inventory()).sources.at(-1)
    return {version:'b',bundle:{complete:true,sources:[{...release,id:'t0'}],records:[]}}
  }
  await prepareCollection(owner,original,[],signal,silent)
  assert.equal(indexFor('elsewhere',original),undefined)
  await assert.rejects(prepareCollection(owner,refs,original,signal,silent),/data_changed/)
  assert.equal(indexFor(owner,refs),undefined)
  changed=false
  await prepareCollection(owner,refs,original,signal,silent)
  assert.deepEqual(calls,[['inspect',['stock']],['inspect',['change']],['list',['stock','change']],
    ['inspect',['change']],['list',['stock','change']]])
  const next=indexFor(owner,refs)
  assert.equal(next.added,1)
  assert.equal(next.bundle.sources.at(-1).id,'t4')
  assert.equal(indexFor(owner,original).bundle.sources.length,4)
})

test('demand increases and decreases use the original stock and each adjustment has an evidence trail',async()=>{
  const data=addRelease(inventory())
  const prior=await ask(data,question)
  for(const [request,locale] of [['Compare three fewer visitors versus five more.','en'],
    ['השווה בין שלושה פחות לבין עוד חמישה אנשים.','he'],['-3 vs +5?','en']]){
    const result=await ask(data,request,noModel,prior,locale)
    assert.deepEqual(result.values.map(x=>x.value),['EUR 52.50','EUR 105'])
    assert.match(result.values[0].label,/−3 · 52/)
    assert.match(result.values[1].label,/\+5 · 60/)
    assert.match(result.content,/EUR 52\.50/)
    assert.deepEqual(new Set(result.citations.map(c=>c.name)),new Set(data.sources.map(s=>s.name)))
    assert.match(result.citations.find(c=>c.name==='rental.txt').text,/EUR 1.25/)
  }
  const lower=await ask(data,'What if demand drops by 3?',noModel,prior)
  assert.match(lower.content,/Savings over the full period/)
  assert.match(lower.content,/EUR 26.25/)
  assert.equal(lower.price,prior.price)
})

test('same-cost headroom excludes pending inventory and respects the last available lot',async()=>{
  const data=addRelease(inventory())
  const prior=await ask(data,question)
  for(const [request,language] of [['How many additional participants at the same cost?','en'],
    ['כמה עוד אפשר לצרף בלי לשלם יותר?','he']]){
    const result=await ask(data,request,noModel,prior,language)
    assert.deepEqual(result.values.map(x=>x.value),['EUR 78.75','4','EUR 26.25'])
    assert.equal(result.formula,'38 + 21 − 55 = 4')
  }
  data.sources[3].parts[6].text='EUR 1.25 7 3'
  const last=await ask(data,'How many more at the same cost?',proposal({limit:3}))
  assert.match(last.content,/exhausts the quoted supply/)
  assert.equal(last.values.length,2)
})

test('an explicit deadline follow-up cites the part containing the deadline, not the issuance time',async()=>{
  const data=inventory(),prior=await ask(data,question)
  for(const [request,language] of [['When is the deadline?','en'],['עד מתי צריך לאשר את ההזמנה?','he']]){
    const result=await ask(data,request,noModel,prior,language)
    assert.match(result.content,/16:20/)
    assert.equal(result.values.at(0).value,'16:20')
    assert.match(result.citations[0].text,/Response deadline\n16:20/)
    assert.doesNotMatch(result.citations[0].text,/07:10/)
  }
})

test('unsupported conditions and ambiguous quantities cannot become procurement results',async()=>{
  const input=inventory()
  const prior=await ask(input,question)
  for(const q of ['What if demand rises by 2.5?','How much does it cost with another 2 days?',
      'What was the cost yesterday?','How much would a single additional seat cost?',
      'How much does each extra seat cost?', 'How much would it cost for one extra pack?',
      'כמה עלתה ההזמנה אתמול?', 'מה עלות ההזמנה לכל אדם?',
      'How much would the order cost if stock rises by 12?','Calculate the cost for another 3 or 4?',
      'What would the order cost for another 12%?','What if the order had a discount?',
      'מה מחיר ההזמנה עם עוד 2 לילות?','מה יקרה להזמנה אם המלאי יגדל ב־3?', 'מה מספר ההזמנה?'])
    assert.equal(await ask(input,q,noModel,prior),undefined,q)
})

test('presentation preserves the final cent at large exact prices',async()=>{
  const data=inventory(),demand=27300000000039,limit=3900000000001
  data.sources[0].parts[0].text='Final demand is '+demand+' units'
  data.sources[3].parts[6].text='EUR 1.01 7 '+limit
  const result=await ask(data,question,proposal({price:1.01,demand,limit}))
  assert.equal(result.price,8271900000002121)
  assert.match(result.content,/EUR 82,719,000,000,021\.21/)
})

test('ratio follow-ups retain only the preceding verified request on the same grants',async()=>{
  const rows=['2032-02-01','2032-02-02'].map((day,i)=>({id:'t'+i,values:[day,String(i+1),'2']}))
  const data={complete:true,sources:rows.map(({id})=>({id,kind:'table',name:id+'.json',parts:[]})),
    records:[{columns:['date','used','capacity'],rows}]}
  const turn=(q,version='same')=>({role:'user',content:q,datasets:[{id:'grant',version,files:2}]})
  const query=(previous,q)=>decide({id:'demo',messages:[...previous,q]},q.datasets,data,'en',noModel,silent,0,false)
  const q=turn('Which day had the highest utilization?')
  const answer=await query([],q)
  assert.equal(answer.data.decision.values[0].value,'2032-02-02')
  const prior=[q,{...answer,role:'assistant',state:'done'}]
  const next=await query(prior,turn('And the lowest?'))
  assert.equal(next.data.decision.values[0].value,'2032-02-01')
  assert.equal(await query(prior,turn('And the lowest?','changed')),undefined)
  prior[1].data.complete=false
  assert.equal(await query(prior,turn('And the lowest?')),undefined)
})

function typedQuote(){
  const input=inventory()
  input.sources[3].parts[6].text='EUR 1.25 | 7 | 9'
  return input
}

test('explicit final needs and a typed rate table work without loading a model',async()=>{
  for(const [lang,need,prompt] of [
    ['en','Final demand is 55 audio guides for three days.','How much should we order?'],
    ['he','נדרשים 55 מכשירים לשלושה ימים.','מה עלות ההזמנה?']
  ]){
    const input=typedQuote()
    input.sources[0].parts[0].text=need
    const result=await capacity(input,prompt,lang,noModel,undefined,silent,false)
    assert.equal(result.binding,'direct')
    assert.equal(result.price,10500)
    assert.deepEqual(result.terms,terms)
    assert.equal((await capacity(input,prompt,lang,noModel,result,silent,false)).binding,'reused')
  }
})

test('incompatible billing and demand units block the calculation instead of being guessed',async()=>{
  for(const need of ['We need 2 extra units.','We need 5 packs.','We need 3 days for a class of 57.',
    'Final demand is 45. Final headcount is 86.', 'נדרשים 12 ימים.', 'נדרשים 23 או 24 מכשירים.']){
    const b=typedQuote()
    b.sources[0].parts[0].text=need
    await assert.rejects(ask(b,question,noModel),/data_demand/)
  }
  for(const clause of ['A 10% service fee applies.','Minimum purchase is three packs.',
    'The first seven are free.','מחיר לפני מע"מ']){
    const b=typedQuote()
    b.sources[3].parts.push({location:'p7',text:clause})
    await assert.rejects(ask(b,question,noModel),/data_pricing/)
    b.sources[3].parts[6].text='EUR 1.25 7 9'
    await assert.rejects(ask(b,question,noModel),/data_pricing/)
  }
})

test('billing, demand and free releases must cover the same duration and unit',async()=>{
  for(const input of [typedQuote(),inventory()]){
    input.sources[3].parts[5].text='Rate per unit per week | Units per pack | Packs available'
    input.sources[3].parts.push({location:'p8',text:'The office is open on weekdays and weekends.'})
    await assert.rejects(ask(input,question,noModel),/data_pricing/)
  }
  for(const requested of ['three weeks','four days']){
    const input=typedQuote()
    input.sources[0].parts[0].text='Final demand is 55 units for '+requested+'.'
    await assert.rejects(ask(input,question,noModel),/data_pricing/)
  }
  const release=addRelease(typedQuote())
  release.sources[4].parts[0].text='Additional stock, free of charge for three hours'
  await assert.rejects(ask(release,question,noModel),/data_coverage/)
})

test('Hebrew rate tables and 12-hour deadlines are normalized before verification',async()=>{
  const input=typedQuote()
  const offer=input.sources[3].parts
  offer[1].text='מועד אחרון'
  offer[2].text='4:20 p.m.'
  offer[3].text='השכירות למשך שלושה ימים'
  offer[5].text='תעריף ליחידה ליום | יחידות במארז | מארזים במלאי'
  const answer=await ask(input,'מה עלות ההזמנה?',noModel,undefined,'he')
  assert.equal(answer.binding,'direct')
  assert.deepEqual(answer.terms,terms)
  offer[5].text=offer[5].text.replace('ליום','לשעה')
  await assert.rejects(ask(input,question,noModel,answer),/data_pricing/)
})
