import type {Locale} from './kinds'
import {ocrWarning,textOnlyWarning,type DataCitation,type DataReceipt} from './dataTypes'

const counts={en:new Intl.NumberFormat('en-US'),he:new Intl.NumberFormat('he-IL')}
const sizes={en:new Intl.NumberFormat('en-US',{maximumFractionDigits:2}),
  he:new Intl.NumberFormat('he-IL',{maximumFractionDigits:2})}
export const dataCount=(n:number,locale:Locale)=>counts[locale].format(n)

// Show decimal sizes like Finder. Source details include the actual byte
// count and a binary size for comparison with the worker's memory budget.
export function dataSize(bytes:number,locale:Locale,binary=false){
  if(bytes<1000)return byteCount(bytes,locale)
  const units=binary?['B','KiB','MiB','GiB','TiB','PiB']:['B','KB','MB','GB','TB','PB']
  const base=binary?1024:1000
  let amount=bytes,index=0
  while(amount>=base&&index<units.length-1){amount/=base;index++}
  return sizes[locale].format(amount)+' '+units[index]
}
export function byteCount(bytes:number,locale:Locale){
  return locale==='he'?(bytes===1?'בית אחד':dataCount(bytes,locale)+' בתים'):
    dataCount(bytes,locale)+(bytes===1?' byte':' bytes')
}
export function fileCount(n:number,locale:Locale){
  return locale==='he'?(n===1?'קובץ אחד':dataCount(n,locale)+' קבצים'):
    dataCount(n,locale)+(n===1?' file':' files')
}

// Identify generated captions by operation, position and exact wire label.
// A source field or a SQL alias can itself be called "count" or "sum(Price)".
export type MetricCaption={label:string,fields:string[]}
const aggregateNames=new Map([
  ['sum','סכום'],['sum_expr','סכום הביטוי'],['calculate','חישוב'],
  ['min','מינימום'],['max','מקסימום'],['avg','ממוצע'],['mean','ממוצע'],
  ['count','מספר הערכים שאינם חסרים'],['missing','מספר הערכים החסרים'],['distinct','מספר הערכים הייחודיים'],
  ['median','חציון'],['stddev','סטיית תקן במדגם'],['variance','שונות במדגם'],['correlation','מתאם']
])
const statisticalHeadings=new Map([
  ['forecast',[
    ['next_period','slope','R²','observations','95% PI lower','95% PI upper'],
    ['תחזית לתקופה הבאה','שיפוע','מקדם קביעה (R²)','מספר התצפיות','גבול תחתון של רווח ניבוי 95%','גבול עליון של רווח ניבוי 95%']
  ]],
  ['regression',[
    ['slope','intercept','R²','observations','95% CI lower','95% CI upper'],
    ['שיפוע','חיתוך עם ציר Y','מקדם קביעה (R²)','מספר התצפיות','גבול תחתון של רווח סמך 95% לשיפוע','גבול עליון של רווח סמך 95% לשיפוע']
  ]],
  ['t_test',[
    ['Welch t','two-sided p','n1','n2','95% CI lower','95% CI upper'],
    ['ערך t במבחן Welch','ערך p דו־צדדי','גודל המדגם הראשון','גודל המדגם השני','גבול תחתון של רווח סמך 95% להפרש הממוצעים','גבול עליון של רווח סמך 95% להפרש הממוצעים']
  ]]
])
export function metricCaptions({plan,columns}:Pick<DataReceipt,'plan'|'columns'>,locale:Locale){
  if(locale!=='he'||plan.kind!=='query'||!plan.metrics?.length||!Array.isArray(plan.group))return
  const {group,metrics}=plan
  const schema=!group.length&&metrics.length===1?statisticalHeadings.get(metrics[0].op):undefined
  if(schema){
    const [expected,labels]=schema
    if(expected.length===columns.length&&expected.every((s,i)=>s===columns[i]))
      return labels.map((label):MetricCaption=>({label,fields:[]}))
    return
  }
  if(columns.length!==group.length+metrics.length||group.some((key,i)=>columns[i]!==key))return
  const captions=columns.map((name,i):MetricCaption|undefined=>{
    const metric=metrics[i-group.length]
    if(!metric)return
    const {op,column,other}=metric
    if(op==='count'&&(!column||column==='*')&&name==='count')
      return {label:'מספר הרשומות',fields:[]}
    const fields=op==='correlation'||op==='quantile'?[column,other]:[column]
    if(fields.some(field=>!field||/\p{C}/u.test(field))||name!==op+'('+fields.join(', ')+')')return
    if(op==='quantile'&&/^(?:0|0?\.\d{1,16}|1(?:\.0{1,16})?)$/.test(other)){
      // Shift decimal digits exactly. Rounding a near-one quantile to the
      // 100th percentile would mislabel the requested statistic.
      const digits=(other.split('.')[1]??'').padEnd(2,'0')
      const tail=digits.slice(2).replace(/0+$/,'')
      const rank=other.startsWith('1')?'100':Number(digits.slice(0,2))+(tail?'.'+tail:'')
      return {label:'אחוזון '+rank,fields:[column]}
    }
    const label=aggregateNames.get(op)
    if(label)return {label,fields}
  })
  return captions.some(Boolean)?captions:undefined
}

// Localize the shell's metadata, never a source excerpt, query, cell value
// or saved receipt. Keep unrecognized worker messages intact.
export function duration(ms:number,locale:Locale,running=false){
  const he=locale==='he'
  if(!running&&ms<1000)return ms+(he?' אלפיות שנייה':' ms')
  if(ms>=60000){
    const total=Math.floor(ms/1000),hours=Math.floor(total/3600),minutes=Math.floor(total/60)%60,seconds=total%60
    return (hours?hours+(he?' שע׳ ':' h '):'')+minutes+(he?' דק׳ ':' min ')+seconds+(he?' שנ׳':' s')
  }
  const seconds=(ms/1000).toFixed(running?1:2)
  return seconds+(he?' שנ׳':' s')
}

const places=new Map([
  ['line','שורה'],['body line','שורה בגוף ההודעה'],['page','עמוד'],['paragraph','פסקה'],['slide','שקופית'],
  ['header From','מאת'],['header To','אל'],['header Date','תאריך'],['header Subject','נושא']
])
export function sourceLocation(raw:string,locale:Locale){
  if(locale!=='he')return raw
  // Only translate the worker's position grammar. Free-form row labels
  // (including e.g. JSON group keys) can themselves contain "page 2".
  if(!/^(?:body line|line|page|paragraph|slide) \d+|^header (?:From|To|Date|Subject)\b/.test(raw))return raw
  return raw.replace(/\b(body line|line|page|paragraph|slide)(?= \d+)|header (?:From|To|Date|Subject)\b/g,
    token=>places.get(token)??token)
}

export function citationLocation(c:DataCitation,locale:Locale){
  const location=sourceLocation(c.location,locale)
  if(c.issueHeader)return location+(locale==='he'?' · כותרת סרוקה, עמוד סמוך ':' · Scanned header, adjacent page ')+c.issueHeader.peer
  if(c.pdfTitle)return location+(locale==='he'?' · הכותרת אומתה גם במאפייני הקובץ':' · Heading checked against PDF title fields')
  return location+(c.ocr?(locale==='he'?' · זיהוי תווים (OCR)':' · OCR'):'')
}

export function ocrNotice(n:number|undefined,locale:Locale){
  if(!n)return ''
  const count=dataCount(n,locale)
  return locale==='he'?
    'הספירה מתייחסת לטקסט שחולץ בלבד. מסמכים שעברו זיהוי תווים (OCR) · '+count+'. בדקו בעמודי המקור אם נפלו שגיאות זיהוי.':
    'Counts cover extracted text only. Documents read with OCR · '+count+'. Check the original pages for recognition errors.'
}

const notes=new Map([
  ['No matching records','לא נמצאו רשומות מתאימות.'],
  ['No matching passages.','לא נמצאו קטעים מתאימים.'],
  ['No output rows.','אין שורות בתוצאה.'],
  ['Long text values shortened for display.','טקסטים ארוכים קוצרו לתצוגה.'],
  ['Long cells abbreviated for display','תאים ארוכים קוצרו לתצוגה.'],
  ['Only a preview of the query output is shown.','מוצגת תצוגה מקדימה של תוצאות השאילתה.'],
  [textOnlyWarning,'נכלל רק טקסט שחולץ. תוכן שמופיע בתמונות בלבד לא נכלל.'],
  [ocrWarning,'טקסט זוהה במסמכים סרוקים באמצעות OCR. בדקו בעמודי המקור אם נפלו שגיאות זיהוי.'],
  ['Selected excerpts only. Counts refer to extracted passages.','מוצגים קטעים נבחרים בלבד. הספירה מתייחסת לקטעים שחולצו.'],
  ['Counts shown for the first 80 sources.','מוצגות ספירות של 80 המקורות הראשונים.'],
  ['Document records count extracted passages.','במסמכים, כל קטע שחולץ נספר כרשומה.'],
  ['Only document files were searched. Table contents were excluded.','החיפוש בוצע בקובצי מסמכים בלבד. תוכן הטבלאות לא נכלל.'],
  ['Local database snapshot at query time. Separate sources can have different snapshot times.','הנתונים משקפים את מצב מסד הנתונים המקומי בזמן השאילתה. ייתכנו הבדלי זמן בין מקורות.'],
  ['First record interpreted as column headers.','הרשומה הראשונה שימשה לכותרות העמודות.'],
  ['No header detected.','לא זוהתה שורת כותרות.'],
  ['Headers include blank, duplicate, reserved or padded names. Distinct labels assigned.','הוקצו שמות ייחודיים לעמודות בגלל כותרות ריקות, כפולות, שמורות או עם רווחים בקצוות.'],
  ['Ordinary SQLite columns only. BLOBs are hexadecimal.','נכללו רק עמודות רגילות של SQLite. ערכים בינריים מוצגים בבסיס 16.'],
  ['SQLite can store decimal values as floating point. Source rounding may apply.','ב־SQLite מספרים עשרוניים עשויים להישמר בנקודה צפה ולעבור עיגול במקור.'],
  ['Source row numbers are unavailable on some inputs and omitted from the union.','מספרי השורות אינם זמינים בכל המקורות ולכן הושמטו באיחוד.'],
  ['Division by zero produces NULL. Aggregates exclude those values.','חלוקה באפס מחזירה ערך חסר (NULL). ערכים אלה לא נכללו בחישובי הסיכום.'],
  ['Input includes floating-point values.','הקלט כולל מספרים בנקודה צפה.'],
  ['Mathematical functions rounded to 96 significant digits.','תוצאות הפונקציות המתמטיות עוגלו ל־96 ספרות משמעותיות.'],
  ['Result rounded to 96 significant digits.','התוצאה עוגלה ל־96 ספרות משמעותיות.'],
  ['Ranked by unrounded aggregate values before limiting the result.','הדירוג נקבע לפי ערכי הסיכום לפני העיגול ולפני הגבלת מספר התוצאות.'],
  ['Non-null right-side keys are unique. Values on the right can repeat for multiple matching left rows.','המפתחות שאינם חסרים בצד ימין ייחודיים. ערכים מצד ימין יכולים לחזור אם נמצאו כמה שורות מתאימות משמאל.'],
  ['Independent samples. 95% confidence interval for the difference of means, first minus second.','מדגמים בלתי תלויים. רווח סמך של 95% להפרש הממוצעים, הראשון פחות השני.'],
  ['One-step linear extrapolation. 95% prediction interval assumes independent, normally distributed errors of constant variance.','תחזית ליניארית לצעד אחד. רווח הניבוי של 95% מניח שגיאות בלתי תלויות בהתפלגות נורמלית עם שונות קבועה.'],
  ['Ordinary least squares. 95% slope interval assumes independent, normally distributed errors of constant variance. No causal inference.','שיטת הריבועים הפחותים. רווח הסמך של 95% לשיפוע מניח שגיאות בלתי תלויות בהתפלגות נורמלית עם שונות קבועה. אין להסיק מכך על סיבתיות.']
])
const patterns:[RegExp,string][]=[
  [/^Skipped entries: (\d+)$/,'פריטים שדולגו · $1'],
  [/^Excluded document \(data_locked\): (.+)$/,'מסמך נעול שלא נכלל · $1'],
  [/^Excluded document \(data_empty\): (.+)$/,'מסמך ללא טקסט קריא שלא נכלל · $1'],
  [/^Excluded document \(data_encoding\): (.+)$/,'מסמך שלא נכלל עקב בעיית קידוד · $1'],
  [/^Excerpts available from (\d+) of (\d+) matching documents\.$/,'מוצגים קטעים מתוך $1 מבין $2 המסמכים המתאימים.'],
  [/^Row (\d+) treated as headers\.$/,'שורה $1 שימשה לכותרות העמודות.'],
  [/^No text header detected\. Data starts at row (\d+)\.$/,'לא זוהו כותרות טקסט. הנתונים מתחילים בשורה $1.'],
  [/^(\d+) introductory rows before row (\d+) excluded from the table\.$/,'שורות מבוא שלא נכללו לפני שורה $2 · $1'],
  [/^(\d+) hidden worksheets omitted\.$/,'גיליונות מוסתרים שהושמטו · $1'],
  [/^(\d+) hidden rows or cells omitted\.$/,'שורות או תאים מוסתרים שהושמטו · $1'],
  [/^(\d+) cell errors left null\.$/,'תאים שגויים שנותרו ללא ערך · $1'],
  [/^(\d+) formulas without saved results left null\.$/,'נוסחאות ללא תוצאה שמורה שנותרו ללא ערך · $1'],
  [/^(\d+) saved formula results may be stale\.$/,'תוצאות שמורות של נוסחאות שעלולות להיות לא עדכניות · $1'],
  [/^Unmatched left rows: (\d+)$/,'שורות ללא התאמה בצד שמאל · $1'],
  [/^(.+): (\d+) null values excluded$/,'ערכים חסרים שהושמטו · $1 · $2'],
  [/^(.+): (\d+) incomplete pairs excluded$/,'זוגות חסרים שהושמטו · $1 · $2'],
  [/^(\d+) incomplete pairs excluded$/,'זוגות חסרים שהושמטו · $1'],
  [/^(.+) rounded to 64 significant digits\.$/,'עיגול ל־64 ספרות משמעותיות · $1'],
  [/^(.+) undefined for at least one group\.$/,'ערך שאינו מוגדר בקבוצה אחת לפחות · $1'],
  [/^(.+) needs enough valid observations and nonconstant inputs for correlation\.$/,'לחישוב מתאם נדרשות מספיק תצפיות תקינות עם ערכים שאינם קבועים · $1']
]
export function dataNotice(raw:string,locale:Locale){
  if(locale!=='he')return raw
  const known=notes.get(raw)
  if(known)return known
  for(const [pattern,translation] of patterns)if(pattern.test(raw))return raw.replace(pattern,translation)
  return raw
}
