import type {DataPlan,DataReceipt,DatasetRef} from './dataTypes'
import type {Locale} from './kinds'
import {dataCount} from './dataDisplay'

// Only a whole-collection question with no requested filter, metric, topic,
// output file or comparison can choose this model-independent discovery.
const broad=/^(?:what (?:does (?:this|the) data|do (?:these data|these files|the data)) (?:say|show|tell (?:me|us))|what (?:can (?:we|you|i) (?:learn|find out|understand) from|is in) (?:this|the|these) (?:data|collection|files)|(?:give|show) (?:me )?(?:an? |the )?(?:overview|summary) of (?:this|the|these) (?:data|collection|files)|(?:describe|summari[sz]e|analy[sz]e) (?:this|the|these) (?:data|collection|files)|מה (?:הנתונים (?:האלה |האלו )?(?:אומרים|מספרים|מראים)|אפשר ללמוד מ(?:הנתונים|האוסף|הקבצים)(?: האלה| האלו)?|יש ב(?:נתונים|אוסף|קבצים)(?: האלה| הזה| האלו)?)|(?:תן|תני|הצג|הציגי|תציג|סכם|סכמי|נתח|נתחי) (?:לי )?(?:סקירה של |סיכום של |את )?(?:הנתונים|האוסף|הקבצים)(?: האלה| הזה| האלו)?)$/iu

export function mixedOverview(ask:string,refs:DatasetRef[],documents:number){
  const files=refs.reduce((n,r)=>n+r.files,0)
  const full=refs.every(r=>!r.live&&r.formats&&Object.values(r.formats).every(n=>Number.isSafeInteger(n)&&n>0)&&
    Object.values(r.formats).reduce((n,x)=>n+x,0)===r.files)
  const text=ask.normalize('NFKC').trim().replace(/^(?:please |בבקשה )/iu,'').replace(/[.!?…]+$/u,'').replace(/\s+/gu,' ')
  return full&&documents>0&&documents<files&&!/[\p{C}]/u.test(ask)&&text.length<=180&&broad.test(text)
}

export function overviewPlan(inventory:'files'|'collection'):DataPlan{
  return {kind:'overview',inventory,table:'*',join:'',left:'',right:'',terms:'',filters:[],group:[],metrics:[],
    sort:'',descending:false,limit:0,format:'none',explain:false}
}

const plain=(s:string)=>s.replace(/[\p{C}\[\]<>*_#~|`]/gu,' ').slice(0,200)
export function collectionOverviewAnswer(d:DataReceipt,inventory:DataReceipt,documents:number,locale:Locale){
  const t=(en:string,he:string)=>locale==='he'?he:en
  const n=(x:number)=>dataCount(x,locale)
  const formats=inventory.rows.map(([ext,count])=>plain(ext!)+' · '+count).join(', ')
  const manifest=t('Selected files','קבצים שנבחרו')+' · **'+inventory.total+'**\n\n'+formats
  const o=d.collectionOverview
  if(!o)return manifest+'\n\n'+t('I verified the file inventory. Table counts and document excerpts could not be completed.',
    'אימתתי את רשימת הקבצים. לא הושלמו ספירת הטבלאות וחילוץ קטעי המסמכים.')
  const sort=(rows:(string|null)[][])=>JSON.stringify([...rows].sort((a,b)=>String(a[0]).localeCompare(String(b[0]))))
  if(o.documents!==documents||String(o.files)!==inventory.total||sort(o.formats)!==sort(inventory.rows))throw Error('data_verification')
  const parts=[manifest,
    t('Structured data','נתונים מובנים')+' · '+n(o.inspectedTableFiles)+' / '+n(o.tableFiles)+' '+t('files inspected','קבצים נבדקו')+
    '. '+n(o.tables)+' '+t('tables discovered in those files','טבלאות נמצאו בקבצים אלה')+'.']
  for(const [i,row] of d.rows.slice(0,8).entries()){
    const fields=o.schema[i].columns.map(c=>plain(c.name)+' ('+plain(c.type)+')').join(', ')
    parts.push(plain(row[1]!)+' · **'+row[3]+'** '+t('rows','שורות')+' · '+row[2]+' '+t('fields','שדות')+
      (fields?'\n'+fields:''))
  }
  if(d.rows.length<o.tables||o.inspectedTableFiles<o.tableFiles)
    parts.push(t('Exact row counts are shown only for the inspected, displayed tables. The remaining tables have no reported row count.',
      'מספרי השורות המדויקים מוצגים רק לטבלאות שנבדקו ומופיעות בתוצאה. לא דווח מספר שורות לטבלאות הנותרות.'))
  parts.push(t('Document evidence','ראיות ממסמכים')+' · '+n(o.readableDocuments)+' / '+n(o.documents)+' '+
    t('document files read','קובצי מסמכים נקראו')+' ('+n(o.selectedDocuments)+' '+t('selected for reading','נבחרו לקריאה')+'). '+
    t('Selected excerpts use extracted text; full document coverage and OCR were outside this initial overview.',
      'הקטעים הנבחרים מבוססים על טקסט שחולץ. סקירה ראשונית זו אינה כוללת כיסוי מלא של המסמכים או OCR.'))
  for(const [i,c] of d.citations.slice(0,4).entries())
    parts.push(plain(c.name)+' [S'+(i+1)+']\n'+plain(c.text))
  if(!d.complete)parts.push(t('This overview has partial coverage. Table structure and document excerpts are separate evidence; a conclusion across the collection requires further checks.',
    'כיסוי הסקירה חלקי. מבנה הטבלאות וקטעי המסמכים הם ראיות נפרדות. מסקנה על כלל האוסף דורשת בדיקות נוספות.'))
  parts.push(t('Ask “Investigate this collection further” to run deeper checks across these sources.',
    'כתבו ״חקור את האוסף הזה לעומק״ כדי לבצע בדיקות נוספות במקורות האלה.'))
  return parts.join('\n\n')
}
