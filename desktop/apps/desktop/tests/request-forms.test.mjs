import {test} from 'node:test'
import assert from 'node:assert/strict'
import {commonForms,hebrewVerbs} from '../src/chat/hebrewForms.ts'
import {briefChange,documentChange,requestWords,wantsShorter} from '../src/chat/requestWords.ts'
import {rolldown} from 'rolldown'

const compiler=await rolldown({platform:'node',input:'src/chat/writingRun.ts',plugins:[{
  name:'forms',resolveId(id){if(id==='@tauri-apps/api/core')return '\0ipc'},
  load(id){if(id==='\0ipc')return 'export class Channel{}; export const invoke=()=>{throw Error("No call expected")}'}
}]})
const {output}=await compiler.generate({format:'es'})
await compiler.close()
const {writingIntent}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))

test('a woman and a group get a document like a man',()=>{
  for(const [man,...others] of [
    ['תכתוב לי מכתב לוועד הבית','תכתבי לי מכתב לוועד הבית','תכתבו לנו מכתב לוועד הבית','כתבי לי מכתב לוועד הבית','כתבו לנו מכתב לוועד הבית'],
    ['אני צריך מכתב לבנק','אני צריכה מכתב לבנק','אנחנו צריכים מכתב לבנק','אנחנו צריכות מכתב לבנק'],
    ['צריך מכתב לבנק','צריכה מכתב לבנק','צריכים מכתב לבנק'],
    ['אני רוצה מכתב תלונה לחברת ההסעות','אני רוצה מכתב תלונה לחברת ההסעות','אנחנו רוצים מכתב תלונה לחברת ההסעות','אנחנו רוצות מכתב תלונה לחברת ההסעות'],
    ['תכין לי מכתב המלצה','תכיני לי מכתב המלצה','תכינו לנו מכתב המלצה','הכיני לי מכתב המלצה'],
    ['תנסח מכתב לעירייה','תנסחי מכתב לעירייה','תנסחו מכתב לעירייה','נסחי מכתב לעירייה'],
    ['תערוך לי דוח על הוצאות הבית','תערכי לי דוח על הוצאות הבית','תערכו לנו דוח על הוצאות הבית'],
    ['צור לי מכתב לבית הספר','צרי לי מכתב לבית הספר','צרו לנו מכתב לבית הספר','תיצרי לי מכתב לבית הספר'],
    ['אתה יכול לכתוב לי מכתב לשכן?','את יכולה לכתוב לי מכתב לשכן?','אתם יכולים לכתוב לנו מכתב לשכן?','תוכלי לכתוב לי מכתב לשכן?'],
  ]){
    assert.equal(writingIntent(man),true,man)
    for(const other of others){
      assert.equal(writingIntent(other),true,other)
      assert.equal(requestWords(other)?.text,requestWords(man)?.text,other)
      assert.equal(requestWords(other)?.software,requestWords(man)?.software,other)
    }
  }
})

test('a change is recognized in every form',()=>{
  for(const forms of [['תקצר את זה','תקצרי את זה','תקצרו את זה','קצר את זה','קצרי את זה','קצרו את זה'],
    ['תוסיף שורה על החניה','תוסיפי שורה על החניה','תוסיפו שורה על החניה','הוסיפי שורה על החניה'],
    ['תשנה את התאריך ל-5 במרץ','תשני את התאריך ל-5 במרץ','תשנו את התאריך ל-5 במרץ','שני את התאריך ל-5 במרץ'],
    ['תתקן את השם','תתקני את השם','תתקנו את השם','תקני את השם'],
    ['תוריד את המשפט האחרון','תורידי את המשפט האחרון','תורידו את המשפט האחרון','הורידי את המשפט האחרון'],
    ['תחליף את השעה','תחליפי את השעה','תחליפו את השעה','החליפי את השעה']])
    for(const form of forms)assert.equal(documentChange(form)||briefChange(form),true,form)
  for(const form of ['תקצר','תקצרי','תקצרו'])assert.equal(wantsShorter(form),true,form)
})

test('every verb of the table is brought to its first form in a request',()=>{
  for(const [man,woman,,willMan,willWoman,willAll] of hebrewVerbs){
    // "תכתבי לנו" and "תכתבו לי" are the same request as "תכתוב לי".
    for(const form of [willWoman,willAll])if(form!=='-')assert.equal(commonForms(form+' לנו את זה'),willMan+' לי את זה',form)
    if(woman!=='-')assert.equal(commonForms(woman+' לי מכתב'),man+' לי מכתב',woman)
  }
})

test('words that only look like a request stay as they are',()=>{
  for(const text of [
    'שני הילדים שלי חולים','ספרי הלימוד יקרים','כתבי הקודש בעברית','מדי הלחות מקולקלים','תקני הבנייה השתנו',
    'הם כתבו מכתב לעירייה והיא לא ענתה','ההורים הכינו ארוחה','כתבו לי מהבנק שהחשבון נסגר','הורידו לי 640 שקל מהחשבון','הציעו לי עבודה בחיפה',
    'עני ועשיר','דברי הימים','חברי הוועד החליטו','פתחי החלונות חסומים','בני בן שמונה','נתחי בקר','הראי נשבר','שלבי הפרויקט',
    'ביום שני ובשלישי','הם שינו את השעה','העובדים צריכים מסכות',
  ])assert.equal(commonForms(text),text,text)
  assert.equal(commonForms('Please write to Noa'),'Please write to Noa')
})

test('a friend is no request for a document',()=>{
  assert.equal(writingIntent('חבר שלי קיבל מכתב מהצבא'),false)
  assert.equal(writingIntent('קיבלנו מכתב מהעירייה'),false)
  assert.equal(writingIntent('מה אני צריך לכתוב? קיבלתי מכתב'),true)
})
