import test,{before} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

let groupRatio
before(async()=>{
  const entry=fileURLToPath(new URL('../src/chat/dataGroupRatio.ts',import.meta.url))
  const bundle=await rolldown({input:entry,platform:'node'})
  const {output}=await bundle.generate({format:'es'})
  await bundle.close()
  ;({groupRatio}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64')))
})

function corpus(columns,records){
  const rows=records.map((values,i)=>({id:'src-'+i,values:values.map(x=>x===null?null:String(x))}))
  return {complete:true,records:[{columns,rows}],sources:rows.map(({id})=>({id,name:id+'.json',kind:'table',parts:[]}))}
}
const he='באיזה יום היה שיעור התפוסה הגבוה ביותר בדיווחים הסגורים? חלק את סך המיטות שאוישו בסך המיטות שהוזמנו לכל יום בשני דיווחים.'
const q='Which date had the highest overall utilization percentage across all closed reports?'
function inventory(){
  return corpus(['service_date','departure_date','occupied_beds','reserved_beds','status'],[
    ['2031-02-01','2031-02-02',1,1,'CLOSED'],['2031-02-02','2031-02-04',3,10,'closed'],
    ['2031-02-01','2031-02-02',1,99,'closed'],['2031-02-02','2031-02-07',5,10,'closed'],
    ['2031-02-01','2031-02-02',900,900,'PENDING']])
}

test('uses the ratio of totals, excludes pending rows and cites every input in the winning group',()=>{
  const input=inventory(),copy=structuredClone(input)
  for(const [ask,locale] of [[q,'en'],[he,'he']]){
    const result=groupRatio(input,ask,locale)
    assert.equal(result.operations,2)
    assert.deepEqual(result.values.map(x=>x.value),['2031-02-02','8','20','40.00%'])
    assert.deepEqual(result.citations.map(c=>c.id),['src-1','src-3'])
    assert.equal(result.citations[1].name,'src-3.json')
    assert.match(result.citations[1].text,/occupied_beds = 5.*reserved_beds = 10/)
    assert.match(result.formula,/SUM\(occupied_beds\) \/ SUM\(reserved_beds\)/)
    assert.match(result.content,/\[S1\] \[S2\]/)
    assert.match(result.content,locale==='he'?/דיווחים סגורים · 4/:/Closed reports · 4/)
    assert.deepEqual(input,copy)
  }
})

test('the lowest exact ratio wins even when the displayed rates round to the same value',()=>{
  const data=corpus(['businessDay','unitsUsed','unitCapacity'],[
    ['2030-09-02','9007199254740992.04','18014398509481984.10'],
    ['2030-09-01','9007199254740992.05','18014398509481984.10']])
  for(const reverse of [false,true]){
    if(reverse)data.records[0].rows.reverse()
    const result=groupRatio(data,'Which day had the lowest usage rate?','en')
    assert.deepEqual(result.values.map(x=>x.value),['2030-09-02','9007199254740992.04','18014398509481984.1','50.00%'])
    assert.equal(result.citations.length,1)
  }
})

test('named category grouping, Hebrew columns and exact ties keep full evidence',()=>{
  const input=corpus(['סניף','מיטות מאוישות','מיטות מוזמנות'],[['כחול',10,30],['ירוק',2,6],['צהוב',2,9]])
  const a=groupRatio(input,'באיזה סניף נמדד שיעור הניצול הגבוה ביותר?','he')
  assert.equal(a.citations.length,2)
  assert.match(a.content,/כחול/)
  assert.match(a.content,/ירוק/)
  assert.doesNotMatch(a.content,/צהוב/)
  assert.deepEqual(a.values.map(x=>x.value),['2','33.33%'])
})

test('a required number of reports is checked in every group, including nonwinners',()=>{
  const a=inventory()
  assert.ok(groupRatio(a,q+' All two reports per day.','en'))
  for(const ask of [q+' All three reports per day.',q+' All 3 reports per day.',he.replace('בשני דיווחים','בכל שלושת הדיווחים')])
    assert.equal(groupRatio(a,ask,'en'),undefined)
  a.records[0].rows.splice(0,1)
  a.sources.splice(0,1)
  assert.equal(groupRatio(a,q+' All two reports per day.','en'),undefined)
})

test('incomplete, over-budget, stale or ambiguous rows cannot silently change a ranking',()=>{
  for(const mutate of [
    a=>a.complete=false,
    a=>a.records[0].rows.pop(),
    a=>a.sources.pop(),
    a=>a.records[0].rows[1].id=a.records[0].rows[0].id,
    a=>a.records[0].rows[1].values[0]='2029-02-29',
    a=>a.records[0].rows[1].values[2]=null,
    a=>a.records[0].rows[1].values[2]='4.5e10',
    a=>a.records[0].rows[1].values[3]='0',
    a=>a.records[0].rows[1].values[4]=null,
    a=>a.records[0].rows[1].values[2]='11',
    a=>a.records[0].columns[4]='channel',
    a=>a.records[0].columns[1]='booking_date',
    a=>a.records[0].columns[1]='bed_capacity',
    a=>a.records[0].columns[1]='[S1]',
    a=>a.records[0].columns[3]='reserved_rooms',
    a=>a.records.push({columns:['different'],rows:[]})
  ]){
    const data=inventory()
    mutate(data)
    assert.equal(groupRatio(data,q,'he'),undefined,String(mutate))
  }
  const many=corpus(['date','used','capacity'],Array.from({length:49},()=>['2032-01-01',1,2]))
  assert.equal(groupRatio(many,'Day with the highest usage?','en'),undefined)
})

test('does not claim unrelated requests, uncertain groupings, explicit averages or time ranges',()=>{
  for(const ask of ['What is our usage?','Which date had the highest temperature?',
    'Which day had the highest profit percentage?','Which day had the most occupied beds?',
    'Which date had the highest mean of report occupancy rates?',
    'Which week had the lowest overall occupancy?',q+' After 2031-02-01?',q+' Excluding pending desk reports?',
    'מהו ממוצע האחוזים ביום בעל שיעור הניצול הגבוה ביותר?',q+' Also give the lowest one.'])
    assert.equal(groupRatio(inventory(),ask,'en'),undefined,ask)
})

test('a named subpopulation, missing Hebrew report or unrepresented condition must not become an all-row rate',()=>{
  const a=inventory()
  a.records[0].columns.push('region')
  for(const [i,r] of a.records[0].rows.entries())r.values.push(i%2?'North':'West')
  assert.equal(groupRatio(a,q+' Only in North.','en'),undefined)
  assert.equal(groupRatio(a,q+' By region.','en'),undefined)
  assert.ok(groupRatio(a,q,'en'))
  a.records[0].rows.splice(0,1)
  a.sources.splice(0,1)
  assert.equal(groupRatio(a,he,'he'),undefined)
})

test('calendar slices select only requested days, preserve closure and reject holes',()=>{
  const input=inventory()
  const one=groupRatio(input,'Closed report utilization on 2031-02-01?','en')
  assert.deepEqual(one.values.map(v=>v.value),['2031-02-01','2','100','2.00%'])
  assert.deepEqual(one.citations.map(v=>v.id),['src-0','src-2'])
  const interval=groupRatio(input,'מה היה שיעור התפוסה הנמוך ביותר בדיווחים הסגורים בין 2031-02-01 לבין 2031-02-02?','he')
  assert.equal(interval.values[0].value,'2031-02-01')
  assert.match(interval.formula,/2031-02-01 – 2031-02-02/)
  for(const filter of ['between 2031-02-01 and 2031-02-03','from 2031-02-02 to 2031-02-01',
      'between 2031-02-01 and 2031-02-29','between 2031-02-01 and 2031-02-07',
      'in September','on weekends','in the last quarter','בחודש יולי'])
    assert.equal(groupRatio(input,q+' '+filter,'en'),undefined,filter)
  assert.equal(groupRatio(input,'What is the utilization on 2031-02-03?','en'),undefined)
})

test('exact difference in percentage points follows the order of the requested dates',()=>{
  const input=inventory()
  const reverse=groupRatio(input,'Compare closed utilization on 2031-02-02 vs 2031-02-01','en')
  assert.deepEqual(reverse.values.map(v=>v.value),['40.00%','2.00%','−38.00'])
  assert.deepEqual(reverse.citations.map(c=>c.id),['src-1','src-3','src-0','src-2'])
  assert.match(reverse.formula,/2 \/ 100 − 8 \/ 20/)
  const a=corpus(['date','used','capacity'],[['2027-01-02',2,3],['2027-01-01',1,3]])
  const forward=groupRatio(a,'השווה את שיעור הניצול בין 2027-01-01 לבין 2027-01-02','he')
  assert.deepEqual(forward.values.map(v=>v.value),['33.33%','66.67%','+33.33'])
  assert.match(forward.content,/נקודות אחוז/)
  assert.equal(groupRatio(a,'Compare utilization on 2027-01-01 vs 2027-01-03','en'),undefined)
})

test('terse ratio follow-ups reapply the same constraints and recompute against fresh rows',()=>{
  const input=inventory()
  assert.equal(groupRatio(input,'And the lowest?','en'),undefined)
  const initial=groupRatio(input,q+' Two reports per day.','en')
  const low=groupRatio(input,'והנמוך ביותר?','he',initial.ratioQuestion)
  assert.equal(low.values[0].value,'2031-02-01')
  const high=groupRatio(input,'And the highest?','en',low.ratioQuestion)
  assert.deepEqual(high.values,initial.values)
  const pair=groupRatio(input,'Compare 2031-02-01 and 2031-02-02','en',high.ratioQuestion)
  assert.equal(pair.values[2].value,'+38.00')
  assert.equal(groupRatio(input,'And the lowest for London?','en',initial.ratioQuestion),undefined)
  input.records[0].rows.shift()
  input.sources.shift()
  assert.equal(groupRatio(input,'How about the lowest?','en',initial.ratioQuestion),undefined)
})

test('daily restatements retain closed status, report counts, range and comparison order',()=>{
  const data=inventory()
  const initial=groupRatio(data,q+' Two reports per day.','en')
  const prior=initial.ratioQuestion
  const low=groupRatio(data,'And the lowest daily utilization?','en',prior)
  assert.equal(low.values[0].value,'2031-02-01')
  assert.match(low.formula,/status = closed/)
  const point=groupRatio(data,'And what was the utilization on 2031-02-01?','en',prior)
  assert.equal(point.values[3].value,'2.00%')
  const comparison=groupRatio(data,'Compare utilization on 2031-02-02 vs 2031-02-01','en',prior)
  assert.equal(comparison.values[2].value,'−38.00')
  const hebrew=groupRatio(data,he+' הצג גם את שני הסכומים.','he')
  const hePoint=groupRatio(data,'ומה היה שיעור הניצול בתאריך 2031-02-01?','he',hebrew.ratioQuestion)
  assert.equal(hePoint.values[3].value,'2.00%')
  const slice=groupRatio(data,q+' From 2031-02-02 to 2031-02-02','en')
  const sliced=groupRatio(data,'And the lowest daily occupancy?','en',slice.ratioQuestion)
  assert.equal(sliced.values[0].value,'2031-02-02')
  assert.match(sliced.formula,/2031-02-02 – 2031-02-02/)
})

test('ordinals, missing groups and unrecognized qualifications do not change the intended population',()=>{
  const data=inventory()
  data.records[0].columns.push('region')
  for(const [i,r] of data.records[0].rows.entries())r.values.push(i%2?'דרום':'מזרח')
  for(const ask of ['Which date had the second highest utilization across closed reports?',
    'Which date had the lowest nonzero utilization among closed reports?',
    'Which date had the highest utilization across reports that are not closed?',
    'What was the utilization from 2031-02-01?', 'What was the utilization since 2031-02-01?',
    'Which date had the lowest utilization for VIPs?', 'And the lowest daily utilization among London reports?',
    'באיזה יום היה שיעור הניצול הגבוה ביותר במזרח ברשומות הסגורות?',
    'באיזה יום היה שיעור הניצול השני בגובהו ברשומות הסגורות?',
    'ומה היה שיעור הניצול בירושלים בתאריך 2031-02-01?'])
    assert.equal(groupRatio(data,ask,'en',q),undefined,ask)
})
