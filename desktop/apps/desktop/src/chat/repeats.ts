import {asksRepetition} from './requestWords'

// A small local model can get stuck on one line: a packing list with "trousers or
// trousers" 46 times. Those copies are worthless. Text that repeats on purpose is
// left alone: a song, a table, code, a form to fill in, a bill with equal rows, and
// lines that stand more than once in the text the person gave.

// The answers of a quiz and the days off in a plan are often equal.
const short=/^(?:true|false|yes|no|correct|incorrect|right|wrong|rest(?: day)?|day off|off|none|same|done|open|closed|free|נכון|לא נכון|כן|לא|מנוחה|יום מנוחה|חופש|יום חופש|סגור|פתוח|פנוי|אין|ריק|כנ["״]ל)[.!]?$/u
// "Day 1: rice", "Day 2: rice": in a menu the day alone does not make it another line.
const day=/^(?:(?:day|week|יום|שבוע) ?\d+|(?:mon|tues|wednes|thurs|fri|satur|sun)day|יום (?:ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת)|שבת)\s*[:–—-]\s*(?=.*\p{L}{3})/u
type Line={raw:string,text:string,kind:'blank'|'data'|'label'|'said',item:boolean}
function linesOf(text:string):Line[]{
  let code=false
  return text.split('\n').map(raw=>{
    const mark=raw.replace(/^[\s>]*(?:(?:[-*+•–]|\d+[.)])\s+|#{1,6}\s+)?/u,'').trim(),line=mark.replace(/\*\*|__|\x60/gu,'').replace(/\s+/gu,' ').trim().toLowerCase()
    const item=/^\s*(?:[-*+•–]|\d+[.)])\s/u.test(raw)
    if(/^\s*(?:\x60{3}|~{3})/u.test(raw)){code=!code;return {raw,text:line,kind:'data',item}}
    return {raw,text:line,item,kind:code?'data':!line||/^[-*_=\s]+$/u.test(raw)?'blank':/\|.*\||\t|_{2}|\.{4}|…{2}|☐|\[ ?\]/u.test(raw)?'data':
      /:$/u.test(line)||/^\s*#/u.test(raw)||/^\*\*[^*]+\*\*:?$/u.test(mark)?'label':line.replace(/\P{L}/gu,'').length>=3&&!short.test(line)?'said':'data'}
  })
}
const onPurpose=/(?<!\p{L})(?:songs?|lyrics|chorus|poems?|rhymes?|chants?|mantras?|prayers?|rap|anthem|carols?|lullab(?:y|ies)|haikus?|meditation|breathing|chords?|tabs|knit(?:ting)?|crochet|tongue twisters?|canción|canciones|poemas?|chansons?|poèmes?|canzone|poesia|lied|gedicht|песн(?:я|ю|и)|стих(?:и|отворение)?|أغنية|قصيدة|invoices?|receipts?|bills?|[הובלכ]{0,2}(?:שיר(?:ים|י)?|פזמון|פזמונים|חרוז(?:ים)?|מנטר(?:ה|ת)|תפיל(?:ה|ת)|מזמור|מדיטצי(?:ה|ית)|נשימ(?:ה|ות)|אקורדים|סריגה|חשבונית|קבלה|חשבון))(?!\p{L})/iu
// "Give me a five-day menu": every line has to be something else.
const varied=/(?<!\p{L})(?:menus?|meal ?plans?|recipes?|ideas?|names?|gifts?|(?:packing|shopping|grocery|reading|bucket) lists?|suggestions?|riddles?|jokes?|questions|tips|[הובלכ]{0,2}(?:תפריט(?:ים)?|מתכונ(?:ים|י)|רעיונות|שמות|מתנות|רשימת (?:ה?ציוד|ה?קניות|ה?אריזה)|הצעות|חידות|בדיחות|שאלות|טיפים))(?!\p{L})/iu
const same=/(?<!\p{L})(?:same|every day|each|both|for every|daily|identical|לכל (?:אחד|אחת|ילד|ילדה)|לשני(?= ה\p{L})|לשתי(?= ה\p{L})|לשניהם|לשתיהן|אות(?:ו|ה|ם) (?:ה)?(?:דבר|ארוחה|מנה)|כל יום|קבוע(?:ה|ים)?|זהה|זהים)(?!\p{L})/iu
// The steps of a dance or a workout may be the same twice.
const steps=/(?<!\p{L})(?:dance|dancing|choreograph(?:y|ed)|workouts?|exercises?|drills?|directions|steps|[הובלכ]{0,2}(?:ריקוד(?:ים)?|כוריאוגרפיה|אימון|אימונים|תרגיל(?:ים|י)?|צעדים|הוראות))(?!\p{L})/iu
const stutter=/(?<!\p{L})(\p{L}{3,}(?: \p{L}{2,}){0,3})(?:[,;/]?(?: or| and| או)? ו?\1(?!\p{L})){5,}/iu

export type Repetition={text:string,copies:number,left:number,stuck:boolean,broken:boolean}
/** What is left of an answer without the lines that only repeat. Undefined when nothing does.
 *  `stuck`: the model will not find its way out. `broken`: too little of the answer is left. */
export function repetition(text:string,messages:{role?:string,content:string}[]):Repetition|undefined{
  const request=messages.at(-1)?.content.slice(-2000)??''
  if(asksRepetition(request)||onPurpose.test(request))return
  const all=linesOf(text),lines=all.filter(line=>line.kind!=='blank'),said=lines.filter(line=>line.kind==='said'),drop=new Set<Line>(),repeated=new Set<string>()
  const plain=(content:string)=>content.replace(/\\n/gu,'\n').replace(/\*\*|__|\x60/gu,'')
  // The translation of a chorus repeats what the chorus repeats.
  const given=plain(request).split('\n').map(line=>line.trim()).filter(line=>/\p{L}{2}/u.test(line))
  if(given.some(line=>given.filter(other=>other===line).length>2))return
  const known=messages.filter(message=>message.role!=='assistant').map(message=>plain(message.content).replace(/\s+/gu,' ').toLowerCase()).join('\n')
  const supplied=(line:Line)=>known.split(line.text).length>2
  const different=varied.test(request)&&!same.test(request),dated=new Set(different?said.filter(line=>day.test(line.text)):[])
  for(const line of dated)line.text=line.text.replace(day,'')
  let longest=0,loop=false
  for(let i=0;i<lines.length;i++){
    const line=lines[i]
    if(line.kind!=='said'||supplied(line))continue
    const words=line.text.match(stutter)
    if(words&&!known.includes(words[0])){drop.add(line);loop||=words[0].length>=words[1].length*12}
    // "Bags, shelter, must, shelter, must, shelter, must" and nothing else. The steps of a dance are part of a longer answer.
    const items=line.text.replace(/[.!]$/u,'').split(/[,;]\s*/u)
    if(items.length>=(said.length<3?8:24)&&new Set(items).size*2<=items.length&&!known.includes(line.text)){drop.add(line);loop=true}
    let count=1
    while(lines[i+count]?.text===line.text&&lines[i+count].kind==='said')count++
    if(count>=3){repeated.add(line.text);longest=Math.max(longest,count)}
    // Two or more lines in turn, four times
    for(let k=2;k<=12&&i+4*k<=lines.length;k++){
      const turn=lines.slice(i,i+k)
      let end=i+k
      if(turn.some(item=>item.kind==='data'))continue
      while(lines[end]&&lines[end].text===turn[(end-i)%k].text&&lines[end].kind===turn[(end-i)%k].kind)end++
      if(end-i<4*k||new Set(turn.map(item=>item.text)).size===1)continue
      loop=true
      lines.slice(i+k,end).forEach(item=>drop.add(item))
    }
  }
  const seen=new Set<string>(),again=said.filter(line=>{const known=seen.has(line.text);seen.add(line.text);return known&&!supplied(line)})
  // One dish on four days or more, and much of the menu around it is copied too. An introduction and a closing sentence do not hide that.
  // Two of five dinners that come back once are a menu.
  const equal=new Set(again.map(line=>line.text)),among=said.slice(said.findIndex(line=>equal.has(line.text)),said.indexOf(again.at(-1)!)+1)
  const every=different&&again.length>=6&&again.some(line=>again.filter(other=>other.text===line.text).length>2)&&(again.length>=said.length*.35||again.length>=among.length*.4)
  again.filter(line=>every||repeated.has(line.text)).forEach(line=>drop.add(line))
  // The same point of a list directly below itself. Numbered steps and rows with a number can be meant.
  const bullet=(line?:Line)=>!!line&&line.kind==='said'&&line.item&&!/^\s*\d/u.test(line.raw)&&!/\d/u.test(line.text)&&line.text.split(' ').length>=(varied.test(request)?2:5)
  if(!steps.test(request))lines.forEach((line,i)=>{if(i&&bullet(line)&&lines[i-1].text===line.text&&!supplied(line))drop.add(line)})
  // "Trousers or trousers" says nothing the first time either.
  said.filter(line=>repeated.has(line.text)&&/^(.{3,}?) (?:or|and|או|ו) ?\1[.!]?$/u.test(line.text)).forEach(line=>drop.add(line))
  if(!drop.size)return
  const copies=[...drop].filter(line=>line.kind==='said').length,share=copies/said.length
  const stuck=loop||longest>=5||copies>=8&&share>=.4,broken=stuck||copies>=4&&share>=.25
  // Three equal rows with a number can be three things to pay or to do.
  if(!broken)for(const line of drop)if(/\d/u.test(line.text)||dated.has(line))drop.delete(line)
  if(!drop.size)return
  const kept=all.map((line,i)=>{
    if(drop.has(line))return
    if(line.kind!=='label')return line.raw
    // A heading goes with the lines that stood under it.
    let next=i+1
    while(next<all.length&&(all[next].kind==='blank'||drop.has(all[next])))next++
    const gone=all.slice(i+1,next).some(under=>drop.has(under)),other=all[next]
    return gone&&(!other||other.kind==='label'||!other.item&&!all[next-1].raw.trim())?undefined:line.raw
  }).filter(line=>line!==undefined).join('\n').replace(/\n{3,}/gu,'\n\n').replace(/(?:\n\s*(?:-{3,}|\*{3,})\s*){2,}/gu,'\n\n---\n').trim()
  return {text:stuck?closed(kept):kept,copies,left:new Set(said.filter(line=>!drop.has(line)).map(line=>line.text)).size,stuck,broken}
}
/** The same for an answer that is still being written. The last line may not be complete yet. */
export function stuckAnswer(text:string,messages:{role?:string,content:string}[]){
  const lines=text.slice(0,text.lastIndexOf('\n')+1),found=repetition(lines,messages)??(text.length-lines.length>300?repetition(text,messages):undefined)
  return found?.stuck?found.text:undefined
}
/** How many different lines an answer has. */
const saidLines=(text:string)=>[...new Set(linesOf(text).filter(line=>line.kind==='said').map(line=>line.text))]
export const differentLines=(text:string)=>saidLines(text).length
/** Two lines or one longer one that say something. A line of the request itself is no answer. */
export function usable(text:string,request:string){
  const asked=request.toLowerCase().replace(/\s+/gu,' '),lines=saidLines(text).filter(line=>!asked.includes(line.replace(/[.!?:]+$/u,'')))
  return lines.length>1||lines.some(line=>line.length>=60)
}
// The second try asks for less. A weak model gets lost in long lists.
export function onceMore<T extends {role:string,content:string}>(prompt:T[],he:boolean):T[]{
  const last=prompt.at(-1)!
  return [...prompt.slice(0,-1),{...last,content:last.content+'\n\n'+(he?'(בתשובה הקודמת אותה שורה חזרה שוב ושוב. כתוב תשובה קצרה, עד 10 שורות. כל שורה אומרת משהו אחר. אחרי השורה האחרונה עצור.)':
    '(The last answer repeated the same line again and again. Write a short answer of at most 10 lines. Every line says something different. Stop after the last line.)')}]
}
/** Without a heading, a rule or a list mark at the end that has no text of its own. */
const closed=(text:string)=>text.replace(/(?:(?:^|\n)\s*(?:#{1,6} [^\n]*|\*\*[^*\n]+\*\*:?|[^\n]*:|[-*_]{3,}|\d+[.)]|[-*]))+\s*$/u,'').trim()
