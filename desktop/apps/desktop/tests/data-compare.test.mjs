import test from 'node:test'
import assert from 'node:assert/strict'
import {compareResults} from '../src/chat/dataCompare.ts'

const ask='Investigate why revenue changed from January to February. First check the totals, then use '+
  'regional evidence to determine how volume and average order value contributed. What can we conclude and what remains unknown?'
function step(columns,rows,extra={}){
  return {columns,rows,total:String(rows.length),limited:false,sql:'SELECT * FROM t0',approximate:false,...extra}
}
function receipt(...steps){
  return {complete:true,limited:steps.some(s=>s.limited),investigation:{steps}}
}
const totals=step(['Period','Revenue'],[['January','160000'],['February','128000']])
const regional=step(['Period','Region','total_revenue','order_count','avg_order_value','monthly_total_rev',
  'region_share_pct','region_volume_pct'],[
  ['February','North','100000','1000','100.0','128000','78.125','55.55'],
  ['February','South','28000','800','35.0','128000','21.875','44.44'],
  ['January','North','100000','1000','100.0','160000','62.5','50.0'],
  ['January','South','60000','1000','60.0','160000','37.5','50.0']
],{approximate:true})

test('regional evidence produces a reconciled product difference in question order',()=>{
  const d=receipt(totals,regional)
  const copy=structuredClone(d)
  const result=compareResults(d,ask)
  assert.deepEqual(d,copy)
  assert.deepEqual([result.step,result.axis,result.before,result.after],[2,'Period','January','February'])
  assert.deepEqual(result.groups.map(g=>g.label),['North','South'])
  const [north,south]=result.groups
  assert.equal(north.changes[0].delta,'0')
  assert.equal(north.effects.firstEffect,'0')
  assert.equal(north.effects.secondEffect,'0')
  assert.deepEqual(south.changes[0],{field:'total_revenue',before:'60000',after:'28000',delta:'-32000'})
  assert.deepEqual(south.changes.map(v=>v.delta),['-32000','-200','-25','-32000','-15.625','-5.56'])
  assert.deepEqual(south.effects,{metric:'total_revenue',first:'order_count',second:'avg_order_value',
    firstEffect:'-9500',secondEffect:'-22500'})
  const reverse=compareResults(d,'Compare February against January')
  assert.deepEqual([reverse.before,reverse.after],['February','January'])
  assert.equal(reverse.groups[1].effects.firstEffect,'9500')
  assert.equal(reverse.groups[1].effects.secondEffect,'22500')
})

test('rank complete steps by aligned groups, numeric evidence and recency',()=>{
  const small=step(regional.columns.slice(0,3),regional.rows.map(r=>r.slice(0,3)))
  const rich=step([...totals.columns,'orders','price'],[['January','160000','2000','80'],['February','128000','1600','80']])
  const winner=(...steps)=>compareResults(receipt(...steps),ask)?.step
  assert.equal(winner(small,rich),1)
  assert.equal(winner(regional,small),1)
  assert.equal(winner(regional,small,regional,totals),3)
  assert.equal(winner({...regional,limited:true},totals),2)
  assert.equal(winner(totals,{...regional,total:'6'}),1)
  assert.equal(winner(totals,{...regional,sql:'SELECT * FROM t0 LIMIT 4'}),1)
})

test('incomplete, ambiguous, duplicate, unmatched, or missing groups cannot produce evidence',()=>{
  const {columns,rows}=regional
  const change=(i,value)=>rows.map((r,n)=>n===0?r.map((v,k)=>i===k?value:v):r)
  const bad=[
    {...regional,limited:true},{...regional,total:'3'},
    step(columns,[...rows,rows[0],rows[2]]),step(columns,rows.slice(1)),
    step(columns,change(1,'Central')),step(columns,change(1,'South')),
    step(columns,change(0,null)),step(columns,change(1,null)),step(columns,change(2,null)),
    step(columns,change(0,'March')),step(columns,change(1,' ')),step(columns,change(2,'NaN')),
    step(columns,change(2,'123x')),step(columns,change(2,'1e999999')),
    step(['Period','Value','VALUE'],[['January','2','2'],['February','4','4']]),
    step(['Period','Region'],[['January','East'],['February','East']]),
    step(['Period','Region','value'],[['January','a','1'],['February','b','2']]),
    step(['Period','Region','value'],[['January','a','1'],['February','a']]),
  ]
  for(const s of bad)assert.equal(compareResults(receipt(s),ask),undefined,JSON.stringify(s.rows[0]))
  assert.equal(compareResults({...receipt(totals),complete:false},ask),undefined)
  assert.equal(compareResults({complete:true,investigation:{steps:[totals],stop:'Interrupted'}},ask),undefined)
  assert.equal(compareResults({complete:true},ask),undefined)
})

test('temporal fallback requires a recognizable ordered pair in a temporal column',()=>{
  const compare=(field,a,b,question='How did sales change?')=>
    compareResults(receipt(step([field,'Sales'],[[a,'12'],[b,'7']])),question)
  for(const [field,later,earlier] of [
    ['fiscal_year','2026','2025'],['sale_date','2025-01-01','2024-02-29'],
    ['Quarter','2026-Q1','2025-Q4'],['Quarter','Q4','Q3'],['Period','July','April'],
    ['month','2025-06','2024-12'],['שנה','2024','2023']
  ]){
    const c=compare(field,later,earlier)
    assert.deepEqual([c.before,c.after,c.groups[0].label,c.groups[0].changes[0].delta],[earlier,later,'','5'])
  }
  assert.equal(compare('Period','2024-02-30','2024-03-01'),undefined)
  assert.equal(compare('Period','A','B'),undefined)
  assert.equal(compare('Region','Jan','Feb'),undefined)
  assert.equal(compare('Period','April','May',ask),undefined)
  assert.equal(compare('Period','January','March',ask),undefined)
  assert.equal(compare('Region','North','South','Northwest and South'),undefined)
  const named=compare('Region','North','South','Compare SOUTH with North')
  assert.deepEqual([named.axis,named.before,named.after],['Region','South','North'])
})

test('multiple dimensions stay separate and numeric region keys do not become changes',()=>{
  const c=compareResults(receipt(step(['Year','region_id','Channel','Amount'],[
    ['2024','01','Direct','1'],['2024','1','Direct','2'],['2025','1','Direct','4'],['2025','01','Direct','6']
  ])),'Compare 2024 with 2025')
  assert.deepEqual(c.groups.map(g=>[g.label,g.changes.length,g.changes[0].delta]),
    [['region_id=01 · Channel=Direct',1,'5'],['region_id=1 · Channel=Direct',1,'2']])
})

test('integers above 2^53, signed decimals, scientific notation and half cents stay exact',()=>{
  const exact=step(['year','units','unitPrice','netSales','offsetValue','scaleValue'],[
    ['2024','1','0.01','0.01','9007199254740993.01','-7.25e-19'],
    ['2025','2','0.02','0.04','9007199254740993.02','+5e-19']
  ])
  const group=compareResults(receipt(exact),'compare years').groups[0]
  assert.deepEqual(group.changes.map(v=>v.delta),['1','0.01','0.03','0.01','0.000000000000000001225'])
  assert.equal(group.effects.firstEffect,'0.015')
  assert.equal(group.effects.secondEffect,'0.015')
  assert.equal(group.changes.at(-1).before,'-7.25e-19')
})

test('Hebrew headers and month prefixes respect reverse time order',()=>{
  const s=step(['חודש','אזור','הכנסות','מספר הזמנות','שווי הזמנה ממוצע'],[
    ['ינואר','דרום','60000','1000','60'],['פברואר','דרום','28000','800','35']
  ])
  const c=compareResults(receipt(s),'למה ההכנסות השתנו מפברואר לינואר?')
  assert.deepEqual([c.before,c.after,c.groups[0].label],['פברואר','ינואר','דרום'])
  assert.deepEqual(c.groups[0].effects,{metric:'הכנסות',first:'מספר הזמנות',second:'שווי הזמנה ממוצע',
    firstEffect:'9500',secondEffect:'22500'})
})

test('coincidental, approximate, nonunique or unrelated products never establish effects',()=>{
  const change=(columns,rows)=>compareResults(receipt(step(columns,rows)),ask).groups
  const columns=['Period','revenue','units','price']
  const rows=[['January','6','2','3'],['February','12','3','4']]
  for(const groups of [
    change(['Period','revenue','x','y'],rows),
    change(['Period','revenue','review_count','price'],rows),
    change(['Period','total_revenue','unit_share_pct','price'],rows),
    change([...columns,'order_count'],rows.map(r=>[...r,r[2]])),
    change(columns,[rows[0],['February','12.0000000000000000001','3','4']]),
    change(columns,[['January','0','0','3'],['February','0','0','4']]),
    change(regional.columns,regional.rows.map((r,i)=>i?r:['February','North','100001',...r.slice(3)]))
  ])for(const group of groups)assert.equal(group.effects,undefined)
})

test('twenty bounded groups reconcile independently under exact half differences',()=>{
  const units=n=>String(n/100n)+'.'+String(n%100n).padStart(2,'0')
  const rows=[],checks=[]
  for(let k=1n;k<=20n;k++){
    const q0=100n+k,q1=81n+3n*k,p0=500n+k*k,p1=400n+9n*k
    rows.push(['January','g'+k,String(q0),units(p0),units(q0*p0)],
      ['February','g'+k,String(q1),units(p1),units(q1*p1)])
    // Independent average of the two possible sequential repricings, in mills.
    const old=q0*p0,volumeFirst=q1*p0,priceFirst=q0*p1,next=q1*p1
    checks.push([(volumeFirst-old+next-priceFirst)*5n,(priceFirst-old+next-volumeFirst)*5n,(next-old)*10n])
  }
  const compare=rows=>compareResults(receipt(step(['Period','Market','units','price','revenue'],rows)),ask)
  const result=compare(rows)
  assert.equal(result.groups.length,20)
  const mills=s=>{const [whole,part='']=s.replace(/^-/,'').split('.')
    return (s.startsWith('-')?-1n:1n)*BigInt(whole+part.padEnd(3,'0'))}
  for(const [i,g] of result.groups.entries()){
    const a=mills(g.effects.firstEffect),b=mills(g.effects.secondEffect),delta=mills(g.changes[2].delta)
    assert.deepEqual([a,b,delta],checks[i])
    assert.equal(a+b,delta)
  }
  assert.equal(compare([...rows,['January','extra','2','4','8'],['February','extra','3','4','12']]),undefined)
  const wide=step(['Period',...Array.from({length:13},(_,i)=>'metric'+i)],
    ['January','February'].map(p=>[p,...Array(13).fill('1')]))
  assert.equal(compareResults(receipt(wide),ask),undefined)
})

test('baseline reconciliation compares both levels, volumes and source identities as exact decimals',()=>{
  const counts=[{id:'t1',rows:'3800'}]
  const check=(rows,source=counts)=>compareResults(receipt(
    step(['Period','total_revenue','order_count'],rows,{counts:source}),{...regional,counts}),ask).baseline
  const correct=[['February','128000.000','1800'],['January','160000','2000']]
  assert.equal(check(correct).delta,'-32000')
  assert.equal(check(correct,[{id:'t0',rows:'3800'}]),undefined)
  assert.equal(check(correct,[{id:'t1',rows:'3799'}]),undefined)
  assert.equal(check([['February','128001','1800'],['January','160001','2000']]),undefined)
  assert.equal(check([correct[0],['January','160000','2001']]),undefined)
  assert.equal(check([['February','128000.000000000000000001','1800'],correct[1]]),undefined)
})

test('a continued investigation reconciles locally and cites original step numbers',()=>{
  const counts=[{id:'t0',rows:'1000'}]
  const aggregate=step(['Period','total_revenue','order_count'],
    [['February','128000','1800'],['January','160000','2000']],{counts})
  const d=receipt(aggregate,{...regional,counts})
  d.investigation.offset=1200
  const comparison=compareResults(d,ask)
  assert.equal(comparison.step,1202)
  assert.equal(comparison.baseline.step,1201)
  assert.equal(comparison.baseline.delta,'-32000')
})
