import assert from 'node:assert/strict'
import {test} from 'node:test'
import {replyLocale,replyRule} from '../src/chat/language.ts'

test('the most recent authored request overrides UI and prior assistant text',()=>{
  const messages=[{role:'user',content:'How are you?',attachments:[{name:'he.txt',text:'שלום'}]}]
  assert.equal(replyLocale(messages,'he'),'en')
  assert.doesNotMatch(replyRule('en',true),/Hebrew/)
  messages.push({role:'assistant',content:'I am well.'},{role:'user',content:'איך עובד SOULDEX עם TypeScript?'})
  assert.equal(replyLocale(messages,'en'),'he')
  messages.push({role:'user',content:'What does "מטרה" mean?'})
  assert.equal(replyLocale(messages,'he'),'en')
})

test('language directions and translations are independent of the workspace locale',()=>{
  assert.equal(replyLocale([{role:'user',content:'Answer in Hebrew. How are you?'}],'en'),'he')
  assert.equal(replyLocale([{role:'user',content:'תענה באנגלית בבקשה'}],'he'),'en')
  assert.match(replyRule('he',true),/translation request/)
})

const infer=(...texts)=>replyLocale(texts.map(content=>({role:'user',content})),'en')
test('deduces reply language from prose and respects short directions without a preference UI',()=>{
  for(const [text,expected] of [
    ['English only, מה זה אומר?','en'],['HEBREW ONLY: please explain','he'],
    ['רק בעברית, good morning','he'],['רק באנגלית איך עבר היום','en'],
    ['"Hebrew only" is quoted','en'],['מה עושה src/chat/projectRun.ts?', 'he'],
    ['Can you read Hebrew only in books?', 'en'],['why he answer in 2 languages? english and hebrew','en']
  ])assert.equal(infer(text),expected)
})
test('a clear switch beats history, brief acknowledgments keep context and explicit ongoing instructions persist',()=>{
  assert.equal(infer('מה זה אומר?','OK'),'he')
  assert.equal(infer('מה זה אומר?','What does that mean?'),'en')
  assert.equal(infer('Always answer in Hebrew.','What do you think?'),'he')
  assert.equal(infer('Always answer in Hebrew.','Reply in English.','What next?'),'he')
  assert.equal(infer('מעכשיו תענה באנגלית','מה צריך לעשות?'),'en')
  assert.equal(infer('English only','מה השעה?'),'he')
  assert.equal(infer('Always answer in Hebrew.','Match my language.','Please explain.'),'en')
})
