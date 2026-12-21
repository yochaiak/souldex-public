// Query expansion only. The source text stays in the language of the dossier.
// Unlisted words, names and technical terms still participate in lexical matching.
const vocabulary = new Map<string, string>()
for (const group of [
  'consciousness awareness conscious mind תודעה תודעת מודעות נפש',
  'thinking think thoughts thought לחשוב חשיבה מחשבה חושב',
  'reality מציאות ממשות',
  'existence exist exists קיום קיימת קיים',
  'worth worthwhile valuable value values ערך כדאי',
  'reasoning argument arguments premise premises טיעון טענה הנחה הנחות',
  'truth true אמת אמיתי נכונה',
  'belief believe believes beliefs believed believing אמונה אמונות להאמין מאמין סבור',
  'prediction predict predicts predictions predictive חיזוי תחזית תחזיות לנבא',
  'measurement measured measuring measurements מדידה מדידות למדוד',
  'survival surviving survive survives הישרדות לשרוד',
  'perception perceive perceived sensations sensation senses sensory תפיסה תחושה חושים',
  'objective independently independent אובייקטיבי עצמאית עצמאי',
  'success successful succeeds successfully הצלחה מצליח',
  'inequality inequalities unequal פערים אי־שוויון',
  'coercion force coercive compulsion כפייה',
  'knowledge know knowing epistemology ידע ידיעה לדעת יודעים',
  'evidence observation observations proof empirical demonstration demonstrate demonstrates ראיות ראיה הוכחה הוכחות ניסוי תצפית',
  'uncertainty uncertain doubt doubts doubting doubtful ספק ספקות לפקפק',
  'certainty certain ודאות וודאות ודאי ודאית',
  'intellect understanding שכל הבנה',
  'assent assenting affirm affirmation אישור הסכמה להסכים',
  'judgment judgement judgments judgements שיפוט שיפוטים',
  'suspend suspending suspension withholding withhold להשהות השהיה השהיית',
  'volition volitions willing רצון לרצות',
  'error errors mistake mistakes טעות טעויות לטעות',
  'necessity necessary necessarily הכרח הכרחי בהכרח',
  'substance substances עצם עצמים',
  'extension extended התפשטות מתפשט',
  'body bodies bodily גוף גופים גופני',
  'idea ideas רעיון רעיונות אידאה אידיאות',
  'passion passions affect affects רגש רגשות היפעלויות',
  'dream dreaming dreams חלום לחלום חלומות',
  'imagine imagining imagination דמיון לדמיין',
  'logic logical reason לוגיקה הגיון היגיון תבונה',
  'philosophy philosophical פילוסופיה פילוסופי',
  'ethics morality moral ethical virtue מוסר מוסרי אתיקה מידות',
  'freedom liberty free חירות חופש חופשי חופשית',
  'choice choose choices בחירה לבחור בחירות',
  'cause causation causal סיבה סיבתיות גורם',
  'responsibility blame guilt אחריות אשמה להאשים',
  'equality equal שוויון שויון שווים',
  'democracy democratic דמוקרטיה דמוקרטי',
  'politics political government פוליטיקה שלטון ממשלה מדינה',
  'law legal laws חוק חוקים משפט',
  'justice injustice justly צדק עוול',
  'rights זכויות זכות',
  'peace diplomacy treaty negotiation compromise שלום פשרה הסכם דיפלומטיה פיוס',
  'war conflict violence מלחמה סכסוך אלימות מאבק',
  'religion religious faith דת דתית',
  'god divine theology אלוהים אלהים אלוהי אלוהות תיאולוגיה',
  'love אהבה לאהוב',
  'death dying mortality מוות למות תמותה',
  'life living lives חיים לחיות',
  'meaning purpose תכלית משמעות מטרה',
  'beauty beautiful aesthetics יופי יפה אסתטיקה',
  'art painting artist artistic אמנות אומנות ציור',
  'poetry poem שירה שיר',
  'theory theories תורת תאוריה תיאוריה',
  'literature writing ספרות כתיבה',
  'language words שפה מילים לשון',
  'history historical היסטוריה עבר היסטורי',
  'education school teaching learning חינוך למידה ללמד הוראה',
  'economics economic market markets trade כלכלה שוק מסחר',
  'wealth money poverty capital כסף הון עושר עוני',
  'science scientific מדע מדעי המדעית',
  'mathematics math mathematical numbers equation geometry מתמטיקה חשבון מתמטית מספרים משוואה גאומטריה',
  'physics physical פיזיקה פיסיקה פיזיקלי',
  'quantum quanta קוונטים קוונטית קוונטי',
  'relativity יחסות',
  'simultaneity simultaneous סימולטניות',
  'gravity gravitation כבידה',
  'light אור',
  'time זמן',
  'clock clocks שעון שעונים',
  'space spacetime מרחב חלל',
  'astronomy stars planetary אסטרונומיה כוכבים',
  'technology טכנולוגיה',
  'machine machines מכונה מכונות',
  'computer computation computing מחשב מחשבים חישוב',
  'algorithm algorithms אלגוריתם',
  'intelligence ai artificial בינה מלאכותית אינטליגנציה',
  'nature natural טבע טבעי',
  'biology ביולוגיה',
  'species מינים',
  'evolution evolutionary אבולוציה',
  'selection ברירה',
  'medicine medical disease רפואה מחלה',
  'women woman gender נשים אישה מגדר',
  'society social community חברה חברתית קהילה',
  'invented invention invent המצאה המציא המציאו',
  'discovery discover discovered גילוי גילה גילו',
]) {
  const words = group.split(' ')
  for (const word of words) vocabulary.set(word, words[0])
}
const stop = new Set(
  (
    'even every any being beings human humans genuinely only often someone something claim claims makes make made express much still same would such might really first own ways a an are am as at and be been but by can could did do does for from has have he her him his how i if in into is it its me my of on or our she should so that the their them then there they this to us was we were what when where which who why will with would you your yes no about own only two one more some something other than thus had not also such very ' +
    'אם את אתה אתם אני אבל או על גם רק כי זה של יש אין מה איך למה מדוע האם אנחנו הוא היא כן לא כך זאת עם לי לך לנו יותר אפשר יכולה יכול כמו בין כל'
  ).split(' '),
)

export function fold(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
}

export function terms(value: string): Set<string> {
  const words = new Set<string>()
  if (/(?:ידע|ידיעה)\s+(?:מוקד[מם]ת?|מראש)|מראש\s+ידוע|prior knowledge/i.test(value))
    words.add('foreknowledge')
  // Keep the modal verb out of the index while retaining the philosophical noun.
  if (/\b(?:(?:the|our|his|her|human|free|of) will|will and intellect)\b/i.test(value)) words.add('volition')
  if (/free will|בחירה חופשית|רצון חופשי/i.test(value)) words.add('choice')
  if (/אי[־ -]שוויון/u.test(value)) words.add('inequality')
  for (let word of fold(value).match(/[\p{L}\p{N}]{2,}/gu) ?? []) {
    if (stop.has(word)) continue
    if (!vocabulary.has(word) && /^[ובהכלמש]/u.test(word)) {
      word = [word.slice(1), word.slice(2)].find((w) => vocabulary.has(w)) ?? word
    }
    if (word === 'שוויון' && words.has('inequality')) continue
    words.add(vocabulary.get(word) ?? word)
    if (words.size >= 96) break
  }
  return words
}

export function overlap(left: Set<string>, right: Set<string>) {
  let count = 0
  for (const word of left) if (right.has(word)) count++
  return count
}

