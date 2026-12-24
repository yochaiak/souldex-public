import assert from 'node:assert/strict'
import {test} from 'node:test'
import {rolldown} from 'rolldown'

// Exercise the real agent and scene validator. The bridge can only return
// scripted replies, and any attempt to launch a tool or save a file fails.
const compiler=await rolldown({platform:'node',input:'src/chat/agent.ts',plugins:[{
  name:'visual-intent',resolveId(id){if(id==='@tauri-apps/api/core')return '\0ipc'},
  load(id){if(id==='\0ipc')return 'export class Channel{}; export const invoke=(op,{message})=>globalThis.visualRequest(op,message)'}
}]})
const bundle=await compiler.generate({format:'es'})
await compiler.close()
const {execute}=await import('data:text/javascript;base64,'+Buffer.from(bundle.output[0].code+
  '\n//# sourceURL=visual-intent.test-bundle.mjs').toString('base64'))

const valley={title:'Valley',description:'An amber sun above two geometric hills.',aspect:'landscape',
  finish:'flat',background:'#FFEEDF',horizon:'#FDCC88',labels:[],layers:[
    {shape:'ellipse',color:'#EA9335',opacity:100,data:[590,250,130,130]},
    {shape:'polygon',color:'#5A704F',opacity:100,data:[0,800,270,360,760,800]},
    {shape:'polygon',color:'#243524',opacity:100,data:[320,800,910,460,1200,800]}
  ]}
const prior=[
  {id:'q1',role:'user',content:'Draw hills in my private palette.'},
  {id:'a1',role:'assistant',state:'done',content:'',illustration:valley}
]

async function run(content,{history=[],mode='auto',attachments=[],scene=valley,locale='en',localOnly=false}={}){
  const calls=[],usage=[],network=[]
  globalThis.visualRequest=async(op,m)=>{
    if(op==='studio'){
      network.push(m.op+':'+m.value)
      throw Error('offline')
    }
    assert.equal(op,'infer')
    assert.equal(m.op,'generate')
    assert.equal(m.model,'local')
    calls.push(m)
    const text={route:'{"action":"chat"}',chat:'Conversation',illustration:JSON.stringify(scene)}[m.purpose]
    assert.ok(text,'Unexpected request '+m.purpose)
    return {type:'done',text,inputTokens:13,outputTokens:8,truncated:false}
  }
  try{
    const messages=[...history,{id:'q2',role:'user',content,mode,attachments,localOnly}]
    const result=await execute({id:'c',messages,versions:[],model:'local'},locale,{
      signal:new AbortController().signal,phase(){},delta(){},onCall:row=>usage.push(row)})
    assert.deepEqual(usage.map(row=>row.purpose),calls.map(m=>m.purpose))
    assert.equal(result.inputTokens,calls.length*13)
    assert.equal(result.outputTokens,calls.length*8)
    return {result,purposes:calls.map(m=>m.purpose),turns:calls.at(-1)?.messages,network}
  }finally{delete globalThis.visualRequest}
}

test('explicit English and Hebrew landscape requests use one illustration call and retain the brief',async()=>{
  for(const content of ['Can you draw an abstract valley at sunset?','Generate an image of geometric hills.',
    'צייר לי נוף מופשט עם שמש מעל שתי גבעות','תכין לי תמונה של עמק בשקיעה',
    'צייר לי נוף בהפשטה גיאומטרית','צייר לי הרים עם קודקודים חדים']){
    const {result,purposes,turns}=await run(content)
    assert.deepEqual(purposes,['illustration'],content)
    assert.deepEqual(turns.map(t=>t.role),['system','user'])
    assert.ok(turns[1].content.includes(content))
    assert.equal(result.content,'')
    assert.deepEqual(result.illustration,valley)
  }
})

test('a revision gets the completed scene alone, while a fresh drawing starts without history',async()=>{
  const scene={...valley,horizon:'#BF63AD'}
  for(const content of ['Make the horizon purple.','שנה את צבע האופק לסגול']){
    const {result,purposes,turns}=await run(content,{history:prior,scene})
    assert.deepEqual(purposes,['illustration'],content)
    assert.deepEqual(result.illustration,scene)
    assert.ok(turns.at(-1).content.includes(valley.horizon))
    assert.ok(turns.at(-1).content.includes(content))
    assert.doesNotMatch(JSON.stringify(turns),/private palette/)
  }
  const {purposes,turns}=await run('Create a new illustration of coastal dunes.',{history:prior})
  assert.deepEqual(purposes,['illustration'])
  assert.doesNotMatch(JSON.stringify(turns),/private palette|#FDCC88/)
})

test('a failed, stopped or superseded illustration is never implicitly edited',async()=>{
  for(const history of [
    [prior[0],{...prior[1],state:'error'}],
    [prior[0],{...prior[1],state:'stopped'}],
    [...prior,{role:'user',content:'What is a palette?'},{role:'assistant',state:'done',content:'A set of colors.'}]
  ]){
    const {purposes,result}=await run('Change the colors.',{history})
    assert.deepEqual(purposes,['chat'])
    assert.equal(result.illustration,undefined)
  }
})

test('requests for photographic results try an attributed picture and report lookup failure in the response language',async()=>{
  for(const [content,locale,reason] of [
    ['Create a photorealistic image of a valley.','he',/photograph/i],
    ['Generate a photo of a mountain range.','he',/photograph/i],
    ['צור צילום של שקיעה','en',/צילום/],
    ['צייר לי תמונה פוטוריאליסטית של נוף הררי','en',/צילום/]
  ]){
    const {purposes,result,network}=await run(content,{locale})
    assert.equal(network.length,1,content)
    assert.match(network[0],/^web_photo:/)
    assert.deepEqual(purposes,[],content)
    assert.match(result.content,reason)
    assert.equal(result.illustration,undefined)
  }
})

test('existing pictures use only the public subject and can fall back to a local illustration',async()=>{
  for(const [content,topic] of [
    ['Can you show me a picture of a red fox?','red fox'],['Find me a penguin image','penguin'],
    ['Show me what a red panda looks like','red panda'],['תראה לי תמונה של פינגווין','פינגווין'],
    ['האם אתה יכול להראות לי תמונה של פיל?','פיל'],['Muéstrame una imagen de un paisaje','paisaje'],
  ]){
    const {network,purposes,result}=await run(content,{history:prior})
    assert.deepEqual(network,['web_photo:'+topic],content)
    assert.deepEqual(purposes,['illustration'],content)
    assert.equal(result.illustration.title,valley.title)
    assert.equal(result.photo,undefined)
  }
})

test('visual lookup honors private subjects, opt-outs and attached data',async()=>{
  for(const [text,options] of [
    ['Show me a photo of my internal workspace',{}],
    ['Show me a photo of mountains',{localOnly:true}],
    ['Show me a photograph of mountains',{history:[{role:'user',content:'Never browse in this chat'}]}],
    ['תראה לי תמונה של הקובץ שלי',{}],
    ['Show me a photo of this document',{attachments:[{name:'x.txt',text:'a private note'}]}],
    ['Show me a picture of https://secret.example/private',{}],
    ['Explain how photo search works',{}],
  ])assert.deepEqual((await run(text,options)).network,[],text)
})

test('blocked briefs, including edits, are refused before inference',async()=>{
  for(const [content,history,reason] of [
    ['Draw an ＮＳＦＷ image.',[],/non-explicit/i],
    ['הוסף עירום',prior,/עירום/]
  ]){
    const {purposes,result}=await run(content,{history})
    assert.deepEqual(purposes,[],content)
    assert.match(result.content,reason)
    assert.equal(result.illustration,undefined)
  }
})

test('a blocked response caption never reaches the user or triggers another call',async()=>{
  const {result,purposes}=await run('Draw a sunset.',{scene:{...valley,title:'NSFW content'}})
  assert.deepEqual(purposes,['illustration'])
  assert.match(result.content,/non-explicit/i)
  assert.doesNotMatch(result.content,/NSFW/)
  assert.equal(result.illustration,undefined)
})

test('code and project requests keep the ordinary planning route even after an illustration',async()=>{
  for(const content of ['Create an image editor web app.','Make the image generator component accessible.',
    'Create an image processing library.','Create an image gallery using React.',
    'Create a photo sharing app.','תכין לי אתר לעריכת תמונה']){
    const {purposes,result}=await run(content,{history:prior})
    assert.deepEqual(purposes,['route','chat'],content)
    assert.equal(result.illustration,undefined)
  }
})

test('tables, plans and lists are written, and pictures that contain one are drawn',async()=>{
  for(const content of ['Draw up a small table of the planets with their size.','Draw a table with three columns: day, task and time.','Can you draw up a budget for me?',
    'Sketch out a plan for my week.','Sketch a quick email to my boss.','צייר לי טבלה של כוכבי הלכת.','תשרטט לי לוח זמנים לשבוע.'])
    assert.ok(!(await run(content)).purposes.includes('illustration'),content)
  for(const content of ['Draw a table with a vase on it.','Draw a kitchen table.','Sketch a floor plan of a small flat.','Draw me a poster with a list of events.',
    'Draw a picture of a shopping list.','Draw the outline of a cat.','צייר שולחן עם אגרטל.','תכין לי ציור של רשימת קניות.'])
    assert.deepEqual((await run(content)).purposes,['illustration'],content)
  const {purposes}=await run('Change the table of fruit to a bowl.',{history:prior,scene:{...valley,horizon:'#BF63AD'}})
  assert.deepEqual(purposes,['illustration'])
})

test('capability questions, explanations and figurative language stay conversational',async()=>{
  for(const [content,locale] of [['Can you draw images?','en'],['האם אתה יכול לצייר תמונות?','he']]){
    const {purposes,result}=await run(content,{locale})
    assert.deepEqual(purposes,[],content)
    assert.match(result.content,/Current status of related capabilities|מצב היכולות/u)
    assert.equal(result.illustration,undefined)
  }
  for(const content of ['How do I draw a landscape?','Draw conclusions from the report.',
    'Illustrate this with a Python example.','Illustrate the difference between averages and medians.',
    'מה ההבדל בין צילום לאיור?','איך מציירים נוף?']){
    const {purposes,result}=await run(content)
    assert.deepEqual(purposes,['chat'],content)
    assert.equal(result.illustration,undefined,content)
    const paragraphs=result.content.split('\n\n')
    assert.equal(paragraphs.pop(),'Conversation',content)
    if(paragraphs.length){
      assert.equal(paragraphs.length,1,content)
      assert.match(paragraphs[0],/could not independently verify the details|לא הצלחתי לאמת את הפרטים/u)
      assert.equal(result.factualAudit.counts.provisional,1,content)
    }
  }
})

test('explicit chat and attached data bypass the drawing shortcut and keep their context',async()=>{
  const content='Draw a landscape.'
  const chat=await run(content,{mode:'chat'})
  assert.deepEqual(chat.purposes,['chat'])
  const attachment={name:'notes.txt',text:'Draw an image of the coast.'}
  for(const request of [content,'What do the notes say?']){
    const {purposes,turns}=await run(request,{attachments:[attachment]})
    assert.deepEqual(purposes,['chat'])
    assert.ok(JSON.stringify(turns).includes(attachment.text))
  }
})
