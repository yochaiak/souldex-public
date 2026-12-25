import {allowedTopic} from './researchIntent'
import type {Message} from './kinds'
import {commonForms} from './hebrewForms.ts'

const drawing=/^(?:(?:please|kindly)\s+|(?:can|could|would|will) you (?:please )?|(?:אפשר |בבקשה |אתה יכול |את יכולה ))*(?:(?:draw|paint|illustrate|sketch)\b|(?:לצייר|לאייר|לשרטט|צייר|תצייר|ציירי|תציירי|אייר|תאייר|איירי|שרטט|תשרטט)(?:ו|י)?(?:\s|$))/iu
const make=/^(?:please |(?:can|could|would) you (?:please )?|אפשר |בבקשה |אתה יכול )*(?:(?:generate|make|create|design|render|produce|give me)\b|(?:ליצור|להכין|לעצב|לייצר|תיצור|תצרי|צור|צרי|תכין|תכיני|הכן|הכיני|עצב|תעצב|תייצר|ייצר)(?:ו)?\s)/iu
const object=/\b(?:photo(?:graph)?|picture|illustration|image|drawing|artwork|wallpaper|logo|icon|poster|sketch|painting)\b|(?:^|\s)(?:צילום|תמונה|איור|ציור|פוסטר|כרזה|לוגו|אייקון|טפט|איקון|סקיצה)(?=[\s.,?!]|$)/iu
const product=/\b(?:app|web ?app|website|library|react|vue|angular|processing|gallery|html|python|typescript|javascript|code|script|component|generator|editor|dashboard|application|game|function|class|model|api|repository|command|prompt|page|diagram|chart)\b|(?<!\p{L})[ובכלמש]?(?:ה)?(?:אתר(?:ים)?|קוד|אפליקציה|אפליקציית|אפליקציות|משחק|מחולל|מודל|פונקציה|פרומפט|פקודה|תרשים|דיאגרמה|דוח|מצגת)(?!\p{L})/iu
const modify=/^(?:please |בבקשה )*(?:(?:make (?:it|the)|change|recolou?r|redraw|revise|add|remove|switch|replace|brighten|darken|lighten|crop|rotate)\b|(?:שנה|תשנה|החלף|תחליף|תוסיף|הוסף|תסיר|הסר|צבע|תצבע|תבהיר|תכהה|תהפוך|תעשה)(?:י)?(?:\s|$))/iu
const photo=/\b(?:photoreal(?:ism|istic)?|photo[- ]realistic|realistic photo(?:graph)?|photograph|photo)\b|פוטו[ -]?ריאליסטי|(?:^|\s)צילום(?=[\s.,?!]|$)/iu
const explicit=/\b(?:nud(?:e|ity|es)|naked|undressed|topless|porn\w*|fetish\w*|nsfw|erotic\w*|sexual\w*|sexy|undress|bare breast\w*)\b|עירו[םמ]|עירומ|ערומ|פורנו|אירוטי|מיניו?ת|הפשט(?!ה)|בלי בגדים|ללא בגדים/iu

const explanation=/\b(?:draw (?:a |the |some |any )?(?:conclusions?|comparisons?|parallels?|inferences?|attention)|draw (?:from|on)|illustrate (?:how|why|what|when|the (?:difference|relationship|concept))|(?:illustrate|draw) .{0,80}\b(?:example|analogy|explanation))\b/iu
// "Draw up a plan" and "draw a table with three columns" ask for text. A table
// with a vase on it is still a drawing.
const textual=/\bdraw(?:ing)? up\b|\b(?:draw|sketch)(?: out)? (?:me |us )?(?:an?|the|my|our) (?:[\p{L}-]+ ){0,2}(?:schedule|timetable|budget|agenda|itinerary|contract|agreement|e-?mail|checklist|list|outline for|plan for)\b|\btable (?:of|comparing|showing|listing|with (?:[\p{L}\d-]+ ){0,3}(?:columns?|rows?))\b|(?<!\p{L})ה?(?:טבל[הת]|טבלאות|לוח זמנים|רשימ[הת]|תקציב|סדר יום|חוזה|הסכם)(?!\p{L})/iu
const capability=/^(?:(?:can|could|do) you (?:draw|paint|illustrate|sketch|create|make|generate)(?: (?:pictures|illustrations|images|photos|logos|icons|anything))?|(?:אתה יכול|את יכולה|אפשר) (?:לצייר|ליצור|לייצר)(?: תמונות| איורים| ציורים)?)\s*\?*$/iu

// Distinguish browsing for an existing image from commissioning new art.
// The captured subject is the only text eligible to leave the device.
const display=[
  /^(?:please |can you |could you )?show me what (.+?) (?:looks?|looked) like$/iu,
  /^(?:האם |אפשר |בבקשה |אתה יכול |את יכולה )*(?:תרא[הי]|הראה|תציג|להראות|לראות)(?: לי)? איך נרא(?:ה|ית|ים|ות) (.+)$/u,
  /^(?:(?:please|kindly|hey)[ ,]+|(?:can|could|will|would) you (?:please )?|(?:can|could|may) i (?:please )?|(?:i'd|i would) (?:love|like) to )*(?:(?:show|give|find|fetch|get|send|bring|pull up|display|retrieve|see|have|share|look up|search for|i (?:want|need|would like)|i'd like)(?: me| us| to see| for me)? )?(?:(?:an?|the|some|one|good|real|actual|beautiful|nice|clear|high[- ]quality|large|existing|free|public|wildlife) )*(?:images?|pics?|pictures?|photos?|photographs?|wallpapers?) (?:of|showing|depicting|for|featuring) (.+)$/iu,
  /^(?:(?:please|can you|could you) )?(?:show|find|give|send|bring|get|display|i want|i need|i'd like|i would like)(?: me)? (?:an? |the )?(.{1,120}?) (?:images?|pics?|pictures?|photos?|photographs?|wallpapers?)$/iu,
  /^(?:(?:בבקשה|אפשר|אנא|היי|שלום|האם|אתה יכול|את יכולה|תוכל|תוכלי|אני רוצה|אני צריך|אני צריכה|בא לי|הייתי רוצה|אשמח)[ ,]+)*(?:(?:תרא[הי]|ת?ציג[יו]?|הראה|הראי|הצג|ת?ביא[יו]?|הבא|ת?שלח[יו]?|ת?מצא[יו]?|מצא|ת?חפש[יו]?|תן|תני|לראות|להראות|להציג|להביא|לקבל|למצוא|לחפש|שלח)(?: לי| לנו)?(?: בבקשה)?(?: ברשת| באינטרנט)? )?ל?(?:תמונ(?:ה|ת|ות)|צילום(?:ים)?|תצלום|תצלומים)(?: (?:מדהימה|אחת|יפה|אמיתית|אמיתי|טובה|ברורה|מהאינטרנט|מהרשת|בבקשה))?(?: של)? (.+)$/u,
  /^(?:(?:תראה|תציג|הראה|הצג|תן|תביא|שלח|מצא)(?: לי)? )(.{1,120}?) (?:בתמונה|בצילום)$/u,
  /^(?:(?:por favor|s'il te plaît|bitte) )?(?:mu[eé]strame|ens[eé]ñame|busca|quiero ver|montre[- ]moi|trouve|je veux voir|mostra[- ]me|mostrami|me mostre|mostre|zeige? mir|finde|покажи(?: мне)?|أرني|اعرض لي|ابحث عن) (?:una? |une |ein(?:e|en)? |uma )?(?:foto|imagen|image|photo|imagem|immagine|bild|фото|картинку|صورة)(?: de| d'| da| di| von| لـ| ل)?\s*(.+)$/iu,
  /^(.{1,100}?)(?:の(?:画像|写真)を(?:見せて|表示して)|의 사진을 보여줘)$/u,
  /^(?:给我看看|给我看|显示|找一张)(.{1,100}?)的(?:照片|图片)$/u,
]
const createArt=/^(?:i need|i want|i'd like|i would like|make me|give me|please|can i get|אשמח ל|אני רוצה|בא לי|תן לי|תעשה לי|תכין לי|עשי לי|אפשר|תוכל|תוכלי).{0,55}(?:ציור|איור|לוגו|כרזה|סקיצה|לצייר|שתצייר|שתיצור|תייצר|ליצור תמונה|illustration|drawing|painting|sketch|poster|logo|draw (?:me )?an? |create (?:me )?an? (?:image|picture))/iu
const foreignDraw=/^(?:dibuja|dib[uú]jame|dessine|dessinez|zeichne|male mir|desenhe|disegna|нарисуй|ارسم|描いて|画一[张幅])(?:\s|.)/iu
const restricted=/desnud[oa]s?\b|nudité|nackte?|обнаж|порн|عاري|إباحي|裸体|누드|ヌード/iu
const decline=/^(?:don't|do not|never|no need to|avoid|without|אל|לא|בלי|אין צורך)\s/iu

function normalized(text:string){
  return commonForms(text.normalize('NFKC').replace(/[‘’]/gu,"'").replace(/\p{Cf}/gu,'').replace(/\s+/gu,' ').trim()
    .replace(/(?:[, ]+(?:בבקשה|please|thanks|por favor|s'il vous plaît|תודה))?[.!?؟。！ ]*$/iu,''))
}

function subject(text:string,generated:boolean){
  if(generated)return text.match(/(?:photo(?:graph)?|image|picture) (?:of|showing) (.+)$|(?:צילום|תמונה)(?: פוטו[ -]?ריאליסטית?)? של (.+)$/iu)?.slice(1).find(Boolean)
  for(const pattern of display){
    const match=pattern.exec(text)
    if(match?.[1])return match[1]
  }
}

export function visualIntent(last:Message,prior?:Message,selected?:'draw'|'photo'){
  if(last.role!=='user'||last.mode==='chat'||last.mode==='build'||last.attachments?.length)return
  const text=normalized(last.content)
  if(!text||product.test(text)||explanation.test(text)||capability.test(text)||decline.test(text))return
  if(/^(?:please )?(?:change|switch) (?:the )?(?:topic|subject|conversation)\b|^(?:שנה|תשנה|תחליף) (?:את )?ה?נושא(?:\s|$)/iu.test(text))return
  const revision=prior?.role==='assistant'&&prior.state==='done'&&prior.illustration&&modify.test(text)
  const request=subject(text,false)
  if(!revision&&drawing.test(text)&&textual.test(text)&&!object.test(text.replace(drawing,'')))return
  const generate=!!revision||drawing.test(text)||make.test(text)&&object.test(text.slice(0,122))||
    createArt.test(text)||foreignDraw.test(text)
  if(!generate&&!request&&!selected)return
  if(explicit.test(text)||restricted.test(text))return {kind:'unsafe' as const}
  if(request||photo.test(text)||selected==='photo'&&!generate){
    const real=photo.test(text)||/\b(?:photos?|photographs?|existing|actual|real|online|archive|from the web)\b|צילום|תצלום|אמיתית|מהאינטרנט|מהרשת/iu.test(text)
    return {kind:'photo' as const,topic:request??(!revision&&generate?subject(text,true):undefined),
      generate:!request&&generate,allowDrawing:!real}
  }
  return {kind:'draw' as const,previous:revision?prior.illustration:undefined}
}

// Image commissions can use the verified raster generator. Drawings,
// editable illustrations, revisions and requests to find existing photos
// keep their existing paths. A model-selected tool cannot grant generation.
export function explicitImageGeneration(messages:Message[]){
  const last=messages.at(-1)
  if(!last)return false
  const intent=visualIntent(last,messages.at(-2))
  if(!intent||intent.kind==='unsafe')return false
  if(intent.kind==='photo'&&!intent.generate||intent.kind==='draw'&&intent.previous)return false
  const text=normalized(last.content)
  const command=text.match(/\b(?:generate|create|make|render|produce)\b(.{0,90})|(?:ליצור|להכין|לייצר|תיצור|תצרי|צור|צרי|תכין|תכיני|הכן|הכיני|תייצר|ייצר)(?:ו)?\s(.{0,90})/iu)
  const brief=command?.[1]??command?.[2]??(intent.kind==='photo'&&drawing.test(text)?text:'')
  // Use the first requested visual object. An illustration that contains
  // an image or photograph still requests an editable illustration.
  const noun=brief.match(/\b(?:images?|pictures?|photographs?|photos?|illustrations?|drawings?|paintings?|logos?|icons?|posters?|sketch(?:es)?)\b|(?:^|\s)(?:תמונה|תמונות|צילום|תצלום|איור|ציור|לוגו|אייקון|פוסטר|סקיצה)(?=[\s.,?!]|$)/iu)?.[0].trim()
  return !!noun&&/^(?:images?|pictures?|photographs?|photos?|תמונה|תמונות|צילום|תצלום)$/iu.test(noun)
}

export function photoQuery(messages:Message[]):string|undefined{
  const last=messages.at(-1)
  if(!last)return
  const intent=visualIntent(last,messages.at(-2))
  if(intent?.kind!=='photo'||!intent.topic)return
  return publicPhotoTopic(messages,intent.topic)
}

export function publicPhotoTopic(messages:Message[],candidate:string){
  const topic=candidate.replace(/^(?:an?|the|un|una|un[eo]|um|einem?|einer|של) /iu,'')
    .replace(/(?: online| on the web| from the internet| מהאינטרנט| ברשת| מהאתר| באינטרנט| אמיתי| אמיתית| באיכות גבוהה)$/iu,'').trim()
  if(!allowedTopic(messages,topic)||!/^[\p{L}\p{N} '’״׳.,-]+$/u.test(topic)||!/\p{L}/u.test(topic)||
    /\d{6}|\S{40}|\b(?:it|my|our|his|her|your|this|that|them|above|me|attached|mine|private|you|previous|earlier|localhost|contact|address|invoice)\b|שלי|שלנו|הקודם|אות[והם]|שלו|שלה|הזה|הזאת|ההיא|מצורפ|^זה$/iu.test(topic))return
  return topic
}

