import {execFileSync} from 'node:child_process'
import {existsSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
import test from 'node:test'

const root=fileURLToPath(new URL('../../../',import.meta.url))
const python=process.env.SOULDEX_DATA_TEST_PYTHON??'/opt/homebrew/bin/python3.11'
const office=join(root,'.private/office-1')
const skip=!existsSync(python)||!existsSync(join(root,'.private/data-1/duckdb'))||!existsSync(join(office,'openpyxl'))

// Every test runs the packaged worker on files of its own directory.
const boot=`
import json, sys
from array import array
from pathlib import Path
sys.path.extend(sys.argv[2:])
import data_rules
from data_worker import run
home = Path(sys.argv[1])
quiet = lambda *_: None
def book(name, sheets, hide=()):
    from openpyxl import Workbook
    w = Workbook()
    w.remove(w.active)
    for title, rows in sheets.items():
        s = w.create_sheet(title)
        for row in rows:
            s.append(row)
        for row in hide:
            s.row_dimensions[row].hidden = True
    w.save(home / name)
    return name
def text(name, value, encoding='utf-8'):
    (home / name).write_bytes(value.encode(encoding))
    return name
def table(name, **q):
    scratch = home / ('scratch-' + str(len(list(home.iterdir()))))
    scratch.mkdir()
    out = run(dict(op='rules_read', file=dict(path=str(home / name), name=name), version='v', scratch=str(scratch),
                   limit=250_000) | q, quiet)
    if out['rows']:
        raw = (scratch / 'columns.bin').read_bytes()
        n, at = out['rows'], 0
        for c in out['columns']:
            c['values'] = [None if v == data_rules.GAP else 'odd' if v == data_rules.ODD else v for v in array('q', raw[at:at + 8 * n])]
            at += 8 * n
        out['numbers'] = list(array('I', raw[at:]))
    return out
def check(name, out, rules, show=10):
    scratch = home / ('scratch-' + str(len(list(home.iterdir()))))
    scratch.mkdir()
    columns = [{k: v for k, v in c.items() if k != 'values'} for c in out['columns']]
    return run(dict(op='rules_check', file=dict(path=str(home / name), name=name), version='v', scratch=str(scratch), limit=250_000,
                    header=out['header'], sheet=out['sheet'], rows=out['rows'], unit=out['unit'], label=(out['label'] or {}).get('index'),
                    columns=columns, width=out['width'], rules=rules, show=show), quiet)['rules']
`
function worker(t,code){
  const home=mkdtempSync(join(tmpdir(),'rules-reader-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const script=join(home,'test.py')
  writeFileSync(script,boot+code)
  return JSON.parse(execFileSync(python,['-IBS',script,home,join(root,'apps/desktop/scripts'),join(root,'.private/data-1'),office],
    {encoding:'utf8',timeout:60000,maxBuffer:32*1024*1024}))
}
const column=(out,name)=>out.columns.find(c=>c.name===name)

test('a table keeps the row numbers of its file and leaves nothing out silently',{skip},t=>{
  const out=worker(t,`
rows = [['Branch report'], ['Made in May'], [], ['Branch', 'Code no.', 'Net', 'VAT', 'Total', 'Paid on', 'Open'],
        ['North', 7001, 100, 17, 117, '2026-05-01', '8:30'], ['South', 7002, 200.5, 34.1, 234.6, '2026-05-02', '9:15'], [],
        ['East', 7003, None, 5, 5, '2026-05-03', '10:00'], ['West', 7004, 80, 'n/a', 93.6, '2026-05-04', '7:45'],
        ['Coast', 7005, '60', 10.2, 70.2, '2026-05-05', '8:00']]
csv = '\\n'.join(','.join('' if c is None else str(c) for c in row) for row in rows)
print(json.dumps(dict(csv=table(text('branches.csv', csv)), book=table(book('branches.xlsx', {'May': rows}, hide=[6])))))
`)
  assert.deepEqual([out.csv.header,out.csv.rows,out.csv.numbers],[4,5,[5,6,8,9,10]])
  assert.deepEqual(out.csv.columns.map(c=>[c.name,c.letter,c.kind,c.scale]),
    [['Net','C','number',1],['VAT','D','number',1],['Total','E','number',1],['Paid on','F','time',0],['Open','G','clock',0]])
  assert.deepEqual(column(out.csv,'Net').values,[1000,2005,null,800,600])
  assert.deepEqual([column(out.csv,'VAT').values,column(out.csv,'VAT').missing],[[170,341,50,null,102],1])
  assert.deepEqual([out.csv.left,out.csv.omitted,out.csv.label],
    [{text:1,id:1},[{index:1,name:'Code no.',why:'id'}],{index:0,name:'Branch'}])
  // Hidden rows are not read, a number stored as text is, and says so.
  assert.deepEqual([out.book.sheet,out.book.header,out.book.numbers,out.book.hidden>0],['May',4,[5,8,9,10],true])
  assert.deepEqual([column(out.book,'Net').values.at(-1),column(out.book,'Net').stored,column(out.csv,'Net').stored],[60,1,0])
})

test('numbers and dates are read exactly in the ways people write them',{skip},t=>{
  const out=worker(t,`
a = table(text('money.csv', 'Item;Price;Change;Rate;Large\\nA;"$1,234.50";(20.25);17%;0.1\\nB;€99;-3;4.5%;12345678901234.5\\nC;1.5e3;+7;0%;0.30000000000000004\\nD;"2,000,000";5-;100%;1\\n'))
b = table(text('dates.csv', 'Due,Paid,Unclear,Posted date\\n25/12/2025,12/25/2025,01/02/2025,20250131\\n03/01/2026,01/03/2026,03/04/2025,20250228\\n04/01/2026,01/14/2026,05/06/2025,20250301\\n05/01/2026,01/15/2026,07/08/2025,20250302\\n'))
c = table(text('hebrew.csv', 'סניף,הכנסות,הוצאות\\nצפון,100,40\\nדרום,120,50\\nמרכז,90,33\\nשרון,95,30\\n', 'cp1255'))
d = table(text('twice.csv', 'Total,Total,2024,2025\\n5,6,10,20\\n7,8,30,40\\n9,1,50,65\\n9,3,50,61\\n'))
e = table(text('mixed.csv', 'A,B\\n' + ''.join(f'{i},{"soon" if i == 7 else i * 3}\\n' for i in range(1, 41, 2))))
print(json.dumps(dict(a=a, b=b, c=c, d=d, e=e)))
`)
  assert.deepEqual(out.a.columns.map(c=>[c.name,c.scale,c.values]),[
    ['Price',1,[12345,990,15000,20000000]],['Change',2,[-2025,-300,700,-500]],['Rate',3,[170,45,0,1000]],
    ['Large',1,[1,123456789012345,3,10]]])
  assert.equal(column(out.a,'Rate').percent,true)
  assert.equal(column(out.a,'Large').tails,1)
  assert.deepEqual(out.b.columns.map(c=>[c.name,c.kind]),[['Due','day_first'],['Paid','written'],['Posted date','compact']])
  assert.deepEqual([column(out.b,'Due').values[0],column(out.b,'Paid').values[0]],[20447,20447])
  assert.deepEqual([out.b.unit,out.b.omitted],['day',[{index:2,name:'Unclear',why:'order'}]])
  assert.deepEqual(out.c.columns.map(c=>c.name),['הכנסות','הוצאות'])
  assert.deepEqual(out.d.columns.map(c=>c.name),['Total (A)','Total (B)','2024','2025'])
  assert.deepEqual([column(out.e,'B').odd,column(out.e,'B').values[3]],[1,'odd'])
})

test('two separate readings of a cell never differ',{skip},t=>{
  const out=worker(t,`
import random
from decimal import Decimal
random.seed(4)
def grouped(n, gap):
    s = str(n)
    parts = []
    while s:
        parts.insert(0, s[-3:])
        s = s[:-3]
    return gap.join(parts)
different, read = [], 0
for i in range(20_000):
    n, part = random.choice([0, 7, 999, 1000, 123456, 98765432101]) + random.randint(0, 9), random.choice(['', '.5', '.25', '.', '.3750', '.00', '.0625'])
    body = grouped(n, random.choice([',', "'", ' ', '\\u00a0', '', ',,'])) + part
    body = random.choice(['', '$', '₪', 'USD ', '€ ']) + body + random.choice(['', '', '%', ' ₪', '-', 'e2', 'E-3', ' kg'])
    body = random.choice(['', '', '-', '\\u2212', '+', '(', '- ']) + body + random.choice(['', '', '', ')'])
    first, second = data_rules.number(data_rules.clean(body)), data_rules.decimal(body, dict(kind='number', base=2))
    a = None if first is None else Decimal(first[0]).scaleb(-first[1])
    read += a is not None
    if a != second:
        different.append([body, str(a), str(second)])
dates = []
for kind, text in [('time', '2024-02-29'), ('time', '2024-02-29T23:59:59.999'), ('time', '1931-07-04 06:05'), ('clock', '26:15'), ('clock', '0:00:07'),
                   ('written', '2/9/2024 1:05 PM'), ('day_first', '2/9/2024 12:05 am'), ('written', '31.12.1999')]:
    found = data_rules.moment(text)[1]
    dates.append([text, data_rules.written(found, kind == 'day_first') if 'i' in kind and kind in ('written', 'day_first') else found, data_rules.instant(text, kind)])
print(json.dumps(dict(read=read, different=different[:5], dates=dates)))
`)
  assert.deepEqual(out.different,[])
  assert.ok(out.read>8000,String(out.read))
  for(const [text,first,second] of out.dates)assert.equal(first,second,text)
})

test('rules are evaluated again from the file, with every row that disagrees',{skip},t=>{
  const out=worker(t,`
name = text('orders.csv', 'Order,Net,VAT,Total,Sent,Arrived,Days\\n' + ''.join(
    f'A{i},{i * 10}.10,{i}.05,{i * 11 + (3 if i in (4, 9) else 0)}.15,2026-03-{i:02},2026-03-{i + 2:02},2\\n' for i in range(1, 13)).replace('30.10,3.05', '30.10,') )
t = table(name)
at = {c['name']: i for i, c in enumerate(t['columns'])}
total = dict(target=at['Total'], terms=[dict(columns=[at['Net']], n='1'), dict(columns=[at['VAT']], n='1')], constant='0', denominator='1', blank=False)
blank, wrong = total | dict(blank=True), total | dict(constant='0.01')
third = dict(target=at['Net'], terms=[dict(columns=[at['VAT']], n='1')], constant='0', denominator='3', blank=False)
date = dict(target=at['Arrived'], terms=[dict(columns=[at['Sent']], n='1')], constant='2', denominator='1', blank=False)
import hashlib
print(json.dumps(dict(at=at, unit=t['unit'], left=t['left'], rules=check(name, t, [total, blank, wrong, third, date]), few=check(name, t, [wrong], 3),
                      digest=hashlib.sha256(b'5,10,').hexdigest())))
`)
  const [total,blank,wrong,third,date]=out.rules
  assert.deepEqual([total.checked,total.skipped,total.disagree,total.digest],[11,1,2,out.digest])
  assert.deepEqual(total.rows,[{row:5,label:'A4',expected:'44.15',difference:'3',values:['40.1','4.05','47.15']},
    {row:10,label:'A9',expected:'99.15',difference:'3',values:['90.1','9.05','102.15']}])
  assert.deepEqual(total.widest,{row:5,difference:'3'})
  // An empty cell counts as zero only when the rule says so.
  assert.deepEqual([blank.checked,blank.disagree,blank.rows[0].values[1]],[12,3,null])
  assert.deepEqual([wrong.disagree,out.few[0].disagree,out.few[0].rows.length,out.few[0].digest],[11,11,3,wrong.digest])
  assert.match(third.rows[1].expected,/^-?\d+\/\d+$/u)
  assert.deepEqual([date.checked,date.disagree,out.unit],[12,0,'day'])
})

test('a column that holds exactly the difference is named, but not where chance explains it',{skip},t=>{
  const out=worker(t,`
def orders(name, discounts, late=()):
    rows = ['Order,Net,VAT,Total,Units,Discount,Note']
    for i in range(1, 61):
        net, vat, off = i * 37 % 90 + 10, i * 7 % 13, discounts.get(i, 0)
        rows.append(f'A{i},{net},{vat},{net + vat - off + (2 if i in late else 0)},{i % 3 + 1},{off or ""},{"x" * (i % 4)}')
    return text(name, '\\n'.join(rows))
def near(name, show=10):
    t = table(name)
    at = {c['name']: i for i, c in enumerate(t['columns'])}
    rule = dict(target=at['Total'], terms=[dict(columns=[at['Net']], n='1'), dict(columns=[at['VAT']], n='1')], constant='0', denominator='1', blank=False)
    out = check(name, t, [rule], show)[0]
    return out['disagree'], out['near'], [r.get('near', 'absent') for r in out['rows']]
print(json.dumps(dict(
    one=near(orders('one.csv', {7: 12.5})), several=near(orders('several.csv', {7: 12, 9: 5, 30: 20}, late=[41])),
    units=near(orders('units.csv', {}, late=[4])), minority=near(orders('minority.csv', {7: 12.5}, late=[5, 8])),
    silent=near(orders('silent.csv', {7: 12.5}), 0), none=near(orders('none.csv', {})),
    elsewhere=near(text('elsewhere.csv', '\\n'.join(['Order,Net,VAT,Total,Units,Discount,Note'] + [
        f'A{i},{i * 37 % 90 + 10},{i * 7 % 13},{i * 37 % 90 + 10 + i * 7 % 13 - (i % 7 + 11 if i < 6 else 0)},1,{i % 7 + 11 if i < 6 or i > 50 else ""},' for i in range(1, 61)]))))))
`)
  const discount={index:5,name:'Discount',letter:'F',sign:-1}
  assert.deepEqual(out.one,[1,{...discount,rows:1},['12.5']])
  assert.deepEqual(out.several,[4,{...discount,rows:3},['12','5','20',null]])
  // Row 4 has 2 units and its total is 2 too high, but every row has units.
  assert.deepEqual(out.units,[1,null,['absent']])
  assert.deepEqual(out.minority,[3,null,['absent','absent','absent']])
  assert.deepEqual(out.silent,[1,null,[]])
  assert.deepEqual(out.none,[0,null,[]])
  // The 5 differences are discounts, but 10 rows with a discount follow the rule without it.
  assert.deepEqual(out.elsewhere,[5,null,Array(5).fill('absent')])
})

test('column names are recognised in both languages and unknown ones repeated as typed',{skip},t=>{
  const out=worker(t,`
english = ['Region', 'Net', 'Net amount', 'VAT', 'Total', 'debt_held_public_amt', 'intragov_hold_amt']
hebrew = ['סניף', 'נטו', 'מע"מ', 'סה"כ', 'הכנסות אחרות', 'הכנסות']
print(json.dumps([data_rules.mentioned(*q) for q in [
    ('Total', english), ('the Net amount and VAT columns', english), ('net, vat and Discount', english), ('debt', english), ('public debt & Bonus Pay', english),
    ('מע״מ וסה״כ', hebrew), ('ההכנסות והנטו', hebrew), ('עמודת הכנסות אחרות', hebrew), ('ל-סה"כ', hebrew), ('בונוס', hebrew)]]))
`)
  assert.deepEqual(out,[
    [[['Total',[4]]],[]],
    [[['Net amount',[2]],['VAT',[3]]],[]],
    [[['Net',[1]],['VAT',[3]]],['Discount']],
    [[['debt',[5]]],[]],
    [[['public debt',[5]]],['Bonus Pay']],
    [[['מע"מ',[2]],['סה"כ',[3]]],[]],
    [[['הכנסות',[5]],['נטו',[1]]],[]],
    [[['הכנסות אחרות',[4]]],[]],
    [[['סה"כ',[3]]],[]],
    [[],['בונוס']]
  ])
})

test('sheets are chosen by name, otherwise the one with the most numbers',{skip},t=>{
  const out=worker(t,`
small = [['Item', 'Net', 'Total']] + [[f'I{i}', i, i] for i in range(4)]
large = [['Item', 'Net', 'VAT', 'Total']] + [[f'I{i}', i, 2, i + 2] for i in range(9)]
name = book('year.xlsx', {'Notes': [['Only words here'], ['and here']], 'April': small, 'May sales': large})
strip = lambda q: {k: table(name, **q).get(k) for k in ('sheet', 'rows', 'sheetCount', 'unknownSheet', 'sheets')}
print(json.dumps([strip(q) for q in ({}, dict(sheet='april'), dict(sheet='May'), dict(sheet='June'))]))
`)
  assert.deepEqual(out.map(o=>[o.sheet,o.rows,o.sheetCount,o.unknownSheet]),[['May sales',9,3,null],['April',4,3,null],['May sales',9,3,null],[null,0,3,true]])
  assert.deepEqual(out[0].sheets.map(s=>s.name),['Notes','April','May sales'])
})
