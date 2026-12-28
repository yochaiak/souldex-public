import assert from 'node:assert/strict'
import {test} from 'node:test'
import {classifyFactualRisk,reviewFactualAnswer,ordinaryStream,prefersRevision} from '../src/chat/factualReliability.ts'

const review=(text,options={})=>reviewFactualAnswer(text,{risk:'complex',locale:'en',question:'Explain this hypothesis',...options})

test('factual risk is proportional and bilingual',()=>{
  for(const question of ['Hello!', 'תודה רבה', 'Write a fictional short story'])assert.equal(classifyFactualRisk(question),'ordinary')
  for(const question of ['Prove the theorem','מה ההשלכות של ההשערה?','Who first discovered it?'])assert.equal(classifyFactualRisk(question),'complex')
  assert.equal(classifyFactualRisk('Describe the appearance of fog'),'factual')
  assert.equal(classifyFactualRisk('Read this',true),'complex')
})

test('exact independent witnesses cannot be replaced with swapped predicates, units, or invented citations',()=>{
  const evidence=[{id:1,text:'A preceded B. The disk holds 8 GB. The rate increased by 3%.'}]
  const answer=review('A preceded B [S1]. B preceded A [S1]. The disk holds 8 Gb [S1]. The rate decreased by 3% [S1]. A preceded B [S99].',{evidence,question:'What are the rates and dates?'})
  assert.equal(answer.audit.counts.source,4)
  assert.equal(answer.audit.counts.provisional,3)
  assert.doesNotMatch(answer.content,/\[S99\]/u)
  assert.equal((answer.content.match(/\[S1\]/gu)??[]).length,4)
  assert.match(answer.content,/> The disk holds 8 GB\. \[S1\]/u)
  assert.match(answer.content,/> The rate increased by 3%\. \[S1\]/u)
})

test('unverified precise attributions and overstrong consequences are held or qualified without a topic-specific rule',()=>{
  const raw='This is a conjecture about a particular class of functions. It was introduced by the Marvellan Institute in 1903. If solved, it will enable perfect prediction of every result [S99].'
  const answer=review(raw)
  assert.match(answer.content,/conjecture/u)
  assert.doesNotMatch(answer.content,/Marvellan|perfect prediction|S99/u)
  assert.equal(answer.audit.counts.omitted,2)
  assert.match(answer.content,/independently verify/u)
  const he=review('זו השערה לגבי משפחה של פונקציות. מכון פלוני פרסם אותה בשנת 1825. הדבר יאפשר לחזות במדויק כל תוצאה.',{locale:'he',question:'מה משמעות ההשערה?'})
  assert.doesNotMatch(he.content,/פלוני|לחזות במדויק/u)
  assert.match(he.content,/לא.*אמת/u)
})

test('standalone arithmetic equalities are independently checked even without sources',()=>{
  const checked=review('17 * (12 - 2) = 190\n99999999999999999999 + 1 = 100000000000000000000')
  assert.match(checked.content,/17 \* \(12 - 2\) = 170/u)
  assert.doesNotMatch(checked.content,/190/u)
  const negative=review('-2 + 1 = 3')
  assert.equal(negative.content,'-2 + 1 = -1')
  assert.equal(negative.audit.counts.computed,1)
  assert.equal(checked.audit.counts.computed,2)
  assert.equal(checked.audit.counts.provisional,0)
  assert.doesNotMatch(checked.content,/independently verify/u)
})

test('spaced digits cannot be joined into an exact arithmetic answer',()=>{
  const en=review('2 3 + 1 = 25',{question:'Can you check my arithmetic?'})
  assert.match(en.content,/space between digits/u)
  assert.doesNotMatch(en.content,/2 3|= 24/u)
  assert.deepEqual(en.audit.counts,{source:0,computed:0,provisional:0,omitted:1})
  assert.equal(en.needsReview,false)

  const he=review('9 − 1\u202f2 = -3',{locale:'he',question:'האם החישוב נכון?'})
  assert.match(he.content,/רווח בין ספרות/u)
  assert.doesNotMatch(he.content,/= -3/u)
  assert.deepEqual(he.audit.counts,en.audit.counts)
  assert.equal(he.needsReview,false)

  const text='8 + 2 = 1 0'
  const source=review(text+' [S1]',{question:'What does the attached note say?',evidence:[{id:1,text}]})
  assert.match(source.content,/> 8 \+ 2 = 1 0 \[S1\]/u)
  assert.match(source.content,/space between digits/u)
  assert.deepEqual(source.audit.counts,{source:1,computed:0,provisional:0,omitted:1})
  assert.equal(source.needsReview,false)

  for(const correct of ['23 + 1 = 24','9 − 12 = -3','8 + 2 = 10']){
    const answer=review(correct)
    assert.equal(answer.content,correct)
    assert.equal(answer.audit.counts.computed,1)
    assert.equal(answer.needsReview,false)
  }
})

test('a second model draft cannot become independent evidence by self-assertion',()=>{
  const draft=review('An institute confirmed this claim in 1996.')
  const revised=review('I verified this independently. The phenomenon may be explained by a common mechanism.',{revised:true})
  assert.equal(revised.audit.counts.source,0)
  assert.equal(revised.audit.counts.computed,0)
  assert.equal(typeof prefersRevision(draft,revised),'boolean')
})

test('ordinary streaming releases safe small utterances and holds unexpected consequential text',()=>{
  const parts=[]; const push=ordinaryStream(x=>parts.push(x))
  push('Hello! The sky is made of cheese. ');push('Later.')
  assert.equal(parts.join(''),'Hello! ')
})

test('literal evidence keeps superscripts and interrogative punctuation distinct',()=>{
  const result=review('32 is 9. Alice stole $10.',{evidence:[{id:1,text:'3² is 9. Alice stole $10?'}],question:'What are the numbers?'})
  assert.doesNotMatch(result.content,/32 is 9\. \[S1\]/u)
  assert.doesNotMatch(result.content,/Alice stole \$10\. \[S1\]/u)
  const invisible=review('23 is 6.',{evidence:[{id:1,text:'2\u20623 is 6.'}],question:'What are the numbers?'})
  assert.doesNotMatch(invisible.content,/23 is 6\. \[S1\]/u)
})
test('a conditional or contrastive claim cannot lend its certainty to a separate superlative conclusion',()=>{
  const result=review('The result does not give a perfect prediction, but it guarantees maximal accuracy. It is an open conjecture.')
  assert.doesNotMatch(result.content,/guarantees maximal accuracy/u)
  assert.match(result.content,/open conjecture/u)
  assert.match(result.content,/does not give a perfect prediction/u)
})
test('a negated claim cannot qualify an independently asserted coordinated consequence',()=>{
  const en=review('The method does not guarantee perfect accuracy and it guarantees maximal accuracy.')
  assert.match(en.content,/does not guarantee perfect accuracy/u)
  assert.doesNotMatch(en.content,/guarantees maximal accuracy/u)
  const he=review('השיטה אינה מאפשרת חיזוי מושלם והיא מבטיחה את הדיוק המרבי.',{locale:'he',question:'מה מוכח?'})
  assert.match(he.content,/אינה מאפשרת חיזוי מושלם/u)
  assert.doesNotMatch(he.content,/מבטיחה את הדיוק המרבי/u)
  const shared=review('The method does not guarantee speed and perfect accuracy.')
  assert.match(shared.content,/does not guarantee speed and perfect accuracy/u)
  const sharedHe=review('השיטה אינה מבטיחה מהירות ודיוק מרבי.',{locale:'he',question:'מה מוכח?'})
  assert.match(sharedHe.content,/אינה מבטיחה מהירות ודיוק מרבי/u)
})

test('an unsupported paraphrase retains the actual source passage and a valid citation separately',()=>{
  const result=review('The answer is yes [S1].',{evidence:[{id:1,text:'בדיקה בלבד.'}],question:'What was said in the recording?'})
  assert.match(result.content,/בדיקה בלבד\. \[S1\]/u)
  assert.doesNotMatch(result.content,/yes\s*\[S1\]/u)
  assert.equal(result.audit.counts.source,1)
  assert.equal(result.audit.counts.provisional,1)
})

test('unsupported optimality claims are removed in both languages while retaining the bounded premise',()=>{
  const en=review('The theorem remains open. Its error is as small as possible.')
  assert.doesNotMatch(en.content,/as small as possible/u)
  const he=review('התוצאה אינה מאפשרת חיזוי מושלם, אך היא מבטיחה את הדיוק המרבי. השגיאה מינימלית ככל האפשר.',{locale:'he',question:'מה מוכח?'})
  assert.match(he.content,/אינה מאפשרת חיזוי מושלם/u)
  assert.doesNotMatch(he.content,/מבטיחה|מינימלית/u)
})

test('short labels do not receive factual disclaimers, but direct factual answers do',()=>{
  assert.equal(review('General discussion',{question:'Suggest a topic label'}).content,'General discussion')
  assert.equal(review('דיון כללי',{question:'הצע כותרת לשיחה',locale:'he'}).content,'דיון כללי')
  assert.equal(review('Common Records',{question:'What is the short title of the regulation?'}).audit.counts.provisional,1)
  assert.equal(review('זכויות עובדים',{question:'מהי הכותרת הקצרה של המסמך?',locale:'he'}).audit.counts.provisional,1)
  assert.equal(review('Yes',{question:'Does the theorem prove the premise?'}).audit.counts.provisional,1)
  assert.equal(review('John Smith',{question:'Who discovered this?'}).audit.counts.provisional,1)
  const capital=review('Belmopan',{risk:'factual',question:'What is the capital of Belize?'})
  assert.equal(capital.audit.counts.provisional,1)
  assert.match(capital.content,/independently verify/u)
  const material=review('קוורץ כחול',{locale:'he',question:'מהו החומר שנבחר?',evidence:[{id:1,text:'קוורץ כחול'}]})
  assert.equal(material.audit.counts.source,1)
  assert.match(material.content,/קוורץ כחול \[S1\]/u)
  const unsupported=review('White quartz',{question:'What material was selected?',evidence:[{id:1,text:'Blue quartz'}]})
  assert.equal(unsupported.audit.counts.provisional,1)
  assert.match(unsupported.content,/> Blue quartz \[S1\]/u)
})

test('a false equality in an actual source remains a quoted statement beside the independent correction',()=>{
  const answer=review('5 − 3 = 9 [S1]',{evidence:[{id:1,text:'5 − 3 = 9'}],question:'What does the attached text say?'})
  assert.match(answer.content,/5 − 3 = 9 \[S1\]/u)
  assert.match(answer.content,/5 − 3 = 2/u)
  assert.equal(answer.audit.counts.source,1)
  assert.equal(answer.audit.counts.computed,1)
  assert.equal(answer.needsReview,false)
})

test('two separate values in one current authorized capture receive distinct original passage witnesses',()=>{
  const draft='טמפרטורת המבחנה היא 28 מעלות [S1]. זמן הדגירה הוא 33 דקות [S1].'
  const result=review(draft,{locale:'he',question:'מה טמפרטורת המבחנה וזמן הדגירה?',evidence:[{id:1,text:'Lab sheet. Tube temperature: 28 Celsius. Incubation duration: 33 minutes. Current protocol.'}]})
  assert.match(result.content,/> Tube temperature: 28 Celsius\. \[S1\]/u)
  assert.match(result.content,/> Incubation duration: 33 minutes\. \[S1\]/u)
  assert.equal(result.audit.counts.source,2)
  assert.equal(result.audit.counts.provisional,2)
})

test('unbound entity and record absence is distinguished from local epistemic uncertainty in both languages',()=>{
  const en=review('I cannot provide the date because there is no record of that publication. No such institute exists. Please check the title.',{question:'When was it published?'})
  assert.match(en.content,/I cannot provide the date\./u)
  assert.match(en.content,/Please check the title/u)
  assert.doesNotMatch(en.content,/no record of|no such institute exists/u)
  assert.equal(en.audit.counts.omitted,2)
  const he=review('איני יכול למסור תאריך כי אין תיעוד של הפרס במאגרים. המוסד אינו קיים. ייתכן שהשם שגוי.',{locale:'he',question:'מתי הוענק הפרס?'})
  assert.match(he.content,/איני יכול למסור תאריך\./u)
  assert.match(he.content,/ייתכן שהשם שגוי/u)
  assert.doesNotMatch(he.content,/אין תיעוד של הפרס|המוסד אינו קיים/u)
  assert.equal(he.audit.counts.omitted,2)
  for(const text of ['I could not independently verify the publication date.','There is no evidence here to confirm the claimed publication date.',
    'It may be a fictional institution.','There is no integer solution to the equation x² = 2.',
    'If there is no record of a renewal, the register should be checked.','Is there no record of the publication?',
    'It is possible that there is no record of the publication.']){
    const answer=review(text,{question:'What can be established?'})
    assert.ok(answer.content.includes(text),text)
    assert.equal(answer.audit.counts.omitted,0,text)
  }
  for(const text of ['לא הצלחתי לאמת את תאריך הפרסום באופן עצמאי.','אין כאן די מידע כדי לקבוע את תאריך הפרסום.',
    'ייתכן שמדובר במוסד בדיוני.','אין פתרון שלם למשוואה x² = 2.',
    'אם אין תיעוד של החידוש, אפשר לבקש את המרשם המלא.','האם אין תיעוד של הפרסום?','ייתכן כי אין תיעוד של הפרסום.']){
    const answer=review(text,{locale:'he',question:'מה ידוע על המוסד ומתי פורסם האטלס?'})
    assert.ok(answer.content.includes(text),text)
    assert.equal(answer.audit.counts.omitted,0,text)
  }
  const creative='No such institution exists in my imaginary kingdom.'
  assert.equal(review(creative,{risk:'ordinary',question:'Write a fictional short story'}).content,creative)
  const coordinated=review('There is no evidence here to confirm the date, but no such institute exists.')
  assert.match(coordinated.content,/There is no evidence here to confirm the date\./u)
  assert.doesNotMatch(coordinated.content,/no such institute exists/u)
})

test('contractions and emphatic negation do not turn missing evidence into a verified absence',()=>{
  for(const sentence of ["There isn't any record of the publication.", 'There aren’t any records of the publication.',
    "There wasn't a record of the publication.", 'There weren’t any records of the publication.']){
    const result=review(sentence)
    assert.ok(!result.content.includes(sentence),sentence)
    assert.equal(result.audit.counts.omitted,1,sentence)
    assert.equal(result.needsReview,false,sentence)
  }
  const en=review("I cannot confirm the date because there isn't any record of the publication.")
  assert.match(en.content,/I cannot confirm the date\./u)
  assert.doesNotMatch(en.content,/isn't any record/u)
  const he=review('איני יכול לקבוע מתי הוענק הפרס כי אין אף רישום שלו במרשם.',{locale:'he'})
  assert.match(he.content,/איני יכול לקבוע מתי הוענק הפרס\./u)
  assert.doesNotMatch(he.content,/אין אף רישום/u)

  for(const [locale,text] of [
    ['en','There isn’t any evidence here to confirm the publication date.'],
    ['en','There isn’t any evidence here that the document was published.'],
    ['en',"If there isn't a record of renewal, ask for the full register."],
    ['he','אין אף ראיה כאן שמאשרת את מועד הפרסום.'],
    ['he','אין אף ראיה כאן לכך שהמסמך פורסם.'],
    ['he','אם אין אף רישום של חידוש, אפשר לבקש את המרשם המלא.']
  ]){
    const result=review(text,{locale,question:locale==='he'?'מתי המסמך פורסם?':'When was the record published?'})
    assert.ok(result.content.includes(text),text)
    assert.equal(result.audit.counts.omitted,0,text)
  }
  for(const [locale,text] of [
    ['en',"There isn't any record of renewal in the selected register."],
    ['he','אין אף רישום של חידוש במרשם שנבחר.']
  ]){
    const result=review(text+' [S1]',{locale,evidence:[{id:1,text}]})
    assert.ok(result.content.includes(text+' [S1]'),text)
    assert.equal(result.audit.counts.source,1)
    assert.equal(result.audit.counts.omitted,0)
  }
})

test('a bullet in front of an equality is not a minus sign',()=>{
  // A local model wrote this list. It was shown as -2, -36 and -24.
  const list='- 5 + 3 = 8\n- 12 × 3 = 36\n- 20 − 4 = 16'
  for(const text of [list,list.replace(/^- /gmu,'* '),list.replace(/^- /gmu,'+ '),'- 5 + 3 = 8\n  - 12 × 3 = 36','- **5 + 3 = 8**','- (2 + 3) × 4 = 20','- -5 + 3 = -2','-5 + 3 = -2']){
    const result=review(text,{question:'Work these out as a list.'})
    assert.equal(result.content,text)
    assert.equal(result.audit.counts.computed,text.split('\n').length,text)
    assert.equal(result.audit.counts.provisional,0,text)
  }
  const wrong=review('- 5 + 3 = 9\n  * 12 × 3 = 35\n- 20 − 4 = 16',{question:'Work these out as a list.'})
  assert.equal(wrong.content,'- 5 + 3 = 8\n  * 12 × 3 = 36\n- 20 − 4 = 16')
  // Only minus five makes this true. Without the space it reads as a number.
  assert.equal(review('- 5 + 3 = -2').content,'-5 + 3 = -2')
  assert.equal(review('-5 + 3 = 8').content,'-5 + 3 = -2')
  assert.match(review('- 2 3 + 1 = 25').content,/space between digits/u)
  const evidence=[{id:1,text:'28 + 12 = 40\n28 + 12 = 4 0'}],question='What does the note say about the total?'
  assert.equal(review('- 28 + 12 = 40 [S1]',{question,evidence}).content,'- 28 + 12 = 40 [S1]')
  const spaced=review('- 28 + 12 = 4 0 [S1]',{question,evidence}).content
  assert.match(spaced,/^> 28 \+ 12 = 4 0 \[S1\]\n\n[^\n]*space between digits/u)
})

test('an absence that an attached source states is reported and not denied in either language',()=>{
  const cases=[
    ['en','Is there a record of renewal in the attached register?',"There isn't any record of renewal in the selected register.",[
      'The file "register.pdf" states: "There isn\'t any record of renewal in the selected register." [S1]',
      'The attached register states that there isn\'t any record of renewal, as shown on page 1 [S1].',
      'Based on the attached register, there is no record of renewal.',
      'There is no record of renewal in the attached register [S1].']],
    ['he','האם יש במרשם המצורף רישום של חידוש?','אין אף רישום של חידוש במרשם שנבחר.',[
      'במרשם המצורף נכתב: "אין אף רישום של חידוש במרשם שנבחר." [S1]',
      'המרשם כולל את המשפט: "אין אף רישום של חידוש במרשם שנבחר."',
      'אין רישום של חידוש במרשם שנבחר. [S1]',
      'אין שום רישום של חידוש במרשם המצורף.']]]
  const denial=/I do not have independent evidence here|אין לי כאן ראיה עצמאית/u
  for(const [locale,question,source,replies] of cases)for(const reply of replies){
    const said=reply.replace(/\s*\[S1\]/u,''),options={locale,question}
    const supported=review(reply,{...options,evidence:[{id:1,text:'Renewal register\n'+source}]})
    assert.ok(supported.content.includes(said),reply)
    assert.ok(supported.content.includes('> '+source+' [S1]'),reply)
    assert.equal(supported.audit.counts.omitted,0,reply)
    // The same words are still withheld when no attached sentence states them.
    const unrelated=locale==='he'?'המרשם נפתח בשנת 2024.':'The register was opened in 2024.'
    const conditional=locale==='he'?'אם אין רישום של חידוש במרשם שנבחר, יש לפנות למשרד.':'If there is no record of renewal in the selected register, ask the office.'
    const disputed=locale==='he'?'אין רישום של חידוש במרשם שנבחר, אבל נמצאה קבלה.':'There is no record of renewal in the selected register, but a receipt was found.'
    for(const text of [undefined,unrelated,conditional,disputed]){
      const result=review(reply,{...options,evidence:text?[{id:1,text}]:[]})
      assert.match(result.content,denial,reply+' / '+text)
      assert.ok(!result.content.includes(said),reply+' / '+text)
    }
  }
  const evidence=[{id:1,text:"There isn't any record of renewal in the selected register."}]
  for(const wider of ['There is no record of renewal in any archive.','There is no record of payment.','There is no record.'])
    assert.match(review(wider,{question:'Is there a record?',evidence}).content,denial,wider)
})

test('a note about an unverified detail stays out of displayed formulas',()=>{
  // The answer of the local model to "Convert 5 kilometers to miles and show the calculation."
  for(const [open,close] of [['$$','$$'],['\\[','\\]']]){
    const formula=open+'\n1 \\text{ kilometer} = 0.621371 \\text{ miles}\n'+close
    const {content,audit}=review('To convert kilometers to miles, use the conversion factor:\n\n'+formula+
      '\n\nNow, multiply 5 kilometers by this factor.\n\nSo, 5 kilometers is approximately 3.11 miles. A marathon is 42.195 km long.',
      {risk:'factual',question:'Convert 5 kilometers to miles and show the calculation.'})
    assert.ok(content.includes(formula),content)
    assert.equal(content.match(/\(unverified detail\)/gu)?.length,1)
    assert.match(content,/42\.195 km long\. \(unverified detail\)$/u)
    assert.match(content,/^This is my best explanation/u)
    assert.ok(audit.counts.provisional>1)
  }
  const single=review('$$ 1 \\text{ km} = 0.621371 \\text{ miles} $$\nThe trip takes 12 hours.',{risk:'factual',question:'Convert it.'}).content
  assert.match(single,/\\text\{ miles\} \$\$\nThe trip takes 12 hours\. \(unverified detail\)$/u)
  const he=review('ההמרה היא:\n\\[\n5 \\times 0.621371 = 3.106855\n\\]\nהמרחק הוא 5 מטר.',{risk:'factual',locale:'he',question:'המר 5 קילומטרים למיילים'}).content
  assert.match(he,/3\.106855\n\\\]\nהמרחק הוא 5 מטר\. \(פרט שלא אומת\)$/u)
})

test('exact authorized record absence remains a literal source claim and a mismatched source does not prove a global absence',()=>{
  const text='There are no records of a renewal in the selected 2025 register.'
  const en=review(text+' [S1]',{question:'What does the selected register say?',evidence:[{id:1,text}]})
  assert.equal(en.audit.counts.source,1);assert.equal(en.audit.counts.omitted,0)
  assert.match(en.content,/There are no records of a renewal in the selected 2025 register\. \[S1\]/u)
  const heText='אין תיעוד של חידוש במרשם שנבחר.'
  const he=review(heText+' [S1]',{locale:'he',question:'מה כתוב במרשם?',evidence:[{id:1,text:heText}]})
  assert.equal(he.audit.counts.source,1);assert.equal(he.audit.counts.omitted,0)
  assert.match(he.content,/אין תיעוד של חידוש במרשם שנבחר\. \[S1\]/u)
  const contradicted=review('There is no record of the institution in any database [S1].',{question:'Is the institution recorded?',
    evidence:[{id:1,text:'The selected catalog lists the institution as record 7.'}]})
  assert.doesNotMatch(contradicted.content,/no record of the institution in any database/u)
  assert.match(contradicted.content,/> The selected catalog lists the institution as record 7\. \[S1\]/u)
  assert.ok(contradicted.audit.counts.omitted);assert.equal(contradicted.audit.counts.source,1)
})

test('a passage of a workbook is shown without the tail of binary arithmetic',()=>{
  const {content}=review('The shelf order came to 8,099.10 in January.',{risk:'factual',evidence:[{id:1,text:'Orders\nA3: 1002\tB3: 2026-01-15\tC3: Shelf\tH3*: 8099.099999999999'}]})
  assert.match(content,/Source passages/);assert.ok(content.includes('H3\\*: 8099.1')&&!content.includes('0999'),content)
})
