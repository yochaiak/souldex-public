// Bibliographic years have their own precision. A journal imprint or
// self-citation supplies the year. Editorial dates can corroborate it or
// reveal a conflicting edition, never supply a missing publication year.
import type {DataCitation} from './dataTypes'

type Row={cite:DataCitation,ref:string}
type Calendar=(text:string)=>{year:string,month?:number,day?:number}|undefined
type Witness={year:string,ref:string,support:string[]}
type IssueMismatch={issueEvidence:string[]}
const resolver=/(?:^|\s)(?:doi:\s*(?:https?:\/\/(?:dx\.)?doi\.org\/)?|https?:\/\/(?:dx\.)?doi\.org\/)(10\.\d{4,9}\/[a-z0-9][-a-z0-9._;():/]*?)\.?$/iu
const journal=/^\p{L}[\p{L}\p{M} .'’&/–-]{1,130}$/u
const excluded=/^(?:references?|cited|original|related|correction|erratum|bibliography|supplement|retraction)\b/iu
const issue=/^(.{2,90}?) (?:[A-Za-z]+(?: - [A-Za-z]+)?) ([12]\d{3}) Vol\. (\d+) No\. (\d+) (?:www\.)?[\w.-]+\.[a-z]{2,} (\d+)$/iu
const offset=(row:Row)=>Number(row.cite.location.split(' · +')[1]??0)
const lines=(row:Row)=>row.cite.text.split('\n').map(s=>s.trim().replace(/\s+/gu,' '))
const key=(s:string)=>resolver.exec(s)?.[1].toLowerCase()
const ref=(year:string,row:Row,...also:Row[]):Witness=>({year,ref:row.ref,support:also.map(v=>v.ref)})

function accepted(text:string,calendar:Calendar){
  const parts=text.trim().replace(/^article history\s+/iu,'').split(/\s*[|;]\s*|(?<=\d)\.?\s+(?=(?:revised|accepted)\b)/iu)
  if(!/^accepted[: ]/iu.test(parts.at(-1)!))return
  let year,prior=0
  for(const field of parts){
    const date=calendar(/^(?:received(?: in revised form)?|revised|accepted):?\s+(.+)$/iu.exec(field)?.[1]??'')
    if(!date?.month||!date.day)return
    const time=Date.UTC(Number(date.year),date.month-1,date.day)
    if(time<prior)return
    prior=time
    year=date.year
  }
  return year
}

// Recheck the complete cited title, including any subtitle, the authors
// preceding it and the journal information following it. Never accept a
// citation drawn from a reference list.
function citationYear(row:Row,title:string,canonical:(s:string)=>string,front:Row[]){
  const text=lines(row).join(' ')
  const label=/^(?:how to cite this(?: article)?|cite this article(?: as)?): /iu.exec(text)
  const doi=resolver.exec(text)
  if(!label||!doi||!/^page 1(?: |$)/u.test(row.cite.location)&&!front.some(f=>
    key(lines(f).at(-1)!)===doi[1].toLowerCase()))return
  const body=text.slice(label[0].length,doi.index).trim()
  if(!/^\p{L}/u.test(body)||/[\[\]]/u.test(body))return
  const authorDate=/^[\p{L}\p{M},. '’&–-]{2,220}?(?:\(([12]\d{3})\)\.?|\. ([12]\d{3})) (.+)$/u.exec(body)
  if(authorDate){
    for(const split of authorDate[3].matchAll(/[.?!,] /gu)){
      if(title!==canonical(authorDate[3].slice(0,split.index)))continue
      const tail=authorDate[3].slice(split.index+2)
      if(/^\p{L}[\p{L}\p{M} .,&'’–-]{1,130}(?: \d{1,5}:\s*\d{1,12}(?:, \d+[-–]\d+)?)?[.,]?$/u.test(tail))
        return authorDate[1]??authorDate[2]
    }
    return
  }
  // A print citation with page numbers also needs the corresponding
  // issue masthead on page one, including the first printed page.
  const imprint=/^(.+)[.?!] ([\p{L}\p{M} .’'-]{2,90})\. ([12]\d{3});(\d+)\((\d+)\):(\d+)[-–](\d+)\.$/u.exec(body)
  if(!imprint||Number(imprint[7])<Number(imprint[6]))return
  const work=imprint[1]
  const split=work.indexOf('. ')
  if(split<2||title!==canonical(work.slice(split+2)))return
  const masthead=front.find(f=>{
    if(f.cite.bibliography!=='issue'||offset(f)!==0)return false
    const m=issue.exec(lines(f)[0])
    return !!m&&canonical(m[1])===canonical(imprint[2])&&m.slice(2).every((v,i)=>v===imprint[i+3])
  })
  if(masthead)return imprint[3]
}

// Check the actual title-page excerpt too. A running head may abbreviate
// an article, or refer to a different work. It cannot select a title.
export function linkedCover(rows:Row[],title:string,canonical:(s:string)=>string,doi:string,
                             match:(first:string,byline:string)=>boolean){
  let bound=false
  for(const {cite:c} of rows){
    if(c.bibliography||c.editorial||c.headingMatch||!/^page [12](?: |$)/u.test(c.location))continue
    for(const id of c.text.matchAll(/\b10\.\d{4,9}\/[-a-z0-9._;():/]+/giu))
      if(id[0].toLowerCase().replace(/\.$/u,'')!==doi)return false
    if(/^(?:accepted|submitted|received|posted|preprint|withdrawn|retracted|correction)\b/imu.test(c.text))return false
    if(c.location!=='page 1'||c.section!==1||c.passage!==1)continue
    const lines=c.text.split('\n')
    for(const [i,s] of lines.entries()){
      if(!title.startsWith(canonical(s)))continue
      for(let j=i;j<lines.length-1;j++){
        const candidate=canonical(lines.slice(i,j+1).join(' '))
        if(!title.startsWith(candidate))break
        if(candidate===title&&match(s,lines[j+1].split(',')[0].replace(/\d+/gu,' ')))bound=true
      }
    }
  }
  return bound
}

// An abbreviated journal name can combine initials into a single token.
// Match every significant word, in order, without a journal-name list.
function abbreviated(short:string,full:string){
  const words=full.replace(/®$/u,'').split(/[ .&]+/u).filter(w=>w&&!/^(?:of|the|and)$/iu.test(w))
  const tokens=short.split(/[ .]+/u).filter(Boolean)
  for(const token of tokens){
    if(!words.length)return false
    if(words[0].toLowerCase().startsWith(token.toLowerCase())){words.shift();continue}
    let rest=token
    while(rest&&words.length){
      const next=words.shift()!
      const head=/^[A-Z]+$/u.test(next)?next:next[0]
      if(!rest.startsWith(head))return false
      rest=rest.slice(head.length)
    }
    if(rest)return false
  }
  return !words.length
}

function journalInitials(s:string){
  return s.toLowerCase().split(/[ .]+/u).filter(w=>w&&w!=='of'&&w!=='the'&&w!=='and').map(w=>w[0]).join('')
}

function linkedYear(rows:Row[],markers:Row[],title:string,canonical:(s:string)=>string,calendar:Calendar){
  if(markers.length!==3||markers.some(({cite:c})=>c.headingMatch||c.id!==rows[0].cite.id))return
  const front=markers.find(r=>r.cite.bibliography==='issue'&&r.cite.section===1&&/^page 1 · \+\d+$/u.test(r.cite.location))
  if(!front?.cite.passage)return
  const cover=lines(front)
  if(cover.length===2){
    // The journal code and e-locator must identify the same article as
    // the DOI beside the complete submission history. Do not date a
    // paper from its identifier, its acceptance or a later print issue.
    const history=markers.find(r=>r.cite.bibliography==='history')
    const id=markers.find(r=>r.cite.bibliography==='identifier')
    if(!history?.cite.passage||!id?.cite.passage)return
    const page=history.cite.section
    if(!page||page<=2||history.cite.location!=='page '+page||id.cite.section!==page||
      id.cite.location!=='page '+page+' · +'+offset(id)||offset(id)<=history.cite.text.length||
      history.cite.passage<=front.cite.passage||id.cite.passage<history.cite.passage)return
    const link=/^([\p{L}\p{M} .&’-]+) https?:\/\/doi\.org\/(10\.\d{4,9}\/([a-z]+)\.(\d{4,14})) 1 of ([1-9]\d{0,4})$/iu.exec(cover[0])
    const volume=/^(.+?) ([12]\d{3}) Vol\. [1-9]\d* No\. [1-9]\d* e(\d+)$/u.exec(cover[1])
    const footer=lines(id)
    const folio=/^([\p{L}\p{M}’'-]+) et al\. (.+?) ([1-9]\d*) of ([1-9]\d*)$/u.exec(footer[0])
    if(!link||!volume||!folio||excluded.test(link[1])||excluded.test(volume[1])||
      !journal.test(volume[1])||!journal.test(folio[2])||journalInitials(volume[1])!==link[3].toLowerCase()||
      !abbreviated(volume[1],folio[2])||volume[3]!==link[4]||footer.length!==2||
      Number(folio[3])!==page||folio[4]!==link[5]||page>Number(link[5])||key(footer[1])!==link[2].toLowerCase()||
      !linkedCover(rows,title,canonical,link[2].toLowerCase(),(_,byline)=>canonical(byline).endsWith(canonical(folio[1]))))return
    const record=lines(history)
    if(record.pop()!=='References'||!/^Submitted: /u.test(record[0])||!/^Accepted: /u.test(record.at(-1)??'')||
      !(record.length===2||record.length===3&&/^Revised: /u.test(record[1])))return
    const year=accepted(record.join('; ').replace(/^Submitted:/u,'Received:'),calendar)
    if(year===volume[2])return ref(year,front,history,id)
    if(year&&year<volume[2])return {issueEvidence:[front.ref,history.ref,id.ref]}
    return
  }

  // Facing pages put the same dated issue on both sides of a sheet.
  // Require the matching article imprint and electronic locator, both
  // folios and the running title. The month is not a publication day.
  const imprint=markers.find(r=>r.cite.bibliography==='imprint'&&r.cite.section===1&&/^page 1 · \+\d+$/u.test(r.cite.location))
  const verso=markers.find(r=>r.cite.bibliography==='issue'&&r.cite.section===2&&/^page 2 · \+\d+$/u.test(r.cite.location))
  if(!imprint?.cite.passage||!verso?.cite.passage||offset(imprint)+Array.from(imprint.cite.text).length>=offset(front)||
    imprint.cite.passage>front.cite.passage||front.cite.passage>=verso.cite.passage)return
  const back=lines(verso),article=lines(imprint)
  if(cover.length!==5||back.length!==6||article.length!==3||!journal.test(cover[0].replace(/®$/u,''))||
    !/^-{3,}$/u.test(cover[1])||cover[1]!==cover[3]||!/^© [\p{L}\p{M} .&’-]+ 1$/u.test(cover[4])||
    back[0]!=='2 '+cover[0]||back[4]+' 1'!==cover[4]||back.slice(1,4).join()!==cover.slice(1,4).join())return
  const issue=/^([a-z]+) ([12]\d{3}), Vol ([1-9]\d*), No [1-9]\d*$/iu.exec(cover[2])
  const field=/^([A-Z]{3,12}) ([\p{L} .&’-]+) ([12]\d{3});(\d+): e(\d{2})\.(\d{4,12})$/u.exec(article[0])
  const declaration=/^Copyright ([12]\d{3}) (?:the )?authors?\. Published by(?: [\p{L}\p{M} .&’-]+)?$/iu.exec(article[2])
  const doi=key(article[1])
  if(!issue||!field||!doi||excluded.test(article[0])||excluded.test(cover[0])||
    field[3]!==issue[2]||field[3]!==declaration?.[1]||field[4]!==issue[3]||!calendar(issue[1]+' '+issue[2])?.month||
    !abbreviated(field[1]+' '+field[2],cover[0])||!/^doi:\s+10\.\d{4,9}\/[a-z]+(?:-[a-z]+)*-\d{2}-\d+$/iu.test(article[1])||
    !doi.split('/')[1].startsWith(field[1].toLowerCase())||
    !doi.endsWith('-'+field[5]+'-'+field[6])||canonical(back[5]).trim().split(' ').length<5||
    !linkedCover(rows,title,canonical,doi,first=>canonical(first)===canonical(back[5])))return
  return ref(field[3],imprint,front,verso)
}

export function bibliographicYear(rows:Row[],title:string,canonical:(s:string)=>string,calendar:Calendar,ownIdentifiers=new Set<string>()):Witness|IssueMismatch|undefined{
  const markers=rows.filter(r=>r.cite.bibliography)
  if(!markers.length||markers.length>10||rows.some(r=>r.cite.ocr||r.cite.stamp||r.cite.editorial))return
  if(ownIdentifiers.size&&markers.some(r=>lines(r).some(s=>{
    const doi=key(s)
    return doi&&(ownIdentifiers.size!==1||!ownIdentifiers.has(doi))
  })))return
  if(markers.some(r=>r.cite.bibliography==='issue'&&r.cite.text.includes('\n')))
    return linkedYear(rows,markers,title,canonical,calendar)
  const front=markers.filter(r=>/^page 1(?: |$)/u.test(r.cite.location))
  const second=markers.filter(r=>/^page 2(?: |$)/u.test(r.cite.location))
  const histories=front.filter(r=>r.cite.bibliography==='history'&&/\baccepted:?\s+\S+/iu.test(r.cite.text)&&/\d/u.test(r.cite.text))
  const history=histories.length===1?histories[0]:undefined
  const acceptedYear=history&&accepted(lines(history)[0],calendar)
  const ids=front.filter(r=>r.cite.bibliography==='identifier'&&/^(?:doi:|https?:\/\/(?:dx\.)?doi\.org\/)/iu.test(lines(r)[0])&&key(lines(r)[0]))
  const identifiers=new Set(ids.map(r=>key(lines(r)[0])))
  if(identifiers.size>1||histories.length>1||history&&!acceptedYear)return
  const claims:Witness[]=[]
  let mismatch:IssueMismatch|undefined
  for(const row of markers){
    const {bibliography:kind}=row.cite
    const [first,next,last]=lines(row)
    if(kind==='citation'){
      const year=citationYear(row,title,canonical,front)
      const doi=key(lines(row).join(' '))
      if(!year||!doi||identifiers.size&&!identifiers.has(doi))return
      const witnesses=front.filter(r=>(r.cite.bibliography==='identifier'||r.cite.bibliography==='imprint')&&
        key(lines(r).at(-1)!)===doi)
      if(!witnesses.length)return
      for(const issue of front)if(issue.cite.bibliography==='issue')witnesses.push(issue)
      claims.push(ref(year,row,...witnesses))
      continue
    }
    if(kind==='imprint'&&second.includes(row)&&!offset(row)&&next==='2'&&canonical(first)===title){
      const serial=/^([\p{L}\p{M} .&’'-]+) ([12]\d{3});\d+:e(\d{4,14})$/u.exec(last)
      const linked=serial&&front.filter(f=>f.cite.bibliography==='identifier'&&
        /^(?:[A-Z]+ )+(?:https?:\/\/doi\.org\/)/u.test(lines(f)[0])&&key(lines(f)[0])?.endsWith('/'+serial[3]))
      if(serial&&linked?.length===1)claims.push(ref(serial[2],row,linked[0]))
    }
    if(!front.includes(row))continue
    if(kind==='issue'){
      const masthead=/^vol\. (?:[IVXLCDM]+|\d+)\. ([A-Za-z]+), ([12]\d{3})\. no\. [1-9]\d*\.$/iu.exec(first)
      if(masthead&&offset(row)<200&&calendar(masthead[1]+' '+masthead[2])?.month&&rows.some(r=>
        !r.cite.bibliography&&/^page 1(?: |$)/u.test(r.cite.location)&&r.cite.text.includes(first)&&
        canonical(r.cite.text.split(first)[1]).includes(title)))claims.push(ref(masthead[2],row))
      continue
    }
    if(kind!=='imprint')continue
    const doi=key(last??next??first)
    if(doi&&identifiers.size&&!identifiers.has(doi))return
    // The publication is explicitly identified as this article's own
    // reference. The DOI must follow the volume and electronic locator.
    const own=/^reference information: ([\p{L}\p{M} .&'’-]+) ([12]\d{3});\d+(?:\(\d+\))?:e\d+\. https?:\/\/doi\.org\//iu.exec(first)
    if(own&&doi)claims.push(ref(own[2],row))
    if(excluded.test(first))continue
    // A first-page running journal header repeated with the next page
    // number is independently identifiable without a publication day.
    const running=/^(\d+) (.+?) ([12]\d{3});\s*\d+\(\d+\):\d+[-–]\d+$/u.exec(first)
    if(running&&doi&&offset(row)===0&&journal.test(running[2])){
      const repeated=second.find(s=>lines(s)[0]===first.slice(running[1].length+1)+' '+(Number(running[1])+1))
      if(repeated)claims.push(ref(running[3],row,repeated))
    }
    const paged=/^(.+?) (\d+):(\d+)[-–]\d+, ([12]\d{3})$/u.exec(first)
    if(paged&&journal.test(paged[1])&&ids.length&&offset(row)<100){
      const issueRow=front.find(r=>r.cite.bibliography==='issue'&&
        new RegExp('^Volume '+paged[2]+', Number \\d+, [a-z]+ '+paged[4]+' '+paged[3]+'$','iu').test(lines(r)[0]))
      if(issueRow)claims.push(ref(paged[4],row,ids[0],issueRow))
    }
    if(!history||!acceptedYear)continue
    // A first-line volume and electronic locator can bind a bibliographic
    // year when the same locator ends the DOI immediately above the title.
    // Recheck offsets against the visible PDF text, including the complete
    // editorial history. An issue later than acceptance remains unresolved.
    const cover=/^(.+?) [1-9]\d{0,4} \(([12]\d{3})\) e(\d{4,14})$/u.exec(first)
    if(cover&&!next&&journal.test(cover[1])&&!offset(row)&&row.cite.section===1&&row.cite.passage===1&&
      front.filter(f=>f.cite.bibliography==='imprint').length===1&&ids.length===1&&
      /^received[: ]/iu.test(history.cite.text)&&offset(ids[0])>=first.length+1&&
      key(lines(ids[0])[0])?.endsWith('.'+cover[3])&&offset(ids[0])<=300){
      const id=ids[0]
      const verified=rows.some(w=>{
        if(w.cite.bibliography||w.cite.headingMatch||!/^page 1(?: |$)/u.test(w.cite.location)||
          [row,id,history].some(r=>r.cite.section!==w.cite.section||r.cite.passage!==w.cite.passage))return false
        const from=offset(id)-offset(w),to=offset(history)-offset(w)
        if(from<0||to<=from||from>0&&Array.from(w.cite.text)[from-1]!=='\n')return false
        const text=Array.from(w.cite.text)
        const block=text.slice(from,to).join('').split('\n')
        return block.shift()===id.cite.text&&text.slice(to).join('').startsWith(history.cite.text+'\n')&&
          block.some((_,i)=>canonical(block.slice(0,i+1).join(' '))===title)
      })
      if(verified){
        if(cover[2]===acceptedYear)claims.push(ref(cover[2],row,id,history))
        else if(cover[2]>acceptedYear)mismatch={issueEvidence:[row.ref,id.ref,history.ref]}
        else return
      }
    }
    // This issue may postdate first publication. Without an explicit
    // self-citation only use it when the native acceptance year agrees.
    const serial=/^(.+?) ([12]\d{3});\s*\d+(?:\(\d+\))?:(?:e\d+|\d+[-–‐]\d+)\.?(?: (?:[\w.-]+\/[\w./-]+ )?(?:\| )?\d+(?: of \d+)?)?$/iu.exec(first)
    const article=/^(.+?), ([12]\d{3}), \d+, \d+[-–]\d+$/u.exec(first)
    const electronic=/^(.+?) \(([12]\d{3})\) \d+: e\d+, https?:\/\/doi\.org\//iu.exec(first)
    const volume=next&&last&&/^([12]\d{3}), vol\. \d+, (?:no\. \d+, )?\d{4,12}(?: \(\d+ pages\))?$/iu.exec(next)
    const field=serial??article??electronic
    const year=field&&journal.test(field[1])?field[2]:volume&&journal.test(first)?volume[1]:undefined
    if(year&&(doi||serial&&ids.length)){
      if(year===acceptedYear)claims.push(ref(year,row,history,...(!doi?[ids[0]]:[])))
      else if(year>acceptedYear)mismatch={issueEvidence:[row.ref,history.ref]}
      else return
    }
  }
  const best=claims[0]
  if(!best)return mismatch
  if(best&&claims.every(c=>c.year===best.year)&&(!acceptedYear||acceptedYear<=best.year))return best
}
