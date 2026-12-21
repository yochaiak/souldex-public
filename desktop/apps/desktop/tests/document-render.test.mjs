import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync,readFileSync} from 'node:fs'
import {test} from 'node:test'

const desktop=new URL('../',import.meta.url)
const script=name=>readFileSync(new URL('scripts/'+name,desktop),'utf8')
const python=existsSync('/opt/homebrew/bin/python3.14')?'/opt/homebrew/bin/python3.14':'python3'
const jobs={
  word:[python,['-IBS','-c',script('write-document.py')],'/'],
  pdf:[process.execPath,['-e',script('print-document.cjs')],desktop],
}
function render(format,data,accepted=true){
  const [cmd,args,cwd]=jobs[format]
  const result=spawnSync(cmd,args,{cwd,input:JSON.stringify(data),timeout:20000,maxBuffer:16*1024*1024})
  assert.ifError(result.error)
  assert.equal(result.status,accepted?0:1,result.stderr.toString())
  if(!accepted)assert.equal(result.stdout.length,0)
  return result.stdout
}

const original={
  title:'מסלול שירות · Q4',
  blocks:[
    {kind:'heading',text:'סדר הפעולות'},
    {kind:'paragraph',text:'בדיקת A & B עם צוות התמיכה',runs:[
      {text:'בדיקת '},{text:'A & B',bold:true},{text:' עם צוות התמיכה',italic:true}
    ]},
    {kind:'bullet',text:'הפצה ראשונה'},
    {kind:'bullet',text:'אימות מסירה'},
    {kind:'number',text:'Open the queue.'},
    {kind:'number',text:'Close the ticket.'},
    {kind:'quote',text:'Stay on the page.'},
    {kind:'table',text:'',rows:[['רכיב','אחראי'],['מענה טלפוני','Dana Cohen']]},
    {kind:'subheading',text:'Code review'},
    {kind:'paragraph',text:'Read test()',runs:[{text:'Read '},{text:'test()',code:true}]},
    {kind:'code',text:'<script>alert(17)</script>\n\tready = count < 4 && active'},
  ]
}

test('editable Word file reopens as a complete internal OOXML package with literal text',()=>{
  const bytes=render('word',original)
  const inspect=String.raw`
from io import BytesIO
from zipfile import ZipFile
from xml.etree.ElementTree import fromstring
import sys
w='{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
z=ZipFile(BytesIO(sys.stdin.buffer.read()))
assert z.testzip() is None and len(z.namelist())==7
parts={name:fromstring(z.read(name)) for name in z.namelist()}
for part in ['_rels/.rels','word/_rels/document.xml.rels']:
    for link in parts[part]:
        assert 'TargetMode' not in link.attrib
        assert ('word/' if part.startswith('word/') else '') + link.attrib['Target'] in parts
doc=parts['word/document.xml']
assert len(list(doc.iter(w+'tblHeader')))==1 and len(list(doc.iter(w+'tc')))==4
assert len(list(doc.iter(w+'numPr')))==4
assert list(parts['word/styles.xml'].iter(w+'keepNext'))
assert list(parts['word/footer1.xml'].iter(w+'fldSimple'))[0].get(w+'instr')=='PAGE'
for feature in ['bidi','bidiVisual','rtl','b','i','br','tab']:
    assert list(doc.iter(w+feature))
assert not list(doc.iter('script'))
print(' '.join(t.text for t in doc.iter(w+'t')))
`
  // Use the system parser to verify the package independently of the writer.
  const reader=existsSync('/usr/bin/python3')?'/usr/bin/python3':python
  const check=spawnSync(reader,['-IBS','-c',inspect],{cwd:'/',input:bytes})
  assert.equal(check.status,0,check.stderr.toString())
  const text=check.stdout.toString()
  for(const s of [original.title,'A & B','מענה טלפוני','Dana Cohen','<script>alert(17)</script>']){
    assert.ok(text.includes(s))
  }
  if(process.platform==='darwin'){
    const opened=spawnSync('/usr/bin/textutil',['-stdin','-format','docx','-convert','txt','-stdout'],{input:bytes})
    assert.equal(opened.status,0)
    assert.ok(opened.stdout.toString().includes(original.blocks[1].text))
  }
})

const chrome=process.platform!=='darwin' || existsSync('/Applications/Google Chrome.app')
test('Chrome exports tagged static PDF with paginated tables and escaped code',{skip:!chrome},()=>{
  const table={kind:'table',text:'',rows:[['Counter','Item'],
    ...Array.from({length:95},(_,i)=>[String(i),'Cell '+i])]}
  const data=render('pdf',{...original,blocks:[...original.blocks,table]})
  assert.equal(data.subarray(0,5).toString(),'%PDF-')
  assert.ok(data.subarray(-16).toString().includes('%%EOF'))
  assert.ok(data.includes('/StructTreeRoot'))
  assert.equal(data.includes('/JavaScript'),false)
  const inspect=spawnSync('pdftotext',['-layout','-','-'],{input:data})
  if(inspect.error?.code==='ENOENT')return
  assert.equal(inspect.status,0)
  const text=inspect.stdout.toString()
  assert.ok(text.includes('<script>alert(17)</script>'))
  assert.ok(text.includes('Dana Cohen'))
  assert.ok(text.includes('Cell 94'))
  assert.ok(text.split('Counter').length>=3)
})

test('both renderers reject malformed runs, tables, controls and injected fields before rendering',()=>{
  for(const format of Object.keys(jobs)){
    for(const block of [
      {kind:'paragraph',text:'visible',runs:[{text:'different'}]},
      {kind:'table',text:'',rows:[['one'],['two','three']]},
      {kind:'code',text:'invalid\u0000text'},
      {kind:'paragraph',text:'one',html:'<b>two</b>'},
    ])render(format,{title:'A',blocks:[block]},false)
  }
})
