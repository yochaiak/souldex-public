import assert from 'node:assert/strict'
import {test} from 'node:test'
import {build} from 'vite'

const {output}=await build({configFile:false,ssr:{noExternal:['parse5','entities']},logLevel:'error',build:{write:false,ssr:true,minify:false,
  rollupOptions:{input:'src/chat/projectInterfaces.ts',output:{format:'es'}}}})
const {priorInterfaces}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))

const rows=(files,focus)=>priorInterfaces(files,focus).split('\n').filter(Boolean).map(JSON.parse)
const lines=(files,focus)=>Object.fromEntries(rows(files,focus).map(({path,excerpt})=>[path,excerpt]))

test('preserves plain text context and omits the source currently being repaired',()=>{
  const files={'first.txt':'Short shared content','second.txt':'Private duplicate'}
  assert.deepEqual(lines(files,'second.txt'),{'first.txt':'Short shared content'})
  assert.equal(lines(files)['first.txt'],files['first.txt'])
  assert.equal(priorInterfaces({}),'')
})

test('prioritizes actual DOM controls and related service routes despite unrelated newer scripts',()=>{
  const files={
    'view/index.html':`<!-- <span id="comment"> --><style>div{color:red}</style>
      <form action="/save" method="POST"><input ID="caption" name="newTitle" data-id="decoy">
      <button id=send title='long > title'>Save</button></form>
      <script>const fake='<b id="not-in-document">';</script><script src="events.js"></script>`,
    'services/http.py':`@app.post('/save')
def save(
    caption: str,
    category: int
):
    return payload.get('summary')`,
    ...Object.fromEntries(Array.from({length:40},(_,n)=>['view/util'+n+'.js','export function helper() {}\n'.repeat(20)]))
  }
  const extracted=rows(files,'view/events.js')
  assert.equal(extracted[0].path,'view/index.html')
  assert.match(extracted[0].excerpt,/Element IDs caption send/)
  assert.match(extracted[0].excerpt,/action=\/save form method=POST name=newTitle/)
  assert.doesNotMatch(extracted[0].excerpt,/decoy|not-in-document|comment/)
  assert.equal(extracted[1].path,'services/http.py')
  assert.match(extracted[1].excerpt,/POST \/save/)
  assert.match(extracted[1].excerpt,/save\( caption: str, category: int/)
  assert.match(extracted[1].excerpt,/payload\.summary/)
})

test('retains class members, typed declarations, config keys, data columns and clients',()=>{
  const excerpt=lines({
    'types.py':`class Item:
    title: str
    code = Column(Integer)
    def __init__(self, title):
        self.key = title
    async def resolve(self, key):`,
    'base.ts':`export interface Lookup {
  name: string
  type?: string
}
export function build(input: Lookup) { return input }`,
    'settings.json':JSON.stringify({nodes:[{port:4321}],theme:{title:'unneeded-value'}}),
    'orders.sql':'CREATE TABLE receipt (\n  customer TEXT,\n  id INTEGER\n)',
    'client.js':"fetch('/receipts',{\nmethod: 'POST'\n})\nconst m = document.getElementById('bill');"
  })
  for(const s of ['Item.title','Item.code','Item.key','Item.resolve(self, key)'])assert.ok(excerpt['types.py'].includes(s))
  assert.match(excerpt['base.ts'],/Lookup\.name Lookup\.type/)
  assert.match(excerpt['base.ts'],/function build\(input: Lookup\)/)
  assert.match(excerpt['orders.sql'],/receipt\.customer receipt\.id/)
  assert.match(excerpt['settings.json'],/nodes\[\]\.port theme theme\.title/)
  assert.doesNotMatch(excerpt['settings.json'],/4321|unneeded-value/)
  assert.match(excerpt['client.js'],/fetch POST \/receipts/)
  assert.match(excerpt['client.js'],/bill/)
})

test('ranks imports and extracts routes from different kinds of local servers',()=>{
  const files={
    'data/db.py':'def get(id):',
    'server/catalog.py':'from data.db import get',
    'server/other.py':`class Handler:
    def do_POST(self):
        if self.path == '/users':
            return handle()`,
    'server/extra.py':"@router.route('/labels', methods=['GET','POST'])",
    'router.js':"router.patch('/scores/:id', handler)"
  }
  const rowsInOrder=rows(files,'server/catalog.py')
  assert.equal(rowsInOrder[0].path,'data/db.py')
  assert.ok(rowsInOrder.some(r=>r.excerpt.includes('POST /users')))
  assert.ok(rowsInOrder.some(r=>r.excerpt.includes("methods=['GET','POST']")))
  assert.ok(rowsInOrder.some(r=>r.excerpt.includes('PATCH /scores/:id')))
})

test('uses the imported declaration even when it comes after a long list of unrelated exports',()=>{
  const files={
    'lib/units.ts':Array.from({length:80},(_,i)=>'export const unused'+i+' = '+i).join('\n')+
      '\nexport function convert(amount: number, currency: string) { return amount }',
    'api/fees.py':'def unused(flag):\n    return False\ndef estimate(country, weight):\n    return weight',
    'api/main.py':'from api.fees import estimate as estimate_fee',
    'client.ts':"import { convert as toMoney } from './lib/units'"
  }
  const ui=priorInterfaces(files,'client.ts',160).split('\n').map(JSON.parse)
  assert.equal(ui[0].path,'lib/units.ts')
  assert.match(ui[0].excerpt,/convert\(amount: number, currency: string\)/)
  assert.doesNotMatch(ui[0].excerpt,/unused|return amount/)
  const server=rows(files,'api/main.py')
  assert.equal(server[0].path,'api/fees.py')
  assert.equal(server[0].excerpt,'def estimate(country, weight):')
})

test('enforces a serialized UTF-8 budget and never leaves partial JSON or broken text',()=>{
  const files=Object.fromEntries(Array.from({length:60},(_,i)=>['מסמך '+i+'.txt','"\\\nשלום🎉'.repeat(70)]))
  const text=priorInterfaces(files)
  assert.ok(Buffer.byteLength(text)<=4000)
  assert.ok(Buffer.byteLength(text)>3000)
  for(const line of text.split('\n')){
    const {path,excerpt}=JSON.parse(line)
    assert.ok(files[path].startsWith(excerpt))
    assert.ok(excerpt.isWellFormed())
  }
  assert.equal(text,priorInterfaces(files))
  for(const limit of [0,32,100,500,1200,2300,40000]){
    const output=priorInterfaces(files,'',limit)
    assert.ok(Buffer.byteLength(output)<=Math.min(4000,limit))
    if(output)output.split('\n').forEach(row=>JSON.parse(row))
  }
})

test('a template receives the actual data representation and exposes the fields it reads',()=>{
  const files={
    'invoice.py': 'def save():\n    names.append(value.strip())\n    return render_template("items.html", names=names)',
    'views/items.html': '{% for person in names %} <li>{{ person.label }}</li> {% endfor %}'
  }
  assert.match(lines(files,'views/items.html')['invoice.py'],/names\.append\(value\.strip\(\)\)/)
  assert.match(lines(files,'invoice.py')['views/items.html'],/person\.label/)
})
