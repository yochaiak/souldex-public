import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

const bundle=await rolldown({input:fileURLToPath(new URL('../src/chat/evidenceConnections.ts',import.meta.url)),platform:'node'})
const {output}=await bundle.generate({format:'es'})
await bundle.close()
const {conversationConnections,findConnections}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))

test('source connections preserve exact quoted measurement frames, entities and authorized source locations',()=>{
  const first='North depot totaled 124 orders.\nNorth depot is located in Haifa.\nWest depot is not located in Haifa.'
  const second='North depot totaled 130 orders.\nNorth depot totaled 140 orders in 2024.\nNorth depot is part of Coastal division.'
  const chat={id:'owner',messages:[
    {role:'user',id:'one',content:'Review note',attachments:[{name:'One.txt',text:first}]},
    {role:'user',id:'two',content:'Review second note',attachments:[{name:'Two.txt',text:second}]},
    {role:'assistant',id:'public',state:'done',content:'Public sources',web:[{url:'https://example.com/report',title:'Public report',
      text:'North depot totaled 124 orders.\nCoastal division owns East depot.',retrievedAt:Date.now()}]},
    {role:'assistant',id:'private',state:'done',content:'Private result',data:{},web:[{url:'https://example.com/private',title:'Hidden',
      text:'Private warehouse totaled 987 orders.',retrievedAt:Date.now()}]},
    {role:'assistant',id:'revoked',state:'done',content:'Revoked note',libraryAnswer:'private',web:[{url:'https://example.com/revoked',title:'Revoked',
      text:'Revoked depot is located in Paris.',retrievedAt:Date.now()}]},
    {role:'user',id:'scan',content:'Scanned page',attachments:[{name:'Scan.pdf',format:'pdf',text:'\fSouth depot totaled 12 orders.',
      pdfRead:{ocrPages:[2],attemptedPages:[1,2],noTextPages:[1]}}]}
  ]}
  const graph=conversationConnections(chat)
  const measured=graph.connections.find(x=>x.kind==='measurement'&&x.different)
  assert.equal(measured.subject.label,'North depot')
  assert.deepEqual([...new Set(measured.witnesses.map(w=>w.value))].sort(),['124','130'])
  const year=graph.connections.find(x=>x.witnesses.some(w=>w.quote.includes('2024')))
  assert(year&&!year.different)
  const relation=graph.connections.find(x=>x.relation==='location')
  assert.equal(relation.target.label,'Haifa')
  assert(graph.entities.some(node=>node.label==='Coastal division'))
  assert(!JSON.stringify(graph).match(/Private warehouse|Revoked depot|West depot/))
  const witness=measured.witnesses.find(w=>w.origin.turn==='one')
  assert.equal(first.slice(witness.start,witness.start+witness.quote.length),witness.quote)
  const recognized=graph.connections.find(x=>x.subject.label==='South depot').witnesses[0]
  assert.equal(recognized.origin.section,2);assert.equal(recognized.origin.ocr,true)
  assert(findConnections(graph,'haifa','en').some(x=>x.relation==='location'))
  assert(findConnections(graph,'מיקום','he').some(x=>x.subject.label==='North depot'))
  assert.deepEqual(findConnections(graph,'Private warehouse','en'),[])
})

test('short explicit Hebrew relationships and bounded scans retain source scope',()=>{
  const graph=conversationConnections({id:'owner',messages:[
    {role:'user',id:'large',content:'Read',attachments:[{name:'Large.txt',text:'הערה '.repeat(300000)}]},
    {role:'user',id:'small',content:'Read',attachments:[{name:'Hebrew.txt',text:'מחסן הצפון ממוקם בחיפה.\nמחסן הצפון חלק ממחוז החוף.'}]}
  ]})
  assert.equal(graph.limited,true)
  assert.equal(graph.examined,1)
  assert.deepEqual(graph.connections.filter(x=>x.kind==='relationship').map(x=>x.target.label),['חיפה','מחוז החוף'])
})
