import {usablePhoto,type Photo} from './commons'
import type {Media,Writing} from './kinds'
import {writingBlocks} from './writingFormat'

export type Measure={label:string,value:number|null}
type SlideItem={text:string,count:number,bullet:boolean}
export type Slide={title:string,cover?:boolean,items:SlideItem[],photo?:Photo,
  chart?:Media['chart'],credits?:Photo[],reference?:boolean}
export type Cell={value:string,display:string,numeric?:number,formula?:string}
export type Sheet={title:string,name:string,rows:Cell[][],summary:Cell[][],
  chart?:{name:string,points:Measure[],col:number,percentage:boolean},notes?:boolean}

export const rightToLeft=(text:string)=>/^[^a-zA-Z\u0590-\u08ff]*[\u0590-\u08ff]/u.test(text)
export const lengthOf=(value:string)=>Array.from(value).length
export const column=(index:number)=>String.fromCharCode(65+index)
const cut=(s:string,n:number)=>Array.from(s).slice(0,n).join('')

// Preserve long links as complete tokens. Only the line budget affects
// pagination. The actual text is allowed to wrap in the view and in Office.
function* fragments(line:string,width:number){
  let row=0,count=1,words:string[]=[]
  for(const word of line.trim().split(/\s+/u)){
    const len=lengthOf(word)
    if(row&&row+1+len>width){row=0;count++}
    const extra=Math.floor((len-1)/width)
    if(words.length&&count+extra>8){
      yield {text:words.join(' '),count:count-1}
      words=[];row=0;count=1
    }
    words.push(word)
    row=row?row+1+len:len-extra*width
    count+=extra
  }
  if(words.length)yield {text:words.join(' '),count:Math.min(count,8)}
}

export function deck(doc:Writing):Slide[]{
  const {title,media}=doc
  const photos=(media?.photos??[]).slice(0,4).filter(usablePhoto)
  const body:Slide[]=[{title,cover:true,photo:photos[0],items:[]}]
  const sources:Slide[]=[]
  let section=title,current:Slide|undefined,used=1,occupied=0
  for(const block of writingBlocks(doc.body)){
    const {kind}=block
    if(kind==='heading'||kind==='subheading'){
      section=block.text;current=undefined
      continue
    }
    const reference=/^(?:sources?|references|bibliography|מקורות|ביבליוגרפיה|הפניות)(?:\s|$)/iu.test(section)
    const target=reference?sources:body
    for(const line of block.rows?.map(row=>row.join(' · '))??[block.text]){
      if(!line.trim())continue
      if(!current){
        current={title:section,reference,items:[]}
        if(!reference&&used<photos.length)current.photo=photos[used++]
        target.push(current)
        occupied=0
      }
      for(const part of fragments(line,reference?88:current.photo?36:60)){
        if(occupied+part.count>8){
          current={title:section,reference,items:[]}
          target.push(current)
          occupied=0
        }
        current.items.push({...part,bullet:['bullet','number','table'].includes(kind)})
        occupied+=part.count
      }
    }
  }
  for(const photo of photos.slice(used))body.push({photo,title:photo.title.replace(/\.jpe?g$/iu,''),items:[]})
  if(media?.chart){
    const {chart}=media
    if(!chart.labels.length||chart.labels.length>12||chart.labels.length!==chart.values.length||
      !chart.values.every(Number.isFinite)||!chart.labels.every(label=>typeof label==='string')||
      typeof chart.title!=='string'||typeof chart.unit!=='string'||chart.source!==undefined&&typeof chart.source!=='string')
      throw Error('writing_chart')
    body.push({title:chart.title,chart,items:[]})
  }
  body.push(...sources)
  for(let i=0;i<photos.length;i+=2){
    body.push({title:rightToLeft(title)?'מקורות התמונות':'Image credits',credits:photos.slice(i,i+2),items:[]})
  }
  return body
}

const decimal=new Intl.NumberFormat('en-US',{minimumFractionDigits:2,maximumFractionDigits:12})
const percentage=new Intl.NumberFormat('en-US',{style:'percent',minimumFractionDigits:2,maximumFractionDigits:2})
const text=(value:string):Cell=>({value,display:value})
export function display(n:number,pct=false){return (pct?percentage:decimal).format(n)}

// Same literal-number policy as write-office.py. Cell strings supplied by
// the user/model never become formulas. All calculated cells originate here.
function cell(raw:string):Cell{
  if(!/^[+-]?(?:0|[1-9]\d{0,13})(?:\.\d+)?%?$/u.test(raw)||raw.replace(/\D/gu,'').length>15)return text(raw)
  const pct=raw.endsWith('%')
  const numeric=Number.parseFloat(raw)/(pct?100:1)
  return {value:raw,display:display(numeric,pct),numeric}
}

// Compensated summation keeps mixed-scale columns useful without rounding
// each source cell to the number of digits shown in the workbook.
function sum(values:number[]){
  let total=0,correction=0
  for(const n of values){
    const next=total+n
    correction+=Math.abs(total)>=Math.abs(n)?total-next+n:n-next+total
    total=next
  }
  return total+correction
}

export function workbook(doc:Writing):Sheet[]{
  const he=rightToLeft(doc.title)
  const notes:string[]=[]
  const sheets:Sheet[]=[]
  let section=''
  for(const block of writingBlocks(doc.body)){
    const raw=block.rows
    if(!raw){
      if(block.kind==='heading'||block.kind==='subheading')section=block.text
      notes.push(block.text)
      continue
    }
    const data=raw.slice(1).map(row=>row.map(cell))
    const sheet:Sheet={title:cut(section||doc.title,200),name:(he?'נתונים ':'Data ')+(sheets.length+1),
      rows:[raw[0].map(text),...data],summary:[]}
    section=''
    const columns=new Set<number>()
    for(const row of data)row.forEach((c,i)=>{if(c.numeric!==undefined)columns.add(i)})
    for(const col of columns){
      const name=raw[0][col]
      const cells=data.map(row=>row[col]).filter(c=>c.value)
      const pct=cells[0].value.endsWith('%')
      if(cells.some(c=>c.numeric===undefined||c.value.endsWith('%')!==pct)||
        /\b(?:id|year|code|zip|sku|phone)\b|מזהה|קוד|שנה|טלפון/iu.test(name))continue
      const values=cells.map(c=>c.numeric!)
      const total=sum(values)
      const span=column(col)+'4:'+column(col)+(raw.length+2)
      const formula=(expr:string,value:number,formatted=String(value)):Cell=>
        ({formula:'='+expr,value:String(value),display:formatted,numeric:value})
      if(!sheet.summary.length)sheet.summary.push((he?
        ['מדד','סכום','ממוצע','מספר ערכים','חסרים']:['Measure','Sum','Mean','Count','Missing']).map(text))
      sheet.summary.push([text(name||column(col)),
        pct?text(''):formula('SUM('+span+')',total,display(total)),
        formula('IF(COUNT('+span+')=0,"",AVERAGE('+span+'))',total/values.length,display(total/values.length,pct)),
        formula('COUNT('+span+')',values.length),formula('COUNTBLANK('+span+')',data.length-values.length)])
      if(!sheet.chart&&col>0&&values.length>=2&&data.length<=60){
        sheet.chart={name:cut(name,110),col,percentage:pct,
          points:data.map(row=>({label:row[0].value,value:row[col].numeric??null}))}
      }
    }
    sheets.push(sheet)
  }
  if(!sheets.length)throw Error('writing_table')
  if(notes.length)sheets.push({title:doc.title,name:he?'הערות':'Notes',notes:true,
    rows:[doc.title,...notes].map(t=>[text(t)]),summary:[]})
  return sheets
}
