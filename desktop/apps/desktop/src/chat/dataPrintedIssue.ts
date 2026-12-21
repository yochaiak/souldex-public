// A scanned running head supports the year of the printed issue only.
// Check both resolutions again, including page geometry and pagination.
import type {DataCitation} from './dataTypes'

type Header=NonNullable<DataCitation['issueHeader']>
function digits(readings:Header['year']){
  if(!Array.isArray(readings)||readings.length!==2)return
  for(const r of readings){
    if(!r||typeof r.text!=='string'||!(/^[1-9]\d{0,4}$/u.test(r.text))||
      !Number.isFinite(r.confidence)||r.confidence<95||r.confidence>100||
      ![216,288,360].includes(r.dpi)||!Array.isArray(r.box)||r.box.length!==4||
      !r.box.every(n=>Number.isFinite(n)&&n>0&&n<=1200))return
    const [x,y,right,top]=r.box
    if(x>=right||right>680||top-y<4||top-y>26||right-x>100)return
  }
  const [a,b]=readings
  if(a.text===b.text&&a.dpi<b.dpi&&a.box.every((value,i)=>Math.abs(value-b.box[i])<=5))return a.text
}

export function printedYear(c:DataCitation){
  const h=c.issueHeader,page=c.section
  if(!h||c.stamp||c.bibliography||c.editorial||c.ocr||c.headingMatch||
    page!==1&&page!==2||c.location!=='page '+page||!Number.isSafeInteger(c.passage)||c.passage!<page||
    ![1,2,3].includes(h.peer)||Math.abs(h.peer-page)!==1)return
  const year=digits(h.year),folio=digits(h.folio),next=digits(h.adjacent)
  if(!year||!folio||!next||!/^[12]\d{3}$/u.test(year)||Number(folio)%2!==1||
    Number(next)-Number(folio)!==h.peer-page||c.text!==year+' … '+folio)return
  if(h.year.every((r,i)=>r.dpi===h.folio[i].dpi&&r.box[2]<h.folio[i].box[0]&&
    Math.abs(r.box[1]-h.folio[i].box[1])<=15))return year
}

// Use neither embedded title field on its own. Both must agree exactly
// and the original page must show the whole title. Reject changed numbers.
export function embeddedTitle(c:DataCitation){
  const fields=c.pdfTitle
  return c.headingMatch==='metadata'&&fields&&typeof fields.info==='string'&&
    fields.info===fields.xmp&&Array.from(fields.info).length<=512&&!/\p{C}/u.test(fields.info)&&
    c.section===1&&c.passage===1&&/^page 1(?: · \+\d{1,3})?$/u.test(c.location)&&
    (!c.location.includes('+')||Number(c.location.split('+')[1])<200&&c.text.startsWith('\n'))&&
    !c.stamp&&!c.ocr&&!c.editorial&&!c.bibliography&&!c.issueHeader&&fields.info
}

export function printedHeading(c:DataCitation,target:string[],words:(s:string)=>string[]){
  const info=embeddedTitle(c)
  if(!info||words(info).join(' ')!==target.join(' '))return false
  const text=c.text.trimStart()
  const inline=/[.!?][ \t]*[—–][ \t]*\p{L}{1,40}$/u.exec(text)
  if(inline)return !text.includes('\n')&&words(text.slice(0,inline.index)).join(' ')===target.join(' ')
  const actual=words(text)
  if(actual.length===target.length+1)return /^[a-zA-Z]{2}[^\p{L}\p{N}_\s](?=[A-Z])/u.test(text)&&
    /^\p{L}{5,}$/u.test(target[0])&&actual.slice(1).join(' ')===target.join(' ').slice(1)
  if(actual.length!==target.length)return false
  const changed=target.flatMap((t,i)=>t===actual[i]?[]:[i])
  if(changed.length!==1)return false
  const word=target[changed[0]],seen=actual[changed[0]]
  if(!/^\p{L}{4,}$/u.test(word)||!/^\p{L}+$/u.test(seen))return false
  for(let i=0;i<word.length&&i<seen.length;i++){
    if(word[i]===seen[i])continue
    const suffix=word.slice(i+1)
    return /\p{Script=Greek}/u.test(word[i])&&/[a-z]/u.test(seen[i])&&seen.slice(i+1)===suffix||
      seen[i]===seen[i+1]&&seen.slice(i+2)===suffix
  }
  return false
}
