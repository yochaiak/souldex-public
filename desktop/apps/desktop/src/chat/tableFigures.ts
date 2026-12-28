// Calculates on the rows of an attached table, with exact decimal numbers. What cannot be told for certain ends as Trouble, never as a number.
import {add,addsUp,compare,divide,exact,footLines,isRound,lessWord,minus,partSum,round,times,titleOf,type Column,type Exact,type Gap,type Row,type Table} from './tableRead'
import {cellText,mainAmount,names,rowName,shapeOf,words,type Field} from './tableWords'
import type {Condition,Part,Period} from './tableQuestion'

export class Trouble extends Error{
  constructor(public why:'gap'|'number'|'date'|'coarse'|'unsaved'|'unclear'|'currency'|'percent'|'running',public column='',public rows:number[]=[],public gap?:Gap){super('table_'+why)}
}
export const columnOf=(t:Table,f:Field)=>t.columns.find(c=>c.index===f.index)!
const blank=(r:Row,i:number)=>/^(?:|[-–—?./]+|n\/?a|none|null|nil|אין|ללא|ריק)$/iu.test(cellText(r,i))

/** Does the row fulfil the condition? Nothing means: the table does not say. */
function holds(r:Row,c:Condition,t:Table):boolean|undefined{
  const i=c.field.index,text=cellText(r,i),column=columnOf(t,c.field)
  if(column.unsaved.includes(r.id))throw new Trouble('unsaved',column.name,[r.id])
  if(c.kind==='is')return c.values.includes(text)!==!!c.not
  if(c.kind==='empty')return blank(r,i)===c.empty
  if(c.kind==='flag'){
    const f=c.field.flag!
    if(f.yes.includes(text))return c.yes
    if(f.no.includes(text)||!text&&f.empty==='no')return !c.yes
    return undefined
  }
  if(column.unclear)throw new Trouble('unclear',column.name)
  if(c.kind==='number'){
    const n=r.cells[i].number
    if(!n){if(column.odd.includes(r.id))throw new Trouble('number',column.name,[r.id]);return undefined}
    return within(n,c)
  }
  const d=r.cells[i].days
  if(!d){if(column.odd.includes(r.id))throw new Trouble('date',column.name,[r.id]);return undefined}
  let part=false
  for(const s of c.spans){
    const from=s.from??0,to=s.to??99999999
    if(d.from>=from&&d.to<=to)return true
    if(d.to>=from&&d.from<=to)part=true
  }
  if(part)throw new Trouble('coarse',column.name,[r.id])
  return false
}
/** A number against "over 500" or "from 200 to 300". */
export function within(n:Exact,c:Condition&{kind:'number'}){
  const a=compare(n,c.a)
  if(c.op==='between')return a>=0&&compare(n,c.b!)<=0
  return c.op==='>'?a>0:c.op==='<'?a<0:c.op==='>='?a>=0:c.op==='<='?a<=0:a===0
}
/** Lines below the list that the question names, as "Balance due". */
export const asked=(t:Table,where:Condition[])=>footLines(t).filter(r=>where.some(c=>c.kind==='is'&&!c.not&&c.values.includes(cellText(r,c.field.index))))
/** The rows that fit, and the rows of which the table does not say it. */
export function choose(t:Table,where:Condition[]){
  if(t.gap)throw new Trouble('gap','',[],t.gap)
  const rows:Row[]=[],open=new Map<Field,Row[]>()
  for(const r of [...t.rows,...asked(t,where)]){
    const answers=where.map(c=>holds(r,c,t))
    if(answers.includes(false))continue
    const unknown=where.filter((_,i)=>answers[i]===undefined)
    if(!unknown.length)rows.push(r)
    else for(const c of unknown)open.set(c.field,[...(open.get(c.field)??[]),r])
  }
  return {rows,open}
}
function usable(t:Table,rows:Row[],f:Field){
  const c=columnOf(t,f),mine=(ids:number[])=>rows.filter(r=>ids.includes(r.id)).map(r=>r.id)
  if(c.unclear)throw new Trouble('unclear',c.name)
  if(mine(c.unsaved).length)throw new Trouble('unsaved',c.name,mine(c.unsaved))
  if(mine(c.odd).length)throw new Trouble('number',c.name,mine(c.odd))
  const money=t.columns.find(x=>shapeOf(t).fields.some(y=>y.index===x.index&&y.role==='currency'))
  const signs=new Set(rows.filter(r=>r.cells[c.index].number).map(r=>money&&f.role!=='quantity'?cellText(r,money.index).toLowerCase():r.cells[c.index].sign??'').filter(s=>s))
  if(signs.size>1)throw new Trouble('currency',money&&f.role!=='quantity'?money.name:c.name)
  return c
}
/** A balance beside the amounts that move it, as in a bank statement, and not one per customer. */
export const moves=(t:Table,f:Field)=>{const s=shapeOf(t),main=mainAmount(s);return f.role==='balance'&&(s.mixed||!!s.sides)&&!!main&&main.index!==f.index}
/** A balance goes on from row to row by the amounts beside it. Then its sum says nothing, and only the last one counts. */
export function lastBalance(t:Table,f:Field,rows:Row[]):Row|undefined{
  const all=t.rows.filter(r=>r.cells[f.index].number),at=(r:Row)=>r.cells[f.index].number!
  if(f.role!=='balance'||all.length<2)return
  const follows=(before:Row,r:Row)=>{const d=minus(at(r),at(before)),back=minus(at(before),at(r));return r.cells.some((c,i)=>i!==f.index&&c.number&&(compare(c.number,d)===0||compare(c.number,back)===0))}
  const mine=rows.filter(r=>r.cells[f.index].number),goesOn=(list:Row[])=>{const most=(list.length-1)*.8;return list.filter((r,i)=>i&&follows(list[i-1],r)).length>=most?1:list.filter((r,i)=>i&&follows(r,list[i-1])).length>=most?-1:0}
  // Two accounts in one table: then it goes on for each of them.
  const way=goesOn(all)||(mine.length>1&&moves(t,f)?goesOn(mine):0)
  return way>0?mine.at(-1):way<0?mine[0]:undefined
}
export type Total={column:Column,sum:Exact,count:number,empty:Row[]}
export function total(t:Table,rows:Row[],f:Field,share=false):Total{
  const column=usable(t,rows,f),empty=rows.filter(r=>!r.cells[f.index].number),last=share?undefined:lastBalance(t,f,rows)
  if(column.percent&&!share)throw new Trouble('percent',column.name)
  if(last)throw new Trouble('running',column.name,[last.id])
  if(!share&&rows.length-empty.length>1&&moves(t,f))throw new Trouble('unclear',column.name)
  return {column,empty,count:rows.length-empty.length,sum:rows.reduce((s,r)=>r.cells[f.index].number?add(s,r.cells[f.index].number!):s,exact(0))}
}
export function average(t:Table,rows:Row[],f:Field){
  const x=total(t,rows,f,true),digits=Math.max(x.column.digits,2)
  return {...x,digits,value:x.count?divide(x.sum,x.count,digits):undefined,exact:!!x.count&&isRound(x.sum,x.count,digits)}
}
/** The rows with the largest or smallest amounts. Equal ones at the edge come along. */
export function edge(t:Table,rows:Row[],f:Field,low:boolean,count=1){
  const column=usable(t,rows,f),i=f.index,all=rows.filter(r=>r.cells[i].number).sort((a,b)=>compare(a.cells[i].number!,b.cells[i].number!)*(low?1:-1)||a.id-b.id)
  const last=all[Math.min(count,all.length)-1]?.cells[i].number
  return {column,value:all[0]?.cells[i].number,rows:last?all.filter((r,n)=>n<count||compare(r.cells[i].number!,last)===0):[],compared:all.length}
}
export type Group={name:string,from?:number,rows:Row[]}
/** Names that differ only in capital letters, spaces or marks are one name. */
export const sameName=(s:string)=>words(s).join(' ')||s
export function groups(t:Table,rows:Row[],by:Field,every?:Period):Group[]{
  const found=new Map<string,Group>(),c=columnOf(t,by)
  if(every&&c.unclear)throw new Trouble('unclear',c.name)
  for(const r of rows){
    const text=cellText(r,by.index),days=r.cells[by.index].days
    let key=sameName(text),name=text,from:number|undefined
    if(every&&text){
      if(!days)throw new Trouble('date',c.name,[r.id])
      const month=(n:number)=>Math.floor(n/100)%100,cut=(n:number)=>every==='year'?Math.floor(n/10000):every==='quarter'?Math.floor(n/10000)*10+Math.ceil(month(n)/3):every==='month'?Math.floor(n/100):n
      if(cut(days.from)!==cut(days.to))throw new Trouble('coarse',c.name,[r.id])
      from=cut(days.from);key=name=String(from)
    }
    const g=found.get(key)??{name,from,rows:[]}
    g.rows.push(r);found.set(key,g)
  }
  return [...found.values()]
}

/** Numbers of documents that are there more than once. */
export function twice(t:Table,rows=t.rows){
  const id=rowName(shapeOf(t))
  if(!id)return []
  const seen=new Map<string,Row[]>()
  for(const r of rows){const s=cellText(r,id.index);if(s)seen.set(s,[...(seen.get(s)??[]),r])}
  return [...seen].filter(([,r])=>r.length>1).map(([name,rows])=>({name,rows,same:rows.every(r=>r.cells.every((c,i)=>c.text===rows[0].cells[i].text))}))
}
/** Rows that are equal in every cell, besides those with a number that is there twice. */
export function equals(t:Table){
  const named=new Set(twice(t).flatMap(d=>d.rows)),seen=new Map<string,Row>(),found:{before:Row,row:Row}[]=[]
  for(const row of t.rows){
    const key=JSON.stringify(row.cells.map(c=>c.text)),before=seen.get(key)
    if(!before)seen.set(key,row);else if(!named.has(row))found.push({before,row})
  }
  return found
}
type Rule={parts:Column[],result:Column,product:boolean,wrong:{row:Row,value:Exact}[]}
/** How the number columns of the table belong together, and the rows where this does not fit. */
export function rules(t:Table):Rule[]{
  const shape=shapeOf(t),field=(c:Column)=>shape.fields.find(f=>f.index===c.index)!
  const all=t.columns.filter(c=>c.kind==='number'&&!c.unclear&&!c.percent&&!names(field(c))&&!field(c).flag).slice(0,12),found:Rule[]=[]
  const test=(parts:Column[],result:Column,product:boolean,share:number,least:number)=>{
    const rows=t.rows.filter(r=>[...parts,result].every(c=>r.cells[c.index].number))
    if(rows.length<least||found.some(f=>f.result===result))return
    const digits=Math.max(result.digits,...(product?[]:parts.map(p=>p.digits))),slack=digits?{units:1n,scale:digits}:exact(0)
    let plain=0
    const wrong=rows.map(row=>{
      const n=parts.map(p=>row.cells[p.index].number!),value=round(product?n.reduce(times):n.reduce(add),digits),off=minus(value,round(row.cells[result.index].number!,digits))
      if(n.some((_,i)=>n.every((x,j)=>i===j||compare(x,exact(product?1:0))===0)))plain++
      return compare(off,slack)>0||compare(off,{units:-slack.units,scale:slack.scale})<0?{row,value}:undefined
    }).filter(x=>x) as Rule['wrong']
    // Where one part is always nothing, every table would fit.
    if(rows.length-wrong.length>=rows.length*share&&plain<rows.length*.5)found.push({parts,result,product,wrong})
  }
  const role=(r:string)=>{const c=all.filter(x=>field(x).role===r);return c.length===1?c[0]:undefined}
  const net=role('net')??role('amount'),vat=role('vat'),sum=role('total')
  if(net&&vat&&sum)test([net,vat],sum,false,.5,2)
  const quantity=role('quantity'),price=role('price'),result=sum??role('amount')
  if(quantity&&price&&result)test([quantity,price],result,true,.5,2)
  for(const c of all){
    const others=all.filter(x=>x!==c)
    for(let i=0;i<others.length;i++)for(let j=i+1;j<others.length;j++){test([others[i],others[j]],c,false,.8,5);test([others[i],others[j]],c,true,.8,5)}
    const before=all.filter(x=>x.index<c.index)
    if(before.length>2)test(before,c,false,.8,5)
  }
  return found
}
/** Empty cells in columns that are filled in most rows. */
export function holes(t:Table){
  return t.columns.map(column=>({column,rows:t.rows.filter(r=>!cellText(r,column.index)&&!column.unsaved.includes(r.id))})).filter(h=>h.rows.length&&h.rows.length<=t.rows.length*.2)
}
/** Names with several spellings. */
export function spellings(t:Table){
  return shapeOf(t).fields.filter(f=>f.kind==='text'&&!f.own&&!f.flag).flatMap(f=>{
    const seen=new Map<string,string[]>()
    for(const v of f.values)seen.set(sameName(v),[...(seen.get(sameName(v))??[]),v])
    return [...seen.values()].filter(v=>v.length>1).map(values=>({field:f,values}))
  })
}
/** The amount of a line between the list and its sum. A discount can stand there without a minus. */
const partOf=(r:Row,c:Column,taken:boolean)=>{const n=r.cells[c.index].number!;return taken&&n.units>0n&&lessWord.test(titleOf(r))?{...n,units:-n.units}:n}
/** The digits of an amount below the list. The prices can be whole numbers, and the VAT not. A longer number comes out of a calculation in the file. */
export function digitsOf(lines:Row[],c:Column,own?:Row){
  const scale=(r:Row)=>{const n=r.cells[c.index].number?.scale??0;return n>4?2:n}
  return Math.max(c.digits,Math.min(2,Math.max(...lines.map(scale))),own?scale(own):0)
}
/** The last sum below the list, when lines as "VAT" or "Discount" stand between: their amounts, and what they give together with the list. Without such a sum (row) they are added to "Subtotal". */
export function footTotal(t:Table,f:Field,lines?:Part['lines']){
  const x=sumBelow(t,f),named=x?.parts.filter(p=>lines?.titles.some(v=>p.row.cells.some(c=>c.text===v)))??[]
  if(!lines||!x)return x
  // "VAT" below the last sum can be in it already.
  if(!named.length)return
  if(!lines.without)return x
  const parts=x.parts.filter(p=>p.row.id<named[0].row.id),sum=parts.reduce((s,p)=>add(s,p.value),x.list)
  return {...x,row:undefined,after:Infinity,parts,sum,value:sum,fits:true}
}
function sumBelow(t:Table,f:Field){
  const c=columnOf(t,f),sums=footLines(t).filter(r=>t.sums.includes(r)&&r.cells[c.index].number),lines=(t.below??[]).filter(r=>r.cells[c.index].number),last=sums.at(-1),above=last?lines.filter(r=>r.id<last.id):[]
  const row=above.length?last:undefined,between=row?above:!last||partSum.test(titleOf(last))?lines.filter(r=>addsUp(titleOf(r))):[]
  if(!between.length)return
  const list=total(t,t.rows,f).sum,digits=digitsOf([...between,...(row?[row]:[])],c)
  if(!row){const parts=between.map(r=>({row:r,value:partOf(r,c,true)})),sum=parts.reduce((s,p)=>add(s,p.value),list);return {row,after:between.at(-1)!.id,column:c,digits,value:sum,list,parts,sum,fits:true}}
  const value=row.cells[c.index].number!
  const near=(n:Exact)=>{const d=minus(round(n,digits),round(value,digits));return d.units===0n||digits>0&&compare({...d,units:d.units<0n?-d.units:d.units},{units:1n,scale:digits})<=0}
  const [plain,taken]=[false,true].map(x=>{const parts=between.map(r=>({row:r,value:partOf(r,c,x)}));return {parts,sum:parts.reduce((s,p)=>add(s,p.value),list)}}),best=!near(plain.sum)&&near(taken.sum)?taken:plain
  return {row,after:row.id,column:c,digits,value,list,...best,fits:near(best.sum)}
}
/** Rows of the table that add up the others, compared with the rows. */
export function written(t:Table){
  return t.sums.flatMap(r=>{
    // A sum on top is about the rows below it.
    const first=t.rows.filter(x=>x.id<r.id),before=first.length?first:t.rows,block=before.filter(x=>!t.sums.some(s=>s.id<r.id&&s.id>x.id))
    // The last row can hold an average price or the balance at the end.
    const summed=(f:Field)=>!names(f)&&f.role!=='price'&&f.role!=='balance'
    return t.columns.filter(c=>c.kind==='number'&&!c.unclear&&!c.percent&&r.cells[c.index].number&&summed(shapeOf(t).fields.find(f=>f.index===c.index)!)).flatMap(c=>{
      const value=r.cells[c.index].number!,add_=(rows:Row[])=>round(rows.reduce((s,x)=>x.cells[c.index].number?add(s,x.cells[c.index].number!):s,exact(0)),c.digits)
      const whole=add_(before),part=add_(block),is=round(value,c.digits)
      // What stands below "VAT" is compared by footTotal.
      if((t.below??[]).some(x=>x.id<r.id&&x.cells[c.index].number))return []
      return compare(is,whole)===0||compare(is,part)===0?[]:[{row:r,column:c,value,sum:whole}]
    })
  })
}
