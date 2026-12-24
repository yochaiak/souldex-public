import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

const bundle=await rolldown({input:fileURLToPath(new URL('../src/chat/historySearch.ts',import.meta.url)),platform:'node'})
const {output}=await bundle.generate({format:'es'})
await bundle.close()
const {createHistorySearch,historyHit,relatedHistory}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))

test('local history finds multilingual words, attachment contents, saved files and current project snapshots',()=>{
  const c={id:'owner',title:'Field work',selected:'current',messages:[
    {id:'attachment',role:'user',content:'Read this',attachments:[{name:'Notes.txt',text:'Original Café oxygen balance; תַּקְצִיב מקומי'}]},
    {id:'research',role:'assistant',content:'Research finished',web:[{url:'https://example.com/research',title:'Reference',text:'Rare measured constant',retrievedAt:Date.now()}]},
    {id:'draft',role:'assistant',content:'File saved',writing:{title:'Plan',body:'Independent historical forecast'}},
    {id:'snapshot',role:'assistant',content:'Project ready',version:'current'}
  ],versions:[{id:'current',owner:'owner',files:{'tool.py':'def calibrate_sensor(): return 42'}},
    {id:'previous',owner:'owner',files:{'old.py':'discarded implementation'}}]}
  assert.deepEqual(historyHit(c,'field work'),{snippet:''})
  const attachment=historyHit(c,'cafe oxygen')
  assert.equal(attachment.turn,'attachment')
  assert.match(attachment.snippet,/Notes\.txt · Original Café oxygen balance/)
  assert.match(historyHit(c,'תקציב').snippet,/תַּקְצִיב/)
  assert.deepEqual(historyHit(c,'measured constant'),{snippet:'Reference · Rare measured constant',turn:'research'})
  assert.equal(historyHit(c,'historical forecast').turn,'draft')
  assert.deepEqual(historyHit(c,'calibrate sensor'),{snippet:'tool.py · def calibrate_sensor(): return 42',turn:'snapshot'})
  assert.equal(historyHit(c,'discarded implementation'),undefined)
  assert.equal(historyHit(c,'oxygen forecast'),undefined)
  assert.equal(historyHit({...c,id:'different'},'calibrate sensor'),undefined)
})

test('revocable library and analytical answers do not enter history snippets',()=>{
  const c={id:'owner',title:'Work',versions:[],messages:[
    {id:'query',role:'user',content:'Authorized source question'},
    {id:'library',role:'assistant',content:'Hidden library result',libraryAnswer:'reference'},
    {id:'data',role:'assistant',content:'Restricted table rows',data:{}}
  ]}
  assert.equal(historyHit(c,'library result'),undefined)
  assert.equal(historyHit(c,'table rows'),undefined)
  assert.equal(historyHit(c,'authorized question').turn,'query')
})

test('warm exact search preserves original snippets, current field scope and coverage beyond its cache',()=>{
  const first={id:'public',role:'assistant',content:'A local finding. '.repeat(22)+'🌅 Original Café balance; תַּקְצִיב מקומי.'}
  const chat={id:'owner',title:'Work',versions:[],messages:[first]}
  const overBudget={id:'large',title:'Archive',versions:[],messages:[{id:'extra',role:'user',content:'Audit '.repeat(180000)+'summit horizon'}]}
  const chats=[chat,overBudget]
  const search=createHistorySearch(chats)
  for(const q of ['','cafe','תקציב','missing','summit horizon','balance','cafe']){
    assert.deepEqual(search(q),chats.flatMap(chat=>{
      const hit=historyHit(chat,q)
      return hit?[{chat,...hit}]:[]
    }))
  }
  assert.match(search('cafe')[0].snippet,/🌅 Original Café balance; תַּקְצִיב/)
  first.libraryAnswer='revocable'
  assert.deepEqual(search('cafe'),[])
  assert.deepEqual(search('תקציב'),[])
  assert.equal(search('summit horizon')[0].turn,'extra')
})

test('related history preserves exact origins, excludes restricted content and handles missing native scores',async()=>{
  const chats=[{id:'travel',title:'Staff policies',updated:10,versions:[],messages:[
    {id:'source',role:'user',content:'Staff may claim reimbursement for airfare and hotel expenses within thirty days.'},
    {id:'hidden',role:'assistant',content:'REVOKED_SECRET',libraryAnswer:'token',attachments:[{name:'hidden.txt',text:'REVOKED_ATTACHMENT'}]},
    {id:'data',role:'assistant',content:'PRIVATE_ROWS',data:{},writing:{title:'Draft',body:'PRIVATE_UNVERIFIED_DRAFT'},web:[{url:'https://example.com',title:'Source',text:'PRIVATE_WEB_FIELD',retrievedAt:Date.now()}]},
    {id:'stream',role:'assistant',content:'UNFINISHED_PROPOSAL',state:'streaming'}]},
    {id:'sales',title:'Regional sales',updated:11,versions:[],messages:[{id:'sale',role:'user',content:'Sales revenue rose slightly in August.'}]}]
  const query='How can employees get money back for business travel?'
  assert(!historyHit(chats[0],query))
  const hits=await relatedHistory(chats,query,new AbortController().signal,async(q,candidates)=>{
    assert.equal(q,query)
    assert(!candidates.join('\n').match(/REVOKED_SECRET|REVOKED_ATTACHMENT|PRIVATE_ROWS|PRIVATE_WEB_FIELD|PRIVATE_UNVERIFIED_DRAFT|UNFINISHED_PROPOSAL/))
    return {language:'en',scores:candidates.map(c=>c.includes('reimbursement')?.58:-1)}
  })
  assert.deepEqual(hits.map(h=>[h.chatId,h.turn]),[['travel','source']])
  assert.match(hits[0].snippet,/Staff may claim reimbursement/)
  assert.deepEqual(await relatedHistory(chats,query,new AbortController().signal,async()=>null),[])
  assert.deepEqual(await relatedHistory(chats,query,new AbortController().signal,async()=>({language:'en',scores:[.9]})),[])
  const stop=new AbortController()
  await assert.rejects(relatedHistory(chats,query,stop.signal,async()=>{stop.abort();return null}),{name:'AbortError'})
})
