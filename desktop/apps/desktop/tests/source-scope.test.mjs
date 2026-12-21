import assert from 'node:assert/strict'
import {test} from 'node:test'
import {build} from 'vite'
const {output}=await build({configFile:false,logLevel:'error',build:{write:false,minify:false,rollupOptions:{
  input:'src/chat/claimEvidence.ts',preserveEntrySignatures:'strict',output:{format:'es'}}}})
const {evidenceReview,conflictNotes}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))
const review=(claim,text)=>evidenceReview(claim+' [S1].',[{url:'https://example.org/report',title:'Annual measurements',text,retrievedAt:Date.now()}])
const pages=(...texts)=>texts.map((text,i)=>({url:`https://source${i}.example.org/report`,title:'Annual measurements',text,retrievedAt:Date.now()}))
test('reported quantities retain their labels, scale, units, qualifiers and direction',()=>{
  const tests=[
    ['North revenue was 30%.','North profit was 30%'],
    ['North revenue was 30%.','South revenue was 30%'],
    ['Revenue was 10 thousand.','Revenue was 10 million'],
    ['Revenue was 10 million USD.','Revenue was 10 million EUR'],
    ['Capacity was 10 GB.','Capacity was 10 Gb'],
    ['Flow was 10 liters per hour.','Flow was 10 liters per day'],
    ['Delivery took 10 business days.','Delivery took 10 calendar days'],
    ['Revenue was 10 dollars.','Revenue was 10 USD'],
    ['North depot reported 10 dogs.','North depot reported 10 cats'],
    ['Yield rose by 10%.','Yield fell by 10%'],
    ['Output was approximately 10 kg.','Output was 10 kg'],
    ['Output was not 10 kg.','Output was 10 kg'],
    ['הכנסות היו 20 מיליון.','הרווח היה 20 מיליון'],
    ['הכנסות היו בערך 20 מיליון.','הכנסות היו 20 מיליון'],
  ]
  for(const [source,claim] of tests){
    assert.equal(review(claim,source).supported,0,claim+' / '+source)
    assert.equal(review(source.replace(/\\.$/,''),source).supported,1,source)
  }
  assert.equal(review('Recorded at station 7','Measurements at station 7 were checked.').supported,1)
  assert.equal(review('North revenue was 30%','North revenue was 30%. South revenue was 70%.').supported,1)
})

test('a citation cannot validate absent factual prose, lost negation or unsupported causality',()=>{
  for(const [source,claim] of [
    ['Ocean tides are influenced by the moon.','Ocean tides are caused by volcanoes.'],
    ['Ocean tides are influenced by the moon.','Ocean tides are caused by the moon.'],
    ['The treatment did not reduce symptoms.','The treatment did reduce symptoms.'],
    ['The treatment reduced symptoms.','The treatment did not reduce symptoms.'],
    ['The results are preliminary.','The results are confirmed.']
  ])assert.equal(review(claim,source).supported,0,claim)
  assert.equal(review('Ocean tides are influenced by the moon','Ocean tides are influenced by the moon.').supported,1)
  assert.equal(review('The treatment did not reduce symptoms','The treatment did not reduce symptoms.').supported,1)
})

test('claims require a passage witness and discard extraneous citations',()=>{
  const web=pages('The northern depot ships peaches.\nThe southern depot is closed.',
    'The eastern depot ships pears.','The northern depot ships pears.')
  assert.equal(evidenceReview('The northern depot ships pears [S1] [S2].',web).supported,0)
  assert.equal(evidenceReview('The southern depot ships peaches [S1].',web).supported,0)
  const report=evidenceReview('The northern depot ships pears [S1] [S2] [S3].',web)
  assert.equal(report.supported,1)
  assert.equal(report.body,'The northern depot ships pears [S3].')
  assert.equal(report.discardedReferences,2)
  const numeric=evidenceReview('The northern count was 10 kg [S1] [S2].',pages('The northern count was 10 kg.','The southern count was 10 kg.'))
  assert.equal(numeric.body,'The northern count was 10 kg [S1].')
  assert.equal(evidenceReview('| Product | Detail | Source |\n| --- | --- | --- |\n| northern depot | ships pears | [S1] [S2] |',web).supported,0)
})

test('comparable figures preserve scope, time, units and distinct page lineage',()=>{
  const web=pages('The annual output was 10 kg in 2025.\nThe annual output was 10 kg in 2025.',
    'The annual output was recorded at 12 kg in 2025.','The annual output was 15 kg in 2024.',
    'The annual output was 16 g in 2025.')
  const report=evidenceReview('The annual output was 10 kg in 2025 [S1].',web)
  assert.equal(report.supported,1)
  assert.equal(report.body,'“The annual output was 10 kg in 2025.” [S1]')
  assert.deepEqual(report.conflicts,[['“The annual output was 10 kg in 2025.” [S1]','“The annual output was recorded at 12 kg in 2025.” [S2]']])
  assert.equal(evidenceReview('Data capacity was 10 GB [S1].',pages('Data capacity was 10 GB.','Data capacity was 20 Gb.')).conflicts.length,0)
  assert.equal(evidenceReview('The annual output was 10 kg [S1].',pages('The annual output was 10 kg.','The annual output was +10.0 kg.')).conflicts.length,0)
  assert.equal(evidenceReview('The annual output was 10 kg [S1].',pages('The annual output was 10 kg. The annual output was 12 kg.','The annual output was 12 kg.')).conflicts.length,0)
})

test('explicit polarity differences display the original evidence and preserve scope',()=>{
  const web=pages('The prototype is reversible.','The prototype is not reversible.',
    'The revision is not reversible.','The prototype was not reversible.','The prototype is not always reversible.')
  const report=evidenceReview('The prototype is reversible [S1].',web)
  assert.equal(report.body,'“The prototype is reversible.” [S1]')
  assert.deepEqual(report.disagreements,[['“The prototype is reversible.” [S1]','“The prototype is not reversible.” [S2]']])
  assert.match(conflictNotes(report,'en'),/Statements with opposite wording/)
  const he=evidenceReview('המכשיר החדש זמין [S1].',pages('המכשיר החדש זמין.','המכשיר החדש לא זמין.'))
  assert.equal(he.disagreements.length,1)
  assert.match(conflictNotes(he,'he'),/ניסוחים מנוגדים במקורות/)
})

test('word overlap cannot authorize a reversed relation, strengthened proposition or invented conclusion heading',()=>{
  const report=evidenceReview('## The hypothesis is proven\nNaomi appointed Elias [S1].\nThe prototype could fail under load [S2].',
    pages('Elias appointed Naomi.','The prototype could fail under load.'))
  assert.doesNotMatch(report.body,/Naomi appointed Elias|hypothesis is proven/)
  assert.match(report.body,/“Elias appointed Naomi\.” \[S1\]/)
  assert.match(report.body,/The prototype could fail under load \[S2\]/)
  assert.ok(report.audit.counts.omitted>=1)
  const modal=review('The regulator confirms the treatment works','The regulator says the treatment might work.')
  assert.doesNotMatch(modal.body,/confirms the treatment works/)
  assert.equal(review('The hypothesis is proven','The hypothesis remains an open question.').supported,0)
})

test('a multi-value table row requires its original column labels and record',()=>{
  const web=pages('| Region | Revenue | Cost |\n| --- | --- | --- |\n| North | 10 | 20 |\n| South | 30 | 40 |')
  const header='| Region | Revenue | Cost | Source |\n| --- | --- | --- | --- |\n'
  const good=evidenceReview(header+'| North | 10 | 20 | [S1] |',web)
  assert.equal(good.supported,1)
  assert.equal(good.audit.counts.source,1)
  for(const row of ['| North | 10 | 40 | [S1] |','| South | 10 | 20 | [S1] |','| North | 20 | 10 | [S1] |']){
    const bad=evidenceReview(header+row,web)
    assert.equal(bad.supported,0,row)
    assert.ok(bad.audit.counts.omitted,row)
  }
})

test('literal evidence preserves case, mathematical notation and the interrogative form',()=>{
  const power=review('The result is 32','The result is 3².')
  assert.doesNotMatch(power.body,/The result is 32/)
  assert.equal(power.supported,0)
  assert.equal(review('The result is 3²','The result is 3².').supported,1)
  const adjoint=review('The operator is A','The operator is A*.')
  assert.notEqual(adjoint.body,'The operator is A [S1].')
  assert.equal(review('The capacity is 10 Gb','The capacity is 10 GB.').supported,0)
  assert.equal(review('The prototype is reversible','Is the prototype reversible?').supported,0)
  assert.equal(review('The prototype is reversible','The prototype is reversible?').supported,0)
})
