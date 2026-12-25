import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync,readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'

const desktop=new URL('../',import.meta.url)
const library=fileURLToPath(new URL('../../.private/office-1',desktop))
const python='/opt/homebrew/bin/python3.11'
const ready=existsSync(python)&&existsSync(library+'/lxml')
const script=name=>readFileSync(new URL('scripts/'+name,desktop),'utf8')
const editProgram=['read-office.py','extract-docx.py','edit-office.py'].map(script).join('\n')
const sandbox=['/usr/bin/sandbox-exec','-p','(version 1)(allow default)(deny network*)(deny file-write*)(deny process-fork)']
function run(args,input=Buffer.alloc(0),status=0,isolated=false){
  const [bin,...rest]=[...(isolated?sandbox:[]),python,'-IBS','-c',...args]
  const result=spawnSync(bin,rest,{cwd:'/',input,timeout:15000,maxBuffer:16*1024*1024})
  assert.ifError(result.error)
  assert.equal(result.status,status,result.stderr.toString())
  if(status)assert.equal(result.stdout.length,0)
  return result.stdout
}
function edit(kind,source,change,status=0){
  return run([editProgram,library,kind],JSON.stringify(change)+'\n'+source.toString('base64'),status,true)
}
const helpers=String.raw`
import io, sys, zipfile, json
from xml.etree import ElementTree as ET
sys.path.append(sys.argv[1])
def unpack(raw):
    with zipfile.ZipFile(io.BytesIO(raw)) as package:
        assert package.testzip() is None
        return {name:package.read(name) for name in package.namelist()}
def rewrite(parts):
    stream=io.BytesIO()
    with zipfile.ZipFile(stream,'w',zipfile.ZIP_DEFLATED) as out:
        for name,data in parts.items():out.writestr(name,data)
    sys.stdout.buffer.write(stream.getvalue())
raw=sys.stdin.buffer.read()
`
const check=(code,bytes)=>run([helpers+code,library],bytes)
const generated=kind=>run([script(kind==='docx'?'write-document.py':'write-office.py'),library,kind],
  JSON.stringify({title:'Demo',blocks:[
    {kind:'heading',text:'Results'},
    {kind:'paragraph',text:'Demo update',runs:[{text:'Demo ',bold:true},{text:'update',italic:true}]},
    {kind:'table',text:'',rows:[['Label','Amount'],['Demo','5'],['Demo','3']]}
  ]}))

function readOffice(kind,raw){
  const reader=script('read-office.py')
  const args=kind==='docx'?[reader+'\n'+script('extract-docx.py')]:[reader,kind]
  const ends=[]
  const sections=run(args,raw).toString().split('\0').map(section=>{
    const boundary=kind==='pptx'?section.indexOf('\x01'):-1
    const trim=text=>text.replace(/^\n+|\n+$/gu,'')
    if(boundary<0){ends.push(null);return trim(section)}
    const body=trim(section.slice(0,boundary)),chart=trim(section.slice(boundary+1))
    ends.push(body.length)
    return body?body+'\n\n'+chart:chart
  })
  return {bytes:raw.length,sections,...(ends.some(end=>end!==null)?{pptxBodyEnds:ends}:{})}
}

test('Excel preserves styles, formulas, chart links and other sheets without publishing stale caches',{skip:!ready},()=>{
  const data=generated('xlsx')
  const numeric={sheet:1,address:'B4',numeric:true,value:'125.75'}
  const result=edit('xlsx',data,numeric)
  check(String.raw`
from openpyxl import load_workbook
book=load_workbook(io.BytesIO(raw))
sheet=book.worksheets[0]
assert sheet['B4'].value==125.75
assert sheet['B4'].number_format==sheet['B5'].number_format
assert sheet['B9'].value=='=SUM(B4:B5)'
assert len(sheet._charts)==1 and sheet._charts[0].series[0].val.numRef.f.endswith('!$B$4:$B$5')
assert float(sheet._charts[0].series[0].val.numRef.numCache.pt[0].v)==125.75
assert book.calculation.forceFullCalc and book.calculation.fullCalcOnLoad
assert load_workbook(io.BytesIO(raw),data_only=True).worksheets[0]['B9'].value is None
`,result)
  const literal=edit('xlsx',data,{sheet:1,address:'A4',numeric:false,value:'=A1&"<שלום>"'})
  check(String.raw`
from openpyxl import load_workbook
s=load_workbook(io.BytesIO(raw)).worksheets[0]
assert s['A4'].value=='=A1&"<שלום>"' and s['A4'].data_type=='s'
assert s['A5'].value=='Demo' and s['B4'].value==5 and s['B9'].value=='=SUM(B4:B5)'
`,literal)
  const percent=edit('xlsx',data,{...numeric,value:'27.5%'})
  check(String.raw`
from openpyxl import load_workbook
s=load_workbook(io.BytesIO(raw)).worksheets[0]
assert s['B4'].value==.275 and s['B4'].number_format.endswith('%')
assert not s['B5'].number_format.endswith('%')
`,percent)
  for(const changed of [{value:'1e309'},{value:'=1+1'},{address:'A1',sheet:undefined},{address:'B55555'},
    {value:'5'},{address:'A3',sheet:0},{unknown:true}])edit('xlsx',data,{...numeric,...changed},20)
  edit('xlsx',data,{...numeric,address:'B9'},23)
})

test('PowerPoint changes the selected slide across runs and preserves images and hidden shapes',{skip:!ready},()=>{
  const source=check(String.raw`
from pptx import Presentation
from pptx.util import Inches
from PIL import Image
p=Presentation()
for i in range(2):
    slide=p.slides.add_slide(p.slide_layouts[6])
    box=slide.shapes.add_textbox(Inches(1), Inches(1), Inches(6), Inches(1))
    para=box.text_frame.paragraphs[0]
    a=para.add_run()
    a.text='A cat c'
    a.font.bold=True
    b=para.add_run()
    b.text='at end'
    b.font.italic=True
    hidden=slide.shapes.add_textbox(Inches(1), Inches(3), Inches(6), Inches(1))
    hidden.text='cat'
    hidden._element.nvSpPr.cNvPr.set('hidden','1')
    pic=io.BytesIO()
    Image.new('RGB',(20,10),'green').save(pic,format='PNG')
    slide.shapes.add_picture(pic, Inches(1), Inches(4))
buf=io.BytesIO()
p.save(buf)
sys.stdout.buffer.write(buf.getvalue())
`)
  const result=edit('pptx',source,{find:'cat',value:'חתול & <dog>',slide:2})
  check(String.raw`
from pptx import Presentation
from base64 import b64decode
old,raw=map(b64decode,json.loads(raw))
original,changed=unpack(old),unpack(raw)
assert original.keys()==changed.keys()
assert {k for k in original if original[k]!=changed[k]}=={'ppt/slides/slide2.xml'}
p=Presentation(io.BytesIO(raw))
assert p.slides[0].shapes[0].text=='A cat cat end'
assert p.slides[1].shapes[0].text=='A חתול & <dog> חתול & <dog> end'
assert p.slides[1].shapes[1].text=='cat'
runs=p.slides[1].shapes[0].text_frame.paragraphs[0].runs
assert runs[0].font.bold and runs[1].font.italic
`,JSON.stringify([source,result].map(b=>b.toString('base64'))))
  edit('pptx',source,{find:'cat',value:'dog',slide:3},20)
  edit('pptx',source,{find:'unseen',value:'cat'},20)
  edit('pptx',generated('pptx'),{find:'Demo',value:'Done'})
})

test('PowerPoint reads visible saved chart caches in slide order and keeps chart data out of literal text revisions',{skip:!ready},()=>{
  const source=check(String.raw`
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.util import Inches
p=Presentation()
def chart(slide, name, labels, vals):
    data=CategoryChartData()
    data.categories=labels
    data.add_series(name,vals)
    return slide.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(1), Inches(2), Inches(6), Inches(4), data)
slide=p.slides.add_slide(p.slide_layouts[6])
box=slide.shapes.add_textbox(Inches(1), Inches(1), Inches(6), Inches(1))
box.text='North 🧪 report'
chart(slide,'Orders',['North','דרום','North'],[12.5,None,-3.25])
hidden=chart(slide,'Hidden chart',['Secret category'],[999999])
hidden._element.nvGraphicFramePr.cNvPr.set('hidden','1')
slide=p.slides.add_slide(p.slide_layouts[6])
chart(slide,'Second',['East'],[7])
slide=p.slides.add_slide(p.slide_layouts[6])
chart(slide,'Hidden slide',['secret'],[888888])
slide._element.set('show','0')
stream=io.BytesIO()
p.save(stream)
sys.stdout.buffer.write(stream.getvalue())
`)
  const evidence=readOffice('pptx',source)
  assert.deepEqual(evidence.pptxBodyEnds,['North 🧪 report'.length,0,null])
  assert.match(evidence.sections[0],/Series 1 \(bar chart\): "Orders"/)
  assert.match(evidence.sections[0],/Point 1, category "North": 12\.5/)
  assert.match(evidence.sections[0],/Point 2, category "דרום": unavailable/)
  assert.match(evidence.sections[0],/Point 3, category "North": -3\.25/)
  assert.match(evidence.sections[1],/category "East": 7(?:\.0)?$/)
  assert.equal(evidence.sections[2],'')
  assert.doesNotMatch(evidence.sections.join(' '),/999999|888888|Secret category|Hidden chart|Hidden slide|Sheet1!/)
  const changed=edit('pptx',source,{slide:1,find:'North',value:'West'})
  const after=readOffice('pptx',changed)
  assert.match(after.sections[0],/^West 🧪 report/)
  assert.equal(after.sections[0].slice(after.pptxBodyEnds[0]),evidence.sections[0].slice(evidence.pptxBodyEnds[0]))
  check(String.raw`
from base64 import b64decode
old,new=map(b64decode,json.loads(raw))
original,updated=unpack(old),unpack(new)
assert {n for n in original if original[n]!=updated[n]}=={'ppt/slides/slide1.xml'}
`,JSON.stringify([source,changed].map(b=>b.toString('base64'))))
  edit('pptx',source,{slide:1,find:'Orders',value:'New series'},20)
  const unsafe=check(String.raw`
parts=unpack(raw)
book_path=next(n for n in parts if n.startswith('ppt/embeddings/') and n.endswith('.xlsx'))
book=unpack(parts[book_path])
path='xl/worksheets/sheet1.xml'
root=ET.fromstring(book[path])
cell=root.find('.//{*}c')
ns=root.tag.split('}')[0]+'}'
ET.SubElement(cell,ns+'f').text='WEBSERVICE("https://invalid.invalid/never-fetch")'
book[path]=ET.tostring(root)
stream=io.BytesIO()
with zipfile.ZipFile(stream,'w',zipfile.ZIP_DEFLATED) as out:
    for name,data in book.items():out.writestr(name,data)
parts[book_path]=stream.getvalue()
rewrite(parts)
`,source)
  edit('pptx',unsafe,{slide:1,find:'North',value:'West'},23)
  const orphan=check(String.raw`
parts=unpack(raw)
book=next(data for name,data in parts.items() if name.startswith('ppt/embeddings/') and name.endswith('.xlsx'))
parts['ppt/embeddings/Unrelated.xlsx']=book
rewrite(parts)
`,source)
  edit('pptx',orphan,{slide:1,find:'North',value:'West'},23)
  const ambiguous=check(String.raw`
parts=unpack(raw)
path='ppt/charts/chart1.xml'
root=ET.fromstring(parts[path])
points=root.findall('.//{*}numCache/{*}pt')
assert len(points)>=2
points[1].set('idx',points[0].get('idx'))
parts[path]=ET.tostring(root)
rewrite(parts)
`,source)
  const invalid=readOffice('pptx',ambiguous)
  assert.match(invalid.sections[0],/Cached category\/value data unavailable/)
  assert.doesNotMatch(invalid.sections[0],/12\.5|-3\.25/)
  assert.match(invalid.sections[1],/category "East": 7/)
})

test('Word replaces visible text across styled runs without altering other paragraphs and table cells',{skip:!ready},()=>{
  const source=generated('docx')
  const result=edit('docx',source,{find:'Demo update',value:'עדכון & בדיקה'})
  check(String.raw`
doc=ET.fromstring(unpack(raw)['word/document.xml'])
assert len(doc.findall('.//{*}tbl'))==1
assert len(doc.findall('.//{*}i'))>=1
assert any(n.text=='עדכון & בדיקה' for n in doc.findall('.//{*}t'))
`,result)
  const targeted=edit('docx',source,{find:'Demo',value:'Corrected',paragraph:3})
  check(String.raw`
doc=ET.fromstring(unpack(raw)['word/document.xml'])
text=''.join(doc.itertext())
assert text.count('Demo')==3 and 'Corrected update' in text
`,targeted)
  edit('docx',source,{find:'update',value:'update'},20)
  edit('docx',source,{find:'update',value:'modified',paragraph:2},20)
})

test('words next to a corrected name keep their own formatting',{skip:!ready},()=>{
  // "Demo " is bold and "update" is italic.
  for(const [find,value,runs] of [
    ['Demo update','Trial update',[['Trial ',true,false],['update',false,true]]],
    ['Demo update','Demo change',[['Demo ',true,false],['change',false,true]]],
    // Half a word is no reason to split it: the new word takes the formatting of the old one.
    ['Demo update','Demonstration',[['Demonstration',true,false],['',false,true]]],
    ['Demo update','A demo',[['A demo',true,false],['',false,true]]]
  ])assert.deepEqual(JSON.parse(check(String.raw`
document=ET.fromstring(unpack(raw)['word/document.xml'])
w=document.tag[:-len('document')]
found=[p for p in document.iter(w+'p') if any(r.find(w+'rPr/'+w+'i') is not None for r in p.iter(w+'r'))]
print(json.dumps([[''.join(t.text or '' for t in r.iter(w+'t')),r.find(w+'rPr/'+w+'b') is not None,r.find(w+'rPr/'+w+'i') is not None] for r in found[0].iter(w+'r')]))
`,edit('docx',generated('docx'),{find,value})).toString()),runs,value)
})

test('Word and PowerPoint apply disjoint text replacements atomically to original contents',{skip:!ready},()=>{
  for(const kind of ['docx','pptx']){
    const source=generated(kind)
    const changes={replacements:[{find:'Demo',value:'update'},{find:'update',value:'Confirmed'}]}
    const result=edit(kind,source,changes)
    check(String.raw`
from base64 import b64decode
before,after,kind=json.loads(raw)
old,new=map(unpack,map(b64decode,(before,after)))
assert old.keys()==new.keys()
changed={name for name in old if old[name]!=new[name]}
if kind=='docx':
    assert changed=={'word/document.xml'}
else:
    assert changed and all(n.startswith('ppt/slides/slide') and n.endswith('.xml') for n in changed)
visible=' '.join(''.join(ET.fromstring(new[name]).itertext()) for name in changed)
assert 'update Confirmed' in visible and 'Demo update' not in visible
`,JSON.stringify([source.toString('base64'),result.toString('base64'),kind]))
    for(const second of [{find:'Demo update',value:'Overlap'},{find:'Absent',value:'Missing'},
      {find:'Demo',value:'Duplicate'},{find:'update',value:'update'}])
      edit(kind,source,{replacements:[changes.replacements[0],second]},20)
    edit(kind,source,{replacements:[changes.replacements[0]]},20)
  }
})

test('unsafe and unsupported packages produce no edited bytes, with distinct failure codes',{skip:!ready},()=>{
  const clean=generated('xlsx')
  const patch={sheet:1,address:'B4',numeric:true,value:'77'}
  for(const [code,status] of [
    ["parts['xl/vbaProject.bin']=b'project'",20],
    ["parts['xl/worksheets/sheet2.xml']=b'<!DOCTYPE x><x/>'",20],
    ["parts['_xmlsignatures/sig1.xml']=b'<Signature/>'",23],
    ["parts['xl/worksheets/sheet1.xml']=parts['xl/worksheets/sheet1.xml'].replace(b'SUM(B4:B5)',b'WEBSERVICE(&quot;https://example.org&quot;)')",23],
    [String.raw`parts['_rels/.rels']=parts['_rels/.rels'].replace(b'</Relationships>',b'<Relationship Id="remote" TargetMode="External" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.org"/></Relationships>')`,23],
    [String.raw`parts['_rels/.rels']=parts['_rels/.rels'].replace(b'</Relationships>',b'<Relationship Id="remote" TargetMode="External" Type="image" Target="https://example.org"/></Relationships>')`,20],
    [String.raw`parts['xl/worksheets/sheet1.xml']=parts['xl/worksheets/sheet1.xml'].replace(b'<row r="4"',b'<row hidden="1" r="4"')`,20]
  ]){
    const changed=check("parts=unpack(raw)\n"+code+"\nrewrite(parts)",clean)
    edit('xlsx',changed,patch,status)
  }
  edit('xlsx',clean.subarray(0,-3),patch,20)
})

const namedWorkbook=()=>check(String.raw`
import xlsxwriter
out=io.BytesIO()
book=xlsxwriter.Workbook(out,{'in_memory':True})
style=book.add_format({'bold':True})
for i,name in enumerate(('Budget FY 2026','Private','תקציב 2026')):
    tab=book.add_worksheet(name)
    if i==1:tab.hide()
    tab.write_row(0,0,['Label','Amount','Double'])
    tab.write(1,0,'Demo',style)
    tab.write_number(1,1,i+5,style)
    tab.write_formula(1,2,'=B2*2',None,(i+5)*2)
book.close()
sys.stdout.buffer.write(out.getvalue())
`)

test('Excel applies a complete multi-cell transaction, keeps shared styles and formula/chart references',{skip:!ready},()=>{
  const source=generated('xlsx')
  const changes={cells:[
    {sheet:1,address:'B4',numeric:true,value:'27.5%'},
    {sheet:1,address:'B5',numeric:true,value:'40.25%'},
    {sheet:1,address:'A4',numeric:false,value:'First; and =A1'},
    {sheet:1,address:'A5',numeric:false,value:'Second'}
  ]}
  const edited=edit('xlsx',source,changes)
  check(String.raw`
from openpyxl import load_workbook
from base64 import b64decode
before,after=map(b64decode,json.loads(raw))
original,changed=unpack(before),unpack(after)
assert original.keys()==changed.keys()
assert {name for name in original if original[name]!=changed[name]} <= {
    'xl/worksheets/sheet1.xml','xl/styles.xml','xl/sharedStrings.xml','xl/workbook.xml','xl/charts/chart1.xml'}
book=load_workbook(io.BytesIO(after))
sheet=book.worksheets[0]
assert sheet['B4'].value==.275 and sheet['B5'].value==.4025
assert sheet['B4'].number_format.endswith('%') and sheet['B5'].number_format.endswith('%')
assert sheet['A4'].value=='First; and =A1' and sheet['A4'].data_type=='s'
assert sheet['A5'].value=='Second' and sheet['A5'].data_type=='s'
assert sheet['B9'].value=='=SUM(B4:B5)'
assert len(sheet._charts)==1 and sheet._charts[0].series[0].val.numRef.f.endswith('!$B$4:$B$5')
assert [float(p.v) for p in sheet._charts[0].series[0].val.numRef.numCache.pt]==[.275,.4025]
assert book.calculation.forceFullCalc and book.calculation.fullCalcOnLoad
assert load_workbook(io.BytesIO(after),data_only=True).worksheets[0]['B9'].value is None
`,JSON.stringify([source,edited].map(b=>b.toString('base64'))))
  const multi=namedWorkbook()
  const edits={cells:[{sheet:1,address:'B2',numeric:true,value:'17'},
    {sheet:3,address:'B2',numeric:true,value:'42'},
    {sheet:3,address:'A2',numeric:false,value:'=A1 & test'}]}
  const result=edit('xlsx',multi,edits)
  check(String.raw`
from openpyxl import load_workbook
from base64 import b64decode
old,new=map(b64decode,json.loads(raw))
before,after=[load_workbook(io.BytesIO(data)) for data in (old,new)]
assert after.sheetnames==before.sheetnames
assert after.worksheets[1].sheet_state=='hidden'
targets={(0,'B2'):17,(2,'B2'):42,(2,'A2'):'=A1 & test'}
for i,tab in enumerate(after.worksheets):
    for address in ('A1','B1','C1','A2','B2','C2'):
        original=before.worksheets[i][address]
        assert tab[address].value==targets.get((i,address),original.value)
        assert tab[address].style_id==original.style_id
    assert tab['C2'].value=='=B2*2'
assert load_workbook(io.BytesIO(new),data_only=True).worksheets[2]['C2'].value is None
`,JSON.stringify([multi,result].map(b=>b.toString('base64'))))
  const first=edits.cells[0]
  for(const [second,status] of [
    [{...first,value:'99'},20], // duplicate physical cell
    [{...first,sheet:undefined,value:'99'},20], // ambiguous across two tabs
    [{...first,sheet:2},20], // hidden target
    [{...first,address:'B20000'},20], // missing target
    [{...first,address:'C2'},23], // formula target
    [{...first,sheet:3,value:'1234567890123456'},23], // second assignment cannot be represented
    [{...first,sheet:3,path:'/tmp'},20], // typed boundary
  ])edit('xlsx',multi,{cells:[first,second]},status)
  edit('xlsx',multi,{cells:[first]},20)
  edit('xlsx',multi,{cells:Array.from({length:17},()=>first)},20)
  edit('xlsx',multi,{cells:[first,edits.cells[1]],extra:true},20)
})

test('the native editor rejects duplicate or direction-controlled worksheet names',{skip:!ready},()=>{
  const source=namedWorkbook()
  for(const title of ['Budget FY 2026','Private\u202e']){
    const altered=check("parts=unpack(raw)\nparts['xl/workbook.xml']=parts['xl/workbook.xml'].replace(b'Private',"+
      JSON.stringify(title)+".encode())\nrewrite(parts)",source)
    edit('xlsx',altered,{sheet:1,address:'B2',numeric:true,value:'42'},20)
  }
})

test('the attachment and chat path sends authored literal edits and verifies the saved copy without inference',
  {skip:!ready},async t=>{
    const {rolldown}=await import('rolldown')
    const bundle=await rolldown({input:'office',platform:'node',plugins:[{
      name:'office-transport',
      resolveId(id){if(id==='office'||id==='@tauri-apps/api/core')return '\0'+id},
      load(id){
        if(id==='\0office')return ['agent','files','writingRun','officeImport','runtime'].map(name=>
          'export * from '+JSON.stringify(fileURLToPath(new URL('src/chat/'+name+'.ts',desktop)))).join('\n')
        if(id==='\0@tauri-apps/api/core')return 'export class Channel{}; export const invoke=(...args)=>globalThis.officeJob(...args)'
      }
    }]})
    const {output}=await bundle.generate({format:'es'})
    await bundle.close()
    const {execute,canExport,officeRevision,readFiles,officeData,outbound,requestKind,alternateCopy,publish}=await import('data:text/javascript;base64,'+
      Buffer.from(output[0].code+'\n//# sourceURL=office.mjs').toString('base64'))
    t.after(()=>{delete globalThis.officeJob})
    let calls=[],failure,editedBytes
    const saved=new Map()
    function readSaved(message,version,hash){
      const file=saved.get(message.id+'|'+version)
      if(!file||file.hash!==hash||file.format!==message.format)throw Error('studio_office_source')
      return file.bytes
    }
    globalThis.officeJob=async(cmd,{message})=>{
      assert.equal(cmd,'studio')
      calls.push(message.op)
      if(message.op==='read_document'||message.op==='read_saved_office'){
        const raw=message.op==='read_document'?Buffer.from(message.data,'base64'):readSaved(message,message.version,message.hash)
        return readOffice(message.format,raw)
      }
      if(message.op==='verify_document')return {matches:message.hash==='a'.repeat(64)}
      if(message.op==='edit_office'||message.op==='edit_saved_office'){
        if(failure)throw Error(failure)
        const raw=message.op==='edit_office'?Buffer.from(message.data,'base64'):readSaved(message,message.sourceVersion,message.sourceHash)
        const result=edit(message.format,raw,message.edit)
        editedBytes=result
        saved.set(message.id+'|'+message.version,{hash:'a'.repeat(64),format:message.format,bytes:result})
        return {bytes:result.length,hash:'a'.repeat(64),name:'Copy.'+message.format}
      }
      assert.equal(message.op,'write_document')
      return {bytes:10,hash:'a'.repeat(64),name:'Text.'+message.format}
    }
    for(const [kind,content,locale,named] of [
      ['xlsx','Set B4 to 22 on sheet 1','en'],
      ['xlsx','Please set B2 to 22 on sheet "Budget FY 2026"','en',true],
      ['xlsx','שנה את תא A2 בגיליון ״תקציב 2026״ ל־״=1+1״','he',true],
      ['pptx','החלף את ״Demo״ ב־״תיקון״ בשקופית 2','he'],
      ['docx','Replace "Demo update" with "Approved" in paragraph 3','en'],
      ['docx','החלף את ״Demo״ ב־״תיקון״ בפסקה 4','he']
    ]){
      failure=undefined
      calls=[]
      const original=named?namedWorkbook():generated(kind)
      const upload=new File([original],'Report.'+kind)
      const {items}=await readFiles([upload],[],{})
      assert.equal(items.length,1)
      assert.equal(officeData(items[0]),original.toString('base64'))
      assert.equal(officeData(structuredClone(items)[0]),undefined)
      assert.equal(officeRevision(content,items),kind)
      assert.equal(canExport(undefined,content,items),true)
      const state={id:crypto.randomUUID(),messages:[{id:crypto.randomUUID(),role:'user',attachments:items,
        content,localOnly:true}],versions:[]}
      const ask=()=>execute(state,locale,{signal:new AbortController().signal,phase(){},delta(){}})
      const answer=await ask()
      assert.equal(answer.inputTokens+answer.outputTokens,0)
      assert.equal(answer.writing?.name,'Copy.'+kind)
      assert.deepEqual(calls,['read_document','edit_office','verify_document'])
      if(named){
        assert.equal(officeData(items[0]),original.toString('base64'))
        check(String.raw`
from openpyxl import load_workbook
from base64 import b64decode
before,after,locale=json.loads(raw)
books=[load_workbook(io.BytesIO(b64decode(data))) for data in (before,after)]
assert books[0].sheetnames==books[1].sheetnames==['Budget FY 2026','Private','תקציב 2026']
target=(0,'B2',22) if locale=='en' else (2,'A2','=1+1')
for index,tab in enumerate(books[1].worksheets):
    prior=books[0].worksheets[index]
    assert tab.sheet_state==prior.sheet_state==('hidden' if index==1 else 'visible')
    for key in ('A1','B1','C1','A2','B2','C2'):
        expected=target[2] if (index,key)==target[:2] else prior[key].value
        assert tab[key].value==expected and tab[key].style_id==prior[key].style_id
        assert tab[key].data_type==prior[key].data_type
    assert tab['C2'].value=='=B2*2'
`,JSON.stringify([original.toString('base64'),editedBytes.toString('base64'),locale]))
        calls=[]
        state.messages[0].content=locale==='he'?'שנה את תא A2 בגיליון ״חסר״ ל־7':'Set B2 to 12 on sheet "Private"'
        assert.equal(canExport(undefined,state.messages[0].content,items),false)
        await assert.rejects(ask(),/writing_unchanged/)
        assert.deepEqual(calls,[])
      }
      if(kind==='docx'){
        assert.match(answer.content,/Word/)
        assert.equal(officeRevision('Explain how to replace "Demo" with "Done"',items),undefined)
        assert.equal(officeRevision('Replace "Demo" with "Done" on slide 1',items),undefined)
        failure='studio_document_render'
        calls=[]
        await assert.rejects(ask(),/studio_document_render/)
        assert.deepEqual(calls,['edit_office'])
        failure='studio_office_copy'
        calls=[]
        const fallback=await ask()
        assert.equal(fallback.writing.name,'Text.docx')
        assert.match(fallback.content,/text copy|עותק של הטקסט/)
        assert.deepEqual(calls,['edit_office','write_document','verify_document'])
      }
    }
    failure=undefined
    calls=[]
    const original=namedWorkbook()
    const {items}=await readFiles([new File([original],'Budget.xlsx')],[],{})
    const batch='Set B2 to 23 on sheet "Budget FY 2026"; set A2 to "Confirmed" on sheet "תקציב 2026"'
    const state={id:crypto.randomUUID(),messages:[{id:crypto.randomUUID(),role:'user',attachments:items,content:batch,localOnly:true}],versions:[]}
    const ask=()=>execute(state,'en',{signal:new AbortController().signal,phase(){},delta(){}})
    assert.equal(canExport(undefined,batch,items),true)
    const done=await ask()
    assert.equal(done.inputTokens+done.outputTokens,0)
    assert.equal(done.writing.name,'Copy.xlsx')
    assert.match(done.content,/2 cells in one verified workbook copy/)
    assert.deepEqual(calls,['read_document','edit_office','verify_document'])
    check(String.raw`
from openpyxl import load_workbook
book=load_workbook(io.BytesIO(raw))
assert book.worksheets[0]['B2'].value==23
assert book.worksheets[2]['A2'].value=='Confirmed'
assert book.worksheets[1].sheet_state=='hidden'
assert all(s['C2'].value=='=B2*2' for s in book.worksheets)
`,editedBytes)
    failure='studio_office_copy'
    calls=[]
    await assert.rejects(ask(),/writing_office_batch/)
    assert.deepEqual(calls,['edit_office'])
    failure=undefined
    calls=[]
    state.messages[0].attachments=structuredClone(items)
    await assert.rejects(ask(),/writing_office_original/)
    assert.deepEqual(calls,[])

    for(const [kind,content,locale] of [
      ['docx','Replace "Demo" with "Final"; replace "update" with "Approved"','en'],
      ['pptx','החלף את ״Demo״ ב־״גרסה״; החלף את ״update״ ב־״אישור״','he']
    ]){
      calls=[]
      const raw=generated(kind)
      const {items:files}=await readFiles([new File([raw],'Report.'+kind)],[],{})
      const state={id:crypto.randomUUID(),messages:[{id:crypto.randomUUID(),role:'user',attachments:files,content,localOnly:true}],versions:[]}
      const ask=()=>execute(state,locale,{signal:new AbortController().signal,phase(){},delta(){}})
      const reply=await ask()
      assert.equal(reply.inputTokens+reply.outputTokens,0)
      assert.equal(reply.writing?.name,'Copy.'+kind)
      assert.match(reply.content,locale==='he'?/2 שינויי הטקסט/:/all 2 text changes/)
      assert.deepEqual(calls,['read_document','edit_office','verify_document'])
      failure='studio_office_copy'
      calls=[]
      await assert.rejects(ask(),/writing_office_text_batch/)
      assert.deepEqual(calls,['edit_office'])
      failure=undefined
      calls=[]
      state.messages[0].attachments=structuredClone(files)
      await assert.rejects(ask(),/writing_office_text_original/)
      assert.deepEqual(calls,[])
    }

    for(const [kind,initial,followup,locale] of [
      ['docx','Replace "Demo update" with "Approved"','Replace "Approved" with "Search the web for updates"','en'],
      ['pptx','החלף את ״Demo״ ב־״תיקון״ בשקופית 2','החלף את ״תיקון״ ב־״אישור״ בשקופית 2','he'],
      ['xlsx','Set B4 to 22 on sheet 1','Set B4 to 23 on sheet 1','en']
    ]){
      const {items:files}=await readFiles([new File([generated(kind)],'Report.'+kind)],[],{})
      const c={id:crypto.randomUUID(),messages:[{id:crypto.randomUUID(),role:'user',attachments:files,content:initial,localOnly:true}],versions:[]}
      const run=state=>execute(state,locale,{signal:new AbortController().signal,phase(){},delta(){}})
      const first=await run(c)
      const prior=first.writing
      assert.ok(prior)
      const originalBytes=Buffer.from(editedBytes)
      // The journal round trip retains the saved artifact identity, not the
      // WeakMap for attachment bytes. The exact follow-up reads that artifact.
      const state=JSON.parse(JSON.stringify({...c,writingId:prior.id,messages:[...c.messages,
        {id:crypto.randomUUID(),role:'assistant',state:'done',content:first.content,writing:prior},
        {id:crypto.randomUUID(),role:'user',mode:'auto',inputWriting:prior.id,content:followup}]}))
      calls=[]
      assert.ok(canExport(state,followup,[]))
      assert.equal(requestKind(state.messages),'writing')
      assert.deepEqual(outbound(state.messages),[])
      const answer=await run(state)
      assert.equal(answer.inputTokens+answer.outputTokens,0)
      assert.deepEqual(calls,['read_saved_office','edit_saved_office','verify_document'])
      assert.equal(answer.writing.parent,prior.id)
      assert.equal(answer.writing.format,kind)
      assert.deepEqual(saved.get(c.id+'|'+prior.id).bytes,originalBytes)
      assert.notDeepEqual(editedBytes,originalBytes)
      assert.equal(canExport({...state,id:crypto.randomUUID()},followup,[]),false)
      const stale=structuredClone(state)
      stale.messages.find(m=>m.writing?.id===prior.id).writing.hash='b'.repeat(64)
      calls=[]
      await assert.rejects(run(stale),/writing_office_saved/)
      assert.deepEqual(calls,['read_saved_office'])
      stale.messages.find(m=>m.writing?.id===prior.id).writing.hash='invalid'
      calls=[]
      await assert.rejects(run(stale),/writing_office_saved/)
      assert.deepEqual(calls,[])
    }

    // Source text exports must re-read the verified Office receipt, rather
    // than regenerate the synthetic preview stored in an old conversation.
    const prior={id:'c'.repeat(32),owner:'d'.repeat(32),format:'xlsx',name:'Actual.xlsx',title:'Actual',
      bytes:1234,hash:'e'.repeat(64),body:'STALE GENERATED TABLE'}
    let written,stale=false
    calls=[]
    globalThis.officeJob=async(cmd,{message})=>{
      assert.equal(cmd,'studio');calls.push(message.op)
      if(message.op==='read_saved_office'){
        assert.deepEqual(message,{op:'read_saved_office',id:prior.owner,version:prior.id,hash:prior.hash,format:'xlsx'})
        if(stale)throw Error('studio_office_source')
        return {bytes:prior.bytes,sections:['Actual tab\nB2: -4.25\tD2*: ','','תקציב\nA3: =1+1']}
      }
      if(message.op==='write_document'){
        written=message
        return {name:'Copy.'+message.format,bytes:50,hash:'f'.repeat(64)}
      }
      assert.equal(message.op,'verify_document')
      return {matches:true}
    }
    const signal=new AbortController().signal
    const alternate=await alternateCopy(prior.owner,prior,'pdf',signal,'en')
    assert.deepEqual(calls,['read_saved_office','write_document','verify_document'])
    assert.equal(alternate.sourceHash,prior.hash)
    const text=written.blocks.map(b=>b.text).join('\n')
    assert.match(text,/Worksheet 1 · Actual tab/)
    assert.match(text,/B2: -4\.25/)
    assert.match(text,/Worksheet 2/)
    assert.match(text,/A3: =1\+1/)
    assert.doesNotMatch(text,/STALE GENERATED TABLE/)
    stale=true;calls=[]
    await assert.rejects(alternateCopy(prior.owner,prior,'pdf',signal,'en'),/writing_office_saved/)
    assert.deepEqual(calls,['read_saved_office'])
    calls=[]
    const generatedWriting=await publish(prior.owner,{title:'New slides',body:'## Slide one\n\nValue'},'pptx',signal)
    assert.equal(generatedWriting.officePreview,'generated')
    assert.deepEqual(calls,['write_document','verify_document'])
  })
