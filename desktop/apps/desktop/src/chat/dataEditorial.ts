// Supplemental, exact editorial blocks from the back of a publication.
// A title-page witness is still required by the caller. Compare the two
// independent printed dates before resolving an abbreviated numeric year.
import {linkedCover} from './dataBibliography'
import type {DataCitation} from './dataTypes'

type Row={cite:DataCitation,ref:string}
const months='january february march april may june july august september october november december'.split(' ')
const textDay=String.raw`([A-Za-z]{3,9} [0-9]{1,2}, [12][0-9]{3})`
const history=new RegExp('^Received: '+textDay+'\\n(?:Revised: '+textDay+'\\n)?(?:Accepted: '+textDay+
  '\\n)?Published(?: online)?: '+textDay+'$','iu')
const citation=/^; accepted (\d\d)\.(\d\d)\.(\d\d); published (\d\d)\.(\d\d)\.(\d\d)\nPlease cite as:\n[^\n]+\n(.+)\n[^\n]+ ([12]\d{3});\d+:[a-z]?\d+\nURL: https?:\/\/([\w.-]+)\/\S+\ndoi: (10\.\d{4,9}\/[-._;()/:a-z0-9]+)$/isu
const original=/^Originally\s+published\s+in\s+[^()]+\s+\(https?:\/\/([\w.-]+)\/?\),\s+(\d\d)\.(\d\d)\.([12]\d{3})\.$/iu

function epoch(year:string,month:number,day:number){
  const time=Date.UTC(Number(year),month-1,day)
  return month>0&&month<=12&&day>0&&new Date(time).getUTCMonth()===month-1?time:NaN
}

// A running footer can independently corroborate a late publication
// label. Require the first and final folios of the same article, with
// matching journal, electronic locator, date and first author.
const dayFirst=String.raw`([0-9]{1,2} [A-Za-z]{3,9} [12][0-9]{3})`
const terminal=new RegExp('^Submitted '+dayFirst+'\\n(?:Revised '+dayFirst+'\\n)?Accepted '+dayFirst+
  '\\nPublished '+dayFirst+'\\n10\\.\\d{4,9}/([a-z0-9-]+)\\.([a-z0-9]{4,24})\\n([^\\n]+)$','iu')
const running=new RegExp('^([\\p{L}\\p{M}’\'-]+) et al\\., ([\\p{L} .&-]{2,96}) [1-9]\\d{0,4}, e([a-z0-9]{4,24}) '+
  '\\(([12]\\d{3})\\) '+dayFirst+' ([1-9]\\d{0,4}) of ([1-9]\\d{0,4})$','iu')

function terminalPublication(rows:Row[],proof:Row,title:string,canonical:(s:string)=>string){
  const history=terminal.exec(proof.cite.text)
  if(!history)return
  const final=running.exec(history[7])
  const page=proof.cite.location.split(' ')[1]
  if(!final||final[6]!==page||final[7]!==page||final[3]!==history[6]||final[5]!==history[4]||
    final[4]!==history[4].slice(-4)||canonical(final[2]).replaceAll(' ','')!==history[5].toLowerCase())return
  const front=rows.filter(r=>r.cite.bibliography)
  if(front.length!==1)return
  const [first]=front
  if(first.cite.bibliography!=='imprint'||!/^page 1(?: · \+\d+)?$/u.test(first.cite.location)||
    first.cite.section!==1||first.cite.id!==proof.cite.id||
    first.cite.text!==history[7].replace(/ \d+ of \d+$/u,' 1 of '+page))return
  const doi=proof.cite.text.split('\n').at(-2)!.toLowerCase()
  if(!proof.cite.passage||!first.cite.passage||first.cite.headingMatch||
    proof.cite.section!==Number(page)||proof.cite.passage<=first.cite.passage||first.cite.ocr||first.cite.stamp||
    !linkedCover(rows,title,canonical,doi,(_,byline)=>canonical(byline).endsWith(canonical(final[1]))))return
  let last=-Infinity,result
  for(const raw of history.slice(1,5)){
    if(!raw)continue
    const [d,m,year]=raw.split(' ')
    const month=months.indexOf(m.toLowerCase())+1,day=Number(d)
    const time=epoch(year,month,day)
    if(!(time>=last))return
    last=time
    result={year,month,day,ref:proof.ref,support:[first.ref]}
  }
  return result
}

export function editorialDate(rows:Row[],title:string,canonical:(s:string)=>string):
  {year:string,month:number,day:number,ref:string,support?:string[]}|undefined{
  const late=rows.filter(row=>row.cite.editorial)
  if(!late.length||late.some(({cite})=>cite.ocr||cite.stamp||cite.headingMatch||
    !/^page (?:[3-9]|\d{2,})(?: · \+\d+)?$/u.test(cite.location)||Array.from(cite.text).length>600))return
  const [{cite,ref},other]=late
  if(late.length===1&&cite.editorial==='history'){
    const fields=history.exec(cite.text)
    if(!fields)return terminalPublication(rows,late[0],title,canonical)
    let last=-Infinity,result
    for(const field of fields.slice(1)){
      if(!field)continue
      const [m,d,year]=field.replace(',','').split(' ')
      const month=months.indexOf(m.toLowerCase())+1,day=Number(d)
      const time=epoch(year,month,day)
      if(!(time>=last))return
      last=time
      result={year,month,day,ref}
    }
    return result
  }
  if(late.length!==2||cite.editorial!=='citation'||other.cite.editorial!=='original'||other.cite.id!==cite.id)return
  const delta=Number(other.cite.location.split(' ')[1])-Number(cite.location.split(' ')[1])
  const offset=(c:DataCitation)=>Number(c.location.split(' · +')[1]??0)
  if(delta<0||delta>1||!delta&&offset(cite)+Array.from(cite.text).length>offset(other.cite))return
  const a=citation.exec(cite.text),b=original.exec(other.cite.text)
  if(!a||!b||a[9]!==b[1]||a[4]!==b[2]||a[5]!==b[3]||a[6]!==b[4].slice(-2)||
    a[8]!==b[4]||canonical(a[7])!==title)return
  // A different visible identifier on the front page can signal a
  // correction or related work. A cropped link cannot settle the matter.
  const doi=/^(?:doi:?\s+|https?:\/\/(?:dx\.)?doi\.org\/)(10\.\d{4,9}\/[-._;()/:a-z0-9]+)\s*$/gimu
  for(const {cite:c} of rows){
    if(!/^page [12](?: |$)/u.test(c.location))continue
    for(const match of c.text.matchAll(doi))if(match[1].toLowerCase()!==a[10].toLowerCase())return
  }
  const year=b[4],month=Number(b[3]),day=Number(b[2])
  const accepted=epoch(year.slice(0,2)+a[3],Number(a[2]),Number(a[1]))
  if(accepted<=epoch(year,month,day))return {year,month,day,ref,support:[other.ref]}
}
