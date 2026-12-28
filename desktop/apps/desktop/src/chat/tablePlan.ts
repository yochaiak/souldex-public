// Compares what a model plans for "Analyze data" with the question: which rows, what is calculated, of which
// column and per what. The model can lose a condition, and then the sum of all rows looks like the answer.
import type {DataPlan,DataTable} from './dataTypes'
import {monthDays,type Exact} from './tableRead'
import {flagOf,mainAmount,mainDate,maybeAmounts,repeats,roleOf,rowNouns,sayers,saysKind,sidesOf,tidy,twofold,twoWays,undoneOf,words,type Field,type Shape} from './tableWords'
import {codeOf,currencyWord,inCurrency,maybeName,readQuestion,tokens,traded,type Condition,type Part,type Reading} from './tableQuestion'

type Filter=DataPlan['filters'][number]
type Metric=DataPlan['metrics'][number]
/** One small query of the same table: these filters, per this column. */
export type Look=(filters:Filter[],group:string[],metrics:Metric[])=>Promise<{rows:(string|null)[][],matched:string,limited:boolean}>
export type Gap={
  /** The words of the question that the plan leaves out. Empty when it has a condition too many. */
  words:string[],
  /** For the model: what the request asks for, in the form of a plan. */
  hint:string,
  /** The numbers may be right. The answer only says that these words chose no rows. */
  aside?:boolean,
  /** The question also asks what is wrong in the table, and a query does not look for that. */
  unchecked?:boolean}

/** In larger tables nobody waits for a list of all names. Words that look like a name still count there. */
const lookedUp=500_000
const every:Metric={op:'count',column:'*',other:''}
const numeric=/^(?:U?(?:TINY|SMALL|BIG|HUGE)?INT(?:EGER)?|DECIMAL|NUMERIC|DOUBLE|REAL|FLOAT)/iu,dated=/^(?:DATE|TIMESTAMP)/iu
const speaksOfPaying=/(?<!\p{L})(?:pa(?:y|id|yed|ys|yment)|unpaid|ow(?:e|es|ed|ing)|due|open|outstanding|settled?|debts?|pending)(?!\p{L})|שול[מם]|שילמ|שילם|משלמ|משלם|לשלם|נפרע|חייב|חוב|פתוח|ממתי[נן]/iu
const inOrOut=/(?<!\p{L})(?:spen[dt]\p{L}*|expens\p{L}*|outgoings?|withdraw\p{L}*|incomes?|earn\p{L}*|receiv\p{L}*|deposits?|incoming|revenues?|(?:came|comes?|coming|went|goes?|going|gone|got|took) (?:in|out))(?!\p{L})|הוצא|הוציא|הכנס|קיבל|הפקד|משיכ|יצא|נכנס/iu
const yearly=(name:string)=>/^(?:year|yr|שנה|שנת)$/iu.test(tidy(name))
const iso=(n:number)=>`${Math.floor(n/10000)}-${String(Math.floor(n/100)%100).padStart(2,'0')}-${String(n%100).padStart(2,'0')}`
const plainNumber=(x:Exact)=>{const s=(x.units<0n?-x.units:x.units).toString().padStart(x.scale+1,'0');return (x.units<0n?'-':'')+(x.scale?s.slice(0,-x.scale)+'.'+s.slice(-x.scale):s)}
const same=(a:string,b:string)=>a.replace(/["\s]/gu,'').toLowerCase()===b.replace(/["\s]/gu,'').toLowerCase()

/** "₪100", "100USD" and ש״ח with a space and without its marks, as the reader takes them. */
const apart=(s:string)=>s.replace(/(?<=ש)["״'׳]{1,2}(?=ח(?!\p{L}))/gu,'').replace(/(?<!\p{L})US(?=\$)/gu,'').replace(new RegExp('(?<=\\d)(?='+currencyWord+'(?!\\p{L}))|(?<=(?<!\\p{L})'+currencyWord+')(?=\\d)','giu'),' ')
const signsIn=(s:string)=>Object.keys(inCurrency).filter(k=>s.includes(k)||tidy(apart(s)).search(inCurrency[k])>=0)
const except=/(?<!\p{L})(?:not|non|except(?: for)?|without|excluding|other than|all but|apart from|לא|חוץ|בלי|ללא|מלבד|למעט|פרט)[ -]+(?:(?:in|for|from|the|of) )*$/iu
/** The one currency that a question names, as "over 100 dollars": the question without it, and the rows of it in the words of the column, as "USD". */
function coinIn(question:string,coin:Field,others:Field[]):{rest:string,where:Condition[]}|undefined{
  const text=apart(question),[sign,...more]=signsIn(text),values=coin.values.filter(v=>signsIn(v).includes(sign))
  // Two currencies, one that the table does not have, or a supplier called "Euro Cars": then the words stay as they are.
  if(!sign||more.length||!values.length||others.some(f=>f.values.some(v=>signsIn(v).includes(sign)&&tidy(text).includes(tidy(v)))))return
  const said=text.match(inCurrency[sign])?.[0]??sign,front=text.slice(0,text.indexOf(said)),not=except.exec(front)
  return {rest:(not?front.slice(0,not.index)+text.slice(front.length):text).replace(inCurrency[sign],' ').replaceAll(sign,' '),
    where:values.length<coin.values.length?[{kind:'is',field:coin,values,...(not?{not:true}:{}),text:(not?.[0]??'')+said}]:[]}
}

/** Names of a column that say more than this one, "Dana Cohen" for "Dana". */
const longer=(name:string,f:Field)=>f.values.filter(v=>words(name).length&&words(name).every(w=>words(v).includes(w)))

/** The table for the reader of the question. What the plan filters by is known already when it found rows, the rest is looked up only when the question needs it. */
async function read(questions:string[],table:DataTable,plan:DataPlan,total:number,matched:number|undefined,look:Look,now:Date,names=true){
  const fields:Field[]=table.columns.filter(c=>c.name!=='__row').map((c,index)=>{
    const kind=yearly(c.name)&&numeric.test(c.type)||dated.test(c.type)?'date':numeric.test(c.type)?'number':'text'
    return {name:c.name,index,kind,role:roleOf(c.name),own:false,whole:/INT/iu.test(c.type),
      values:kind==='text'?plan.filters.filter(f=>f.column===c.name&&['=','!='].includes(f.op)).map(f=>f.value):[]}
  })
  const shape:Shape={names:table.name.split(' · ').map(s=>s.replace(/\.[a-z]{2,5}$/iu,'')),fields,count:total,years:[],mixed:false}
  const known=new Set<Field>(),gaps=new Set<Field>(),there=new Map<Field,string[]>(),texts=fields.filter(f=>f.kind==='text')
  const fill=async(f:Field)=>{
    known.add(f)
    const d=await look([],[f.name],[every]),values=d.rows.flatMap(([v])=>v?[v]:[]),empty=d.rows.filter(([v])=>!v).reduce((n,[,x])=>n+Number(x),0)
    f.values=[...new Set([...f.values,...values])];there.set(f,values)
    if(empty)gaps.add(f)
    f.own=values.length>1&&values.length>=(total-empty)*.8
    if(!d.limited)f.flag=flagOf(f.name,f.kind,values,empty,f.role==='paid')
    return d.limited
  }
  if(questions.some(q=>speaksOfPaying.test(q)))for(const f of texts.filter(f=>f.role==='paid'))await fill(f)
  // A name that only the plan has, as "Cohne" for "Cohen", is no name of the table.
  const nobody:Filter[]=[]
  if(matched!==undefined)for(const said of plan.filters){
    const {column,op,value}=said,f=texts.find(f=>f.name===column)
    if(!f?.values.includes(value)||op!=='!='&&matched||there.get(f)?.includes(value)||Number((await look([{column,op:'=',value}],[],[every])).matched))continue
    f.values=f.values.filter(v=>v!==value);nobody.push(said)
  }
  const day=mainDate(shape)
  if(day&&questions.some(q=>tokens(q,shape,now).some(t=>t.kind==='time'&&!t.span))){
    const {rows:[[from,to]]}=await look([],[],['min','max'].map(op=>({op,column:day.name,other:''})))
    for(let y=Number(from?.slice(0,4));y&&y<=Number(to?.slice(0,4))&&shape.years.length<30;y++)shape.years.push(y)
  }
  // "Power" and "Tickets" can be things or costs, and the numbers say which. The type of a column in a CSV file does not.
  // The app answers one query at a time and refuses a second one beside it. So four columns share a query, and the queries follow each other.
  if(names&&fields.some(twofold)){
    const numbers=fields.filter(f=>f.kind==='number').slice(0,12)
    for(let at=0;at<numbers.length;at+=4){
      const four=numbers.slice(at,at+4),{rows:[row=[]]}=await look([],[],four.flatMap(f=>['min','max','sum'].map(op=>({op,column:f.name,other:''}))))
      for(const [i,f] of four.entries()){
        const said=row.slice(i*3,i*3+3).map(x=>(x??'').replace(/(?<=\.\d*?)0+$/u,''))
        f.most=Math.max(...said.slice(0,2).map(x=>Math.abs(Number(x))));f.cents=said.some(x=>/\.\d\d$/u.test(x))
      }
    }
  }
  // "How much did we spend?" is about some of the rows, when the table holds what came in too. A column called "Revenue" says it itself.
  const main=mainAmount(shape),unnamed=(q:string)=>fields.reduce((s,f)=>f.name.length>3?s.split(' '+words(f.name).join(' ')+' ').join(' '):s,' '+words(q).join(' ')+' ')
  if(questions.some(q=>inOrOut.test(unnamed(q)))){
    if(total<=lookedUp)for(const f of texts.filter(f=>f.role==='category'||!f.role).slice(0,6))await fill(f)
    shape.sides=sidesOf(fields)
    if(main&&!shape.sides){
      const {rows:[[low,high]=[]]}=await look([],[],['min','max'].map(op=>({op,column:main.name,other:''})))
      if(Number(low)<0&&Number(high)>0){
        // A few of the rows below zero are enough to say what they are.
        const from=sayers(fields).slice(0,3),below=await look([{column:main.name,op:'<',value:'0'}],from.map(f=>f.name),[every]),above=await look([{column:main.name,op:'>=',value:'0'}],[],[every])
        const some=from.length?below.rows.slice(0,8).map(r=>from.map((_,i)=>r[i]??'')):[],covers=new Set<string>(),n=Number(below.matched),all=n+Number(above.matched)
        for(const [i,f] of from.entries())if(repeats(f,fields,n*4<all))for(const text of new Set(some.map(r=>r[i]).filter(v=>v))){
          const {rows:[[least,most]=[]]}=await look([{column:f.name,op:'=',value:text}],[],['min','max'].map(op=>({op,column:main.name,other:''})))
          if(Number(most)>=-Number(least))covers.add(i+text)
        }
        shape.mixed=twoWays(fields,[...shape.names,main.name],some,n,all,(f,text)=>covers.has(from.indexOf(f)+text))
      }
    }
  }
  // What was returned or cancelled is not sold, when a column says it and not a minus.
  if(names&&main&&total<=lookedUp&&questions.some(q=>traded.test(q))){
    for(const f of texts.filter(f=>!known.has(f)&&saysKind(f)).slice(0,4))await fill(f)
    const undone=undoneOf(fields)
    // A filter with "!=" loses the empty cells too. Then the plan stays as the model made it.
    if(undone&&(!gaps.has(undone.field)||plan.filters.some(f=>f.column===undone.field.name))&&Number((await look([],[],[{op:'min',column:main.name,other:''}])).rows[0]?.[0])>=0)shape.undone=undone
  }
  // "Over 100 dollars" chooses rows, when the table holds other currencies too.
  const coin=texts.find(f=>f.role==='currency')
  if(coin&&questions.some(q=>signsIn(q).length))await fill(coin)
  const reading=()=>{
    let before:Part|undefined,result:Reading|undefined,earlier:Condition[]=[]
    for(const q of questions){
      earlier=before?.where??[]
      const money=coin&&coinIn(q,coin,texts.filter(f=>f!==coin)),own=(where:Condition[])=>[...where.filter(c=>c.field!==coin),...money!.where]
      result=readQuestion(money?.rest??q,shape,before,now)
      if(money){
        // "And in euros?" is the question before, for other rows.
        const parts=result.parts.length||result.left.length||!before?result.parts:[before]
        result=parts.length?{...result,asks:true,parts:parts.map(p=>({...p,where:own(p.where),again:p.again&&own(p.again)}))}:readQuestion(q,shape,before,now)
      }
      const last=result.parts.filter(p=>!p.ops.includes('check')).at(-1)
      if(last&&!result.left.length&&!result.doubt)before={...last,again:undefined}
    }
    return {...result!,earlier}
  }
  const first=reading()
  if(!names||!first.parts.length&&questions.length<2||!first.left.length&&!questions.some(maybeName)||total>lookedUp)return {shape,nobody,...first}
  // A word that nobody understood can be a name in the table, and so can "US" or "Will".
  for(const f of texts.filter(f=>!known.has(f)).slice(0,6))if(await fill(f))for(const w of [...new Set(first.left)].filter(w=>w.length>2).slice(0,3)){
    // More texts than one answer holds: only those with a word of the question count.
    const stem=/^[ושהבלמכ]{1,2}[א-ת]{3,}$/u.test(w)?w.slice(1):w
    for(const [v] of (await look([{column:f.name,op:'contains',value:stem}],[f.name],[every])).rows)if(v&&!f.values.includes(v))f.values.push(v)
  }
  const second=reading()
  // The question says "Amazon" too, and the table has nothing like it: no rows for this name, but "Amazon or Ikea" still has those of Ikea.
  const said=matched===undefined?[]:plan.filters.filter(({column,op,value})=>{
    const f=texts.find(f=>f.name===column)
    return f&&(op==='='||op==='contains'?!matched:op==='!='&&gaps.has(f))&&!f.values.includes(value)&&!longer(value,f).length&&words(value).some(w=>second.left.some(l=>l.toLowerCase().includes(w)))
  })
  if(!said.length)return {shape,nobody,...second}
  for(const {column,value} of said)texts.find(f=>f.name===column)!.values.push(value)
  return {shape,nobody:nobody.filter(f=>!said.includes(f)),...reading()}
}

/** Filters for one condition. Several lists: one of them has to hold. Nothing when a filter cannot say it. */
function filtersFor(c:Condition):Filter[][]|undefined{
  const column=c.field.name
  if(column.startsWith('\0'))return
  if(c.kind==='is')return c.not?[c.values.map(value=>({column,op:'!=',value}))]:c.values.map(value=>[{column,op:'=',value}])
  if(c.kind==='flag'){const f=c.field.flag;return f&&[...(c.yes?f.yes:f.no).map(value=>[{column,op:'=',value}]),...(!c.yes&&f.empty==='no'?[[{column,op:'is_null',value:''}]]:[])]}
  if(c.kind==='empty')return [[{column,op:c.empty?'is_null':'not_null',value:''}]]
  if(c.kind==='number')return [c.op==='between'?[{column,op:'>=',value:plainNumber(c.a)},{column,op:'<=',value:plainNumber(c.b!)}]:[{column,op:c.op,value:plainNumber(c.a)}]]
  if(yearly(column)){
    // A column with years alone can say whole years only.
    const years=c.spans.map(s=>[s.from,s.to].map(x=>x===undefined?undefined:Math.floor(x/10000)))
    if(c.spans.some((s,i)=>s.from!==undefined&&s.from!==years[i][0]!*10000+101||s.to!==undefined&&s.to!==monthDays(years[i][1]!,12).to))return
    return years.map(([a,b])=>a===b?[{column,op:'=',value:String(a)}]:[...(a?[{column,op:'>=',value:String(a)}]:[]),...(b?[{column,op:'<=',value:String(b)}]:[])])
  }
  return c.spans.map(s=>[...(s.from!==undefined?[{column,op:'>=',value:iso(s.from)}]:[]),...(s.to!==undefined?[{column,op:'<=',value:iso(s.to)}]:[])])
}
const combined=(where:Condition[]):Filter[][]|undefined=>{
  let all:Filter[][]=[[]]
  for(const c of where){const one=filtersFor(c);if(!one)return;all=all.flatMap(a=>one.map(b=>[...a,...b]))}
  return all.length<=8?all:undefined
}
/** The same filter in one way of writing: "before April" is "until 31 March". */
function key(f:Filter){
  let {op,value}=f
  const d=/^(\d{4})-(\d\d)-(\d\d)$/u.exec(value)
  if(d&&(op==='<'||op==='>')){
    const x=new Date(Date.UTC(Number(d[1]),Number(d[2])-1,Number(d[3])+(op==='<'?-1:1)))
    op+='=';value=x.toISOString().slice(0,10)
  }else if(/^-?\d+(?:\.\d+)?$/u.test(value))value=value.includes('.')?value.replace(/\.?0+$/u,''):value
  return JSON.stringify([f.column.toLowerCase(),op,/null/u.test(op)?'':value])
}
/** A part of a plan, as the model writes it. */
const part=(o:Partial<DataPlan>)=>JSON.stringify(o).slice(1,-1)
const sameFilters=(a:Filter[],b:Filter[])=>{const x=[...new Set(a.map(key))].sort(),y=[...new Set(b.map(key))].sort();return x.length===y.length&&x.every((k,i)=>k===y[i])}
const say=(filters:Filter[][])=>filters.map(l=>l.map(f=>`${f.column} ${f.op}${/null/u.test(f.op)?'':' '+JSON.stringify(f.value)}`).join(' and ')).join(' or ')

const calculation:Partial<Record<Part['ops'][number],string>>={sum:'sum',average:'avg',max:'max',min:'min'}
const saidBy:Record<string,RegExp>={sum:/how much|total|sum|add|together|כמה|סכום|סהכ|סך|ביחד|יחד/iu,average:/average|mean|ממוצע/iu,
  max:/(?<!\p{L})(?:most \p{L}+|most|\p{L}+est|max\p{L}*)|הכי \p{L}+|\p{L}+ ביותר|מקסימ\p{L}*/iu,min:/(?<!\p{L})(?:least \p{L}+|least|\p{L}+est|min\p{L}*)|הכי \p{L}+|\p{L}+ ביותר|מינימ\p{L}*/iu}
/** The words of the question for a calculation, as "most expensive" or "average". */
const heard=(op:string,question:string)=>saidBy[op]?.exec(question.replace(/["״]/gu,''))?.[0]??question.trim().slice(0,60)
const heardMoney=(q:string)=>new RegExp('(?:'+inOrOut.source+')\\p{L}*','iu').exec(q)?.[0]??q.trim().slice(0,60)
const heardPaid=(q:string)=>/(?:not (?:yet )?)?paid(?: yet)?|unpaid|ow(?:e|es|ed|ing)|open|outstanding|due|(?:לא |טרם )?(?:שול[מם]|שילמ|שילם)\p{L}*|חייב\p{L}*|פתוח\p{L}*/iu.exec(q)?.[0]??q.trim().slice(0,60)
/** As the person wrote it, without the small words in front. */
const original=(said:string,question:string)=>!words(said).length?said:(new RegExp(words(said).map(w=>w.replace(/[.*+?^${}()|[\]\\]/gu,'\\$&')).join('[^\\p{L}\\p{N}]+'),'iu').exec(question)?.[0]??codeOf(said)??said)
  .replace(/^(?:(?:is|are|was|were|has|have|had|been|be|did|do|does|we|i|they|you|still|the|אנחנו|עוד|עדיין|כבר|את) )+(?=\S)/iu,'')

/** What the plan calculates differently from a question of which every word was understood. */
function otherwise(p:Part,plan:DataPlan,shape:Shape,question:string):Gap|undefined{
  const field=p.field??mainAmount(shape),maybe=field?[]:maybeAmounts(shape),by=!p.by?undefined:p.every&&!yearly(p.by.name)?`${p.every}(${p.by.name})`:p.by.name
  const wanted=p.ops.flatMap(o=>calculation[o]?[calculation[o]!]:[]),measures=plan.metrics.filter(m=>!['count','missing'].includes(m.op))
  const get=[...(field&&wanted.length?wanted:p.ops.includes('list')&&field?['sum']:[]).map(op=>({op,column:field!.name,other:''})),...(p.ops.includes('count')?[every]:[])]
  const first=p.top?.rows?field?.name:get[0]&&`${get[0].op}(${get[0].column})`
  const hint=part({group:by?[by]:[],...(p.top?.rows?{metrics:[]}:get.length?{metrics:get}:{}),...(p.top&&first?{sort:first,descending:!p.top.low,...(p.top.rows?{limit:p.top.count}:{})}:{})})
  const gap=(...said:string[]):Gap=>({words:said,hint})
  if(p.spread)return gap(heard('average',question))
  // The data program adds up amounts of several currencies only when the plan keeps them apart. Nobody has to ask for that.
  const group=plan.group.filter(g=>p.top||by&&same(g,by)||shape.fields.find(f=>same(f.name,g))?.role!=='currency')
  if(p.assumed?false:by?!group.some(g=>same(g,by)):group.length>0)return gap(by?p.by!.name:question.trim().slice(0,80))
  if(by&&!p.assumed&&group.length>1)return gap(p.by!.name)
  // A figure of another column, or another calculation, looks like the answer.
  const main=wanted.length?wanted:['sum'],loose=p.ops.includes('count')||p.ops.includes('list')
  // "How many blue mugs did we sell?" can mean the rows or the pieces.
  const pieces=p.ops.includes('count')&&p.where.some(c=>c.kind==='is'&&c.field.role==='item')?shape.fields.find(f=>f.role==='quantity'):undefined
  if(measures.length&&!measures.some(m=>(field?same(m.column,field.name):maybe.some(f=>same(m.column,f.name)))&&(loose||main.includes(m.op))||pieces&&m.op==='sum'&&same(m.column,pieces.name)))return gap(p.field?p.field.name:heard(p.ops[0],question))
  if(plan.metrics.length&&!measures.length&&wanted.length&&!loose)return gap(heard(p.ops[0],question))
  // The most expensive one alone does not say which is the cheapest.
  if(p.top?.both&&plan.limit>0&&(plan.limit<=p.top.count||plan.limit<(p.by?.values.length??0)))return gap(heard('max',question))
  // The first ones of a list are the largest only when it is sorted that way.
  const edge=p.top??(!measures.length&&p.ops.some(o=>o==='max'||o==='min')?{count:1,low:p.ops.includes('min'),rows:true}:undefined)
  if(edge&&(!measures.length||by)&&(plan.limit>0||!by)){
    const ordered=plan.sort&&(measures.some(m=>same(plan.sort,`${m.op}(${m.column})`))||field&&same(plan.sort,field.name)||p.ops.includes('count')&&/count/iu.test(plan.sort))
    if(!ordered||plan.descending!==!edge.low)return gap(heard(edge.low?'min':'max',question))
  }
}
// Words about the way of the answer: its form, its language, for whom it is. They choose no rows.
const manner=new RegExp([
  "(?:for|in|into|from|of|with|as|to) (?:the |my |our |this |that |an? )?(?:(?:separate|short|nice|clear|clean|simple|single|bar|line|pie|quick) )*(?:data|files?|tables?|sheet|version|chart|graph|diagram|plot|list|report|presentation|meeting|overview|summary|email|slides?|document|(?:one |a few )?(?:sentences?|lines?|words)|bullet points)",
  "(?:without|with|no|not as|not) (?:an? |the |any )?(?:chart|graph|table|text|sql|code|currency signs?)|in (?:hebrew|english)|if possible",
  "prepare|write|grouped|compared?|comparison|distribution|contribut\\p{L}*|pivot|rank|nice|clear|overview|summary|summari[sz]e|sort|arrange|chart|plot|draw|explain|check|verify|print|display|present",
  "(?:ב|ל|מה|מ|ה)?(?:טבלה|קובץ|גיליון|נתונים|רשימה|דוח|דו״ח|מצגת|טיוטה|מסמך|מייל)(?: ה?(?:נפרד|קצר|ברור|פשוט|אחרון|שלי|שלנו)(?:ת|ה|ים|ות)?)?|ב?(?:גרף|תרשים|דיאגרמה)(?: (?:עמודות|עוגה|קווי))?|[בל]?(?:עברית|אנגלית)|ב(?:נפרד|משפט|שורה)(?: (?:אחד|אחת|קצר))?",
  "[וש]?(?:תכיני?|הכן|להכין|נתח|השוואה|תשוו[הי]|להשוות|בין|דירוג|תדרגי?|התפלגות|תסכמי?|תכתבי?|כתוב|תכתוב|תמייני?|מיין|תארגני?|ארגן|הסבר|תסבירי?|סדר|לפי|כמו|שנשמר|נוסף|נוספת)|(?:בלי|ללא) (?:גרף|תרשים|טבלה|טקסט)",
].map(s=>'(?<![\\p{L}\\p{N}])(?:'+s+')(?![\\p{L}\\p{N}])').join('|'),'giu')
const rowsSaid=rowNouns.join('|'),amountsSaid='totals?|sums?|amounts?|costs?|money|turnover|revenue|income|סכום|סכומים|סך|סהכ|עלות|עלויות|מחזור|הכנסות'
const rowSaid=new RegExp('^[ושהבלמכ]{0,2}(?:'+rowsSaid+')$','iu'),moneySaid=new RegExp('^(?:[ושהבלמכ]{0,2}(?:'+rowsSaid+'|'+amountsSaid+')|pa(?:y|id|ys|yed|ying)|spen[dt]|spending|bought|buy|sold|sell|ow(?:e|es|ed|ing)|ordered|receive[ds]?|get|got|billed|charged|earn(?:ed)?|[וש]?(?:(?:שול[מם]|שילמ|שילם|משלמ|הוצאנו|הוצאתי|הוציא|קנינו|קניתי|קנה|קנו|רכשנו|מכרנו|מכרו|חייב|הזמנו|קיבל|הרווח)\\p{L}*))$','iu')
const leads=/^(?:from|for|at|by|in|on|of|to|with|via|through|using|של|אצל|מול|עם|דרך|עבור|על|מן|אל)$/iu,light=/^(?:the|an?|our|my|your|their|only|just|already|so|far|all|any|some|back|out|off|את|כבר|רק|עד|כה|כל|גם|עוד|כסף|הכל|הכול)$/iu
/** Words of a question for figures that nobody knows. Those that look like a condition, as "from Amazon" or "urgent invoices", and the rest. */
function unknown(left:string[],question:string,plan:DataPlan,table:DataTable):{limits:string[],rest:string[]}{
  const used=words([table.name,...plan.filters.flatMap(f=>[f.column,f.value]),...plan.metrics.map(m=>m.column),...plan.group].join(' '))
  const covered=(w:string)=>used.some(u=>u===w||u.length>3&&w.includes(u)||w.length>3&&u.includes(w))
  const known=left.map(w=>w.toLowerCase())
  const text=question.replace(manner,m=>' '.repeat(m.length)),at=[...text.matchAll(/[\p{L}\p{N}](?:[\p{L}\p{M}\p{N}'’״".-]|&(?=[\p{L}\p{N}]))*/gu)],said=at.map(m=>tidy(m[0]).replace(/[^\p{L}\p{N}]+/gu,''))
  const limits:string[]=[],rest:string[]=[],coined=table.columns.some(c=>roleOf(c.name)==='currency')
  let last=-2
  for(const [i,m] of at.entries()){
    // "R&D", "H&M" and "group B" are names of single letters.
    const w=words(m[0]).find(w=>known.includes(w)),letters=/^(?:[B-HJ-Z]|\p{L}(?:&\p{L})+)$/u.test(m[0].replace(/[.'’]+$/u,''))
    if(!w||w.length<2&&!letters||covered(w))continue
    // Without a column of currencies "in dollars" can choose no rows.
    if(!coined&&signsIn(w).length){rest.push(w);continue}
    const starts=!i||/[.?!:\n]\s*$/u.test(text.slice(0,m.index))
    let j=i-1,led=/^[למב]\p{L}{3,}$/u.test(w)&&/[א-ת]/u.test(w)
    while(j>=0&&(leads.test(said[j])||light.test(said[j]))){led||=leads.test(said[j]);j--}
    const before=said[i-1]??'',free=!i||last===i-1||/^(?:many|much)$/u.test(before)||!/^an?$/u.test(before)&&(leads.test(before)||light.test(before))
    const adjective=/[א-ת]/u.test(w)?!led&&rowSaid.test(before):free&&rowSaid.test(said[i+1]??'')||/^(?:is|are|was|were|been|get|got)$/iu.test(said[i-1]??'')&&(rowSaid.test(said[i-2]??'')||/^(?:much|many|has|have)$/iu.test(said[i-2]??''))
    const counted=/^כמה$/u.test(said[i-1]??'')
    if(/\d/u.test(w)||!starts&&/^\p{Lu}/u.test(m[0])||/["“”„״']/u.test(text[m.index!-1]??'')||/^(?:without|except|excluding|only|not|בלי|ללא|חוץ|מלבד|רק|לא)$/iu.test(said[i-1]??'')||
      led&&moneySaid.test(said[j]??'')||adjective||counted||last===i-1){limits.push(letters?m[0]:w);last=i}
    else rest.push(w)
  }
  return {limits,rest}
}

/** The data program takes a column in capital letters too, and with its table in front: "t0.total". */
function bound(plan:DataPlan,table:DataTable):DataPlan{
  const own=(c:string)=>table.columns.find(x=>[x.name,table.id+'.'+x.name].some(n=>n.toLowerCase()===c.toLowerCase()))?.name
  const group=(g:string)=>{const m=/^(year|quarter|month|week|day)\((.+)\)$/u.exec(g);return own(g)??(m?`${m[1]}(${own(m[2])??m[2]})`:g)}
  return {...plan,filters:plan.filters.map(f=>({...f,column:own(f.column)??f.column})),metrics:plan.metrics.map(m=>({...m,column:own(m.column)??m.column})),group:plan.group.map(group),
    sort:own(plan.sort)??plan.sort.replace(/^(\w+\()(.+)\)$/u,(all,f:string,c:string)=>own(c)?f+own(c)+')':all)}
}

/** What the steps of a longer analysis filter by, as far as their SQL says it plainly. */
function filtersIn(steps:string[],table:DataTable):Filter[]{
  const value="(?:'(?:[^']|'')*'|-?[\\d.]+)",found:Filter[]=[]
  for(const sql of steps)for(const {name} of table.columns)
    for(const m of sql.matchAll(new RegExp('(?<![\\p{L}\\p{N}_])"?'+name.replace(/[.*+?^${}()|[\]\\]/gu,'\\$&')+'"?\\)*(?:::\\w+)?\\s*(==?|!=|<>|[<>]=?|(?:not\\s+)?(?:i?like|in))\\s*\\(?\\s*('+value+'(?:\\s*,\\s*'+value+')*)','giu'))){
      const op=/^(?:!=|<>|not)/iu.test(m[1])?'!=':/^[<>]/u.test(m[1])?m[1]:'='
      for(const v of m[2].matchAll(new RegExp(value,'gu')))found.push({column:name,op,value:v[0].replace(/^'%?|%?'$/gu,'').replaceAll("''","'")})
    }
  return found
}
/** Nothing when the plan does what the question says, or when it is no question for figures. questions: all of this conversation, the last one is asked now. */
export async function planGap({questions,table,plan,matched,total,look,now=new Date(),investigation=false,steps}:
  {questions:string[],table:DataTable,plan:DataPlan,matched:string,total:string,look:Look,now?:Date,
    /** The model wants several steps instead of one query. That is right only for a question that is not clear by itself. */
    investigation?:boolean,
    /** What such an analysis did, as SQL and programs. */
    steps?:string[]}):Promise<Gap|undefined>{
  plan=bound(steps?{...plan,filters:filtersIn(steps,table)}:plan,table)
  const question=questions.at(-1)??'',all=Number(total)
  const {shape,nobody,left,doubt,wide,asks,earlier,...reading}=await read(questions,table,plan,all,steps?undefined:Number(matched),look,now,!investigation)
  // "where the amount is not empty" changes no sum of the amounts.
  const filters=plan.filters.filter(f=>f.op!=='not_null'||!plan.metrics.length||plan.metrics.some(m=>m.op==='count'||m.column!==f.column))
  const parts=reading.parts.filter(p=>!p.cut&&!p.ops.some(o=>o==='check'||o==='overview'||o==='values'))
  // "= Sale" leaves out what came back as well as "!= Return".
  const undone=shape.undone,sold=undone&&filters.find(f=>f.column===undone.field.name&&f.op==='='&&undone.good.includes(f.value))
  if(sold)for(const p of parts)p.where=p.where.map(c=>c.kind==='is'&&c.not&&c.field===undone.field?{...c,not:undefined,values:[sold.value]}:c)
  if(steps){
    const text=steps.join('\n'),lost=parts.flatMap(p=>p.where).filter(c=>{
      const mine=plan.filters.filter(f=>f.column===c.field.name),says=(op:string,values:string[])=>mine.some(f=>f.op===op&&values.some(v=>same(v,f.value)||f.value.length>2&&v.toLowerCase().includes(f.value.toLowerCase())))
      if(c.field.name.startsWith('\0')||!mine.length)return !c.field.name.startsWith('\0')&&!text.toLowerCase().includes(c.field.name.toLowerCase())
      return c.kind==='is'?!says('=',c.values)&&!says('!=',c.values):c.kind==='flag'&&c.field.flag?!says('=',c.yes?c.field.flag.yes:c.field.flag.no)&&!says('!=',c.yes?c.field.flag.no:c.field.flag.yes):false
    })
    // "At each branch" chooses no rows. A longer analysis takes one branch after the other.
    const open=left.filter(w=>!/^(?:each|every|per|[ולבמ]{0,2}כל)$/iu.test(w))
    const {limits}=asks&&open.length?unknown(open,question,{...plan,filters:[...plan.filters,{column:text,op:'=',value:''}]},table):{limits:[]}
    const said=[...lost.map(c=>c.text||c.field.name),...limits]
    return said.length?{words:said.map(w=>original(w,question)),hint:lost.length?'the condition '+say(combined(lost)??[]):''}:undefined
  }
  if(investigation&&(!parts.length||left.length||doubt))return
  const found=parts.length||!reading.parts.length&&left.length?await compared():undefined
  const unchecked=reading.parts.some(p=>p.ops.includes('check'))
  return found?{...found,words:found.words.map(w=>original(w,question)),unchecked}:unchecked?{words:[],hint:'',aside:true,unchecked}:undefined

  async function counted(where:Condition[],more:Filter[]=[]):Promise<number|undefined>{
    // "Without Bezeq" means the rows with an empty cell too, and a filter with "!=" loses them.
    const not=where.find(c=>c.kind==='is'&&c.not)
    if(not?.kind==='is'){
      const rest=where.filter(c=>c!==not),[n,out]=[await counted(rest,more),await counted([...rest,{...not,not:undefined}],more)]
      return n===undefined||out===undefined?undefined:n-out
    }
    const lists=combined(where)
    if(!lists)return
    let n=0
    for(const list of lists)n+=list.length+more.length?Number((await look([...list,...more],[],[every])).matched):all
    return n
  }
  /** The plan counts exactly the rows of these conditions. The filters say it, otherwise the rows: as many, and the same ones. April can have as many as March. */
  async function selects(where:Condition[]):Promise<boolean>{
    const lists=combined(where)
    if(lists?.length===1&&sameFilters(lists[0],filters)&&!where.some(c=>c.kind==='is'&&c.not))return true
    const n=await counted(where)
    return n===undefined?where.every(mentions):n===Number(matched)&&(!n||!where.length||!filters.length||await counted(where,filters)===n)
  }
  function mentions(c:Condition){return plan.filters.some(f=>f.column===c.field.name)||plan.group.some(g=>g===c.field.name||g.includes('('+c.field.name+')'))}
  function missing(p:Part):Gap{
    const lists=combined(p.where),lost=p.where.filter(c=>!mentions(c)),either=p.where.find(c=>(filtersFor(c)?.length??0)>1)
    return {words:(lost.length?lost:p.where.length?p.where:p.over??[]).map(c=>c.text||c.field.name),
      hint:!p.where.length?part({filters:[]})+(p.over?`, the limit is for the ${p.ops[0]} of each ${p.by?.name} and not for a row: show all of them`:''):
        lists?.length===1?part({filters:lists[0]}):'the filters '+(lists?say(lists):p.where.map(c=>c.field.name).join(' and '))+(lists?` (one filter cannot say "or", so use ${part({group:[either!.field.name]})})`:'')}
  }
  async function compared():Promise<Gap|undefined>{
    if(doubt?.why==='paid')return {words:[heardPaid(question)],hint:part({kind:'clarify'})+', no column of this table says what is paid'}
    if(doubt?.why==='sides')return {words:[heardMoney(question)],hint:part({kind:'clarify'})+', a few amounts are below zero, and no column says whether these are costs or corrections'}
    // "How much did we spend?" is not about "Income". Any other amount can be meant.
    if((doubt?.why==='spent'||doubt?.why==='earned')&&plan.metrics.some(m=>same(m.column,doubt.not!)))return {words:[heardMoney(question)],hint:part({kind:'clarify'})+`, no column of this table says what was ${doubt.why}`}
    // A filter would count Bezeq in June too, or answer only the first of two questions.
    if(doubt?.apart&&!plan.group.length){
      const at=(w:string)=>question.toLowerCase().indexOf(w.toLowerCase())
      return {words:parts.flatMap(p=>p.where.flatMap(c=>(c.text||c.field.name).split(', '))).sort((a,b)=>at(a)-at(b)),hint:'one plan for all parts'}
    }
    if(left.length||doubt){
      // "Dana" alone finds nobody when the table says "Dana Cohen". A name that is nowhere in the table has no rows, and that is the answer.
      for(const f of nobody){
        const like=longer(f.value,shape.fields.find(x=>x.name===f.column)!)
        if(like.length)return {words:[f.value],hint:like.length>1?part({kind:'clarify'})+', the names in this column are '+like.slice(0,5).map(v=>JSON.stringify(v)).join(', '):part({filters:plan.filters.map(x=>x===f?{...f,value:like[0]}:x)})}
      }
      const {limits,rest}=asks||plan.metrics.length?unknown(left,question,plan,table):{limits:[],rest:[]}
      // One word of a longer name, as "Cohen" or the "bank" of "Bank fee": the plan has to choose by it, or nobody knows what is meant.
      if(doubt?.word&&!plan.filters.some(f=>f.value.length>2&&doubt.choices.some(v=>f.op==='contains'?v.toLowerCase().includes(f.value.toLowerCase()):v===f.value)))limits.push(doubt.word)
      const hint='a filter for '+limits.map(w=>JSON.stringify(w)).join(' and ')+', or '+part({kind:'clarify'})+' when the table has no column for it'
      for(const p of parts)if(p.where.some(c=>!mentions(c))||p.where.length&&!plan.group.length&&!await selects(p.where)&&Number(matched)>(await counted(p.where,filters)??Infinity)){
        const lost=missing(p)
        return limits.length?{words:[...lost.words,...limits],hint:lost.hint+' and '+hint}:lost
      }
      return limits.length?{words:limits,hint}:asks&&rest.length?{words:rest,hint:'',aside:true}:undefined
    }
    if(parts.length>1){
      // "How much is paid, and how much is open?" can be one plan with a group.
      const own=parts.map(p=>p.where.filter(c=>!plan.group.includes(c.field.name)))
      if(own.every(w=>JSON.stringify(w,plain)===JSON.stringify(own[0],plain))){
        if(own[0].length<parts[0].where.length)return await selects(own[0])?undefined:missing(parts[0])
      }else{
        const by=parts[0].where.find(c=>parts.some(p=>!p.where.some(x=>JSON.stringify(x,plain)===JSON.stringify(c,plain))))?.field.name
        return {words:parts.flatMap(p=>p.where.map(c=>c.text||c.field.name)),hint:by?part({group:[by]})+`, and no filter on ${by}`:'one plan for all parts'}
      }
    }
    // A question without a condition can still be about the rows of the one before.
    for(const p of parts)if(!await selects(p.where)&&!(p.again&&await selects(p.again))&&!(!p.where.length&&!wide&&earlier.length&&await selects(earlier)))return missing(p)
    // Several calculations for the same rows: the plan has to do one of them.
    const wrong=parts.map(p=>otherwise(p,plan,shape,question))
    return wrong.every(x=>x)?{words:wrong[0]!.words,hint:[parts[0].where.length?missing(parts[0]).hint:'',...wrong.map(x=>x!.hint)].filter(Boolean).join(', ')}:undefined
  }
}
const plain=(key:string,v:unknown)=>key==='text'||key==='values'&&Array.isArray(v)&&v.length>200?undefined:typeof v==='bigint'?String(v):v
