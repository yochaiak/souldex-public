import assert from 'node:assert/strict'
import {test} from 'node:test'
import {identityQuestion,parseIdentity,proveIdentity} from '../src/chat/identityProof.ts'
import {rolldown} from 'rolldown'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
const source=fileURLToPath(new URL('../src/chat/',import.meta.url))
const engine=await rolldown({input:'entry',platform:'node',plugins:[{name:'identity-test',resolveId(id){if(id==='entry')return '\0entry';if(id==='@tauri-apps/api/core')return '\0ipc'},load(id){if(id==='\0entry')return ['identityLearning','factualReliability','agent','files'].map(f=>'export * from '+JSON.stringify(join(source,f+'.ts'))).join('\n');if(id==='\0ipc')return 'export class Channel{};export const invoke=(cmd,args)=>globalThis.identityIPC(cmd,args)'}}]})
const {output}=await engine.generate({format:'es'});await engine.close()
const api=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))
const signal=()=>new AbortController().signal
const id=()=>crypto.randomUUID()
const chat=policy=>({id:id(),model:'controlled',policy,title:'Math',updated:Date.now(),versions:[],messages:[]})
const user=content=>({id:id(),role:'user',mode:'chat',localOnly:true,content})
const hooks=()=>({signal:signal(),phase(){},delta(){}})

test('exact identity assertions and false equalities are distinguished, with independently evaluated integer counterexamples',()=>{
  for(const equation of ['(x+y)^2=x^2+2*x*y+y^2','-x^2=-(x*x)','(x+y+z)^2=x^2+y^2+z^2+2*x*y+2*x*z+2*y*z','(a+b)^8=(a+b)^4*(a+b)^4']){
    const p=parseIdentity(equation);assert.ok(p,equation);assert.equal(proveIdentity(p).kind,'identity',equation)
  }
  const p=parseIdentity('(x+y)^2=x^2+y^2')
  const proof=proveIdentity(p)
  assert.equal(proof.kind,'counterexample')
  const [x,y]=proof.point.map(BigInt)
  assert.equal(String((x+y)**2n),proof.values[0]);assert.equal(String(x*x+y*y),proof.values[1]);assert.notEqual(...proof.values)
  assert.equal(proveIdentity(p,[[0,0],[1,1]]).work.coefficientOps,0)
})

test('the direct path never treats a conditional, a solution equation, a function, or ambiguous syntax as a universal identity',()=>{
  for(const q of ['Solve x^2=4','Is x=1 when x is positive?','Check identity: sin(x)=x','Is f(x)=x an identity?','Check identity: x/y=1','Check identity: x^9=x','Check identity: i^2=-1','Check identity: e^2=e*e','Check identity: 1 2*x=12*x','Check identity: xy=x*y','Check identity: x+1=2 if x=1'])assert.equal(identityQuestion(q),undefined,q)
  assert.ok(identityQuestion('בדוק זהות: (a+b)^2=a^2+2*a*b+b^2'))
  assert.equal(proveIdentity(parseIdentity('x⁴=x^2*x^2')).kind,'identity')
})

test('verified retained witnesses are remeasured and scoped; a current witness can bypass expansion',async()=>{
  const c=chat('recent')
  const q1=user('Check identity: (x+y+z)^7+x*(x-1)*(x-2)*(x+y+z)^4=(x+y+z)^7')
  c.messages.push(q1)
  const first=await api.identityTurn(c,'en',hooks());assert.equal(first.identityAudit.kind,'counterexample')
  assert.ok(first.identityAudit.point)
  c.messages.push({id:id(),role:'assistant',state:'done',content:first.content,identityAudit:first.identityAudit})
  // Select a development fixture for which both ordinary initial probes
  // agree and the independently observed earlier witness still separates.
  // This search is only a regression fixture, never a production tactic.
  let target
  for(let k=1;k<=200&&!target;k++){
    const root=k%24+1
    const q=user('Check identity: (a+b+c)^7+'+k+'*a*(a-'+root+')*(a+b+c)^5=(a+b+c)^7')
    const parsed=identityQuestion(q.content),point=first.identityAudit.point
    const [a,b,d]=point.map(BigInt)
    if(a===BigInt(root)||a===0n||a+b+d===0n)continue
    const cold=await api.identityTurn({...chat('recent'),messages:[q]},'en',hooks())
    if(cold?.identityAudit.probes.length>=2&&cold.identityAudit.probes.slice(0,2).every(p=>!p.unequal)&&parsed)target=q
  }
  assert.ok(target,'development separating fixture found')
  c.messages.push(target)
  const second=await api.identityTurn(c,'en',hooks());assert.equal(second.identityAudit.kind,'counterexample')
  assert.ok(second.identityAudit.work.historyCases>0)
  assert.equal(second.identityAudit.work.coefficientOps,0)
  assert.equal(second.identityAudit.strategy,'ordinary')
  assert.deepEqual(second.identityAudit.point,first.identityAudit.point)
  const production=await api.identityTurn({...c,policy:'auto'},'en',hooks());assert.equal(production.identityAudit.work.historyCases,0);assert.equal(production.identityAudit.kind,'counterexample')
  const stripped={...c,origin:'other'}
  const fresh=await api.identityTurn(stripped,'en',hooks());assert.equal(fresh.identityAudit.work.historyCases,0)
  const badBoundary=await api.identityTurn({...c,editBoundary:-2},'en',hooks());assert.equal(badBoundary.identityAudit.work.historyCases,0)
  const forged={...c,messages:c.messages.map((m,i)=>i===1?{...m,identityAudit:{...m.identityAudit,owner:'other'}}:m)}
  const invalid=await api.identityTurn(forged,'en',hooks());assert.equal(invalid.identityAudit.work.historyCases,0)
  const modified={...c,messages:c.messages.map((m,i)=>i===0?{...m,content:'Check identity: (x+y+z)^7=(x+y+z)^7'}:m)}
  assert.equal((await api.identityTurn(modified,'en',hooks())).identityAudit.work.historyCases,0)
  const correct={...c,messages:c.messages.slice(0,-1).concat(user('Check identity: (a+b+c)^7=(a+b+c)^3*(a+b+c)^4'))}
  assert.equal((await api.identityTurn(correct,'en',hooks())).identityAudit.kind,'identity')
})

test('the ordinary app entry point answers explicit identities without an inference call, including a no-model conversation',async t=>{
  globalThis.identityIPC=()=>assert.fail('explicit proof does not need model or native inventory')
  t.after(()=>delete globalThis.identityIPC)
  const c=chat('off');delete c.model;c.messages.push(user('Is (a+b)^2=a^2+b^2 an identity?'))
  const result=await api.execute(c,'en',hooks());assert.ok(result.mathVerified);assert.equal(result.inputTokens,0);assert.equal(result.identityAudit.kind,'counterexample')
})

test('model-proposed universal polynomial assertions produce independent exact feedback only for explicit unconditional claims',()=>{
  const draft='An example follows.\nPolynomial identity for all values: (x+y)^2=x^2+y^2\nPolynomial identity for all values: x^2=x*x\nSolve x=1'
  const evidence=api.checkDraftIdentities(draft,'en')
  assert.deepEqual(evidence.map(r=>r.kind),['counterexample','identity'])
  const result=api.reviewFactualAnswer(draft,{risk:'complex',locale:'en',identities:evidence,question:'Explain the mathematics'})
  assert.equal(result.audit.counts.computed,2);assert.match(result.content,/exact counterexample/);assert.doesNotMatch(result.content,/\(x\+y\)\^2=x\^2\+y\^2/)
  assert.deepEqual(api.checkDraftIdentities('Given x=1, x=1\nIdentity: sin(x)=x','en'),[])
})

test('native image OCR scope survives attachment decoding and is bounded in ordinary chat',async t=>{
  t.after(()=>delete globalThis.identityIPC)
  const en='Hebrew text recognition was not verified for this image.'
  const he='זיהוי טקסט בעברית לא אומת בתמונה הזאת.'
  const cases=[
    {locale:'en',question:'What text does this image show?',hebrewOcr:false,note:en},
    {locale:'he',question:'איזה טקסט מופיע בתמונה?',hebrewOcr:undefined,note:he},
    {locale:'en',question:'What text does this image show?',hebrewOcr:true},
    {locale:'he',question:'מה כתוב במסמך?',pdf:true},
    {locale:'en',question:'Compare both attachments. Quote the wording from the PDF.',hebrewOcr:false,includePdf:true}
  ]
  for(const {locale,question,hebrewOcr,note,pdf,includePdf} of cases){
    const recognized=hebrewOcr===true?'Local image reader\nבדיקה בעברית':"Local image reader\n77'72 دلادد'n"
    const generations=[],visible=[]
    globalThis.identityIPC=async(cmd,{message})=>{
      if(cmd==='studio'&&message.op==='read_image'){
        return {width:4,height:2,labels:[],text:recognized,bytes:1,thumbnail:'',hebrewOcr}
      }
      if(cmd==='studio'&&message.op==='permissions')return {mode:'ask',isolated:true}
      if(cmd==='studio'&&message.op==='capabilities')return {version:'0.70.0',tools:{}}
      assert.equal(cmd,'infer');assert.equal(message.op,'generate');assert.equal(message.purpose,'chat')
      generations.push(message.messages)
      const id=includePdf?message.messages.at(-1).content.match(/(\[S\d+\]) "notes\.pdf"/u)?.[1]:'[S1]'
      assert.ok(id)
      return {type:'done',text:'Local image reader. '+id,inputTokens:12,outputTokens:20}
    }
    const pdfAttachment={name:'notes.pdf',text:'Local image reader.',format:'pdf'}
    let attachment=pdfAttachment
    if(!pdf){
      const {items,warning}=await api.readFiles([new File([Uint8Array.of(1)],'fixture.png')],[],
        {image:'Image',imageText:'Recognized text',imageInvalid:'Invalid image'})
      assert.equal(warning,'')
      attachment=items[0]
      assert.ok(attachment.text.endsWith(recognized))
      assert.equal(attachment.hebrewOcr,hebrewOcr)
    }
    const c=chat('off')
    c.messages.push({...user(question),attachments:includePdf?[attachment,pdfAttachment]:[attachment]})
    const result=await api.execute(c,locale,{...hooks(),installed:['controlled'],delta:text=>visible.push(text)})
    assert.equal(generations.length,1)
    assert.equal(generations[0].at(-1).content.includes('Hebrew OCR unverified'),!!note||!!includePdf)
    assert.ok(result.content.includes('Local image reader'))
    assert.equal(result.content.startsWith(note??en),!!note)
    if(note)assert.match(result.content, locale==='he'?/אפשר לסמן את הטקסט/u:/document with selectable text/u)
    else assert.ok(!result.content.includes(he)&&!result.content.includes(en))
    assert.equal(visible.join('').includes(note??en),!!note)
  }
})

test('normal chat explains spaced arithmetic digits in either language without a second generation',async t=>{
  t.after(()=>delete globalThis.identityIPC)
  const cases=[
    {locale:'en',question:'Can you check this calculation?',draft:'2 3 + 1 = 25',note:/space between digits/u},
    {locale:'he',question:'האם תוכל לבדוק את החישוב הזה?',draft:'9 − 1 2 = -3',note:/רווח בין ספרות/u}
  ]
  for(const {locale,question,draft,note} of cases){
    let generations=0
    globalThis.identityIPC=async(cmd,{message})=>{
      if(cmd==='studio'&&message.op==='permissions')return {mode:'ask',isolated:true}
      if(cmd==='studio'&&message.op==='capabilities')return {version:'0.70.0',tools:{}}
      assert.equal(cmd,'infer');assert.equal(message.op,'generate');assert.equal(message.purpose,'chat')
      generations++
      return {type:'done',text:draft,inputTokens:12,outputTokens:20}
    }
    const visible=[], c=chat('off')
    c.messages.push(user(question))
    const result=await api.execute(c,locale,{...hooks(),installed:['controlled'],delta:text=>visible.push(text)})
    assert.match(result.content,note)
    assert.equal(visible.join(''),result.content)
    assert.equal(result.factualAudit.counts.computed,0)
    assert.equal(result.factualAudit.counts.omitted,1)
    assert.equal(generations,1)
  }
})

test('normal chat converts unsupported absence into scoped uncertainty in both languages',async t=>{
  t.after(()=>delete globalThis.identityIPC)
  const cases=[
    {locale:'en',question:'What records exist for the Founders Atlas?',
      absence:"There isn't any record of the Founders Atlas.",kept:'I cannot confirm its publication date.'},
    {locale:'he',question:'האם יש רישום של הפרס במרשם?',
      absence:'אין אף רישום של הפרס במרשם.',kept:'לא אוכל לאשר מתי הוענק.'}
  ]
  for(const {locale,question,absence,kept} of cases){
    let generations=0
    globalThis.identityIPC=async(cmd,{message})=>{
      if(cmd==='studio'&&message.op==='permissions')return {mode:'ask',isolated:true}
      if(cmd==='studio'&&message.op==='capabilities')return {version:'0.70.0',tools:{}}
      assert.equal(cmd,'infer');assert.equal(message.op,'generate');assert.equal(message.purpose,'chat')
      generations++
      return {type:'done',text:absence+' '+kept,inputTokens:12,outputTokens:20}
    }
    const visible=[], c=chat('off')
    c.messages.push(user(question))
    const result=await api.execute(c,locale,{...hooks(),installed:['controlled'],delta:text=>visible.push(text)})
    assert.ok(!result.content.includes(absence))
    assert.ok(result.content.includes(kept))
    assert.equal(visible.join(''),result.content)
    assert.deepEqual(result.factualAudit.counts,{source:0,computed:0,provisional:1,omitted:1})
    assert.equal(generations,1)
  }
})

test('the real chat path sends a current exact counterexample back to the model before publishing a mathematical draft',async t=>{
  const calls=[],visible=[]
  globalThis.identityIPC=async(cmd,{message})=>{
    if(cmd==='studio'&&message.op==='permissions')return {mode:'ask',isolated:true}
    if(cmd==='studio'&&message.op==='capabilities')return {version:'0.70.0',tools:{}}
    assert.equal(cmd,'infer');assert.equal(message.op,'generate');assert.equal(message.purpose,'chat')
    calls.push(message.messages)
    const text=calls.length===1?'For algebra, consider squaring the sum.\nPolynomial identity for all values: (x+y)^2=x^2+y^2':
      'Expanding the product gives the correct identity.\nPolynomial identity for all values: (x+y)^2=x^2+2*x*y+y^2\nPolynomial identity for all values: (x+y)^2=(x+y)*(x+y)'
    return {type:'done',text,inputTokens:12,outputTokens:20}
  }
  t.after(()=>delete globalThis.identityIPC)
  const c=chat('off');c.messages.push(user('Explain algebraic squaring with an example.'))
  const result=await api.execute(c,'en',{...hooks(),installed:['controlled'],delta:x=>visible.push(x)})
  assert.equal(calls.length,2)
  assert.match(JSON.stringify(calls[1]),/verifiedCounterexamples/)
  assert.match(JSON.stringify(calls[1]),/exact counterexample/)
  assert.match(JSON.stringify(calls[1]),/Left side/)
  assert.equal(result.factualAudit.counts.computed,3)
  assert.match(result.content,/exact counterexample/)
  assert.doesNotMatch(visible.join(''),/\(x\+y\)\^2=x\^2\+y\^2/)
})

test('a source-free factual draft does not launch a second model-only verification call',async t=>{
  const calls=[]
  globalThis.identityIPC=async(cmd,{message})=>{
    if(cmd==='studio'&&message.op==='permissions')return {mode:'ask',isolated:true}
    if(cmd==='studio'&&message.op==='capabilities')return {version:'0.70.0',tools:{}}
    assert.equal(cmd,'infer');assert.equal(message.op,'generate');calls.push(message.purpose)
    return {type:'done',text:'The unnamed institute was founded in 1924.',inputTokens:12,outputTokens:20}
  }
  t.after(()=>delete globalThis.identityIPC)
  const c=chat('off');c.messages.push(user('When was the institution founded?'))
  const result=await api.execute(c,'en',{...hooks(),installed:['controlled']})
  assert.deepEqual(calls,['chat']);assert.equal(result.factualAudit.counts.source,0);assert.match(result.content,/independently verify/)
})

test('the agent bounds unsupported absence claims in two authored drafts with one mocked generation each',async t=>{
  const cases=[
    {locale:'en',question:'When was the publication issued?',draft:'I cannot provide the date because there is no record of that publication. No such institute exists. Please check the title.'},
    {locale:'he',question:'מתי פורסם האטלס של המכון?',draft:'איני יכול למסור תאריך כי אין תיעוד של המכון במאגרים. המוסד אינו קיים. ייתכן שהשם שגוי.'}]
  let draft='',calls=[]
  globalThis.identityIPC=async(cmd,{message})=>{
    if(cmd==='studio'&&message.op==='permissions')return {mode:'ask',isolated:true}
    if(cmd==='studio'&&message.op==='capabilities')return {version:'0.70.0',tools:{}}
    assert.equal(cmd,'infer');assert.equal(message.op,'generate');calls.push(message.purpose)
    return {type:'done',text:draft,inputTokens:12,outputTokens:20}
  }
  t.after(()=>delete globalThis.identityIPC)
  for(const item of cases){
    draft=item.draft;calls=[]
    const c=chat('off');c.messages.push(user(item.question))
    const answer=await api.execute(c,item.locale,{...hooks(),installed:['controlled']})
    assert.deepEqual(calls,['chat']);assert.equal(answer.factualAudit.counts.source+answer.factualAudit.counts.computed,0)
    assert.ok(answer.factualAudit.counts.omitted>=1)
    if(item.locale==='en'){
      assert.match(answer.content,/I cannot provide the date/u)
      assert.doesNotMatch(answer.content,/there is no record of|no such institute exists/iu)
    }else{
      assert.match(answer.content,/איני יכול למסור תאריך/u)
      assert.match(answer.content,/ייתכן שהשם שגוי/u)
      assert.doesNotMatch(answer.content,/אין תיעוד של המכון|המוסד אינו קיים/u)
    }
  }
})
