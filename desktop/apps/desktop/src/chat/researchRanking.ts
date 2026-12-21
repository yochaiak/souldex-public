import {terms,overlap} from './pantheon-source.js'
import {keyTerms,publicAddress} from './researchIntent'

export type Dates={publishedAt?:string,updatedAt?:string}
export type Hit=Dates&{title:string,url:string,snippet?:string,index?:string,alias?:string}
type Features={url:string,title:string,text:string,publishedAt?:string,updatedAt?:string}
export const host=(url:string)=>new URL(url).hostname.replace(/^www\./,'')
export const normalize=(s:string)=>s.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
const stem=(s:string)=>s.replace(/^([a-z]{4,}?)s$/,'$1')
const facet=new Set(('official website information data release stable version available recent new newest price news update '+
  'status published date announcement studies study paper report development trend scientific article relevant reliable result '+
  'גרסה הגרסה חדשות מחקר מאמרים מידע מקור רשמי נתונים חדשים אחרונים האחרונים מחיר יציבה היציבה באתר '+
  'התפתחויות ההתפתחויות אחרונות האחרונות בתחום תוצאות ממצאים').split(' '))

function concepts(s:string){
  const tokens=new Set<string>()
  for(let i=0;i<s.length;i+=450){
    for(const token of terms(s.slice(i,i+490))){
      tokens.add(stem(token))
      if(/^[ובכלמשה][א-ת]{3,}$/u.test(token))tokens.add(token.slice(1))
    }
  }
  return tokens
}

function focus(s:string){
  const all=[...terms(keyTerms(s))].map(stem)
  const subject=all.filter(t=>!facet.has(t)&&!/^(?:19|20)\d\d$/u.test(t))
  return new Set(subject.length?subject:all)
}

// Compare the public topic and its approved local paraphrase independently.
// Shared PANTHEON concept IDs bridge languages. Terms repeated in relevant
// titles from independent hosts contribute only after a subject match.
// Search-result language is never used as an outbound search query.
function similarity(topic:string[],rows:Hit[]){
  const groups=topic.map(focus).filter(g=>g.size)
  const hosts=new Map<string,Set<string>>()
  function coverage(tokens:Set<string>,value:string){
    let score=0
    for(const group of groups){
      let matches=overlap(group,tokens)
      for(const key of group){
        if(tokens.has(key))continue
        if(/^[ובכלמשה][א-ת]{3,}$/u.test(key)&&tokens.has(key.slice(1))||
           /[\p{Script=Han}\p{Script=Hiragana}]/u.test(key)&&value.includes(key))matches++
      }
      if(matches>=Math.min(3,Math.ceil(group.size*.35)))
        score=Math.max(score,Math.min(1,matches/Math.min(group.size,5)))
    }
    return score
  }
  for(const row of rows){
    if(!publicAddress(row.url))continue
    const title=concepts(row.title)
    if(!coverage(title,row.title))continue
    for(const key of title){
      if(key.length<3||facet.has(key)||groups.some(g=>g.has(key)))continue
      if(!hosts.has(key))hosts.set(key,new Set())
      hosts.get(key)!.add(host(row.url))
    }
  }
  const context=new Set([...hosts].filter(([,domains])=>domains.size>1).map(([key])=>key))
  return (s:string)=>{
    const tokens=concepts(s)
    const lexical=coverage(tokens,s)
    const semantic=Math.min(1,overlap(context,tokens)/3)
    return lexical?lexical*4+semantic:0
  }
}

const evidenceYear=/(?:^|[^\d])((?:19|20)\d{2})(?!\d)/gu
export function timeliness(question:string){
  const fresh=/\b(?:today|now|recent\w*|currently|current|latest|newest|up.to.date|this (?:month|year|week))\b|עדכני|עדכנית|האחרונ|כיום|היום|השבוע|השנה|עכשיו|נכון ל|החדשים|הנוכחי/iu.test(question)
  const year=new Date().getFullYear()
  const explicit=[...question.matchAll(evidenceYear)].map(m=>Number(m[1]))
  return {year,fresh:fresh&&(!explicit.length||explicit.includes(year)),explicit:!!explicit.length}
}

function dateISO(value?:string){
  if(!value||!/^(?:19|20)\d{2}(?:-\d{2}(?:-\d{2})?)?$/u.test(value))return
  const instant=Date.parse(value)
  if(Number.isFinite(instant)&&instant<=Date.now()+86400000&&new Date(instant).toISOString().startsWith(value))return value
}

// Index dates affect which page is fetched, never the saved citation.
// Only the inspected page's own article metadata can identify publication.
export function datedTitle(page:Features,fresh:boolean){
  const published=dateISO(page.publishedAt),updated=dateISO(page.updatedAt)
  const details=[]
  if(published)details.push('Published '+published)
  if(updated&&(!published||updated>published))details.push('Updated '+updated)
  if(fresh&&!details.length)details.push('Publication date unverified')
  return [page.title,...details].join(' · ')
}

function freshness(row:Hit,text:string,year:number){
  const date=dateISO(row.publishedAt)??dateISO(row.updatedAt)
  if(date){
    const age=(Date.now()-Date.parse(date))/86400000
    return age<=100?6:age<=365?4:age<=550?0:-10
  }
  const heading=[...row.title.matchAll(evidenceYear)].map(m=>Number(m[1]))
  if(heading.includes(year))return 3
  const urlYear=new URL(row.url).pathname.match(/\/((?:19|20)\d\d)\/\d\d?\//u)
  if(urlYear)return Number(urlYear[1])===year?2:Number(urlYear[1])<year-1?-8:0
  if(heading.length&&Math.max(...heading)<year-1)return -6
  if(text.slice(0,5000).includes(String(year)))return 1
  return 0
}

function authority(url:string,title:string,scholar:boolean){
  const domain=host(url)
  const path=new URL(url).pathname
  const institution=/(?:^|\.)(?:gov|edu|ac|int)(?:\.[a-z]{2})?$/iu.test(domain)
  const paper=/(?:^|\.)(?:doi\.org|arxiv\.org|openreview\.net)$/iu.test(domain)||/\/(?:doi|papers?|preprints?)\//iu.test(path)
  const docs=/^(?:docs?|developer|research|data)\./iu.test(domain)||
    /\/(?:docs?|research|publications?|reports?|releases?|changelog|documentation|datasets?)\//iu.test(path)
  const indirect=/(?:^|\.)(?:reddit\.com|facebook\.com|youtube\.com|linkedin\.com|wikipedia\.org|pinterest\.com)$/iu.test(domain)
  const retail=/\b(?:shopping|books?|isbn|amazon|buy now|add to cart|products?)\b|קנה עכשיו|הוסף לסל|מחיר מבצע/iu.test(title)
  return (institution?2:0)+(paper&&scholar?3:0)+(docs?2:0)-(indirect?2:0)-(retail?4:0)
}

export function ranking(topic:string[],question:string,rows:Hit[]){
  // Task text is used only for local ranking, never sent to a provider.
  const {year,fresh}=timeliness(question)
  const scholar=/\b(?:papers?|scientific|academic|journal|studies|peer.reviewed|arxiv|doi)\b|מחקר|מדעי|מאמרים/iu.test(question)
  const match=similarity(topic,rows)
  const hasSubject=topic.some(t=>focus(t).size)
  const aliases=new Map<string,string>()
  const inspected=new WeakMap<Features,{related:boolean,score:number,when:number}>()
  for(const row of rows){
    if(row.alias&&publicAddress(row.url)&&host(row.url)==='en.wikipedia.org'&&match(row.alias))aliases.set(row.url,row.title)
  }
  function candidate(row:Hit,i:number){
    const url=publicAddress(row.url)
    if(!url)return []
    const domain=host(url)
    const label=row.title+' '+domain.replaceAll('.',' ')+' '+new URL(url).pathname.replace(/[-_/]/g,' ')
    const total=match(label+' '+(row.snippet??''))
    if(!total&&hasSubject)return []
    const weight=authority(url,row.title,scholar)+(row.index==='openalex'&&scholar?3:0)
    const when=fresh?freshness(row,row.snippet??'',year):0
    return [{url,score:total+match(label)+weight+(match(domain.replaceAll('.',' '))?3:0)+when-i/15}]
  }
  function page(row:Features){
    const cached=inspected.get(row)
    if(cached)return cached
    const title=match(row.title)
    const body=match(row.text.slice(0,24000))
    const alias=aliases.get(row.url)
    const linked=alias&&normalize(row.title).includes(normalize(alias))
    const related=!!(body||title||linked||!hasSubject)
    const when=fresh?freshness(row,row.text,year):0
    const commercial=/\b(?:purchase (?:this )?report|download (?:a )?free sample|buy now|request (?:a )?sample)\b/iu.test(row.text.slice(0,2400))
    const score=body+title+authority(row.url,row.title,scholar)+when-(commercial?3:0)
    const result={related,score,when}
    inspected.set(row,result)
    return result
  }
  return {candidate,page}
}
