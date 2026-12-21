import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {rolldown} from 'rolldown'

const dir=fileURLToPath(new URL('../src/chat/',import.meta.url))
const bundle=await rolldown({input:'relation-scope',platform:'node',
  plugins:[{name:'relation-scope',resolveId:id=>id==='relation-scope'?'\0app':undefined,
    load:id=>id==='\0app'?['dataEvidence','dataRelations','dataInvestigation'].map(k=>
      "export * from "+JSON.stringify(join(dir,k+'.ts'))).join('\n'):undefined}]})
const {output}=await bundle.generate({format:'es'})
await bundle.close()
const {catalogHint,planningSchema,sqlRelations,investigate}=await import('data:text/javascript;base64,'+
  Buffer.from(output[0].code+'\n//# sourceURL=data-relation-hints.mjs').toString('base64'))

test('only relation positions request SQL inputs',()=>{
  const cases=[
    ['SELECT t45, "T80_0" AS t37 FROM "T105_2" AS t2',['t105_2']],
    ['WITH x AS (SELECT * FROM T45) SELECT x.* FROM x JOIN t11 USING (id)',['t45','t11']],
    ['SELECT /* FROM t74 /* FROM t87 */ FROM t9 */ t1 FROM -- JOIN t64\n t21',['t21']],
    ["SELECT 'it''s FROM t5', $$FROM t99$$, $txt$ JOIN t123 $txt$ FROM t24",['t24']],
    ['SELECT EXTRACT(year FROM t1), "FROM t2" FROM t11 WHERE a IS DISTINCT FROM t48',['t11']],
    ['SELECT (SELECT sum(value) FROM t1) AS t9 FROM t8 UNION ALL SELECT t19 FROM t8',['t1','t8']],
    ['SELECT * FROM (SELECT * FROM t9) a JOIN "T10" b ON a.t5=b.t7',['t9','t10']],
    ['SELECT * FROM (t97 JOIN t24 USING (id))',['t97','t24']],
    ['SELECT * FROM "other.t4" WHERE t5 = 19',[]],
    ['SELECT * FROM t9 /* schema */ .t8',[]],
    ['SELECT * FROM t15(/*from t10*/1)',[]],
    ['SELECT 9999, "t90", "t1" FROM read_csv(\'t0\')',[]]
  ]
  for(const [sql,want] of cases)assert.deepEqual(sqlRelations(sql),want,sql)
})

test('only scoped follow-ups and named relations can prioritize tables',()=>{
  const prior={version:'grant-version',complete:true,verification:{operations:1},counts:[{id:'t98'}],
    plan:{table:'t98'},investigation:{offset:7,steps:[{counts:[{id:'t77'}]},{counts:[{id:'t98'}]}]}}
  const relations=q=>catalogHint(q,prior).relations
  assert.deepEqual(relations('And the minimum?'),['t98'])
  assert.deepEqual(relations('And the maximum in the same table?'),['t98'])
  assert.deepEqual(relations('ומה לגבי שורת הסיכום?'),['t98'])
  assert.deepEqual(relations('Compare Q8 and Q9'),['t77','t98'])
  assert.deepEqual(relations('Show column t15 from table t100_2'),['t100_2'])
  assert.deepEqual(relations('מה הסכום בטבלה T100?'),['t100'])
  assert.deepEqual(relations('השווה בין הטבלאות t100_2 ו־T98'),['t100_2','t98'])
  assert.deepEqual(relations('Compare tables t19 and t34 by field t12'),['t19','t34'])
  for(const q of ['What is column t15?', 'Show 123 and 57', 'Find "table t15" in the documents',
    'What is the maximum of "t5"?','Compare all sources','Compare Q1 and Q2','Find "Q8" in the text',
    'And now total across all files?','What about Q7?','ומה לגבי שאר הקבצים?'])assert.equal(relations(q),undefined)
  for(const changed of [{fallback:true},{complete:false},{verification:undefined}])
    assert.equal(catalogHint('And the minimum?',{...prior,...changed}).relations,undefined)
  const sql='SELECT '+Array.from({length:240},(_,i)=>'column_'+i).join(',')+' FROM t181'
  const hint=catalogHint(sql)
  assert.deepEqual(hint.relations,['t181'])
  assert.equal(hint.text.length,1800)
  const tables=Array.from({length:95},(_,i)=>({id:'t'+i,columns:[{name:'value',type:'INTEGER'},{name:'date',type:'DATE'}],
    name:'Numeric records '+i,kind:'table'}))
  tables.push({...tables[0],name:'Archive',id:'t98'})
  const catalog={version:prior.version,tables,total:tables.length,skipped:0}
  const plan=(q,c=catalog)=>JSON.parse(planningSchema(c,q,prior))
  assert.equal(plan('And the minimum?').tables[0].id,'t98')
  assert.equal(plan('And the minimum?',{...catalog,version:'another'}).tables[0].id,'t0')
  const direct=plan('SELECT t37, value FROM t98')
  assert.equal(direct.tables[0].id,'t98')
  assert.equal(direct.partial,true)
  assert.ok(!direct.tables.some(t=>'priority' in t||'rank' in t))
  const wide=Array.from({length:160},(_,i)=>({name:'annual accounting period '+i+' reimbursement codes',type:'VARCHAR'}))
  const wideCatalog={...catalog,tables:tables.map(t=>({...t,columns:wide}))}
  const joint=plan('Compare tables t19 and t34',wideCatalog)
  assert.deepEqual(joint.tables.map(t=>t.id),['t19','t34'])
  assert.ok(joint.tables.every(t=>t.fields.length>0&&t.fields.length<t.columnCount))
  assert.ok(Buffer.byteLength(JSON.stringify(joint.tables))<=11002)
})

test('partial catalog fallbacks require direct SQL on a local file within the active grants',async()=>{
  const sql='SELECT count(*) AS n FROM t109_2'
  const table={id:'t0',name:'visible',kind:'table',columns:[{name:'a',type:'VARCHAR'}]}
  const direct={action:'finish',title:'count',sql,program:'',terms:''}
  async function run({question=sql,live=false,partial=true,files=110}={}){
    let sent
    const catalog={version:'v',tables:[table],total:132,partial,skipped:0}
    const hooks={signal:new AbortController().signal,phase(){},ui:s=>s,hasModel:true,
      call:async()=>JSON.stringify(direct),job:async(_owner,{plan})=>{sent=plan;throw Error('worker_received')}}
    try{
      await investigate({id:'owner',messages:[]},'en',hooks,{catalog,schema:'',context:'',ask:question,
        refs:[{id:'grant',version:'v',live,files}],format:'none'})
    }catch(e){
      if(e.message!==(sent?'worker_received':'data_table'))throw e
    }
    return sent
  }
  assert.deepEqual((await run()).tables,['t109_2'])
  for(const opts of [{question:'Investigate sales'},{live:true},{partial:false},{files:109}])
    assert.equal(await run(opts),undefined)
})
