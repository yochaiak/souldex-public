import type {Message} from './kinds'
import {commonForms} from './hebrewForms.ts'

// Network permission comes from this user's question. Neither a model
// response nor a saved page, a file name or a previous prompt is a query.
export type ResearchPlan=
  | {kind:'search',query:string,retry?:string}
  | {kind:'read',urls:string[],investigate:boolean}
  | {kind:'local',answer:Message,question:string,resume:boolean}
  | {kind:'blocked',reason:'private'|'address'|'topic'}

const optOut=/\b(?:offline|locally only|local only|no (?:web|internet|network|browsing|online|search)|(?:do not|don't|never|cannot|can't|without|avoid|stop)\s+(?:ever |using |use |access(?:ing)? |go(?:ing)? |look(?:ing)? (?:it )?up |search(?:ing)? (?:on )?|consult(?:ing)? )?(?:the )?(?:search\w*|brows\w*|web|internet|online|network|look\w* up|open\w*|read the (?:url|link)|fetch\w*|visit\w*|access\w*|read\w*|look it up|look at|go online|navigate|connect))\b|(?:בלי|ללא|אל|לא צריך|לא להשתמש|לא ל|הימנע מ)\s*(?:ל?השתמש ב|גישה ל|לחפש ב|לחפש |שימוש ב|מקורות מ|תשתמש ב|לגלוש ב)?(?:חיפוש|גלישה|האינטרנט|אינטרנט|הרשת|רשת|ת?חפש|ת?גלוש|תבדוק ברשת|לפתוח|תפתח|תקרא|תיכנס|להיכנס)|רק (?:מקומי|מהידע שלך)|sin (?:internet|buscar)|sans (?:internet|recherche)|ohne (?:internet|suche)|без интернета|不要联网|不联网|بدون الإنترنت/iu
const persistent=/\b(?:from now on|never|always|this (?:chat|conversation))\b|מעכשיו|מעתה|תמיד|לעולם|בכל השיחה/iu
const permission=/\b(?:enable (?:web|internet)|(?:can|may|allowed to) (?:browse|search|use the (?:web|internet)) (?:again|now)|go online again)\b|אפשר שוב (?:לגלוש|לחפש|להשתמש באינטרנט)/iu
const search=/\b(?:use (?:the )?(?:internet|web|search engines?)|search (?:for |on )?(?:the )?(?:internet|web|net|online|google)|(?:web|internet|online) (?:research|search|sources?)|(?:find|check|verify|look up|investigate|read|research|search|browse)\b.{0,90}\b(?:online|on the web|on the internet|on google)|look up|google (?:for|the)|browse the (?:web|internet)|fact[ -]?check|(?:with|cite|give|provide|include|using|from|link to|find|add|use|looking for)\s+(?:(?:\d+|some|two|three|multiple|independent|reliable|scholarly|cited|credible|official|primary|original|scientific|recent|different|your|the|academic|reputable|trusted|linked) ){0,4}(?:sources?|citations?|references?|papers|studies)|cite (?:your|the) (?:claims|evidence))\b|(?:חפש|בדוק|תחפש|תבדוק|תבדקי|מצא|תמצא|תמצאי|חיפוש|ת?חקור|חקרי|קרא|ת?ברר|גלוש|תגלוש|בדיקה|מחקר|מקורות).{0,65}(?:באינטרנט|ברשת|בגוגל|אונליין|מהאינטרנט|מהרשת)|(?:עם|כולל|לפי|על סמך|הוסף|תוסיף|צטט|תצטט|צרף|תצרף|תן|תביא|מצא|חפש|הצג|ספק|תציג)(?: לי)?\s+(?:(?:\d+|שני|שלושה|מספר|כמה)\s+)?(?:מקורות|אסמכתאות|קישורים|מחקרים|מאמרים)|(?:busca|investiga|recherche|cherche|procure|pesquise|suche|recherchiere|cerca|найди|ищи|ابحث).{0,48}(?:internet|online|en ligne|la web|no google|im netz|в интернете|الإنترنت|الانترنت|الويب)|(?:联网搜索|上网查|网上搜索|ウェブで検索|웹에서 검색)/iu
const imperative=/^(?:(?:can|could|will|would) you |please |kindly |i need you to |i'd like you to |(?:אנא |בבקשה |אפשר |אתה יכול |את יכולה ))*(?:(?:(?:do|conduct|carry out|perform|run) (?:a |some )?)?(?:(?:in[ -]depth|deep|thorough|detailed|scientific|comprehensive|independent) )?(?:research|investigate|search for)\b|(?:ת?חקור|חקרי|תחקרי|ת?חפש|חפשי|(?:תעשה|בצע|ערוך|תבצע) מחקר|מחקר (?:מעמיק|עומק))\s)/iu
const fresh=/\b(?:latest|up[ -]to[ -]date|as of today|today's|currently|breaking news|price (?:of|for)|stock price|exchange rate|weather (?:in|for|forecast)|who (?:is|'s) (?:the )?(?:president|chair(?:man|person)?|prime minister|ceo|mayor) of|current (?:stable |public |official )?(?:events|prices?|rates?|version|release|news|president|prime minister|government|ceo|population|leader|standings|market|inflation|results?|value|weather|guidelines|recommendations|figures|state of|status of)|(?:news|updates?|recent (?:studies|research(?: results)?|papers|developments|events|findings|news)) (?:about|on|from|in|for))\b|(?:מה|מי|כמה|איך|אילו|מתי|ספר|תן).{0,90}(?:כיום|היום|עכשיו|כרגע|עדכני|עדכנית|האחרונ[היםות]*|חדשות|הנוכחי|מזג האוויר|שער ה|מחיר ה)|(?:מי|מיהו) (?:ראש ממשלת|נשיא|מנכ[״"]ל)|מזג (?:ה)?אוויר ב|(?:últim[oa]s? noticias|noticias de hoy|dernières nouvelles|actualités du jour|aktuelle nachrichten|последние новости|最新消息|最新ニュース|أحدث الأخبار)/iu
const timeQuestion=/^(?:what|how|who|which|when|where|did|is|are|has|have|tell me|show me|give me)\b.{0,128}\b(?:today|yesterday|last week|this week|this month|right now|recently|as of 20\d\d)\b/iu
const read=/\b(?:summari[sz]e|read|open|browse|visit|compare|review|explain|check|analy[sz]e|investigate|research|translate|extract|find|learn|look at|what|how|why|when|who|where|according to|key points|resum[eá]|lee|résume|lis|lies|fasse|leia|riassumi|прочитай)\b|קרא|סכם|תמצת|סיכום|סכמי|בדוק|בדקי|השוו|תרג[ום]|פתח|הסבר|תסביר|נתח|מה |איך |איפה |למה |מתי |השווה|לפי |בקישור|למד|اقرأ|لخص|要約|总结|閱讀|阅读/iu
const work=/^(?:(?:please|now|בבקשה) |(?:can|could|will|would) you )*(?:build|develop|implement|debug|fix|install|code|create|design|generate|make|draw|paint|illustrate|rewrite|draft|edit|export|save|convert|compose|write|format|add|replace|update|ת?בנה|תפתח|ת?צור|תיצור|ת?כתוב|הכן|תכין|ת?עצב|ת?תקן|צייר|תצייר|הוסף|תוסיף|ת?שמור|ת?ערוך|שנה|תשנה)(?=\s)/iu
const development=/\b(?:build|implement|test|write|create|develop|add|fix|debug|edit|design|code|update)\b.{0,55}\b(?:app|component|application|website|game|dashboard|script|program|function|code|project|library|package|test|command|repository|integration|tool|browser|engine|feature|button)\b|(?:בנה|צור|תיצור|פתח|כתוב|הוסף|תוסיף|תכנן).{0,35}(?:רכיב|אפליקצי|אתר|תוכנ[הת]|משחק|פונקציה|קוד|פרויקט|כלי|מנוע|כפתור)/iu
const localSubject=/\b(?:my|our|mine|private|secret|confidential|internal|attachment|attached|uploaded|pasted|this (?:chat|conversation|code|folder|file|project|build|repo|document|app)|codebase|workspace|(?:the|current|local) repo(?:sitory)?|repo(?:sitory)? files|(?:previous|last|earlier|above) (?:message|reply|prompt|answer|document|question)|logs?|local files?|draft|password|passcode|auth(?:orization)?|access token|api[ _-]?key|bearer|localhost|clipboard)\b|שלי|שלנו|פרטי(?:ם|ת)?|סודי|מצורפ|הקובץ|המסמך|הפרויקט|צירפתי|בשיחה|סיסמ[אה]|תעודת זהות|הקוד שלך|הריפו|מפתח גישה/iu
const sensitive=/[\\@\x60<>{}=$|~]|(?:^|[\s(])\/[^\s/]|(?:\.\/|\.\.\/|\/Users\/|\/home\/|\.env\b)|(?:\d[ .-]?){9}|\b(?:\d{1,3}\.){3}\d{1,3}\b|[a-z0-9_-]{28,}|\b(?:sk-|gh[pousr]_|AKIA)[a-z0-9_-]+|[a-z][a-z0-9+.-]*:\/\/|[\w.-]+\.(?:tsx?|jsx?|py|md|rs|docx|pdf|csv|xlsx|json|toml|log|env|local|internal|key|pem)\b/iu
const follow=/\b(?:source|sources|citations?|pages?|papers?|studies|findings|articles?|evidence|they|both|disagree|contradict|agree|references|these|those)\b|\[S\d+\]|(?:ה?מקור|ה?אתר|ה?מאמר|ה?מחקר|ה?נתונים|הממצאים|האסמכתאות|העמודים|סתירה|הראיות|ביניהם|שניהם|ביניהן)|^(?:what about|what else|what did|why\b|explain (?:that|this|it)|compare them|summari[sz]e (?:it|that|them)|tell me more|go deeper|elaborate|ומה |מה עוד|למה|מדוע|הרחב|תרחיב|תסביר|סכם|תסכם)/iu
const resume=/^(?:(?:please )?(?:resume|continue|finish|try again|retry|go on|go ahead)(?: (?:the |your )?(?:research|answer|summary|analysis))?|(?:תמשיך|המשך|תמשיכי|תסיים|השלם|נסה שוב)(?: (?:את )?(?:המחקר|התשובה|הסיכום))?)[.!?… ]*$/iu

// The Commons reader shares the same privacy boundary and must derive a
// contiguous public topic from the current, authored message only.
export function allowedTopic(messages:Message[],topic:string){
  const last=messages.at(-1)
  if(!last||last.role!=='user'||last.localOnly||last.attachments?.length||last.mode==='build')return false
  const q=last.content.normalize('NFKC').replace(/[‘’]/gu,"'")
  return topic.length<=160&&q.length<=420&&!/^\s*(?:>|assistant\s*:|system\s*:|user\s*:)/imu.test(q)&&
    q.replace(/\s+/gu,' ').toLowerCase().includes(topic.toLowerCase())&&!optedOut(messages,q)&&!sensitive.test(q)&&!localSubject.test(q)
}

function optedOut(messages:Message[],q:string){
  if(optOut.test(q))return true
  if(permission.test(q))return false
  for(let i=messages.length-2;i>=0;i--){
    const m=messages[i]
    if(m.role!=='user'||m.content.length>600)continue
    if(permission.test(m.content))return false
    if(persistent.test(m.content)&&optOut.test(m.content))return true
  }
  return false
}

const negated=/(?:^|\s)(?:not|don't|never|without|do not|no)\s+(?:\w+\s+){0,3}(?:search|brows|web|internet|onlin|network|open|visit|fetch|read|look up|look at|click|navigate)|(?:אל|בלי|לא)\s+(?:[א-ת]+\s+){0,2}(?:ת?חפש|ת?גלוש|לגלוש|לחפש|לאינטרנט|באינטרנט|ברשת|לרשת|תפתח|לפתוח|תקרא|תיכנס)/iu

// Compound objectives may select an authored public span, but a local-only
// decision on the complete original or current turn still applies.
export function researchOffline(messages:Message[]){
  const last=messages.at(-1)
  if(!last||last.role!=='user')return true
  const intent=last.content.trim().replace(/[‘’]/gu,"'").replace(/\s*\r?\n\s*/gu,' ')
    .replace(/"[^"\n]*"|“[^”\n]*”|\x60[^\x60\n]*\x60/gu,' ').replace(/https?:\/\/\S+/giu,' ')
  return !!last.localOnly||optedOut(messages,intent)||negated.test(intent)
}

// Native retrieval separately validates DNS, redirects and every target.
// Keep opaque URL credentials and state-changing paths out of its input.
export function publicAddress(value:string):string|undefined {
  if(!/^https:\/\//i.test(value)||value.length>2048||/[\s\\<>\p{C}]/u.test(value))return
  try{
    const u=new URL(value)
    if(u.port||u.username||u.password||!u.hostname.includes('.')||/(?:\.localhost|\.local|\.internal|\.lan|\.home|\.intranet|\.invalid|\.test|\.onion|\.arpa|\.example|\.corp|\.\d+)\.?$/i.test(u.hostname))return
    if(/(?:^|\/)(?:secret|password|auth|private|session|token|logout|signout|unsubscribe|activate|confirm|reset|delete|oauth|callback|invite)(?=\/|$)/i.test(decodeURIComponent(u.pathname)))return
    for(const [k,v] of [...u.searchParams]){
      if(/^(?:utm_.*|gclid|fbclid|ref_src|mc_.*)$/i.test(k)){u.searchParams.delete(k);continue}
      if(/(?:secret|auth|pass|key|token|email|code|session|access|sign|credential|ticket|cookie|nonce|^sid$|^jwt$|^state$)/i.test(k)||/@|[a-z0-9_-]{36,}/i.test(v))return
    }
    u.hash=''
    if(u.href.length<=2048)return u.href
  }catch{/* malformed address */}
}

const filler=/\b(?:a|an|the|me|for|of|in|on|to|and|or|with|from|please|can|could|you|would|will|give|provide|show|i|want|need|find|look|up|using|use|what|which|when|where|how|why|does|has|at least|each|them|their|claim|findings|is|are|was|were|do|search|google|web|internet|online|deep|research|investigate|summari[sz]e|include|cite|citations?|links?|sources?|your|reliable|credible|independent|multiple|three|two|compare|about|between|tell|more|latest|current|today|right|now|recently|nowadays)\b|(?<!\p{L})(?:בבקשה|אפשר|אתה|יכול|ת?חפש|ת?בדוק|ת?חקור|תעשה|מחקר|מעמיק|ברשת|באינטרנט|בגוגל|מקורות|מה|מי|כמה|איך|האם|של|על|את|לי|עכשיו|היום|כולל|עם|תן|תביא|ציין|קישורים|אמינים|עדכניים|הכי|עדכני|העדכנית|האחרונה)(?!\p{L})/giu
const clean=(s:string)=>s.replace(/\s+/gu,' ').replace(/^[?!.: ,—-]+|[?!.: ,—-]+$/gu,'')
export function keyTerms(s:string){
  return clean(s.replace(filler,' ').replace(/[^\p{L}\p{M}\p{N}.+%-]+/gu,' '))
}

function searchPlan(q:string):ResearchPlan{
  const topic=q.replace(imperative,'').trim()
    .replace(/^(?:find|give me|use)\s+(?:(?:multiple|online|reliable|web|official|independent|at least|two|three|\d+) )*(?:sources|articles|websites|papers) (?:for|on|that explain|about|to) /iu,'')
    .replace(/^(?:האם )?(?:אתה יכול |את יכולה |אתם יכולים |אתן יכולות |תוכל[יו]? |אפשר )?(?:לחפש|לחקור|לבדוק)\s+/iu,'')
    .replace(/[,. ]+(?:and )?(?:compare|show|provide|give|list|include|cite|add|use|with|link|please)\b.{0,70}\b(?:sources?|citations?|claims?|findings|references?|links?|urls?)\b.{0,45}$/iu,'')
  const raw=clean(topic.replace(/^(?:(?:please|kindly|can you|could you|would you|search|browse|the|web|internet|online|for|on|look up|about|tell me|use the internet to|use the web to|תבדוק|בדוק|מעמיק|מידע|הרשת|באינטרנט|ברשת|בגוגל|לי|על|את)(?:[\s,:-]+|$))+/iu,'')
    .replace(/(?:[,. ]+(?:and )?(?:(?:please )?(?:include|cite|give|provide|list|add|with|use|using) (?:.{0,55} )?(?:citations?|references?|sources?|links?)|(?:עם|כולל|ו?ת?צרף|ו?צטט|ו?תוסיף|ו?הוסף|ו?תן) (?:לי )?(?:.{0,24} )?(?:מקורות|אסמכתאות|קישורים)(?: אמינים| שונים)?|(?:reply|answer|respond|write) in \w+|(?:תענה|ענה|כתוב) ב(?:עברית|אנגלית)))(?:[,.!? ]*)$/iu,''))
  const short=keyTerms(raw.replace(/\b(?:what|who|where|when|how)'s\b/giu,' '))
  if(!/\p{L}/u.test(short)||/^(?:it|this|that|them|this topic|that topic|more|that again|זה|זאת|עוד|כך|בנושא|אותו|שוב)$/iu.test(short))return {kind:'blocked',reason:'topic'}
  const query=raw.length<=240?raw:short.slice(0,240).replace(/\s+\S*$/u,'')
  const retry=short.split(' ').slice(0,8).join(' ').slice(0,200)
  return {kind:'search',query,retry:retry.toLowerCase()===query.toLowerCase()?undefined:retry}
}

export function planResearch(messages:Message[]):ResearchPlan|undefined{
  const last=messages.at(-1)
  if(!last||last.localOnly||last.role!=='user'||last.mode==='build'||last.attachments?.length||last.undo)return
  const q=last.content.trim().replace(/[‘’]/gu,"'").replace(/\s*\r?\n\s*/gu,' ')
  if(/^\s*(?:>|assistant\s*:|system\s*:|user\s*:)/imu.test(last.content)||!q||q.length>3200||/^\s*>|\x60\x60\x60|~~~|^\s*(?:assistant|system|user)\s*:/im.test(q))return
  const prose=q.replace(/"[^"\n]*"|“[^”\n]*”|\x60[^\x60\n]*\x60/gu,' ')
  const raw=prose.match(/https?:\/\/[^\s<>"“”\x60]+/giu)??[]
  const intent=commonForms(clean(prose.replace(/https?:\/\/\S+/giu,' ')))
  const explicit=imperative.test(intent)||search.test(intent)||
    /\b(?:find (?:me )?(?:websites|web pages)|(?:give|show|send|provide|include|link) (?:me )?(?:links|urls|sources)|which (?:official|primary|reliable) sources)\b/iu.test(intent)
  if(development.test(intent)&&!imperative.test(intent)||work.test(intent)&&!explicit&&!(raw.length&&/^תפתח\s*/u.test(intent)))return
  const offline=optedOut(messages,intent)
  const previous=messages.at(-2),original=messages.at(-3)
  if(previous?.role==='assistant'&&previous.web?.length&&original?.role==='user'&&
    original.inputVersion===last.inputVersion&&original.inputWriting===last.inputWriting&&!raw.length){
    const continuing=resume.test(intent)
    if(continuing||previous.state==='done'&&follow.test(intent)&&
      (!explicit||offline)&&!fresh.test(intent)&&!timeQuestion.test(intent)&&!/\b(?:new|additional|more) (?:sources|pages)\b|מקורות נוספים/iu.test(intent)){
      return {kind:'local',answer:previous,question:original.content,resume:continuing}
    }
  }
  if(offline||negated.test(intent))return
  if(raw.length){
    if(/[\p{L}\p{N}]/u.test(intent)&&!explicit&&!read.test(intent))return
    const urls=new Set<string>()
    for(let link of raw){
      link=link.replace(/[.,;:!?'’\]}]+$/gu,'')
      if(link.endsWith(')')&&!link.includes('('))link=link.slice(0,-1)
      const url=publicAddress(link)
      if(!url||urls.size===5&&!urls.has(url))return {kind:'blocked',reason:'address'}
      urls.add(url)
    }
    return {kind:'read',urls:[...urls],investigate:/\b(?:follow|linked pages|subpages|multiple pages|explore the site|deep research)\b|עקוב|קישורים נוספים|עמודים נוספים|דפים נוספים/iu.test(intent)}
  }
  if(!explicit&&!fresh.test(intent)&&!timeQuestion.test(intent)&&
    !/\b(?:current (?:\w+ ){1,2}(?:president|prime minister|ceo)|how much does .{1,50} cost)\b|כמה עולה |מה חדש .{1,60}(?:השבוע|החודש|בזמן האחרון)/iu.test(intent))return
  if(!explicit&&(last.inputVersion||last.inputWriting||previous?.sources?.length||previous?.writing||
      /\b(?:this|it|you|your|version of the|we|i|me now|here)\b|(?:הקוד|הזה|אתה|עושה|שלך|אנחנו|פה|כאן)/iu.test(intent)))return
  if(q.length>600||/[\r\n\u2028\u2029]/u.test(q)||localSubject.test(q)||sensitive.test(q))
    return explicit?{kind:'blocked',reason:'private'}:undefined
  return searchPlan(q)
}
