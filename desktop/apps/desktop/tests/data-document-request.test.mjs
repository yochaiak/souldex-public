import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {execFileSync} from 'node:child_process'
import {existsSync,mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs'
import {basename,join} from 'node:path'
import {tmpdir} from 'node:os'
import {rolldown} from 'rolldown'

const root=fileURLToPath(new URL('../../../',import.meta.url))
const build=await rolldown({input:join(root,'apps/desktop/src/chat/dataDocumentRequest.ts'),platform:'node'})
const {output}=await build.generate({format:'es'})
await build.close()
const {documentRequest,documentAnswer,publicationFollowup}=await import('data:text/javascript;base64,'+
  Buffer.from(output[0].code+'\n//# sourceURL=documentRequest.mjs').toString('base64'))
const documents=['DATA.md','DATA.he.md'].map(name=>join(root,'docs',name))
const [en,he]=documents.map(path=>readFileSync(path,'utf8').split('\n')[0].slice(2).trim())
const python=process.env.SOULDEX_DATA_TEST_PYTHON??'/opt/homebrew/bin/python3.11'
const ready=existsSync(python)&&existsSync(join(root,'.private/data-1/duckdb'))

// Use repository documents directly. Neither source contents nor extracted
// PDFs, cached passages or model prompts are written into the test suite.
function worker(t,paths=documents){
  const dir=mkdtempSync(join(tmpdir(),'local-document-search-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const files=paths.map((path,id)=>({id:'t'+id,path,bytes:statSync(path).size,name:basename(path),version:String(id)}))
  const boot='import sys,json;sys.path.extend(sys.argv[1:]);from data_worker import run;print(json.dumps(run(json.load(sys.stdin),lambda *_:None)))'
  return request=>JSON.parse(execFileSync(python,['-IBS','-c',boot,join(root,'apps/desktop/scripts'),
    join(root,'.private/data-1'),join(root,'.private/office-1')],{timeout:30000,encoding:'utf8',
    input:JSON.stringify({op:'query',plan:request.plan,version:'local',files,threads:1,memory:256*2**20,
      maxSpill:64*2**20,cache:dir,scratch:dir})}))
}

test('literal search preserves bilingual quotes and distinguishes document conjunction from title alternatives',()=>{
  const one=documentRequest('Find documents containing “'+en+'”.')
  assert.equal(one.kind,'documents')
  assert.deepEqual(one.phrases,[en])
  assert.equal(one.plan.terms,'"'+en+'"')
  for(const title of [en,he]){
    const broken=title.replace(/(\p{L})(\p{L})/u,'$1\u00ad\n$2')
    assert.equal(documentRequest('Find documents containing "'+broken+'"').plan.terms,'"'+title+'"')
    const joined=title.replace(/(\p{L})(\p{L})/u,'$1-$2')
    assert.equal(documentRequest('Find documents containing "'+joined+'"').plan.terms,'"'+joined+'"')
  }
  const two=documentRequest('אילו מסמכים מזכירים גם את ״'+he+'״ וגם את "'+en+'"?')
  assert.equal(two.kind,'both')
  assert.equal(two.plan.terms,'"'+he+'" "'+en+'"')
  const dates=documentRequest('השווה את שנות הפרסום של "'+he+'" ושל "'+en+'"')
  assert.equal(dates.kind,'years')
  assert.equal(dates.plan.comparison,'publication')
  assert.equal(dates.plan.terms,'"'+he+'" OR "'+en+'"')
  assert.equal(documentRequest('Find passages about "'+en+'".').kind,'passages')
  assert.equal(documentRequest('באילו מסמכים מופיעים "'+en+'" ו־"'+he+'"?').kind,'both')
  assert.equal(documentRequest('Find documents containing "'+en+' @ '+he+'"').plan.terms,'"'+en+' @ '+he+'"')
  for(const q of ['Find documents containing "'+en+'" before 2000',
    'List files with "'+he+'" except spreadsheets','Find "'+en+'" in the first 10 pages',
    'Find passages about "'+en+'" and summarize them','Find documents mentioning "'+en+'" OR "'+he+'"',
    'אילו מסמכים מכילים "'+he+'" בתיקייה הראשונה?','הצג קטעים על "'+en+'" בלי "'+he+'"',
    'Which documents mention both "'+en+'" and "'+en.toUpperCase()+'"?',
    'Compare publication years of "'+en+'" and "'+he+'" by country',
    'Which documents do not mention "'+en+'"?','Find documents containing ""',
    'Which documents mention both "'+en+'" and @?',
    'Find documents containing "'+en.repeat(40)+'"'])assert.equal(documentRequest(q),undefined,q)
})

test('open investigations, contextual follow-ups and exports remain available to the planner',()=>{
  for(const q of [
    'What do the sources imply about "'+en+'"?',
    'Find passages about "'+en+'" and explain any contradictions.',
    'Compare "'+en+'" and "'+he+'" and cite the evidence.',
    'Find documents containing "'+en+'" in those same folders.',
    'List files with "'+he+'" and export the conclusions to a presentation.',
    'הצג קטעים על "'+en+'" והסבר את המסקנות',
    'מה הקשר בין "'+en+'" לבין "'+he+'"?',
    'ומה לגבי "'+he+'"?'
  ])assert.equal(documentRequest(q),undefined,q)
})

test('explicit document comparisons preserve both phrases and defer unsupported constraints',()=>{
  const a='"'+en+'"',b='"'+he+'"'
  for(const q of [
    'Compare how many documents mention '+a+' and '+b,
    'Compare document mentions of '+a+' and '+b+'.',
    'Which phrase appears in more documents, '+a+' or '+b+'?',
    'How many documents contain '+a+' versus '+b+'?',
    'Compare the number of documents containing '+a+' vs. '+b,
    'השווה בכמה מסמכים מופיעים '+a+' ו־'+b,
    'השוו את מספר המסמכים שמזכירים את '+a+' ואת '+b,
    'השווי את האזכורים של '+a+' ושל '+b+' במסמכים',
    'תשווה לי בין מספר המסמכים המכילים את '+a+' לבין '+b,
    'בכמה מסמכים מופיע '+a+' ובכמה '+b+'?',
    'איזה ביטוי מופיע ביותר מסמכים, '+a+' או '+b+'?'
  ]){
    const parsed=documentRequest(q)
    assert.equal(parsed?.kind,'overlap',q)
    assert.deepEqual(parsed.phrases,[en,he])
    assert.equal(parsed.plan.kind,'search')
    assert.equal(parsed.plan.table,'*')
    assert.equal(parsed.plan.comparison,'overlap')
    assert.equal(parsed.plan.terms,a+' OR '+b)
  }
  for(const q of [
    'Compare document mentions of '+a+' and '+b+' by year',
    'Compare how many documents mention '+a+' and '+b+' except drafts',
    'Compare how often '+a+' and '+b+' appear in each document',
    'Compare how many documents mention '+a+' and '+a,
    'Compare how many documents mention both '+a+' and '+b,
    'השווה בין '+a+' לבין '+b+' במסמכים',
    'השווה את מספר המסמכים שמכילים '+a+' ו'+b+' בתיקייה האחרונה'
  ])assert.equal(documentRequest(q),undefined,q)
})

test('overlap counts documents once and binds each shared example to one source',{skip:!ready},t=>{
  const run=worker(t)
  const request=documentRequest('Compare how many documents mention "SOULDEX" and "Parquet".')
  const d=run(request)
  assert.deepEqual(d.overlap,{left:2,right:1,both:1,leftOnly:1,rightOnly:0})
  assert.ok(d.coverage.matchedPassages>d.coverage.matchedDocuments)
  const text=documentAnswer(request,d,'en')
  assert.match(text,/The first phrase appears in more documents\. Difference · \*\*1\*\*/)
  assert.match(text,/“SOULDEX” · \*\*2\*\* \[S\d+\].*Only this phrase · \*\*1\*\*/)
  assert.match(text,/“Parquet” · \*\*1\*\* \[S\d+\].*Only this phrase · \*\*0\*\*/)
  assert.match(text,/At least one phrase · \*\*2\*\*/)
  assert.match(text,/extracted text only/)
  const shared=text.split('\n\n').find(s=>s.startsWith('Both phrases · **1**'))
  const snippets=Array.from(shared.matchAll(/\[S(\d+)\]/g),m=>d.citations[+m[1]-1])
  assert.equal(new Set(snippets.map(c=>c.id)).size,1)
  for(const word of request.phrases)assert.ok(snippets.some(c=>c.text.toLowerCase().includes(word.toLowerCase())))
  const subset={...d,complete:false,citations:d.citations.filter(c=>c.name===basename(documents[1])),
    coverage:{...d.coverage,representedDocuments:1,representedSections:1}}
  const partial=documentAnswer(request,subset,'he')
  assert.match(partial,/כיסוי חלקי/)
  assert.match(partial,/מסמכים עם קטעים שמורים · 1 \/ 2/)
  assert.match(partial,/שני הביטויים יחד · \*\*1\*\*\n/)
  assert.match(partial,/לפי הטקסט שחולץ בלבד/)
  const reversed=documentRequest('השווה בכמה מסמכים מופיע "Parquet" לעומת "SOULDEX"')
  assert.match(documentAnswer(reversed,run(reversed),'he'),/הביטוי השני מופיע ביותר מסמכים/)
  const separate=documentRequest('Compare document mentions of "'+en+'" and "'+he+'"')
  const separateResult=run(separate)
  assert.deepEqual(separateResult.overlap,{left:1,right:1,both:0,leftOnly:1,rightOnly:1})
  assert.match(documentAnswer(separate,separateResult,'en'),/Both phrases · \*\*0\*\*\n/)
  const empty=documentRequest('Compare document mentions of "'+en+' '+he+'" and "'+he+' '+en+'"')
  const none=run(empty)
  assert.deepEqual(none.overlap,{left:0,right:0,both:0,leftOnly:0,rightOnly:0})
  assert.match(documentAnswer(empty,none,'en'),/Neither phrase was found in the extracted text/)
  assert.doesNotMatch(documentAnswer(empty,none,'he'),/\[S\d+\]/)
  // Internally consistent totals must also agree with the saved witnesses.
  for(const invalid of [{left:-1},{right:1.5},{both:NaN},{leftOnly:0},{rightOnly:1},
    {left:Number.MAX_SAFE_INTEGER+1},separateResult.overlap]){
    assert.throws(()=>documentAnswer(request,{...d,overlap:{...d.overlap,...invalid}},'en'),/data_verification/)
  }
  assert.throws(()=>documentAnswer(request,{...d,overlap:undefined},'en'),/data_verification/)
  const dates=documentRequest('Compare publication years of "SOULDEX" and "Parquet"')
  assert.throws(()=>documentAnswer(dates,d,'en'),/data_verification/)
  assert.throws(()=>documentAnswer(request,run(dates),'en'),/data_verification/)
})

test('two real documents use whole phrases, bind both references to one file and preserve exclusions',{skip:!ready},t=>{
  const run=worker(t)
  const search=documentRequest('מצא קטעים על "'+he+'"')
  const found=run(search),before=structuredClone(found)
  assert.equal(found.coverage.matchedDocuments,1)
  assert.ok(found.citations[0].text.includes(he))
  assert.match(documentAnswer(search,found,'he'),/קטעים תואמים[\s\S]*\[S1\]/)
  assert.deepEqual(found,before)
  const wrapped={...found,citations:found.citations.map(c=>({...c,
    text:c.text.replace(/(\p{L})(\p{L})/gu,'$1\u00ad$2')}))}
  assert.equal(documentAnswer(search,wrapped,'he'),documentAnswer(search,found,'he'))
  const pair=documentRequest('Which documents mention both "'+en+'" and "Parquet"?')
  const both=run(pair)
  assert.equal(both.coverage.matchedDocuments,1)
  assert.match(documentAnswer(pair,both,'en'),/DATA\.md \[S1\] \[S2\]/)
  assert.match(documentAnswer(pair,{...both,complete:false},'en'),/Partial coverage/)
  const partial={...both,citations:both.citations.slice(0,1)}
  assert.match(documentAnswer(pair,partial,'en'),/insufficient to confirm/)
  assert.doesNotMatch(documentAnswer(pair,partial,'en'),/DATA\.md/)
  const apart=documentRequest('Which documents mention both "'+en+'" and "'+he+'"?')
  assert.match(documentAnswer(apart,run(apart),'en'),/No matches/)
  assert.throws(()=>documentAnswer(apart,both,'en'),/data_verification/)
  const dates=documentRequest('Compare publication years of "'+en+'" and "'+he+'"')
  const dated=run(dates)
  const reply=documentAnswer(dates,dated,'en')
  assert.match(reply,/couldn’t identify/)
  assert.doesNotMatch(reply,/\*\*\d{4}\*\*/)
  for(const phraseDocuments of [[1],[1,-1],[1,1.5],[0,1],[1,3],[1,1,1],['1',1]]){
    assert.throws(()=>documentAnswer(dates,{...dated,phraseDocuments},'en'),/data_verification/)
  }
})

test('OCR provenance qualifies counts and cannot establish publication dates in either language',{skip:!ready},t=>{
  const run=worker(t)
  const warning='OCR was used for scanned documents. Check the original pages for recognition errors.'
  const scan=d=>({...d,ocrDocuments:1,warnings:[warning],
    citations:d.citations.map(c=>c.id==='t0'?{...c,ocr:true}:c)})
  // Vary the extraction provenance of the repository documents in memory.
  // The worker is still responsible for counting every matching document.
  for(const question of ['Find documents containing "SOULDEX"',
    'Find passages about "Parquet"','Which documents mention both "SOULDEX" and "Parquet"?',
    'Compare document mentions of "SOULDEX" and "Parquet"']){
    const request=documentRequest(question)
    const d=scan(run(request))
    assert.ok(d.complete&&d.citations.some(c=>c.ocr))
    const reply=documentAnswer(request,d,'en')
    assert.match(reply,/Counts cover extracted text only\. Documents read with OCR · 1\. Check the original pages for recognition errors\./)
    assert.match(reply,/\[S\d+\]/)
    assert.doesNotMatch(reply,/Partial coverage/)
    if(request.kind==='overlap')assert.match(reply,/Both phrases · \*\*1\*\* \[S\d+\]/)
    const hebrew=documentAnswer(request,d,'he')
    assert.match(hebrew,/הספירה מתייחסת לטקסט שחולץ בלבד\..*\(OCR\) · 1\..*שגיאות זיהוי/)
    assert.doesNotMatch(hebrew,/Partial coverage|כיסוי חלקי|Check the original/)
  }
  const request=documentRequest('Compare publication years of "'+en+'" and "'+he+'"')
  const d=scan(run(request))
  const citations=d.citations.map(c=>({...c,location:'page 1',
    text:c.id==='t0'?en+'\nPublished: 2020':he+'\nפורסם בשנת 2026'}))
  for(const lang of ['en','he']){
    let withheld=0
    const reply=documentAnswer(request,{...d,citations},lang,()=>withheld++)
    assert.equal(withheld,1)
    assert.match(reply,lang==='he'?/בסריקה המקורית/:/original scan/)
    assert.deepEqual(reply.match(/\*\*\d+\*\*/g),['**2026**'])
    assert.doesNotMatch(reply,/appeared earlier|פורסם קודם/)
    const order=documentRequest('Which was published first, "'+en+'" or "'+he+'"?')
    const compared=documentAnswer(order,{...d,citations},lang,()=>withheld++)
    assert.equal(withheld,2)
    assert.match(compared,lang==='he'?/אין די מידע/:/enough evidence/)
    assert.doesNotMatch(compared,/Published earlier|פורסם קודם|Difference|הפרש/)
  }
  // A search may read scans without returning any of them among the hits.
  const other=documentRequest('Find documents containing "'+he+'"')
  const unseen=scan(run(other))
  assert.ok(unseen.citations.every(c=>!c.ocr))
  assert.match(documentAnswer(other,unseen,'en'),/Documents read with OCR · 1/)
  for(const invalid of [
    ...[0,-1,1.5,NaN,undefined,'1',2,3].map(ocrDocuments=>({ocrDocuments})),
    {warnings:[]},{warnings:[warning,'Extracted text only. Image-only content is excluded.']},
    {citations:[...d.citations,{...d.citations.find(c=>c.ocr),ocr:false}]},
    {citations:d.citations.map(c=>({...c,ocr:true}))},
    {citations:d.citations.map(c=>({...c,ocr:'true'}))}
  ])assert.throws(()=>documentAnswer(request,{...d,...invalid},'en'),/data_verification/)
})

test('bilingual publication fields distinguish chronology, unclear evidence and different dates',{skip:!ready},t=>{
  const request=documentRequest('השווה את שנות הפרסום של "'+en+'" ושל "'+he+'"')
  const receipt=worker(t)(request)
  // Vary the front matter around the two real headings in memory only.
  const evaluate=(first,second,locale='en',location='page 1')=>{
    let withheld=0
    const citations=receipt.citations.map(c=>({...c,location:c.id==='t0'?location:'page 1',
      text:c.id==='t0'?en+'\n'+first:he+'\n'+second}))
    const text=documentAnswer(request,{...receipt,citations},locale,()=>withheld++)
    return {text,withheld}
  }
  const online='Received: 2018 | Accepted: 2019 | Published online:\u00a0February 29th, 2020'
  const hebrew='פורסם לראשונה ב־17 בדצמבר 2026'
  for(const field of ['Published first on 2nd March 2020','First published online 2020-03-02',
    'Published online: March 2, 2020 | DOI 10.1234/issue.2011',
    'Published by Example Press.\nPublished Online First 2 March 2020',
    'Published online first: March 2, 2020','Publication year: 2020',
    'Article published online: 2020-03-02','/ Published online: 2 March 2020',
    'Advance access publication 2 March 2020','Advance online publication date: 2020-03-02',
    'Received January 17, 2019. Revised June 6, 2019. Accepted February 20, 2020. Advance access publication March 2, 2020',
    'Revised 29 February\n2020 | Accepted 1 March 2020 | Published 2 March 2020',
    'Received: 2018 | Revised: 29 Feb\n2020 | Published online 2 Mar 2020',
    'Accepted: 17/02/2019 / Published online: 02/03/2020',
    'Received: 2 Mar 2018 / Revised: 15 Jan 2019 / Accepted: 20 Feb 2019 / Published: 2 Mar 2020',
    'Submitted: 2 Mar 2018 Revised: 15 Jan 2019 Accepted: 20 Feb 2019 Published: 2 Mar 2020',
    'המאמר פורסם ב־2 במרץ 2020','התקבל: 2019 / תאריך הפרסום: 02/03/2020',
    'התקבל: 2019 אושר: 2019 שנת הפרסום: 2020',
    'Received: 2018;Accepted: 2019;Date of online publication: 2 Mar 2020',
    'Accepted: 2019 · Date of first publication: 2020', 'Online publication date\nMarch 2nd, 2020',
    'Published online\n2020-03-02','Published: 2 March 2020, https://doi.org/10.1234/issue;article',
    'תאריך הפרסום המקוון:\n2 במרץ 2020',
    'פורסמה בתאריך 2.3.2020','פורסם בשנת 2020','תאריך פרסום מקוון: 02/03/2020']){
    const result=evaluate(field,hebrew)
    assert.equal(result.withheld,0,field)
    assert.deepEqual(result.text.match(/\*\*\d{4}\*\*/g),['**2020**','**2026**'])
  }
  // A high-ranked mention in a bibliography cannot override title pages.
  const ranked=receipt.citations.map(c=>({...c,location:'page 2',
    text:c.id==='t0'?en+'\n'+online:he+'\n'+hebrew}))
  const back={...ranked.find(c=>c.id==='t0'),location:'page 12',text:en+'\nPublished: 2001'}
  const verified=documentAnswer(request,{...receipt,citations:[back,...ranked]},'en')
  assert.deepEqual(verified.match(/\*\*\d{4}\*\*/g),['**2020**','**2026**'])
  assert.doesNotMatch(verified,/\[S1\]/)
  for(const locale of ['en','he']){
    const forward=evaluate(online,hebrew,locale)
    assert.equal(forward.withheld,0)
    assert.match(forward.text,locale==='he'?/^הראשון פורסם קודם\./:/^The first appeared earlier\./)
    assert.match(forward.text,/\*\*6\*\*[\s\S]*\*\*2020\*\* \[S\d+\][\s\S]*\*\*2026\*\* \[S\d+\]/)
    const reverse=evaluate('התקבל: 2024 • תאריך הפרסום: \u200f17.12.2026','Online publication date:\n21st June 2020',locale)
    assert.equal(reverse.withheld,0)
    assert.match(reverse.text,locale==='he'?/^השני פורסם קודם\./:/^The second appeared earlier\./)
    assert.match(reverse.text,/\*\*6\*\*[\s\S]*\*\*2026\*\* \[S\d+\][\s\S]*\*\*2020\*\* \[S\d+\]/)
    const conflict=evaluate(online+'\nPublication year: 2019',hebrew,locale)
    assert.equal(conflict.withheld,1)
    assert.match(conflict.text,locale==='he'?/סותרים/:/dates disagree/)
    const post=evaluate('Posted Date: May 14th, 2022',hebrew,locale)
    assert.equal(post.withheld,1)
    assert.match(post.text,locale==='he'?/תאריך העלאה/:/posting date/)
    const rear=evaluate(online,hebrew,locale,'page 4')
    assert.equal(rear.withheld,1)
    assert.match(rear.text,locale==='he'?/העמודים הראשונים/:/first two pages/)
  }
  for(const invalid of ['Accepted: 2019 | Revised: 2020','Published: February 29th, 2019',
    'Accepted: 2019 / Available online: 2020','Article available online: 2020-03-02',
    'Article published online: 2019-02-29','Article published online: 2020-02-29 (withdrawn)',
    'Received: 31 February 2019 Accepted: 2019 Published: 2020',
    'Accepted: unknown / Published online: 02/03/2020','Received: 2019/Published online: 2020',
    'Accepted: 2019 / Article published online: 2020 / Published: 2019',
    'Published: 2020 Article published online: 2019-02-14',
    'Published: 2020\n/ Published online: 2019','© 2020 / Published: 2020',
    'Published: 2020\n/ Published online: 2019 / unknown',
    'Previous article published online: 2020-03-01','References\nArticle published online: 2020',
    'התקבל: 2019 / אושר: 2020','המאמר פורסם ב־31 בפברואר 2020',
    'Published: June 21th, 2020','Publication year:\n\n2020','Posted Date: 2 March 2020',
    'Article cited | Published: 2020','Received: unknown | Published: 2020','Published online\n2020',
    'Published: https://doi.org/10.1234/issue\n2020',
    'Published: | DOI 10.1234/issue.2020','Published: 2020 | DOI 10.1234/issue withdrawn',
    'Published by Example Press in 2019\nPublished Online First 2 March 2020',
    'Published: 2020 https://doi.org/10.1234/issue https://doi.org/10.5678/second',
    'Accepted: 2019; Published: 2020; Publication year: 2021','תאריך פרסום:\n\n2020',
    'Published: 2020 | Publication year: unknown','פורסם בשנת 2020\nפורסם ב־31 באפריל 2020']){
    const result=evaluate(invalid,hebrew)
    assert.equal(result.withheld,1,invalid)
    assert.deepEqual(result.text.match(/\*\*\d{4}\*\*/g),['**2026**'])
  }
})

test('publication dates stay bound to the requested work across corrections and cited articles',{skip:!ready},t=>{
  const request=documentRequest('Compare publication years of "'+en+'" and "'+he+'"')
  const receipt=worker(t)(request)
  const run=(title,sections,locale='en')=>{
    const q=documentRequest('Compare publication years of "'+title+'" and "'+he+'"')
    const [a,b]=['t0','t1'].map(id=>receipt.citations.find(c=>c.id===id))
    const citations=[...sections.map(text=>({...a,location:'page 1',text:text.replaceAll('@',title)})),
      {...b,location:'page 1',text:he+'\nפורסם בשנת 2019'}]
    let withheld=0
    const answer=documentAnswer(q,{...receipt,plan:q.plan,citations},locale,()=>withheld++)
    return {answer,withheld,years:answer.match(/\*\*\d{4}\*\*/g)}
  }
  // Vary only the labels and surrounding front matter of the repository
  // headings. A date for the original paper is real but belongs elsewhere.
  for(const [label,pointer,publication] of [
    ['Author correction','Correction to:','published online 30 June 2014'],
    ['Corrigendum','Corrigendum to','Publication date: 2014'],
    ['Retraction notice','Retracted article:','Published 2014-06-30'],
    ['Erratum','The original article was','published on June 30, 2014'],
    ['Publisher correction','Original article:','Published: 2014'],
    ['Rectificatif','Rectificatif à:','Published: 2014'],
    ['תיקון','תיקון למאמר:','פורסם ב־30 ביוני 2014'],
    ['הודעת משיכה','המאמר המקורי:','שנת הפרסום: 2014']
  ]){
    const notice=label+': '+en
    for(const lang of ['en','he']){
      const result=run(notice,['@',pointer+'\n'+en+'\n'+publication+'\n© 2017'],lang)
      assert.deepEqual(result.years,['**2019**'],label)
      assert.equal(result.withheld,1,label)
      assert.match(result.answer,lang==='en'?/different work[^\n]*\[S1\] \[S2\]/:/לפרסום אחר[^\n]*\[S1\] \[S2\]/)
      assert.doesNotMatch(result.answer,/appeared earlier|פורסם קודם/)
      const own=run(notice,['@',pointer+'\n'+en+'\n'+publication,
        lang==='en'?'This notice was published on January 8, 2017':'הודעה זו פורסמה ב־8 בינואר 2017'],lang)
      assert.equal(own.withheld,0)
      assert.deepEqual(own.years,['**2017**','**2019**'])
      assert.match(own.answer,/\*\*2017\*\* \[S1\] \[S3\]/)
      assert.doesNotMatch(own.answer,/\[S2\]/)
    }
  }
  const notice='Correction: '+en
  assert.equal(run(notice,['@\nArticle published online: 2014-05-01']).withheld,1)
  assert.equal(run(notice,['@\nהמאמר פורסם בשנת 2014']).withheld,1)
  assert.equal(run('Correction to: '+en,['@\npublished online 2014']).withheld,1)
  assert.equal(run('הודעת משיכה: '+en,['@\nהתיקון פורסם בשנת 2014']).withheld,1)
  const repeated=run(en,['@','Published: 2017','Published: 2017\n©'])
  assert.match(repeated.answer,/\*\*2017\*\* \[S1\] \[S2\]/)
  assert.doesNotMatch(repeated.answer,/\[S3\]/)
  assert.equal(run(en,['@','Published: 2017','Published: 2016']).withheld,1)
  assert.equal(run(notice,['@\nNotice of republication','Citation: @\nPublished: 2017']).withheld,0)
  for(const sections of [
    ['@','Published online: 2014'],
    ['@','Retraction published: 2014'],
    ['@\nCorrection to: '+en+'\nPublished: 2014'],
    ['@','Citation: '+en+'\nPublished: 2014'],
    ['@','Correction published: 2017\nThis correction was published: 2016'],
    ['@','Publication date of this correction: 2017\nCorrection published: unknown'],
    ['@','Correction published: 2017\nPublication year: 2016'],
    ['@','Correction published: 2017\nPublished online: unknown']
  ])assert.equal(run(notice,sections).withheld,1,sections.join(' | '))
  for(const own of ['Citation: Article details\n@\nPublished: 2017','Correction published: 2017',
    'Date of publication of this correction: 2017','תאריך פרסום התיקון: 2017','התיקון פורסם בשנת 2017']){
    const result=run(notice,['@','Original article:\nPublished online: 2014',own])
    assert.deepEqual(result.years,['**2017**','**2019**'],own)
    assert.equal(result.withheld,0,own)
  }
  for(const title of ['Correction of errors in '+en,'References in '+en,'Error correction and references',
    'תיקון שגיאות ברשימת מקורות','מקורות מידע']){
    const direct=run(title,['@','Published online: 2017','References\nPublished: 2014'])
    assert.deepEqual(direct.years,['**2017**','**2019**'],title)
    assert.equal(run(title,['@\nReferences:\nPublished online: 2014']).withheld,1)
    assert.equal(run(title,['@\nThe original article was\npublished on June 30, 2014']).withheld,1)
  }
})

// Replay an existing two-document comparison with two independently cited
// title pages and labeled publication dates. No source files are reopened.
const saved=process.env.SOULDEX_TEST_DOCUMENT_RECEIPT
test('a title can be verified independently and a trailing DOI cannot supply a year',{skip:!saved},()=>{
  const d=JSON.parse(readFileSync(saved,'utf8'))
  assert.equal(d.coverage.matchedDocuments,2)
  assert.equal(d.coverage.representedDocuments,2)
  const [a,b]=d.plan.terms.slice(1,-1).split('" OR "')
  const request=documentRequest('Compare publication years of "'+a+'" and "'+b+'"')
  const answer=documentAnswer(request,d,'en')
  const claimed=text=>Array.from(text.matchAll(/” · \*\*(\d{4})\*\*/g),m=>m[1])
  const years=claimed(answer)
  assert.equal(years.length,2)
  const refs=answer.split('\n\n').filter(s=>s.startsWith('“')).map(line=>Number(/\[S(\d+)\]/.exec(line)[1])-1)
  const left=d.citations[refs[0]].id
  assert.notEqual(left,d.citations[refs[1]].id)
  const date=/^(Published(?: online)?[: ]+)([^\n]+)$/gimu
  const replaceDate=change=>documentAnswer(request,{...d,citations:d.citations.map(c=>c.id!==left?c:
    {...c,text:c.text.replace(date,(_,label,value)=>label+change(value))})},'en')
  for(const suffix of [', http://dx.doi.org/10.1234/vol.1.2',' https://doi.org/10.56789/item-4']){
    assert.deepEqual(claimed(replaceDate(value=>value+suffix)),years)
  }
  for(const suffix of [', https://doi.org.example/10.1234/part',', https://example.org/10.1234/item',
    ', https://doi.org/10.12/item',', https://doi.org/10.1234/item?value=1',
    ', https://doi.org/10.1234/item then withdrawn',', https://doi.org/10.1234/item\nPublication year: unknown']){
    assert.deepEqual(claimed(replaceDate(value=>value+suffix)),[years[1]])
  }
  assert.deepEqual(claimed(replaceDate(()=> 'unknown, https://doi.org/10.1234/item.'+years[0])),[years[1]])
  const citations=d.citations.filter(c=>c.id===left)
  const partial={...d,citations,limited:true,coverage:{...d.coverage,representedDocuments:1,
    representedSections:new Set(citations.map(c=>c.section)).size}}
  for(const locale of ['en','he']){
    const result=phraseDocuments=>documentAnswer(request,{...partial,phraseDocuments},locale)
    assert.deepEqual(claimed(result(undefined)),[])
    assert.deepEqual(claimed(result([2,1])),[])
    assert.deepEqual(claimed(result([1,1])),[years[0]])
    assert.equal(/same year|Difference in publication years|באותה שנה|הפרש בשנות הפרסום/.test(result([1,1])),false)
  }
  // A clipped token in a second source must not complete the first
  // title's evidence count. Both represented IDs remain distinct.
  const other=d.citations[refs[1]]
  const edge={...other,location:'page 1 · +20',text:a+'\n'}
  const bounded={...d,phraseDocuments:[2,1],citations:[...d.citations,edge]}
  assert.deepEqual(claimed(documentAnswer(request,bounded,'en')),[years[1]])
  const witness={...edge,text:'\nMentioned in passing · '+a+'\n'}
  assert.deepEqual(claimed(documentAnswer(request,{...bounded,citations:[...d.citations,witness]},'en')),years)
  const ambiguous={...edge,text:'\n'+a+'\n'}
  assert.deepEqual(claimed(documentAnswer(request,{...bounded,citations:[...d.citations,ambiguous]},'en')),[years[1]])
})

// Optional private manifest of two authorized local PDFs, each containing
// a title, an explicit publication date and a path to its original file.
const pairs=process.env.SOULDEX_TEST_DOCUMENT_PAIRS
test('published years require unique title-page and date witnesses',{skip:!ready||!pairs},t=>{
  const sources=JSON.parse(readFileSync(pairs,'utf8'))
  assert.equal(sources.length,2)
  const [first,second]=sources
  const request=documentRequest('Compare publication years of "'+first.title+'" and "'+second.title+'"')
  const result=worker(t,sources.map(s=>s.path))(request)
  const answer=documentAnswer(request,result,'en')
  assert.equal(answer.match(/\*\*\d{4}\*\*/g)?.length,2)
  assert.equal(answer.includes('**'+first.year+'**'),true)
  assert.equal(answer.includes('**'+second.year+'**'),true)
  assert.equal(answer.includes(first.year===second.year?'same year':'Difference in publication years'),true)
  assert.equal(documentAnswer(request,result,'he').includes(first.year===second.year?'באותה שנה':'הפרש בשנות הפרסום'),true)
  // Keep the real date witnesses and vary only a secondary snippet. A
  // line-wrapped sentence can begin with a verb that resembles a field.
  const snippet=result.citations.find(c=>c.id==='t1'&&c.location.includes(' · +'))??result.citations[0]
  function extra(line){
    const text='in the report\n'+line+'\n'
    return documentAnswer(request,{...result,citations:[...result.citations,{...snippet,text}]},'en')
  }
  assert.equal(extra('published in two languages.')===answer,true)
  for(const ambiguous of ['Published online: unknown','published online: date not available',
    'Publication year: unknown','פורסם: לא ידוע','Published: '+second.year+'-02-31']){
    const response=extra(ambiguous)
    assert.equal(response.includes('No unambiguous publication year'),true)
    assert.equal(response.match(/\*\*\d{4}\*\*/g)?.length,1)
  }
  const missing={...result,citations:result.citations.map(c=>c.id!=='t1'?c:
    {...c,text:c.text.split('\n').filter(s=>!/^\s*(?:first )?published\b/i.test(s)).join('\n')})}
  const withheld=documentAnswer(request,missing,'en')
  assert.equal(withheld.includes('No unambiguous publication year'),true)
  assert.equal(withheld.match(/\*\*\d{4}\*\*/g)?.length,1)
  assert.equal(documentAnswer(request,missing,'he').includes('שנת פרסום חד־משמעית'),true)
  const one={...result,citations:result.citations.filter(c=>c.id==='t0'),
    coverage:{...result.coverage,representedDocuments:1}}
  assert.equal(/same year|Difference in publication years/.test(documentAnswer(request,one,'en')),false)
})

test('publication order and year gaps keep the same two-title search in both languages',()=>{
  const a='"'+en+'"',b='״'+he+'״'
  const original=documentRequest('Compare publication years of '+a+' and '+b)
  assert.equal(original.chronology,undefined)
  for(const [operation,questions] of Object.entries({
    earlier:[
      'Which article was published first, '+a+' or '+b+'?',
      'Which was published earlier, '+a+' or '+b+', and by how many years?',
      'Which of these papers was published earlier, '+a+' or '+b+'?',
      'What was published first, '+a+' or '+b+'?',
      'Which was published first and by how many years: '+a+' or '+b+'?',
      'Compare the publication dates of '+a+' and '+b,
      'איזה מאמר פורסם קודם, '+a+' או '+b+'?',
      'מה פורסם מוקדם יותר, '+a+' או '+b+', ובכמה שנים?',
      'בין '+a+' ל־'+b+', איזה מאמר פורסם ראשון?',
      'השווה את תאריכי הפרסום של '+a+' ושל '+b
    ],
    later:[
      'Which publication date is later, '+a+' or '+b+'?',
      'Which article has the latest publication date, '+a+' or '+b+'?',
      'Which of '+a+' and '+b+' was published most recently?',
      'Between '+a+' and '+b+', which paper was published latest?',
      'מי פורסם אחרון, '+a+' או '+b+'?',
      'מה מבין '+a+' ו־'+b+' פורסם מאוחר יותר?'
    ],
    gap:[
      'How many years apart were '+a+' and '+b+' published?',
      'What is the difference in publication years between '+a+' and '+b+'?',
      'כמה שנים מפרידות בין שנות הפרסום של '+a+' ושל '+b+'?',
      'מה הפרש השנים בין תאריכי הפרסום של '+a+' ושל '+b+'?'
    ],
    before:[
      'Was '+a+' published before '+b+'?',
      'Was '+a+' published earlier than '+b+'?',
      'האם '+a+' פורסם לפני '+b+'?',
      'האם '+a+' פורסם מוקדם יותר מ־'+b+'?'
    ],
    after:[
      'Was '+a+' published after '+b+'?',
      'Was '+a+' published later than '+b+'?',
      'האם '+a+' פורסם אחרי '+b+'?',
      a+' פורסם מאוחר יותר מ-'+b+'?'
    ]
  }))for(const q of questions){
    const request=documentRequest(q)
    assert.equal(request?.chronology,operation,q)
    assert.deepEqual(request.plan,original.plan)
    assert.deepEqual(request.phrases,[en,he])
  }
  const online=documentRequest('Which was published online first, '+a+' or '+b+'?')
  assert.equal(online.edition,'online')
  assert.equal(online.chronology,'earlier')
  assert.deepEqual(online.plan,original.plan)
  for(const q of [
    'Which was posted first, '+a+' or '+b+'?',
    'Which was published online first, '+a+' or '+b+' in print?',
    'Which was published later, '+a+' or '+b+', and why?',
    'Which was published first, '+a+' or '+b+' before 2024?',
    'Was '+a+' published before '+b+' in print?',
    'Was '+a+' posted after '+b+'?',
    'האם '+a+' פורסם לפני '+b+' לפי תאריך הקבלה?',
    'How many full years apart were '+a+' and '+b+' published?',
    'מי פורסם אחרון, '+a+' או '+b+' לפי שנת הקבלה?',
    'מה פורסם קודם, '+a+' או '+b+', ובכמה ימים?',
    'מה פורסם קודם, '+a+' או '+a+'?'
  ])assert.equal(documentRequest(q),undefined,q)
})

test('compare only the precision and scope supported by both title pages',{skip:!ready},t=>{
  const earlier=documentRequest('Which was published earlier, "'+en+'" or "'+he+'", and by how many years?')
  const later=documentRequest('איזה מאמר פורסם מאוחר יותר, "'+en+'" או "'+he+'" ובכמה שנים?')
  const gap=documentRequest('How many years apart were "'+en+'" and "'+he+'" published?')
  const before=documentRequest('Was "'+en+'" published before "'+he+'"?')
  const after=documentRequest('האם "'+en+'" פורסם אחרי "'+he+'"?')
  const original=documentRequest('Compare publication years of "'+en+'" and "'+he+'"')
  const receipt=worker(t)(earlier)
  const run=(first,second,request=earlier,extra={})=>{
    let withheld=0
    const citations=receipt.citations.map(c=>({...c,location:'page 1',text:c.id==='t0'?en+'\n'+first:he+'\n'+second}))
    const text=documentAnswer(request,{...receipt,citations,...extra},[later,after].includes(request)?'he':'en',()=>withheld++)
    return {text,withheld}
  }
  const a='Published online: 31/12/2020',b='פורסם לראשונה ב־1 בינואר 2021'
  const days=documentRequest('How many days apart were "'+en+'" and "'+he+'" published?')
  assert.equal(days.chronology,'days')
  assert.equal(documentRequest('כמה ימים עברו בין פרסום "'+en+'" לבין "'+he+'"?').chronology,'days')
  assert.match(run(a,b,days).text,/^Days between publication dates · \*\*1\*\*/)
  assert.match(run('Published: 2020-03-01','Published: 2020-02-28',days).text,/dates · \*\*2\*\*/)
  assert.equal(run('Published: December 2020',b,days).withheld,1)
  assert.equal(run('Published: 01/02/2020',b,days).withheld,1)
  const first=run(a,b)
  assert.equal(first.withheld,0)
  assert.equal(first.text.startsWith('Published earlier · “'+en+'”. Difference in publication years · **1**'),true)
  assert.match(first.text,/\*\*2020-12-31\*\* \[S\d+\]/u)
  assert.match(first.text,/\*\*2021-01-01\*\* \[S\d+\]/u)
  assert.equal(run(a,b,later).text.startsWith('פורסם מאוחר יותר · “'+he+'”. הפרש בשנות הפרסום · **1**'),true)
  assert.equal(run(b,a,earlier).text.startsWith('Published earlier · “'+he+'”'),true)
  assert.equal(run(b,a,later).text.startsWith('פורסם מאוחר יותר · “'+en+'”'),true)
  const day='Published: 2020-12-30'
  assert.match(run(a,b,before).text,/^Yes\. Published earlier/)
  assert.match(run(a,day,before).text,/^No\. Published earlier/)
  assert.match(run(a,b,after).text,/^לא\. פורסם מאוחר יותר/)
  assert.match(run(a,day,after).text,/^כן\. פורסם מאוחר יותר/)
  assert.match(run(a,a,before).text,/^No\. Both were published on the same date/)
  assert.match(run(a,a,after).text,/^לא\. שני המסמכים פורסמו באותו תאריך/)
  assert.equal(run(a,day).text.startsWith('Published earlier · “'+he+'”. Difference in publication years · **0**'),true)
  assert.equal(run('Published: November 2020',day).text.startsWith('Published earlier · “'+en+'”'),true)
  assert.match(run(a,'Published: December 31, 2020').text,/same date\. Difference in publication years · \*\*0\*\*/)
  assert.match(run(a,'Published: 12/31/2020',later).text,/באותו תאריך/)
  assert.match(run('Publication year: 2020\n'+a,day).text,/2020-12-31/u)
  for(const first of ['Publication year: 2020','Published: December 2020','Published: 02/03/2020']){
    const ambiguous=run(first,day)
    assert.equal(ambiguous.withheld,1)
    assert.match(ambiguous.text,/more precise dates/)
    assert.doesNotMatch(ambiguous.text,/same date|Published earlier|Difference/)
    assert.doesNotMatch(run(first,day,before).text,/^(?:Yes|No)\./u)
    assert.doesNotMatch(run(day,first,after).text,/^(?:כן|לא)\./u)
    const years=run(first,day,gap)
    assert.equal(years.withheld,0)
    assert.match(years.text,/^Difference in publication years · \*\*0\*\*/)
  }
  assert.match(run('Published: 02/03/2020\nPublished: March 2, 2020',day).text,/2020-03-02/u)
  assert.match(run('Published: 02/03/2020\nPublished: February 3, 2020',day).text,/2020-02-03/u)
  assert.match(run('Published: February 2020\nPublished: February 29, 2020',day).text,/2020-02-29/u)
  for(const suffix of [
    'Details are available in the\npublished report.',
    'The results have been\npublished elsewhere (3, 4), and the details follow.'
  ])assert.equal(run(a+'\n'+suffix,b).withheld,0)
  for(const field of [a+'\n'+day,a+'\nPublished: 02/03/2020','Accepted: 2020',
    a+'\nAdvance online publication: 2020-12-30',a+'\nPublished: January 2020',
    'Published: 02/03/2020\nPublished: 02/04/2020',
    'Published: February 2020\nPublished: 03/04/2020',
    'Published: February 2020\nPublication year: 2020\nPublished: December 2020',
    'Advance access: 2020-12-31','Available online 2020','Advanced publication planned for 2020',
    'Revised: 31 February\n2020 | Published: 31 December 2020',
    'Published: 31 December\n2020 | Published: 31 December 2020',
    'Revised: 31 December\n\n2020 | Published: 31 December 2020',
    '2020 | Published: 31 December 2020',
    a+'\nThe reports have been\npublished online in 2019.',
    a+'\nThe reports have been\npublished elsewhere (2018, 2019), and the details follow.',
    a+'\nThe reports have been\npublished first on an unknown date.',
    a+'\nThe articles were\npublished between 2018 and 2019, across the collection.',
    'Published: 2020-02-31','Posted date: 2020','References\n'+a]){
    const result=run(field,b)
    assert.equal(result.withheld,1)
    assert.doesNotMatch(result.text,/Published earlier|Difference|same date/)
  }
  assert.match(run(a+'\n'+day,b,original).text,/^The first appeared earlier\. Difference in publication years · \*\*1\*\*/)
  for(const request of [earlier,later,gap,before,after]){
    const partial=run(a,b,request,{complete:false})
    assert.equal(partial.withheld,1)
    assert.doesNotMatch(partial.text,/^(?:Yes|No|כן|לא)\./u)
    assert.doesNotMatch(partial.text,/Published earlier|Difference|מאוחר יותר|הפרש/)
    const missing=run(a,'',request)
    assert.equal(missing.withheld,1)
    assert.doesNotMatch(missing.text,/^(?:Yes|No|כן|לא)\./u)
    assert.doesNotMatch(missing.text,/Published earlier|Difference|מאוחר יותר|הפרש/)
  }
})

function publicationCases(t){
  const request=documentRequest('Which was published first, "'+en+'" or "'+he+'"?')
  const receipt=worker(t)(request)
  const [left,right]=['t0','t1'].map(id=>receipt.citations.find(c=>c.id===id))
  const run=(sections,title=en,locale='en')=>{
    const q=documentRequest('Which was published first, "'+title+'" or "'+he+'"?')
    const citations=sections.map(value=>({...left,location:'page 1',...(typeof value==='string'?{text:value}:value)}))
    citations.push({...right,location:'page 1',text:he+'\nפורסם 8 ביוני 2022'})
    let withheld=0
    const text=documentAnswer(q,{...receipt,plan:q.plan,citations},locale,()=>withheld++)
    return {text,withheld}
  }
  const doi='https://doi.org/10.1234/work.2018'
  const history='Received 10 July 2019\nAccepted 15 January 2020\nPublished 8 February 2020'
  const citation=title=>'Citation\nA. Researcher (2020) '+title+'.\nJournal 5:8.\nDOI: 10.1234/work.2018'
  const imprint='Local Journal | (2020) 5:36 | '+doi
  return {request,receipt,left,right,run,doi,history,citation,imprint}
}

test('publication evidence binds editorial histories, release dates and journal imprints to the work',{skip:!ready},t=>{
  const {run,doi,history,citation,imprint}=publicationCases(t)
  for(const title of [en,'Correction: '+en]){
    const block=history+'\n'+citation(title)
    const result=run([block],title)
    assert.equal(result.withheld,0)
    assert.match(result.text,/\*\*2020-02-08\*\* \[S1\]/)
    assert.equal(run([citation(title)+'\n'+history],title).withheld,0)
    assert.equal(run([block.replace('DOI: 10.','https://doi.org/\n10.')],title).withheld,0)
    for(const invalid of [block.replace('2020)','2019)'),block.replace('Accepted','Revised'),
      block.replace('15 January','15 March'),block.replace('Citation','References'),
      block.replace('Citation\n',''),block.replace(title,title+' in another work'),
      block.split('\nDOI:')[0],'Original article:\n'+block,'References\n'+block])
      assert.equal(run([invalid],title).withheld,1)
  }
  const corrected='Correction to '+en
  const front='Published online 8 February 2020 Local Journal, 2020, Vol. 2, No. 1 1\n'+doi+'\n'+corrected+
    '\nLocal Journal, 2018, https://doi.org/10.1234/previous'
  assert.equal(run([front],corrected).withheld,0)
  for(const invalid of [front.replace('/previous','/work.2018'),front.replace('2020, Vol.','2019, Vol.'),
    front.split('\nLocal Journal')[0]])assert.equal(run([invalid],corrected).withheld,1)
  const release='Available online 8 February 2020'
  const accepted='Accepted 15 January 2020'
  const masthead='Local Journal 12 (2021) e20005\n'+release+'\n1234-5679/© 2021'
  const editorial='Received 10 July 2019\n'+accepted+'\n'+release
  for(const proof of [masthead,editorial,editorial.replaceAll('\n',' | '),editorial.replaceAll('\n',' \u0002 '),
    editorial.replace('Received ','Received in revised form\n')]){
    const result=run([en,proof])
    assert.equal(result.withheld,0)
    assert.match(result.text,/\*\*2020-02-08\*\* \[S1\] \[S2\]/)
    assert.equal(result.text.includes('Online release date · “'+en+'” [S2]'),true)
    assert.match(run([en,proof],en,'he').text,/תאריך פרסום מקוון/)
  }
  for(const invalid of [release,accepted+'\n'+release,'Data availability\n'+release,
    editorial.replace('10 July 2019','unknown'),editorial.replace('10 July 2019','10 March 2020'),
    editorial.replace('15 January','15 April'),editorial.replace('8 February','31 February'),
    editorial.replace('online','online data'),masthead.replace('5679','5671'),masthead.split('\n').slice(1).join('\n')])
    assert.equal(run([en,invalid]).withheld,1)
  assert.equal(run([en,editorial,editorial.replace('8 February','9 February')]).withheld,1)
  assert.equal(run([en,editorial,'Published online: unknown']).withheld,1)
  const dominant=run([en,editorial,'Published online: 9 March 2020'])
  assert.match(dominant.text,/2020-03-09/)
  assert.doesNotMatch(dominant.text,/Online release date/)
  const year=run([en,imprint])
  assert.equal(year.withheld,0)
  assert.match(year.text,/\*\*2020\*\* \[S1\] \[S2\]/)
  assert.match(year.text,/Bibliographic year only/)
  assert.match(run([en,imprint],en,'he').text,/שנה ביבליוגרפית בלבד/)
  const copyright='Published by Example Press. © The Author(s) 2019.'
  assert.equal(run([en,copyright]).withheld,1)
  assert.equal(run([en,copyright,history]).withheld,0)
  assert.equal(run([en,copyright.replace('Press.','Press in 2017.'),history]).withheld,1)
  for(const invalid of ['© 2020\n'+doi,'Local Journal (2020) 5\n'+doi,
    'References\n'+imprint,'Original article:\n'+imprint,imprint.replace(':36',':36-40'),
    imprint.replace(doi,'https://example.org/2020'),imprint.replace(doi,'')])
    assert.equal(run([en,invalid]).withheld,1)
  assert.equal(run([en,imprint,imprint.replace('(2020)','(2019)')]).withheld,1)
  assert.equal(run([en,{text:imprint,incompleteMetadata:true}]).withheld,1)
})

test('scanned issue numbers require consistent scales and adjacent pagination',{skip:!ready},t=>{
  const {run}=publicationCases(t)
  const readings=(text,x)=>[216,288].map(dpi=>({text,dpi,confidence:98,box:[x,500,x+22,510]}))
  const issueHeader={year:readings('2020',32),folio:readings('103',300),adjacent:readings('102',40),peer:1}
  const issue={text:'2020 … 103',issueHeader,location:'page 2',section:2,passage:3}
  for(const locale of ['en','he']){
    const valid=run([en,issue],en,locale)
    assert.equal(valid.withheld,0)
    assert.match(valid.text,/Printed issue year|שנת הגיליון המודפס/)
    assert.doesNotMatch(valid.text,/2020-/)
  }
  for(const mutate of [
    h=>h.year[0].text='2019',h=>h.year[1].dpi=216,h=>h.peer=2,h=>h.peer=3,
    h=>h.adjacent=readings('100',40),h=>h.year[0].box[0]=100,h=>h.folio[0].confidence=53,
    h=>h.year=readings('2020',350),h=>h.adjacent.pop()
  ]){
    const altered=structuredClone(issue)
    mutate(altered.issueHeader)
    assert.throws(()=>run([en,altered]),/data_verification/)
  }
  assert.throws(()=>run([en,issue,issue]),/data_verification/)
  assert.throws(()=>run([en,{...issue,text:'2019 … 103'}]),/data_verification/)
  assert.equal(run([en,'Published: unclear',issue]).withheld,1)
})

test('a damaged heading requires both title fields, intact numbers and same-page evidence',{skip:!ready},t=>{
  const {run}=publicationCases(t)
  const title=en+' and typography 42'
  const pdfTitle={info:title,xmp:title}
  const proof={text:title.replace('Working','WW orking'),section:1,passage:1,
    headingMatch:'metadata',pdfTitle}
  const check=text=>run([{...proof,text},'Published 1 March 2021'],title)
  assert.equal(check(title+'. — Notes').withheld,0)
  assert.equal(check(title.replace('Working','IIorking')).withheld,0)
  assert.equal(check(title.replace('42','43')).withheld,1)
  assert.equal(check(title+' study. — Notes').withheld,1)
  assert.equal(check(proof.text).withheld,1)
  assert.equal(check(title.replace('Working','Walking')).withheld,1)
  for(const altered of [{pdfTitle:undefined},{pdfTitle:{info:title,xmp:title+' extra'}},
    {location:'page 2'},{passage:2},{section:2},{ocr:true}]){
    assert.throws(()=>run([{...proof,...altered},'Published 1 March 2021'],title),/data_verification/)
  }
})

test('calendar bounds handle leap days and incomplete dates without fabricating an exact gap',{skip:!ready},t=>{
  const {request,receipt,left,right}=publicationCases(t)
  const query=documentRequest('How many days apart could "'+en+'" and "'+he+'" have been published?')
  assert.deepEqual(publicationFollowup('What is the possible range in days?',request),query)
  assert.deepEqual(publicationFollowup('מה טווח הימים האפשרי?',request),query)
  function compare(a,b,locale='en',q=query){
    const citations=[{...left,location:'page 1',text:en+'\nPublished: '+a},
      {...right,location:'page 1',text:he+'\nPublished: '+b}]
    let withheld=0
    const text=documentAnswer(q,{...receipt,plan:q.plan,citations},locale,()=>withheld++)
    return {text,withheld}
  }
  for(const [a,b,want] of [['2024','2024','0–365'],['1900','1900','0–364'],
    ['2024-03-01','February 2024','1–29'],['2024','2025-01-01','1–366'],['2024-02-28','2024-03-01','2']]){
    for(const locale of ['en','he'])for(const pair of [[a,b],[b,a]]){
      const result=compare(...pair,locale)
      assert.equal(result.withheld,0)
      assert.ok(result.text.includes('**'+want+'**'))
    }
  }
  assert.equal(compare('2024','unknown').withheld,1)
  assert.equal(compare('2024','2024-03-01','en',publicationFollowup('How many days apart?',request)).withheld,1)
})

test('supplemental references require corroboration and preserve year-level precision',{skip:!ready},t=>{
  const {run,doi,history}=publicationCases(t)
  const record={bibliography:'imprint',text:'Reference information: Local Journal 2020;5:e36. '+doi}
  const referenceYear=run([en,record])
  assert.match(referenceYear.text,/\*\*2020\*\* \[S1\] \[S2\]/)
  assert.match(referenceYear.text,/Bibliographic year only/)
  assert.equal(run([en,{...record,text:record.text.replace('2020','2022')}]).withheld,1)
  assert.equal(run([en,record,{...record,text:record.text.replace('2020','2021')}]).withheld,1)
  assert.equal(run([en,{...record,text:'Published: 2020'}]).withheld,1)
  assert.equal(run([{...record,text:en},history]).withheld,1)
  const identifier={bibliography:'identifier',text:doi}
  const self={bibliography:'citation',text:'How to cite this article: A. Author (2020) '+en+'. Local Journal. '+doi}
  assert.equal(run([en,self,identifier]).withheld,0)
  assert.equal(run([en,self]).withheld,1)
  assert.equal(run([en,self,{bibliography:'issue',text:'Volume 5, Number 1, January 2020 12'}]).withheld,1)
  assert.equal(run([en,self,{...identifier,text:doi+'.other'}]).withheld,1)
  assert.equal(run([en,{...self,text:self.text.replace(en,en+' and more')},identifier]).withheld,1)
  const issue={bibliography:'imprint',text:'Local Journal 2020;5:12–16'}
  const accepted={bibliography:'history',text:'Accepted: 17 March 2020'}
  assert.equal(run([en,issue,identifier,accepted]).withheld,0)
  for(const locale of ['en','he']){
    const mismatch=run([en,issue,identifier,{...accepted,text:'Accepted: 20 December 2019'}],en,locale)
    assert.equal(mismatch.withheld,1)
    assert.match(mismatch.text,/first online publication date|תאריך הפרסום הראשון/)
    assert.doesNotMatch(mismatch.text,/\*\*20(?:19|20)\*\*/)
  }
  assert.equal(run([en,record,{...accepted,text:'Accepted: 31 February 2020'}]).withheld,1)
})

test('ambiguous numerical dates retain year precision in either language',{skip:!ready},t=>{
  const {run}=publicationCases(t)
  // A reader's locale cannot decide ambiguous month/day order. Both
  // interpretations of the last date follow the complete review period.
  const review='Review began 01/24/2022\nReview ended 02/04/2022\nPublished 05/10/2022'
  for(const locale of ['en','he']){
    const result=run([en,review],en,locale)
    assert.equal(result.withheld,1)
    assert.match(result.text,/\*\*2022\*\* \[S1\] \[S2\]/)
    assert.doesNotMatch(result.text,/2022-(?:05|10)-/)
  }
})

test('notice dates must belong to the correction and competing headings require independent identities',{skip:!ready},t=>{
  const {request,receipt,left,right,run,doi,history,citation,imprint}=publicationCases(t)
  const notice='Author Correction: '+en
  const reference='Correction to: Local Journal https://doi.org/10.1234/old published online 1 January 2018'
  const source='Local Journal, 2020, work.2018\n'+doi
  for(const own of [imprint,source]){
    const result=run([notice,reference,own],notice)
    assert.equal(result.withheld,0)
    assert.match(result.text,/\*\*2020\*\* \[S1\] \[S3\]/)
    assert.match(result.text,/Bibliographic year only/)
    assert.doesNotMatch(result.text,/\*\*2018/)
    assert.equal(run([notice,reference.replace('/old','/work.2018'),own],notice).withheld,1)
    assert.equal(run([notice,own],notice).withheld,1)
    assert.equal(run([notice,reference,'Original article:\n'+own],notice).withheld,1)
    assert.equal(run([notice,reference,own,own.replace('2020','2021')],notice).withheld,1)
    assert.equal(run([notice,reference,own,'This correction was published: unknown'],notice).withheld,1)
  }
  assert.equal(run([notice,reference,source.replace('2020, work.2018','2020, mismatched')],notice).withheld,1)
  assert.equal(run([notice,reference,'References\n'+source],notice).withheld,1)
  // A page-two heading in a different article cannot defeat an exact
  // front-page self-citation. Without both identities the tie is unresolved.
  const candidate=(primary,other,page)=>{
    const citations=[{...left,location:'page 1',text:en+'\n'+primary},
      {...right,location:'page 1',text:he+'\nPublished: 2022'},
      {...left,id:'third',name:'other',location:page,text:en},
      {...left,id:'third',name:'other',location:'page 1',text:other}]
    const coverage={...receipt.coverage,documents:3,matchedDocuments:3,representedDocuments:3,matchedPassages:4,passages:4}
    let withheld=0
    const reply=documentAnswer(request,{...receipt,citations,coverage,matched:'4',total:'4',
      phraseDocuments:[2,1]},'en',()=>withheld++)
    return {reply,withheld}
  }
  const primary=history+'\n'+citation(en),other=history+'\n'+citation('Another article on a separate topic')
  const match=candidate(primary,other,'page 2')
  assert.equal(match.withheld,0)
  assert.match(match.reply,/\*\*2020-02-08\*\* \[S1\]/)
  assert.equal(candidate(primary,other,'page 1').withheld,1)
  assert.equal(candidate(primary,primary,'page 2').withheld,1)
  assert.equal(candidate(primary,history,'page 2').withheld,1)
  assert.equal(candidate(history,other,'page 2').withheld,1)
})

test('image, alternative decoding and late-page evidence require independent support',{skip:!ready},t=>{
  const {run,doi,history,imprint}=publicationCases(t)
  const label='Published online: 8 February 2020'
  const stamp={label,box:[10,20,160,30],readings:[216,360].map(dpi=>({text:label,confidence:99,dpi}))}
  const image={stamp,location:'page 6',section:6,passage:12,
    text:'Received: 10 July 2019 / Accepted: 15 January 2020\n'+label}
  const verified=run([en,imprint,image])
  assert.equal(verified.withheld,0)
  assert.match(verified.text,/\*\*2020-02-08\*\* \[S1\] \[S3\] \[S2\]/)
  assert.match(verified.text,/Online release date \(image\)/)
  assert.equal(run([en,image]).withheld,1)
  assert.equal(run([en,imprint.replace('2020','2021'),image]).withheld,1)
  assert.equal(run([en,'Published: 9 February 2020',imprint,image]).withheld,1)
  const footer='Local Journal | (2020) 5:36 1'
  assert.equal(run(['Article '+doi+'\n'+en,footer,image]).withheld,0)
  assert.equal(run(['Article '+doi+'\n'+en,footer]).withheld,1)
  assert.equal(run([en,footer,image]).withheld,1)
  const anchor='Accepted: 15 January 2020\n© The Author(s) 2020\nAbstract'
  const foot={location:'page 1',section:1,passage:1,stamp:{...stamp,footer:true},text:anchor+'\n'+label}
  const page=doi+'\n'+en+'\n'+anchor
  const release=run([page,foot])
  assert.equal(release.withheld,0)
  assert.match(release.text,/2020-02-08\*\* \[S1\] \[S2\]/)
  assert.match(release.text,/Online release date \(image\)/)
  assert.match(run([page,foot],en,'he').text,/תאריך פרסום מקוון \(תמונה\)/)
  assert.equal(run([en,foot]).withheld,1)
  assert.equal(run([page.replace(doi,''),foot]).withheld,1)
  assert.equal(run([page.replace('15 January','16 January'),foot]).withheld,1)
  assert.equal(run([en,doi+'\n'+anchor,foot]).withheld,1)
  assert.equal(run([page.replace(en,'Correction: '+en),foot],'Correction: '+en).withheld,1)
  assert.throws(()=>run([page,{...foot,location:'page 2'}]),/data_verification/)
  assert.throws(()=>run([page,{...foot,text:foot.text.replace('15 January','15 March')}]),/data_verification/)
  assert.throws(()=>run([en,imprint,{...image,stamp:{...stamp,readings:stamp.readings.slice(1)}}]),/data_verification/)
  const title=en+' in the office environment'
  for(const [headingMatch,text] of [['spacing',title.replace('office','of fice')],['decoder',title.replace('office','oﬃce')]]){
    const evidence={headingMatch,text}
    assert.equal(run([evidence,history],title).withheld,0)
    assert.equal(run([{...evidence,text:text+' extra'},history],title).withheld,1)
    assert.equal(run([{...evidence,location:'page 1 · +9'},history],title).withheld,1)
    assert.equal(run([{...evidence,text:text+'\nPublished: 2020'}],title).withheld,1)
  }
  assert.equal(run([{headingMatch:'decoder',text:title},history],title).withheld,1)
  assert.equal(run([{headingMatch:'spacing',text:title+' 20 21'},history],title+' 2021').withheld,1)
  const late={editorial:'history',location:'page 6',text:'Received: March 3, 2019\nAccepted: January 15, 2020\nPublished: February 8, 2020'}
  assert.match(run([en,late]).text,/2020-02-08\*\* \[S1\] \[S2\]/)
  assert.equal(run([en,{...late,location:'page 1'}]).withheld,1)
  assert.equal(run([en,late,imprint.replace('2020','2021')]).withheld,1)
  assert.equal(run(['Correction: '+en,late],'Correction: '+en).withheld,1)
  assert.equal(run([en,{...late,text:late.text.replace('January','April')}]).withheld,1)
  const back={editorial:'citation',location:'page 6 · +10',
    text:'; accepted 28.02.20; published 01.03.20\nPlease cite as:\nAuthors\n'+en+
      '\nJournal 2020;3:e334\nURL: https://example.org/work\ndoi: 10.1234/work'}
  const original={editorial:'original',location:'page 7 · +20',
    text:'Originally published in Journal (https://example.org), 01.03.2020.'}
  assert.match(run([en,back,original]).text,/2020-03-01\*\* \[S1\] \[S2\] \[S3\]/)
  for(const bad of [original.text.replace('01.','02.'),original.text.replace('.org','.net'),
    original.text.replace('2020','1920')])
    assert.equal(run([en,back,{...original,text:bad}]).withheld,1)
  assert.equal(run([en,back,{...original,location:back.location}]).withheld,1)
  assert.equal(run([en,back]).withheld,1)
  assert.equal(run([en,doi,back,original]).withheld,1)
  assert.equal(run([en,{...back,text:back.text.replace(en,en+' part two')},original]).withheld,1)
  for(const bad of [{...stamp,box:[10,20,20,10]},
    {...stamp,readings:[stamp.readings[0],{...stamp.readings[1],confidence:51}]},
    {...stamp,readings:[stamp.readings[0],{...stamp.readings[1],text:label.replace('8','9')}]}]){
    assert.throws(()=>run([en,imprint,{...image,stamp:bad}]),/data_verification/)
  }
})
