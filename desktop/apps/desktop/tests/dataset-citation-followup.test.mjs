import assert from 'node:assert/strict'
import {test} from 'node:test'
import {spawn,execFileSync} from 'node:child_process'
import {createHash,randomBytes} from 'node:crypto'
import {appendFileSync,existsSync,mkdtempSync,mkdirSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'
import {chromium} from 'playwright'
import {build} from 'vite'

const root=fileURLToPath(new URL('../../../',import.meta.url)),native=process.env.SOULDEX_DATA_TEST_BINARY
const uid=()=>randomBytes(16).toString('hex'),sha=b=>createHash('sha256').update(b).digest('hex')
const literalHTML='Harbor depot verified **literal** <tags> [S99].\nThe line below is inert: `calc(1)`. מחסן הנמל'
const expected={
  'a-report.txt':'Harbor depot processed 120 orders in April. Literal [S99] remains part of this report.',
  'b-report.pdf':'Harbor depot processed 130 orders in April.',
  'c-note.docx':'Harbor depot reported a correction. מחסן הנמל',
  'd-raster.pdf':'בדיקת מלאי',
}
const officeMailExpected=[
  {name:'f-raven-slides.pptx',location:'slide 4',text:'Raven dispatch approved **literal** [S77].\nPending review / מחסן נחל'},
  {name:'g-raven-related.eml',location:'body line 2',text:'Raven dispatch selected HTML body / גוף מקור.'},
  {name:'g-raven-related.eml',location:'header Subject',text:'Raven dispatch נושא שמור'},
  {name:'h-raven-alternative.eml',location:'body line 3',text:'> Raven dispatch forwarded literal [S88] / ציטוט שהועבר.'},
]
const officeMailNames=[...new Set(officeMailExpected.map(p=>p.name)),'i-raven-ambiguous.eml']
const officeMailQuery='Find passages about "Raven dispatch".'
const workbookFormula='=HYPERLINK("https://example.invalid","Raven dispatch")\t[S99] _x0041_ _x005F_x0041_ _x000A_ **literal**'
const workbookPDF='Raven dispatch page source approved 17 units.'
const workbookExpected=[officeMailExpected[0],officeMailExpected[1],
  {name:'j-raven-literal.txt',location:'line 1',text:workbookFormula},
  {name:'k-raven-page.pdf',location:'page 1',text:workbookPDF}]
const englishExcel='Export these verified quotations to Excel'
const hebrewExcel='ייצא את הציטוטים המאומתים לאקסל'
function independentProvenance(source,locale){
  const he=locale==='he'
  if(source.name.endsWith('.pptx'))return he?
    'טקסט שחולץ מהשקופית. שקופיות וצורות המסומנות כמוסתרות והערות דובר הושמטו.':
    'Text extracted from slide content. Slides and shapes marked hidden and speaker notes are omitted.'
  if(source.name.endsWith('.eml'))return source.location.startsWith('header ')?(he?
    'כותרת כפי שנשמרה בהודעה. ערכי הכותרת אינם מאומתים.':'Stored email header. Header values are unverified.'):(he?
    'טקסט מההודעה לאחר פענוח. הוא עשוי לכלול ציטוטים או העברות. זהות הכותבים אינה מאומתת.':
    'Decoded email text. Quoted or forwarded text may be present. Authorship is unverified.')
}
function workbookRows(receipt,locale){
  const he=locale==='he'
  const headers=he?['מקור קודם','מקור נוכחי','קובץ מקור','מיקום מקורי','ציטוט מדויק','הערת מקור']:
    ['Previous source','Current source','Source file','Original location','Exact quotation','Provenance']
  return [headers,...receipt.quotes.map(({previous,source},i)=>[
    'S'+previous,'S'+(i+1),source.name,source.location,source.text,
    [independentProvenance(source,locale),source.ocr?(he?'קטע שזוהה באמצעות OCR. יש לבדוק את עמוד המקור.':
      'OCR-recognized excerpt. Check the original page.'):undefined].filter(Boolean).join('\n')||
      (he?'טקסט שחולץ מהמקור שנבחר.':'Text extracted from the selected source.'),
  ])]
}
function makePDF(text){
  const stream=`BT /F1 14 Tf 50 720 Td (${text}) Tj ET\n`
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`]
  let pdf='%PDF-1.4\n',offsets=[0]
  for(const [i,value] of objects.entries()){offsets.push(Buffer.byteLength(pdf));pdf+=`${i+1} 0 obj\n${value}\nendobj\n`}
  const xref=Buffer.byteLength(pdf)
  pdf+='xref\n0 6\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+
    `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return pdf
}
function generate(corpus,literal=false){
  if(literal)writeFileSync(join(corpus,'e-literal.html'),'<html><body><p>'+literalHTML.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')+'</p><p hidden>Harbor depot fabricated hidden total 9999.</p></body></html>',{mode:0o600})
  writeFileSync(join(corpus,'a-report.txt'),expected['a-report.txt']+'\n', {mode:0o600})
  writeFileSync(join(corpus,'b-report.pdf'),makePDF(expected['b-report.pdf']),{mode:0o600})
  writeFileSync(join(corpus,'z-unrelated.md'),'Mountain depot processed 9000 unrelated orders.\n',{mode:0o600})
  execFileSync('/opt/homebrew/bin/python3.11',['-IBS','-c',`
import sys,zipfile,xml.sax.saxutils,os
sys.path.extend(sys.argv[2:])
from pathlib import Path
from PIL import Image,ImageDraw,ImageFont,features
from contextlib import closing
import pypdfium2
root=Path(sys.argv[1])
with zipfile.ZipFile(root/'c-note.docx','w',zipfile.ZIP_DEFLATED) as z:
    text=xml.sax.saxutils.escape("Harbor depot reported a correction. מחסן הנמל")
    z.writestr('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>'+text+'</w:t></w:r></w:p></w:body></w:document>')
image=Image.new('RGB',(1654,1169),'white');draw=ImageDraw.Draw(image)
font=ImageFont.truetype('/System/Library/Fonts/ArialHB.ttc',90);rtl=features.check('raqm')
for n,text in enumerate(('בדיקת מלאי','מסמך סרוק','מחסן צפוני','בדיקת מלאי')):
    draw.text((1450,140+n*210),text if rtl else text[::-1],font=font,fill='black',anchor='ra',**({'direction':'rtl','language':'he'} if rtl else {}))
scan=root/'d-raster.pdf';image.save(scan,'PDF',resolution=200)
with pypdfium2.PdfDocument(scan) as pdf:
    with closing(pdf[0]) as page:
        with closing(page.get_textpage()) as text:
            assert not text.get_text_bounded().strip()
os.chmod(scan,0o600)
os.chmod(root/'c-note.docx',0o600)
`,corpus,join(root,'.private/office-1'),join(root,'.private/data-1')],{timeout:15000})
}

async function runtime(){
  const bundle=await rolldown({input:'dataset-citation',platform:'node',plugins:[{
    name:'native-quote-fixture',resolveId:id=>id==='dataset-citation'?'\0fixture':id==='@tauri-apps/api/core'?'\0ipc':undefined,
    load(id){if(id==='\0fixture')return ['agent','dataCitationFollowup','dataQuoteExport','documentContext','runtime','writingRun','officeSourcePreview','journal'].map(name=>'export * from '+JSON.stringify(join(root,'apps/desktop/src/chat',name+'.ts'))).join('\n')
      if(id==='\0ipc')return 'export class Channel{}; export const invoke=(cmd,args)=>globalThis.datasetCitationIPC(cmd,args)'}
  }]})
  const {output}=await bundle.generate({format:'es'});await bundle.close()
  return import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))
}
const api=await runtime()
const phrase='Find passages about "Harbor depot".'
async function scenario(t,{ocr=false,literal=false,officeMail=false,workbook=false}={}){
  const base=realpathSync(mkdtempSync(join(tmpdir(),'souldex-dataset-citation-'))),corpus=join(base,'files'),work=join(base,'scratch')
  mkdirSync(corpus,{mode:0o700});mkdirSync(work,{mode:0o700});generate(corpus,literal)
  const authored=officeMail?JSON.parse(execFileSync('/opt/homebrew/bin/python3.11',['-IBS',
    join(root,'apps/desktop/tests/fixtures/quote-office-mail.py'),corpus,join(root,'.private/office-1')],{encoding:'utf8',timeout:15000})):undefined
  if(workbook){
    writeFileSync(join(corpus,'j-raven-literal.txt'),workbookFormula+'\n',{mode:0o600})
    writeFileSync(join(corpus,'k-raven-page.pdf'),makePDF(workbookPDF),{mode:0o600})
  }
  const inputs=Object.fromEntries([...Object.keys(expected),'z-unrelated.md',...(literal?['e-literal.html']:[]),
    ...(officeMail?officeMailNames:[]),...(workbook?['j-raven-literal.txt','k-raven-page.pdf']:[])].map(name=>[name,sha(readFileSync(join(corpus,name)))]))
  const session=join(work,'.souldex-qa-collection-'+uid())
  mkdirSync(session,{mode:0o700});writeFileSync(join(session,'QA_COLLECTION_SESSION'),'souldex-qa-collection-session-v1\n',{mode:0o600})
  let broker,closed,frames,stderr='',rev=0,scope,chat,checkpoint,loseWriteReceipt=false,forgePayload=false
  const activeNative=native,activeApi=api
  const calls=[]
  function start(mode){
    const env={...process.env,SOULDEX_LOCAL_ONLY:'1',SOULDEX_TEST_DOCUMENT_DIR:corpus,SOULDEX_TEST_DOCUMENT_WORK:work,
      SOULDEX_TEST_DOCUMENT_SESSION:session,SOULDEX_TEST_DOCUMENT_SESSION_MODE:mode,
      SOULDEX_TEST_OPERAND_JOURNAL:'1',SOULDEX_TEST_MIXED_INVESTIGATION:'1',
      ...(literal||workbook?{SOULDEX_TEST_QUOTE_REPORT_REFERENCES:'1'}:{})}
    delete env.SOULDEX_TEST_DOCUMENT_SESSION_HOME;delete env.SOULDEX_TEST_DOCUMENT_INDEX_WORKSPACE
    broker=spawn(activeNative,['--ignored','--exact','studio::data::tests::local_collection_session','--nocapture','--test-threads=1'],{env,stdio:['pipe','pipe','pipe']})
    broker.stderr.on('data',data=>{stderr+=data});closed=once(broker,'close')
    frames=createInterface({input:broker.stdout})[Symbol.asyncIterator]()
  }
  async function receive(){
    for(;;){const {done,value}=await frames.next();assert.ok(!done,stderr);const raw=value.match(/SD_RESULT=(.*)/)?.[1];if(raw)return JSON.parse(raw)}
  }
  async function close(){if(broker){broker.stdin.end();assert.equal((await closed)[0],0,stderr);broker=undefined}}
  async function nativeRequest(request){
    broker.stdin.write(JSON.stringify({...request,...scope})+'\n')
    return receive()
  }
  t.after(async()=>{delete globalThis.datasetCitationIPC;await close();rmSync(base,{recursive:true,force:true})})
  start('create')
  const ready=await receive(),{owner,grant}=ready;checkpoint=ready.checkpoint.binding
  scope={owner,sources:[grant.id],versions:[grant.version]}
  chat={id:owner,title:'Local harbor evidence',updated:1,policy:'off',versions:[],messages:[],datasets:[grant]}
  async function persist(c,allowError=false){
    const frame=await nativeRequest({op:'journal_save',rev,chat:{...c,updated:Date.now()}})
    if(allowError&&frame.error)return frame.error
    assert.ok(!frame.error,frame.error);rev=frame.answer.rev;chat=c
  }
  async function reload(){
    const frame=await nativeRequest({op:'journal_load'});assert.ok(!frame.error,frame.error)
    assert.equal(frame.answer.length,1);chat=frame.answer[0];rev=chat.rev;return chat
  }
  async function reopen(){await close();start('attach');const attached=await receive();assert.deepEqual(attached.grant,grant);assert.equal(attached.checkpoint.binding,checkpoint);return reload()}
  const ipc=async(cmd,m)=>{
    if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
    if(cmd==='studio'&&m.op==='capabilities')return {version:'fixture',platform:'test',tools:{data:true,office:true,publicWeb:false}}
    if(cmd==='infer'&&m.op==='models')return {models:[]}
    if(cmd==='studio'&&['write_document','write_staged_report','recover_staged_report','verify_document','read_saved_office'].includes(m.op)){
      assert.equal(m.id,owner)
      if(forgePayload&&m.op==='write_staged_report'){
        forgePayload=false
        const forged=structuredClone(m)
        if(forged.blocks[0].kind==='table')forged.blocks[0].rows[1][4]+=' forged material'
        else forged.blocks.at(-1).text+=' forged material'
        const rejected=await nativeRequest({op:'fixture_document',message:forged})
        assert.equal(rejected.error,'studio_document_changed')
        calls.push({op:'word_payload_rejected',error:rejected.error})
      }
      const frame=await nativeRequest({op:'fixture_document',message:m})
      calls.push({op:m.op,request:m,answer:frame.answer,error:frame.error})
      if(frame.error)throw Error(frame.error)
      if(loseWriteReceipt&&m.op==='write_staged_report'){loseWriteReceipt=false;throw Error('fixture_lost_write_receipt')}
      return frame.answer
    }
    assert.equal(cmd,'data',`No inference or external tool permitted: ${cmd}.${m.op}`)
    assert.ok(['query','inspect','list','citation_quotes','citation','revoke'].includes(m.op),m.op)
    assert.equal(m.owner,owner);assert.deepEqual(m.sources,scope.sources);assert.deepEqual(m.versions,scope.versions)
    const frame=await nativeRequest(m)
    calls.push({op:m.op,request:m,answer:frame.answer,error:frame.error})
    if(frame.error)throw Error(frame.error)
    return frame.answer
  }
  globalThis.datasetCitationIPC=(cmd,{message})=>ipc(cmd,message)
  async function ask(question,{locale='en',mutate,lateRevoke=false,commitTamper,exportControl,loseReceipt=false}={}){
    const current={role:'user',id:uid(),content:question,localOnly:true,inputVersion:chat.selected,inputWriting:chat.writingId,datasets:chat.datasets?.length?structuredClone(chat.datasets):undefined}
    activeApi.prepareQuoteExport([...chat.messages,current])
    const intent=activeApi.datasetCitationIntent([...chat.messages,current])
    if(intent)current.datasetCitationRequest={version:1,prior:intent.prior.id,numbers:intent.numbers}
    const placeholder={role:'assistant',id:uid(),state:'streaming',content:''}
    const actual={...chat,messages:[...chat.messages,current]}
    await persist({...actual,messages:[...actual.messages,placeholder]})
    const inMemory=structuredClone(actual);mutate?.(inMemory)
    const before=calls.length
    let pending,result
    loseWriteReceipt=loseReceipt
    forgePayload=exportControl==='forged'
    try{
      result=await activeApi.execute(inMemory,locale,{installed:[],signal:new AbortController().signal,
        phase(){},delta(){},evidence(memory){if(memory.pendingQuoteReport)pending=structuredClone(memory.pendingQuoteReport)},
        savePlan:async()=>{if(pending)await persist({...actual,messages:[...actual.messages,{...placeholder,pendingQuoteReport:pending}]})}})
    }catch(error){
      if(!loseReceipt)throw error
      assert.equal(error.message,'fixture_lost_write_receipt')
      assert.ok(pending)
      const answer={...placeholder,state:'stopped',pendingQuoteReport:pending,content:''}
      await persist({...actual,messages:[...actual.messages,answer]})
      return {answer,calls:calls.slice(before)}
    }
    assert.equal(result.inputTokens+result.outputTokens,0)
    let answer={...placeholder,...result,state:'done'}
    if(lateRevoke&&answer.datasetQuote){
      const revoked=await nativeRequest({op:'revoke'});assert.equal(revoked.answer.ok,true)
      const error=await persist({...actual,messages:[...actual.messages,answer]},true);assert.equal(error,'data_expired')
      calls.push({op:'late_commit',error})
      answer={...placeholder,state:'error',content:'Access expired.',datasetCitationUnavailable:true}
    }
    if(commitTamper&&answer.datasetQuote){
      const candidate=structuredClone({...actual,messages:[...actual.messages,answer]})
      if(commitTamper==='text')candidate.messages.at(-1).datasetQuote.quotes[0].source.text+=' Forged same-owner text.'
      else if(commitTamper==='nonlast')candidate.messages.push({role:'user',id:uid(),content:'Another task'},
        {role:'assistant',id:uid(),state:'done',content:'Another answer'})
      else if(commitTamper==='source'){
        const name=answer.datasetQuote.quotes[0].source.name
        appendFileSync(join(corpus,name),'Changed after extraction and before journal commit.\n')
      }
      const error=await persist(candidate,true)
      assert.equal(error,'data_changed')
      calls.push({op:'forged_commit',variant:commitTamper,error})
      answer={...placeholder,state:'error',content:'The exact quotation is unavailable.',datasetCitationUnavailable:true}
    }
    if(exportControl&&answer.writing){
      const writing=answer.writing,artifact=join(session,'home','documents',owner,writing.id,writing.name)
      const candidate=structuredClone({...actual,writingId:writing.id,messages:[...actual.messages,answer]})
      assert.ok(existsSync(artifact))
      if(exportControl==='revoke'){
        const revoked=await nativeRequest({op:'revoke'});assert.equal(revoked.answer.ok,true)
      }else if(exportControl==='source'){
        appendFileSync(join(corpus,answer.quoteReport.quote.quotes[0].source.name),'Changed before document publication.\n')
      }else if(exportControl==='forged'){
        candidate.messages.at(-1).writing.body+=' forged text'
      }else if(exportControl==='nonlast'){
        candidate.messages.push({role:'user',id:uid(),content:'Later task'},{role:'assistant',id:uid(),state:'done',content:'Later answer'})
      }else if(exportControl==='bytes'){
        appendFileSync(artifact,'Changed synthetic bytes')
        candidate.messages.at(-1).writing.hash=sha(readFileSync(artifact))
        candidate.messages.at(-1).writing.bytes=readFileSync(artifact).length
      }
      const error=await persist(candidate,true)
      assert.ok(['studio_document_abandoned','studio_document_changed','studio_document_stage','data_changed','data_expired'].includes(error),error)
      calls.push({op:'word_commit_rejected',variant:exportControl,error,writing})
      answer={...placeholder,state:'error',content:'Verified Word publication withheld.',reportAbandoned:true}
      await persist({...actual,messages:[...actual.messages,answer]})
      const status=await nativeRequest({op:'fixture_report_stage_status',version:writing.id})
      const kept=existsSync(artifact)
      assert.equal(status.answer.state,exportControl==='bytes'?'blocked':'retired')
      assert.equal(kept,exportControl==='bytes','Only a changed artifact may remain privately blocked')
      calls.push({op:'word_stage_cleanup',variant:exportControl,status:status.answer,kept})
      return {answer,calls:calls.slice(before)}
    }
    await persist({...actual,...(answer.writing?{writingId:answer.writing.id}:{}),messages:[...actual.messages,answer]})
    return {answer,calls:calls.slice(before)}
  }
  const first=await ask(officeMail?officeMailQuery:ocr?'Find passages about "בדיקת מלאי".':phrase,{locale:ocr?'he':'en'})
  assert.ok(first.answer.data?.citations.length,first.answer.content)
  const find=name=>{
    const n=first.answer.data.citations.findIndex(s=>s.name===name&&s.text.includes(expected[name]??literalHTML))+1
    assert.ok(n,JSON.stringify(first.answer.data.citations));return n
  }
  if(ocr)assert.equal(first.answer.data.citations[find('d-raster.pdf')-1].ocr,true)
  else if(!officeMail)for(const name of ['a-report.txt','b-report.pdf','c-note.docx'])find(name)
  const prior=structuredClone(chat)
  return {owner,grant,scope,inputs,authored,first,find,prior,calls,ask,persist,reload,reopen,nativeRequest,corpus,session,
    get chat(){return chat},get rev(){return rev},setRev(n){rev=n}}
}

test('exact dataset citation follow-up is scoped and ordinary attachment and publication intent remains available',()=>{
  const q={id:uid(),role:'user',datasets:[{id:uid()}],content:'Search reports'},a={id:uid(),role:'assistant',state:'done',data:{}}
  const messages=text=>[q,a,{id:uid(),role:'user',content:text}]
  for(const text of ['Quote [S2] and [S1] exactly','מה בדיוק נאמר ב-[S2]?','Quote source 2 and 1']){
    assert.ok(api.datasetCitationIntent(messages(text)),text);assert.equal(api.requestKind(messages(text)),'data');assert.deepEqual(api.outbound(messages(text)),[])
  }
  assert.equal(api.datasetCitationIntent(messages('Use source 2')),undefined)
  assert.equal(api.datasetCitationIntent(messages('Tell me about prime numbers.')),undefined)
  assert.equal(api.datasetCitationIntent([{...q,datasets:undefined,attachments:[{name:'a.pdf',format:'pdf'}]},{...a,data:undefined,sources:[]},messages('Quote [S2]').at(-1)]),undefined)
})

async function browserQuote(s,question,{revoked=false,word=false,officeMail=false,workbook=false}={}){
  const bundle=await build({root:join(root,'apps/desktop'),configFile:false,logLevel:'error',build:{write:false,minify:false}})
  const assets=new Map(bundle.output.map(item=>['/'+item.fileName,item.code??item.source]))
  const browser=await chromium.launch({headless:true,chromiumSandbox:true,
    ...(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'})})
  const commands=[],errors=[]
  try{
    const page=await browser.newPage({offline:true,serviceWorkers:'block',viewport:{width:1280,height:860},locale:'en-US'})
    page.setDefaultTimeout(15000)
    page.on('pageerror',error=>errors.push(error.message))
    await page.route('**/*',route=>{
      const url=new URL(route.request().url()),path=url.pathname==='/'?'/index.html':url.pathname
      if(url.origin!=='http://localhost'||!assets.has(path)){errors.push(path);return route.abort()}
      return route.fulfill({body:Buffer.from(assets.get(path)),contentType:path.endsWith('.js')?'application/javascript':
        path.endsWith('.css')?'text/css':path.endsWith('.html')?'text/html':'application/octet-stream'})
    })
    await page.exposeFunction('citationNative',async(cmd,m)=>{
      commands.push(cmd+'.'+m.op)
      if(cmd==='studio'&&m.op==='list')return (await s.nativeRequest({op:'journal_load'})).answer
      if(cmd==='studio'&&m.op==='save'){
        const frame=await s.nativeRequest({op:'journal_save',rev:m.rev,chat:m.chat})
        if(frame.error)throw Error(frame.error)
        s.setRev(frame.answer.rev);return frame.answer
      }
      if(cmd==='infer'&&m.op==='models')return {models:[]}
      if(cmd==='studio'&&m.op==='capabilities')return {version:'fixture',platform:'test',tools:{data:true,office:true,publicWeb:false}}
      if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
      if(cmd==='studio'&&m.op==='watch')return {enabled:false,paused:false,tasks:0,changes:0,state:'disabled',jobs:[]}
      if(cmd==='studio'&&m.op==='project_jobs')return {enabled:false,paused:false,jobs:[],more:null}
      if(cmd==='studio'&&['write_staged_report','recover_staged_report','verify_document','read_saved_office'].includes(m.op)){
        const frame=await s.nativeRequest({op:'fixture_document',message:m});if(frame.error)throw Error(frame.error);return frame.answer
      }
      if(cmd==='data'&&['list','citation_quotes','citation'].includes(m.op)){
        const frame=await s.nativeRequest(m);if(frame.error)throw Error(frame.error);return frame.answer
      }
      errors.push(cmd+'.'+m.op);throw Error('Unexpected browser operation')
    })
    await page.addInitScript(owner=>{
      localStorage.setItem('conversation',owner);localStorage.setItem('ui_language','en')
      window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(cmd,args)=>window.citationNative(cmd,args.message)}
    },s.owner)
    await page.goto('http://localhost/')
    // The composer is mounted before the native journal restore finishes.
    // Wait until this actual conversation's last authored turn is visible,
    // otherwise a draft written into the empty startup chat can be replaced.
    const lastRequest=s.chat.messages.findLast(m=>m.role==='user')
    await page.getByText(lastRequest.content,{exact:true}).last().waitFor()
    const input=page.locator('.sdComposer textarea'),send=page.locator('.sdComposer .sdSend')
    await input.fill(question)
    try{await send.click()}
    catch(error){
      throw Error(JSON.stringify({input:await input.inputValue(),commands,errors,body:await page.locator('body').innerText()}),{cause:error})
    }
    if(revoked){
      await page.getByText(/I couldn’t recheck those exact sources/).last().waitFor()
      assert.equal(commands.filter(c=>c==='data.citation_quotes').length,0)
    }else if(workbook){
      await page.getByText(/saved the verified quotations and their original locations in an editable Excel workbook/i).last().waitFor()
      await page.locator('.sdOfficeSourceCells tbody tr[data-address]').first().waitFor()
      const rows=workbookRows(s.chat.messages.at(-1).datasetQuote,'en')
      for(const [i,row] of rows.entries()){
        for(const [j,value] of row.entries()){
          const cell=page.locator('.sdOfficeSourceCells tbody tr[data-address="'+String.fromCharCode(65+j)+(i+3)+'"]')
          assert.equal(await cell.locator('td').textContent(),value)
          assert.equal(await cell.getAttribute('data-calculated'),'false')
          assert.equal(await cell.locator('td a,td button').count(),0)
        }
      }
      assert.equal(commands.filter(c=>c==='data.citation_quotes').length,1)
      assert.equal(commands.filter(c=>c==='studio.write_staged_report').length,1)
      assert.ok(commands.includes('studio.read_saved_office'))
      assert.ok(!commands.includes('data.query'))
    }else if(word){
      await page.getByText(/saved the verified quotations and their original locations in an editable Word document/i).last().waitFor()
      await page.locator('.sdOfficeSourceContent pre').first().waitFor()
      const paragraphs=await page.locator('.sdOfficeSourceContent pre').allTextContents()
      if(officeMail){
        for(const entry of officeMailExpected){
          assert.ok(paragraphs.includes(entry.text),JSON.stringify(paragraphs))
          assert.ok(paragraphs.includes(entry.name+' · '+entry.location))
          assert.ok(paragraphs.includes(independentProvenance(entry,'en')))
        }
      }else{
        assert.ok(paragraphs.includes(literalHTML),JSON.stringify(paragraphs))
        assert.ok(paragraphs.some(p=>p.includes('e-literal.html')&&p.includes('line')))
      }
      assert.equal(await page.locator('.sdOfficeSourceContent pre button').count(),0)
      assert.equal(commands.filter(c=>c==='data.citation_quotes').length,1)
      assert.equal(commands.filter(c=>c==='studio.write_staged_report').length,1)
      assert.ok(commands.includes('studio.read_saved_office'))
      assert.ok(!commands.includes('data.query'))
    }else{
      const card=page.getByRole('region',{name:'Rechecked source quotations'}).last()
      await card.waitFor()
      if(officeMail){
        assert.deepEqual(await card.locator('details > p').allTextContents(),officeMailExpected.map(p=>p.text))
        for(const [i,entry] of officeMailExpected.entries()){
          const shown=card.locator('details').nth(i)
          assert.ok((await shown.locator('summary').innerText()).includes(entry.name))
          assert.ok((await shown.locator('summary').innerText()).includes(entry.location))
          assert.ok(await shown.getByText(independentProvenance(entry,'en'),{exact:true}).isVisible())
        }
        assert.equal(await card.locator('.sdOpenOriginal').count(),0)
      }else{
        assert.equal(await card.locator('details > p').count(),2)
        const txt=card.locator('details').filter({hasText:'a-report.txt'})
        assert.equal(await txt.locator('p').textContent(),expected['a-report.txt'])
        assert.equal(await txt.locator('p button').count(),0)
        await txt.getByRole('button',{name:'View line in context'}).click()
        await page.getByText('Original preview ready').waitFor()
        assert.ok(await page.locator('.sdOriginalLines').textContent().then(s=>s.includes(expected['a-report.txt'])))
        await page.getByRole('button',{name:'Close preview'}).click()
      }
      assert.equal(commands.filter(c=>c==='data.citation_quotes').length,1)
      assert.ok(!commands.includes('data.query'))
    }
    assert.ok(!commands.includes('infer.generate'))
    await page.close();assert.deepEqual(errors,[])
    return {commands}
  }finally{await browser.close()}
}

test('actual local mixed citations survive native restart, selected English quote UI and Hebrew follow-up without a model',
  {skip:!native,timeout:150000},async t=>{
    const s=await scenario(t);const pdf=s.find('b-report.pdf'),txt=s.find('a-report.txt'),word=s.find('c-note.docx')
    await s.reopen()
    const browser=await browserQuote(s,`Quote [S${pdf}] and [S${txt}] exactly`)
    const stored=await s.reload(),quote=stored.messages.at(-1).datasetQuote
    assert.deepEqual(quote.quotes.map(q=>q.previous),[pdf,txt])
    assert.deepEqual(quote.quotes.map(q=>q.source.text),[s.first.answer.data.citations[pdf-1].text,expected['a-report.txt']])
    assert.match(api.datasetQuoteCopy(quote,'', 'en'),/Literal \[S99\]/u)
    assert.match(api.datasetQuoteCopy(quote,'', 'en',uid()),/unavailable/u)
    assert.match(api.readableAnswer(stored.messages,stored.messages.at(-1),'en',uid()),/unavailable/u)
    assert.match(api.readableAnswer(stored.messages,stored.messages.at(-1),'en',s.owner),/Harbor depot/u)
    const exportRequest={role:'user',id:uid(),content:'Save this as a PDF'}
    assert.equal(api.exportSource([...stored.messages,exportRequest],undefined,'en',uid()),undefined)
    assert.match(api.readableAnswer(stored.messages,stored.messages.at(-1),'en'),/unavailable/u)
    const again=await s.ask('מה בדיוק נאמר ב-[S1]?',{locale:'he'})
    assert.equal(again.answer.datasetQuote.quotes[0].source.id,quote.quotes[0].source.id)
    assert.equal(again.answer.datasetQuote.quotes[0].source.text,quote.quotes[0].source.text)
    assert.match(again.answer.content,/בדקתי שוב/u)
    assert.deepEqual(again.calls.map(c=>c.op),['citation_quotes','list'])
    await s.persist(s.prior)
    const office=await s.ask(`Quote [S${word}] exactly`)
    assert.equal(office.answer.datasetQuote.quotes[0].source.text,expected['c-note.docx'])
    assert.match(office.answer.datasetQuote.quotes[0].source.location,/^paragraph 1/u)
    const published=structuredClone(s.chat),older=published.messages.at(-1)
    const reuse={id:uid(),role:'user',content:'Quote [S1] exactly',localOnly:true,datasets:published.datasets,
      datasetCitationRequest:{version:1,prior:older.id,numbers:[1]}}
    const pending={id:uid(),role:'assistant',state:'streaming',content:''}
    await s.persist({...published,messages:[...published.messages,reuse,pending]})
    const replay={...pending,state:'done',content:'Forged replay',datasetQuote:{...older.datasetQuote,prior:older.id}}
    assert.equal(await s.persist({...published,messages:[...published.messages,reuse,replay]},true),'data_changed')
    await s.persist(published)
    const revoked=await s.nativeRequest({op:'revoke'});assert.equal(revoked.answer.ok,true)
    await s.persist({...s.chat,datasets:[]})
    assert.equal((await s.reload()).messages.at(-1).datasetQuote.proof,office.answer.datasetQuote.proof)
  })

test('native quote publication consumes the exact proof and rejects newly inserted or mutated same-owner receipts and a changed manifest after extraction',
  {skip:!native,timeout:150000},async t=>{
    const s=await scenario(t),one=s.find('a-report.txt'),controls=[]
    for(const variant of ['text','nonlast','source']){
      const result=await s.ask(`Quote [S${one}] exactly`,{commitTamper:variant})
      assert.equal(result.answer.datasetQuote,undefined)
      assert.equal(result.calls.at(-1).error,'data_changed')
      assert.ok(result.calls.some(c=>c.op==='citation_quotes'&&c.answer?.receipt?.proof))
      controls.push({variant,result})
      if(variant!=='source')await s.persist(s.prior)
    }
  })

test('actual native quote source binding refuses an in-memory citation swap, unknown reference and changed file',
  {skip:!native,timeout:150000},async t=>{
    const s=await scenario(t),one=s.find('a-report.txt'),other=s.find('b-report.pdf')
    const forged=await s.ask(`Quote [S${one}] exactly`,{mutate:c=>{
      const cited=c.messages.at(-2).data.citations;cited[one-1]=structuredClone(cited[other-1])
    }})
    assert.equal(forged.answer.datasetQuote,undefined);assert.equal(forged.calls[0]?.error,'data_changed')
    await s.persist(s.prior)
    const unknown=await s.ask('Quote [S99] exactly')
    assert.equal(unknown.answer.datasetQuote,undefined);assert.equal(unknown.calls.length,0)
    await s.persist(s.prior)
    appendFileSync(join(s.corpus,'a-report.txt'),'Changed after the original answer.\n')
    const changed=await s.ask(`Quote [S${one}] exactly`)
    assert.equal(changed.answer.datasetQuote,undefined);assert.equal(changed.calls[0]?.error,'data_changed')
  })

test('native final journal quote commit refuses a revoked source and no-model composer keeps withdrawn source follow-up local',
  {skip:!native,timeout:150000},async t=>{
    const s=await scenario(t),one=s.find('a-report.txt')
    const late=await s.ask(`Quote [S${one}] exactly`,{lateRevoke:true})
    assert.equal(late.answer.datasetQuote,undefined);assert.equal(late.calls.at(-1).error,'data_expired')
    await s.persist({...s.prior,datasets:[]})
    const browser=await browserQuote(s,`Quote [S${one}] exactly`,{revoked:true})
    const stored=await s.reload()
    assert.equal(stored.messages.at(-1).datasetQuote,undefined)
    assert.equal(stored.messages.at(-1).datasetCitationUnavailable,true)
    const repeat=await s.ask('Quote [S1] exactly')
    assert.equal(repeat.answer.datasetQuote,undefined);assert.equal(repeat.calls.length,0)
  })

test('current native OCR quotation retains exact recognized Hebrew text and its OCR provenance',
  {skip:!native,timeout:150000},async t=>{
    const s=await scenario(t,{ocr:true}),n=s.find('d-raster.pdf')
    await s.reopen()
    const result=await s.ask(`צטט את מקור S${n}`,{locale:'he'})
    assert.equal(result.answer.datasetQuote.quotes[0].source.ocr,true)
    assert.equal(result.answer.datasetQuote.quotes[0].source.text,s.first.answer.data.citations[n-1].text)
    assert.match(result.answer.datasetQuote.quotes[0].source.location,/^page 1/u)
    assert.deepEqual(result.calls.map(c=>c.op),['citation_quotes','list'])
  })

const englishWord='Export these verified quotations to Word'
const hebrewWord='ייצא את הציטוטים המאומתים לוורד'

async function readExactWord(s,writing,quote,locale){
  const artifact=join(s.session,'home','documents',s.owner,writing.id,writing.name)
  const bytes=readFileSync(artifact)
  assert.equal(sha(bytes),writing.hash);assert.equal(bytes.length,writing.bytes)
  // Independent standard-library OOXML structural readback. No production
  // renderer, extraction helper, Markdown parser or report recipe is used.
  const xml=JSON.parse(execFileSync('/opt/homebrew/bin/python3.11',['-IBS','-c',
    'import json,sys,zipfile,xml.etree.ElementTree as E\n' +
    'w="{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"\n' +
    'with zipfile.ZipFile(sys.argv[1]) as z:\n' +
    ' root=E.fromstring(z.read("word/document.xml")); assert not any("TargetMode=\\\"External\\\"" in z.read(n).decode("utf-8") for n in z.namelist() if n.endswith(".rels"))\n' +
    ' out=[]\n' +
    ' for p in root.findall("./"+w+"body/"+w+"p"):\n' +
    '  style=p.find("./"+w+"pPr/"+w+"pStyle"); parts=[]\n' +
    '  for e in p.iter():\n' +
    '   if e.tag==w+"t": parts.append(e.text or "")\n' +
    '   elif e.tag in (w+"br",w+"cr"): parts.append("\\n")\n' +
    '   elif e.tag==w+"tab": parts.append("\\t")\n' +
    '  out.append(dict(style=style.attrib[w+"val"] if style is not None else None,text="".join(parts)))\n' +
    ' print(json.dumps(out,ensure_ascii=False))',artifact],{encoding:'utf-8',timeout:5000}))
  const he=locale==='he',title=he?'ציטוטים מאומתים ממקורות':'Verified source quotations'
  assert.equal(xml[0].text,title)
  let at=1
  for(const [i,{previous,source}] of quote.quotes.entries()){
    assert.equal(xml[at++].text,he?`מקור S${previous} בתשובה הקודמת · S${i+1}`:`Previous source S${previous} · S${i+1}`)
    assert.equal(xml[at++].text,source.name+' · '+source.location)
    const provenance=independentProvenance(source,locale)
    if(provenance)assert.equal(xml[at++].text,provenance)
    if(source.ocr)assert.equal(xml[at++].text,he?'קטע שזוהה באמצעות OCR. יש לבדוק את עמוד המקור.':'OCR-recognized excerpt. Check the original page.')
    assert.deepEqual(xml[at++],{style:'Quote',text:source.text})
  }
  assert.equal(at,xml.length)
  const nativeRead=await s.nativeRequest({op:'fixture_document',message:{op:'read_saved_office',id:s.owner,version:writing.id,hash:writing.hash,format:'docx'}})
  assert.ok(!nativeRead.error,nativeRead.error)
  assert.deepEqual(nativeRead.answer.sections,xml.map(p=>p.text))
  const status=await s.nativeRequest({op:'fixture_report_stage_status',version:writing.id})
  assert.equal(status.answer.state,'committed');assert.equal(status.answer.kind,'quote')
  assert.equal(status.answer.proofVersion,quote.quotes.some(q=>independentProvenance(q.source,locale))?2:1)
  for(const [name,hash] of Object.entries(s.inputs))assert.equal(sha(readFileSync(join(s.corpus,name))),hash)
  return {writing,xml,nativeRead:nativeRead.answer,status:status.answer}
}

test('explicit Word quotation intent is local and ordinary document writing remains available',()=>{
  const q={id:uid(),role:'user',content:'Quote S1 exactly',datasets:[{id:uid()}]}
  const answer={id:uid(),role:'assistant',state:'done',content:'Verified',datasetQuote:{}}
  const request=text=>({id:uid(),role:'user',content:text})
  for(const text of [englishWord,hebrewWord,'Create an editable Word document from the exact excerpts','Make a Word document containing those exact excerpts and precise original locations','צור מסמך וורד מהציטוטים']){
    assert.ok(api.quoteExportIntent([q,answer,request(text)]),text)
    assert.equal(api.requestKind([q,answer,request(text)]),'data')
  }
  for(const text of ['Explain the quotations','Write a new Word report summarizing the source','Save this as PDF','Translate these excerpts into Hebrew']){
    assert.equal(api.quoteExportIntent([q,answer,request(text)]),undefined,text)
  }
})

test('actual browser exports restored HTML and PDF quotations to editable Word with literal line breaks and original locations',
  {skip:!native,timeout:180000},async t=>{
    const s=await scenario(t,{literal:true}),html=s.find('e-literal.html'),pdf=s.find('b-report.pdf')
    const selected=await s.ask(`Quote [S${html}] and [S${pdf}] exactly`)
    const quote=selected.answer.datasetQuote
    assert.equal(quote.quotes[0].source.text,literalHTML)
    assert.match(quote.quotes[0].source.location,/^line 1/u)
    assert.ok(!quote.quotes.some(q=>q.source.text.includes('fabricated hidden')))
    await s.reopen()
    const browser=await browserQuote(s,englishWord,{word:true})
    const stored=await s.reload(),writing=stored.messages.at(-1).writing
    assert.ok(writing?.officePreview==='exact',JSON.stringify(stored.messages.at(-1)))
    assert.equal(stored.messages.at(-1).quoteReport.prior,selected.answer.id)
    assert.equal(stored.messages.at(-1).pendingQuoteReport,undefined)
    await s.reopen()
    const read=await readExactWord(s,writing,quote,'en')
    const foreign=[]
    for(const variant of ['primary','alternate']){
      const result=await s.nativeRequest({op:'fixture_foreign_quote_reference',version:writing.id,variant})
      assert.equal(result.error,'studio_document_changed')
      foreign.push({variant,result})
    }
    const original=await s.reload(),forged=structuredClone(original)
    forged.messages.at(-1).writing.body+=' fabricated text'
    assert.equal(await s.persist(forged,true),'studio_document_changed')
    const stripped=structuredClone(original)
    delete stripped.messages.at(-1).quoteReport
    assert.equal(await s.persist(stripped,true),'studio_document_changed')
    // The user's ordinary alternate export still receives a separate
    // receipt from the actual local writer, and the exact original survives.
    const alternate=await api.alternateCopy(s.owner,writing,'pdf',new AbortController().signal,'en')
    assert.notEqual(alternate.id,writing.id);assert.equal(alternate.sourceHash,writing.hash)
    const withAlternate=structuredClone(s.chat)
    withAlternate.messages.at(-1).writing.alternate=alternate
    await s.persist(withAlternate)
    assert.equal((await s.reload()).messages.at(-1).writing.hash,writing.hash)
    assert.equal(s.chat.messages.at(-1).writing.alternate.hash,alternate.hash)
  })

test('actual Hebrew OCR quotation Word report preserves source and OCR qualifier across native restart',
  {skip:!native,timeout:180000},async t=>{
    const s=await scenario(t,{ocr:true}),n=s.find('d-raster.pdf')
    const quoted=await s.ask(`צטט את מקור S${n}`,{locale:'he'}),quote=quoted.answer.datasetQuote
    assert.equal(quote.quotes[0].source.ocr,true)
    await s.reopen()
    const exported=await s.ask(hebrewWord,{locale:'he'})
    assert.ok(exported.answer.writing,exported.answer.content)
    assert.match(exported.answer.content,/הניתן לעריכה/u)
    assert.equal(exported.calls.filter(c=>c.op==='citation_quotes').length,1)
    assert.equal(exported.calls.filter(c=>c.op==='write_staged_report').length,1)
    assert.ok(!exported.calls.some(c=>c.op==='query'))
    await s.reopen()
    const read=await readExactWord(s,exported.answer.writing,quote,'he')
  })

test('actual Word recovery reuses the same native stage and bytes after a lost writer receipt and a restart',
  {skip:!native,timeout:180000},async t=>{
    const s=await scenario(t),n=s.find('a-report.txt')
    const selected=await s.ask(`Quote [S${n}] exactly`)
    const interrupted=await s.ask(englishWord,{loseReceipt:true})
    assert.ok(interrupted.answer.pendingQuoteReport);assert.equal(interrupted.answer.writing,undefined)
    const stage=interrupted.answer.pendingQuoteReport.stage
    const original=interrupted.calls.find(c=>c.op==='write_staged_report').answer
    assert.ok(original.hash)
    await s.reopen()
    const resumed=await s.ask('Continue')
    assert.ok(resumed.answer.writing,resumed.answer.content)
    assert.equal(resumed.answer.writing.id,stage.id)
    assert.equal(resumed.answer.writing.hash,original.hash)
    assert.equal(resumed.calls.filter(c=>c.op==='recover_staged_report').length,1)
    assert.ok(!resumed.calls.some(c=>c.op==='citation_quotes'||c.op==='write_staged_report'))
    const read=await readExactWord(s,resumed.answer.writing,selected.answer.datasetQuote,'en')
  })

test('actual stage rejects late revoked, changed-source or forged Word publication; marked artifacts retire safely',
  {skip:!native,timeout:240000},async t=>{
    const controls=[]
    for(const variant of ['revoke','source','forged','nonlast','bytes']){
      await t.test(variant,async st=>{
        const s=await scenario(st),n=s.find('a-report.txt')
        await s.ask(`Quote [S${n}] exactly`)
        const result=await s.ask(englishWord,{exportControl:variant})
        assert.equal(result.answer.writing,undefined)
        assert.equal(result.answer.reportAbandoned,true)
        assert.ok(result.calls.some(c=>c.op==='word_commit_rejected'))
        assert.ok(result.calls.some(c=>c.op==='word_stage_cleanup'))
        controls.push({variant,inputs:s.inputs,result})
      })
    }
  })

test('an explicit Word quotation export stays local after grant withdrawal and writes no new file',
  {skip:!native,timeout:150000},async t=>{
    const s=await scenario(t),n=s.find('a-report.txt')
    await s.ask(`Quote [S${n}] exactly`)
    const revoked=await s.nativeRequest({op:'revoke'});assert.equal(revoked.answer.ok,true)
    await s.persist({...s.chat,datasets:[]})
    const result=await s.ask(englishWord)
    assert.equal(result.answer.writing,undefined)
    assert.equal(result.answer.reportAbandoned,true)
    assert.deepEqual(result.calls,[])
  })

function officeMailNumbers(citations,entries=officeMailExpected){
  return entries.map(entry=>{
    const at=citations.findIndex(c=>c.name===entry.name&&c.location===entry.location&&c.text===entry.text)
    assert.ok(at>=0,JSON.stringify({missing:entry,citations}))
    return at+1
  })
}
const quotedNumbers=numbers=>numbers.map(n=>'[S'+n+']').join(' and ')

test('exact quote scope compares ordered immutable grant references and file counts',()=>{
  const a={id:uid(),version:'a'.repeat(64),files:3}
  const b={id:uid(),version:'b'.repeat(64),files:2}
  assert.equal(api.sameCitationScope([a,b],[{...a},{...b}]),true)
  assert.equal(api.sameCitationScope([a,b],[b,a]),false)
  assert.equal(api.sameCitationScope([a,b],[{...a,files:4},b]),false)
  assert.equal(api.sameCitationScope([a,b],[a,{...b,version:'c'.repeat(64)}]),false)
  assert.equal(api.sameCitationScope([a,b],[a]),false)
})

test('actual PowerPoint and email readers preserve physical positions, primary body and literal Word quotations in English and Hebrew',
  {skip:!native,timeout:220000},async t=>{
    const s=await scenario(t,{officeMail:true}),first=s.first.answer.data
    const numbers=officeMailNumbers(first.citations)
    assert.ok(first.warnings.some(w=>w.includes('i-raven-ambiguous.eml')&&w.includes('data_invalid')),JSON.stringify(first.warnings))
    assert.ok(!first.citations.some(c=>c.text.includes('FORBIDDEN')))
    await s.reopen()
    const warm=await s.ask(officeMailQuery)
    assert.deepEqual(warm.answer.data.citations,first.citations)
    assert.deepEqual(officeMailNumbers(warm.answer.data.citations),numbers)
    assert.equal(warm.answer.data.version,s.grant.version)
    assert.equal(warm.answer.data.cached,true)
    const current=structuredClone(s.chat)
    // Search for the exact common exclusion marker itself, so a bounded
    // result preview cannot hide mistakenly indexed forbidden content.
    const excluded=await s.ask('Find passages about "FORBIDDEN".')
    assert.equal(excluded.answer.data.matched,'0',JSON.stringify(excluded.answer.data))
    assert.deepEqual(excluded.answer.data.citations,[])
    await s.persist(current)
    const enBrowser=await browserQuote(s,`Quote ${quotedNumbers(numbers)} exactly`,{officeMail:true})
    let stored=await s.reload()
    const enQuote=stored.messages.at(-1).datasetQuote
    assert.deepEqual(enQuote.quotes.map(q=>({name:q.source.name,location:q.source.location,text:q.source.text})),officeMailExpected)
    assert.equal(enQuote.sourceVersion,s.grant.version)
    const enCopy=api.datasetQuoteCopy(enQuote,'','en',s.owner)
    assert.ok(enCopy.includes('Authorship is unverified.'))
    assert.ok(enCopy.includes('Header values are unverified.'))
    assert.ok(enCopy.includes('speaker notes are omitted.'))
    await s.reopen()
    const enWordBrowser=await browserQuote(s,englishWord,{word:true,officeMail:true})
    stored=await s.reload()
    assert.equal(stored.messages.at(-1).quoteReport.version,2)
    const englishWriting=stored.messages.at(-1).writing
    await s.reopen()
    const englishRead=await readExactWord(s,englishWriting,enQuote,'en')

    // Start another directed quote from the same exact saved search. No
    // previous Word artifact or generated content is used as source evidence.
    await s.persist(current)
    const hebrewQuote=await s.ask('צטט את '+numbers.map(n=>'[S'+n+']').join(', '),{locale:'he'})
    assert.deepEqual(hebrewQuote.answer.datasetQuote.quotes.map(q=>q.source),enQuote.quotes.map(q=>q.source))
    assert.ok(api.datasetQuoteCopy(hebrewQuote.answer.datasetQuote,'','he',s.owner).includes('זהות הכותבים אינה מאומתת.'))
    await s.reopen()
    const hebrew=await s.ask(hebrewWord,{locale:'he'})
    assert.ok(hebrew.answer.writing,hebrew.answer.content)
    assert.equal(hebrew.answer.quoteReport.version,2)
    assert.equal(hebrew.calls.filter(c=>c.op==='citation_quotes').length,1)
    assert.equal(hebrew.calls.filter(c=>c.op==='write_staged_report').length,1)
    assert.ok(!hebrew.calls.some(c=>c.op==='query'))
    const hebrewRead=await readExactWord(s,hebrew.answer.writing,hebrewQuote.answer.datasetQuote,'he')

    await s.persist(current)
    await s.ask(`Quote ${quotedNumbers(numbers)} exactly`)
    const beforeRevoke=structuredClone(s.chat)
    const late=await s.ask(englishWord,{exportControl:'revoke'})
    assert.equal(late.answer.reportAbandoned,true);assert.equal(late.answer.writing,undefined)
    assert.ok(late.calls.some(c=>c.op==='word_stage_cleanup'&&c.status.state==='retired'))
    await s.persist({...beforeRevoke,datasets:[]})
    const withdrawn=await s.ask(hebrewWord,{locale:'he'})
    assert.equal(withdrawn.answer.writing,undefined);assert.equal(withdrawn.answer.reportAbandoned,true)
    assert.deepEqual(withdrawn.calls,[])

  })

test('reader-corrected PPTX and EML passage identities change without invalidating other document identities',
  {skip:!native,timeout:15000},()=>{
    const result=JSON.parse(execFileSync('/opt/homebrew/bin/python3.11',['-IBS','-c',
      'import hashlib,json,sys\n' +
      'sys.path.extend(sys.argv[1:])\n' +
      'from data_readers import source_text_revision\n' +
      'from data_corpus import member_key\n' +
      'from data_passages import identity\n' +
      'out=[]\n' +
      'for name in ["example.pptx","example.EML","example.pdf","example.txt","example.html","example.docx","example.csv"]:\n' +
      ' f={"name":name,"version":"fixture-stamp"}; tab={"name":name,"fileVersion":f["version"]}\n' +
      ' prior_member=hashlib.sha256((f["version"]+"\\0"+name).encode()).digest()\n' +
      ' prior_passage=hashlib.sha256(json.dumps(["passages-1",f["version"],name]).encode()).hexdigest()\n' +
      ' out.append(dict(name=name,revision=source_text_revision(name),corpusSame=member_key(f)==prior_member,passageSame=identity(tab)==prior_passage))\n' +
      'print(json.dumps(out))',join(root,'apps/desktop/scripts'),join(root,'.private/data-1'),join(root,'.private/office-1')],{encoding:'utf8',timeout:10000}))
    assert.deepEqual(result.map(r=>[r.name,r.revision,r.corpusSame,r.passageSame]),[
      ['example.pptx','pptx-text-2',false,false],['example.EML','eml-body-2',false,false],
      ...['example.pdf','example.txt','example.html','example.docx','example.csv'].map(name=>[name,'',true,true]),
    ])
  })

async function readExactQuoteWorkbook(s,writing,quote,locale){
  const artifact=join(s.session,'home','documents',s.owner,writing.id,writing.name)
  assert.equal(writing.format,'xlsx');assert.equal(writing.officePreview,'exact')
  const xml=JSON.parse(execFileSync('/opt/homebrew/bin/python3.11',['-IBS',
    join(root,'apps/desktop/tests/fixtures/grouped-reconciliation-report.py'),artifact],{encoding:'utf8',timeout:5000}))
  assert.equal(xml.sha256,writing.hash);assert.equal(xml.bytes,writing.bytes)
  assert.equal(xml.formula_count,0);assert.equal(xml.hyperlink_count,0)
  assert.deepEqual(xml.charts,[]);assert.deepEqual(xml.external_relationships,[])
  assert.equal(xml.sheets.length,1)
  const sheet=xml.sheets[0],rows=workbookRows(quote,locale),he=locale==='he'
  assert.equal(sheet.right_to_left,he)
  const expected=[['A1',he?'ציטוטים מאומתים ממקורות':'Verified source quotations'],
    ...rows.flatMap((row,i)=>row.map((value,j)=>[String.fromCharCode(65+j)+(i+3),value]))]
  assert.equal(Object.keys(sheet.cells).length,expected.length)
  for(const [address,value] of expected){
    const raw=value.replace(/_x[0-9a-fA-F]{4}_/gu,token=>'_x005F'+token)
    assert.deepEqual(sheet.cells[address],{kind:'s',value:raw,formula:null},address)
  }
  const source=await api.readOfficeSource(writing)
  assert.equal(source.sections.length,1)
  assert.deepEqual(api.sourceWorksheet(source.sections[0]).cells,
    expected.map(([address,value])=>({address,value,calculated:false})))
  await assert.rejects(api.readOfficeSource({...writing,hash:'0'.repeat(64)}),/writing_office_saved/u)
  const altered=structuredClone(s.chat)
  altered.messages.at(-1).writing.officePreview='generated'
  const restored=api.expand(altered).messages.at(-1).writing
  assert.equal(restored.officePreview,'exact')
  assert.deepEqual(await api.readOfficeSource(restored),source)
  const status=await s.nativeRequest({op:'fixture_report_stage_status',version:writing.id})
  assert.equal(status.answer.state,'committed');assert.equal(status.answer.kind,'quote');assert.equal(status.answer.proofVersion,3)
  for(const [name,hash] of Object.entries(s.inputs))assert.equal(sha(readFileSync(join(s.corpus,name))),hash)
  return {writing,xml,source,status:status.answer}
}

test('explicit Excel quotation intent is a typed local operation with an unchanged Word route',()=>{
  const request={id:uid(),role:'user',content:'Quote sources'}
  const answer={id:uid(),role:'assistant',state:'done',content:'Verified',datasetQuote:{}}
  for(const text of [englishExcel,'Save these exact excerpts as an editable Excel workbook','Create an XLSX file containing these source quotations',
    hebrewExcel,'צור גיליון אקסל מהציטוטים']){
    const current={id:uid(),role:'user',content:text}
    assert.equal(api.quoteExportIntent([request,answer,current]).format,'xlsx',text)
    assert.equal(api.requestKind([request,answer,current]),'data')
    api.prepareQuoteExport([request,answer,current])
    assert.deepEqual(current.datasetQuoteExportRequest,{version:2,prior:answer.id,format:'xlsx'})
    assert.equal(current.localOnly,true)
  }
  for(const text of [englishWord,hebrewWord]){
    const current={id:uid(),role:'user',content:text}
    assert.equal(api.quoteExportIntent([request,answer,current]).format,'docx')
    api.prepareQuoteExport([request,answer,current])
    assert.deepEqual(current.datasetQuoteExportRequest,{version:1,prior:answer.id})
  }
  assert.equal(api.quoteExportIntent([request,{...answer,datasetQuote:undefined},{role:'user',id:uid(),content:englishExcel}]),undefined)
})

test('actual verified mixed PowerPoint, email, literal formula-like TXT and PDF quotations become an inert editable Excel table',
  {skip:!native,timeout:180000},async t=>{
    const s=await scenario(t,{officeMail:true,workbook:true})
    const numbers=officeMailNumbers(s.first.answer.data.citations,workbookExpected)
    const en=await s.ask(`Quote ${quotedNumbers(numbers)} exactly`),quote=en.answer.datasetQuote
    assert.deepEqual(quote.quotes.map(q=>({name:q.source.name,location:q.source.location,text:q.source.text})),workbookExpected)
    await s.reopen()
    const browser=await browserQuote(s,englishExcel,{workbook:true})
    let stored=await s.reload()
    assert.equal(stored.messages.at(-1).quoteReport.version,3)
    assert.equal(stored.messages.at(-1).quoteReport.format,'xlsx')
    const writing=stored.messages.at(-1).writing
    await s.reopen()
    const englishRead=await readExactQuoteWorkbook(s,writing,quote,'en')
    const foreign=[]
    for(const variant of ['primary','alternate']){
      const result=await s.nativeRequest({op:'fixture_foreign_quote_reference',version:writing.id,variant})
      assert.equal(result.error,'studio_document_changed')
      foreign.push({variant,result})
    }
    const spoof=structuredClone(s.chat)
    spoof.messages.at(-1).writing.body+=' fabricated claim'
    assert.equal(await s.persist(spoof,true),'studio_document_changed')
    // Actual Hebrew localization and worksheet direction, on the same
    // underlying verified mixed quotations rather than reconstructed rows.
    await s.persist(s.prior)
    const he=await s.ask('צטט את '+numbers.map(n=>'[S'+n+']').join(', '),{locale:'he'})
    await s.reopen()
    const exported=await s.ask(hebrewExcel,{locale:'he'})
    assert.ok(exported.answer.writing,exported.answer.content)
    assert.equal(exported.answer.quoteReport.version,3)
    assert.equal(exported.answer.quoteReport.format,'xlsx')
    assert.equal(exported.calls.filter(c=>c.op==='citation_quotes').length,1)
    assert.equal(exported.calls.filter(c=>c.op==='write_staged_report').length,1)
    assert.ok(!exported.calls.some(c=>c.op==='query'))
    const hebrewRead=await readExactQuoteWorkbook(s,exported.answer.writing,he.answer.datasetQuote,'he')

    await s.persist(s.prior)
    await s.ask(`Quote ${quotedNumbers(numbers)} exactly`)
    const forged=await s.ask(englishExcel,{exportControl:'forged'})
    assert.equal(forged.answer.reportAbandoned,true);assert.equal(forged.answer.writing,undefined)
    assert.ok(forged.calls.some(c=>c.op==='word_payload_rejected'&&c.error==='studio_document_changed'))
    assert.ok(forged.calls.some(c=>c.op==='word_stage_cleanup'&&c.status.state==='retired'))
    await s.persist(s.prior)
    await s.ask(`Quote ${quotedNumbers(numbers)} exactly`)
    const beforeRevoke=structuredClone(s.chat)
    const late=await s.ask(englishExcel,{exportControl:'revoke'})
    assert.equal(late.answer.writing,undefined);assert.equal(late.answer.reportAbandoned,true)
    assert.ok(late.calls.some(c=>c.op==='word_stage_cleanup'&&c.status.state==='retired'))
    await s.persist({...beforeRevoke,datasets:[]})
    const withdrawn=await s.ask(englishExcel)
    assert.equal(withdrawn.answer.writing,undefined);assert.equal(withdrawn.answer.reportAbandoned,true)
    assert.deepEqual(withdrawn.calls,[])
  })

test('actual Excel stage preserves OCR provenance and recovers the same workbook after a lost receipt and native restart',
  {skip:!native,timeout:120000},async t=>{
    const s=await scenario(t,{ocr:true}),number=s.find('d-raster.pdf')
    const selected=await s.ask(`צטט את מקור S${number}`,{locale:'he'}),quote=selected.answer.datasetQuote
    assert.equal(quote.quotes[0].source.ocr,true)
    const lost=await s.ask(hebrewExcel,{locale:'he',loseReceipt:true})
    const pending=lost.answer.pendingQuoteReport
    assert.equal(pending.version,3);assert.equal(pending.format,'xlsx')
    const original=lost.calls.find(c=>c.op==='write_staged_report').answer
    await s.reopen()
    const resumed=await s.ask('המשך',{locale:'he'})
    assert.equal(resumed.answer.writing.id,pending.stage.id);assert.equal(resumed.answer.writing.hash,original.hash)
    assert.equal(resumed.answer.quoteReport.format,'xlsx')
    assert.equal(resumed.calls.filter(c=>c.op==='recover_staged_report').length,1)
    assert.ok(!resumed.calls.some(c=>c.op==='citation_quotes'||c.op==='write_staged_report'))
    const read=await readExactQuoteWorkbook(s,resumed.answer.writing,quote,'he')
  })

