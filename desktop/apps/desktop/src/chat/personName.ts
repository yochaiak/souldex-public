import {alsoWord,familyName,firstName,followsName,futureVerb,ordinaryWord,otherWords,personVerb,seldomWord,isThing,towns,verbNames} from './firstNames'

// One person stands in a letter as "Dana Levi", "Dana", "Ms. Levi", "D. Levi" and
// "לדנה". A corrected name has to change in all these forms, and "Tom Levi" and
// "Dana Katz", who are other people, must stay.

export type Person={title:string,given:string[],family:string[]}
export type Range={start:number,end:number}
export type Change=Range&{now:string}
type Word=Range&{raw:string,key:string,gap:string,title:boolean,last:boolean}
/** `left` are places with a part of the name that may mean something else, `others` are other people and `near` the places of those with the same first name. */
export type Renaming={changes:Change[],left:Change[],others:string[],near:Change[]}

/** The same text with one kind of quotation mark, dash and small letters. Every position stays the same. */
export const fold=(text:string)=>text.replace(/[’‘´׳]/gu,"'").replace(/[“”„״]/gu,'"').replace(/[‐‑‒–—−־]/gu,'-').replace(/[\u00a0\u202f\u2009]/gu,' ')
  .replace(/\p{Lu}/gu,letter=>{const low=letter.toLowerCase();return low.length===letter.length?low:letter})
export const hebrewText=(text:string)=>/[א-ת]/u.test(text)
/** How many letters have to change. */
export function distance(a:string,b:string){
  let row=[...Array(b.length+1).keys()]
  for(const [i,x] of [...a].entries()){
    const next=[i+1]
    for(const [j,y] of [...b].entries())next.push(Math.min(row[j+1]+1,next[j]+1,row[j]+Number(x!==y)))
    row=next
  }
  return row[b.length]
}

const titles=new Set(['mr','mrs','ms','miss','mx','dr','prof','professor','doctor','sir','rabbi','pastor','judge','adv','rev','eng','capt','maj','sgt','lt','col','gen','atty',"גב'",'גברת','הגברת','מר','אדון','האדון','ד"ר','דוקטור',"פרופ'",'פרופסור','עו"ד','הרב','הרבנית'])
const particles=new Set(['ben','bar','bin','ibn','abu','van','von','de','da','di','del','la','le','el','al','בן','בת','בר','אבו','אל','דה','ואן','פון'])
// Words that can begin a sentence or stand in a title with a capital letter without being a name.
export const light=new Set(('a an the and or but for from to of in on at by with about as is was are were be been has have had do does did will would can could should must may might it its it\'s this that these those he she they we you i me him her them us his hers our your their my mine '+
  'i\'m im i\'ve i\'d i\'ll he\'s she\'s that\'s there\'s here\'s who\'s what\'s let\'s we\'re we\'ve we\'ll they\'re they\'ve you\'re you\'ve isn\'t aren\'t wasn\'t don\'t '+
  'who which what when where why how if because since until after before during while please dear hi hello hey thank thanks not no yes all both also only so then than there here if once one some any each every new old '+
  // "Letter to Mr. Novak Regarding Heating Repair"
  're regarding concerning requesting confirming thanking recommending informing asking inviting announcing following describing declining accepting reporting addressing seeking notifying reminding apologizing complaining expressing outlining supporting welcoming congratulating explaining proposing '+
  'של את על עם אל לא כן גם רק זה זאת עד בערך בסביבות לקראת בדיוק זו הוא היא הם הן אני אנחנו אתה אתם אבל או אם כי כמו כל יש אין בין לפני אחרי עד מאז אצל בשביל עבור לגבי לכבוד מאת שלום היי הי תודה בברכה יקר יקרה היקר היקרה היקרים בבקשה שלי שלך שלו שלה שלנו שלכם שלהם לי לך לו לה לנו לכם להם אותי אותך אותו אותה').split(' '))
const wordNames=new Set('sunday monday tuesday wednesday thursday friday saturday january february march april may june july august september october november december brown green white black gray grey king young long short stone wood woods hill hall park parks lane rivers banks bush field fields house rose berry bell ball baker cook miller taylor fisher mason potter carter cooper hunter bishop pope knight price rich best day winter summer north south east west sharp strong wise love little good church'.split(' '))
const months=new Set(['may','april','june','august','march'])
// What a person does, and what "hope" or "grace" can do as well.
const deeds=/^(?:loves|likes|wants|works|lives|said|says|told|thinks|knows|knew|thought|teaches|taught|plays|played|speaks|spoke|sings|sang|studies|studied|asks|asked|writes|wrote|reads|enjoys|enjoyed|always|never|often|usually|kindly|answers|answered|called|calls|phones|phoned|helps|helped|arrives|arrived|sends|sent|bakes|baked|cooks|cooked|drives|drove|met|meets|moved|joined|joins)$/u
const verbs=/^(?:is|was|has|had|will|would|can|could|does|did|needs|came|comes|went|goes|gave|gives|took|takes|made|makes|brings|brought|also|still|really|leads|led|left|leaves|keeps|kept|got|gets|runs|ran|starts|shows|began|became|found|felt|\p{L}+ed)$/u
const hebrewDeeds=/^(?:סבלנית?|חרוץ|חרוצה|אחראית?|עובדת?|עבדה?|לומדת?|למדה?|גרה?|אוהבת?|אמרה?|סיפרה?|ביקשה?|עוזרת?|יודעת?|מלמדת?|לימדה?|רוצה|רצתה|מביאה?|הביאה?|מתקשרת?|התקשרה?|נולדה?|מדברת?|הזמינה?|מזמינה?|תמיד)$/u
const abstract=/^(?:art|grace|faith|joy|hope|harmony|destiny|melody|chance|charity|patience|prudence|mercy|constance|honor|justice|trinity|serenity|liberty|unity|will|bill)$/u
const spoken=/^(?:please|thanks|thank|could|can|would|will|you|your|do|did|are|have|we|i|let|here|this)$/u

export const isTitle=(word:string)=>titles.has(fold(word).replace(/\.$/u,''))
/** The parts of a name, or nothing when these words are too many for one. */
export function personOf(phrase:string):Person|undefined{
  const words=phrase.split(/\s+/u).filter(Boolean),titles:string[]=[]
  // "Rabbi Dr. Levi" has two titles.
  while(words.length>1&&isTitle(words[0]))titles.push(words.shift()!)
  const title=titles.join(' ')
  if(!words.length||words.length>4||words.some(word=>!/^\p{L}[\p{L}.'"’׳״-]*$/u.test(word)))return
  if(words.length===1)return {title,given:title?[]:words,family:title?words:[]}
  // "Mr. van Dyk" and "גברת בן דוד" have a family name of two words.
  const at=words.findIndex((word,i)=>(i||title)&&particles.has(fold(word))),k=at>=0&&at<words.length-1?at:words.length-1
  return {title,given:words.slice(0,k),family:words.slice(k)}
}
export const fullName=(who:Person)=>[who.title,...who.given,...who.family].filter(Boolean).join(' ')
/** "לדנה" is "to Dana". */
export function knownFirst(word:string):{word:string,known:'name'|'word'}|undefined{
  const direct=firstName(word)
  if(direct)return {word,known:direct}
  // "כרמי" is a family name and not Rami, "שישי" is Friday and not Yishai.
  if(light.has(word)||familyName(word)||/^[ובלמהשכ]{0,3}(?:ראשון|שלישי|רביעי|חמישי|שישי|שבת)$/u.test(word))return
  // "הדוד" is a boiler or an uncle, a name has no article.
  const inner=word.match(/^[ולבמכש]{1,2}-?(?=[א-ת]'?[א-ת])/u)?.[0].length??0
  for(let cut=1;cut<=inner;cut++){
    const known=firstName(word.slice(cut).replace(/^-/u,''))
    if(known)return {word:word.slice(cut).replace(/^-/u,''),known}
  }
}

export const placeWord=/^(?:street|st|road|rd|avenue|ave|lane|ln|drive|way|square|boulevard|park|garden|gardens|school|kindergarten|church|hospital|clinic|university|college|library|museum|theat(?:er|re)|café|cafe|restaurant|hotel|foundation|company|co|inc|ltd|llc|gmbh|group|center|centre|beach|river|lake|bridge|station|market|mall|store|shop|hall|house|club|bank|office|services?|cleaning|painting|garage|bakery|pharmacy|care|city|county|valley|hills?|island|airport|tower|building|court)$/iu
/** "משפחת ברג", "מסעדת לוין": the word in front says what the name stands for, and it often begins like "in", "to" or "from". */
export const groupWord=/^(?:משפחת|משפ'|ה?זוג|קבוצת|צוות|משרד|משרדי|לשכת|מחלקת|כיתת|להקת|מקהלת|ליגת|מכון|מפעל|מוסך|מספרת|מרפאת|מעבדת|מאפיית|מעדניית|מכולת|מעון|מדרשת|מלונית|ביטוח|בריכת|סוכנות|חנות|קפה|חברת|מסעדת|מלון|מרכז|מועדון|מוזיאון|מכללת|מושב|מגרש|מכבי|בית|באר|בנק|גן|גני|אולם|אולמי|פארק|קיבוץ|תיאטרון|ספריית|עמותת|קופת|רשת|מגדל|מגדלי|כפר)$/u
/** "the Berg family", "the Stone bakery" */
export const groupNoun=/^(?:family|families|household|couple|twins|brothers|sisters|team|crew|band|choir|class|club|group|company|firm|agency|office|practice|clinic|bakery|restaurant|café|cafe|hotel|shop|store|school|kindergarten|foundation|orchestra|account|project|wedding|party)$/iu
export const hebrewPlace=/^(?:ה|ב|ל|מ)?(?:פארק|גן|גני|בית|רחוב|שדרות|כיכר|חברת|מסעדת|קפה|אולם|אולמי|מלון|מרכז|קניון|חוף|תיאטרון|מוזיאון|אוניברסיטת|מכללת|בנק|עמותת|מועדון|ספריית|קיבוץ|מושב|תחנת|גשר|נמל|יער|מגרש|אצטדיון|מתנ"ס|קופת|מכבי|כללית|תל|באר|ראש|פתח|קרית|קריית|רמת|כפר|גבעת|הר|עמק)$/u
/** "רחוב הרצל" and "ספריית ויצמן" have their own name, whoever Herzl is in this letter. */
export const namedAfter=/^[ולבמכשה]{0,2}(?:רחוב|רח'|שדרות|שד'|סמטת|כיכר|גשר|פארק|קניון|מלון|תחנת|ספריית|בית|גן|חוף|מרכז|קרית|קריית|מסעדת|קפה|חברת)$/u
export const wordsIn=(text:string)=>text.split(/\s+/u).filter(Boolean)
export const capitals=(words:string[])=>words.every((word,i)=>/^(?:\p{Lu}|\d)/u.test(word)||i>0&&/^(?:of|the|de|van|von|and|&|at|la|le|for)$/iu.test(word))
/** Can these words be the name of a person? `mate` is the other name in the same request. */
export function isPerson(words:string[],mate?:string[]):boolean{
  if(!words.length||words.length>4||placeWord.test(words.at(-1)!)||hebrewPlace.test(words[0]))return false
  if(isTitle(words[0])&&words.length>1)return true
  // הדס בן דוד
  if(words.length===3&&/^(?:בן|בר|אבו|אבן)$/u.test(words[1])&&firstName(words[0]))return true
  if(words.length===1&&mate&&familyName(words[0])&&(mate.length===1&&familyName(mate[0])||isPerson(mate)))return true
  const known=knownFirst(words[0])?.known,he=hebrewText(words[0])
  if(known==='name')return true
  if(known==='word'&&(words.length>1&&(!he||familyName(words[1]))||!he&&/^\p{Lu}/u.test(words[0])||!!mate&&isPerson(mate)))return true
  if(!mate||words.length>3||words.some(word=>light.has(fold(word))||/\d/u.test(word)))return false
  // In Hebrew nothing shows a name: "מיה אוהבת דינוזאורים, לא פיראטים".
  return he?words.length===mate.length&&!words.some(word=>/^ה/u.test(word)&&!firstName(word)&&!familyName(word))&&isPerson(mate)&&(mate.length<2||isTitle(mate[0])||!!familyName(mate.at(-1)!)):capitals(words)&&isPerson(mate)
}
/** "Amir Haddad thanks you", "דניאל באה" and "לסיום המכתב" are more than a name or none. */
export function onlyName(words:string[]):boolean{
  const titled=isTitle(words[0]??''),rest=words.slice(titled?2:1),last=rest.at(-1)
  if(hebrewText(words.join('')))return !rest.some(word=>!familyName(word)&&!firstName(word)&&(ordinaryWord(word)||futureVerb(word)||hebrewDeeds.test(word)||light.has(word)||/^לה[א-ת]{3,}$/u.test(word)))&&(titled||!!firstName(words[0])||!last||!/^ה/u.test(last)||familyName(last))
  const small=words.filter(word=>/^\p{Ll}/u.test(word)&&!particles.has(fold(word)))
  return !small.length||small.length===words.length&&!rest.some(word=>light.has(fold(word))||deeds.test(word)||verbs.test(word)||/^(?:thanks|thank|says|say|here|please|now|again|too|only|sends|signs|typo|update|new|guy|lol)$/u.test(word))
}
/** "Daniel joins" names Daniel. */
export function nameOf(words:string[]):string[]{
  let end=words.length
  while(end>1&&!onlyName(words.slice(0,end)))end--
  return isPerson(words.slice(0,end))?words.slice(0,end):words
}
/** "לנועה" is Noa. `prefix` is what the other name has in front. */
export function withoutPrefix(words:string[],prefix=''){
  if(!hebrewText(words[0]??''))return words
  // "לאורה, לא לדור" is Ora, although Laura is a name too.
  if(prefix&&words[0].startsWith(prefix)&&firstName(words[0].slice(prefix.length)))return [words[0].slice(prefix.length),...words.slice(1)]
  const known=knownFirst(words[0])?.word??(words.length>1&&beforeTitle.test(words[0])?words[0].replace(beforeTitle,''):undefined)
  if(known)return [known,...words.slice(1)]
  return prefix&&words[0].startsWith(prefix)&&words[0].length>prefix.length+1?[words[0].slice(prefix.length),...words.slice(1)]:words
}
/** The new name keeps its first letter unless a preposition can stand there: "קוראים לה מרון" is Maron and not Ron. `letters` are the ones that can be a preposition. */
export function newName(words:string[],letters='',prefix=''){
  const [first='',...rest]=words,without=(n:number)=>[first.slice(n).replace(/^-/u,''),...rest]
  if(!hebrewText(first))return words
  if(prefix&&first.startsWith(prefix)&&firstName(first.slice(prefix.length)))return without(prefix.length)
  if(firstName(first)||familyName(first))return words
  if(/^[ולבמכש]{1,2}-(?=[א-ת]{2})/u.test(first))return without(first.indexOf('-'))
  if(rest.length&&beforeTitle.test(first))return [first.replace(beforeTitle,''),...rest]
  if(prefix&&first.startsWith(prefix)&&first.length>prefix.length+1)return without(prefix.length)
  return letters.includes(first[0])&&firstName(first.slice(1))?without(1):words
}

const safe=/`{3}[\s\S]*?`{3}|`[^`\n]*`|https?:\/\/\S+|www\.\S+|[^\s<>()[\]]+@[^\s<>()[\]]+|\]\([^)\n]*\)|<[^>\n]+>|[^\s<>()[\]"“”]+\.(?:docx?|pdf|txt|xlsx?|pptx?|csv|md|html?|png|jpe?g)(?![\p{L}\p{N}])/giu
export const protectedRanges=(text:string)=>[...text.matchAll(safe)].map(m=>({start:m.index,end:m.index+m[0].length}))
export const within=(range:Range,ranges:Range[])=>ranges.some(r=>range.start<r.end&&range.end>r.start)

// "לגברת לוי" is the title with a preposition. "שמר" is "guarded".
export const beforeTitle=/^(?!שמר$)(?:ו?[לבמש]|ו)(?=(?:גברת|גב'|מר|ד["״]ר|דוקטור|פרופ'|פרופסור|עו["״]ד|אדון)$)/u
function wordsOf(text:string):Word[]{
  // In "to Lucy—thank you" the long dash separates two words.
  const flat=fold(text).replace(/-/gu,(dash,at:number)=>/[‒–—]/u.test(text[at])?'—':dash),list:Word[]=[]
  let from=0
  for(const match of flat.matchAll(/[\p{L}\p{N}]+(?:['".-](?=[\p{L}\p{N}])[\p{L}\p{N}]+)*(?:(?<=[א-ת])')?/gu)){
    const whole=match[0].replace(/'s$/u,''),lead=whole.match(beforeTitle)?.[0].length??0,own=whole.slice(lead),start=match.index+lead,end=start+own.length
    list.push({start,end,raw:text.slice(start,end),key:own,gap:flat.slice(from,start),title:titles.has(own),last:false})
    from=end
  }
  return list
}
/** Where the name begins inside this word, or -1. `full`: the family name follows, so that "לגיל כהן" is Gil and no age. */
function inside(word:Word|undefined,name:string,full=false){
  if(!word)return -1
  if(word.key===name)return 0
  if(!hebrewText(name)||!word.key.endsWith(name)||!full&&otherWords.has(word.key))return -1
  const before=word.key.slice(0,-name.length)
  // The short words stand in a fixed order: "וכשל" is possible and "לש" is not.
  if(!/^(?=.)ו?(?:לכש|כש|מש|ש)?[בלמכ]?-?$/u.test(before))return -1
  // "ושרון" is Sharon and not Ron, "לשמור" is "to guard" and not Mor.
  for(let cut=0;cut<before.length;cut++){
    const rest=word.key.slice(cut)
    if(!full&&otherWords.has(rest)||firstName(rest)||familyName(rest))return -1
  }
  return before.length
}
/** Two words of one name. A line break that is written as two spaces separates them. */
const together=(word:Word|undefined)=>!!word&&/^\s+$/u.test(word.gap)&&!/\n\s*\n|[^\S\n]{2,}\n/u.test(word.gap)
// "Omar al-Masri" and "Marie d'Angelo" have a family name that begins with a small letter.
const capital=(word:Word|undefined)=>!!word&&/^(?:(?:al|el|ben|bin|bar|bat|abu|ibn|ash|as|ar|at|az|d|de|di|da|la|le|van|von)['’-])?\p{Lu}/u.test(word.raw)
/** Does this word begin a sentence, a line or a table cell? "Mr. Levi" and "D. Levi" do not. */
const begins=(word:Word,previous:Word|undefined)=>!previous||/[!?:\n|•]/u.test(word.gap)||word.gap.includes('.')&&!previous.title&&previous.key.length>1
const upper=(raw:string)=>raw.length>1&&raw===raw.toUpperCase()&&raw!==raw.toLowerCase()
const as=(raw:string,now:string)=>upper(raw)?now.toUpperCase():now

// Words with a capital letter at the beginning of a sentence that are no first name.
const leading=new Set('contact ask thank meet call remember see tell visit follow join help bring let give show invite welcome congratulate with without like unlike only even just maybe perhaps today yesterday tomorrow later soon finally however although though family send write email phone text pay remind trust believe love support good great poor young old little uncle aunt cousin grandma grandpa brother sister neighbor neighbour teacher coach director manager captain colonel president'.split(' '))
const lineBreak=/\n\s*\n|\n\s*(?:[-*•|]|\d+[.)])/u
/** The rest of a family name such as "de Silva". It begins with a small letter. */
const particle=(word:Word|undefined,next:Word|undefined)=>!!word&&/^(?:de|da|di|del|della|dos|van|von|der|den|ter|ten|bin|ibn|al|el|la|le|ben|bar|abu)$/u.test(word.key)&&(capital(next)&&together(next)||/^(?:der|den|de|la)$/u.test(next?.key??''))

// A name that no list knows: "Xandra Levi", "Dear Oluwaseun,". It is only good for a question.
const group=/^(?:all|both|everyone|everybody|folks|there|sirs?|madam|team|staff|friends?|family|families|neighbou?rs?|parents|guests?|customers?|clients?|colleagues?|residents|tenants?|members?|students?|volunteers?|teachers?|hiring|manager|editor|landlord|children|kids|ladies|gentlemen|diary|board|committee)$/iu
const noun=/^(?:management|administration|department|council|services?|insurance|certificate|name|number|information|party|meeting|notice|letter|speech|guide|rules?|hotel|rate|tax|help|maps?|docs?|word|app|markdown|json|latex|aid|cook|receptionist|schedule|system|policy|center|centre|oil|tea|water|food|health|project|program|programme|support|act|law|day|week|year|level|type|class|course|address|details?|deposit|fee|plan|report|list|form|page|section|version|option|note|style|map|kit|show|game|team)$/iu
const hebrewGroup=/^(?:רב|מחלק(?:ה|ת)|חדר|משרד|מנהלי|רשות|עיריי?ת|שירות|מוקד|לשכת|סניף|בנק|לכולם|לכולן|כולם|כולן|וברכה|לכם|לך|לכן|ל?כל.*|.+(?:ים|ות)|.*(?:משפחה|משפחת|צוות|קהילה|קהילת|ועד|הנהלת|חברת|מנהלת?|לקוחה?|דיירת?|שכנה?|חברה?|אמא|אבא|סבתא|סבא|מורה|גננת|דודה?|תלמידה?))$/u
const notCalled=/(?:^|\s)(?:the|an?|our|your|my|his|her|their|its|this|that|these|every|each|no|in|at|near|happy|merry)$/iu
const calendar=/^(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|january|february|march|april|may|june|july|august|september|october|november|december|total|room|day|week|part|page|step|phone|email|e-mail|address|date|time|price|re|subject|ps|kind|best|warm|dear|hi|hello|hey|new|north|south|east|west|saint|st|mount|tel|san|los|las)$/iu
/** "שמי מולוגטה אלמוג" and the line "מולוגטה אלמוג": Almog is a first name in the list and the family name here. */
function wholeName(words:Word[],i:number){
  const word=words[i],next=words[i+1],previous=words[i-1]
  return !!word&&together(next)&&!!(firstName(next!.key)==='name'||seldomWord(next!.key)||familyName(next!.key)&&next!.key!=='חיים')&&/^[א-ת'"-]{3,}$/u.test(word.key)&&!firstName(word.key)&&!ordinaryWord(word.key)&&!light.has(word.key)&&!word.title&&!hebrewGroup.test(word.key)&&!hebrewPlace.test(word.key)&&!/^ה|(?:תי|נו)$/u.test(word.key)&&
    (!previous||/[:|,\n]/u.test(word.gap)||/^(?:שמי|אני|בשם)$/u.test(previous.key))&&(!words[i+2]||/^(?:\*\*)?\s*(?:[,.|(\n]|\\)/u.test(words[i+2].gap))
}
export function maybePeople(parts:string[]):string[]{
  const known=peopleIn(parts).map(name=>fold(name)),found:string[]=[]
  for(const text of parts)for(const line of text.split('\n')){
    const words=wordsOf(line),safe=protectedRanges(line),plain=(word:Word|undefined)=>together(word)&&!within(word!,safe)&&!/\d/u.test(word!.key)
    // "שלום אלמז," "ברוכה הבאה, אלמז!" "המלצה על אלמז כהן"
    const greeting=line.match(/^[\s>*_#]*(?:dear |welcome, |hi[ ,]+|hello[ ,]+|hey[ ,]+|(?:שלום|היי|הי|לכבוד|ברו(?:ך הבא|כה הבאה)|(?:מכתב )?המלצה (?:על|עבור))[ ,]+)(?=\p{L})/iu)?.[0].length??-1
    const recommended=line.match(/(?<!\p{L})ממליצ(?:ה|ים|ות)? (?:בחום |מאוד |בלב שלם )?על (?=\p{L})/u),praised=recommended?recommended.index!+recommended[0].length:-1
    // In a heading such as "Price List For Spring Cleaning" a capital letter says nothing.
    const sentence=words.filter(word=>!capital(word)&&word.key.length>1).length>=(words.length>5?2:1)
    for(let i=0;i<words.length;i++){
      const word=words[i],he=hebrewText(word.key),greeted=word.start===greeting||word.start===praised||hebrewText(word.key)&&!i&&/^ה?יקרה?$/u.test(words[1]?.key??'')&&plain(words[1])
      if(word.title||within(word,safe)||/\d/u.test(word.key)||light.has(word.key))continue
      let last=i
      if(he){
        if(plain(words[i+1])&&familyName(words[i+1].key)&&firstName(words[i+1].key)!=='word'&&words[i+1].key!=='נגר'&&!ordinaryWord(word.key)&&!hebrewGroup.test(word.key)&&!/^(?:ה[א-ת]|ו(?!ו)[א-ת]|לה[א-ת])[א-ת]{2,}$/u.test(word.key)&&!hebrewPlace.test(word.key)||wholeName(words,i))last=i+1
        else if(!greeted||hebrewGroup.test(word.key)||ordinaryWord(word.key)||/תי$/u.test(word.key)||familyName(word.key)&&!firstName(word.key))continue
        else if(plain(words[i+1])&&!hebrewGroup.test(words[i+1].key)&&!/^(?:ה?יקרה?)$/u.test(words[i+1].key)&&!followsName(words[i+1].key)&&!light.has(words[i+1].key))last=i+1
      }else{
        while(last<i+3&&plain(words[last+1])&&(capital(words[last+1])&&!light.has(words[last+1].key)||particle(words[last+1],words[last+2])))last++
        if(!capital(word)||calendar.test(word.key)||greeted&&group.test(word.key)||!greeted&&(last===i||!sentence||notCalled.test(line.slice(0,word.start).trimEnd())||!personal(words,i,last)||notAPerson(words,i)))continue
        if(noun.test(words[last].key)||noun.test(word.key)||/[[(]\s*$/u.test(line.slice(0,word.start)))continue
      }
      // "שלום אלמז," ends there. "לכבוד מחלקת הגבייה" goes on.
      if(he&&greeted&&word.start!==praised&&!!words[last+1]&&!/^\s*[*_]*[,!:.]/u.test(words[last+1].gap)&&!/^ה?יקרה?$/u.test(words[last+1].key))continue
      const name=line.slice(word.start,words[last].end)
      if((!placeWord.test(words[last].key)||greeted&&!he&&last===i+1&&/^(?:hill|park|lane|hall|house|garden|bridge|church|court|river|lake|way|bank)s?$/u.test(words[last].key))&&!group.test(words[last].key)&&!calendar.test(words[last].key)&&!known.some(item=>item.includes(fold(name))||fold(name).includes(item)&&!fold(name).endsWith(' '+item)))found.push(name)
      i=last
    }
  }
  return [...new Map(found.map(name=>[fold(name),name])).values()]
}

const thing=new Set(('everyone everybody someone somebody anyone anybody nobody everything something anything nothing another other others many most few several either neither one two three four five six seven eight nine ten '+
  'breakfast lunch dinner supper coffee tea water food cake music entry work school help rent space weather life home heating trash laundry children people spring summer autumn fall winter christmas hanukkah passover easter tonight mom dad mum '+
  'מישהו מישהי משהו אמא אבא סבתא סבא מי מה איש אדם').split(' '))
/** Can a sentence be about somebody no list knows? "Zuzka took good care of him." and "פגשנו את אלמז" only show that there may be one more person. */
export function strangers(parts:string[],known:string[]=[]):boolean{
  const named=new Set(known.flatMap(name=>fold(name).split(/\s+/u)))
  return parts.some(text=>{
    const words=wordsOf(text),safe=protectedRanges(text)
    return words.some((word,i)=>{
      const previous=words[i-1],next=words[i+1],he=hebrewText(word.key)
      // "Will took good care of her", "Ask Will for the key"
      if(word.key==='will'&&capital(word)&&word.raw!=='WILL'&&(begins(word,previous)?together(next)&&!/^(?:be|have|do)$/u.test(next!.key)&&(deeds.test(next!.key)||verbs.test(next!.key)):together(word)&&/^(?:ask|call|phone|thank|remind|meet|with|by|and|from|to|for)$/u.test(previous!.key)))return true
      // "לבקש את המפתח מתום" and "מאלמז": a person gives the key. תום can also be a word, and no list knows אלמז.
      if(he&&/^מ(?!ה)[א-ת]{2,}$/u.test(word.key)&&(knownFirst(word.key.slice(1))?.word===word.key.slice(1)||![word.key,word.key.slice(1)].some(item=>ordinaryWord(item)||light.has(item)||hebrewGroup.test(item)||hebrewPlace.test(item)||thing.has(item)||towns.has(item))&&!/(?:ים|ות|תי|נו|יך|ייך|כם|כן)$/u.test(word.key))&&words.slice(Math.max(0,i-4),i).some(item=>/^(?:ל|י|ת|נ|א)?(?:בקש|קבל|קחת|יקח|קח|שאול)(?:ו|י)?$/u.test(item.key)))return true
      // "with Ngawang Hill" is no hill.
      if(!he&&capital(word)&&capital(next)&&together(next)&&!!next&&placeWord.test(next.key)&&!firstName(word.key)&&!light.has(word.key)&&/^(?:with|by|ask|call|thank|meet|contact)$/u.test(previous?.key??''))return true
      if(!next||word.key.length<(firstName(word.key)?2:3)||/\d/u.test(word.key)||word.title||within(word,safe)||named.has(word.key)||light.has(word.key)||thing.has(word.key))return false
      // "Ask Ngawang for the key."
      if(!he&&capital(word)&&!capital(next)&&together(word)&&/^(?:ask|call|phone|thank|remind)$/u.test(previous?.key??'')&&/^(?:for|if|about|to|when|at|before|and)$/u.test(next.key)&&!calendar.test(word.key)&&!group.test(word.key))return true
      if(!he)return capital(word)&&together(next)&&!capital(next)&&begins(word,previous)&&(deeds.test(next.key)||verbs.test(next.key))&&!leading.has(word.key)&&(!calendar.test(word.key)||months.has(word.key)&&!/^(?:is|was|has|had|will|would|can|could)$/u.test(next.key))&&!group.test(word.key)&&!/(?:ing|tion|sion|ment|ness|ity|[ae]nce|ship|age|ly|[^s]s)$/u.test(word.key)
      if(knownFirst(word.key)&&(!firstName(word.key)||word.key.length<2)||!firstName(word.key)&&familyName(word.key)||ordinaryWord(word.key)||hebrewGroup.test(word.key)||hebrewPlace.test(word.key)||/^ה/u.test(word.key))return false
      // Behind "את" stands a word with an article, one with an ending, or a name.
      // "עומר טספאי יענה"
      if(begins(word,previous)&&firstName(word.key)&&together(next)&&!light.has(next.key)&&!ordinaryWord(next.key)&&together(words[i+2])&&(personVerb(words[i+2].key)||futureVerb(words[i+2].key)))return true
      return begins(word,previous)&&together(next)&&personVerb(next.key)||/^ו?את$/u.test(previous?.key??'')&&together(word)&&!(together(next)&&/^ה/u.test(next.key))&&!/(?:[יךוםןה]|נו|תי)$/u.test(word.key)
    })
  })
}

/** All places in the parts of a document (its title and its text) where this person is named. */
/** "שלום מור," greets Mor. In a list, in a table, under the letter and in front of "מביא" somebody is called שלום מור. */
function hello(words:Word[],i:number){
  const first=words[i-1],next=words[i+1]
  return !!first&&begins(first,words[i-2])&&!/\||(?:^|\n)[^\S\n]*(?:[-*•]|\d+[.)])[^\S\n]+(?:\*\*)?$/u.test(first.gap)&&(!!next||i<4)&&!(next&&together(next)&&(personVerb(next.key)||hebrewDeeds.test(next.key)))
}
export function rename(parts:string[],was:Person,now:Person,loose=false):Renaming[]{
  const given=was.given.map(fold),family=was.family.map(fold),he=hebrewText(fullName(was))
  // "Rabbi Dr. Levi": both titles stay, and the last one stands at the name.
  if(was.title.includes(' ')&&fold(was.title)===fold(now.title)){const title=was.title.split(' ').at(-1)!;was={...was,title};now={...now,title}}
  const newGiven=now.given.join(' '),newFamily=now.family.join(' '),newTitle=now.title
  const lists=parts.map(wordsOf),blocked=parts.map(protectedRanges)
  const results:Renaming[]=parts.map(()=>({changes:[],left:[],others:[],near:[]}))
  const run=(words:Word[],at:number,names:string[]):number=>{
    const full=he&&names===given&&!!family.length&&!/^ו?לגבי$/u.test(words[at]?.key??'')&&together(words[at+given.length])&&run(words,at+given.length,family)===0
    const offset=inside(words[at],names[0],full)
    return offset>=0&&names.every((name,i)=>i===0||words[at+i]?.key===name&&together(words[at+i]))?offset:-1
  }
  // Rose Nakamura writes to Hannah Rose, and Mark Grant about Grant Rose: one word, two people.
  const namesakes=given.length===1?owners(parts,was.given[0]).family:[],firstOf=family.length===1?owners(parts,was.family[0]).given:[]
  // "Ms. Cohen, not Ms. Levi" names exactly this form.
  const exactly=!!was.title&&!given.length
  // Who was named in full before a later "Dana" or "Ms. Levi", and in which paragraph.
  type Seen={ours:number,other:number,last:'ours'|'other'|undefined}
  const seen:{given:Seen,family:Seen}={given:{ours:-1,other:-1,last:undefined},family:{ours:-1,other:-1,last:undefined}}
  let paragraph=0,doubt=false
  const named=(who:'ours'|'other',...kinds:('given'|'family')[])=>{for(const kind of kinds){seen[kind][who]=paragraph;seen[kind].last=who}}
  type Alone=Change&{part:number,kind:'given'|'family',owner:'ours'|'other'|undefined,sure:boolean,house?:boolean}
  const alone:Alone[]=[]
  // Only one person of this name was introduced so far, or this paragraph is about that person.
  const owner=(kind:'given'|'family')=>{
    const {ours,other,last}=seen[kind]
    return last&&(other<0?'ours':ours<0?'other':seen[kind][last]===paragraph?last:undefined)||undefined
  }
  lists.forEach((words,part)=>{
    const text=parts[part],result=results[part]
    paragraph++
    for(let i=0;i<words.length;i++){
      const word=words[i],previous=words[i-1]
      if(lineBreak.test(word.gap))paragraph++
      if(within(word,blocked[part]))continue
      // "Best wishes," is nobody, although Best is a name.
      if(!he&&/^(?:best|kind|warm)$/u.test(word.key)&&/^(?:wishes|regards)$/u.test(words[i+1]?.key??''))continue
      const starts=(offset:number)=>he||/^\p{Lu}/u.test(word.raw.slice(offset))
      // Dana Levi
      const offset=given.length?run(words,i,given):-1
      // "בן דוד" is a cousin or a family name.
      if(he&&offset===0&&together(word)&&/^(?:[ולמבש]?(?:בן|בת|בר|אבו|אבן)|[ולמבש]?ה?בני|[ולמבש]?ה?בנות)$/u.test(previous?.key??'')&&!(family.length&&run(words,i+given.length,family)===0))continue
      if(offset>=0&&starts(offset)){
        const after=i+given.length,next=words[after]
        if(family.length&&run(words,after,family)===0&&together(next)){
          const end=words[after+family.length-1],titled=!!previous?.title&&(together(word)||/^\.\s+$/u.test(word.gap))
          const start=titled&&newTitle?previous!.start:word.start+offset,raw=text.slice(word.start+offset,end.end)
          // "Mark Twain School" and "רחוב חיים ויצמן" are no person.
          const behind=words[after+family.length],building=he?together(word)&&/^[ולבמכשה]{0,2}(?:רחוב|רח'|שדרות|שד'|סמטת|כיכר|גשר|ספריית)$/u.test(previous?.key??''):!titled&&together(behind)&&capital(behind)&&/^(?:street|st|road|rd|avenue|ave|boulevard|square|school|library|museum|hospital|university|college|station|airport|bridge|park|hall|center|centre|foundation)$/u.test(behind!.key)&&!placeWord.test(end.key)
          // "Hope Street" is a person here, and "80 Hope Street" is where the water is off.
          const road=!he&&!titled&&/\d[a-z]?\s+$/iu.test(text.slice(0,word.start))&&/^(?:street|st|road|rd|avenue|ave|boulevard|lane|drive|way|court|place|square|park|terrace|row|close|crescent|hill|gardens?)$/u.test(family.at(-1)!)
          if((building||road)&&!loose){result.left.push({start:word.start+offset,end:end.end,now:fullName(now)});i=after+family.length-1;continue}
          // "שלום ברק לביא," and "שלום שלום שלום," begin with the greeting and not with the name שלום ברק.
          if(he&&!offset&&word.key==='שלום'&&(!previous||/\n/u.test(word.gap))&&together(behind)&&!/^ה?יקר(?:ה|ים|ות)?$/u.test(behind.key)&&(behind.key===family.at(-1)||!!firstName(behind.key)||!!familyName(behind.key)||/^[,!:]/u.test(words[after+family.length+1]?.gap??'')))continue
          result.changes.push({start,end:end.end,now:as(raw,[newTitle,newGiven,newFamily].filter(Boolean).join(' '))})
          named('ours','given','family')
          i=after+family.length-1
          continue
        }
        const joined=together(next),split=!he&&joined&&particle(next,words[after+1])
        // The first word of "שלום שלום כהן," and "שלום דנה," is the greeting.
        if(he&&word.key==='שלום'&&joined&&(!previous||/\n/u.test(word.gap))&&(next.key==='שלום'||next.title||firstName(next.key)==='name'))continue
        const other=joined&&(split||!light.has(next.key)&&!next.title&&(he?familyName(next.key)||/^(?:בן|בר|אבו|אבן)$/u.test(next.key):capital(next)&&!/^[A-Z]+$/u.test(text.slice(word.start,next.end))||capital(next)&&upper(word.raw)))
        // "שמואל הררי" alone on a line or in a cell is a full name as well.
        const cell=he&&joined&&!followsName(next.key)&&!light.has(next.key)&&/^$|[\n|:]\s*(?:[-*]\s+|\*\*)?$/u.test(i?word.gap:'')&&/^(?:\*\*)?\s*(?:$|[\n|,:])/u.test(text.slice(next.end))
        if(other||cell){
          named('other','given')
          const last=split?words[after+(capital(words[after+1])?1:2)]??next:he&&/^(?:בן|בר|אבו|אבן)$/u.test(next.key)&&together(words[after+1])?words[after+1]:next
          result.others.push(text.slice(word.start+offset,last.end));result.near.push({start:word.start+offset,end:last.end,now:fullName(now)})
          i=words.indexOf(last)
          continue
        }
        // "המספר שלי" is mine and not the one of Shelly, "No pets" is not about Mr. No.
        if(given.length===1&&light.has(given[0])&&!firstName(given[0])&&!(together(word)&&(previous?.title||/^(?:dear|hi|hello|hey|thanks|שלום|היי|הי|לכבוד|תודה)$/u.test(previous?.key??''))||joined&&/^ה?יקרה?$/u.test(next.key)||(!previous||/\n/u.test(word.gap))&&(!next||/\n/u.test(next.gap)))){
          // "שלי, תודה" and "אצל שלי" can be her. The answer names this place.
          if(he&&(begins(word,previous)||/^(?:אצל|את|עם|של|אל|עבור|בשביל)$/u.test(previous?.key??'')))alone.push({part,kind:'given',owner:owner('given'),start:word.start+offset,end:word.end,now:newGiven||fullName(now),sure:false})
          continue
        }
        // "San Diego", "King David" and "St. Mary" are nobody in this letter.
        if(!he&&!!previous&&/^(?:'s|\.)?\s+$/u.test(word.gap)&&capital(previous)&&/^(?:san|santa|santo|saint|st|los|las|lake|mount|mt|port|fort|cape|camp|king|queen|prince|princess|pope|father|mother|sister|brother|lady|lord|christmas|year|years)$/u.test(previous.key))continue
        // "Mary Ann" can be somebody else. "Happy Birthday Ann" and "Ask Ann" are not.
        // "Eve Grant" at the beginning of a line is somebody else, "Ask Grant" is not.
        // In a title such as "Our Cat Milo Is Missing" every word has a capital letter.
        const inTitle=part===0||/^\s*#/u.test(text.slice(text.lastIndexOf('\n',word.start-1)+1,word.start))
        // "Will Grant will answer questions" and a line with only "Will Grant" name Will Grant, "Will Grant come?" asks about Grant.
        const willName=previous?.key==='will'&&(joined&&(next.key==='will'||deeds.test(next.key)||verbs.test(next.key))||!inTitle&&capital(previous)&&(!begins(previous,words[i-2])||/^\s*Will \p{L}[\p{L}'’-]*\s*$/u.test(text.slice(text.lastIndexOf('\n',previous.start-1)+1).split('\n',1)[0])))
        const double=!he&&!!previous&&together(word)&&capital(previous)&&(!inTitle||!!firstName(previous.key))&&(!light.has(previous.key)||willName)&&!previous.title&&!(begins(previous,words[i-2])&&leading.has(previous.key))&&!/^(?:birthday|anniversary|day|morning|evening|afternoon|night|welcome|congratulations|bye|goodbye|regards|sincerely|love|party|class|lessons?|teacher|coach|uncle|aunt|grandma|grandpa|miss|call|ask|contact|tell|meet|visit)$/u.test(previous.key)
        // In Hebrew an unknown word behind the name can be a family name.
        const strange=he&&joined&&!light.has(next.key)&&!followsName(next.key)
        // "Ms. Dunn" for "Ms. Donovan" replaces the title as well.
        const instead=!newGiven&&!!newTitle&&!!previous?.title&&/^\.?\s+$/u.test(word.gap)
        // "רחוב הרצל" and "ספריית ויצמן" have their own name.
        const place=he&&!offset&&together(word)&&namedAfter.test(previous?.key??'')
        // "דינה מור" is not Mor, and "Ms. Rose" is Hannah Rose.
        const relative=he&&!offset&&together(word)&&(!!knownFirst(previous?.key??'')||alsoWord(previous?.key??''))&&!(begins(previous!,words[i-2])&&(previous!.key!=='שלום'||hello(words,i))?/^(?:ו?(?:שלום|תודה|היי|הי)|ב(?:ברכה|אהבה|חן))$/u:/^(?:תודה|היי|הי|ב(?:ברכה|אהבה|חן))$/u).test(previous!.key)||!!previous?.title&&namesakes.length>0
        alone.push({part,kind:'given',owner:owner('given'),start:instead?previous!.start:word.start+offset,end:words[after-1].end,now:as(word.raw.slice(offset),newGiven||fullName(now)),
          sure:!place&&!relative&&!loose&&!strange&&!double&&!(he&&!offset&&together(word)&&wholeName(words,i-1))&&clearGiven(words,i,after,offset)})
        // "Little Steps" is a kindergarten and "Little by little" is not.
        if(loose&&begins(word,previous)&&/^(?:by|or|more|less|one|ones|things)$/u.test(next?.key??''))alone.pop()
        i=after-1
        continue
      }
      // "לאור" is "in view of" as well. Before "with" or at the end it can be the person.
      if(he&&given.length===1&&word.key==='ל'+given[0]&&/^ל(?:תום|אור|גיל|נוי|עלי)$/u.test(word.key)&&(!words[i+1]||!together(words[i+1])||/^(?:עם|את|על|ואת|ועם|כדי|היום|מחר|אתמול|שוב|בבקשה|בערב|בבוקר|בצהריים)$/u.test(words[i+1].key))){
        alone.push({part,kind:'given',owner:owner('given'),start:word.start+1,end:word.end,now:newGiven||fullName(now),sure:false})
        continue
      }
      // "מחנה" is a camp or from Hannah, "לורד" a lord or to Vered. The answer names the place.
      if(he&&given.length===1&&word.key!=='מים'&&word.key.endsWith(given[0])&&/^ו?[למ]$/u.test(word.key.slice(0,-given[0].length))){
        alone.push({part,kind:'given',owner:owner('given'),start:word.end-given[0].length,end:word.end,now:newGiven||fullName(now),sure:false})
        continue
      }
      if(!family.length)continue
      // D. Levi
      if(given.length&&word.key===given[0][0]&&capital(word)&&/^\.\s*$/u.test(words[i+1]?.gap??'')&&run(words,i+1,family)===0){
        const end=words[i+family.length]
        result.changes.push({start:word.start,end:end.end,now:(newGiven?newGiven[0]+'. ':'')+as(words[i+1].raw,newFamily)})
        named('ours','family');i+=family.length
        continue
      }
      const at=run(words,i,family)
      if(at<0||!starts(at)&&!capital(words[i+family.length-1]))continue
      const end=i+family.length-1,next=words[end+1],raw=text.slice(word.start+at,words[end].end)
      const titled=!!previous?.title&&/^\.?\s+$/u.test(word.gap)
      // Levi, Dana in a list or a table
      if(given.length&&/^,\s*$/u.test(next?.gap??'')&&run(words,end+1,given)===0&&(i===0||/[\n|]\s*(?:[-*]\s+)?$/u.test(word.gap))&&/^\s*(?:$|[\n|(;:])/u.test(text.slice(words[end+given.length].end))){
        result.changes.push({start:word.start,end:words[end+given.length].end,now:as(raw,newFamily)+', '+as(raw,newGiven)})
        named('ours','given','family');i=end+given.length
        continue
      }
      // "Tom" can also be the first word of a line. "Will Levi" is a name, "Contact Levi" is not.
      const beforeName=!!previous&&together(word)&&!previous.title&&(!light.has(previous.key)||(he||capital(previous))&&!!firstName(previous.key))
      const someone=beforeName&&previous!.key!==family.at(-1)&&(he?!!knownFirst(previous!.key):capital(previous)&&(!!firstName(previous!.key)||!begins(previous!,words[i-2])||!leading.has(previous!.key)))||/^\.\s*$/u.test(word.gap)&&previous?.key.length===1
      if(someone&&!(was.title&&!given.length&&words[i-2]?.title&&fold(was.title).replace('.','')===words[i-2].key)){
        named('other','family')
        const first=he?knownFirst(previous!.key)?.word??previous!.key:previous!.raw
        result.others.push(text.slice(previous!.end-first.length,words[end].end))
        i=end
        continue
      }
      // Levi Garden Care is a company.
      const longer=together(next)&&(he?false:capital(next)&&!light.has(next.key))
      // "Bo Levi" with a first name that is not known here
      const unknown=beforeName&&(he?!/^(?:משפחת|למשפחת|ומשפחת|ממשפחת|משפחה)$/u.test(previous!.key):capital(previous))
      if(he&&unknown&&!followsName(previous!.key))named('other','family')
      // "לגבי שגב": about Segev, or to Gabi Segev
      if(/^ו?לגבי$/u.test(previous?.key??'')&&together(word)){named('other','family');doubt=true}
      const sameTitle=!was.title||given.length>0||titled&&fold(was.title).replace('.','')===previous!.key
      // "The Green family" and "משפחת גרין" are everyone of this name.
      const house=together(word)&&(he?/^[ולמבש]?משפחת$/u.test(previous?.key??''):previous?.key==='the'&&/^(?:family|household)$/u.test(next?.key??'')&&together(next))
      // Holly Miles writes to Miles.
      const alsoFirst=family.length===1&&!!firstName(family[0])
      // "Hi Grant," is said to somebody whose first name is Grant.
      const greeted=!he&&!titled&&together(word)&&/^(?:dear|hi|hello|hey)$/u.test(previous?.key??'')
      const sure=!longer&&!unknown&&sameTitle&&(titled||house||!greeted&&!firstOf.length&&!alsoFirst&&!loose&&!he&&!wordNames.has(family.join(' ')))
      const start=titled&&newTitle&&fold(newTitle).replace('.','')!==previous!.key?previous!.start:word.start+at
      alone.push({part,kind:'family',owner:exactly&&titled&&sameTitle?'ours':owner('family'),start,end:words[end].end,
        now:(start!==word.start+at?newTitle+' ':'')+(newFamily?as(raw,newFamily):fullName(now)),sure,house})
      i=end
    }
  })
  for(const place of alone){
    const shared=seen[place.kind].other>=0,range={start:place.start,end:place.end,now:place.now}
    if(place.house&&shared){results[place.part].left.push(range);continue}
    // Another "Dana" in the same paragraph is meant.
    if(place.owner==='other'&&shared&&seen[place.kind].ours>=0&&!doubt)continue
    // With two people of one name, a place that is not clear stays and the answer says so.
    if(place.sure&&(place.owner==='ours'||!shared))results[place.part].changes.push(range)
    else results[place.part].left.push(range)
  }
  results.forEach((result,part)=>{
    // James' garden, Noa's garden
    for(const change of result.changes)if(!he&&/^['’](?![\p{L}])/u.test(parts[part].slice(change.end))&&!/s$/iu.test(change.now)){
      change.now+=parts[part][change.end]+'s';change.end++
    }
    result.changes.sort((a,b)=>a.start-b.start)
  })
  return results
}

/** Is a first name that stands alone surely the person? "May" is a month and "Will" begins a question. */
function clearGiven(words:Word[],i:number,after:number,offset:number){
  const word=words[i],previous=words[i-1],next=words[after],key=word.key.slice(offset),he=hebrewText(key)
  // "הוועדה דנה בבקשה": the committee discusses a request.
  const article=!!previous&&together(word)&&/^[ולבמכש]?ה\p{L}{2}/u.test(previous.key)&&!light.has(previous.key),about=together(next)&&/^(?:ב|על$)/u.test(next.key)
  if(he&&verbNames.has(key)){
    // "היא שרה" and "הרכב שחנה" are verbs. Behind "with", "of", "to" or at the beginning of a sentence it is a name.
    if(word.key.slice(0,offset).endsWith('ש')&&(article||about))return false
    if(!offset&&!begins(word,previous)&&/^\s+$/u.test(word.gap)&&!/^[ו]?(?:את|של|עם|על|אל|בשביל|עבור|אצל|לגבי|שלום|תודה|היי|הי|לכבוד|מאת|או|כמו|בלי|ידי|בין|לפי|רבה|טוב|אמרה?|סיפרה?|אמא|אבא|סבתא|סבא|דודה|דוד|אחותי|אחי|בתי|בני|בשם|גם|רק|היקרה?|המורה|הגננת|חברתי|חברי)$/u.test(previous!.key)&&!previous!.title&&!familyName(next?.key??''))return !!next&&together(next)&&hebrewDeeds.test(next.key)
  }
  // "שקד ותמר" are almonds and dates, "נועה ותמר" are two people.
  if(he&&/^ו/u.test(word.key.slice(0,offset))&&(firstName(key)==='word'||alsoWord(key))&&together(word)&&!(next&&together(next)&&hebrewDeeds.test(next.key))&&firstName(previous!.key)!=='name'&&!(familyName(previous!.key)&&!firstName(previous!.key)))return false
  // "היה טל על הדשא", "בקול רון"
  if(he&&!offset&&together(word)&&(key==='טל'?/^(?:היה|ירד|יורד|ו?טיפות|אגלי|רסיסי|טיפת)$/u:key==='רון'?/^[בו]?קול(?:ות)?$/u:/^$/u).test(previous!.key))return false
  if(!alsoWord(key))return true
  // "- שמש" in a list of things is not Shemesh.
  const alone=(!previous||/\n/u.test(word.gap))&&(!next||/\n/u.test(next.gap))&&!(isThing(key)&&/(?:^|\n)[^\S\n]*(?:[-*•]|\d+[.)])[^\S\n]+$/u.test(word.gap))
  const greeted=!!previous&&/^\s+$/u.test(word.gap)&&/^(?:dear|hi|hello|hey|שלום|היי|הי|לכבוד)$/u.test(previous.key)||!!next&&/^(?:היקר|היקרה|יקר|יקרה)$/u.test(next.key)
  if(alone||greeted||!!previous?.title&&/^\.?\s+$/u.test(word.gap))return true
  const free=!next||!together(next)
  if(he){
    if(offset||!previous&&!next)return false
    // "תודה, שיר!"
    if(free&&!!previous&&/^,?\s+$/u.test(word.gap)&&(/^ו?(?:תודה|שלום|היי|הי|ביי|להתראות)$/u.test(previous.key)||/^(?:תודה רבה|מזל טוב|בוקר טוב|ערב טוב|לילה טוב|המון תודה|תודה לך)$/u.test((words[i-2]?.key??'')+' '+previous.key)))return true
    // "פגשנו את תום, את שיר ואת גיל": without an article only a name can stand behind this word. "את שיר הערש" is a song.
    if(!!previous&&/^ו?את$/u.test(previous.key)&&together(word)&&(free||light.has(next!.key)||/^(?:ואת|ועם|היום|מחר|אתמול|שוב|כבר)$/u.test(next!.key)))return true
    if(!!previous&&free&&together(word)&&/^ו?(?:אמרה?|ענה|ענתה|השיבה?|הסבירה?|צחקה?|חייך|חייכה)$/u.test(previous.key))return true
    // "שיר, תביאי בבקשה את המפתח."
    if(begins(word,previous)&&!!next&&/^,\s+$/u.test(next.gap)&&(/^(?:בבקשה|את|אתה|תודה|אפשר|האם|אני|אנחנו|נשמח|אשמח|רציתי|רצינו|מה|איך|מתי|ת[א-ת]{2,}י)$/u.test(next.key)||/^ת/u.test(next.key)&&followsName(next.key)&&!/ה$/u.test(next.key)))return true
    return begins(word,previous)&&together(next)&&hebrewDeeds.test(next!.key)
  }
  if(towns.has(key)&&!!previous&&/^(?:in|to|from|near|around|outside|visit|visited|visiting|leave|left|via|through|of|at)$/u.test(previous.key))return false
  const month=months.has(key)&&(!!previous&&/^(?:in|on|by|until|till|since|from|of|before|after|during|early|late|mid|next|last|this|and|to|\d+(?:st|nd|rd|th)?)$/u.test(previous.key)||/^\d/u.test(next?.key??''))
  if(month)return false
  if(!begins(word,previous))return true
  // "Max, please bring the key." and "Rose and Dana sing."
  if(!!next&&/^,\s+$/u.test(next.gap)&&spoken.test(next.key)||next?.key==='and'&&together(next)&&together(words[after+1])&&capital(words[after+1])&&!!firstName(words[after+1].key))return true
  return !!next&&together(next)&&(deeds.test(next.key)||verbs.test(next.key)&&!abstract.test(key)&&!months.has(key)&&!isThing(key)&&!/^(?:summer|autumn|ginger)$/u.test(key))
}

/** "San Francisco", "in Paris" and "Jan 13" */
function notAPerson(words:Word[],i:number){
  const word=words[i],previous=words[i-1],next=words[i+1]
  return !!previous&&together(word)&&(capital(previous)&&/^(?:san|santa|santo|saint|st|los|las|lake|mount|mt|port|fort|cape|camp)$/u.test(previous.key)||towns.has(word.key)&&!(together(next)&&capital(next))&&/^(?:in|to|from|near|around|outside|visit|visited|visiting|leave|left|via|through|of|at)$/u.test(previous.key))||
    /^(?:jan|may|april|june|august)$/u.test(word.key)&&/^\d/u.test(next?.key??'')
}
const before=/^(?:with|by|from|for|to|and|am|i'm|im|is|name|named|called|contact|ask|call|meet|met|welcome|recommend|recommending|thank|thanks|dear|hi|hello|hey|introduce|invite|about|tell|parents?|librarian|teacher|director|manager|coach|colleague|friend|neighbou?r|daughter|son|sister|brother|wife|husband|mother|father|coordinator|plumber|principal|doctor|nurse|chair|president|secretary|captain|customer|tenant|landlord)$/u
/** Do these words with capital letters stand where a person stands? "with Xandra Levi", "Xandra Levi joined", "Kind regards, Xandra Levi" */
function personal(words:Word[],from:number,to:number){
  const word=words[from],previous=words[from-1],after=words[to+1],line=!previous||/\n/u.test(word.gap),end=!after||/^['’]?s?[^\p{L}]*\n/u.test(after.gap)
  if(previous?.title||previous&&/^,?\s+$/u.test(word.gap)&&before.test(previous.key)&&!(line&&/\n\s*\n/u.test(word.gap)&&!/,/u.test(word.gap)))return !after||!/^:/u.test(after.gap)
  if(line&&end)return /,\s*\\?\s*\n\s*$/u.test(word.gap)
  // "Thank you, Grace Lin, for your help."
  if(/^,\s+$/u.test(word.gap)&&/^,/u.test(after?.gap??''))return true
  return begins(word,previous)&&!!after&&(together(after)&&!capital(after)&&(deeds.test(after.key)||verbs.test(after.key)&&!/^(?:is|was|has|can|could)$/u.test(after.key)||/^(?:is|was|has)$/u.test(after.key)&&!/[*#|-]\s*$/u.test(word.gap)))
}
/** "Dear April,", "שיר היקרה," and "Kind regards, Will" are people, whatever the word means elsewhere. */
function addressed(words:Word[],i:number){
  if(words[i].key==='שלום')return false
  const word=words[i],previous=words[i-1],next=words[i+1],greeting=together(word)&&previous!.key
  // "אורן וענת היקרים," and "Dear Rose and Ann," are two people.
  const pair=together(next)&&(greeting==='dear'&&next!.key==='and'||/^ו/u.test(next!.key)&&together(words[i+2])&&/^ה?יקר(?:ים|ות)$/u.test(words[i+2].key))
  if(pair||together(next)&&/^ה?יקרה?$/u.test(next!.key)||greeting&&(/^(?:dear|לכבוד)$/u.test(greeting)&&(!next||/^[,:!]|^\s*\n/u.test(next.gap))||/^(?:hi|hello|hey|שלום|היי|הי)$/u.test(greeting)&&/^,/u.test(next?.gap??'')))return true
  return /^,\s*\\?\s*\n\s*$/u.test(word.gap)&&(!next||/\n/u.test(next.gap))
}
/** Everyone the text names: "Dana Levi", "Mr. Green", "Maia". */
export function peopleIn(parts:string[]):string[]{
  const found:string[]=[]
  for(const text of parts){
    const words=wordsOf(text),safe=protectedRanges(text)
    for(let i=0;i<words.length;i++){
      const word=words[i],next=words[i+1],he=hebrewText(word.key)
      if(within(word,safe))continue
      const follows=(at:Word|undefined)=>together(at)&&!light.has(at!.key)&&!within(at!,safe)&&(he?!!familyName(at!.key):capital(at))
      // "my doctor Dr. Cohen" has one title, "Rabbi Dr. Levi" has two.
      const two=word.title&&!!next?.title&&/^\.?\s+$/u.test(next.gap),named=words[i+(two?2:1)],behind=words[i+(two?3:2)]
      if(two&&!he&&!capital(word))continue
      // "ניסיוני הרב במשרת" is much experience and no rabbi.
      if(word.title&&named&&/^\.?\s+$/u.test(named.gap)&&!(/^\./u.test(next.gap)&&/^(?:doctor|professor|rabbi|pastor|judge|sir|miss)$/u.test(word.key))&&(hebrewText(named.key)||capital(named))&&!light.has(named.key)&&!(word.key==='הרב'&&!two&&!firstName(named.key)&&!familyName(named.key))){
        const last=follows(behind)&&(he||firstName(named.key))?behind:named
        found.push(text.slice(word.start,last.end));i=words.indexOf(last)
        continue
      }
      // "שלום טל," is a greeting, "בברכה, שלום כהן" is a person.
      if(word.key==='שלום'&&(!i||/\n/u.test(word.gap))&&together(next)&&(!!firstName(next!.key)||/^,/u.test(words[i+2]?.gap??'')||/^,/u.test(words[i+3]?.gap??'')))continue
      const previous=words[i-1]
      if(!he&&notAPerson(words,i))continue
      // "מיכל בן דוד" is one name, and "בן דוד" alone is a cousin.
      if(he&&/^(?:בן|בר|אבו|אבן)$/u.test(word.key)&&(word.key==='בן'&&next?.key==='דוד'||together(word)&&!!knownFirst(previous!.key))&&!addressed(words,i))continue
      const known=he?knownFirst(word.key):capital(word)&&firstName(word.key)?{word:word.key,known:firstName(word.key)!}:undefined
      if(!known||otherWords.has(word.key)&&known.word!==word.key||known.known==='word'&&/(?:^|\s)(?:the|an?|our|your|my|his|her|their|its|this|that|every|each)\s+$/iu.test(text.slice(0,word.start)))continue
      const start=word.end-known.word.length,last=words[i+2]
      if(he&&together(next)&&/^(?:בן|בר|אבו|אבן)$/u.test(next!.key)&&together(last)&&(!!familyName(last!.key)||!!firstName(last!.key))){found.push(text.slice(start,last!.end));i+=2}
      // "Olive Oil" and "May Reduce Risk" are no people, "Kind regards, Olive Stone" is one.
      else if(follows(next)&&!he&&known.known==='word'&&!personal(words,i,i+1))continue
      else if(follows(next)&&!placeName(next.key)){found.push(text.slice(start,next.end));i++}
      else if((known.known==='name'||addressed(words,i))&&!(together(next)&&placeName(next.key)))found.push(text.slice(start,word.end))
    }
  }
  const unique=[...new Map(found.map(name=>[fold(name).replace(/\s+/gu,' '),name.replace(/\s+/gu,' ')])).entries()]
  // "Dana" and "Ms. Levi" are Dana Levi.
  return unique.filter(([key])=>!unique.some(([other])=>other!==key&&other.split(' ').length>1&&!(isTitle(other.split(' ')[0])&&!isTitle(key.split(' ')[0]))&&
    (isTitle(key.split(' ')[0])?other.split(' ').at(-1)===key.split(' ').at(-1)&&other.split(' ').length>=key.split(' ').length&&!isTitle(other.split(' ')[0]):other.split(' ')[0]===key))).map(([,name])=>name)
}
const placeName=(word:string)=>/^(?:beach|station|airport|university|college|museum|street|st|road|avenue|lane|drive|park|garden|gardens|school|kindergarten|church|hospital|clinic|foundation|company|inc|ltd|center|centre|house|hall|club|hotel|restaurant|café|cafe|river|lake|bridge|library|theater|theatre|square|boulevard|bakery|pharmacy|garage|market|mall)$/u.test(word)

/** The names with which this one stands together: Levi and Katz for "Dana", Dana and Tom for "Levi". */
export function owners(parts:string[],name:string):{given:string[],family:string[]}{
  const given=new Set<string>(),family=new Set<string>(),key=fold(name),he=hebrewText(name)
  parts.forEach((text,part)=>wordsOf(text).forEach((word,i,words)=>{
    const at=inside(word,key),previous=words[i-1],next=words[i+1]
    if(at<0||!he&&!capital(word))return
    // "Ruth Adler" and "Adler Consulting" stand on two lines, and a long line can break inside a name.
    const apart=(from:Word|undefined,to:Word|undefined)=>!!from&&!!to&&to.gap.includes('\n')&&from.end-text.lastIndexOf('\n',from.start)<45
    // "שלום בן דוד", "Miles van Dyk"
    // "van der Berg" has two of them.
    const further=words[i+2]&&!he&&particle(words[i+2],words[i+3])&&together(words[i+3])?words[i+3]:words[i+2],two=together(next)&&!apart(word,next)&&together(words[i+2])&&!apart(next,words[i+2])&&(he?/^(?:בן|בר|אבו|אבן)$/u.test(next.key)&&!light.has(further!.key):particle(next,words[i+2]))
    if(two)given.add(text.slice(next.start,further!.end))
    else if(together(next)&&!apart(word,next)&&!light.has(next.key)&&!next.title&&(he?familyName(next.key):capital(next)&&!placeName(next.key)&&!/^\d/u.test(next.key)))given.add(next.raw)
    else if(!at&&!!previous&&together(word)&&!apart(previous,word)&&!previous.title&&!light.has(previous.key)&&(he?!!knownFirst(previous.key):capital(previous)&&(!!firstName(previous.key)||part>0&&!begins(previous,words[i-2]))))family.add(he?knownFirst(previous.key)!.word:previous.raw)
  }))
  return {given:[...given],family:[...family]}
}
