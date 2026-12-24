import {invoke,Channel} from '@tauri-apps/api/core'
import {uid} from './tools'
import type {DataProgress,DatasetRef} from './dataTypes'
import type {Locale} from './kinds'
import {dataCount,dataSize} from './dataDisplay'

export async function dataJob<T>(owner:string,request:object,signal:AbortSignal,update:(p:DataProgress)=>void,
  previous?:DatasetRef[]){
  signal.throwIfAborted()
  const id=uid(),events=new Channel<DataProgress>()
  let done=false
  events.onmessage=e=>{if(!done&&!signal.aborted)update(e)}
  const cancel=()=>void invoke('data',{message:{op:'stop',owner,id},events}).catch(()=>{})
  signal.addEventListener('abort',cancel,{once:true})
  try{
    const result=await invoke<T>('data',{message:{...request,id,owner},events})
    // A picker can commit before the native stop reaches it. Withdraw only
    // the newly issued tokens, even when our original signal is cancelled.
    if(signal.aborted&&previous&&'op' in request&&(request.op==='pick'||request.op==='connect')&&Array.isArray(result)){
      const kept=new Set(previous.map(s=>s.id))
      const sources=[...new Set(result.map(r=>r?.id).filter(token=>typeof token==='string'&&/^[a-f0-9]{32}$/.test(token)&&!kept.has(token)))]
      if(sources.length)await dataJob(owner,{op:'revoke',sources},new AbortController().signal,()=>{}).catch(()=>{})
    }
    signal.throwIfAborted()
    return result
  }finally{done=true;signal.removeEventListener('abort',cancel)}
}

export function dataError(e:unknown,locale:Locale){
  const code=e instanceof Error?e.message:String(e)
  const messages:Record<string,[string,string]>={
    data_demand:['I couldn’t verify a single final quantity. Check whether the requirement is a total or an additional amount.','לא הצלחתי לאמת כמות סופית אחת. בדקו אם הדרישה מציינת את הסכום הכולל או רק את התוספת.'],
    data_pricing:['The offer has pricing conditions I can’t include reliably. Check the billing period, minimum order, fees and discounts.','בהצעה יש תנאי תמחור שלא הצלחתי לחשב במדויק. בדקו את תקופת החיוב, הזמנת המינימום, התוספות וההנחות.'],
    data_disk:['Choose a working folder with more space.','יש לבחור תיקיית עבודה עם יותר מקום פנוי.'],
    data_memory:['Memory is tight. Retry with fewer columns or smaller partitions.','אין מספיק זיכרון. נסו פחות עמודות או מקטעים קטנים יותר.'],
    data_model_pressure:['The local model paused to protect available memory. Direct calculations are still available.','המודל המקומי הושהה כדי לשמור על הזיכרון הזמין. חישובים ישירים עדיין זמינים.'],
    data_model_stalled:['The local model stopped responding. The stalled request was stopped.','המודל המקומי הפסיק להגיב והבקשה נעצרה.'],
    data_model_interrupted:['The local model was interrupted before it finished.','פעולת המודל המקומי הופסקה לפני שהושלמה.'],
    context_limit:['The question and evidence exceeded the local model’s context window.','השאלה והראיות חרגו מגודל ההקשר של המודל המקומי.'],
    data_verification:['The result failed its consistency checks. No figures were published.','התוצאה לא עברה את בדיקות העקביות. לא פורסמו מספרים.'],
    data_timeout:['The local analysis exceeded its time limit. Narrow the question or partition the data.','הניתוח המקומי חרג ממגבלת הזמן. צמצמו את השאלה או חלקו את הנתונים.'],
    data_busy:['Another local operation is using the available resources.','פעולה מקומית אחרת משתמשת במשאבים הזמינים.'],
    data_changed:['The source changed. Refresh the sources or close the application writing to the database.','המקור השתנה. רעננו את המקורות או סגרו את היישום שכותב למסד הנתונים.'],
    data_missing:['Reconnect the drive or select the source again.','חברו מחדש את הכונן או בחרו שוב במקור.'],
    data_expired:['Access expired. Remove and reconnect the source.','הגישה פגה. הסירו וחברו את המקור מחדש.'],
    data_duplicate:['Two selections contain the same file. Remove the overlap before querying.','אותו קובץ מופיע בשני מקורות. הסירו את הכפילות.'],
    data_connection:['Check the local server, port and database name.','בדקו את השרת המקומי, היציאה ושם מסד הנתונים.'],
    data_credentials:['Check the database credentials.','בדקו את פרטי ההתחברות למסד הנתונים.'],
    data_readonly:['Use a database account with read-only access.','יש להשתמש בחשבון עם גישה לקריאה בלבד.'],
    data_keychain:['Keychain access is required for this connection.','נדרשת גישה לצרור המפתחות עבור החיבור.'],
    data_duplicate_join:['The join key repeats in the second table. Choose a unique key to avoid counting rows twice.','המפתח בטבלה השנייה אינו ייחודי. בחרו מפתח ייחודי כדי למנוע ספירה כפולה.'],
    data_currency:['The selection includes multiple currencies. Group or filter by currency before combining amounts.','נמצאו כמה מטבעות. יש לקבץ או לסנן לפי מטבע לפני חיבור סכומים.'],
    data_statistics:['This analysis needs more valid observations. Forecasts require distinct time values.','נדרשות עוד תצפיות תקינות. תחזית דורשת נקודות זמן ייחודיות.'],
    data_schema:['The tables have different schemas. Select a specific table or use a shared key.','מבנה הטבלאות שונה. בחרו טבלה מסוימת או מפתח משותף.'],
    data_column:['I couldn’t resolve the column unambiguously. Specify the table and field.','ציינו במפורש את הטבלה והעמודה.'],
    empty_model_output:['The local model returned an empty response. I couldn’t verify the requested calculation.','המודל המקומי לא החזיר תשובה ולכן לא ניתן לאמת את החישוב.'],
    data_sql:['I couldn’t verify a read-only query against the selected tables.','לא ניתן לאמת שאילתה לקריאה בלבד מול הטבלאות שנבחרו.'],
    data_sql_function:['That query uses a function outside the local calculation tools.','השאילתה משתמשת בפונקציה שאינה זמינה בחישוב המקומי.'],
    data_sql_complex:['This query needs to be split into smaller calculations.','יש לפצל את השאילתה לחישובים קטנים יותר.'],
    data_sql_column:['A field or alias could not be resolved. Check the selected table headers.','לא ניתן לזהות עמודה או כינוי. בדקו את כותרות הטבלה.'],
    data_sql_type:['An operation does not match the source data types.','הפעולה אינה תואמת לסוגי הנתונים במקור.'],
    data_program:['This program uses unsupported Python syntax or operations.','התוכנית כוללת פעולות או תחביר שאינם נתמכים.'],
    data_program_limit:['The calculation reached its local budget. Aggregate the input before running the program.','החישוב הגיע למגבלה המקומית. יש לסכם את הנתונים לפני הפעלת התוכנית.'],
    data_program_stream:['This algorithm needs more rows in memory than the Mac can safely process at once. Use a streaming calculation with update and finish, or group the rows in SQL. No sample was used.','האלגוריתם דורש יותר שורות בזיכרון מהמותר בחישוב יחיד. אפשר לעבד בקבוצות עם update ו־finish או לסכם ב־SQL. לא נעשה שימוש במדגם.'],
    data_program_result:['Return one dictionary or up to 100 records with the same fields.','יש להחזיר מילון אחד או עד 100 רשומות עם אותם שדות.'],
    data_numeric:['Inconsistent numeric values prevented an exact calculation.','ערכים מספריים לא עקביים מונעים חישוב מדויק.'],
    data_coverage:['The counts do not add up to the source totals. No result was published.','הספירות אינן תואמות לסיכומים במקורות. לא הוצגה תוצאה.'],
    data_no_text:['No readable text was found. Try a clearer scan or a PDF with selectable text.',
      'לא נמצא טקסט קריא. נסו סריקה ברורה יותר או קובץ PDF שאפשר לבחור בו טקסט.'],
    data_record:['Check the file for malformed records or incompatible types.','בדקו את הקובץ לאיתור רשומות פגומות או סוגי נתונים לא תואמים.'],
    data_locked:['Unlock the protected document or supply a readable copy.','פתחו את נעילת המסמך או בחרו עותק קריא.'],
    data_encoding:['Save the text in UTF-8 and refresh the source.','שמרו את הטקסט בקידוד UTF-8 ורעננו את המקור.'],
    data_unsafe_xml:['Unsafe XML content blocked.','תוכן XML לא בטוח נחסם.'],
    data_duplicate_field:['A field name is repeated. Use distinct column headers.','שם העמודה מופיע כמה פעמים. בחרו כותרות ייחודיות.'],
    data_archive_limit:['The expanded document exceeds the safe extraction limit.','המסמך חורג ממגבלת החילוץ הבטוח.'],
    data_record_limit:['A record exceeds the local size limit.','רשומה חורגת ממגבלת הגודל המקומית.'],
    data_date:['Check for invalid or ambiguous date values.','בדקו אם יש תאריכים שגויים או דו-משמעיים.'],
    data_nested_table:['Select a flat table or extract the nested records first.','בחרו טבלה שטוחה או חלצו קודם את הרשומות המקוננות.'],
    data_expression:['Use arithmetic on named fields or supported aggregates.','השתמשו בפעולות חשבון על עמודות או בסיכומים נתמכים.'],
    data_empty:['No readable data was found.','לא נמצאו נתונים קריאים.'],
    data_excluded:['A SOULDEX exclusion marker protects this source. Choose another source.','המקור הזה מוגן באמצעות סמן החרגה של SOULDEX. בחרו מקור אחר.'],
    data_unsupported:['This file type is unsupported. Choose a supported file or export the data to CSV, Parquet or plain text.','סוג הקובץ אינו נתמך. בחרו קובץ נתמך או ייצאו את הנתונים לקובץ CSV, לקובץ Parquet או לטקסט רגיל.'],
    data_limit:['This operation exceeds the local resource limit. Narrow the selection or filter the result.','הפעולה חורגת ממגבלת המשאבים. צמצמו את הבחירה או סננו את התוצאות.'],
    data_rule_format:['I couldn’t read this table row by row. Save it as CSV or XLSX and select it again.',
      'לא הצלחתי לקרוא את הטבלה שורה אחר שורה. שמרו אותה כקובץ CSV או XLSX ובחרו אותה שוב.'],
    data_unavailable:['The local data engine is unavailable.','מנוע הנתונים המקומי אינו זמין.'],
    data_table:['Choose a table available in the selected source.','בחרו טבלה הזמינה במקור שנבחר.']
  }
  return (messages[code]??['I couldn’t verify this analysis. Check the source format and requested fields.',
    'לא הצלחתי לאמת את הניתוח. בדקו את סוג הקובץ והשדות המבוקשים.'])[locale==='he'?1:0]
}
type ProgressPresentation={label:string;counter?:string;range?:{value:number,total:number};unknownTotal?:boolean;scope?:string}

// These are counters for the reported stage, never the whole user request.
// A file or retry can start another counter at zero. A native query may
// report only its start, and a scan/database stream may have no total.
export function dataProgressPresentation(p:DataProgress,locale:Locale):ProgressPresentation{
  const t=(en:string,he:string)=>locale==='he'?he:en
  const {phase,current,total}=p
  const countValid=Number.isSafeInteger(current)&&current>=0
  const totalValid=Number.isSafeInteger(total)&&total>=0
  const bounded=countValid&&totalValid&&total>0&&current<=total
  const count=countValid?dataCount(current,locale):undefined
  const position=(n:number)=>'\u2066'+dataCount(n,locale)+' / '+dataCount(total,locale)+'\u2069'
  const open=(label:string):ProgressPresentation=>({label,counter:count,unknownTotal:countValid&&total===0})
  const measured=(label:string,counter:string):ProgressPresentation=>({label,counter,range:{value:current,total}})
  if(phase==='scan')return open(t('Folder entries checked','פריטים שנבדקו בתיקיות'))
  if(phase==='verify')return open(t('Document byte checks completed','מסמכים שתוכנם נבדק'))
  if(phase==='inspect'){
    const label=t('Inspecting source','בדיקת מקור')
    // Inspection reports a zero-based position, not a completed count.
    // Unrequested sources may have been skipped in the loop.
    return bounded&&current<total?{label,counter:position(current+1)}:{label}
  }
  if(phase==='partition'||phase==='documents'){
    const label=phase==='partition'?t('Parquet files checked','קובצי Parquet שנבדקו'):
      t('Documents checked for indexing','מסמכים שנבדקו לצורך יצירת האינדקס')
    return bounded?measured(label,position(current)):open(label)
  }
  if(phase==='stream')return open(t('Rows processed locally','שורות שעובדו מקומית'))
  if(phase==='index')return {...open(t('Records indexed locally','רשומות שנוספו לאינדקס המקומי')),
    scope:t('Current table','הטבלה הנוכחית')}
  if(phase==='rules_read')return bounded?{label:t('Rows read','שורות שנקראו'),counter:position(current)}:open(t('Rows read','שורות שנקראו'))
  if(phase==='rules_search'){
    const label=t('Comparing columns','השוואת העמודות')
    return bounded?measured(label,Math.floor(100*current/total)+'%'):{label}
  }
  if(phase==='rules_check'){
    const label=t('Checking every row again','בדיקה חוזרת של כל השורות')
    return bounded?measured(label,position(current)):{label}
  }
  if(phase==='reduce')return {label:t('Calculating across the selected rows','חישוב ישיר על הנתונים')}
  if(phase==='read'){
    if(total===0)return open(t('Rows read from database','שורות שנקראו ממסד הנתונים'))
    const label=t('Reading file','קריאת קובץ')
    return bounded?measured(label,'\u2066'+dataSize(current,locale)+' / '+dataSize(total,locale)+'\u2069'):{label}
  }
  const label=phase==='query'?t('Calculating results','חישוב התוצאות'):t('Reading data','קריאת הנתונים')
  // (0, 1) is the native one-shot query's start, not measured progress.
  return phase==='query'&&bounded&&(total>1||current>0)?
    measured(label,Math.floor(100*current/total)+'%'):{label}
}

export function dataPhase(p:DataProgress,locale:Locale){
  const {label,counter}=dataProgressPresentation(p,locale)
  return counter===undefined?label:label+' · '+counter
}
