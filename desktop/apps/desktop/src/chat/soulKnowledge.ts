import type {Conversation,Locale,Version} from './kinds'
import {layer as contextProtocol} from './strategy'
import {layer as editLayer,changedSince} from './experience'
import {repairHistory} from './executionSoul'
import {lastToolDecision,toolHistory} from './soulPolicy'

// Grounding facts for the local model. No user text, project names, file
// paths, saved prompts or model-generated labels enter this description.
// The mathematical constants are checked against the Rust source in tests.
const steps=16
const modes={
  auto:{en:'automatic, with evidence checks',he:'במצב אוטומטי, עם בדיקת התוצאות הקודמות'},
  recent:{en:'recent outcomes only, no SOUL replay',he:'מבוסס על תוצאות אחרונות בלבד, ללא שחזור ב־SOUL'},
  soul:{en:'SOUL replay with task-specific safeguards',he:'משתמש בשחזור ב־SOUL לפי מגבלות המשימה'},
  off:{en:'off, no reuse of edit outcomes',he:'כבוי, ללא שימוש חוזר בתוצאות עריכה'}
}

const bounded=(n:number,max:number)=>Number.isSafeInteger(n)&&n>=0&&n<=max

// Historical counts describe a saved route, never live spins or proof that
// the proposed operation succeeded. Ambiguous or obsolete receipts are omitted.
function replayReceipt(v:Version,policy:'auto'|'soul'){
  const choice=v.route?.choice
  if(choice){
    if(!v.project||v.layer!=='repository/1'||v.decision||choice.layer!==contextProtocol||
       choice.method!==policy||!bounded(choice.contacts,256)||
       choice.contacts%2!==0||!bounded(choice.nonlinear,choice.contacts)||!bounded(choice.observations,steps))return
    if(choice.contacts===0){
      if(!['empty','fixed','withheld','no_match'].includes(choice.reason))return
    }else if(!choice.observations||
      (policy==='soul'?choice.reason!=='evidence':!['corroborated','withheld','adaptive','fixed'].includes(choice.reason)))return
    if(choice.representedContacts!==undefined&&(!bounded(choice.representedContacts,256)||
      choice.representedContacts%2!==0||choice.representedContacts<choice.contacts))return
    return {contacts:choice.contacts,files:true}
  }
  const d=v.decision,prior=d?.prior
  if(v.project||v.layer!==editLayer||!d||d.mode!==policy||
     (d.scope!=='style'&&d.scope!=='logic')||
     !prior?.state||prior.state.scope!==d.scope||typeof prior.active!=='boolean'||
     (v.learned!==undefined&&(!Array.isArray(v.learned)||v.learned.some(s=>!s)||changedSince(v)))||
     changedSince({...v,learned:[prior]})||
     !bounded(prior.state.observations,steps)||prior.state.contacts!==2*prior.state.observations)return
  return {contacts:prior.state.contacts,files:false}
}

function state(c:Conversation,locale:Locale){
  const he=locale==='he'
  const policy=typeof c.policy==='string'&&Object.hasOwn(modes,c.policy)?c.policy:'off'
  const facts=[(he?'זיכרון העריכות כאן ':'Edit memory here is ')+modes[policy][locale]+'.']
  if(c.cutoff!==undefined)facts.push(he?'תוצאות שקדמו לאיפוס הזיכרון הוצאו משימוש.':'A forget cutoff excludes preceding outcomes.')
  const now=Date.now()
  if(policy==='off'||!c.model||!bounded(c.cutoff??0,now))return facts
  const count=repairHistory(c.messages,c.model,c.cutoff,now).length
  facts.push(he?'מספר תוצאות התיקון שנשמרו בשיחה למודל הנוכחי הוא '+count+'.':
    'This chat has '+count+' retained repair '+(count===1?'outcome':'outcomes')+' for its current model.')
  const tools=toolHistory(c,[],now).length
  if(tools)facts.push(he?'מספר תוצאות הכלים הזמינות כעת הוא '+tools+'.':
    'Eligible tool observations in this conversation total '+tools+'.')
  const last=lastToolDecision(c)
  if(last){
    const {observations,contacts,nonlinear,strategy}=last
    const name={direct:'ביצוע ישיר',standard:'המסלול הרגיל',verify:'אימות נוסף',replan:'תכנון מחדש'}[strategy]
    facts.push(he?
      'בהחלטת התזמון האחרונה של התשובה הקודמת נבחר '+name+'. תועדו '+observations+' תצפיות ו־'+contacts+' מגעים, מהם '+nonlinear+' לא־ליניאריים.':
      'The previous answer’s last scheduling pass used the '+strategy+' strategy. It recorded '+observations+' observation'+(observations===1?'':'s')+' and '+contacts+' contacts, including '+nonlinear+' nonlinear.')
  }
  if(policy==='recent'||!c.selected||!c.id)return facts
  const selected=c.versions.filter(v=>v.id===c.selected)
  const v=selected[0]
  if(selected.length!==1||v.owner!==c.id||v.model!==c.model||!bounded(v.created,now)||v.created<=(c.cutoff??0))return facts
  const receipt=replayReceipt(v,policy)
  if(receipt)facts.push(he?
    'בגרסה שנבחרה תועדו '+receipt.contacts+' מגעים לצורך '+(receipt.files?'בחירת קבצים':'קביעת היקף העריכה')+'.':
    'The selected version recorded '+receipt.contacts+' contacts for '+(receipt.files?'file selection':'edit scope')+'.')
  return facts
}

export function soulKnowledge(c:Conversation,locale:Locale='en'):string{
  if(locale==='he')return [
    'SOUL WEAK הוא רכיב חישוב מקומי שנכתב ב־Rust. הוא מדמה מערכת דינמית בחשבון מדויק בנקודה קבועה.',
    'כל ערוץ מתחיל בשני ספינים שערכם אפס. עד '+steps+' תצפיות מוזנות לפי הסדר. כל תצפית יוצרת דחף שבא במגע עם שני הספינים בזה אחר זה.',
    'במגע בין ספינים \x60a,b\x60 נסמן את ההפרש המוחלט ב־\x60s=|a−b|\x60. כיוון ההעברה \x60t\x60 נקבע לפי הסימן של \x60a−b\x60. גודלה הוא \x603s/4\x60 עד \x604/3\x60, אחר כך \x602−3s/4\x60 עד \x6012/7\x60, ומעבר לכך \x60min(s−1,1)\x60.',
    'אחרי המגע הערכים הם \x60a−t,b+t\x60 והסכום נשמר. החום במודל \x60t(a−b−t)\x60 אינו שלילי. זו כמות מתמטית שאינה מודדת את צריכת האנרגיה של המחשב.',
    'בבחירת קבצים, תוצאות שנבדקו הופכות לדחפים חיוביים או שליליים ביחידות של שמינית. המשקל תלוי בדמיון לבקשה, בעדכניות או בקשרי ייבוא בין קבצים. כאשר שני הספינים שונים מאפס ובעלי אותו סימן, מחצית מהספין השני משמשת כציון.',
    'מודל השפה מציע פעולות ומקבל קטעי קוד ומשוב מבדיקות. הצלחות חוזרות ואות חזק יכולים לשנות את בחירת הקבצים או שיטת התיקון גם כשהדירוג הרגיל שונה. בדיקות בדפדפן עשויות לאפשר עריכה ממוקדת של עיצוב או קוד בעזרת דחפים של \x60±4/3\x60.',
    'בקביעת סדר הפעולות נשמר הסדר המדויק של שש התוצאות האחרונות בכל ערוץ. תוצאות קודמות מקובצות ברביעיות. השוואת הזיכרון האיטי לתגובה העדכנית משפיעה על היקף ההקשר, מספר המקורות והעבודה במקביל. צריכת טוקנים קודמת מסייעת לקבוע את גודל ההקשר בשיחה, בלי להעיד על נכונות התשובה. כשל חדש מבטל העדפה קודמת. בין שיחות במצב אוטומטי אפשר להעביר קטגוריות של תקלות ותוצאות תיקון לאותו מודל ללא קוד או נתיבים. מאפייני ביצוע ושפת קוד כלליים מאפשרים להעדיף ניסיון בתנאים דומים. רצף תיקון שאומת מתחביר עד להרצת התוכנית יכול ללמד מה עבד לאחר השלב הראשון. כשל מקומי שנשמר מונע שימוש בתוצאות מועברות לאותה קטגוריית תקלה ושיטת תיקון, עד שמתקבלת הצלחה מקומית מאוחרת ממנו.',
    'התוצאות נשמרות בנפרד מהספינים. SOUL אינו משנה את משקלי מודל השפה, מייצר טקסט או מעניק הרשאות. טרם הוכח יתרון ייחודי למנגנון הלא־ליניארי.',
    ...state(c,locale)
  ].join('\n\n')
  return [
    'SOUL WEAK is a local, exact fixed-point Rust dynamical system (vendor/soul-runtime/src/lib.rs, src-tauri/src/soul.rs).',
    'Each replay starts with two resting spins. Up to '+steps+' ordered observations drive a channel. Each drive contacts both spins in sequence.',
    'For spins a,b and slip s=|a−b|, transfer t has the sign of a−b. Its magnitude is 3s/4 through 4/3, then 2−3s/4 through 12/7, then min(s−1,1). Outputs a−t,b+t conserve their sum. Modeled heat t(a−b−t) is nonnegative. It measures no device energy.',
    'In strategy.ts ('+contextProtocol+'), pulses in eighths encode checked outcomes weighted by topic, recency or imports. Matching nonzero signs yield half the second spin as a vote. Repeated passes with strong support can override conventional file and repair rankings. Browser checks can narrow style or script edits (±4/3 drives).',
    'The local model proposes tools and receives excerpts and feedback. soulPolicy.ts replays six recent outcomes after older four-event means. Comparing slow and fast responses adjusts tool order, source count, context and parallelism. Chat token counts inform capacity only. A fresh failure retires a preference. executionSoul.ts can reuse same-model repair categories across automatic chats without code or paths. Checked profiles and complete syntax-to-runtime repair paths teach comparable successor tactics. A retained local failure blocks transferred evidence for that repair category and tactic until a strictly later local pass.',
    'Saved outcomes live outside the spins. SOUL does not train model weights, generate language or grant permission. No distinct nonlinear advantage is established.',
    ...state(c,locale)
  ].join(' ')
}
