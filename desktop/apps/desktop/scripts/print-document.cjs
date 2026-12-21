'use strict'

// Embedded by the native harness. Only this renderer can introduce markup.
const {chromium} = require('playwright')
const tags = new Map(Object.entries({
  heading:'h2',subheading:'h3',paragraph:'p',bullet:'li',number:'li',quote:'blockquote',
  code:'pre',table:'table'
}))
const valid = s=>typeof s==='string' && s.isWellFormed() && Buffer.byteLength(s)<=65536 &&
  !/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/u.test(s)
const fields = (item,allowed)=>item && typeof item==='object' && !Array.isArray(item) &&
  Object.keys(item).every(k=>allowed.includes(k))
function check(ok) { if(!ok)throw Error('invalid_document') }

async function read() {
  const chunks=[]
  let count=0
  for await(const chunk of process.stdin){
    count+=chunk.length
    check(count<=524288)
    chunks.push(chunk)
  }
  const doc=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))
  check(fields(doc,['title','blocks']) && valid(doc.title) && doc.title.trim() && doc.title.length<=180)
  check(Array.isArray(doc.blocks) && doc.blocks.length>=1 && doc.blocks.length<=512)
  for(const block of doc.blocks){
    check(fields(block,['kind','text','runs','rows']) && tags.has(block.kind) && valid(block.text))
    const {runs=[],rows=[]}=block
    check(Array.isArray(rows) && Array.isArray(runs))
    if(block.kind==='table'){
      check(!runs.length && rows.length>=1 && rows.length<=100 && rows[0].length>=1 && rows[0].length<=12 &&
        rows.every(row=>Array.isArray(row) && row.length===rows[0].length && row.every(valid)))
    }else{
      check(!rows.length && runs.length<=512)
      for(const r of runs)check(fields(r,['text','bold','italic','code']) && valid(r.text) &&
        Object.keys(r).every(k=>k==='text'||typeof r[k]==='boolean'))
      check(!runs.length || runs.map(r=>r.text).join('')===block.text)
    }
  }
  return doc
}

const escape = s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const rtlScript = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}]/u
function direction(text,fallback='ltr'){
  const strong=text.match(/\p{L}/u)?.[0]
  return strong ? (rtlScript.test(strong)?'rtl':'ltr') : fallback
}
function inline(run){
  let s=escape(run.text)
  if(run.code)s='<code dir="ltr">'+s+'</code>'
  if(run.italic)s='<em>'+s+'</em>'
  if(run.bold)s='<strong>'+s+'</strong>'
  return s
}

function table(rows,fallback){
  const dir=direction(rows[0].join(' '),fallback)
  // Weight useful line length sublinearly so a long field can't collapse its neighbours.
  const weight=rows[0].map((_,i)=>Math.sqrt(Math.min(64,Math.max(6,...rows.map(row=>[...row[i]].length)))))
  const total=weight.reduce((x,y)=>x+y,0)
  const cols=weight.map(w=>'<col style="width:'+100*w/total+'%">').join('')
  const cells=(row,tag)=>'<tr>'+row.map((s,i)=>
    '<'+tag+' dir="'+direction(rows[0][i],dir)+'"><bdi dir="'+direction(s,dir)+'">'+
      escape(s)+'</bdi></'+tag+'>').join('')+'</tr>'
  return '<table dir="'+dir+'" class="'+(weight.length>6?'dense':'normal')+'"><colgroup>'+cols+
    '</colgroup><thead>'+cells(rows[0],'th')+'</thead><tbody>'+
    rows.slice(1).map(row=>cells(row,'td')).join('')+'</tbody></table>'
}

const css=`
@page {
  size: A4;
  margin: 20mm 22mm 22mm;
  @bottom-center {
    content: counter(page);
    font: 9pt Arial, sans-serif;
    color: #67715a;
    border-top: .5pt solid #d4dbcc;
    width: 100%;
    vertical-align: middle;
  }
}
* { box-sizing: border-box; }
html { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
body {
  margin: 0; font: 11pt/1.51 Arial,sans-serif; color: #242e28;
  overflow-wrap: anywhere; orphans: 2; widows: 2;
}
body:lang(he) { font-size: 11.5pt; }
h1,h2,h3,p,li,th,td,blockquote,pre {
  white-space: pre-wrap; text-align: start; margin: 0;
}
h1,h2,h3 { break-after: avoid; break-inside: avoid; text-wrap: balance; }
h1 {
  font: bold 26pt/1.2 Georgia,serif; color: #243829; letter-spacing: -.6pt;
  margin-bottom: 16pt; padding-bottom: 12pt; border-bottom: 1.5pt solid #768659;
}
h1[dir=rtl] { font-family: Arial,sans-serif; letter-spacing: normal; }
h2 { font: bold 16pt/1.25 Arial,sans-serif; margin: 18pt 0 7pt; color: #344c34; }
h3 { font: bold 12.5pt/1.32 Arial,sans-serif; margin: 13pt 0 5pt; color: #4d633e; }
h1+h2,h1+h3,h2+h3 { margin-top: 0; }
p { margin: 0 0 8.5pt; }
ul,ol { padding-inline-start: 19pt; margin: 6pt 0 11pt; }
li { padding-inline-start: 3pt; margin-bottom: 4pt; }
li::marker { color: #596e46; font-weight: bold; }
blockquote {
  background: #f4f6ef; border-inline-start: 2.5pt solid #81965e;
  margin: 11pt 0; padding: 8pt 13pt; color: #35482f;
}
code,pre { font: 9pt/1.5 Menlo,Consolas,monospace; tab-size: 4; }
code { border-radius: 3pt; background: #eef1eb; padding: 1pt 2.5pt; unicode-bidi: isolate; }
pre { background: #f2f4f2; padding: 10pt 12pt; margin: 10pt 0; }
pre code { padding: 0; background: transparent; }
table {
  width: 100%; table-layout: fixed; border-collapse: collapse;
  margin: 11pt 0 14pt; font-size: 10pt; line-height: 1.36;
}
thead { display: table-header-group; break-after: avoid; }
tr { break-inside: avoid; }
th,td { vertical-align: top; padding: 6pt 7pt; border-bottom: .5pt solid #d8dfd4; }
th { background: #3e563f; color: white; border: 0; }
tbody tr:nth-child(even) { background: #f3f6f0; }
.dense th,.dense td { padding: 4pt 3pt; font-size: 8.5pt; }
`

function html({title,blocks}){
  const dir=direction(title)
  const body=['<h1 dir="'+dir+'">'+escape(title)+'</h1>']
  let list
  for(const {kind,text,runs,rows} of blocks){
    const tag=tags.get(kind)
    const next=kind==='number'?'ol':kind==='bullet'?'ul':undefined
    const side=kind==='code'?'ltr':direction(text,dir)
    if(list!==next){
      if(list)body.push('</'+list+'>')
      if(next)body.push('<'+next+' dir="'+side+'">')
      list=next
    }
    if(tag==='table')body.push(table(rows,dir))
    else body.push('<'+tag+' dir="'+side+'">'+(runs?.length?runs.map(inline).join(''):escape(text))+'</'+tag+'>')
  }
  if(list)body.push('</'+list+'>')
  return '<!doctype html><html dir="'+dir+'" lang="'+(dir==='rtl'?'he':'en')+'"><head><meta charset="utf-8">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'+
    '<title>'+escape(title)+'</title><style>'+css+'</style></head><body>'+body.join('')+'</body></html>'
}

async function print(doc){
  const browser=await chromium.launch({
    channel:'chrome',headless:true,chromiumSandbox:true,timeout:8500,
    args:['--disable-background-networking','--disable-component-update','--disable-sync',
      '--disable-extensions','--disable-domain-reliability','--disable-quic','--dns-prefetch-disable',
      '--host-resolver-rules=MAP * ~NOTFOUND','--proxy-server=http://127.0.0.1:0',
      '--proxy-bypass-list=<-loopback>','--mute-audio']
  })
  try{
    const context=await browser.newContext({javaScriptEnabled:false,offline:true,acceptDownloads:false,
      serviceWorkers:'block',permissions:[]})
    await context.route('**/*',route=>route.abort())
    const page=await context.newPage()
    await page.setContent(html(doc),{waitUntil:'load',timeout:7000})
    const pdf=await page.pdf({printBackground:true,preferCSSPageSize:true,tagged:true,outline:true})
    check(pdf.length<=16777216)
    return pdf
  } finally {
    await browser.close()
  }
}

// The background login helper may die independently of this renderer.
// Keep its deadline and let Playwright close its browser on parent loss.
const background=process.env.SOULDEX_BACKGROUND_PDF==='1',parent=process.ppid
const guardian=background?setInterval(()=>{if(process.ppid!==parent)process.kill(process.pid,'SIGTERM')},100).unref():undefined
const deadline=background?setTimeout(()=>process.kill(process.pid,'SIGTERM'),20000).unref():undefined
read().then(print).then(buffer=>process.stdout.write(buffer)).catch(()=>{process.exitCode=1}).finally(()=>{clearInterval(guardian);clearTimeout(deadline)})
