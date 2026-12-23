import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {execFileSync} from 'node:child_process'
import {officeRevision,exactOfficeEdit,editableTable,importDraft,validPptxBodyEnds,visiblePptxText} from '../src/chat/officeImport.ts'
import {sameTableValues,writingBlocks} from '../src/chat/writingFormat.ts'
import {expand} from './fixtures/journal.mjs'

const sheet=text=>({name:'Budget.xlsx',format:'xlsx',text:'Budget\n'+text})
const edit=(q,file)=>writingBlocks(exactOfficeEdit(q,file).body)

test('persisted Office preview provenance retains verified production modes and drops invalid markers',()=>{
  const variants=[
    {format:'xlsx',officePreview:'generated'},{format:'pptx',officePreview:'source'},
    {format:'xlsx'},{format:'pptx',officePreview:'unknown'},
    {format:'docx',officePreview:'generated'},{format:'xlsx',officePreview:{generated:true}}
  ]
  const chat={messages:variants.map(writing=>({writing})),versions:[]}
  const restored=expand(structuredClone(chat))
  assert.deepEqual(restored.messages.map(m=>m.writing.officePreview),['generated','source',undefined,undefined,undefined,undefined])
  const compact={...chat,layout:'project/1',dictionary:[],versions:[]}
  assert.deepEqual(expand(structuredClone(compact)).messages,restored.messages)
})

test('chart point evidence remains searchable but cannot become a literal slide text edit',()=>{
  const body='North 🧪 report'
  const chart='Saved chart 1 (cached data, linked workbook and plotted visibility unverified)\n Series 1 (bar chart): "Orders"\n  Point 1, category "North": 12.5'
  const sections=[body+'\n\n'+chart,chart,'End']
  const file={name:'Orders.pptx',format:'pptx',text:sections.join('\f'),pptxBodyEnds:[body.length,0,null]}
  assert.deepEqual(validPptxBodyEnds(file.pptxBodyEnds,sections),file.pptxBodyEnds)
  assert.equal(visiblePptxText(file),body+'\f\fEnd')
  const revision=exactOfficeEdit('Replace "North" with "West" on slide 1',file)
  assert.match(revision.body,/West/)
  assert.doesNotMatch(revision.body,/Point 1|12\.5/)
  assert.throws(()=>exactOfficeEdit('Replace "Orders" with "Other" on slide 1',file),/writing_unchanged/)
  for(const invalid of [[body.length-1,0,null],[body.length,1,null],[null,null,null],[0,0,null]]){
    assert.equal(validPptxBodyEnds(invalid,sections),undefined)
    assert.throws(()=>visiblePptxText({...file,pptxBodyEnds:invalid}),/studio_read_invalid/)
  }
})

test('Office revisions reject ambiguous, duplicate or malformed cell addresses without publishing',()=>{
  const book=sheet('A1: Name\tB1: Value\nA2: Alpha\tB2: 12')
  assert.throws(()=>edit('Set B2 to 12',book),/writing_unchanged/)
  assert.throws(()=>edit('Set B2 to 13',{...book,text:book.text+'\f'+book.text}),/writing_unchanged/)
  for(const row of ['A1: X\tA1: Y','B2: X\tA2: Y','B2: X\tC3: Y','A3: X\nA2: Y','B1048577: X']){
    assert.throws(()=>importDraft(sheet(row)),/writing_table/)
  }
  const two={...book,text:book.text+'\f'+book.text}
  const tables=edit('Change cell B2 to 13 in sheet 2',two).filter(b=>b.rows)
  assert.deepEqual(tables.map(b=>b.rows[1][1]),['12','13'])
  assert.equal(officeRevision('Replace "Never" with "Done"',[book]),'xlsx')
  assert.equal(officeRevision('Do not update B2',[book]),undefined)
})

test('text edit batches resolve every literal against the original section, with no partial changes',()=>{
  const word={name:'Report.docx',format:'docx',text:'Draft report\fDraft status; Pending\fDraft appendix'}
  const english='Replace "Draft" with "Final" in paragraph 2; replace "Pending" with "Approved; signed"'
  assert.equal(officeRevision(english,[word]),'docx')
  const revised=exactOfficeEdit(english,word)
  assert.deepEqual(revised.edit,{replacements:[
    {find:'Draft',value:'Final',paragraph:2},{find:'Pending',value:'Approved; signed',paragraph:undefined}
  ]})
  assert.deepEqual(writingBlocks(revised.body).map(b=>b.text),['Draft report','Final status; Approved; signed','Draft appendix'])
  const deck={name:'Deck.pptx',format:'pptx',text:'Plan\fStart now\fReview tomorrow'}
  const he='החלף את ״Start״ ב־״Review״ בשקופית 2; החלף את ״Review״ ב־״Approve״ בשקופית 3'
  const edited=exactOfficeEdit(he,deck)
  assert.deepEqual(edited.edit,{replacements:[
    {find:'Start',value:'Review',slide:2},{find:'Review',value:'Approve',slide:3}
  ]})
  assert.deepEqual(writingBlocks(edited.body).map(b=>b.text),['Plan','Review now','Plan','Approve tomorrow'])
  for(const query of ['Replace "Draft" with "Final"; replace "Draft report" with "Summary"',
    'Replace "Draft" with "Final"; replace "Absent" with "Found"',
    'Replace "Draft" with "Final"; replace "Pending" with "Pending"',
    'Replace "Draft" with "Final"; delete paragraph 2'])
    assert.throws(()=>exactOfficeEdit(query,word),/writing_unchanged/)
})

test('literal cells remain data, including interior spaces, markup and a formula-like replacement',()=>{
  const value='x'+' '.repeat(26000)+'y'
  const book=sheet('A1: Label\tB1: Amount\nA2: '+value+'\tB2: 19\nA3: **text**|<x>\tB3*: 12')
  const table=edit('Set B2 to "{=42}"',book).find(b=>b.rows)
  assert.deepEqual(table.rows[1],[value,'{=42}'])
  assert.deepEqual(table.rows[2],['**text**|<x>',''])
  const deck={name:'Notes.pptx',format:'pptx',text:'Brief\f'+'x'.repeat(80000)}
  assert.throws(()=>exactOfficeEdit('Replace "x" with "longer"',deck),/writing_too_long/)
})

test('a targeted summary label cannot be silently discarded during workbook recalculation',()=>{
  const book=sheet('A1: Agent\tB1: Cost\nA2: A\tB2: 3\nA5: Measure\tB5: Sum\tC5: Mean\tD5: Count\tE5: Missing\nA6: Cost\tB6*: 3\tC6*: 3\tD6*: 1\tE6*: 0')
  const table=edit('Set B5 to "Total"',book).find(b=>b.rows)
  assert.equal(table.rows[2][1],'Total')
})

test('translation fidelity compares entered numeric cells by position without cached values',()=>{
  const book=sheet('A1: Name\tB1: Amount\tC1: Share\tD1: Check\nA2: Ruth\tB2: -12.5\tC2: 15%\tD2*: 100')
  assert.equal(officeRevision('Translate the labels without changing numbers',[book]),'xlsx')
  const baseline=editableTable(book)
  const after='| שם | סכום | אחוז | בדיקה |\n|---|---|---|---|\n| רות | -12.5 | 15% | |'
  assert.ok(sameTableValues(baseline,after))
  assert.ok(!sameTableValues(baseline,after.replace('-12.5 | 15%', '15% | -12.5')))
  assert.ok(!sameTableValues(baseline,after.replace('-12.5','12.5')))
})

const cwd=fileURLToPath(new URL('../',import.meta.url))
const python=process.platform==='darwin'?'/usr/bin/python3':'python3'
const run=(executable,script)=>execFileSync(executable,['-IBS','-c',script],{cwd,timeout:7500,encoding:'utf8'})

test('OOXML member bounds apply during inflation, even when the declared prefix has a valid checksum',()=>{
  run(python,String.raw`
import io,runpy,struct,zipfile,zlib
reader=runpy.run_path('scripts/read-office.py')
def read(raw):
    with reader['archive'](raw,'xlsx') as package:
        return reader['member'](package,'part.xml')
def rejected(raw):
    try:read(raw)
    except SystemExit as err:
        assert err.code in (20,21)
        return
    raise AssertionError("Malformed package accepted")
def xml(text,method=zipfile.ZIP_DEFLATED):
    stream=io.BytesIO()
    with zipfile.ZipFile(stream,'w',method) as package:
        package.writestr('part.xml',text)
    return bytearray(stream.getvalue())
for method in [zipfile.ZIP_STORED,zipfile.ZIP_DEFLATED]:
    assert read(xml(b'<valid/>',method)).tag=='valid'
base=b'<part/>'
raw=xml(base+b' '*20000)
header=raw.index(b'PK\x01\x02')
for offset in [14,header+16]:
    struct.pack_into('<I',raw,offset,zlib.crc32(base))
    struct.pack_into('<I',raw,offset+8,len(base))
rejected(raw)
rejected(xml(b'<x xmlns="urn:'+b'a'*2050+b'"/>'))
rejected(xml(b'<x>'+b'a'*(8*1024*1024)+b'</x>'))
`)
})

const officePython='/opt/homebrew/bin/python3.11'
const officeModules=fileURLToPath(new URL('../../../.private/office-1/xlsxwriter',import.meta.url))
test('Excel export keeps imported headings, cells and chart names inert', {
  skip:!existsSync(officePython)||!existsSync(officeModules)
},()=>{
  run(officePython,String.raw`
import io,json,subprocess,sys,zipfile
from xml.etree import ElementTree
payload={'title':'Data','blocks':[{'kind':'heading','text':'{=42}'},
  {'kind':'table','text':'','rows':[['Name','Source!A1'],['=7+9','2'],['{=42}','3']]}]}
data=subprocess.run([sys.executable,'-IBS','scripts/write-office.py','../../.private/office-1','xlsx'],
  input=json.dumps(payload).encode(),stdout=subprocess.PIPE,check=True).stdout
with zipfile.ZipFile(io.BytesIO(data)) as book:
    def values(name,tag):
        return [n.text for n in ElementTree.fromstring(book.read(name)).findall('.//{*}'+tag)]
    assert set(values('xl/worksheets/sheet1.xml','f'))=={
      'SUM(B4:B5)','IF(COUNT(B4:B5)=0,"",AVERAGE(B4:B5))','COUNT(B4:B5)','COUNTBLANK(B4:B5)'}
    assert set(values('xl/charts/chart1.xml','f'))=={
      "'Data 1'!$B$3","'Data 1'!$A$4:$A$5","'Data 1'!$B$4:$B$5"}
    assert {'{=42}','Source!A1','=7+9'}<=set(values('xl/sharedStrings.xml','t'))
`)
})

test('quoted worksheet titles resolve exactly and preserve hidden tab positions',()=>{
  const book=sheet('A1: FY 2026\tB1: 1\f\fFY 2026\nA1: Budget\tB1: 3\f1\nA1: Other\tB1: 4')
  const change=exactOfficeEdit('Please set B1 to 24.5% on sheet “FY 2026”',book)
  assert.deepEqual(change.edit,{address:'B1',sheet:3,value:'24.5%',numeric:true})
  assert.deepEqual(writingBlocks(change.body).filter(b=>b.rows).map(b=>b.rows[0][1]),['1','24.5%','4'])
  assert.equal(exactOfficeEdit('Set B1 on worksheet "1" to 2',book).edit.sheet,4)
  assert.equal(exactOfficeEdit('Set B1 on sheet 1 to 2',book).edit.sheet,1)
  const hebrew=sheet('A1: Old\fתקציב 2026\nA1: Old')
  const command='עדכן את תא A1 בגיליון ״תקציב 2026״ ל־״=1+1״'
  assert.equal(officeRevision(command,[hebrew]),'xlsx')
  assert.deepEqual(exactOfficeEdit(command,hebrew).edit,{address:'A1',sheet:2,value:'=1+1',numeric:false})
  assert.equal(exactOfficeEdit('Set A1 to "דו״ח" on sheet "תקציב 2026"',hebrew).edit.value,'דו״ח')
  for(const query of ['Set B1 to 2 on sheet "fy 2026"', 'Set B1 to 2 on sheet "Other"',
    'Set B1 on sheet "Budget" to 2 on sheet 1','Set B1 to 2 on sheet 2','Set B1 to 2 on sheet 0'])
    assert.throws(()=>exactOfficeEdit(query,book),/writing_unchanged/)
  const duplicate={...book,text:book.text+'\fFY 2026\nA1: Other'}
  assert.throws(()=>exactOfficeEdit('Set B1 on sheet "FY 2026" to 3',duplicate),/writing_unchanged/)
  assert.throws(()=>exactOfficeEdit('Set B1 to 3 on sheet "Budget" and update A1',book),/writing_unchanged/)
  for(const q of ['Set B1 to 3 on sheet "Budget”',
    'Explain how to set B1 to 2 on sheet "Budget"','אל תשנה את תא A1 בגיליון ״תקציב 2026״ ל־3'])
    assert.equal(exactOfficeEdit(q,book),undefined)
})

test('multiple literal cell commands resolve once across visible worksheet addresses and preserve quoted values',()=>{
  const book=sheet('A1: Label\tB1: Amount\tC1: Formula\nA2: Old\tB2: 12\tC2*: 24\f\fתקציב; 2026\nA1: Label\tB1: Amount\tC1: Formula\nA2: Other\tB2: 13\tC2*: 26')
  const english='Set B2 on sheet "Budget" to 25%; set A2 to "A; and B" on sheet "תקציב; 2026"'
  assert.equal(officeRevision(english,[book]),'xlsx')
  const exact=exactOfficeEdit(english,book)
  assert.deepEqual(exact.edit,{cells:[
    {address:'B2',sheet:1,value:'25%',numeric:true},
    {address:'A2',sheet:3,value:'A; and B',numeric:false}
  ]})
  assert.deepEqual(writingBlocks(exact.body).filter(b=>b.rows).map(b=>b.rows[1]),[
    ['Old','25%',''],['A; and B','13','']
  ])
  const hebrew='עדכן את תא A2 בגיליון ״תקציב; 2026״ ל־״=1+1״; עדכן תא B2 בגיליון 1 ל־31'
  assert.deepEqual(exactOfficeEdit(hebrew,book).edit.cells,[
    {address:'A2',sheet:3,value:'=1+1',numeric:false},
    {address:'B2',sheet:1,value:'31',numeric:true}
  ])
  const single=sheet('A1: Label\tB1: Amount\nA2: Old\tB2: 12')
  assert.equal(exactOfficeEdit('Set A2 to "New" and B2 to 16',single).edit.cells.length,2)
  assert.equal(exactOfficeEdit('Set A2 to "New"\nChange B2 to 16',single).edit.cells.length,2)
  for(const q of ['Set A2 to "New"; Set A2 to "Again"','Set A2 to "New"; Set C3 to 18',
    'Set A2 to "New"; Set B2 to 12','Set A2 to "New"; Set B2 to 17 in sheet 3','Set A2 to "New"; change B2',
    'Set A2 to "New"; set B2 to "unfinished'])
    assert.throws(()=>exactOfficeEdit(q,single),/writing_unchanged/,q)
  for(const q of ['Set B2 to 55; set A2 to "Yes" on sheet 1',
    'Set A2 to "New" on sheet 1; set C2 to 4 on sheet 3',
    'Set B2 to 55 on sheet 2; set A2 to "Yes" on sheet 1'])
    assert.throws(()=>exactOfficeEdit(q,book),/writing_unchanged/,q)
})
