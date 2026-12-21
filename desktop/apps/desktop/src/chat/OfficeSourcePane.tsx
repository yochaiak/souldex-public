import {useMemo,useState} from 'react'
import type {Locale,Writing} from './kinds'
import {noOfficeSourceText,officeSourceNote,sourceSectionLabel,sourceWorksheet,type OfficeSource} from './officeSourcePreview'

type Props={doc:Writing,locale:Locale,source?:OfficeSource,failed:boolean}
const rowsPerPage=200

function CellList({section,locale}:{section:string,locale:Locale}){
  const [page,setPage]=useState(0)
  const sheet=useMemo(()=>sourceWorksheet(section),[section])
  const he=locale==='he'
  if(!sheet)return <pre dir="auto">{section}</pre>
  const end=Math.min((page+1)*rowsPerPage,sheet.cells.length)
  return <>
    <table className="sdOfficeSourceCells">
      <thead><tr><th scope="col">{he?'תא':'Cell'}</th><th scope="col">{he?'ערך שחולץ':'Extracted value'}</th></tr></thead>
      <tbody>{sheet.cells.slice(page*rowsPerPage,end).map(cell=>
        <tr key={cell.address} data-address={cell.address} data-calculated={cell.calculated}>
          <th scope="row" dir="ltr">{cell.address}{cell.calculated?'*':''}</th>
          <td dir="auto">{cell.calculated&&!cell.value?
            <span className="sdOfficeSourceUnavailable">{he?'תוצאה שמורה אינה זמינה':'Saved result unavailable'}</span>:cell.value}</td>
        </tr>)}</tbody>
    </table>
    {sheet.cells.length>rowsPerPage&&<div className="sdOfficeSourcePaging">
      <button type="button" disabled={!page} onClick={()=>setPage(page-1)}>{he?'הקודם':'Previous'}</button>
      <bdi>{page*rowsPerPage+1}–{end} / {sheet.cells.length}</bdi>
      <button type="button" disabled={end===sheet.cells.length} onClick={()=>setPage(page+1)}>{he?'הבא':'Next'}</button>
    </div>}
  </>
}

function SlideText({section,end,locale}:{section:string,end?:number|null,locale:Locale}){
  if(end===undefined||end===null)return <pre dir="auto">{section}</pre>
  const body=section.slice(0,end)
  return <>
    {body&&<pre dir="auto">{body}</pre>}
    <h3>{locale==='he'?'נתוני תרשים שמורים':'Saved chart data'}</h3>
    <pre dir="auto">{section.slice(end+(end?2:0))}</pre>
  </>
}

function SourceContent({doc,locale,source}:{doc:Writing,locale:Locale,source:OfficeSource}){
  const [at,select]=useState(0)
  const he=locale==='he'
  const book=doc.format==='xlsx'
  if(doc.format==='docx')return <div className="sdOfficeSource" role="region" aria-label={doc.title}>
    <div className="sdOfficeSourceContent">
      <p className="sdOfficeSourceNote">{officeSourceNote(doc.format,locale)}</p>
      {source.sections.map((part,index)=><pre key={index} dir="auto">{part}</pre>)}
    </div>
  </div>
  const section=source.sections[at]
  const label=book?(he?'גיליון':'Worksheet'):(he?'שקופית':'Slide')
  return <div className="sdOfficeSource" role="region" aria-label={doc.title}>
    <div className="sdOfficeSourceNav">
      <label>{label}
        <select aria-label={label} value={at} onChange={e=>select(Number(e.target.value))}>
          {source.sections.map((part,index)=><option key={index} value={index}>
            {sourceSectionLabel(doc.format,part,index,locale)}
          </option>)}
        </select>
      </label>
      <bdi dir="ltr">{at+1} / {source.sections.length}</bdi>
    </div>
    <div className="sdOfficeSourceContent">
      <p className="sdOfficeSourceNote">{officeSourceNote(doc.format,locale)}</p>
      <h2 dir="auto">{sourceSectionLabel(doc.format,section,at,locale)}</h2>
      {!section?<p className="sdOfficeSourceUnavailable">{noOfficeSourceText(locale)}</p>:
        book?<CellList key={at} section={section} locale={locale}/>:
          <SlideText section={section} end={source.pptxBodyEnds?.[at]} locale={locale}/>}
    </div>
  </div>
}

export function OfficeSourcePane({doc,locale,source,failed}:Props){
  if(source)return <SourceContent doc={doc} locale={locale} source={source}/>
  return <div className="sdOfficeSource">
    {failed?<p className="sdWritingError" role="alert">{locale==='he'?
      'לא ניתן לאמת ולקרוא את קובץ ה־Office השמור. אפשר לנסות לפתוח את הקובץ דרך Finder.':
      'The saved Office file could not be verified and read. You can try opening it from Finder.'}</p>:
      <p className="sdOfficeSourceNote" role="status">{locale==='he'?
        'קורא את קובץ ה־Office השמור ומאמת אותו…':'Checking and reading the saved Office file…'}</p>}
  </div>
}
