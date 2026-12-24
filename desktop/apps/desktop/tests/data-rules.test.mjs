import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
import test from 'node:test'
import {rolldown} from 'rolldown'

const app=fileURLToPath(new URL('../',import.meta.url))
const bundle=await rolldown({input:'rules',platform:'node',plugins:[{
  name:'transport',resolveId:id=>id==='rules'?'\0app':id==='@tauri-apps/api/core'?'\0ipc':undefined,
  load(id){
    if(id==='\0app')return ['agent','dataRuleProof','dataRuleQuestion','documentContext','analysisTrace'].map(name=>
      'export * from '+JSON.stringify(join(app,'src/chat',name+'.ts'))).join('\n')
    if(id==='\0ipc')return 'export class Channel{}; export const invoke=(cmd,args)=>globalThis.rulesIPC(cmd,args)'
  }
}]})
const {output}=await bundle.generate({format:'es'});await bundle.close()
const {execute,ruleQuestion,verifiedRules,rulesText,ruleText,ruleRows,rulesWarning,readableAnswer}=
  await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))

// Questions -------------------------------------------------------------------

const files=['debt.csv','Budget 2024.xlsx','מכירות.csv']
const context={files,sheets:['Data','גיליון1'],columns:['Net','VAT','Total','סה"כ']}
const first={
  check:["Check this table for rows that don't add up","Can you check this table for rows that do not add up?","check the table for rows that dont add up",
    "Which rows don't add up?","Are there rows that disagree?","Find the rows that don't add up in debt.csv","Do the totals add up?",
    "Does this table add up?","Check the math","Check the calculations in this spreadsheet","Are there any calculation errors?",
    "Check if the totals are correct","Please check whether the totals add up.","Check the file Budget 2024.xlsx for rows that don't add up",
    "Check the Data sheet for rows that don't add up","בדוק את הטבלה הזו ומצא שורות שלא מסתדרות","בדוק אם יש בטבלה שורות שלא מסתדרות",
    "מצא שורות שלא מסתכמות","אילו שורות לא מסתדרות?","האם יש שורות שלא מתאימות לכלל?","האם הסכומים נכונים?","בדוק שהסכומים מסתדרים",
    "האם הטבלה מסתדרת?","בדקי את הטבלה וחפשי שורות שלא מסתדרות","יש טעויות חישוב בטבלה?","בדוק את הקובץ מכירות.csv ומצא שורות שלא מסתדרות"],
  explain:["What rule connects these columns?","What rules connect the columns in this table?","How are these columns related?",
    "What is the relationship between the columns?","Find the rules in this table","What formulas are in this table?",
    "What is the formula behind these columns?","איזה כלל מחבר בין העמודות?","מה הקשר בין העמודות?","איך העמודות קשורות זו לזו?",
    "אילו כללים יש בטבלה?","מה הנוסחה שמאחורי העמודות?"],
  equal:["Which columns are equal?","Are there duplicate columns?","אילו עמודות שוות?","האם יש עמודות זהות?"]
}
// These also fit other requests, so they are answered only when a rule exists.
const cautious={
  check:["Check this table","Check this table for errors","Find inconsistencies in this table","Check the Total column","Does Total add up?",
    "Is Total always Net + VAT?","Which rows have a wrong Total?","Show rows where Total is not Net + VAT","בדוק את הטבלה","יש טעויות בקובץ?",
    "בדוק את העמודה סה\"כ","האם Total שווה ל-Net ועוד VAT?"],
  explain:["How is Total calculated?","What is the formula for Total?","Which columns add up to Total?","What rule connects Net, VAT and Total?",
    "איך מחושב סה\"כ?","ממה מורכב סה\"כ?","מה הקשר בין Net ל־Total?"]
}
const later={
  rows:["Show me those rows","Show them","Which rows are they?","list the exceptions","הצג את השורות האלה","תראה לי את השורות האלה","הצג אותן"],
  more:["More rules","Are there more rules?","What other rules are there?","עוד כללים","יש עוד כללים?"],
  again:["Check again","Check the table again","בדוק שוב","debt.csv","What about the sheet Data?","And debt.csv?","מה לגבי הגיליון גיליון1?"],
  check:["Check Total only","only Total","Just the Total column","What about VAT?","Total","בדוק רק את סה\"כ","ומה לגבי VAT?"]
}
const other=["What is the total?","Show total by region","Which rows have missing values?","Show rows where Total > 100","Find duplicate rows",
  "Find outliers","What columns are in this table?","Which rows are in the first table but not in the second?","Compare the two tables",
  "Find the exact linear relationship between X and Y","How many rows are there?","What is the average of Total?","Show me the first 10 rows",
  "Which customers bought the most?","Summarize this table","Which region has the highest total?","Do sales correlate with price?",
  "Check whether Alice paid","Is the total above 100?","Show me those rows","Which rows?","Check Total only","What about VAT?","more",
  "Which rows have a total of 5?","Find the row with the largest total","Does the report mention a rule about vacations?",
  "What are the rules for vacation days?","Where did we leave off?","Analyze data","מה הסכום הכולל?","כמה שורות יש?","הצג את הסכום לפי אזור",
  "אילו שורות חסרות?","מצא כפילויות","מה הממוצע של סה\"כ?","הצג את השורות האלה","סכם את הטבלה","אילו עמודות יש בטבלה?",
  "הצג שורות שבהן סה\"כ גדול מ-100","מה הכללים לגבי חופשה?","בדוק אם דני שילם","מה ההבדל בין שתי הטבלאות?"]

test('questions about rows that do not add up are recognised in both languages',()=>{
  for(const [weak,lists] of [[false,first],[true,cautious]])for(const [ask,list] of Object.entries(lists))for(const q of list){
    const r=ruleQuestion(q,files)
    assert.deepEqual([r?.ask,!!r?.weak],[ask,weak],q+' '+JSON.stringify(r))
  }
  for(const [ask,list] of Object.entries(later))for(const q of list)assert.equal(ruleQuestion(q,files,context)?.ask,ask,q)
})
test('other questions about a table keep their own route',()=>{
  for(const q of other)assert.equal(ruleQuestion(q,files),undefined,q)
})
test('columns, sheets and files are taken from the question',()=>{
  const at=(q,c)=>{const {ask,weak,vague,...rest}=ruleQuestion(q,files,c);return rest}
  assert.deepEqual(at('Check debt.csv for rows that don\'t add up'),{file:'debt.csv'})
  assert.deepEqual(at('Check the sheet Data for rows that don\'t add up'),{sheet:'Data'})
  assert.equal(at('What rule connects Net, VAT and Total?').columns,'Net, VAT and Total')
  assert.equal(at('check Total only',context).columns,'Total')
  assert.equal(at('בדוק רק את סה"כ',context).columns,'סה"כ')
  assert.match(at('Is Total always Net + VAT?').columns,/Total.*Net.*VAT/u)
})
test('long and repetitive messages are refused quickly',()=>{
  const long=['Check this table '.repeat(4000),'check '+'the '.repeat(20000)+'table','a'.repeat(100000),'What rule connects '+'Net, '.repeat(9000)+'VAT?',
    'בדוק את '.repeat(9000),' '.repeat(100000)+'?','Which rows '+"don't ".repeat(9000)+'add up','"'.repeat(50000),'check '+'x+'.repeat(20000)+'y']
  const begin=performance.now()
  for(const q of long)ruleQuestion(q,files,context)
  assert.ok(performance.now()-begin<1500,String(performance.now()-begin))
})

// Proofs and words --------------------------------------------------------------

const owner='c'.repeat(32),version='d'.repeat(64)
const native=JSON.parse(readFileSync(join(app,'tests/fixtures/rules/debt-receipt.json')))
/** The receipt of the Treasury table as a chat saves it. */
function saved(change=()=>{}){
  const {rules,...d}=structuredClone(native)
  const answer={...d,version,elapsedMs:240,peakBytes:2**26,verification:{status:'verified',checks:[],rules:{...rules,owner}}}
  change(answer.verification.rules,answer)
  return answer
}
const text=(d,locale='en')=>rulesText(d,verifiedRules(d,owner),locale)
const bare=s=>s.replace(/[\u2066-\u2069]/gu,'')

test('the answer states the rule, the rows, the proof and what was left out',()=>{
  const d=saved()
  assert.equal(text(d),`1 row in “debt-to-the-penny-2011.csv” disagrees with this rule:

tot_pub_debt_out_amt = debt_held_public_amt + intragov_hold_amt

39 of 40 rows follow it.

Row 22 (2011-02-01): “tot_pub_debt_out_amt” is 14,109,842,878,903.50 and the rule gives 14,109,842,878,903.53. The difference is -0.03.

No other rule of this kind fits these columns as well. Any other fixed weights for these columns fit at most 3 rows.

The file does not show why a row disagrees.

I compared 4 number and date columns in all 40 rows. 7 other columns were left out.`)
  assert.equal(bare(text(d,'he')),`שורה אחת ב־“debt-to-the-penny-2011.csv” לא מתאימה לכלל הזה:

tot_pub_debt_out_amt = debt_held_public_amt + intragov_hold_amt

39 מתוך 40 שורות מתאימות לכלל.

שורה 22 (2011-02-01): הערך של “tot_pub_debt_out_amt” הוא 14,109,842,878,903.50, ולפי הכלל 14,109,842,878,903.53. ההפרש הוא -0.03.

אין כלל אחר מהסוג הזה שמתאים לעמודות האלה באותה מידה. כל משקלים קבועים אחרים לעמודות האלה מתאימים לכל היותר ל־3 שורות.

הקובץ לא מראה מדוע שורה אינה מתאימה.

השוויתי 4 עמודות של מספרים ותאריכים בכל 40 השורות. 7 עמודות אחרות לא נבדקו.`)
  // Names and signs keep their direction inside a Hebrew sentence.
  assert.match(text(d,'he'),/\u2066-0\.03\u2069/u)
  const p=verifiedRules(d,owner),table=ruleRows(p,p.rules[0],'en')
  assert.deepEqual(table.columns.map(c=>c.name),['Row','record_date','tot_pub_debt_out_amt','Rule gives','Difference','debt_held_public_amt','intragov_hold_amt'])
  assert.deepEqual(table.rows,[['22','2011-02-01','14,109,842,878,903.50','14,109,842,878,903.53','-0.03','9,482,575,172,379.45','4,627,267,706,524.08']])
  assert.deepEqual(table.copy.rows,[['22','2011-02-01','14109842878903.5','14109842878903.53','-0.03','9482575172379.45','4627267706524.08']])
  assert.match(readableAnswer({role:'assistant',content:text(d),data:d,state:'done'},owner,'en')??text(d),/14,109,842,878,903\.53/u)
})

test('one more rule and one row are written in the singular',()=>{
  const more=available=>saved(p=>{p.available=available})
  assert.match(text(more(2)),/\n\n1 more rule is available\. Ask for “more rules”, or name a column\.$/u)
  assert.match(bare(text(more(2),'he')),/\n\nכדי לראות כלל נוסף כתבו “עוד כללים”, או ציינו שם של עמודה\.$/u)
  assert.match(bare(text(more(3),'he')),/\n\nכדי לראות 2 כללים נוספים כתבו “עוד כללים”, או ציינו שם של עמודה\.$/u)
  const short=(rows,locale)=>bare(text(saved((p,d)=>{Object.assign(p,{status:'few',rows,total:rows,rules:[]});d.matched=d.total=String(rows)}),locale))
  assert.equal(short(1,'en'),'The table has 1 row of data. At least 4 are needed to look for a rule.')
  assert.equal(short(1,'he'),'בטבלה יש שורת נתונים אחת. דרושות לפחות 4 כדי לחפש כלל.')
  assert.equal(short(3,'he'),'בטבלה יש 3 שורות נתונים. דרושות לפחות 4 כדי לחפש כלל.')
})

test('a damaged or foreign receipt shows nothing of its rule',()=>{
  const rule=p=>p.rules[0],row=p=>p.rules[0].rows[0]
  const damage={
    owner:p=>{p.owner='e'.repeat(32)},value:p=>{row(p).values[2]='14109842878903.53'},expected:p=>{row(p).expected='14109842878903.5'},
    difference:p=>{row(p).difference='0.03'},agreeing:p=>{row(p).values[0]='9482575172379.42';row(p).difference='0'},weight:p=>{rule(p).terms[0].n='2'},
    weightless:p=>{rule(p).terms[0].n='0'},constant:p=>{rule(p).constant='0.03'},denominator:p=>{rule(p).denominator='0'},
    column:p=>{rule(p).terms[1].columns=[0]},outside:p=>{rule(p).terms[1].columns=[9]},target:p=>{rule(p).target=1},used:p=>{rule(p).used=[1,3]},
    counts:p=>{rule(p).disagree=0},more:p=>{rule(p).checked=41},follow:p=>{rule(p).proof.rival=39},open:p=>{rule(p).proof.kind='open'},
    proof:p=>{rule(p).proof.kind='certain'},widest:p=>{rule(p).widest.difference='-0.02'},missingWidest:p=>{rule(p).widest=null},
    row:p=>{row(p).row=1},digest:p=>{rule(p).digest='x'},kind:p=>{rule(p).kind='guess'},rows:p=>{p.rows=39},total:p=>{p.total=50},
    status:p=>{p.status='none'},coverage:p=>{delete p.coverage},examined:p=>{p.coverage.examined=99},available:p=>{p.available=0},
    header:p=>{p.header=-1},name:p=>{p.name='other.csv'},letters:p=>{p.columns[0].letter='<b>'},reason:p=>{p.omitted[0].why='because'},
    version:(_,d)=>{d.plan.kind='query'},result:(_,d)=>{d.rows=[['1']]},approximate:(_,d)=>{d.approximate=true},cached:(_,d)=>{d.cached=true}
  }
  assert.ok(verifiedRules(saved(),owner))
  assert.equal(rulesWarning(saved(),'en',owner),undefined)
  for(const [name,change] of Object.entries(damage)){
    const d=saved(change)
    assert.equal(verifiedRules(d,owner),undefined,name)
    assert.match(rulesWarning(d,'en',owner)??'',name==='version'?/|/u:/not consistent/u,name)
  }
  assert.equal(verifiedRules(saved()),undefined)
})

/** A made-up table whose single rule and rows are given by the test. */
function made(columns,rule,rows,change=()=>{}){
  const used=[...new Set([rule.target,...rule.terms.flatMap(t=>t.columns)])].sort((a,b)=>a-b),disagree=rule.disagree??rows.length
  return saved((p,d)=>{
    Object.assign(p,{name:'table.csv',rows:100,total:100,label:null,left:{},omitted:[],unit:'day',columns:columns.map((c,i)=>
      ({index:i,name:'C'+i,letter:'ABCDEFGH'[i],kind:'number',scale:2,base:0,role:'',missing:0,odd:0,tails:0,stored:0,...c}))})
    p.coverage.rows=p.searched=100
    p.rules=[{constant:'0',denominator:'1',blank:false,checked:100,similar:0,proof:{kind:'unique',rival:40},digest:'a'.repeat(64),near:null,...rule,used,disagree,
      rows:rows.map(r=>({label:'',...r})),widest:rows.length?{row:rows[0].row,difference:rows[0].difference}:null}]
    Object.assign(d,{sources:['table.csv'],matched:'100',total:'100'})
    change(p,d)
  })
}
const one=(d,locale='en')=>{const p=verifiedRules(d,owner);assert.ok(p,'the test table is consistent');return {p,formula:bare(ruleText(p,p.rules[0],locale)),text:bare(rulesText(d,p,locale)),
  row:p.rules[0].rows.length?ruleRows(p,p.rules[0],locale).rows[0]:[]}}

test('rules read like the ones people write',()=>{
  const n=columns=>({columns,n:'1'}),names=(...list)=>list.map(name=>({name}))
  const date=name=>({name,kind:'time',scale:0})
  assert.equal(one(made(names('Net','VAT'),{kind:'rate',target:1,terms:[{columns:[0],n:'17'}],denominator:'100'},[])).formula,'VAT = 0.17 × Net')
  assert.equal(one(made(names('Year pay','Month pay'),{kind:'rate',target:1,terms:[n([0])],denominator:'12'},[])).formula,'Month pay = Year pay ÷ 12')
  assert.equal(one(made(names('Boxes','Size','Units'),{kind:'product',target:2,terms:[n([0,1])]},[])).formula,'Units = Boxes × Size')
  assert.equal(one(made(names('In','Out','Left'),{kind:'sum',target:2,terms:[n([0]),{columns:[1],n:'-1'}]},[])).formula,'Left = In − Out')
  assert.equal(one(made([date('Sent'),date('Due')],{kind:'offset',target:1,terms:[n([0])],constant:'30'},[])).formula,'Due = Sent + 30 days')
  assert.equal(one(made([date('Sent'),date('Due')],{kind:'offset',target:1,terms:[n([0])],constant:'30'},[]),'he').formula,'Due = Sent + 30 ימים')
  assert.equal(one(made([date('In'),date('Out'),{name:'Nights'}],{kind:'span',target:2,terms:[{columns:[0],n:'-1'},n([1])]},[])).formula,'Nights = Out − In, in days')
  const share=made([{name:'Rent',percent:true},{name:'Rest',percent:true}],{kind:'parts',target:0,terms:[{columns:[1],n:'-1'}],constant:'1'},
    [{row:9,expected:'0.6',difference:'0.05',values:['0.65','0.4']}])
  assert.deepEqual([one(share).formula,one(share).row],['Rent + Rest = 100%',['9','65%','60%','5%','40%']])
  // Dates, money and values that no short decimal can hold.
  const late=one(made([date('Sent'),date('Due')],{kind:'offset',target:1,terms:[n([0])],constant:'30'},[{row:4,expected:'20474',difference:'-1',values:['20444','20473']}]))
  assert.deepEqual(late.row,['4','2026-01-20','2026-01-21','-1 day','2025-12-22'])
  const third=one(made([{name:'A'},{name:'B',base:2}],{kind:'rate',target:1,terms:[n([0])],denominator:'3'},[{row:7,expected:'10/3',difference:'-1/3',values:['10','3']}]))
  assert.deepEqual([third.formula,third.row],['B = A ÷ 3',['7','3.00','≈ 3.33','≈ -0.33','10']])
})

test('each kind of proof is stated for what it is, and never as an error',()=>{
  const sum={kind:'sum',target:2,terms:[{columns:[0],n:'1'},{columns:[1],n:'1'}]},columns=[{name:'A'},{name:'B'},{name:'Total'}]
  const bad=[{row:5,expected:'3',difference:'1',values:['1','2','4']}]
  const say=(proof,locale,extra={})=>one(made(columns,{...sum,...extra,proof},bad),locale).text
  for(const [proof,en,he] of [
    [{kind:'open',rival:null},'I could not prove that this is the only rule that fits.','לא הצלחתי להוכיח שזה הכלל היחיד שמתאים.'],
    [{kind:'neighbours',rival:12},'Any other sum of neighbouring columns fits at most 12 rows. Other kinds of formula were not ruled out.','נוסחאות מסוג אחר לא נשללו.'],
    [{kind:'restated',rival:1},'another rule connects these columns. Any other rule of this kind fits at most 1 row.','כי כלל נוסף מחבר בין העמודות האלה'],
    [{kind:'unique',rival:0},'Any other fixed weights for these columns fit no rows.','לא מתאימים לאף שורה.']]){
    assert.ok(say(proof,'en').includes(en),say(proof,'en'))
    assert.ok(say(proof,'he').includes(he),say(proof,'he'))
  }
  for(const locale of ['en','he'])assert.doesNotMatch(say({kind:'unique',rival:3},locale),/error|mistake|wrong|שגוי|טעו?ת|שגיא/iu)
  const blank=say({kind:'unique',rival:3},'en',{blank:true})
  assert.match(blank,/Empty cells were counted as 0\./u)
  const stored=one(made([{name:'A',stored:2},...columns.slice(1)],{...sum,proof:{kind:'unique',rival:3}},bad)).text
  assert.match(stored,/2 numbers in “A” are stored as text\. Excel leaves them out of sums\./u)
})

test('a difference that comes from rounding is said to be one, also beside a real one',()=>{
  const columns=[{name:'Net'},{name:'VAT'},{name:'Total'}],n=c=>({columns:[c],n:'1'})
  const rate={kind:'rate',target:1,terms:[{columns:[0],n:'17'}],denominator:'100'},cent={row:9,expected:'12.3471',difference:'0.0029',values:['72.63','12.35']}
  const small=/Every difference is small enough to come from rounding\./u
  assert.match(one(made(columns,rate,[cent])).text,small)
  assert.match(one(made(columns,rate,[cent]),'he').text,/כל ההפרשים קטנים מספיק כדי לנבוע מעיגול\./u)
  assert.doesNotMatch(one(made(columns,rate,[{...cent,difference:'0.0129',values:['72.63','12.36']}])).text,small)
  // A tax in whole numbers is rounded too. A sum of whole numbers is not.
  const whole=columns.map(c=>({...c,scale:0}))
  assert.match(one(made(whole,rate,[{row:9,expected:'25.5',difference:'0.5',values:['150','26']}])).text,small)
  assert.doesNotMatch(one(made(whole,{kind:'sum',target:2,terms:[n(0),n(1)]},[{row:4,expected:'3',difference:'1',values:['1','2','4']}])).text,small)
  // Of two rules that some rows disagree with, only one is about rounding.
  const both=made(columns,{kind:'sum',target:2,terms:[n(0),n(1)]},[{row:4,expected:'117',difference:'-10',values:['100','17','107']}],p=>{
    p.rules.push({...p.rules[0],...rate,used:[0,1],rows:[{label:'',...cent}],widest:{row:9,difference:'0.0029'}});p.available=2})
  const p=verifiedRules(both,owner),text=bare(rulesText(both,p,'en'))
  assert.match(text,/VAT = 0\.17 × Net\n\n99 of 100 rows follow it\. 1 row disagrees\. Every difference is small enough to come from rounding\.\n/u)
  assert.equal(text.match(/come from rounding/gu).length,1)
})

test('a cell that cannot be read is not called empty, and columns beyond the limit are counted as at least',()=>{
  const sum={kind:'sum',target:2,terms:[{columns:[0],n:'1'},{columns:[1],n:'1'}],checked:98},columns=[{name:'A'},{name:'B'},{name:'Total'}]
  assert.match(one(made(columns,sum,[])).text,/ 2 more rows lack a value in one of these columns\./u)
  const odd=[{name:'A',odd:1},...columns.slice(1)]
  assert.match(one(made(odd,sum,[])).text,/ 2 more rows have an empty or unreadable cell in one of these columns\./u)
  assert.match(one(made(odd,sum,[]),'he').text,/ ב־2 שורות נוספות יש תא ריק או לא קריא באחת מהעמודות\./u)
  // The rows that were not checked are named for each of several rules.
  const two=made(columns,sum,[],p=>{p.rules.push({...p.rules[0],kind:'rate',target:1,terms:[{columns:[0],n:'2'}],used:[0,1],checked:100});p.available=2})
  assert.equal(bare(rulesText(two,verifiedRules(two,owner),'en')).match(/more rows lack a value/gu).length,1)
  const wide=made(columns,sum,[],p=>{Object.assign(p,{wide:true,left:{limit:1984}})})
  assert.match(one(wide).text,/More than 1,984 other columns were left out\./u)
  assert.match(one(wide,'he').text,/יותר מ־1,984 עמודות אחרות לא נבדקו\./u)
})

test('a column that holds the difference is named, and only when the rows bear it out',()=>{
  const sum={kind:'sum',target:2,terms:[{columns:[0],n:'1'},{columns:[1],n:'1'}]},columns=['Net','VAT','Total'].map(name=>({name,base:2}))
  const tip={index:9,name:'Tip',letter:'J',rows:1,sign:1},row={row:5,expected:'3',difference:'1.5',values:['1','2','4.5'],near:'1.5'}
  const other={row:8,expected:'5',difference:'7',values:['2','3','12'],near:'0'},third={row:9,expected:'2',difference:'4',values:['1','1','6'],near:'4'}
  const table=(near,rows,change)=>made(columns,{...sum,near},rows,(p,d)=>{const r=p.rules[0];r.widest=rows.reduce((a,b)=>+b.difference>+a.difference?b:a);r.widest={row:r.widest.row,difference:r.widest.difference};change?.(r,p,d)})
  const single=one(table(tip,[row]))
  assert.match(single.text,/The difference is 1\.50\.\n\nThe difference is exactly the value of “Tip” in that row\. This column may belong to the rule\./u)
  // The file does show where the difference comes from.
  assert.doesNotMatch(single.text,/does not show why|come from rounding/u)
  assert.deepEqual(ruleRows(single.p,single.p.rules[0],'en').columns.map(c=>c.name),['Row','Total','Rule gives','Difference','Tip','Net','VAT'])
  assert.deepEqual(single.row,['5','4.50','3.00','1.50','1.50','1.00','2.00'])
  assert.deepEqual(ruleRows(single.p,single.p.rules[0],'en').copy.rows,[['5','4.5','3','1.5','1.5','1','2']])
  assert.match(one(table(tip,[row]),'he').text,/ההפרש שווה בדיוק לערך של “Tip” באותה שורה\. ייתכן שהעמודה הזו היא חלק מהכלל\./u)
  const less=one(table({...tip,sign:-1},[{...row,near:'-1.5'}]))
  assert.match(less.text,/the value of “Tip” in that row with a minus sign\./u)
  assert.match(one(table({...tip,sign:-1},[{...row,near:'-1.5'}]),'he').text,/לערך של “Tip” באותה שורה, בסימן הפוך\./u)
  const most=table({...tip,rows:2},[row,other,third])
  assert.match(one(most).text,/In 2 of these 3 rows the difference is exactly the value of “Tip”\.[^]*The file does not show why a row disagrees\./u)
  assert.match(one(most,'he').text,/ב־2 מתוך 3 השורות האלה ההפרש שווה בדיוק לערך של “Tip”\./u)
  assert.match(one(table({...tip,rows:2},[row,third])).text,/In each of these rows the difference is exactly the value of “Tip”\./u)
  for(const [name,near,rows] of [['too many',{...tip,rows:3},[row,other,third]],['too few',{...tip,rows:1},[row,other,third]],['not bearing it out',tip,[{...row,near:'2'}]],
    ['wrong sign',{...tip,sign:-1},[row]],['no sign',{...tip,sign:0},[row]],['a column of the rule',{...tip,index:1},[row]],['a value alone',null,[row]],
    ['text',tip,[{...row,near:'x'}]],['a letter',{...tip,letter:'j'},[row]],['missing',undefined,[row]]])
    assert.equal(verifiedRules(table(near,rows),owner),undefined,name)
})

test('equal columns are listed with the rows that follow',()=>{
  const pair=(target,from,disagree=0)=>({kind:'equal',target,terms:[{columns:[from],n:'1'}],constant:'0',denominator:'1',blank:false,checked:100,similar:0,
    proof:{kind:'unique',rival:4},digest:'a'.repeat(64),near:null,used:[from,target].sort(),disagree,rows:[],widest:disagree?{row:9,difference:'3'}:null})
  const say=(pairs,locale='en',total=100)=>one(made([{name:'A'},{name:'B'},{name:'C'}],{kind:'equal',target:1,terms:[{columns:[0],n:'1'}]},[],(p,d)=>{
    p.rules=pairs;p.available=pairs.length;p.total=total;d.plan.rules.show='equal';Object.assign(d,{total:String(total),complete:total===100})}),locale).text
  assert.match(say([pair(1,0,2)]),/^Two columns in “table\.csv” are equal in most rows:\n\nB = A · 98 of 100 rows follow it\.\n\nI compared 3 number columns/u)
  assert.match(say([pair(1,0)]),/^Two columns in “table\.csv” are equal in every row:/u)
  assert.match(say([pair(1,0),pair(2,0,2)]),/^2 pairs of columns in “table\.csv” are equal in all or most rows:/u)
  assert.match(say([pair(1,0)],'en',900),/^Two columns in the first 100 rows of “table\.csv” are equal in every row:/u)
  assert.match(say([pair(1,0,2)],'he'),/^שתי עמודות ב־“table\.csv” שוות זו לזו ברוב השורות:/u)
  assert.match(say([pair(1,0),pair(2,0,2)],'he'),/^2 זוגות של עמודות ב־“table\.csv” שווים זה לזה בכל השורות או ברובן:/u)
})

test('finding nothing says what was tested, and a part of a table says so',()=>{
  const none=change=>one2(saved((p,d)=>{Object.assign(p,{status:'none',rules:[],available:0,weak:0,equal:0});change?.(p,d)}))
  const one2=(d,locale='en')=>{const p=verifiedRules(d,owner);assert.ok(p);return bare(rulesText(d,p,locale))}
  assert.equal(none(),`I found no exact rule that connects these columns, so there is no rule to check the rows against. A rule counts only when about 7 of 8 rows or more follow it.

I tested 11 combinations of up to 4 columns, and also longer sums, products and fixed rates.

I compared 4 number and date columns in all 40 rows. 7 other columns were left out. A rule that holds only after rounding is not recognised yet.`)
  assert.match(none(p=>{p.weak=3}),/I left out 3 patterns with too little support to call them rules\./u)
  assert.match(none(p=>{p.equal=2}),/2 pairs of columns are equal in all or most rows\. Ask “which columns are equal\?” to see them\.$/u)
  assert.match(none(p=>{p.coverage.timedOut=true}),/reached its time limit/u)
  const part=saved((p,d)=>{Object.assign(p,{total:900});Object.assign(d,{total:'900',complete:false})})
  assert.match(one2(part),/^1 row in the first 40 rows of “debt-to-the-penny-2011\.csv” disagrees with this rule:[^]*in the first 40 of 900 rows\./u)
  assert.match(one2(part,'he'),/^שורה אחת ב־40 השורות הראשונות של “debt-to-the-penny-2011\.csv” לא מתאימה לכלל הזה:[^]*ב־40 השורות הראשונות מתוך 900\./u)
  // Rows that were not read are never said to agree.
  const agree=(focus,locale)=>one2(made([{name:'A'},{name:'B'}],{kind:'rate',target:1,terms:[{columns:[0],n:'2'}]},[],(p,d)=>{
    p.total=900;Object.assign(d,{total:'900',complete:false});d.plan.rules.focus=focus}),locale)
  assert.match(agree('check','en'),/^No rows in the first 100 rows of “table\.csv” disagree with this rule:/u)
  assert.match(agree('explain','en'),/^This rule connects the columns in the first 100 rows of “table\.csv”:/u)
  assert.match(agree('check','he'),/^לא מצאתי ב־100 השורות הראשונות של “table\.csv” שורות שלא מתאימות לכלל הזה:/u)
})

// Conversations -----------------------------------------------------------------

const grant={id:'a'.repeat(32),version,name:'debt-to-the-penny-2011.csv',files:1,bytes:4515,formats:{csv:1}}
/** A chat whose native side answers each plan with a receipt. */
function chat(answer,{model=false,ref=grant}={}){
  const sent=[],uid=()=>crypto.randomUUID().replaceAll('-','')
  let c={id:owner,title:'t',updated:1,policy:'auto',datasets:[{...ref}],versions:[],messages:[]}
  globalThis.rulesIPC=async(cmd,{message:m})=>{
    if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
    if(cmd==='studio'&&m.op==='capabilities')return {version:'1',platform:'test',tools:{data:true,soul:true}}
    if(cmd==='studio'&&m.op==='data_pressure')return {memoryPressure:'unknown'}
    if(cmd==='infer'&&m.op==='models')return {models:[]}
    if(cmd==='data'&&m.op==='list')return c.datasets.map(r=>({...r}))
    if(cmd==='data'&&m.op==='inspect')return {tables:[],total:0,version:c.datasets[0].version,skipped:0}
    if(cmd==='data'&&m.op==='rules'){
      sent.push(m.plan.rules)
      const {verification:{rules:{owner:_,...rules},...rest},...d}=answer(m.plan.rules,c)
      return structuredClone({...d,rules,plan:m.plan,version:c.datasets[0].version})
    }
    throw Error('unexpected '+cmd+' '+m.op)
  }
  return {sent,get last(){return c.messages.at(-1)},refresh(version){c={...c,datasets:c.datasets.map(r=>({...r,version}))}},
    stop(q){c={...c,messages:[...c.messages,{id:uid(),role:'user',content:q,datasets:c.datasets.map(r=>({...r}))},{id:uid(),role:'assistant',state:'stopped',content:''}]}},
    async ask(content,locale='en'){
      c={...c,messages:[...c.messages,{id:uid(),role:'user',content,localOnly:true,datasets:c.datasets.map(r=>({...r}))}]}
      const reply={id:uid(),role:'assistant',state:'done'}
      try{Object.assign(reply,await execute(c,locale,{installed:[],signal:new AbortController().signal,phase(){},delta(){},evidence:d=>Object.assign(reply,d)}))}
      catch(e){reply.state='error';reply.content=String(e.message)}
      c={...c,messages:[...c.messages,reply]}
      return reply
    }}
}

test('later questions continue from the rule that was shown',async()=>{
  const s=chat(plan=>saved(p=>{if(plan.given||plan.offset)for(const k of ['coverage','equal','searched','within','weak'])if(plan.given)delete p[k];if(!plan.given)p.available=5}))
  const reply=await s.ask("Check this table for rows that don't add up")
  assert.match(reply.content,/^1 row in “debt-to-the-penny-2011\.csv” disagrees/u)
  assert.deepEqual(s.sent[0],{focus:'check',show:'rules',offset:0,file:'',sheet:'',columns:'',given:null})
  assert.ok(verifiedRules(reply.data,owner))
  // The rows come from the same rule, by the places of its columns in the file.
  const rows=await s.ask('Show me those rows')
  assert.deepEqual([s.sent[1].show,s.sent[1].given],['rows',{file:'file',sheet:'',columns:[0,1,2,3],
    rules:[{kind:'sum',target:3,terms:[{columns:[1],n:'1'},{columns:[2],n:'1'}],constant:'0',denominator:'1',blank:false}]}])
  assert.match(rows.content,/I checked all 40 rows\.$/u)
  await s.ask('more rules')
  assert.deepEqual([s.sent[2].offset,s.sent[2].given],[1,null])
  await s.ask('check tot_pub_debt_out_amt only')
  assert.deepEqual([s.sent[3].columns,s.sent[3].offset],['tot_pub_debt_out_amt',0])
  // A new version of the file is searched again. Old rows are not reused.
  s.refresh('f'.repeat(64))
  await s.ask('הצג את השורות האלה','he')
  assert.deepEqual([s.sent[4].given,s.sent[4].show,s.sent[4].columns],[null,'rows','tot_pub_debt_out_amt'])
})

test('a stopped check can be repeated, and a rule that cannot be verified is never shown',async()=>{
  let damaged=false
  const s=chat(()=>saved(p=>{if(damaged)p.rules[0].rows[0].expected='1'}))
  s.stop('What rule connects these columns?')
  await s.ask('check again')
  assert.equal(s.sent[0].focus,'explain')
  damaged=true
  const reply=await s.ask('check again')
  assert.equal(reply.data,undefined)
  assert.match(reply.content,/failed its consistency checks\. No figures were published\./u)
  assert.doesNotMatch(reply.content,/tot_pub/u)
})

test('a file that has no table and a question with a missing column get a plain answer',async()=>{
  const s=chat(()=>saved(),{ref:{...grant,name:'letter.pdf',formats:{pdf:1}}})
  assert.match((await s.ask("Check this table for rows that don't add up")).content,/works on CSV, Excel and OpenDocument tables/u)
  assert.equal(s.sent.length,0)
  // A document has rules and totals of its own, which this check cannot read.
  const policy=chat(()=>saved(),{ref:{...grant,name:'policy.txt',formats:{txt:1}}})
  for(const q of ['What rules are in this file?','Do the totals add up?','Are the calculations correct?','האם הסכומים נכונים?','בדוק את החישובים'])
    assert.doesNotMatch((await policy.ask(q)).content,/works on CSV|פועלת על/u,q)
  assert.equal(policy.sent.length,0)
  const unknown=chat(plan=>plan.columns?saved(p=>{Object.assign(p,{status:'columns',unknown:['Discount'],rules:[],available:0})}):saved())
  await unknown.ask("Check this table for rows that don't add up")
  assert.match((await unknown.ask('check Discount only')).content,/^I don't see a column named “Discount”\.\n\nThe columns I can compare are “record_date”, /u)
})
