import {useLayoutEffect,useMemo,useRef,useState,type CSSProperties,type KeyboardEvent} from 'react'
import {ChevronLeft,ChevronRight,Table2} from 'lucide-react'
import {CopyButton} from './Markdown'
import type {Locale,Writing} from './kinds'
import {column,deck,display,lengthOf,rightToLeft,workbook,type Cell,type Sheet,type Slide} from './officePreview'
import './officePane.css'

type Props={doc:Writing,locale:Locale}

function chartWidth(values:number[]){
  const low=Math.min(...values,0),high=Math.max(...values,0)
  const span=high-low||1
  return {zero:-low*100/span,width:(value:number)=>Math.abs(value)*100/span}
}

function SlideChart({chart}:{chart:NonNullable<Slide['chart']>}){
  const {zero,width}=chartWidth(chart.values)
  return <>
    <div className="sdDeckChart" role="figure" aria-label={chart.title}>
      {chart.values.map((value,i)=><div key={i} title={chart.labels[i]+' · '+value}>
        <bdi>{chart.labels[i]}</bdi>
        <span><i style={{left:Math.min(zero,zero+Math.sign(value)*width(value))+'%',width:width(value)+'%'}}/></span>
        <bdi dir="ltr">{value}</bdi>
      </div>)}
    </div>
    <div className="sdDeckLegend" dir="auto">{[chart.unit,chart.source].filter(Boolean).join(' · ')}</div>
  </>
}

function SlidePage({slide,n,rtl}:{slide:Slide,n:number,rtl:boolean}){
  const {title,cover,photo,chart,credits,items}=slide
  const len=lengthOf(title)
  const pt=cover?(photo?(len<48?42:len<90?32:23):(len<70?46:31)):len<85?30:len<150?21:17
  const inset=!!photo&&!!items.length
  return <article className="sdDeckPage" data-cover={!!cover} data-photo={!!photo} data-inset={inset} dir={rtl?'rtl':'ltr'}>
    <span className="sdDeckRule"/>
    {(!cover||!photo)&&<span className="sdDeckFolio">{String(n).padStart(2,'0')}</span>}
    <div className="sdDeckTitle"><h2 dir="auto" style={{fontSize:pt/9.6+'cqi'}}>{title}</h2></div>
    {photo&&<img alt={photo.title} data-fit={photo.width/photo.height<.68||photo.width/photo.height>.96}
      decoding="async" src={'data:image/jpeg;base64,'+photo.data}/>}
    {!!items.length&&<div className="sdDeckBody">{items.map(({text,count,bullet},i)=>
      <div key={i} dir="auto" data-bullet={bullet} style={{height:(count*.585/13.333*100)+'cqi',
        fontSize:(slide.reference||text.includes('https://')?14:19)/9.6+'cqi'}}>
        {bullet&&<span aria-hidden>•</span>}<p>{text}</p>
      </div>)}</div>}
    {chart&&<SlideChart chart={chart}/>}
    {credits&&<div className="sdDeckCredits">{credits.map((p,i)=>
      <div key={i}><strong dir="auto">{[p.title,p.credit,p.license].filter(Boolean).join(' · ')}</strong>
        <span>{p.source}{'\n'}{p.licenseUrl}</span></div>)}</div>}
  </article>
}

function Presentation({pages,locale,doc}:{pages:Slide[]}&Props){
  const [at,select]=useState(0)
  const he=locale==='he',rtl=rightToLeft(doc.title)
  const slide=pages[at]
  const index=useRef<HTMLDivElement>(null)
  useLayoutEffect(()=>{
    index.current?.querySelector('[aria-current=page]')?.scrollIntoView({block:'nearest',inline:'nearest'})
  },[at])
  const label=he?'שקופית':'Slide'
  const next=he?'השקופית הבאה':'Next slide'
  const prev=he?'השקופית הקודמת':'Previous slide'
  const prose=[slide.title,...slide.items.map(row=>(row.bullet?'• ':'')+row.text)]
  for(const p of slide.credits??[])prose.push([p.title,p.credit,p.license,p.source,p.licenseUrl].filter(Boolean).join('\n'))
  const lines=[...prose]
  const chart=slide.chart
  if(chart){
    lines.push(...chart.values.map((value,i)=>chart.labels[i]+' · '+value+' '+chart.unit))
    if(chart.source)lines.push(chart.source)
  }
  function keys(e:KeyboardEvent){
    if(e.target instanceof HTMLSelectElement||e.metaKey||e.ctrlKey||e.altKey)return
    const step=he?-1:1
    const move=({ArrowRight:step,ArrowLeft:-step,PageDown:1,PageUp:-1,Home:-at,End:pages.length-1-at} as Record<string,number>)[e.key]
    if(!Number.isFinite(move))return
    e.preventDefault()
    select(Math.max(0,Math.min(pages.length-1,at+move)))
  }
  return <div className="sdDeck" tabIndex={0} role="region" aria-label={doc.title} onKeyDown={keys}>
    <div className="sdDeckNav">
      <button title={prev} aria-label={prev} disabled={!at} onClick={()=>select(at-1)}><ChevronLeft size={18}/></button>
      <label><span aria-live="polite">{label} <bdi dir="ltr">{at+1} / {pages.length}</bdi></span>
        <select aria-label={label} value={at} onChange={e=>select(Number(e.target.value))}>
          {pages.map((p,i)=><option key={i} value={i}>{i+1} · {p.title}</option>)}
        </select>
      </label>
      <button title={next} aria-label={next} disabled={at+1===pages.length} onClick={()=>select(at+1)}><ChevronRight size={18}/></button>
    </div>
    <div className="sdDeckStage" key={at}>
      <SlidePage slide={slide} n={at+1} rtl={rtl}/>
      <details className="sdDeckText">
        <summary>{he?'טקסט השקופית':'Slide text'}</summary>
        <p dir="auto">{prose.join('\n\n')}</p>
        {chart&&<div className="sdDeckData"><table>
          <caption dir="auto">{chart.title}</caption>
          <thead><tr><th scope="col">{he?'קטגוריה':'Category'}</th><th scope="col" dir="auto">{chart.unit|| (he?'ערך':'Value')}</th></tr></thead>
          <tbody>{chart.labels.map((label,i)=><tr key={i}><th scope="row" dir="auto">{label}</th><td><bdi dir="ltr">{chart.values[i]}</bdi></td></tr>)}</tbody>
        </table>{chart.source&&<p dir="auto">{chart.source}</p>}</div>}
        <CopyButton showLabel text={lines.join('\n\n')} locale={locale} label={he?'העתקת השקופית':'Copy slide'}/>
      </details>
    </div>
    <div ref={index} className="sdDeckIndex" role="group" aria-label={he?'כל השקופיות':'All slides'}>
      {pages.map((p,i)=><button type="button" key={i} title={p.title} aria-current={at===i?'page':undefined}
        onClick={()=>select(i)}><bdi dir="ltr">{String(i+1).padStart(2,'0')}</bdi><bdi>{p.title}</bdi></button>)}
    </div>
  </div>
}

function Grid({rows,start,selected,select,summary=false}:{rows:Cell[][],start:number,selected:string,
  select:(cell:Cell,addr:string)=>void,summary?:boolean}){
  const grid=useRef<HTMLTableElement>(null)
  function move(e:KeyboardEvent<HTMLButtonElement>,r:number,c:number){
    const table=grid.current
    if(!table||e.altKey||e.ctrlKey||e.metaKey)return
    const side=getComputedStyle(table).direction==='rtl'?-1:1
    const step=({ArrowRight:[0,side],ArrowLeft:[0,-side],ArrowDown:[1,0],ArrowUp:[-1,0],Home:[0,-c],End:[0,rows[0].length-c-1]} as Record<string,number[]>)[e.key]
    if(!step)return
    e.preventDefault()
    table.rows[r+1+step[0]]?.cells[c+1+step[1]]?.querySelector('button')?.focus()
  }
  const active=rows.some((row,i)=>row.some((_,j)=>column(j)+(start+i)===selected))
  return <div className="sdSheetGrid" data-summary={summary}>
    <table ref={grid}>
      <thead><tr><th/>{rows[0].map((_,i)=><th key={i} scope="col">{column(i)}</th>)}</tr></thead>
      <tbody>{rows.map((row,i)=><tr key={i}><th scope="row">{start+i}</th>
        {row.map((item,j)=>{
          const address=column(j)+(start+i)
          return <td key={j} data-number={item.numeric!==undefined}>
            <button data-address={address} aria-pressed={selected===address} aria-label={address+' '+item.display}
              tabIndex={selected===address||!active&&!i&&!j?0:-1} dir={item.numeric!==undefined?'ltr':'auto'}
              title={item.formula??item.value} onFocus={()=>select(item,address)} onClick={()=>select(item,address)}
              onKeyDown={e=>move(e,i,j)}>{item.display}</button>
          </td>
        })}
      </tr>)}</tbody>
    </table>
  </div>
}

function SheetPage({sheet,rtl,locale}:{sheet:Sheet,rtl:boolean,locale:Locale}){
  const [{cell,addr},choose]=useState({cell:sheet.rows[0][0],addr:sheet.notes?'A1':'A3'})
  const select=(cell:Cell,addr:string)=>choose({cell,addr})
  const {chart}=sheet
  const he=locale==='he'
  const {zero,width}=chartWidth(chart?.points.map(p=>p.value??0)??[])
  const content=cell.formula??cell.value
  return <>
    <div className="sdSheetFormula" dir="ltr">
      <bdi>{addr}</bdi><i aria-hidden>ƒx</i>
      <output dir={cell.formula?'ltr':'auto'}>{content}</output>
      {content&&<CopyButton text={content} key={addr} locale={locale} label={he?'העתקת תוכן התא':'Copy cell contents'}/>}
    </div>
    <div className="sdSheetPage" dir={rtl?'rtl':'ltr'}>
      <h2 dir="auto">{sheet.title}</h2>
      <Grid rows={sheet.rows} selected={addr} select={select} start={sheet.notes?1:3}/>
      {!!sheet.summary.length&&<Grid rows={sheet.summary} selected={addr} select={select}
        start={sheet.rows.length+5} summary/>}
      {chart&&<figure className="sdSheetChart">
        <figcaption dir="auto">{chart.name}</figcaption>
        <div><div className="sdSheetPlot" style={{'--cols':chart.points.length,'--zero':zero+'%'} as CSSProperties}>
          {chart.points.map(({value,label},i)=>{
            const address=column(chart.col)+(4+i)
            const metric=value===null?(he?'חסר':'Missing'):display(value,chart.percentage)
            return <button key={i} onClick={()=>select(sheet.rows[i+1][chart.col],address)} aria-pressed={addr===address}
              title={label+' · '+metric} aria-label={label+' · '+metric}>
              <bdi dir="ltr">{metric}</bdi>
              <span>{value!==null&&<i style={{height:width(value)+'%',bottom:(zero-(value<0?width(value):0))+'%'}}/>}</span>
              <bdi>{label}</bdi>
            </button>
          })}
        </div></div>
      </figure>}
    </div>
  </>
}

function Spreadsheet({sheets,doc,locale}:{sheets:Sheet[]}&Props){
  const [at,pick]=useState(0)
  return <div className="sdWorkbook" role="region" aria-label={doc.title}>
    <div className="sdSheetTabs" role="group" aria-label={locale==='he'?'גיליונות':'Worksheets'}>
      <Table2 size={15} aria-hidden/>
      {sheets.map((s,i)=><button aria-pressed={i===at} onClick={()=>pick(i)} key={i}>{s.name}</button>)}
    </div>
    <SheetPage key={at} sheet={sheets[at]} rtl={rightToLeft(doc.title)} locale={locale}/>
  </div>
}

export function OfficePane(props:Props){
  const {doc,locale}=props
  const rendered=useMemo(()=>{
    try{return doc.format==='pptx'?{pages:deck(doc)}:{sheets:workbook(doc)}}
    catch{return}
  },[doc])
  if(!rendered)return <p className="sdWritingError" role="alert">
    {locale==='he'?'התצוגה המקדימה אינה זמינה. אפשר לפתוח את הקובץ ב־Finder.':'Preview unavailable. Open the saved file in Finder.'}
  </p>
  return rendered.pages?<Presentation pages={rendered.pages} {...props}/>:<Spreadsheet sheets={rendered.sheets} {...props}/>
}
