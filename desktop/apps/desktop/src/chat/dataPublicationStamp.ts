// A native-text editorial history anchors a small, separately identified
// raster field. Two scales use the same OCR engine, so agreement alone
// cannot certify a date. Require the article's independent imprint year.
import type {DataCitation} from './dataTypes'
import {embeddedTitle,printedYear} from './dataPrintedIssue'

const months='january february march april may june july august september october november december'.split(' ')
const day=String.raw`[0-9]{1,2}\s+[a-z]{3,9}\s+[12][0-9]{3}`
const separator=String.raw`(?:\s*[;/]\s*|\s+)`
const history=new RegExp('^Received:\\s*('+day+')'+separator+'(?:Revised:\\s*('+day+')'+separator+
  ')?Accepted:\\s*('+day+')$','iu')
const release=new RegExp('^Published online:\\s*('+day+')$','iu')
const footerHistory=new RegExp('^(?:Received: ('+day+') / )?Accepted: ('+day+')\\n© The Author(?:\\(s\\)|s)? ([12][0-9]{3})\\nAbstract$','iu')

function calendar(text:string){
  const [d,m,y]=text.split(/\s+/u),month=months.indexOf(m.toLowerCase())+1
  if(!month||!Number(d))return
  const date=new Date(Date.UTC(Number(y),month-1,Number(d)))
  if(date.getUTCMonth()!==month-1)return
  return {year:y,month,day:Number(d),at:date.getTime()}
}

function stampDate({stamp:s,location,text,ocr,headingMatch,section,passage}:DataCitation){
  if(!s||ocr||headingMatch||!/^page [1-9]\d*$/u.test(location)||!section||!passage||
    !Array.isArray(s.box)||s.box.length!==4||!s.box.every(n=>Number.isFinite(n)&&n>=0&&n<=4000)||
    typeof s.label!=='string'||s.label.length>72||!Array.isArray(s.readings)||s.readings.length!==2||
    !s.readings.every((r,i)=>r?.text===s.label&&Number.isFinite(r.confidence)&&r.confidence>=93&&
      r.confidence<=100&&r.dpi===(i?360:216))||!text.endsWith('\n'+s.label)||text.length>313)return
  const [l,b,r,t]=s.box
  if(t-b<4||t-b>40||r-l<5*(t-b)||r-l>440)return
  const anchor=text.slice(0,-s.label.length-1)
  const label=release.exec(s.label)
  if(!label)return
  if(s.footer!==undefined){
    const block=footerHistory.exec(anchor)
    if(!block||s.footer!==true||location!=='page 1'||passage!==1||section!==1)return
    const accepted=calendar(block[2]),posted=calendar(label[1]),received=calendar(block[1]??block[2])
    if(received&&accepted&&posted&&received.at<=accepted.at&&accepted.at<=posted.at&&
      posted.year===block[3]&&accepted.year===posted.year)return posted
    return
  }
  const block=history.exec(anchor)
  if(!block)return
  const received=calendar(block[1]),revised=calendar(block[2]||block[1])
  const accepted=calendar(block[3]),published=calendar(label[1])
  if(!received||!revised||!accepted||!published||received.at>revised.at||
    revised.at>accepted.at||accepted.at>published.at)return
  return published
}

export function verifySupplementalEvidence(citations:DataCitation[],publication:boolean){
  const stamps=new Set<string>(),headings=new Set<string>()
  for(const c of citations){
    if(c.issueHeader!==undefined){
      if(!publication||stamps.has(c.id)||stamps.size>=2||!printedYear(c))throw Error('data_verification')
      stamps.add(c.id)
    }
    if((c.pdfTitle!==undefined||c.headingMatch==='metadata')&&!embeddedTitle(c))throw Error('data_verification')
    if(c.bibliography!==undefined&&(!publication||c.ocr||c.stamp||c.editorial||c.headingMatch||
      !['issue','history','imprint','identifier','citation'].includes(c.bibliography)||
      !/^page [1-9]\d*(?: · \+\d+)?$/u.test(c.location)||!c.text||Array.from(c.text).length>600))
      throw Error('data_verification')
    if(c.incompleteMetadata!==undefined&&(!publication||c.incompleteMetadata!==true))throw Error('data_verification')
    if(c.editorial!==undefined&&(!publication||c.ocr||c.headingMatch||c.stamp||
      !['history','citation','original'].includes(c.editorial)))throw Error('data_verification')
    if(c.stamp!==undefined){
      if(!publication||stamps.has(c.id)||stamps.size>=2||!stampDate(c))throw Error('data_verification')
      stamps.add(c.id)
    }
    if(c.headingMatch!==undefined){
      if(!publication||headings.has(c.id)||headings.size>=2||c.ocr||
        !/^page [12](?: · \+\d+)?$/u.test(c.location)||
        c.headingMatch!=='spacing'&&c.headingMatch!=='decoder'&&c.headingMatch!=='metadata')throw Error('data_verification')
      headings.add(c.id)
    }
  }
}

export function publicationStamp(rows:{cite:DataCitation,ref:string}[],year:string){
  const witnesses=rows.filter(row=>row.cite.stamp&&!row.cite.stamp.footer)
  if(witnesses.length!==1)return
  const {cite,ref}=witnesses[0],date=stampDate(cite)
  if(date?.year===year)return {year,month:date.month,day:date.day,ref}
}

// A publisher may place the image in a first-page footer instead of
// next to the history. Require one continuous typeset witness carrying
// the DOI, complete heading and the very same editorial block in order.
export function footerPublication(rows:{cite:DataCitation,ref:string}[],title:string,canonical:(s:string)=>string){
  const witnesses=rows.filter(row=>row.cite.stamp)
  if(witnesses.length!==1||!witnesses[0].cite.stamp?.footer)return
  const {cite,ref}=witnesses[0],date=stampDate(cite)
  if(!date)return
  const anchor=cite.text.slice(0,cite.text.lastIndexOf('\n'))
  for(const row of rows){
    const r=row.cite
    if(r.stamp||r.ocr||r.headingMatch||r.bibliography||!/^page 1(?: · \+\d+)?$/u.test(r.location))continue
    const at=r.text.indexOf(anchor)
    if(at<1)continue
    const prefix=r.text.slice(0,at)
    const doi=/^https?:\/\/doi\.org\/10\.\d{4,9}\/\S+$/mu.exec(prefix)
    if(doi&&canonical(prefix.slice(doi.index+doi[0].length)).includes(title))
      return {year:date.year,month:date.month,day:date.day,ref,support:[row.ref]}
  }
}
