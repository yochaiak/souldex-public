import type {Locale,Message} from './kinds'
import {commonForms} from './hebrewForms.ts'

// Only the user's own prose can set a preference. Never infer it from the
// app chrome, assistant boilerplate, an attachment or a quoted instruction.
function authored(text:string){
  return commonForms(text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]+`|https?:\/\/\S+|^\s*>.*$/gm,' ')
    .replace(/["“][^"”\n]+["”]|(?:^|\s)'[^'\n]+'(?=\s|[,.?!]|$)/g,' ')
    .replace(/\b[\w.-]+@[\w.-]+|(?:[\w.-]+\/)+[\w.-]+|\b[\w.-]+\.(?:tsx?|jsx?|py|json|md|rs|html|css)\b/gi,' ')
    .trim())
}

const explicit=/(?:\b(?:reply|respond|answer|write|explain|speak)\s+(?:to me\s+)?(?:only\s+)?in\s+|(?:תענה|ענה|כתוב|תכתוב|תעני|השב|תסביר|תדבר)\s+(?:לי\s+)?(?:רק\s+)?ב)(english|hebrew|אנגלית|עברית)(?!\p{L})/iu
const prefix=/^(?:please\s+)?(?:(english|hebrew)\s+only|רק\s+ב(אנגלית|עברית)|ב(אנגלית|עברית)\s+בלבד)(?=$|[\s,.:!?—-])/iu
const persistent=/\b(?:from now on|always|for (?:the rest of )?this (?:conversation|chat)|going forward)\b|(?:מעכשיו|מעתה|תמיד|בכל השיחה|להמשך השיחה)/iu
const reset=/\b(?:match my language|use (?:my|the message) language|go back to automatic)\b|לפי שפת ההודעה|בשפה שבה אני כותב/iu

function direction(prose:string):Locale|undefined{
  const lead=prose.match(prefix)
  const instruction=lead?.slice(1).find(Boolean)??prose.match(explicit)?.[1]
  if(instruction&&!/(?:\b(?:never|don't|do not)\s+|אל\s+)(?:reply|respond|answer|speak|תענה|תכתוב)/iu.test(prose))
    return /^(hebrew|עברית)$/i.test(instruction)?'he':'en'
}

function language(prose:string):Locale|undefined{
  const words=prose.replace(/\b(?:[A-Z]{2,}\d*|[A-Za-z]+[A-Z][a-z]+[A-Za-z]*|\w+_\w+)\b/g,' ')
  const he=words.match(/[א-ת]+/g)??[]
  if(!he.length&&/[A-Z]{2,}\s+[A-Z]{2,}/.test(prose))return 'en'
  const en=words.match(/[a-z]+/gi)??[]
  if(he.length&&(/^[^\p{L}]*[א-ת]/u.test(words)||he.length>=en.length))return 'he'
  if(en.length&&!/^(?:ok(?:ay)?|yes|no|go on|continue|next|sure|thanks|go ahead|do it)[\s.!?]*$/i.test(prose))return 'en'
}

// A one-turn language request wins for that turn only. A lasting request
// comes from the transcript itself, so branch, edit and restart all replay it.
export function replyLocale(messages:Message[],fallback:Locale):Locale{
  let latest=true, inferred:Locale|undefined
  for(let i=messages.length-1;i>=0;i--){
    if(messages[i].role!=='user')continue
    const prose=authored(messages[i].content)
    const requested=direction(prose)
    if(requested&&(latest||persistent.test(prose)))return requested
    inferred??=language(prose)
    if(reset.test(prose))break
    latest=false
  }
  return inferred??fallback
}

// When an earlier explicit request conflicts with the language on screen,
// repeat that direction at the generation boundary, not in stored messages.
// A translation or named output-language task must keep its own target.
export function languageHint(text:string,locale:Locale) {
  const prose=authored(text)
  if(!prose||language(prose)===locale||direction(prose)||
      /\b(?:translat\w*|bilingual|languages?|in (?:both|[a-z]+ and [a-z]+))\b|(?:תרג[ומ]|תתרג|בשתי שפות|בשני הנוסחים)/iu.test(prose))return ''
  return locale==='he'?'נא להשיב בעברית בלבד.':'Please respond in English only.'
}

// The two menu locales remain useful for native messages. A chat response
// can use any language the model supports. Only fixed language names, never
// arbitrary words copied from a prompt, may enter the system instruction.
const names=new Map<string,string>()
for(const row of [
  'English אנגלית inglés anglais englisch', 'Hebrew עברית hebreo hébreu hebräisch',
  'Arabic العربية ערבית', 'Spanish español castellano ספרדית', 'French français צרפתית',
  'German deutsch גרמנית','Portuguese português פורטוגזית','Italian italiano איטלקית',
  'Dutch nederlands הולנדית','Russian русский רוסית','Ukrainian українська אוקראינית',
  'Chinese 中文 汉语 Mandarin סינית','Japanese 日本語 יפנית','Korean 한국어 קוריאנית',
  'Hindi हिन्दी हिंदी הינדי','Greek ελληνικά יוונית','Turkish türkçe טורקית',
  'Polish polski פולנית','Persian فارسی Farsi פרסית','Urdu اردو אורדו',
  'Thai ไทย תאילנדית','Swedish svenska שוודית','Finnish suomi פינית',
  'Danish dansk דנית','Norwegian norsk נורווגית','Romanian română רומנית',
  'Hungarian magyar הונגרית','Czech čeština צ׳כית','Indonesian Indonesia אינדונזית',
  'Vietnamese וייטנאמית','Bengali বাংলা בנגלית','Tamil தமிழ் טמילית',
  'Catalan català קטלאנית','Yiddish ייִדיש יידיש','Swahili Kiswahili סווהילית'
]){
  const aliases=row.split(' ')
  for(const alias of aliases)names.set(alias.toLowerCase(),aliases[0])
}

const change=/(?:\b(?:reply|respond|answer|write|explain|speak|continue|chat|talk)\s+(?:to me\s+)?(?:only\s+)?in\s+|\bswitch to\s+|(?:ת?ענה|ת?עני|ת?כתוב|השב|השיבי|ת?סביר|ת?דבר|ת?משיך|תעבור)\s+(?:לי\s+)?(?:רק\s+)?[בל]|(?:^|\s)רק ב|\b(?:responde|respondez|r[eé]ponds|r[eé]pondez|rispondi|responda|antworte|antworten sie)\s+(?:(?:toujours|siempre|immer|sempre)\s+)?(?:en|in|em|auf)\s+)([\p{L}\p{M}׳]+)/iu
const ongoing=/\b(?:switch to|a partir de ahora|de ahora en adelante|siempre|toujours|dès maintenant|ab jetzt|immer|da ora in poi|sempre|a partir de agora)\b|תעבור ל/iu
const acknowledgement=/^(?:ok(?:ay)?|yes|no|go on|continue|next|sure|thanks|thank you|go ahead|do it|please do|proceed|carry on|כן|לא|תודה|אוקיי|המשך|תמשיך|קדימה|סבבה|נכון|בבקשה|vale|gracias|s[ií]|contin[uú]a|oui|merci|d'accord|weiter|ja|danke|obrigad[oa]|grazie|да|дальше|спасибо|نعم|شكرا|تابع|はい|続けて|谢谢|继续|네|👍)[\s.!?…。！؟]*$/iu
const multiple=/\b(?:bilingual|multilingual|both languages|in both|translat\w*|traduire|traduis|traduce|übersetze)\b|(?:תרג[ומם]|תתרג|בשתי שפות|בשני הנוסחים|בעברית ובאנגלית|באנגלית ובעברית)/iu
const negative=/(?:\b(?:never|don't|do not|stop)\s+|אל\s+)(?:reply|respond|answer|write|explain|speak|switch|תענה|תכת[בו]|תדבר)/iu

function requestedLanguage(text:string){
  if(negative.test(text))return
  const primary=direction(text)
  if(primary)return primary==='he'?'Hebrew':'English'
  const alias=text.match(change)?.[1]??
    text.match(/^(?:please\s+)?([\p{L}\p{M}]+)\s+only(?:$|[\s,.:!?—-])/iu)?.[1]??
    text.match(/^ב([\p{L}\p{M}]+)\s+בלבד(?:$|[\s,.:!?—-])/iu)?.[1]
  if(alias)return names.get(alias.toLowerCase())
}

// Strong script or vocabulary signals let us carry a language across
// short confirmations. For ambiguous prose, let the local model match
// the request directly instead of assuming every Latin script is English.
const vocab:[string,RegExp][]=[
  ['Spanish',/[¿¡]|\b(?:hola|gracias|puedes|cómo|que es|d[oó]nde|cu[aá]les?|necesito|quiero|expl[ií]came|funciona el|buen[oa]s?)\b|\bqué(?!\p{L})/iu],
  ['French',/\b(?:bonjour|salut|merci|pourquoi|quelle?s?|quel|comment (?:[çc]a|fonctionne|est|faire)|expliqu\w*|peux|pouvez|suis|veux|est-ce)\b/iu],
  ['German',/\b(?:hallo|danke|warum|welche\w*|kannst|erkl[äa]r\w*|funktioniert|bitte|guten|wie|ich)\b/iu],
  ['Italian',/\b(?:ciao|buongiorno|grazie|spiega\w*|vorrei|come funziona|puoi|cosa)\b/iu],
  ['Portuguese',/\b(?:olá|obrigad[oa]|gostaria|você|pode|quero|quais|tudo bem|como funciona [oa]|por favor explique)(?!\p{L})/iu],
  ['Dutch',/\b(?:hoe|werkt|kun|jij|bedankt|goedemorgen|vertel)\b/iu],
  ['Turkish',/\b(?:merhaba|bana|nedir|lütfen|nasıl)\b/iu],
  ['Polish',/\b(?:cześć|proszę|działa|dlaczego|witaj)(?!\p{L})/iu],
  ['English',/\b(?:i|my|your|you|how|what|why|when|who|where|which|please|could|would|hello|hi|tell|explain|example|give|does|can|write|show|describe|help|is the|search|read|summari[sz]e|research)\b/iu],
]
function detected(text:string){
  if(language(text)==='he')return 'Hebrew'
  if(/^(?:what|why|when|how|who|which|where|please|explain|can you|could you|tell me|show me)\b/iu.test(text))return 'English'
  const letters=text.replace(/[^\p{L}]/gu,'')
  if(/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(letters))return 'Japanese'
  if(/\p{Script=Hangul}/u.test(letters))return 'Korean'
  if(/\p{Script=Han}/u.test(letters))return 'Chinese'
  if(/\p{Script=Greek}{2}/u.test(letters))return 'Greek'
  if(/\p{Script=Thai}/u.test(letters))return 'Thai'
  if(/\p{Script=Tamil}/u.test(letters))return 'Tamil'
  if(/[іїєґ]/iu.test(letters))return 'Ukrainian'
  if(/привет|спасибо|пожалуйста|расскажи|объясни|что|[ыэё]/iu.test(letters))return 'Russian'
  if(/(?:چطور|لطفا|چگونه|فارسی|میخواهم)/u.test(letters))return 'Persian'
  if(/مرحبا|كيف|لماذا|اشرح|أريد|العربية|شكرا/u.test(letters))return 'Arabic'
  if(/नमस्ते|क्या|कैसे|हिन्दी|हिंदी/u.test(text))return 'Hindi'
  return vocab.find(([,marker])=>marker.test(text))?.[0]
}

export function chatReplyLanguage(messages:Message[],fallback:Locale){
  let latest='',inferred:string|undefined,chosen:string|undefined,substantive=false
  for(let i=messages.length-1;i>=0;i--){
    if(messages[i].role!=='user')continue
    const prose=authored(messages[i].content).replace(/«[^»]*»|「[^」]*」/gu,' ').trim()
    if(!latest)latest=prose
    if(!prose||acknowledgement.test(prose))continue
    const target=requestedLanguage(prose)
    if(target&&(!substantive||persistent.test(prose)||ongoing.test(prose))){
      chosen=target
      break
    }
    if(!substantive){inferred=detected(prose);substantive=true}
    if(reset.test(prose))break
  }
  const pair=latest.match(/\bin\s+(\p{L}+)\s+(?:and|&)\s+(\p{L}+)/iu)
  if(multiple.test(latest)||negative.test(latest)||pair&&pair.slice(1).every(w=>names.has(w.toLowerCase()))){
    return {rule:'Honor the current language and translation instructions, including excluded languages. Preserve the requested target languages. Otherwise match the user’s prose.',hint:''}
  }
  const name=chosen??inferred??(!substantive?(fallback==='he'?'Hebrew':'English'):undefined)
  const primary=name==='Hebrew'?'he':name==='English'?'en':undefined
  if(primary)return {rule:replyRule(primary,true),hint:languageHint(latest,primary)}
  const rule=(name?'Answer in '+name+' only. ':
    'Answer in the language of the latest substantive user request. Ignore the language of quoted evidence, attachments and code. ')+
    'Honor explicit language, multilingual and translation requests. Short confirmations continue the preceding language. Preserve names, code and file contents.'
  const hint=chosen&&!multiple.test(latest)&&!requestedLanguage(latest)&&detected(latest)!==chosen?
    'Please respond in '+chosen+' only.':''
  return {rule,hint}
}

// The request and its deliverable can be in different languages. Resolve
// only explicit targets we can check. Leave other languages, multilingual
// work and ambiguous references to the document instruction itself.
export function documentLanguage(text:string){
  const q=authored(text)
  const translation=/\b(?:translate|translation|translating)\b|תרג[ומם]/iu.test(q)
  if(/\b(?:bilingual|multilingual|both languages|(?:hebrew|english) (?:and|or) (?:hebrew|english))\b|בשתי שפות|עברית ואנגלית|אנגלית ועברית|\b(?:not|never|don't) (?:translate|(?:in |into |to )?(?:hebrew|english))\b|אל תתרג/iu.test(q))
    return {translation}
  const destination=q.match(/\b(?:in|into|to) (hebrew|english)\b|(?:^|\s)[בל](עברית|אנגלית)(?!\p{L})/iu)
  const version=q.match(/(?:^|\b(?:save|write|make|prepare|create|give me|export)\s+)(?:an? )?(hebrew|english)(?:-language)?\s+(?:(?:word|docx|pdf)\s+)?(?:version|translation|copy)\b/iu)
  const name=destination?.slice(1).find(Boolean)??version?.[1]
  const target:Locale|undefined=name?/^(?:hebrew|עברית)$/iu.test(name)?'he':'en':undefined
  return {translation:translation||!!version||!!target&&/גרסה|עותק/u.test(q),target}
}

export function replyRule(locale:Locale,chat:boolean,writing=false) {
  if(writing)return 'Follow the current document language request independently of chat. Without a language change, preserve the selected draft’s language or match the user on a new document. Do not add a parallel translation unless requested.'
  const subject=chat?'Answer':'Write the user-facing summary and plan'
  const name=locale==='he'?'Hebrew':'English'
  return subject+' in '+name+' only. Follow any explicit language or translation request in the current message. Merely mentioning languages does not request a translation. Language matching is automatic. Never ask the user to choose or configure it. Do not add a parallel translation, greeting or language label. Preserve quoted names, code and file contents.'
}
