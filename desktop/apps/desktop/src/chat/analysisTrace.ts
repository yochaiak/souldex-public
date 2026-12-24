import type {Conversation,Locale,Message} from './kinds'
import {ocrNotice} from './dataDisplay'

// Only describe measurements from the preceding completed operation, with
// the same active grants. Never submit the previous prompt or saved rows to
// a model for a question about how that operation ran.
const trace=/^(?:(?:how (?:did you (?:verify|check|calculate|compute)|was) (?:that|this|it|the (?:answer|result|last answer|last result))(?: (?:verified|calculated|checked))?|(?:did you use|was there) (?:a |the )?(?:local )?(?:model|llm|soul)(?: (?:for|in) (?:this|that|the last answer))?|what did soul (?:do|change)(?: (?:here|in (?:your |the )?(?:last |previous )?answer))?|how long did (?:that|it|the analysis) take)|(?:איך (?:בדקת|אימתת|חישבת) (?:את )?(?:זה|זאת|התוצאה|התשובה|התשובה האחרונה)|(?:האם )?השתמשת ב(?:מודל(?: מקומי)?|סול|[־-]?soul)(?: בתשובה האחרונה)?|מה (?:עשה|שינה) (?:soul|סול)(?: כאן| בתשובה האחרונה)?|כמה זמן (?:זה לקח|לקח הניתוח)))[?!.؟]*$/iu
const modelUsed=/^(?:(?:which|what) (?:local )?model (?:did you use|was used)(?: (?:for|in) (?:this|that|the last answer))?|באיזה מודל השתמשת(?: בתשובה האחרונה)?|איזה מודל ענה(?: לי)?)[?!.؟]*$/iu
export function traceQuestion(q:string){
  const text=q.trim().replace(/\s+/g,' ')
  return trace.test(text)||modelUsed.test(text)
}
export function traceReply(owner:string,q:Message,m:Message){
  const o=m.objective
  return q.role==='user'&&m.role==='assistant'&&m.state==='done'&&!m.data&&
    o?.owner===owner&&o.request===q.id&&o.phase==='complete'&&
    o.steps?.length===1&&o.steps[0]==='inspect'&&traceQuestion(q.content)
}
export function analysisTrace(c:Conversation,locale:Locale){
  const he=locale==='he',t=(en:string,iw:string)=>he?iw:en
  const active=c.messages.at(-1),refs=active?.datasets
  if(!active||!refs?.length||!traceQuestion(active.content))return
  const unknown=t('There is no matching calculation record for the preceding answer and the current sources.',
    'לא נמצא תיעוד חישוב לתשובה הקודמת שמתאים למקורות הנוכחיים.')
  const same=(grants:Message['datasets'])=>grants?.length===refs.length&&
    refs.every((r,i)=>r.id===grants[i].id&&r.version===grants[i].version)
  if(!same(c.datasets))return unknown
  // A series of questions about a calculation can refer to that same
  // calculation. A different tool, interrupted turn or grant stops the chain.
  let i=c.messages.length-2
  while(i>0&&same(c.messages[i-1].datasets)&&traceReply(c.id,c.messages[i-1],c.messages[i]))i-=2
  const m=c.messages[i],q=c.messages[i-1],d=m?.data
  if(!q||!same(q.datasets)||q.role!=='user'||m?.role!=='assistant'||m.state!=='done'||!d?.verification||
    d.version!==refs.map(r=>r.version).join(':'))return unknown
  const info=d.verification
  const facts:string[]=[]
  if(!d.complete||d.approximate||info.review?.rejected)facts.push(t('The previous analysis was partial, approximate or had an unverified interpretation.',
    'הניתוח הקודם היה חלקי, כלל אומדן או הכיל פרשנות שלא עברה אימות.'))
  if(d.decision?.binding){
    const binding=d.decision.binding
    facts.push(binding==='direct'?t('I matched the requirements and the quoted rate to the documents.',
      'זיהיתי במסמכים את הכמות הדרושה ואת התעריף בהצעה.'):binding==='reused'?
      t('I rechecked the saved terms against the sources.','אימתתי מחדש את תנאי ההצעה השמורים מול המקורות.'):
      t('The local model proposed the terms. I checked them against the documents.','המודל המקומי הציע את תנאי ההזמנה ובדקתי אותם מול המסמכים.'))
    if(d.decision.formula)facts.push(t('The calculation uses whole lots and the full billing period.','החישוב מבוסס על מקבצים שלמים ועל מלוא תקופת החיוב.'))
  }else if(d.decision?.ratioQuestion)facts.push(t('I summed the numerator and denominator for each group before dividing. I compared the ratios before rounding.',
    'סיכמתי את המונה ואת המכנה בכל קבוצה לפני החלוקה והשוויתי את היחסים לפני העיגול.'))
  else if(d.manifestOnly)facts.push(t('I used file metadata without reading the contents.',
    'השתמשתי בפרטי הקבצים בלי לקרוא את התוכן שלהם.'))
  else if(info.composition)facts.push(t('I divided the earlier verified sum by the verified non-null count on the same table and checked access and source versions again.',
    'חילקתי את הסכום שאומת קודם במספר הערכים הקיימים שאומת באותה הטבלה ובדקתי שוב את ההרשאות ואת גרסאות המקורות.'))
  else if(info.rules)facts.push(info.rules.rules?.length?t('I searched the table for exact rules and then calculated each rule again on every row with separate code.',
    'חיפשתי בטבלה כללים מדויקים וחישבתי כל כלל מחדש בכל השורות באמצעות קוד נפרד.'):
    t('I searched the table for exact rules with whole-number arithmetic.','חיפשתי בטבלה כללים מדויקים בחישוב במספרים שלמים.'))
  else if(d.cached)facts.push(t('The previous result was served from the local cache.','התוצאה הקודמת נשלפה מהמטמון המקומי.'))
  else if(d.sql)facts.push(t('The calculation ran through the local query engine.','החישוב בוצע במנוע השאילתות המקומי.'))
  if(d.cached&&d.manifestRead===false)facts.push(t(
    'I rechecked access and source versions. The worker reused the result without receiving the full file list.',
    'בדקתי שוב את ההרשאות ואת גרסאות המקורות. מנוע הניתוח השתמש בתוצאה השמורה בלי לקבל את רשימת הקבצים המלאה.'))
  if(d.frequency){
    facts.push(t('I counted each phrase once per document and checked those counts against the distribution of matches.',
      'ספרתי כל ביטוי פעם אחת בכל מסמך ובדקתי שהספירות תואמות להתפלגות ההתאמות.'))
    if(!d.cached)facts.push(t('Index readers used','מספר התהליכונים שקראו מהאינדקס')+' · '+d.frequency.readers)
  }
  if(d.documentStats)facts.push(t('Searchable documents','מסמכים זמינים לחיפוש')+' · '+d.documentStats.readable+' / '+d.documentStats.files)
  if(d.plan?.inventory==='files')facts.push(t('I checked the counts and total bytes against the selected files.',
    'בדקתי את מספר הקבצים והנפח הכולל מול רשימת הקבצים שנבחרו.'))
  if(info.searchRetry)facts.push(info.searchRetry.alternate?
    t('I tried a second local search with revised terms after the initial search returned no matches.',
      'ביצעתי חיפוש מקומי נוסף באמצעות מונחים חלופיים לאחר שהחיפוש הראשון לא מצא התאמות.'):
    t('No distinct alternate search completed.','לא הושלם חיפוש חלופי נפרד.'))
  if(info.statistics?.rows===d.rows.length)facts.push(t('I checked the returned statistic-specific constraints and sample counts.',
    'בדקתי את תנאי התקינות של התוצאות הסטטיסטיות ואת גדלי המדגמים.'))
  if(Number.isSafeInteger(info.operations)&&info.operations>0)facts.push(t('Checked operations','פעולות שנבדקו')+' · '+info.operations)
  if(d.citations.length)facts.push(t('Source references','הפניות למקורות')+' · '+d.citations.length)
  if(d.coverage)facts.push(t('Documents with matches','מסמכים עם התאמות')+' · '+d.coverage.matchedDocuments+' / '+d.coverage.documents)
  if(d.ocrDocuments)facts.push(ocrNotice(d.ocrDocuments,locale))
  if(d.indexedFiles!==undefined)facts.push(t('Newly indexed documents','מסמכים שנוספו לאינדקס')+' · '+d.indexedFiles)
  if(d.executionBudget&&!d.cached){
    const b=d.executionBudget
    facts.push(t('Worker thread limit','מגבלת תהליכונים')+' · '+b.threads+
      (b.constrained?t(' (reduced by the system)',' (המערכת הפחיתה את המגבלה)'):''))
  }
  if(Array.isArray(m.calls)){
    facts.push(t('Model calls','פניות למודל')+' · '+m.calls.length)
    if(m.calls.length&&m.model)facts.push(t('Model contacted','המודל שאליו נשלחה פנייה')+' · `'+m.model+'`')
  }else if(modelUsed.test(active.content.trim()))facts.push(t('No model call log was saved.','לא נשמר תיעוד פניות למודל.'))
  if(Number.isSafeInteger(m.elapsedMs)&&m.elapsedMs!>=0)facts.push(t('Response time','זמן התשובה')+' · '+m.elapsedMs+' '+t('ms','אלפיות השנייה'))
  if(info.relation){
    const r=info.relation
    facts.push(r.reused?t('I reused the exact verified key correspondence after checking the current source grants and versions.',
      'השתמשתי שוב בהתאמת המפתחות המדויקת שאומתה לאחר בדיקה חוזרת של הרשאות המקורות וגרסאותיהם.'):
      t(`SOUL checked ${r.candidates} proposed ${r.version===3?'integer key transformations':r.version===2?'two-column key correspondences':'column pairs'} using independently measured full-domain overlaps. One exact key correspondence matched all ${r.population} rows in each table.`,
        `SOUL בדק ${r.candidates} זוגות עמודות מועמדים לפי חפיפה מלאה שנמדדה באופן עצמאי. התאמת מפתחות מדויקת אחת כללה את כל ${r.population} השורות בכל טבלה.`))
    if(r.squaredPruned)facts.push(t(`Exact squared-distance moments excluded ${r.squaredPruned} incompatible transformations before the remaining complete overlap checks.`,
      `מומנטים ריבועיים מדויקים של מרחק פסלו ${r.squaredPruned} התמרות לא מתאימות לפני בדיקות החפיפה המלאות שנותרו.`))
    if(r.reconciliation)facts.push(t(`I used independently verified totals from both source tables${r.reconciliation.reusedTotals?.length?', including '+r.reconciliation.reusedTotals.length+' retained after fresh access and source-version checks':''}, and checked the authored currency, integer amounts, every joined key, and the signed and absolute difference identities.`,
      `השתמשתי בסכומי שתי טבלאות שאומתו באופן עצמאי${r.reconciliation.reusedTotals?.length?', כולל סכומים שאומתו קודם לאחר בדיקת הרשאות וגרסאות':''}, ואימתתי את המטבע שהוגדר, הסכומים השלמים, כל מפתח מותאם ואת זהויות ההפרשים החתומים והמוחלטים.`))
    if(r.reconciliation?.learnedFieldsFrom)facts.push(t('I recalled the financial field instructions from a verified request in this conversation and checked both current sources again.',
      'נזכרתי בהוראות לעמודות הכספיות מבקשה שאומתה בשיחה זו ובדקתי שוב את שני המקורות הנוכחיים.'))
    if(r.reconciliation?.fieldEquivalences)facts.push(t('I checked same-type field equality over every row in the authorized source tables and retained the observed equivalent names as requested.',
      'בדקתי שוויון בין עמודות מאותו סוג בכל השורות בטבלאות המקור המורשות ושמרתי את השמות השקולים שנצפו בהתאם לבקשה.'))
    if(r.reconciliation?.usedEquivalentFields)facts.push(t('Your request authorized equivalent field names observed in earlier verified sources. I checked current access, keys, amounts and currency independently.',
      'בקשתכם אישרה שמות עמודות שקולים שנצפו במקורות קודמים שאומתו. בדקתי באופן עצמאי את הגישה, המפתחות, הסכומים והמטבע הנוכחיים.'))
    if(r.reconciliation?.revalidatedFieldEquivalences)facts.push(t('I verified complete same-type equality of the co-present authorized alternatives in this source version.',
      'אימתתי שוויון מלא מאותו סוג של החלופות המורשות שנמצאו יחד בגרסת מקור זו.'))
    if(r.reconciliation?.reusedFieldEqualities?.length)facts.push(t('I reused full-row equality witnesses from this same authorized source version. Any shared source total is supported by equal amount and currency vectors.',
      'השתמשתי שוב בראיות לשוויון בכל השורות מאותה גרסת מקור מורשית. שימוש משותף בסכום מקור מבוסס על וקטורים שווים של סכומים ומטבע.'))
  }else if(info.parallelRead&&d.frequency&&!d.cached)facts.push(t('After verified searches used little memory, SOUL recommended a higher limit. The index used more than two readers.',
    'אחרי שחיפושים מאומתים צרכו מעט זיכרון, SOUL המליץ להעלות את המגבלה. יותר משני תהליכונים קראו מהאינדקס.'))
  else if(info.schemaReused)facts.push(t('SOULDEX reused the verified table structure after checking access and source versions again.',
    'SOULDEX השתמש שוב במבנה הטבלאות שאומת לאחר בדיקה חוזרת של ההרשאות וגרסאות המקורות.'))
  else if(/soul|סול/iu.test(active.content)){
    const n=m.objective?.contacts
    if(m.objective?.owner===c.id&&m.objective.request===q.id&&Number.isSafeInteger(n)&&n!>0)
      facts.push(t('Recorded SOUL contacts in the last scheduling pass','מגעי SOUL שתועדו בהחלטת התזמון האחרונה')+' · '+n)
    else facts.push(t('No SOUL scheduling activity was recorded for that answer.','לא תועדה פעילות תזמון של SOUL בתשובה הזו.'))
  }
  if(d.recovery?.retries)facts.push(t('Memory recovery attempts','ניסיונות התאוששות עקב עומס זיכרון')+' · '+d.recovery.retries)
  return facts.join('\n\n')||unknown
}
