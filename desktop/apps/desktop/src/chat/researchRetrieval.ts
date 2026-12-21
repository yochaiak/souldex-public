import type {WebSource} from './kinds'
import {selectPassages} from './documentSelection'
import {keyTerms,publicAddress,type ResearchPlan} from './researchIntent'
import {datedTitle,host,normalize,ranking,timeliness,type Dates,type Hit} from './researchRanking'
import {maxResearchSources} from './webEvidence'
import {webRead,webSearch} from './webTools'

type NetworkPlan=Extract<ResearchPlan,{kind:'read'|'search'}>
type Page=Awaited<ReturnType<typeof webRead>>&Dates
type Hooks={
  limit?:number,deep?:boolean,refinements?:string[],signal:AbortSignal,
  phase:(s:string)=>void,ui:(en:string,he:string)=>string
}

function distinctHosts<T extends {url:string}>(items:T[],seen=new Set<string>()){
  const first:T[]=[],others:T[]=[]
  for(const item of items){
    const key=host(item.url)
    if(seen.has(key))others.push(item)
    else{first.push(item);seen.add(key)}
  }
  return [...first,...others]
}

function ranked(rows:Hit[],match:ReturnType<typeof ranking>,checked:Set<string>){
  const known=new Set(checked)
  return rows.flatMap(match.candidate).sort((a,b)=>b.score-a.score).filter(({url})=>{
    if(known.has(url))return false
    known.add(url)
    return true
  })
}

// Some sites put entire menus and language pickers into <main>. Skip
// long runs of tiny labels, retaining table rows, numbers and headings.
function article(s:string){
  const lines=s.replace(/\f/gu,'\n').split('\n')
  const keep:string[]=[]
  let start=0
  for(let i=0;i<=lines.length;i++){
    if(i<lines.length&&lines[i].length<32&&!/[\d|.!?:]/u.test(lines[i]))continue
    keep.push(...lines.slice(i-start>8?i-2:start,i+1))
    start=i+1
  }
  const body=keep.join('\n')
  return body.length>=300?body:s
}

function excerpt(page:Page,query:string,budget:number,read:boolean,fresh:boolean):WebSource{
  // Preserve exact spans and use the same UTF-8 budget as local files.
  const text=article(page.text)
  const focus=keyTerms(query).replace(/\b(?:pages?|paragraphs?|sections?|documents?|files?)\s+\d+/giu,' ')
  const date=fresh?' '+new Date().getFullYear():''
  const selected=selectPassages((read?'summary ':'')+focus+date,[{name:'',text}],budget)
  const parts=selected.sort((a,b)=>a.start-b.start).map(p=>p.text)
  return {url:page.url,title:datedTitle(page,fresh),text:parts.join('\n\n[…]\n\n'),retrievedAt:page.retrievedAt}
}

async function request<T>(signal:AbortSignal,work:()=>Promise<T>){
  signal.throwIfAborted()
  try{return await work()}
  catch{signal.throwIfAborted();return}
}

// Refinements must have been produced from the approved public topic in
// isolation. Never use body text, earlier turns or search snippets here.
function validQuery(value:string){
  return value.length>0&&value.length<=240&&/\p{L}/u.test(value)&&
    !/[\p{C}\\@<>{}=|~]|:\/\/|[/\\]Users[/\\]|\S{64}|(?:\d[. -]?){9}/iu.test(value)
}

export async function retrieve(plan:NetworkPlan,question:string,h:Hooks){
  const {signal,phase,ui}=h
  const cap=Math.min(maxResearchSources,Math.max(2,h.limit??5))
  const checked=new Set<string>(),seen=new Set<string>(),copies=new Set<string>()
  const query=plan.kind==='search'?plan.query:question.replace(/https?:\/\/\S+/giu,'')
    .replace(/\b(?:explore|read|follow|relevant|links?|linked|subpages?|multiple|pages?|site|summari[sz]e|visit|open)\b|קרא|סכם|תמצת|קישורים|עמודים|נוספים|עקוב/giu,' ')
  const {fresh,explicit,year}=timeliness(question)
  const deep=plan.kind==='search'&&h.deep
  const variants=deep?(h.refinements??[]).filter(validQuery).slice(0,1):[]
  const topics=[...new Set([query,...variants])]
  const dated=!!deep&&fresh&&!explicit
  const pages:Page[]=[],hits:Hit[]=[]
  const hosts=()=>new Set(pages.map(p=>host(p.url)))
  let match=ranking(topics,question,hits)
  async function read(urls:string[],direct=false){
    if(!urls.length)return
    phase(ui('Reading pages','קריאת דפי אינטרנט'))
    urls.forEach(url=>checked.add(url))
    const results=await Promise.all(urls.map(url=>request(signal,()=>webRead(url,signal))))
    signal.throwIfAborted()
    for(const result of results){
      if(!result?.text?.trim()||!Number.isSafeInteger(result.retrievedAt)||result.retrievedAt<=0)continue
      const url=publicAddress(result.url)
      if(!url||seen.has(url))continue
      seen.add(url);checked.add(url)
      const title=(result.title||host(url)).replace(/[\p{C}\s]+/gu,' ').trim().slice(0,240)
      const text=result.text.trim().slice(0,120000)
      if(/^(?:just a moment|access denied|captcha|403 forbidden|page not found|404 not found|attention required|verify you are human|checking your browser)\b/iu.test(title))continue
      const page={...result,url,title,text}
      if(!direct&&!match.page(page).related)continue
      const signature=normalize(text).replace(/\s+/gu,' ').slice(0,1400)
      if(copies.has(signature))continue
      copies.add(signature)
      pages.push(page)
    }
  }
  if(plan.kind==='read'){
    await read(plan.urls,true)
    if(plan.investigate&&pages.length<5){
      const links=pages.flatMap(p=>p.links.filter(link=>{
        const addr=publicAddress(link.url)
        return addr&&host(addr)===host(p.url)
      }))
      await read(ranked(links,match,checked).slice(0,5-pages.length).map(h=>h.url))
    }
  }else{
    const asked=new Set<string>()
    async function search(phrases:string[]){
      const batch=phrases.filter(q=>validQuery(q)&&!asked.has(q))
      if(!batch.length)return
      batch.forEach(q=>asked.add(q))
      phase(ui('Searching the web','חיפוש ברשת'))
      const groups=await Promise.all(batch.map(q=>request(signal,()=>webSearch(q,signal))))
      signal.throwIfAborted()
      // Interleave languages before scoring so provider order cannot stop
      // all results from one locale from being inspected.
      for(let i=0;i<20;i++)for(const rows of groups)if(rows?.[i])hits.push(rows[i])
      match=ranking(topics,question,hits)
    }
    const current=(q:string)=>dated&&q.length<=235&&!q.includes(String(year))?q+' '+year:q
    await search(topics.map(current))
    const first=distinctHosts(ranked(hits,match,checked))
    const width=deep?Math.min(4,cap+1):Math.min(4,cap)
    await read(first.slice(0,width).map(r=>r.url))

    const coverage=()=>pages.filter(page=>!fresh||match.page(page).when>0)
    const weak=()=>pages.length<2||hosts().size<2||!!(deep&&fresh&&coverage().length<Math.min(2,cap))
    if(weak()||deep&&pages.filter(page=>match.page(page).when>=0).length<cap){
      const retry=plan.retry&&current(plan.retry)
      // Widen a date-filtered search only when timely results are scarce.
      // It may find undated official pages. Publication age still applies.
      const fallback=retry&&!asked.has(retry)?retry:dated?topics.at(-1):undefined
      if(fallback&&weak())await search([fallback])
      const next=distinctHosts(ranked(hits,match,checked),hosts())
      await read(next.slice(0,Math.max(0,Math.min(4,8-checked.size))).map(r=>r.url))
    }
    if(deep){
      // Follow relevant references, including papers and technical manuals,
      // up to two hops. Each URL is checked independently at both boundaries.
      let frontier=pages.slice()
      for(let depth=0;depth<2&&frontier.length&&checked.size<9&&(pages.length<cap||weak());depth++){
        const links=frontier.flatMap(page=>page.links).filter(link=>{
          const address=publicAddress(link.url)
          return address&&!new URL(address).search&&link.title.length>=10
        })
        const follow=distinctHosts(ranked(links,match,checked),hosts())
        const previous=pages.length
        await read(follow.slice(0,Math.min(2,9-checked.size)).map(r=>r.url))
        frontier=pages.slice(previous)
      }
    }
  }
  signal.throwIfAborted()
  let selected=pages
  if(plan.kind==='search'){
    // Re-rank only retrieved pages. Provider snippets and index dates can
    // never become evidence. Avoid stale pages for a latest-developments task.
    const inspected=pages.map(page=>({page,...match.page(page)}))
    const timely=inspected.filter(r=>r.when>0)
    const usable=fresh&&(deep||timely.length)?inspected.filter(r=>r.when>=0):inspected
    const sorted=usable.sort((a,b)=>b.score-a.score).map(r=>r.page)
    selected=distinctHosts(sorted).slice(0,cap)
  }
  const budget=Math.min(6800,Math.floor(8000/Math.max(1,selected.length)))
  return selected.map(page=>excerpt(page,topics.join(' '),budget,plan.kind==='read',fresh)).filter(page=>page.text.trim())
}
