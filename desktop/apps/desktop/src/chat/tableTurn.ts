// Answers questions about an attached table without a model: calculates on the complete table and says in words what was counted.
import type {Locale,Message} from './kinds'
import {addsUp,compare,divide,exact,footLines,isTable,lessWord,titleOf,monthDays,readTables,show,times,type Column,type Exact,type Row,type Table} from './tableRead'
import {addable,amounts,cellText,mainAmount,mainDate,names,party,payment,rowName,shapeOf,tidy,words,type Field,type Shape} from './tableWords'
import {readQuestion,tokens,type Condition,type Doubt,type Part,type Reading,type Span} from './tableQuestion'
import {officeIntent} from './office'
import {asked,average,choose,columnOf,digitsOf,edge,equals,footTotal,groups,holes,lastBalance,rules,sameName,spellings,total,Trouble,twice,within,written} from './tableFigures'

const listedRows=60,shownBeside=15
type Say=(en:string,he:string)=>string
const say=(locale:Locale):Say=>(en,he)=>locale==='he'?he:en
/** Text out of the table, without signs that the display would take for formatting. */
export const literal=(s:string)=>s.replace(/\s+/gu,' ').replace(/([\\`*_[\]<>|~#])/gu,'\\$1')
const quote=(s:string,t:Say)=>t('“','״')+literal(s)+t('”','״')
const minusSafe=(s:string,t:Say)=>s.startsWith('-')?t(s,'\u2066'+s+'\u2069'):s
export const many=(n:number)=>show(exact(n))
// In Hebrew "and" is a letter of the next word, with a dash before a number or a Latin word.
const both=(items:string[],t:Say,last?:string)=>items.length<2?items.join(''):items.slice(0,-1).join(', ')+(last??t(' and ',/^[א-ת״]/u.test(items.at(-1)!)?' ו':' ו-'))+items.at(-1)
const either=(items:string[],t:Say)=>both(items,t,t(' or ',' או '))

export function amountText(x:Exact,c:Column|undefined,t:Say,digits?:number){
  const text=c?show(x,c,digits):show(x)
  return minusSafe(c?.after&&c.sign==='$'?text.replace('$','\\$'):text,t)
}
const yesNo=(s:string,t:Say)=>/^true$/iu.test(s)?t('yes','כן'):/^false$/iu.test(s)?t('no','לא'):s
/** A cell as the answer shows it: numbers with the digits of their column. */
export function shown(r:Row,c:Column,t:Say,plain?:Set<number>){
  const cell=r.cells[c.index]
  if(!cell?.text)return ''
  if(cell.number&&c.kind==='number'&&!c.unclear&&!plain?.has(c.index))return amountText(cell.number,{...c,sign:c.sign??cell.sign},t).replace(/[\u2066\u2069]/gu,'')
  return literal(yesNo(cell.text,t))
}
const monthTitles={en:['January','February','March','April','May','June','July','August','September','October','November','December'],he:['ינואר','פברואר','מרץ','אפריל','מאי','יוני','יולי','אוגוסט','ספטמבר','אוקטובר','נובמבר','דצמבר']}
const monthTitle=(n:number,t:Say)=>t(monthTitles.en[n-1],monthTitles.he[n-1])
const dayText=(n:number,t:Say)=>t(n%100+' '+monthTitle(Math.floor(n/100)%100,t)+' '+Math.floor(n/10000),n%100+' ב'+monthTitle(Math.floor(n/100)%100,t)+' '+Math.floor(n/10000))
function spanText(s:Span,t:Say){
  const {from,to}=s
  if(from===undefined)return t('until ','עד ')+dayText(to!,t)
  if(to===undefined)return t('from ','החל מ-')+dayText(from,t)+t(' on','')
  if(from===to)return t('on ','ב-')+dayText(from,t)
  const y=Math.floor(from/10000),a=Math.floor(from/100)%100,b=Math.floor(to/100)%100
  if(y===Math.floor(to/10000)){
    const whole=monthDays(y,a,b)
    if(whole.from===from&&whole.to===to)return a===1&&b===12?t('in '+y,'בשנת '+y):a===b?t('in ','ב')+monthTitle(a,t)+' '+y:t('from '+monthTitle(a,t)+' to '+monthTitle(b,t)+' ','מ')+t('',monthTitle(a,t)+' עד '+monthTitle(b,t)+' ')+y
  }
  return t('from '+dayText(from,t)+' to '+dayText(to,t),'מ-'+dayText(from,t)+' עד '+dayText(to,t))
}
function conditionText(c:Condition,table:Table,t:Say,called?:string){
  const name=called??quote(c.field.name,t),column=columnOf(table,c.field)
  if(c.kind==='is')return name+(c.not?t(' is not ',' אינו '):t(' is ',' הוא '))+either(c.values.map(v=>quote(v,t)),t)
  if(c.kind==='empty')return name+(c.empty?t(' is empty',' ריק'):t(' is filled',' מלא'))
  if(c.kind==='flag'){
    const f=c.field.flag!,values=c.yes?f.yes:f.no
    if(column.kind==='date')return name+(c.yes?t(' has a date',' מכיל תאריך'):t(' is empty',' ריק'))
    if(!values.length)return name+t(' is empty',' ריק')
    return name+t(' is ',' הוא ')+either(values.map(v=>quote(yesNo(v,t),t)),t)
  }
  if(c.kind==='days')return name+t(' is ',' הוא ')+either(c.spans.map(s=>spanText(s,t)),t)
  const n=(x:Exact)=>amountText(x,column,t,Math.max(x.scale,0))
  if(c.op==='between')return name+t(' is from ',' הוא מ-')+n(c.a)+t(' to ',' עד ')+n(c.b!)
  if(c.a.units===0n&&c.op==='<')return name+t(' is below zero',' הוא מתחת לאפס')
  if(c.a.units===0n&&c.op==='>')return name+t(' is above zero',' הוא מעל אפס')
  const word={'>':t(' is over ',' הוא מעל '),'<':t(' is under ',' הוא מתחת ל-'),'>=':t(' is at least ',' הוא לפחות '),'<=':t(' is at most ',' הוא לכל היותר '),'=':t(' is exactly ',' הוא בדיוק ')}[c.op]
  return name+word+n(c.a)
}
export const conditionsText=(where:Condition[],table:Table,t:Say)=>both(where.map(c=>conditionText(c,table,t)),t)
/** "8 of 73 rows, where “paid” is “no”" */
export function countedText(rows:number,table:Table,where:Condition[],t:Say){
  const all=table.rows.length+asked(table,where).length
  return where.length?many(rows)+t(' of ',' מתוך ')+many(all)+t(all===1?' row':' rows',' שורות')+t(', where ',', שבהן ')+conditionsText(where,table,t):t(all===1?'the one row':'all '+many(all)+' rows',all===1?'השורה היחידה':'כל '+many(all)+' השורות')
}
const label=(r:Row,s:Shape,t:Say)=>{const id=rowName(s);return id&&cellText(r,id.index)?literal(cellText(r,id.index)):t('row ','שורה ')+r.id}
const labels=(rows:Row[],s:Shape,t:Say,most=12)=>both([...rows.slice(0,most).map(r=>label(r,s,t)),...(rows.length>most?[t(many(rows.length-most)+' more','עוד '+many(rows.length-most))]:[])],t)
const grid=(head:string[],rows:string[][])=>['| '+head.join(' | ')+' |','| '+head.map(()=>'---').join(' | ')+' |',...rows.map(r=>'| '+r.join(' | ')+' |')].join('\n')

/** The rows as a table, with the columns that matter for the question first in line when there are many. */
function rowsText(table:Table,rows:Row[],part:Part,field:Field|undefined,t:Say){
  const s=shapeOf(table),wanted=[rowName(s),...part.where.map(c=>c.field),field,party(s),mainDate(s),payment(s),...s.fields].filter((f):f is Field=>!!f)
  const picked=new Set([...new Set(wanted.map(f=>f.index))].slice(0,Math.max(10,new Set(wanted.slice(0,-s.fields.length).map(f=>f.index)).size)))
  const columns=table.columns.filter(c=>picked.has(c.index)&&rows.some(r=>r.cells[c.index].text)),id=rowName(s),numbered=!id||rows.some(r=>!cellText(r,id.index))
  const head=[...(numbered?[t('row','שורה')]:[]),...columns.map(c=>literal(c.name))]
  const plain=new Set(s.fields.filter(f=>names(f)||f.flag).map(f=>f.index))
  const text=grid(head,rows.slice(0,listedRows).map(r=>[...(numbered?[String(r.id)]:[]),...columns.map(c=>shown(r,c,t,plain))]))
  return rows.length>listedRows?text+'\n\n'+t('The first '+listedRows+' of '+many(rows.length)+' rows are shown.','מוצגות '+listedRows+' השורות הראשונות מתוך '+many(rows.length)+'.'):text
}
const periodText=(name:string,every:Part['every'],t:Say)=>{
  const n=Number(name)
  return every==='month'?monthTitle(n%100,t)+' '+Math.floor(n/100):every==='quarter'?t('Q'+n%10+' '+Math.floor(n/10),'רבעון '+n%10+', '+Math.floor(n/10)):every==='day'?dayText(n,t):name
}

/** What a person has to know about the rows that were counted, and about those that were not. */
function notes(table:Table,rows:Row[],open:Map<Field,Row[]>,empty:Row[],column:Column|undefined,t:Say,counted:boolean,apart=false,told=false){
  const s=shapeOf(table),lines:string[]=[]
  for(const [f,list] of open){
    const c=columnOf(table,f),bare=list.filter(r=>!cellText(r,c.index)),other=list.filter(r=>cellText(r,c.index))
    if(bare.length)lines.push(t(`${quote(c.name,t)} is empty in ${many(bare.length)} more ${bare.length===1?'row':'rows'} (${labels(bare,s,t)}). ${bare.length===1?'It is':'They are'} not counted.`,
      bare.length===1?`${quote(c.name,t)} ריק בשורה נוספת (${labels(bare,s,t)}). היא לא נספרה.`:`${quote(c.name,t)} ריק בעוד ${many(bare.length)} שורות (${labels(bare,s,t)}). הן לא נספרו.`))
    for(const text of new Set(other.map(r=>cellText(r,c.index)))){
      const these=other.filter(r=>cellText(r,c.index)===text)
      lines.push(t(`${quote(c.name,t)} says ${quote(text,t)} in ${many(these.length)} more ${these.length===1?'row':'rows'} (${labels(these,s,t)}). ${these.length===1?'It is':'They are'} not counted.`,
        `${these.length===1?'בשורה אחת נוספת':`ב-${many(these.length)} שורות נוספות`} ${quote(c.name,t)} הוא ${quote(text,t)} (${labels(these,s,t)}). ${these.length===1?'היא לא נספרה':'הן לא נספרו'}.`))
    }
  }
  if(empty.length&&column)lines.push(t(`${many(empty.length)} of these rows ${empty.length===1?'has':'have'} no ${quote(column.name,t)}: ${labels(empty,s,t)}.`,
    empty.length===1?`לשורה אחת מתוכן אין ${quote(column.name,t)}: ${labels(empty,s,t)}.`:`ל-${many(empty.length)} מהשורות האלה אין ${quote(column.name,t)}: ${labels(empty,s,t)}.`))
  if(counted)for(const d of twice(table,rows).slice(0,5))lines.push(d.rows.length===2?
    t(`${quote(d.name,t)} is in the table twice (rows ${both(d.rows.map(r=>String(r.id)),t)}), and both rows are counted.`,`${quote(d.name,t)} מופיע בטבלה פעמיים (שורות ${both(d.rows.map(r=>String(r.id)),t)}), ושתי השורות נספרו.`):
    t(`${quote(d.name,t)} is in the table ${many(d.rows.length)} times (rows ${both(d.rows.map(r=>String(r.id)),t)}), and all of them are counted.`,`${quote(d.name,t)} מופיע בטבלה ${many(d.rows.length)} פעמים (שורות ${both(d.rows.map(r=>String(r.id)),t)}), וכולן נספרו.`))
  const sides=s.sides??(s.undone&&{field:s.undone.field,out:s.undone.values,in:s.undone.field.values.filter(v=>!s.undone!.values.includes(v))})
  if(counted&&column&&sides&&!apart){
    const {field,out,in:come}=sides,seen=[...new Set(rows.map(r=>cellText(r,field.index)))]
    if([out,come].every(list=>seen.some(v=>list.includes(v))))lines.push(t(`${quote(field.name,t)} says ${both(seen.filter(v=>v).slice(0,8).map(v=>quote(v,t)),t)}, and all of them are added up here.`,`ב${quote(field.name,t)} כתוב ${both(seen.filter(v=>v).slice(0,8).map(v=>quote(v,t)),t)}, וכאן הכול מחובר יחד.`))
  }
  if(counted&&!told&&column){
    const amount=(r:Row)=>!!r.cells[column.index].number,last=table.sums.filter(amount),under=(table.below??[]).filter(r=>amount(r)&&!rows.includes(r)),ids=both(under.map(r=>String(r.id)),t)
    if(last.length)lines.push(t(`${last.length===1?'Row':'Rows'} ${both(last.map(r=>String(r.id)),t)} ${last.length===1?'is a sum itself and was':'are sums themselves and were'} not counted.`,last.length===1?`שורה ${last[0].id} היא עצמה סיכום ולא נספרה.`:`שורות ${both(last.map(r=>String(r.id)),t)} הן עצמן סיכומים ולא נספרו.`))
    // A line that nobody knows ("Reserved") was counted, and the total of the table does not hold it.
    const late=last.length&&last.at(-1)!.id>table.rows[0].id?rows.filter(r=>r.id>last.at(-1)!.id&&amount(r)):[],these=both(late.map(r=>String(r.id)),t)
    if(!under.length&&late.length&&late.length<4)lines.push(late.length===1?t(`Row ${these} stands below the sum and was counted too.`,`שורה ${these} עומדת מתחת לסיכום ונספרה גם היא.`):t(`Rows ${these} stand below the sum and were counted too.`,`שורות ${these} עומדות מתחת לסיכום ונספרו גם הן.`))
    if(under.length)lines.push(under.length===1?t(`Row ${ids} stands below the list and was not counted.`,`שורה ${ids} עומדת מתחת לרשימה ולא נספרה.`):t(`Rows ${ids} stand below the list and were not counted.`,`שורות ${ids} עומדות מתחת לרשימה ולא נספרו.`))
    for(const w of written(table).filter(w=>w.column.index===column.index))lines.push(t(`Row ${w.row.id} of the table says ${amountText(w.value,column,t)}, but the rows add up to ${amountText(w.sum,column,t)}.`,`בשורה ${w.row.id} של הטבלה כתוב ${amountText(w.value,column,t)}, אבל סכום השורות הוא ${amountText(w.sum,column,t)}.`))
  }
  return lines
}

/** “VAT 18%” 68.40 and “Total” 448.40, as they stand below the list. */
function linesText(table:Table,lines:Row[],t:Say,strong=false){
  const main=mainAmount(shapeOf(table))
  return both(lines.map(r=>{
    const all=table.columns.filter(c=>r.cells[c.index].number),mine=all.filter(c=>c.index===main?.index),use=mine.length?mine:all,mark=strong?'**':''
    return (titleOf(r)?quote(titleOf(r),t):t('row ','שורה ')+r.id)+' '+use.map(c=>mark+amountText(r.cells[c.index].number!,c,t,digitsOf(lines,c,r))+mark+(use.length>1?` (${quote(c.name,t)})`:'')).join(', ')
  }),t)
}
const belowText=(table:Table,t:Say,strong=false)=>t('Below the list it says: ','מתחת לרשימה כתוב: ')+linesText(table,footLines(table),t,strong)+'.'
/** "“Total” is 448.40 (row 6): 380.00 for the 2 rows of the list and 68.40 for “VAT 18%”." */
function footText(table:Table,x:NonNullable<ReturnType<typeof footTotal>>,t:Say,without?:string){
  const n=(v:Exact)=>amountText(v,x.column,t,x.digits),name=x.row&&titleOf(x.row)?quote(titleOf(x.row),t):t('The sum','הסיכום'),one=table.rows.length===1,later=footLines(table).filter(r=>r.id>x.after)
  const parts=both([t(`${n(x.list)} for ${one?'the one row':`the ${many(table.rows.length)} rows`} of the list`,`${n(x.list)} עבור ${one?'השורה היחידה':`${many(table.rows.length)} השורות`} ברשימה`),...x.parts.map(p=>t(`${n(p.value)} for ${quote(titleOf(p.row),t)}`,`${n(p.value)} עבור ${quote(titleOf(p.row),t)}`))],t)
  if(without)return x.parts.length?t(`Without ${without} the total is **${n(x.value)}**: ${parts}.`,`בלי ${without} הסכום הוא **${n(x.value)}**: ${parts}.`):
    t(`Without ${without} the total is **${n(x.value)}**, the sum of ${one?'the one row':`the ${many(table.rows.length)} rows`} of the list.`,`בלי ${without} הסכום הוא **${n(x.value)}**, סכום ${one?'השורה היחידה':`${many(table.rows.length)} השורות`} ברשימה.`)
  return (!x.row?t(`Together that is **${n(x.value)}**: ${parts}.`,`ביחד זה **${n(x.value)}**: ${parts}.`):x.fits?t(`${name} is **${n(x.value)}** (row ${x.row.id}): ${parts}.`,`${name} הוא **${n(x.value)}** (שורה ${x.row.id}): ${parts}.`):
    t(`The table says ${name} **${n(x.value)}** (row ${x.row.id}), but ${parts} are ${n(x.sum)} together.`,`בטבלה כתוב ${name} **${n(x.value)}** (שורה ${x.row.id}), אבל ${parts} הם ביחד ${n(x.sum)}.`))+
    (later.length?' '+t('Below that the table says ','מתחתיו כתוב גם ')+linesText(table,later,t)+'.':'')
}

/** Amount + Shipping = Total: the column with the shipping, or the one without. A discount is a part of the price before it. */
function besideColumn(table:Table,{field,without}:NonNullable<Part['beside']>):Field|undefined{
  for(const {parts,result,product} of rules(table)){
    const rest=parts.filter(c=>c.index!==field.index)
    if(!product&&parts.length===2&&rest.length===1){const index=(lessWord.test(field.name)!==without?rest[0]:result).index;return shapeOf(table).fields.find(f=>f.index===index)}
  }
}
/** The answer to one part of the question. */
function partText(table:Table,part:Part,t:Say):string[]{
  if(part.beside){
    const field=besideColumn(table,part.beside)
    if(!field)return [leftText([part.beside.text],table,t)]
    part={...part,field}
  }
  const s=shapeOf(table),{rows,open}=choose(table,part.where),own=part.field?.kind==='number'?part.field:undefined
  // "What is the balance due?": a row without a price has its amount.
  const main=own&&(own.role!=='price'||!rows.length||rows.some(r=>r.cells[own.index].number))?own:mainAmount(s),field=main
  if(part.ops.includes('check'))return [checkText(table,t)]
  if(part.ops.includes('overview'))return overview(table,t)
  // "What is the subtotal?": the line below the list is the answer.
  const under=footLines(table)
  if(rows.length&&under.length&&rows.every(r=>under.includes(r)))return [both(rows.map(r=>{
    // "VAT, , 0.18, 68.40" is 68.40, and "Average, 1033, 450" has two numbers when no column was asked for.
    const one=[own?.role==='price'?undefined:own,mainAmount(s),own].find(f=>f&&r.cells[f.index].number),all=table.columns.filter(c=>r.cells[c.index].number),use=one?[columnOf(table,one)]:all
    return quote(titleOf(r),t)+(use.length?t(' is ',' הוא ')+both(use.map(c=>`**${amountText(r.cells[c.index].number!,c,t,digitsOf(under,c,r))}**`+(use.length>1?t(' for ',' עבור ')+quote(c.name,t):'')),t)+` (${t('row','שורה')} ${r.id})`:t(' stands in row ',' בשורה ')+r.id)
  }),t)+'.']
  if(part.last&&field&&rows.length){
    const row=lastBalance(table,field,rows)
    if(!row)throw new Trouble('unclear')
    return [t(`The last ${quote(field.name,t)} is **${shown(row,columnOf(table,field),t)}** (row ${row.id}).`,`הערך האחרון ב${quote(field.name,t)} הוא **${minusSafe(shown(row,columnOf(table,field),t),t)}** (שורה ${row.id}).`)]
  }
  const counted=countedText(rows.length,table,part.where,t),head=counted[0].toUpperCase()+counted.slice(1),blocks:string[]=[]
  if(!rows.length){
    // "over 1,000" without a hit: the largest amount says why.
    const limit=part.where.find(c=>c.kind==='number'),others=part.where.filter(c=>c!==limit),all=many(table.rows.length),lines=[t(`There is no row where ${conditionsText(part.where,table,t)}. ${table.rows.length===1?'The one row was':'All '+all+' rows were'} checked.`,`אין שורה שבה ${conditionsText(part.where,table,t)}. ${table.rows.length===1?'נבדקה השורה היחידה':'נבדקו כל '+all+' השורות'}.`)]
    if(limit?.kind==='number'&&limit.op!=='between'&&limit.op!=='='&&!others.length){
      const low=limit.op.startsWith('<'),e=edge(table,choose(table,others).rows,limit.field,low)
      if(e.value)lines[0]+=' '+t(`The ${low?'smallest':'largest'} ${quote(limit.field.name,t)} is ${amountText(e.value,e.column,t)}.`,`הערך ה${low?'קטן':'גדול'} ביותר ב${quote(limit.field.name,t)} הוא ${amountText(e.value,e.column,t)}.`)
    }
    return [...lines,...notes(table,rows,open,[],undefined,t,false)]
  }
  // A list always says what its rows are together, when the table has one clear amount.
  let column:Column|undefined;const empty=new Map<number,Row>()
  const together=(rows:Row[])=>{
    if(field&&rows.length>1)try{
      const x=total(table,rows,field)
      if(x.empty.length===rows.length)return ''
      column=x.column;x.empty.forEach(r=>empty.set(r.id,r))
      return ' '+t(`Together that is **${amountText(x.sum,x.column,t)}** (${quote(x.column.name,t)}).`,`ביחד זה **${amountText(x.sum,x.column,t)}** (${quote(x.column.name,t)}).`)
    }catch(e){if(!(e instanceof Trouble))throw e}
    return ''
  }
  const summed=(rows:Row[])=>{try{return total(table,rows,field!).sum}catch(e){if(!(e instanceof Trouble))throw e;return}}
  if(part.cut){
    const {count,end}=part.cut,some=end?rows.slice(-count):rows.slice(0,count),n=some.length,which=part.where.length?t(`, where ${conditionsText(part.where,table,t)}`,`, שבהן ${conditionsText(part.where,table,t)}`):''
    const head=n===1?t(`The ${end?'last':'first'} of ${many(rows.length)} rows${which}, in the order of the file.`,`השורה ה${end?'אחרונה':'ראשונה'} מתוך ${many(rows.length)} שורות${which}, לפי הסדר בקובץ.`):
      t(`The ${end?'last':'first'} ${many(n)} of ${many(rows.length)} rows${which}, in the order of the file.`,`${many(n)} השורות ה${end?'אחרונות':'ראשונות'} מתוך ${many(rows.length)}${which}, לפי הסדר בקובץ.`)
    return [head+together(some),rowsText(table,some,part,field,t),...notes(table,some,open,[...empty.values()],column,t,n>1)]
  }
  const needs=part.ops.some(o=>o==='sum'||o==='average'||o==='max'||o==='min')
  if(needs&&!field)throw new Trouble('unclear')
  if(part.by)return groupText(table,part,rows,open,field,t,head)
  if(part.ops.includes('values')&&part.field){
    const names=groups(table,rows,part.field).filter(g=>g.name),shownNames=names.slice(0,listedRows),bare=part.field.own&&names.length>shownBeside
    blocks.push(t(`**${many(names.length)}** ${names.length===1?'entry':'different entries'} in ${quote(part.field.name,t)}`,names.length===1?`ערך **אחד** ב${quote(part.field.name,t)}`:`**${many(names.length)}** ערכים שונים ב${quote(part.field.name,t)}`)+(bare?'':': '+both(shownNames.map(g=>literal(g.name)),t)+(names.length>shownNames.length?t(' and more',' ועוד'):''))+'.')
    if(part.where.length)blocks.push(head+'.')
    return [...blocks,...notes(table,rows,open,[],undefined,t,false)]
  }
  const sentences:string[]=[];let listed:Row[]|undefined,few:Row[]|undefined
  // "Total" after "VAT" is more than the list.
  const end=part.ops.includes('sum')&&!part.where.length&&field?footTotal(table,field,part.lines):undefined
  if(part.lines&&!end)return [belowText(table,t,true)]
  // The largest of the credit notes is the one furthest below zero, or the one nearest to it: both are named.
  if(field&&!part.out&&part.where.length&&part.ops.includes('max')!==part.ops.includes('min')&&rows.every(r=>{const n=r.cells[columnOf(table,field).index].number;return !n||n.units<0n}))part={...part,ops:[...part.ops,part.ops.includes('max')?'min':'max']}
  if(part.ops.includes('count')){
    sentences.push(part.where.length?t(`**${many(rows.length)}** of ${many(table.rows.length+asked(table,part.where).length)} rows, where ${conditionsText(part.where,table,t)}.`,`**${many(rows.length)}** מתוך ${many(table.rows.length+asked(table,part.where).length)} שורות, שבהן ${conditionsText(part.where,table,t)}.`):t(`The table has **${many(rows.length)}** rows.`,`בטבלה יש **${many(rows.length)}** שורות.`))
    // "How many chairs": the rows and what stands under quantity are two answers.
    const quantity=part.field?.kind==='number'&&!names(part.field)?[part.field]:s.fields.filter(f=>f.role==='quantity'&&f.kind==='number')
    if(quantity.length===1&&part.where.some(c=>c.kind==='is'&&(c.field.role==='item'||!c.field.role&&c.field.own))){const q=total(table,rows,quantity[0]);sentences.push(t(`Their ${quote(q.column.name,t)} adds up to **${amountText(q.sum,q.column,t)}**.`,`הסכום של ${quote(q.column.name,t)} בשורות האלה הוא **${amountText(q.sum,q.column,t)}**.`))}
  }
  if(part.ops.includes('sum')){
    const x=total(table,rows,field!);column=x.column;x.empty.forEach(r=>empty.set(r.id,r))
    if(end)sentences.push(footText(table,end,t,part.lines?.without?both(part.lines.titles.map(v=>quote(v,t)),t):undefined))
    // Nothing to add up is not 0.00.
    else if(rows.length&&!x.count)sentences.push(t(`No amount stands in ${quote(x.column.name,t)} there.`,`אין שם סכום ב${quote(x.column.name,t)}.`))
    else sentences.push(part.ops.includes('count')?t(`Together that is **${amountText(x.sum,x.column,t)}** (${quote(x.column.name,t)}).`,`ביחד זה **${amountText(x.sum,x.column,t)}** (${quote(x.column.name,t)}).`):
      t(`The sum of ${quote(x.column.name,t)} is **${amountText(x.sum,x.column,t)}**.`,`הסכום של ${quote(x.column.name,t)} הוא **${amountText(x.sum,x.column,t)}**.`))
  }
  if(part.ops.includes('average')){
    const x=average(table,rows,field!);column=x.column;x.empty.forEach(r=>empty.set(r.id,r))
    if(x.value)sentences.push(t(`The average of ${quote(x.column.name,t)} is **${amountText(x.value,x.column,t,x.digits)}**${x.exact?'':', rounded'}.`,`הממוצע של ${quote(x.column.name,t)} הוא **${amountText(x.value,x.column,t,x.digits)}**${x.exact?'':' (מעוגל)'}.`))
  }
  for(const low of [false,true])if(part.ops.includes(low?'min':'max')){
    const n=part.top?.count??1,x=edge(table,rows,field!,low,n);column=x.column
    if(!x.value)continue
    if(!part.top&&part.ops.includes('max')&&part.ops.includes('min')){
      const other=edge(table,rows,field!,!low,1).value
      if(other&&compare(other,x.value)===0){if(low)sentences.push(t(`${quote(x.column.name,t)} is ${rows.length>1?'always ':''}**${amountText(x.value,x.column,t)}**.`,`${quote(x.column.name,t)} הוא ${rows.length>1?'תמיד ':''}**${amountText(x.value,x.column,t)}**.`));continue}
    }
    // Equal amounts at the end come along, so these can be more rows than the question wants.
    const k=x.rows.length,sum=n>1&&k>1?summed(x.rows):undefined;if(sum)few=x.rows
    const named=`${quote(x.column.name,t)}${sum?t(' are together ',' הן ביחד ')+`**${amountText(sum,x.column,t)}**.`:':'}`
    sentences.push(n>1&&k>1?t(`The ${many(k)} rows with the ${low?'smallest':'largest'} `,`${many(k)} השורות עם הערכים ה${low?'קטנים':'גדולים'} ביותר ב`)+named+(k>n?t(` The last ones are equal, so these are ${many(k)} rows and not ${many(n)}.`,` הערכים האחרונים שווים, ולכן אלה ${many(k)} שורות ולא ${many(n)}.`):''):
      t(`The ${low?'smallest':'largest'} ${quote(x.column.name,t)} is **${amountText(x.value,x.column,t)}**.`,`הערך ה${low?'קטן':'גדול'} ביותר ב${quote(x.column.name,t)} הוא **${amountText(x.value,x.column,t)}**.`))
    listed=[...(listed??[]),...x.rows.filter(r=>!listed?.includes(r))]
  }
  const only=part.ops.length===1&&part.ops[0]==='list'
  // "Open" means everything that is not paid, and is one value of this column too.
  const alone=():string[]=>{
    const c=part.where.find(c=>c.kind==='flag'),said=c?.kind==='flag'?(c.yes?c.field.flag!.yes:c.field.flag!.no):[],value=said.length>1?said.find(v=>tidy(c!.text??'').split(' ').some(w=>w.startsWith(tidy(v)))):undefined
    if(!value||part.ops.some(o=>o!=='sum'&&o!=='count'&&o!=='list'))return []
    const own=rows.filter(r=>sameName(cellText(r,c!.field.index))===sameName(value)),sum=own.length&&field?summed(own):undefined
    return !own.length||own.length===rows.length?[]:[t(`${quote(value,t)} alone: **${many(own.length)}** ${own.length===1?'row':'rows'}`,`רק ${quote(value,t)}: ${own.length===1?'שורה **אחת**':`**${many(own.length)}** שורות`}`)+(sum&&column?t(', together ',', ביחד ')+`**${amountText(sum,column,t)}**`:'')+'.']
  }
  if(only)sentences.push(head+'.')
  else if(!part.ops.includes('count')&&!(end&&part.ops.length===1)){
    const edges=part.ops.every(o=>o==='max'||o==='min'),one=table.rows.length===1
    sentences.push(t(part.where.length?`That is ${edges&&rows.length>1?'among ':''}${counted}.`:`${head} ${one?'was':'were'} ${edges?'compared':'counted'}.`,(edges?one?'נבדקה ':'נבדקו ':one?'נספרה ':'נספרו ')+counted+'.'))
  }
  if(!listed&&(part.ops.includes('list')||part.where.length&&!part.where.every(c=>c.kind==='days')&&rows.length<=shownBeside&&!only&&part.ops.some(o=>o==='sum')))listed=rows
  blocks.push([sentences.join(' ')+(only?together(rows):''),...alone()].join(' '))
  if(listed)blocks.push(rowsText(table,listed,part,field,t))
  return [...blocks,...notes(table,few??rows,open,[...empty.values()],column,t,!!few||!part.ops.every(o=>o==='max'||o==='min'),false,!!end&&part.ops.length===1)]
}
function groupText(table:Table,part:Part,rows:Row[],open:Map<Field,Row[]>,field:Field|undefined,t:Say,head:string){
  const s=shapeOf(table),by=part.by!,name=columnOf(table,by).name,unit=part.every&&{month:t('month','חודש'),quarter:t('quarter','רבעון'),year:t('year','שנה'),day:t('day','יום')}[part.every],per=unit?`${unit} (${quote(name,t)})`:quote(name,t),asked=(['sum','average','max','min'] as const).filter(o=>part.ops.includes(o)),mains=part.spread?['sum' as const]:asked,main=mains[0]
  // Each currency has its own sum. Nothing is added or compared across them.
  const coins=by.role==='currency'&&!!field&&main==='sum',apart=coins||(s.sides??s.undone)?.field===by
  if(coins&&(part.top||part.spread))total(table,rows,field!)
  const found=groups(table,rows,by,part.every).map(g=>{
    const values=mains.map(o=>o==='sum'?total(table,g.rows,field!).sum:o==='average'?average(table,g.rows,field!).value:edge(table,g.rows,field!,o==='min').value)
    return {...g,values,number:main?values[0]:exact(g.rows.length)}
  })
  const column=field&&main?columnOf(table,field):undefined
  found.sort((a,b)=>part.every?(a.from??0)-(b.from??0):a.number&&b.number?compare(b.number,a.number)*(part.top?.low?-1:1):a.number?-1:1)
  const title=(g:{name:string})=>g.name?part.every?periodText(g.name,part.every,t):literal(g.name):t('(empty)','(ריק)')
  const what=column?quote(column.name,t):'',lines:string[]=[]
  const caption=!main?t(`The number of rows per ${per}`,`מספר השורות לפי ${per}`):mains.length>1?
    t(`The ${both(mains.map((o,i)=>(i?'the ':'')+{sum:'sum',average:'average',max:'largest value',min:'smallest value'}[o]),t)} of ${what} per ${per}`,`${both(mains.map(o=>({sum:'הסכום',average:'הממוצע',max:'הערך הגדול ביותר',min:'הערך הקטן ביותר'})[o]),t)} של ${what} לפי ${per}`):
    main==='average'?t(`The average of ${what} per ${per}`,`הממוצע של ${what} לפי ${per}`):main==='sum'?t(`The sum of ${what} per ${per}`,`הסכום של ${what} לפי ${per}`):
    t(`The ${main==='min'?'smallest':'largest'} ${what} per ${per}`,`הערך ה${main==='min'?'קטן':'גדול'} ביותר ב${what} לפי ${per}`)
  const value=(x:Exact|undefined,o:typeof main|undefined=main)=>x?column?amountText(x,column,t,o==='average'?Math.max(column.digits,2):undefined).replace(/[\u2066\u2069]/gu,''):many(Number(x.units)):''
  if(part.top){
    const top=part.top,ends=[!!top.low,...(top.both?[!top.low]:[])].flatMap(low=>{
      const sorted=[...found].filter(g=>g.number&&g.name).sort((a,b)=>compare(b.number!,a.number!)*(low?-1:1)),edgeValue=sorted[Math.min(top.count,sorted.length)-1]?.number
      const first=sorted.filter((g,i)=>i<top.count||edgeValue&&compare(g.number!,edgeValue)===0)
      return first.length?[both(first.map(g=>`**${title(g)}**: ${column?minusSafe(value(g.number),t):t(value(g.number)+(g.rows.length===1?' row':' rows'),value(g.number)+' שורות')}`),t)+(main==='average'?t(' on average',' בממוצע'):'')+t(low!==!!part.out?' (the least)':' (the most)',low!==!!part.out?' (הכי מעט)':' (הכי הרבה)')+'.']:[]
    })
    if(ends.length)lines.push(ends.join(' '))
  }
  if(part.over){
    const hits=found.filter(g=>g.number&&g.name&&part.over!.every(c=>within(g.number!,c))),limits=both(part.over.map(c=>conditionText(c,table,t,main==='average'?t(`the average of ${what}`,`הממוצע של ${what}`):t(`the sum of ${what}`,`הסכום של ${what}`))),t)
    lines.push(hits.length?t(`Where ${limits}: `,`כאשר ${limits}: `)+both(hits.slice(0,listedRows).map(g=>`**${title(g)}** (${minusSafe(value(g.number),t)})`),t)+'.':t(`There is no ${unit??quote(name,t)} where ${limits}.`,`אין ${unit??quote(name,t)} שבו ${limits}.`))
  }
  if(part.spread&&field){
    const counts=found.filter(g=>g.name),all=counts.flatMap(g=>g.rows),x=total(table,all,field),n=counts.length,rounded=divide(x.sum,n,Math.max(x.column.digits,2)),exactly=compare(times(rounded,exact(n)),x.sum)===0
    const unit={month:n===1?t('month','חודש'):t('months','חודשים'),quarter:n===1?t('quarter','רבעון'):t('quarters','רבעונים'),year:n===1?t('year','שנה'):t('years','שנים'),day:n===1?t('day','יום'):t('days','ימים')}[part.spread],gaps=part.every&&part.every!=='day'&&spanLength(counts.map(g=>Number(g.name)),part.every)!==n
    if(n)lines.push(t(`On average that is **${amountText(rounded,x.column,t,Math.max(x.column.digits,2))}** per ${part.spread}: ${amountText(x.sum,x.column,t)} in ${many(n)} ${unit}${gaps||part.every==='day'?' that have rows':''}${exactly?'':', rounded'}.`,
      `בממוצע זה **${amountText(rounded,x.column,t,Math.max(x.column.digits,2))}** ל${{month:'חודש',quarter:'רבעון',year:'שנה',day:'יום'}[part.spread]}: ${amountText(x.sum,x.column,t)} ב-${many(n)} ${unit}${gaps||part.every==='day'?' שיש בהם שורות':''}${exactly?'':' (מעוגל)'}.`))
  }
  lines.push(caption+':')
  const table_=found.slice(0,listedRows).map(g=>[title(g),...g.values.map((v,i)=>value(v,mains[i])),many(g.rows.length)])
  let empty:Row[]=[]
  if(column&&main==='sum'&&!apart){const all=total(table,rows,field!);empty=all.empty;table_.push([t('**together**','**ביחד**'),...mains.map(o=>o==='sum'?'**'+value(all.sum)+'**':''),'**'+many(rows.length)+'**'])}
  else if(!main)table_.push([t('**together**','**ביחד**'),'**'+many(rows.length)+'**'])
  const header=[unit??literal(name),...mains.map(o=>o==='sum'?literal(column!.name):o==='average'?t('average','ממוצע'):o==='min'?t('smallest','הקטן ביותר'):t('largest','הגדול ביותר')),t('rows','שורות')]
  return [lines.join('\n\n'),grid(header,table_),...(found.length>listedRows?[t(`The first ${listedRows} of ${many(found.length)} are shown.`,`מוצגים ${listedRows} הראשונים מתוך ${many(found.length)}.`)]:[]),
    part.where.length?t('That is ','נספרו ')+head[0].toLowerCase()+head.slice(1)+'.':t(`${head} were counted.`,`נספרו ${head}.`),...notes(table,rows,open,empty,column,t,true,apart)]
}

/** How many months, quarters or years lie between the first and the last one. */
const spanLength=(list:number[],every:string)=>{const at=(n:number)=>every==='month'?Math.floor(n/100)*12+n%100:every==='quarter'?Math.floor(n/10)*4+n%10:n;return at(Math.max(...list))-at(Math.min(...list))+1}

/** What is wrong with the table, and exactly what was looked for. */
const ruleText=(r:ReturnType<typeof rules>[number],t:Say)=>r.parts.map(c=>quote(c.name,t)).join(r.product?' × ':' + ')
/** What the check finds, one line for each thing. */
export function checkLines(table:Table,t:Say):string[]{
  const s=shapeOf(table),lines:string[]=[],id=rowName(s),doubled=twice(table),n=(x:Exact,c:Column)=>amountText(x,c,t)
  for(const d of doubled){
    const rows=both(d.rows.map(r=>String(r.id)),t),times=d.rows.length===2?t('twice','פעמיים'):t(many(d.rows.length)+' times',many(d.rows.length)+' פעמים')
    lines.push(t(`${quote(d.name,t)} is in the table ${times} (rows ${rows}), ${d.same?'with the same values':'with different values'}.`,`${quote(d.name,t)} מופיע בטבלה ${times} (שורות ${rows}), ${d.same?'עם אותם ערכים':'עם ערכים שונים'}.`))
  }
  for(const {before,row} of equals(table))lines.push(t(`Rows ${before.id} and ${row.id} are the same.`,`שורות ${before.id} ו-${row.id} זהות.`))
  for(const r of rules(table))for(const w of r.wrong)lines.push(t(`Row ${w.row.id}${id?` (${label(w.row,s,t)})`:''} does not add up: ${ruleText(r,t)} is ${n(w.value,r.result)}, but ${quote(r.result.name,t)} says ${n(w.row.cells[r.result.index].number!,r.result)}.`,
    `שורה ${w.row.id}${id?` (${label(w.row,s,t)})`:''} לא מסתדרת: ${ruleText(r,t)} הוא ${n(w.value,r.result)}, אבל ב${quote(r.result.name,t)} כתוב ${n(w.row.cells[r.result.index].number!,r.result)}.`))
  for(const h of holes(table))lines.push(t(`${quote(h.column.name,t)} is empty in ${many(h.rows.length)} ${h.rows.length===1?'row':'rows'}: ${labels(h.rows,s,t)}.`,h.rows.length===1?`${quote(h.column.name,t)} ריק בשורה אחת: ${labels(h.rows,s,t)}.`:`${quote(h.column.name,t)} ריק ב-${many(h.rows.length)} שורות: ${labels(h.rows,s,t)}.`))
  for(const c of table.columns){
    if(c.unclear)lines.push(t(`The ${c.unclear==='date'?'dates':'numbers'} in ${quote(c.name,t)} can be read in two ways.`,`אפשר לקרוא את ${c.unclear==='date'?'התאריכים':'המספרים'} ב${quote(c.name,t)} בשתי דרכים.`))
    if(c.odd.length)lines.push(t(`${quote(c.name,t)} has something else than a ${c.kind==='date'?'date':'number'} in ${c.odd.length===1?'row':'rows'} ${both(c.odd.slice(0,12).map(String),t)}${c.odd.length>12?t(' and more',' ועוד'):''}.`,`ב${quote(c.name,t)} יש ${c.odd.length===1?'שורה':'שורות'} בלי ${c.kind==='date'?'תאריך':'מספר'} שאפשר לקרוא: ${both(c.odd.slice(0,12).map(String),t)}${c.odd.length>12?' ועוד':''}.`))
    if(c.unsaved.length)lines.push(t(`${quote(c.name,t)} has formulas without a saved result.`,`ב${quote(c.name,t)} יש נוסחאות בלי תוצאה שמורה.`))
  }
  const main=mainAmount(s),end=main&&!table.columns.some(c=>c.index===main.index&&(c.unclear||c.odd.length||c.unsaved.length))?footTotal(table,main):undefined
  if(end&&!end.fits)lines.push(footText(table,end,t))
  for(const w of written(table))lines.push(t(`Row ${w.row.id} says ${n(w.value,w.column)} for ${quote(w.column.name,t)}, but the rows add up to ${n(w.sum,w.column)}.`,`בשורה ${w.row.id} כתוב ${n(w.value,w.column)} ב${quote(w.column.name,t)}, אבל סכום השורות הוא ${n(w.sum,w.column)}.`))
  for(const x of spellings(table).slice(0,8))lines.push(t(`${quote(x.field.name,t)} writes the same name in several ways: ${both(x.values.map(v=>quote(v,t)),t)}.`,`ב${quote(x.field.name,t)} אותו שם כתוב בכמה צורות: ${both(x.values.map(v=>quote(v,t)),t)}.`))
  return lines
}
export function checkText(table:Table,t:Say){
  if(table.gap)throw new Trouble('gap','',[],table.gap)
  const id=rowName(shapeOf(table)),found=rules(table),lines=checkLines(table,t)
  const checks=[...(id?[t(`numbers in ${quote(id.name,t)} that are there more than once`,`מספרים שחוזרים ב${quote(id.name,t)}`)]:[]),t('equal rows','שורות זהות'),...found.map(r=>t('whether ','האם ')+ruleText(r,t)+t(' gives ',' שווה ל')+quote(r.result.name,t)),
    t('empty cells','תאים ריקים'),t('numbers and dates that cannot be read','מספרים ותאריכים שאי אפשר לקרוא'),...(table.sums.length?[t('the sums in the table','הסיכומים שבטבלה')]:[]),t('names with several spellings','שמות שכתובים בכמה צורות')]
  const shownLines=lines.slice(0,40),more=lines.length-shownLines.length,rest=(table.below??[]).filter(r=>!addsUp(titleOf(r))),open=both(rest.map(r=>quote(titleOf(r),t)),t)
  return [lines.length?t(`I found ${lines.length===1?'one thing':many(lines.length)+' things'}:`,lines.length===1?'מצאתי דבר אחד:':`מצאתי ${many(lines.length)} דברים:`)+'\n\n'+shownLines.map(l=>'- '+l).join('\n')+(more?'\n- '+t(many(more)+' more','עוד '+many(more)):''):
    t('I found nothing in the checks that I can do here.','לא מצאתי דבר בבדיקות שאני יכול לעשות כאן.'),
    t(`I looked for ${both(checks,t)} in ${table.rows.length===1?'the one row':'all '+many(table.rows.length)+' rows'}. I did not check anything else, for example whether an amount is right${rest.length?` or whether ${open} ${rest.length===1?'fits':'fit'}`:''}.`,`חיפשתי ${both(checks,t)}, ב${table.rows.length===1?'שורה היחידה':'כל '+many(table.rows.length)+' השורות'}. לא בדקתי שום דבר אחר, למשל אם סכום מסוים נכון${rest.length?` או אם ${open} ${rest.length===1?'מתאים':'מתאימים'}`:''}.`)].join('\n\n')
}
function overview(table:Table,t:Say):string[]{
  const s=shapeOf(table),main=mainAmount(s),day=mainDate(s),paid=payment(s),lines=[t(`The table has **${many(table.rows.length)}** rows with ${both(table.columns.map(c=>quote(c.name,t)),t)}.`,`בטבלה יש **${many(table.rows.length)}** שורות עם העמודות ${both(table.columns.map(c=>quote(c.name,t)),t)}.`)]
  const days=day?table.rows.flatMap(r=>r.cells[day.index].days??[]):[],from=days.reduce((n,d)=>Math.min(n,d.from),Infinity),to=days.reduce((n,d)=>Math.max(n,d.to),0)
  if(days.length&&!columnOf(table,day!).unclear)lines.push(t(`${quote(day!.name,t)} goes from ${dayText(from,t)} to ${dayText(to,t)}.`,`${quote(day!.name,t)}: מ-${dayText(from,t)} עד ${dayText(to,t)}.`))
  if(main)for(const where of [[],...(paid?[[{kind:'flag',field:paid,yes:true}],[{kind:'flag',field:paid,yes:false}]]:[])] as Condition[][]){
    const {rows}=choose(table,where)
    if(rows.length){const x=total(table,rows,main);lines.push(t(`The sum of ${quote(x.column.name,t)} is **${amountText(x.sum,x.column,t)}** in ${countedText(rows.length,table,where,t)}.`,`הסכום של ${quote(x.column.name,t)} הוא **${amountText(x.sum,x.column,t)}**, ${countedText(rows.length,table,where,t)}.`))}
  }
  if(footLines(table).length)lines.push(belowText(table,t))
  return lines
}

/** The name of a table: its sheet or its file, and its columns when another table stands beside it. */
export const place=(table:Table,t:Say)=>(table.sheet??table.file)+(table.part?t(` (columns ${table.part.join(' to ')})`,` (עמודות ${table.part.join(' עד ')})`):'')
/** One sentence about why there is no number, and one about what works. */
export function troubleText(e:Trouble,table:Table,t:Say){
  const rows=both(e.rows.slice(0,8).map(String),t)+(e.rows.length>8?t(' and more',' ועוד'):''),c=quote(e.column,t),where=e.rows.length===1?t('row ','בשורה '):t('rows ','בשורות ')
  const analyze=t(' The button “Analyze data” below the text field reads the whole file.',' הכפתור ״ניתוח נתונים״ מתחת לשדה הכתיבה קורא את הקובץ כולו.')
  if(e.why==='gap'){
    const g=e.gap!
    return (g.why==='rows'?g.from===g.to?t(`Row ${g.from} of ${quote(place(table,t),t)} is empty or hidden and is not in this attachment, so I did not calculate anything.`,`שורה ${g.from} ב${quote(place(table,t),t)} ריקה או מוסתרת ואינה בקובץ המצורף, ולכן לא חישבתי דבר.`):
      t(`Rows ${g.from} to ${g.to} of ${quote(place(table,t),t)} are empty or hidden and are not in this attachment, so I did not calculate anything.`,`שורות ${g.from} עד ${g.to} ב${quote(place(table,t),t)} ריקות או מוסתרות ואינן בקובץ המצורף, ולכן לא חישבתי דבר.`):
      g.why==='tables'?t(`From row ${g.row} on there seems to be a second table in ${quote(place(table,t),t)}, so I did not calculate anything.`,`נראה שבשורה ${g.row} ב${quote(place(table,t),t)} מתחילה טבלה נוספת, ולכן לא חישבתי דבר.`):
      g.why==='size'?t('This table has more columns than I can calculate with here.','בטבלה הזאת יש יותר עמודות ממה שאפשר לחשב כאן.'):
      t(`I cannot tell the columns of ${quote(place(table,t),t)} for certain${g.why==='columns'&&g.row?` (row ${g.row} has more cells than the header)`:''}, so I did not calculate anything.`,`אי אפשר לזהות בוודאות את העמודות של ${quote(place(table,t),t)}${g.why==='columns'&&g.row?` (בשורה ${g.row} יש יותר תאים מבכותרת)`:''}, ולכן לא חישבתי דבר.`))+analyze
  }
  if(e.why==='number'||e.why==='date')return t(`I did not calculate this: ${c} has no readable ${e.why==='date'?'date':'number'} in ${where}${rows}.`,`לא חישבתי: ב${c} אין ${e.why==='date'?'תאריך':'מספר'} שאפשר לקרוא ${where}${rows}.`)
  if(e.why==='coarse')return t(`I did not calculate this: the date in ${c} is not exact enough for that in ${where}${rows}.`,`לא חישבתי: התאריך ב${c} לא מדויק מספיק בשביל זה ${where}${rows}.`)
  if(e.why==='unsaved')return t(`I did not calculate this: ${c} has a formula without a saved result in ${where}${rows}. Open the file once in Excel, save it and attach it again.`,`לא חישבתי: ב${c} יש נוסחה בלי תוצאה שמורה ${where}${rows}. פתחו את הקובץ באקסל, שמרו אותו וצרפו אותו שוב.`)
  if(e.why==='currency'){
    const apart=shapeOf(table).fields.find(f=>f.role==='currency'&&f.name===e.column)
    return t(`I did not add these up: ${c} holds several currencies.`,`לא חיברתי את הסכומים: ב${c} יש כמה מטבעות.`)+(apart?t(` You can ask, for example: “How much per ${literal(apart.name)}?”`,` אפשר לשאול למשל: ״כמה לכל ${literal(apart.name)}?״`):'')
  }
  if(e.why==='running'){
    const last=table.rows.find(r=>r.id===e.rows[0])!,column=table.columns.find(x=>x.name===e.column)!
    return t(`${c} goes on from row to row, so its sum says nothing. The last one is **${shown(last,column,t)}** (row ${last.id}).`,`${c} ממשיכה משורה לשורה, ולכן הסכום שלה לא אומר דבר. האחרונה היא **${minusSafe(shown(last,column,t),t)}** (שורה ${last.id}).`)
  }
  if(e.why==='percent')return t(`${c} holds percentages. I can say their average, smallest and largest, but not a sum.`,`ב${c} יש אחוזים. אפשר לתת ממוצע, ערך קטן וערך גדול, אבל לא סכום.`)
  return e.column?t(`I did not calculate this: the values in ${c} can be read in two ways.`,`לא חישבתי: אפשר לקרוא את הערכים ב${c} בשתי דרכים.`):t('I cannot tell which column holds the amounts.','אי אפשר לדעת באיזו עמודה נמצאים הסכומים.')+sumsToAsk(table,t)
}
/** Two questions about sums that this table can answer. */
function sumsToAsk(table:Table,t:Say,among:string[]=[]){
  const all=addable(shapeOf(table)),some=all.filter(f=>among.includes(f.name)),list=either((some.length?some:all).slice(0,3).map(f=>t(`“What is the sum of ${literal(f.name)}?”`,`״מה הסכום של ${literal(f.name)}?״`)),t)
  return list&&t(` You can ask, for example: ${list}`,` אפשר לשאול למשל: ${list}`)
}
export function examples(table:Table,t:Say){
  const s=shapeOf(table),main=mainAmount(s)??amounts(s)[0],by=party(s)??s.fields.find(f=>f.kind==='text'&&!f.own&&!f.flag&&f.values.length>1&&f.role!=='note'),list:string[]=[]
  const named=mainAmount(s)?'':' '+literal(main?.name??'')
  if(main&&by)list.push(t(`How much${named} per ${literal(by.name)}?`,`כמה${named} לכל ${literal(by.name)}?`))
  if(payment(s))list.push(t('How much is not paid yet?','כמה עוד לא שולם?'))
  if(main&&!list.length)list.push(t(`What is the sum of ${literal(main.name)}?`,`מה הסכום של ${literal(main.name)}?`))
  return either(list.map(x=>t('“','״')+x+t('”','״')),t)
}
export function doubtText(d:Doubt,t:Say,table?:Table){
  const list=either(d.choices.slice(0,8).map(x=>quote(x,t)),t)
  if(d.why==='name'&&d.choices.length===1)return t(`Do you mean ${list}? Please ask with this name.`,`הכוונה ל${list}? שאלו עם השם הזה.`)
  if(d.why==='name')return t(`Which one do you mean: ${list}?`,`למה הכוונה: ${list}?`)
  if(d.why==='year')return d.choices.length?t(`The table has more than one year. Which one do you mean: ${list}?`,`בטבלה יש יותר משנה אחת. לאיזו שנה הכוונה: ${list}?`):t('Please name the year as well.','כתבו גם את השנה.')
  if(d.why==='partly')return t(`${quote(d.choices[1],t)} holds amounts, not yes or no, so I cannot tell which rows are open. You can ask for the sum of ${quote(d.choices[0],t)} and for the sum of ${quote(d.choices[1],t)}.`,`ב${quote(d.choices[1],t)} יש סכומים ולא כן או לא, ולכן אי אפשר לדעת אילו שורות פתוחות. אפשר לשאול על הסכום של ${quote(d.choices[0],t)} ועל הסכום של ${quote(d.choices[1],t)}.`)
  if(d.why==='paid'&&table&&shapeOf(table).closing)return t('No column of this table says what is paid. ','אין בטבלה הזאת עמודה שאומרת מה שולם. ')+belowText(table,t,true)
  if(d.why==='paid')return t('This table has no column that says what is paid, so I cannot tell.','אין בטבלה הזאת עמודה שאומרת מה שולם, ולכן אי אפשר לדעת.')
  if(d.why==='day')return t(`${list} can be read in two ways. Please write the month as a word.`,`אפשר לקרוא את ${list} בשתי דרכים. כתבו את החודש במילה.`)
  if(d.why==='sides')return t('Some amounts in this table are below zero, and I cannot tell whether these are costs or corrections. You can ask for the total, or for the sum of the amounts below zero.','חלק מהסכומים בטבלה הזאת הם מתחת לאפס, ואי אפשר לדעת אם אלה הוצאות או תיקונים. אפשר לשאול על הסכום הכולל, או על סכום השורות שמתחת לאפס.')
  if(d.why==='spent'||d.why==='earned')return (d.why==='spent'?t('No column of this table says what was spent.','אין בטבלה הזאת עמודה שאומרת כמה כסף יצא.'):t('No column of this table says what was earned.','אין בטבלה הזאת עמודה שאומרת כמה כסף נכנס.'))+(table?sumsToAsk(table,t,d.choices):'')
  if(d.why==='before')return t('Please ask for one of them at a time.','שאלו על כל אחד מהם בנפרד.')
  return list?t(`Which column do you mean: ${list}?`,`לאיזו עמודה הכוונה: ${list}?`):t('I cannot tell which column you mean.','אי אפשר לדעת לאיזו עמודה הכוונה.')
}
/** Words that were not understood, and an example that works with this table. */
export function leftText(left:string[],table:Table,t:Say){
  const said=both(left.slice(0,6).map(w=>quote(w,t)),t),titles=footLines(table).flatMap(r=>words(titleOf(r))),near=left.flatMap(words).some(w=>w.length>1&&titles.some(x=>x===w||'ה'+x===w))
  return t(`I did not understand ${said} here, so I did not calculate anything. `,`לא הבנתי כאן את ${said}, ולכן לא חישבתי דבר. `)+(near?belowText(table,t,true):t('You can ask, for example: ','אפשר לשאול למשל: ')+examples(table,t))
}

export function answerPart(table:Table,part:Part,t:Say):string{
  const text=partText(table,part,t).join('\n\n')
  if(!part.again)return text
  // The question before had a condition: of those rows, or of all?
  return partText(table,{...part,where:part.again,again:undefined},t).join('\n\n')+'\n\n'+t('Without this condition:','בלי התנאי הזה:')+'\n\n'+text
}
const tablesIn=(m:Message|undefined)=>(m?.attachments??[]).filter(isTable).flatMap(readTables)
/** The latest message with a table, when nothing else was attached after it. */
export function tableSource(messages:Message[]):number{
  for(let i=messages.length-1;i>=0;i--)if(messages[i].role==='user'&&messages[i].attachments?.length)return messages[i].attachments!.some(isTable)?i:-1
  return -1
}
type Read={table:Table,reading:Reading}
/** What the last message asks of each table, with "that" and "and Tom?" understood from the messages before. */
export function readMessages(messages:Message[],from:number,now=new Date()):Read[]{
  return tablesIn(messages[from]).map(table=>{
    let before:Part|undefined,reading:Reading|undefined
    for(const m of messages.slice(from).filter(m=>m.role==='user')){
      reading=readQuestion(m.content,shapeOf(table),before,now)
      const last=reading.parts.filter(p=>!p.ops.includes('check')).at(-1)
      if(last&&!reading.left.length&&!reading.doubt)before={...last,again:undefined}
    }
    return {table,reading:reading!}
  })
}
// A text, an explanation, a file or a change is work for the model or another part of the app.
const task=/(?<![\p{L}\p{N}])(?:writ(?:e|ing)|letter|e-?mail|mail|message|draft|translat\p{L}+|explain|why|describe|reply|report|pdf|word|docx|presentation|slides?|creat(?:e|ing)|prepar(?:e|ing)|suggest\p{L}*|recommend\p{L}*|advi[cs]e|(?<!how much )should|tell (?:my|our|the|his|her|him|them) |(?:in|with) (?:one|two|three|four|five|six|seven|eight|nine|ten|a few|a couple of|\d+) (?:short |simple )?(?:sentences?|words|paragraphs?|lines|(?:bullet )?points|bullets)|compare (?:\S+ ){0,3}(?:tables|files|sheets|lists)|ideas?|opinion|think|how (?:can|do|to|could)|mean(?:s|ing)?|rewrite|text|poem|charts?|graphs?|plot|draw|diagram|picture|convert|export|save|remove|delete|change|replace|sort|format|fix|repair|correct the|update|edit|insert|rename|add (?:a|an|another|the|new|one|two) |set the|build|app|website|page|dashboard)(?![\p{L}\p{N}])|(?<!\p{L})[ושהבלמכ]{0,3}(?:ת?כתו?ב(?:י|ו)?|לכתוב|מכתב(?:ים)?|מייל|אימייל|הודע(?:ה|ת)|ת?נסח(?:י)?|לנסח|טיוטה|ת?תרגמ?ם?(?:י)?|לתרגם|תרגום|הסבר|ת?סבירי?|תסביר|תסבירי|להסביר|למה|מדוע|תאר|תארי|תתאר|דוח|מסמך|וורד|תכינ?ן?(?:י)?|הכן|הכיני|הכינו|להכין|צור|תיצור|תצור|ליצור|המל(?:ץ|צה|צות)|תמליץ|כדאי|רעיו(?:ן|נות)|תגידי? ל|ת?ספרי? ל|ב(?:משפט|פסקה|שורה)(?: אחד| אחת)?|ב-?(?:שני|שתי|שלושה|שלוש|ארבעה?|חמישה|חמש|שישה|שש|שבעה?|שמונה|תשעה?|עשרה?|כמה|מספר|\d+) (?:משפטים|מילים|פסקאות|שורות|נקודות|סעיפים)|במילים פשוטות|ת?שווה? (?:\S+ ){0,3}(?:הטבלאות|הקבצים|הגיליונות|הרשימות)|דעתך|איך|כיצד|גרף|תרשים|דיאגרמה|ציור|תצייר|ציירי?|המר|להמיר|ייצא|לייצא|שמור|תשמור|לשמור|מחק|תמחק|תמחקי|למחוק|שנה את|תשנה|תשני|לשנות|החלף|תחליף|להחליף|מיין|תמיין|למיין|תקן|תתקן|תתקני|לתקן|עדכן|תעדכן|לעדכן|הוסף|תוסיף|תוסיפי|להוסיף|הכנס|תכניס|אפליקציה|אתר|דף|מצגת)(?!\p{L})/iu
export const otherWork=(text:string)=>task.test(text)
/** "Make a list of the jobs with the total at the end" is a text too, when the program cannot answer it completely. */
const listing=/(?<!\p{L})(?:(?:make|give|put|compile)(?: (?:me|us))?(?: together)? an?(?: [\p{L}-]+){0,3} (?:list|table|overview|summary|checklist|breakdown)|list (?:all|the|every|each|my|our)|bullets?|bullet points)(?!\p{L})|(?<!\p{L})(?:ת?עש(?:ה|י|ו)(?: לי| לנו)? (?:רשימה|טבלה|סיכום|סקירה|פירוט)|ת?רשום|ת?רשמ[יו]|בנקודות)(?!\p{L})/iu

/** Answers a question about the attached table. Nothing when the message asks for something else. */
export function tableTurn(messages:Message[],locale:Locale,now=new Date()):{content:string}|undefined{
  const last=messages.at(-1),from=tableSource(messages)
  // "Give me an Excel with the open invoices" asks for a file, not for an answer.
  if(last?.role!=='user'||from<0||last.datasets?.length||last.mode==='build'||last.content.length>4000||last.mode!=='chat'&&officeIntent(last.content))return
  const t=say(locale),read=readMessages(messages,from,now),here=from===messages.length-1
  // With a contract in the same message, what is not understood here can be about the contract, and "what is in these files" is about both.
  const beside=messages[from].attachments!.some(f=>!isTable(f))
  const complete=read.filter(r=>r.reading.parts.length&&!r.reading.left.length&&!r.reading.doubt&&!(beside&&r.reading.parts.every(p=>p.ops.includes('overview'))))
  const answer=({table,reading}:Read)=>{
    try{return reading.parts.map(p=>answerPart(table,p,t)).join('\n\n')}
    catch(e){if(!(e instanceof Trouble))throw e;return troubleText(e,table,t)}
  }
  const noChart=t('I cannot draw a chart from an attached table. The button “Analyze data” below the text field shows figures like these as a chart.','אי אפשר לצייר כאן תרשים מטבלה מצורפת. הכפתור ״ניתוח נתונים״ מתחת לשדה הכתיבה מציג מספרים כאלה כתרשים.')
  if(complete.length){
    const drawn=complete[0].reading.chart?'\n\n'+noChart:''
    if(read.length===1)return {content:answer(complete[0])+drawn}
    // A sheet of notes has nothing to add up.
    const holding=complete.filter(r=>r.table.gap||amounts(shapeOf(r.table)).length),told=complete.some(r=>r.reading.parts.some(p=>p.ops.includes('sum')))&&holding.length?holding:complete
    return {content:told.map(r=>'**'+literal(place(r.table,t))+'**\n\n'+answer(r)).join('\n\n')+(told.length>1?'\n\n'+t('These tables stand on their own. I did not add them together.','אלה טבלאות נפרדות. לא חיברתי אותן יחד.'):'')+drawn}
  }
  // Something was not understood. A question for a number gets no number, everything else goes on to the model.
  const [nearest]=[...read].sort((a,b)=>a.reading.left.length-b.reading.left.length)
  // "And how much did we spend?" names nothing of the table, and is still about it.
  const ours=!!nearest&&!nearest.reading.left.length&&['spent','earned'].includes(nearest.reading.doubt?.why??'')
  if(!nearest?.reading.asks||beside||(otherWork(last.content)||listing.test(last.content))&&!nearest.reading.chart||!here&&!nearest.reading.about&&!ours)return
  const {table,reading}=nearest
  // "How many days do I have to pay an invoice in Germany?" says nothing about this table.
  if(!here&&reading.left.length>1&&!tokens(last.content,shapeOf(table),now).some(x=>x.kind==='name'||x.kind==='column'||x.kind==='time'||x.kind==='rows'&&(x.the||x.many)))return
  if(table.gap)return {content:troubleText(new Trouble('gap','',[],table.gap),table,t)}
  return {content:reading.left.length?leftText(reading.left,table,t):reading.doubt?doubtText(reading.doubt,t,table):noChart}
}
