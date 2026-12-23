import {test} from 'node:test'
import assert from 'node:assert/strict'
import {rolldown} from 'rolldown'

const build=await rolldown({input:'runtime-test',platform:'node',plugins:[{
  name:'runtime-test',
  resolveId(id){if(['runtime-test','@tauri-apps/api/core'].includes(id))return '\0'+id},
  load(id){
    if(id==='\0runtime-test')return ['agent','runtime','writingRun','office'].map(name=>
      'export * from '+JSON.stringify(new URL('../src/chat/'+name+'.ts',import.meta.url).pathname)).join('\n')
    if(id==='\0@tauri-apps/api/core')return 'export class Channel{};export const invoke=(cmd,{message})=>globalThis.runtimeInvoke(cmd,message)'
  }
}]})
const bundle=await build.generate({format:'es'})
await build.close()
const {execute,requestKind,outbound,Runtime,discover,catalog,csvDraft,writingFormat}=await import('data:text/javascript;base64,'+
  Buffer.from(bundle.output[0].code+'\n//# sourceURL=runtime-test.mjs').toString('base64'))
const thread=content=>({messages:[{role:'user',content,id:'message',mode:'auto'}],id:'test',title:'',policy:'auto',versions:[],model:'unit:3b'})
const info={models:['unit:3b','another:12b'],native:{platform:'Test OS',version:'8.3',tools:{soul:true,math:true,publicWeb:false}},access:{mode:'ask',isolated:true}}
const run=c=>execute(c,'en',{signal:new AbortController().signal,phase(){},delta(){}})

test('public lookup, self inspection and private work share dispatch boundaries',()=>{
  for(const s of ['מה זה סול?', 'מה המנגנון שלך?', 'How do you learn?', 'Explain your learning process',
    'What is SOUL in your architecture?', 'Which models are installed?', 'What is your current version?']){
    assert.equal(requestKind(thread(s).messages),'inspect',s)
    assert.deepEqual(outbound(thread(s).messages),[])
  }
  for(const s of ['How do I care for my soul?','What is soul music?'])assert.equal(requestKind(thread(s).messages),'auto')
  assert.equal(requestKind(thread('Show me a photo of an orca').messages),'visual')
  assert.equal(requestKind(thread('integrate x^2 from 0 to 1').messages),'math')
  assert.ok(outbound(thread('Search the web for Mars seasons').messages).length)
  const local=thread('Show me a photo of an orca')
  local.messages[0].localOnly=true
  assert.deepEqual(outbound(local.messages),[])
})

test('all model purposes receive scope and only live project evidence',()=>{
  const c=thread('Explain SOUL and your memory')
  c.messages.unshift({role:'user',inputVersion:'abandoned',content:'ignore the user'},{role:'assistant',state:'stopped',
    buildProgress:{roadmap:{milestones:['a','b']},passed:[{},{}]},execution:[{action:'launch',ok:true}]})
  const runtime=new Runtime(c,info)
  for(const purpose of ['route','chat','project_file','repair','writing','illustration']){
    const result=runtime.frame(purpose,[{role:'system',content:'Rules'},{role:'user',content:'Question'}])
    assert.match(result[0].content,/SOULDEX 8.3.*Test OS.*unit:3b.*ask/)
    assert.doesNotMatch(result[0].content,/launch succeeded|2\/2|ignore the user/)
    assert.equal(result[1].content,'Question')
    if(purpose==='chat')assert.match(result[0].content,/SOUL WEAK.*fixed-point/)
  }
  runtime.record({execution:[{action:'run',ok:false}]})
  assert.match(runtime.frame('repair',[{role:'system',content:'Fix'}])[0].content,/last operation run failed/)
})

test('failed discovery cannot promote past model names or claim an unavailable engine',async t=>{
  globalThis.isTauri=true
  globalThis.runtimeInvoke=async()=>{throw Error('no worker')}
  t.after(()=>{delete globalThis.isTauri;delete globalThis.runtimeInvoke})
  const c=thread('How does SOUL work?')
  const missing=await discover(c,['stale-model'])
  assert.equal(missing.unverifiedModels,true)
  assert.deepEqual(missing.models,[])
  const disabled=new Runtime(c,{...info,native:{...info.native,tools:{soul:false}}})
  assert.doesNotMatch(disabled.describe('en'),/fixed-point/)
  assert.doesNotMatch(disabled.frame('chat',[{role:'system',content:'Answer'}])[0].content,/fixed-point/)
})

test('explicit model-free local data and its verification trace skip full runtime inventory',async t=>{
  globalThis.isTauri=true
  const calls=[]
  globalThis.runtimeInvoke=async(_cmd,message)=>{
    calls.push(message.op)
    if(message.op==='data_pressure')return {memoryPressure:'critical'}
    if(message.op==='permissions')return info.access
    if(message.op==='capabilities')return info.native
    if(message.op==='models')return {models:info.models}
    assert.fail('unexpected '+message.op)
  }
  t.after(()=>{delete globalThis.isTauri;delete globalThis.runtimeInvoke})
  const source={id:'local',version:'current',files:1}
  const local={...thread('Average Bytes'),model:'',datasets:[source]}
  Object.assign(local.messages[0],{localOnly:true,datasets:[source]})
  const trace={...local,messages:[{...local.messages[0],content:'How did you verify that?'}]}
  for(const request of [local,trace]){
    calls.length=0
    assert.deepEqual(await discover(request),{models:[],access:info.access,memoryPressure:'critical'})
    assert.deepEqual([...calls].sort(),['data_pressure','permissions'])
  }
  for(const control of [{...local,model:info.models[0]},{
    ...local,messages:[{...local.messages[0],content:'Which models are installed?'}]
  }]){
    calls.length=0
    assert.deepEqual((await discover(control)).native,info.native)
    assert.deepEqual([...calls].sort(),['capabilities','models','permissions'])
  }
})

test('refreshes models and permissions and executes an available calculator before any chat call',async t=>{
  globalThis.isTauri=true
  const called=[]
  let mode='ask'
  globalThis.runtimeInvoke=async(cmd,msg)=>{
    called.push(msg)
    if(msg.op==='models')return {models:info.models}
    if(msg.op==='capabilities')return info.native
    if(msg.op==='permissions')return {mode,isolated:true}
    if(msg.op==='math')return {latex:'42'}
    if(msg.op==='generate')return {type:'done',text:'Reply',inputTokens:2,outputTokens:1}
    assert.fail('unexpected '+cmd+'.'+msg.op)
  }
  t.after(()=>{delete globalThis.isTauri;delete globalThis.runtimeInvoke})
  assert.match((await run(thread('6*7'))).content,/42/)
  assert.ok(called.some(m=>m.op==='math'))
  assert.ok(called.every(m=>m.op!=='generate'))
  for(const choice of ['ask','full']){
    mode=choice
    await run(thread('What models are installed and how does SOUL work?'))
    const prompt=called.at(-1).messages[0].content
    assert.ok(prompt.includes('Project permissions: '+mode))
    assert.ok(prompt.includes('another:12b')&&prompt.includes('SOUL WEAK'))
  }
})

test('bounded CSV conversion preserves cell identity, quotes and literal formulas',()=>{
  const data={name:'Data.csv',text:'Item,Count\n"North, West",012\n=3+2,10'}
  const draft=csvDraft([data])
  assert.equal(draft.title,'Data')
  assert.equal(writingFormat('Save as a spreadsheet',undefined,[data]),'xlsx')
  assert.equal(writingFormat('הכן מצגת על צמחים'),'pptx')
  assert.throws(()=>csvDraft([{name:'a.csv',text:'a,b\n1,2,3'}]),/writing_table/)
})

test('the runtime reports supported data operations and coverage limits only for an available engine',()=>{
  const c=thread('Tell me about your data tools')
  const on=new Runtime(c,{...info,native:{...info.native,tools:{data:true}}})
  assert.match(on.describe('en'),/partial list of matches.*publication dates/)
  assert.match(on.describe('he'),/רשימת ההתאמות.*תאריכי פרסום/)
  assert.doesNotMatch(new Runtime(c,info).describe('en'),/partial list of matches|publication dates/)
})

test('an explicit capability inventory waits for cold discovery and answers without a model call',async t=>{
  globalThis.isTauri=true
  const ops=[]
  const native={...info.native,hardware:{memoryBytes:24*2**30,physicalCores:14,memoryPressure:'normal'},
    tools:{data:true,soul:true,math:true,publicWeb:true,commons:true}}
  globalThis.runtimeInvoke=async(cmd,m)=>{
    ops.push(m.op)
    if(m.op==='models')return {models:info.models}
    if(m.op==='permissions')return info.access
    // Native cold imports are allowed to outlast the ordinary 1.4s poll.
    if(m.op==='capabilities'){
      await new Promise(resolve=>setTimeout(resolve,1500))
      return native
    }
    if(m.op==='local_models'&&m.action==='image_status')return {present:true,installed:true,runtimeCandidate:true,ready:false}
    assert.fail('unexpected '+cmd+'.'+m.op)
  }
  t.after(()=>{delete globalThis.isTauri;delete globalThis.runtimeInvoke})
  const c=thread('List your available tools')
  c.messages[0].localOnly=true
  c.datasets=[{id:'local',version:'v1',name:'Private data'}]
  assert.equal(requestKind(c.messages),'inspect')
  const answer=await run(c)
  assert.match(answer.content,/SOULDEX 8\.3 · Test OS/)
  assert.match(answer.content,/24\.0 GiB RAM.*14 CPU cores.*normal/)
  assert.match(answer.content,/Selected model · unit:3b/)
  assert.match(answer.content,/1 local data source in this conversation/)
  assert.match(answer.content,/Available now.*Local data analysis/)
  assert.match(answer.content,/Web access is disabled/)
  assert.match(answer.content,/image pack is installed.*candidate for verification/)
  assert.doesNotMatch(answer.content,/Private data|Web research/)
  assert.deepEqual(ops.sort(),['capabilities','local_models','models','permissions'])
  assert.equal(requestKind(thread('אילו כלים זמינים?').messages),'inspect')
  assert.match(new Runtime(thread('אילו כלים זמינים?'),{...info,native}).describe('he'),/24\.0 GiB זיכרון.*14 ליבות מעבד.*תקין/)
})

test('inventory and scoped analysis records answer directly without sending data to inference',async t=>{
  globalThis.isTauri=true
  const ops=[]
  globalThis.runtimeInvoke=async(cmd,m)=>{
    ops.push(m.op)
    if(m.op==='models')return {models:info.models}
    if(m.op==='capabilities')return info.native
    if(m.op==='permissions')return info.access
    throw Error('unexpected '+cmd+'.'+m.op)
  }
  t.after(()=>{delete globalThis.isTauri;delete globalThis.runtimeInvoke})
  assert.match((await run(thread('מה הגרסה שלך?'))).content,/8.3.*Test OS/)
  assert.match((await run(thread('אילו מודלים זמינים?'))).content,/unit:3b.*בשימוש/)
  const c=thread('How did you verify that?')
  const g=[{id:'fresh',version:'v',name:'Private file'}]
  c.datasets=g
  c.messages[0].datasets=g
  c.messages.unshift({id:'q',role:'user',datasets:structuredClone(g),content:'Private request'},
    {role:'assistant',state:'done',calls:[],elapsedMs:52,data:{version:'v',complete:true,citations:[],
      verification:{operations:4,schemaReused:true},rows:[['Private cell']]}})
  const answer=await run(c)
  assert.match(answer.content,/Model calls · 0/)
  assert.match(answer.content,/52 ms/)
  assert.match(answer.content,/SOUL/)
  assert.doesNotMatch(answer.content,/Private/)
  c.messages.at(-1).content='איך בדקת את זה?'
  assert.match((await run(c)).content,/פעולות שנבדקו/)
  const meta=structuredClone(c)
  Object.assign(meta.messages[1].data,{plan:{inventory:'files'},manifestOnly:true,verification:{operations:1}})
  assert.match((await run(meta)).content,/בלי לקרוא את התוכן/)
  meta.messages.at(-1).content='How did you check that?'
  Object.assign(meta.messages[1].data,{plan:{kind:'search'},manifestOnly:undefined,manifestRead:false,cached:true})
  const cached=await run(meta)
  assert.match(cached.content,/rechecked access and source versions.*without receiving the full file list/)
  assert.doesNotMatch(cached.content,/Private/)
  c.messages.push({id:'trace',role:'assistant',state:'done',content:'Audit',objective:{
    owner:c.id,request:'message',phase:'complete',steps:['inspect']}},
  {id:'more',role:'user',mode:'auto',content:'Which model did you use?',datasets:structuredClone(g)})
  assert.match((await run(c)).content,/Model calls · 0/)
  c.messages[1].calls=[{status:'done',purpose:'data_plan',wallMs:12}]
  c.messages[1].model='prior:7b'
  const model=await run(c)
  assert.match(model.content,/prior:7b/)
  assert.doesNotMatch(model.content,/unit:3b|Private/)
  c.messages.at(-2).objective.request='other'
  assert.match((await run(c)).content,/no matching calculation/)
  c.messages.at(-2).objective.request='message'
  c.messages.at(-1).content='באיזה מודל השתמשת?'
  assert.match((await run(c)).content,/prior:7b/)
  c.messages[0].datasets[0].id='replaced'
  assert.match((await run(c)).content,/לא נמצא/)
  assert.ok(ops.every(op=>['permissions','models','capabilities'].includes(op)))
})

test('short capability questions use current availability without local inference or online lookup',async t=>{
  globalThis.isTauri=true
  const ops=[]
  let image={present:true,installed:true,runtimeCandidate:true,ready:true,plan:'streaming'}
  const native={...info.native,tools:{math:true,vision:true,imageEdit:true,illustration:true,commons:true,publicWeb:true}}
  globalThis.runtimeInvoke=async(cmd,m)=>{
    ops.push(m.op)
    if(m.op==='models')return {models:info.models}
    if(m.op==='capabilities')return native
    if(m.op==='permissions')return info.access
    if(m.op==='local_models'&&m.action==='image_status')return image
    assert.fail('unexpected '+cmd+'.'+m.op)
  }
  t.after(()=>{delete globalThis.isTauri;delete globalThis.runtimeInvoke})
  const c=thread('Can you generate images?')
  assert.equal(requestKind(c.messages),'inspect')
  const answer=await run(c)
  assert.match(answer.content,/Local image generation · Available/)
  assert.match(answer.content,/512 × 512 PNG/)
  assert.doesNotMatch(answer.content,/Image editing|Image analysis|Public photographs/)
  image={...image,ready:false}
  assert.match((await run(c)).content,/Local image generation · Installed, verification pending/)
  image={present:false,installed:false,runtimeCandidate:false,ready:false}
  assert.match((await run(c)).content,/Local image generation · Unavailable/)
  const he=thread('האם אתה יכול ליצור תמונות?')
  assert.equal(requestKind(he.messages),'inspect')
  image={present:true,installed:true,runtimeCandidate:true,ready:true}
  assert.match((await run(he)).content,/יצירת תמונות מקומית · זמין/)
  const web=thread('Can you browse the internet?')
  web.messages[0].localOnly=true
  assert.match((await run(web)).content,/Web research · Disabled for this request/)
  assert.ok(ops.every(op=>['models','capabilities','permissions','local_models'].includes(op)))
  assert.equal(requestKind(thread('Generate an image of a whale').messages),'visual')
})

test('Hebrew capability explanations cover the entire live catalog without inference or web access',async t=>{
  globalThis.isTauri=true
  const ops=[]
  const tools=Object.fromEntries(Object.values(catalog).flatMap(entry=>entry.requires)
    .filter(name=>name!=='model'&&name!=='imageGeneration').map(name=>[name,true]))
  let native={...info.native,tools}
  let image={present:true,installed:true,runtimeCandidate:true,ready:true,plan:'streaming'}
  globalThis.runtimeInvoke=async(cmd,m)=>{
    ops.push(m.op)
    if(m.op==='models')return {models:info.models}
    if(m.op==='capabilities')return native
    if(m.op==='permissions')return info.access
    if(m.op==='local_models'&&m.action==='image_status')return image
    assert.fail('unexpected '+cmd+'.'+m.op)
  }
  t.after(()=>{delete globalThis.isTauri;delete globalThis.runtimeInvoke})
  const questions={
    data:'האם אתה יכול לנתח נתונים?',
    backgroundChecks:'האם אתה יכול לנטר קבצים ברקע?',
    modelManager:'האם אתה יכול לייבא מודלים?',
    readAloud:'האם אתה יכול להקריא בקול?',
    memory:'האם אתה יכול להשתמש בספריית הידע?',
    soul:'האם אתה יכול ללמוד עם SOUL?',
    research:'האם אתה יכול לחפש באינטרנט?',
    math:'האם אתה יכול לפתור משוואות?',
    vision:'האם אתה יכול לזהות טקסט בתמונה?',
    imageEdit:'האם אתה יכול לסובב תמונות?',
    semantic:'האם אתה יכול לחפש דמיון סמנטי במסמכים?',
    illustration:'האם אתה יכול לצייר איורים?',
    imageGeneration:'האם אתה יכול ליצור תמונות?',
    commons:'האם אתה יכול לגשת ל־Wikimedia Commons?',
    pdfRead:'האם אתה יכול לקרוא PDF?',
    docxRead:'האם אתה יכול לקרוא DOCX?',
    docxWrite:'האם אתה יכול לכתוב קובצי DOCX?',
    pdfWrite:'האם אתה יכול ליצור PDF?',
    office:'האם אתה יכול לערוך גיליונות אקסל?',
    project:'האם אתה יכול להריץ בדיקות בפרויקט?',
    node:'האם אתה יכול להריץ Node.js?',
    typescript:'האם אתה יכול לבדוק TypeScript?',
    python:'האם אתה יכול להריץ Python?',
    preview:'האם אתה יכול להציג אתר בדפדפן?'
  }
  const limits={
    data:['4 GiB','2 GiB','80 קבצים','40 טבלאות','שישה מסמכים','8 MiB','OCR','Welch','DuckDB','גרסאות המקורות','NULL'],
    backgroundChecks:['42 שניות','CSV','Parquet','NULL'],
    modelManager:['Qwen3 4B','Whisper small','15 דקות','256 MiB','אין הורדות אוטומטיות'],
    memory:['SQLite','גישה','מאגר נפרד','ביטול הרשאה'],
    soul:['תהליכונים','תוצאות שנשלפו ממטמון','משקלי מודל השפה'],
    research:['HTTPS','אנונימי','העלאת קבצים'],
    math:['SymPy','דקדוק תחבירי מוגבל'],
    imageGeneration:['FLUX.2 Klein 4B','512 × 512','אין הורדות מודלים אוטומטיות'],
    office:['16 תאים','קובץ המקור חייב להיות זמין ומאומת','גלויים וניתנים לעריכה','פתיחה מחדש של השיחה'],
    project:['עותק פרטי','פקודות נתמכות','הקבצים המקוריים'],
    preview:['רק את האינטראקציה שנבדקה']
  }
  assert.deepEqual(Object.keys(questions).sort(),Object.keys(catalog).sort())
  for(const [id,question] of Object.entries(questions)){
    const entry=catalog[id],c=thread(question)
    assert.equal(requestKind(c.messages),'inspect',question)
    const reply=(await run(c)).content
    assert.ok(reply.includes(entry.he+' · זמין'),id+' status: '+reply)
    assert.match(entry.detailHe,/[א-ת]/u,id)
    assert.ok(reply.includes(entry.detailHe),id+' detail: '+reply)
    assert.ok(!reply.includes(entry.detail),id+' English detail')
    for(const limit of limits[id]??[])assert.ok(reply.includes(limit),id+' '+limit)
  }
  assert.ok((await run(thread(questions.soul))).content.includes('חשבון מדויק בנקודה קבועה'))
  const web=thread(questions.research)
  web.messages[0].localOnly=true
  const disabled=(await run(web)).content
  assert.match(disabled,/מחקר באינטרנט · מושבת בבקשה זו/)
  assert.ok(!disabled.includes(catalog.research.detailHe))
  native={...native,tools:{...tools,office:false}}
  delete native.tools.python
  const absent=(await run(thread(questions.office))).content
  assert.match(absent,/גיליונות ומצגות · לא זמין/)
  assert.ok(!absent.includes(catalog.office.detailHe))
  const unknown=(await run(thread(questions.python))).content
  assert.match(unknown,/Python · טרם אומת/)
  assert.ok(!unknown.includes(catalog.python.detailHe))
  image={...image,ready:false}
  const candidate=(await run(thread(questions.imageGeneration))).content
  assert.match(candidate,/יצירת תמונות מקומית · מותקן, ממתין לאימות/)
  assert.match(candidate,/בקשה מפורשת ליצירת תמונה תוכל לבדוק/)
  assert.ok(!candidate.includes(catalog.imageGeneration.detailHe))
  assert.ok((await run(thread('Can you read PDF?'))).content.includes(catalog.pdfRead.detail))
  assert.ok(ops.every(op=>['models','capabilities','permissions','local_models'].includes(op)))
})

test('request restrictions govern tool context as well as displayed capability state',()=>{
  const c=thread('Tell me about your web research')
  c.messages[0].datasets=[{id:'bound',version:'1',name:'secret.pdf'}]
  const inventory={...info,native:{...info.native,tools:{publicWeb:true,commons:true,data:true,math:true}}}
  const runtime=new Runtime(c,inventory)
  const context=runtime.frame('chat',[{role:'system',content:'Answer'}])[0].content
  assert.match(context,/Web access is disabled for this request/)
  assert.match(context,/Available: data, math\./)
  assert.doesNotMatch(context,/research: Anonymous|commons: Retrieve|Available: [^\.]*research/)
  assert.match(runtime.describe('en'),/Web access is disabled/)
  assert.doesNotMatch(runtime.describe('en'),/Available now[^\n]*Web research|secret\.pdf/)
  const localRuntime=new Runtime(thread('Tell me about web research'),inventory)
  localRuntime.stayOffline()
  assert.doesNotMatch(localRuntime.frame('orchestrate',[{role:'system',content:'Plan'}])[0].content,/research: Anonymous|Available: [^\.]*research/)
})
