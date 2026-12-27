import type {Message} from './kinds'
import {atHome,business,classMatter,classMatterHebrew,everyday,harms,light,matter,matterHebrew,offered,ownMatter} from './everydayWords.ts'
import {commonForms} from './hebrewForms.ts'
import {briefChange,documentChange,onlyPolite,requestWords} from './requestWords.ts'
import {provisional} from './factualReliability.ts'

// A letter to the landlord, an invitation or a shopping list is the text of the
// person who asks for it. They copy it and send it, so nothing may be added to
// it. A text that informs about the world keeps the warning about unverified
// facts, and so does every request that is not clearly one or the other.

// "World War I", "type I diabetes" and "the US" are not the person who asks.
const nobody=(text:string)=>text.replace(/\b(war|type|phase|stage|elizabeth|charles|james|francis|henry|napoleon|william|nicholas|alexander|catherine|george|edward) i(?=\s*(?:[.,;:!?)]|$)|\s(?!(?:am|was|have|had|will|would|can|could|did|do|need|want|feel|think|got|get|went|saw|like|love|hope|know)\b))/giu,'$1 1')
  .replace(/(?<=[a-z] )US(?!\p{L})|\bU\.S\.(?:A\.)?|\bUSA\b/gu,'America')
const normalized=(text:string)=>commonForms(nobody(text.normalize('NFKC')).replace(/[\u0591-\u05bd\u05bf-\u05c7]/gu,'').replace(/[’׳]/gu,"'").replace(/[״“”]/gu,'"').replace(/־/gu,'-').replace(/[^\S\n]+/gu,' ').trim())
const word=(source:string)=>'(?<![\\p{L}\\p{N}])(?:'+source+')(?![\\p{L}\\p{N}])'

// What people write to other people. "Application" alone can be a program, and
// "list" alone a list of facts.
const englishKind='(?:cover |thank[- ]you |business |job |formal |complaint |resignation |application |reference |recommendation |apology |love |farewell |follow-?up )*letters?|(?:text |voice |whatsapp |chat |birthday |sms |thank[- ]you |away |out[- ]of[- ]office )*messages?|out[- ]of[- ]office(?: (?:reply|note|e-?mail))?|auto-?reply|whatsapps?|sms|text(?= (?:to|for) )|e-?mails?|invitations?|invites?|'+
  '(?:greeting|birthday|thank[- ]you|get[- ]well|condolence|sympathy|christmas|holiday|new year(?:\'s)?|wedding|anniversary|farewell|sorry|love|valentine|post) ?cards?|card(?= (?:to|for|thanking|congratulating|wishing|inviting) )|greetings?|(?:birthday |wedding |holiday |good |best )?wishes|condolences|toasts?|speech|eulogy|obituary|notices?|signs?|(?:door |thank[- ]you |absence |excuse |sick |welcome )?notes?|reminders?|'+
  '(?:classified |job )?(?:ads?|adverts?|advertisements?)|(?:job |flat |apartment |house |sales? )listings?|(?:facebook |instagram |linkedin |social media |blog |forum )?posts?|captions?|status update|announcements?|complaints?|appeal|(?:poster|flyer|banner|sign) text|poster(?= for )|flyer(?= for )|prayer|sermon|voicemail greeting|card(?= saying )|'+
  'job application|application(?= (?:for|to) (?:an? |the |my )?(?:[\\p{L}-]+ ){0,4}(?:job|position|role|post|course|place|grant|scholarship|visa|internship|leave|flat|apartment)\\b)|resignation|cv|résumé|resume|reference(?= for (?:my|our|his|her|an? ))|(?<=\\b(?:my|our) (?:[\\p{L}-]+ ){1,3}an? (?:[\\p{L}-]+ )?)reference|recommendation(?= for (?:my|our) )|apology|thank[- ]you(?= (?:to|for) )|request(?= (?:to|for) )|'+
  '(?:reply|response|answer)(?= to (?:the |this |my |our |his |her |their |an? )?(?:[\\p{L}-]+ ){0,3}(?:letter|e-?mail|message|offer|invitation|complaint|review|comment|customer|client|landlord|tenant|teacher|boss|neighbou?r|post)\\b)|'+
  '(?:shopping|grocery|to-?do|packing|guest|gift|wish|chores?|task|errands?|moving) (?:check-?)?lists?|(?:dating |short |professional |linkedin |personal )bio|(?:dating|tinder|linkedin) profile|description(?= (?:of|for) (?:my|our)\\b)|(?:birthday|love|anniversary|wedding|valentine|christmas|farewell|retirement) (?:poem|verse|rhyme)s?|review(?= (?:for|of|about) (?:my|our)\\b)|instructions(?= for (?:the|our|my) (?:[\\p{L}-]+ ){0,2}(?:baby-?sitter|sitter|nanny|cleaner|guests?|neighbou?r|house-?sitter|cat-?sitter|dog-?sitter|gardener|grandparents)\\b)'
const hebrewKind='מכתב(?:ים|י)?|הודע(?:ה|ת|ות)|סמס|וו?א?טסאפ|וו?א?צאפ|(?:אי)?מייל(?:ים)?|דוא"ל|הזמנ(?:ה|ת|ות)|ברכ(?:ה|ת|ות)|איחול(?:ים|י)?|כרטיס (?:ברכה|יום הולדת|תודה|החלמה|פרידה)|גלוי(?:ה|ת)|נאום|נאומים|דברי (?:פתיחה|תודה|פרידה|הספד|ברכה|סיום)|'+
  'מודע(?:ה|ת|ות)|שלט(?:ים)?|פתק(?:ים|ית)?|פוסט(?:ים)?|סטטוס|כיתוב|תזכור(?:ת|ות)|בקש(?:ה|ת)|תלונ(?:ה|ת|ות)|ערעור|מועמדות|קורות חיים|המלצה(?= (?:ל|על )[^.:]{0,40}(?:שלי|שלנו)(?![א-ת]))|התנצלות|הספד|פני(?:יה|ה|יית)(?= ל)|תודה(?= ל)|תפיל(?:ה|ת)|דרש(?:ה|ת)|כרטיס(?= (?:סליחה|אהבה|ל(?:שכנ|חבר|קולג|רופא|גננ|מור|מטפל|סייע|נהג|מאמנ|בוס|מנהל|צוות)[א-ת]*|לאמא|לאבא|לסבא|לסבתא|לאישה|לאשתי|לבעלי|לזוג|לחבר|ל[א-ת]+ של))|טקסט(?= ל(?:מכירת|הזמנה|פרופיל|מודעה|שלט|ברכה|פוסט|כרטיס|הודעה))|'+
  'ספיץ\'|ביקורת(?= על [^.:]{0,40}(?:שלי|שלנו|שהיינו|שהייתי|שאכלנו|שקנינו|שקניתי|שהזמנ))|(?:תשובה|תגובה)(?= (?:[א-ת]+ )?ל(?:מישהו|מישהי|קונה|ביקורת|מכתב|הודעה|מייל|לקוח|הצעה|הזמנה|תלונה|בעל|מנהל|מורה|שכנ|ביקורת|תגובה))|רשימ(?:ת|ה של) (?:קניות|מטלות|משימות|ציוד|אריזה|אורחים|מוזמנים|מתנות|סידורים)|'+
  'תיאור(?= (?:קצר )?(?:של |ל)[^.:]{0,30}(?:שלי|שלנו|שאני|שאנחנו)(?![א-ת]))|שיר אהבה|שיר(?: (?:קצר|מצחיק|נחמד|אהבה|פרידה|יום הולדת))*(?= ל(?:אמא|אבא|סבא|סבתא|אשתי|בעלי|אחותי|אחי|בתי|בני|[א-ת]+ של(?:י|נו))(?![א-ת]))|פרופיל(?= [^.:,]{0,20}(?:היכרויות|לינקדאין|טינדר))|(?:דף )?(?:הוראות|הנחיות)(?= ל(?:בייביסיטר|שמרטפית|מטפלת|מנקה|אורחים|שכנ|סבא|סבתא|גנן))'
// The verb of the request. Other words may stand between it and the kind of
// text, "write my sister a message", but no other thing that is asked for.
const englishAsk='(?:write|draft|compose|make|create|prepare|design|do|put together|come up with|give (?:me|us)|send|word|phrase|(?:i|we) (?:also )?(?:need|want)|need|(?:i|we)(?:\'d| would) like|(?:can|could|may) (?:i|we) (?:have|get))'
const hebrewAsk='ו?(?:ת?כתוב|לכתוב|ת?נסח|לנסח|הכן|תכין|להכין|ת?ערוך|לערוך|צור|תיצור|ליצור|תחבר|לחבר|הפק|תפיק|תן|תיתן|תתן|לתת|ת?עשה|לעשות|ת?רשום|לרשום|ת?שלח|לשלוח|ת?עצב|לעצב|צריך|רוצה|מחפש|מבקש|אפשר|אשמח ל)'
const otherThing=new RegExp(word('about|on|of|how|what|why|when|which|that|because|explain\\w*|describ\\w*|articles?|essays?|summar\\w*|reports?|guides?|pages?|sheets?|stor(?:y|ies)|poems?|songs?|analysis|overview|research|information|facts?|leaflets?|brochures?|apps?|programs?|websites?|scripts?|code|'+
  'על|אודות|בנושא|של|איך|מה|למה|מדוע|כמה|מתי|האם|הסבר|סיכום|תקציר|מאמר|כתבה|מידע|דף מידע|מדריך|דו"?ח|סיפור|שיר|עובדות|אתר|אפליקציה|תוכנה|קוד'),'iu')
const asked=new RegExp('(?:^|[\\s,.!])(?:'+englishAsk+'|'+hebrewAsk+')(?![\\p{L}])([^.!?;:\\n]{0,90}?)'+word(englishKind+'|'+hebrewKind),'iu')
// "Letter to the bank: …", "שלט ללובי: …" and "Shorter reminder for the club".
const something=/^(?:(?:please|can you|can u|could you|hi|hey),? )*(?:write|send|draft) (?:(?:my|our) [\p{L}-]+|to (?:my|our) [\p{L}-]+|[\p{Lu}][\p{L}-]+) (?:an? (?:[\p{L}-]+ ){0,2}text|something (?:\p{L}+))\b|^(?:(?:בבקשה|אתה יכול|תוכל),? )*(?:ת?כתוב|לכתוב) (?:לי )?ל[א-ת"'-]+(?: [א-ת"'-]+){0,3} (?:משהו|כמה מילים)(?![א-ת])|^(?:(?:please|can you|can u|could you|hi|hey),? )*(?:write|draft|send)(?: me| us)? (?:a|one|two|three|some|a few|a couple of) (?:(?:kind|nice|warm|short|funny|loving) )?(?:lines?|words|sentences?)(?: or two)? (?:to|for) \p{L}|^(?:(?:בבקשה|אתה יכול|תוכל),? )*(?:ת?כתוב|לכתוב|ת?נסח|לנסח) (?:לי |לנו )?(?:כמה|שתי|שלוש) (?:מילים|שורות|משפטים)(?: [א-ת]+(?:ות|ים))? ל[א-ת]/iu
const titled=new RegExp('^(?:(?!(?:translate|summari[sz]e|read|check|correct|delete|open|show|find|explain|improve|shorten|fix|build|code|program|use|see|is|are|my|this|that|about|how|what|why|who|when|where|which|like|as|into|more|less|somewhat|rather|too|better|make|turn|another|other|it|its|it\'s|not|no|yes|thanks|and|but|or|change|edit|send|print|save|export|convert|remove|add)\\b)[\\p{L}\'-]+ ){0,3}(?:'+englishKind+')\\b(?=\\s*(?:[:,.–-]|$|(?:to|for|from|about|that|saying|with|asking|in|on|of)\\b))|^(?:'+hebrewKind+')(?![א-ת])','iu')

// Words that ask for information. In "a letter that explains why I am late" the
// explanation is the person's own.
const explaining=new RegExp(word("explain\\w*|describ(?:e|es|ing)|inform(?:s|ing)?|information|teach(?:es|ing)?|facts?|tips?|advice|how to|guide(?:lines)?|instructions? (?:on|for how)|compar(?:es?|ing)|benefits? of|inventions? of|discover(?:y|ies) of|advantages?|disadvantages?|pros and cons|dangers?|importance|causes? of|effects? of|(?:signs?|symptoms?|types?|kinds?|rules?|history|story|meaning|treatments?|definition|stages?|origins?) (?:of|behind)|with (?:[\\p{L}\\d-]+ ){0,4}(?:steps|instructions|rules|procedures?|background|history|story|origins?|exercises|warnings|recipes?)|differences? between|statistics|side effects|explanations?|reasons? (?:to|for|why|against|not to)|recommended|recommendations|comparison|timeline|myths?|risks? (?:of|in|with)|(?:treatments?|remed(?:y|ies)|cures?|exercises) for|(?:training|workout|exercise|running|meal|diet|nutrition|fitness) (?:plan|program(?:me)?|schedule)|(?:daily|average|normal|healthy|maximum|minimum) (?:\\p{L}+ )?(?:intake|dose|amount|need|requirement|rate|level|weight|value|temperature)|(?:real|actual|exact|correct|true|official) (?:\\p{L}+ )?(?:height|length|depth|weight|size|age|population|distance|temperature|speed|number|rate|meaning|origin|value)s? of|"+
  "[ושלכ]{0,2}(?:הסבר(?:ים)?|הסביר|תסביר|מסביר(?:ה|ים|ות)?|להסביר|פרט|תפרט|מפרט(?:ת)?|תאר|תתאר|מתאר(?:ת)?|מלמד(?:ת)?|תלמד|מידע|עובדות|טיפים|עצות|מדריך)|ה?יתרונות|המצאת|תולדות|ה?חסרונות|ה?חשיבות|ה?סכנות|סכנת|ה?סיכונ(?:ים|י) (?:של|ב[א-ת]+|ל[א-ת]+)|ה?טיפול (?:הטוב ביותר|המומלץ|הנכון|היעיל)|ה?השפע(?:ה|ות|ת) (?:של|על)|ה?הבדל(?:ים)? בין|ה?סימנים (?:של|ל[א-ת]+)|סוגי(?:ם)? (?:של )?|ה?גורמים ל[א-ת]+|תופעות לוואי|ה?סיבות (?:ל[א-ת]+|למה|מדוע|נגד|בעד)|[והבלכמש]{0,2}מומל(?:ץ|צת|צים|צות)|המלצות|ה?השווא(?:ה|ת) (?:בין|של)|[ושל]{0,2}(?:משוו(?:ה|ים|ות)|להשוות|תשווה) (?:בין|את)|ציר זמן|מיתוסים|תו?כנית (?:ה?אימונים|אימון|ה?תזונה|ה?ארוחות|דיאטה|ריצה)|(?:צריכה|כמות|מנה|מנת) (?:[א-ת]+ )?(?:ה?יומית|ממוצעת|מרבית|מקסימלית)|(?:ה?גובה|ה?אורך|ה?עומק|ה?משקל|ה?מרחק|ה?גודל) (?:ה?אמיתי|ה?מדויק|ה?נכון|ה?ממוצע)|מספר ה?תושבים|עם (?:ה?(?:סיפור|רקע|היסטוריה|מנהגים|מתכון|כללים|נהלים|שלבים|תרגילים|אזהרות|הוראות|הנחיות)|(?:כמה|כל ה?) ?(?:כללים|שלבים|הוראות|הנחיות|תרגילים)|(?:כללי|נוהל|נהלי|שלבי|מנהגי) [א-ת]+)(?! (?:הגעה|חניה|כניסה))"),'iu')
const asksWhat=new RegExp(word("what|how|when|why|which|who|whether|ו?ש?(?:[בלמ]?(?:מה|כמה|איזה|איזו|אילו)|מתי|למה|מדוע|איך|כיצד|האם|מי)"),'iu')
// A parking space is not outer space.
const room='parking|storage|office|work|working|living|garage|garden|retail|shop|studio|events?|coworking|co-working|desk|floor|shared|commercial|exhibition|outdoor|play|meeting|rental|empty'
const hebrewRoom='(?:ה?(?:מדרגות|חדר|דירה|בית|עבודה|משרדי?|כניסה|לובי|סטודיו|גלריה|אירועים|מסחרי|משותף|פתוח|פנוי|ציבורי|גדול|קטן|נעים|מרווח|אחסון|מגורים|תצוגה|סלון|מטבח|פנימי|אמנות|יצירה|עסקי)|להשכרה|למכירה)(?![א-ת])'
// Subjects of the world. They count only where the request speaks about them,
// not where a person tells something about their own life.
const topic=new RegExp(word("doses?|dosages?|medicines?|medications?|drugs?|vaccin\\w*|antibiotics?|symptoms?|diseases?|infections?|cancer|diabetes|blood (?:pressure|sugar)|cholesterol|covid(?:-19)?|corona(?:virus)?|influenza|flu|virus(?:es)?|measles|lice|burns|first aid(?! (?:course|kit|box|certificate|certified|training))|cpr|injured (?:person|people)|unconscious|resuscitat\\w*|defibrillat\\w*|chok(?:es?|ing)|drown\\w*|poison\\w*|overdos\\w*|seizures?|epilep\\w*|meningitis|heart attacks?|strokes?|sepsis|insulin|warfarin|radon|asbestos|carbon monoxide|heat ?stroke|eczema|asthma|migraines?|depression|dementia|autism|adhd|chicken ?pox|vitamins?|nutrition\\w*|diets?|dieting|calories|pregnan\\w*|breast-?feeding|ibuprofen|paracetamol|aspirin|antidepressants?|painkillers?|(?:sleeping |heart |water )?pills?|ticks?|lyme|allerg(?:y|ies)|health|healthy|medical|smoking|"+
  "tax(?:es)?|vat|interest rates?|minimum wage|mortgages?|invest(?:s|ed|ing|ors?|ments?)?|stocks?|stock market|shares|crypto\\w*|bitcoin|inflation|pensions?|social security|economy|"+
  "history|historical|wars?|revolution|holocaust|elections?|government|politics|president|parliament|scien\\w*|research|stud(?:y|ies) (?:show|found|have)|climate|global warming|environment\\w*|recycl\\w*|pollution|energy|electric cars?|planets?|(?<!(?:"+room+") )space(?! (?:to|for) (?:rent|let|lease|sale))|species|dinosaurs?|earthquakes?|evolution|(?:solar|lunar) eclipse|eclipses?|solar system|(?:the )?moon landings?|the (?:moon|universe|human body|solar system)|galax(?:y|ies)|black holes?|volcano(?:es)?|tsunamis?|hurricanes?|photosynthesis|gravity|in the world|"+
  "[והבלכמש]{0,3}(?:מינון|מינונים|תרופ(?:ה|ות|ת)|אנטיביוטיק[א-ת]*|חיסון|חיסונים|חיסוני|התחסנות|תסמינ[א-ת]*|סימפטומ[א-ת]*|מחל(?:ה|ות|ת)|זיהום|דלק(?:ת|ות)|סרטן|סוכרת|סוכר בדם|לחץ (?:ה)?דם|כולסטרול|קורונה|שפעת|חצבת|אבעבועות(?: רוח)?|ויטמי(?:ן|נים)|תזונ(?:ה|ת)|דיאט(?:ה|ת|ות)|קלוריות|הי?ריון|הנקה|קרציות|כינים|(?<!(?:קורס|ערכת|תיק|תעודת|הדרכת) )עזרה ראשונה|החייאה|הנשמה|(?:להזיז|לטפל ב|מטפלים ב)פצוע(?:ים)?|להזיז פצוע(?:ים)?|דפיברילטור|טביעה|חנק|הרעל(?:ה|ות|ת)|מנת יתר|פרכוס(?:ים)?|אפילפסיה|דום לב|התקף לב|אירוע מוחי|קרום המוח|אינסולין|קומדין|ראדון|רדון|אזבסט|פחמן חד[- ]חמצני|כוויות|מכת חום|התייבשות|אקזמה|אסטמה|דיכאון|מיגרנה|דמנציה|אוטיזם|הפרעת קשב|חלבון|נורופן|אקמול|אופטלגין|משככי? כאבים|כדורי שינה|איבופרופן|פרצטמול|אספירין|אלרגי(?:ה|ות)|עישון|"+
  "מע\"מ|מס(?!')|מס הכנסה|מי?סים|ריבית|שכר ה?מינימום|משכנת(?:א|ה|אות)|השקע(?:ה|ות)|מניות|בורסה|ביטקוין|אינפלציה|קצב(?:ה|ת|אות)|פנסי(?:ה|ות|ית)|ביטוח לאומי|כלכלה|"+
  "ה?היסטורי(?:ה|ית|ים|יות)?|מלחמ(?:ה|ת|ות)|מהפכ(?:ה|ת)|שואה|בחירות|ממשל(?:ה|ת)|פוליטיקה|כנסת|מדע|מדענים|מחקר(?:ים)?|אקלים|התחממות|איכות הסביבה|סביבה|מיחזור|למחזר|ממחזרים|פח (?:ה)?כתום|זיהום אוויר|אנרגיה|רכבים? חשמליים?|כוכבי לכת|חלל(?! "+hebrewRoom+")|דינוזאורים|רעיד(?:ת|ות) אדמה|אבולוציה|ליקוי (?:ה?חמה|ה?ירח)|מערכת השמש|הירח|היקום|חורים? שחור(?:ים)?|הרי? געש|צונאמי|פוטוסינתזה|כוח המשיכה|גוף האדם|בעולם)"),'iu')
// A claim about the law is one in every sentence, also in "my landlord must by law …".
const legal=new RegExp(word("(?<!-|(?:mother|father|sister|brother|son|daughter|parents) in )laws?(?! (?:firm|school|office|student|degree))|gdpr|data protection|privacy|legal(?:ly)?(?! (?:department|team|guardian|name))|(?:his|her|my|our|your|their|tenant|worker|consumer|employee)s?'? right(?:s|(?= to\\b))|statut\\w*|regulations?|court rulings?|severance|(?:when|whether|if|how much|how long) \\p{L}+ (?:can|may|must|(?:am|is|are) allowed to) (?:legally )?(?:evict|terminate|fire|dismiss|deduct|withhold|sue|(?:keep|raise|increase) (?:(?:the|a|my|our|his|her|their) )?(?:security )?(?:deposit|rent))|(?:מתי|אם|האם|איך|כמה) [א-ת]+ יכול(?:ה|ים|ות)? (?:לפטר|לנכות|לתבוע|לקזז|לפנות (?:את )?(?:ה?שוכר|ה?דייר)[א-ת]*|להעלות (?:את )?(?:ה?שכירות|שכר ה?דירה)|לקחת (?:את )?ה?פי?קדון)|[והבלכמש]{0,3}(?:זכות של(?:הם|הן| ה?(?:דייר|שוכר|עובד|צרכן|לקוח|חולה|מטופל)[א-ת]*) ל[א-ת]+|חוק|חוקי(?:ת|ים)?|חוקים|תקנות|הגנת ה?פרטיות|זכויות(?:יי|יו|יה|ינו|יהם)?|פיצויי פיטורים)|על פי דין"),'iu')
const claims=new RegExp(word("contagious|recommended|dangerous|harmful|unsafe|toxic|poisonous|proven|causes?|prevents?|cures?|treats?|increases?|reduces?|lowers?|raises?|(?:good|bad|great|better|worse) for|healthy|unhealthy|safe(?:r|ly)?|[ושה]{0,2}(?:מומל(?:ץ|צת|צים)|אסור(?:ה|ים)?|מותר(?:ת|ים)?|מסוכ(?:ן|נת|נים)|מזיק(?:ה|ים)?|מדבק(?:ת|ים)?|רעיל(?:ה|ים)?|בריא(?:ה|ים)? ל[א-ת]+|גור(?:ם|מת|מים) ל[א-ת]+|מעל(?:ה|ים) את|מוריד(?:ה|ים)? את|מונ(?:ע|עת|עים)|מרפא(?:ת|ים)?|משפר(?:ת|ים)?|מוכח(?:ת|ים)?|הוכח|(?:טוב|רע|בטוח|חשוב|יעיל|מועיל)(?:ה|ים|ות)? (?:ל|נגד |ב)[א-ת]+)"),'iu')

// What somebody else must do or may expect. In "I am entitled to a refund" it is the person's own view.
const duty=new RegExp(word("how (?:long|much|early|soon|many \\p{L}+)[^.!?\\n]{0,30} (?:must|ha(?:s|ve) to|needs? to) (?:give|pay|cancel|return|register|renew|apply|tell)|כמה (?:זמן|ימים|שבועות|חודשים)[^.!?\\n]{0,20} (?:צריכ(?:ה|ים)|צריך|חייב(?:ת|ים)?) (?:להודיע|לשלם|לבטל|להחזיר|להירשם|לחדש|להגיש)|entitled to|obliged to|liable for|(?:is|are) due (?:a|any)|gets? (?:a|any) (?:tax )?refund|(?:have|has|need|needs) to pay (?:the|a|any) (?:parking )?(?:fine|ticket|tax|fee)|זכאי(?:ת|ם)?|רשאי(?:ת|ם|ות)?|מחויב(?:ת|ים)?|חייב(?:ת|ים)? לשלם (?:את )?ה?(?:דוח|קנס|מס|אגרה)|מגיע(?:ה|ים|ות)? (?:לו|לה|להם|להן|לעובד[א-ת]*|לדייר[א-ת]*|ללקוח[א-ת]*|לשוכר[א-ת]*)"),'iu')
// Said of a cream or a tea, these are claims without any subject from the list above.
const healing=new RegExp(word("cures?|heals?|detox\\w*|clinically|weight loss|lose weight|anti-?aging|[ושה]{0,2}(?:מרפא(?:ת|ים)?|קליני(?:ת)?|מונע(?:ת|ים)? (?:סרטן|מחלות|הזדקנות)|ירידה במשקל|להוריד במשקל)"),'iu')

// "Which of our breads suit coeliacs" and "helps against stress": whoever says it, it has to be true.
const safeFor=new RegExp(word("(?:safe|edible|poisonous|toxic|suitable) (?:to|for) (?:eat|drink|swallow|coeliacs?|celiacs?|diabetics?|allerg\\w*|babies|infants|toddlers|pregnan\\w*|dogs|cats)|suits? (?:coeliacs?|celiacs?|diabetics?)|helps? against|(?:visa|immigration|entry) (?:rules|requirements)|"+
  "[ושה]{0,2}(?:בטוח|מתאימ|מתאים|אכיל)(?:ה|ים|ות)? ל(?:אכילה|שתייה|אכול|שתות|חולי|סוכרתיים|צליאק|אלרגיים|נשים הרות|תינוקות|כלבים|חתולים)|[ושה]{0,2}עוזר(?:ת|ים|ות)? (?:נגד|כנגד)|(?:כללי|דרישות|תנאי) ה?וו?יזה"),'iu')

// "Our tea lowers blood sugar" is a claim, "the medicine raises my blood pressure" a report.
const effect=new RegExp(word("(?:prevents?|cures?|treats?|heals?|reduces?|lowers?|boosts?|fights?|strengthens?|(?:מוריד|מונע|מרפא|מחזק|מאזן|מקל|מטפל|מפחית|מעלה|משפר)(?:ה|ת|ים|ות)?)(?! (?:me|my|our|us|לי|לנו|אותי|אותנו))"),'iu')
const myself=new RegExp(word('i|me|my|אני|אצלי|לי|שלי'),'iu')

// "I did" ends like many adjectives in Hebrew: "טיפול תרופתי", "סיכון משמעותי". And like "and when".
const likeAPerson="(?:[ושכלמבה]{0,3}(?:אופנ|בטיחו|השכל|התנדבו|חוויי?|חקיק|טבע|יבש|כית|מגמ|מחשב|מלחמ|ממלכ|מנהיגו|מפלג|מציאו|משמע|עוצמ|צור|צרפ|שכונ|שע|תדמי|תחוש|תעופ|אימ|אמי|אמנו|אומנו|אחרי|איכו|בי|ביקור|בל|בעיי|בריאו|דלק|הדרג|הישרדו|הסתברו|השוואו|התנהגו|התפתחו|זהו|זווי|חבר|חברו|חזו|חזי|ידידו|יציר|כי?ת|כמו|מהו|מחלק|מיד|מלאכו|ממשל|מניע|מערכ|משמעו|משפח|נקוד|נשימ|סביב|סגול|סוכר|סיב|סמכו|ספרו|עדיפו|עובד|עונ|קבוצ|קהיל|ריא|רפוא|רשלנו|שגר|שיט|שירו|שנ|תברוא|תודע|תורש|תזונ|תחבור|תחרו|תכלי|תמצי|תנוע|תעסוק|תעשיי|תקופ|תקשור|תרבו|תרופ|תשתי)תי|[ושכלמב]{1,3}(?:מתי|שתי))(?![א-ת])"
// The person speaks about themselves or about people they know.
const firstPerson=new RegExp(word("i|i'm|i've|i'd|i'll|my|(?:of|is|was|are|be|than|like|as) mine|me|we|we're|we've|we'll|our|ours|us|"+
  "(?!(?:כאבי|כלי|כשלי)(?![א-ת])|[ושכ]{0,2}(?:בתי ה?(?:ספר|חולים|קפה|כנסת|מלון|משפט|דין|עסק|מרקחת|אבות|קברות|מגורים|שימוש|סוהר|כלא|חרושת|אוכל|[א-ת]+(?:ים|ות))|בעלי ה?(?:רכב|תואר|מקצוע|ידע|עסק|השפעה|יכולת|הון|נכס|דירה|אופי|ערך|סיכון|מוגבלות|עניין|תפקיד|רישיון|[א-ת]+(?:ים|ות)))(?![א-ת]))[ושכ]{0,2}(?:אני|אנחנו|אנו|לי|לנו|שלי|שלנו|אותי|אותנו|אצלי|אצלנו|אליי?|אלינו|ממני|מאיתנו|איתי|איתנו|בשבילי|בשבילנו|עליי|עלינו|אשתי|אחותי|אחי|בעלי|אמי|אימי|אבי|בתי|סבתי|חמותי)|"+
  "(?!"+likeAPerson+")[א-ת]{2,}תי|[ושכ]{0,2}(?:היינו|קנינו|שילמנו|הזמנו|קיבלנו|עברנו|ביקשנו|פנינו|גרנו|נסענו|חיכינו|שכרנו|מכרנו|ישבנו|הכרנו|נפגשנו|התחתנו|למדנו|עבדנו|טיילנו)"),'iu')
// "They" and "their" are mostly all the readers of a text.
const someone=new RegExp(word("he|she|his|her|hers|him|you|your|[ושכ]{0,2}(?:הוא|היא|לו|לה|שלו|שלה|אותו|אותה|אתה|אתם|לך|לכם|שלך|שלכם)"),'iu')
// A date, a time, an amount or a phone number belongs to one event.
const particular=/\d{1,2}[:.]\d\d|\b(?:at|by|until|from|till) \d{1,2}(?!\d|[.,]\d| ?%| (?:percent|per cent|\p{L}+s\b))|\b\d{1,2} ?(?:[ap]\.?m\b|o'clock)|\d{1,2}[./]\d{1,2}(?!\d)|\b\d{1,2}(?:st|nd|rd|th)? (?:of )?(?:january|february|march|april|may|june|july|august|september|october|november|december)\b|\b(?:january|february|march|april|may|june|july|august|september|october|november|december) \d{1,2}(?!\d)|(?<!\d)\d{1,2} ב?(?:ינואר|פברואר|מרץ|מרס|אפריל|מאי|יוני|יולי|אוגוסט|ספטמבר|אוקטובר|נובמבר|דצמבר)|(?<![א-ת])ב-?\d{1,2}(?=\s*(?:$|[.,;:!?]|(?:ב|ל|עד|אצל|ליד)))|[$€£₪] ?\d|\d ?(?:euros?|dollars?|pounds?|shekels?|nis|ש"ח|שקל(?:ים)?|₪|€|מ"ר|מטר(?:ים)?|חדרים|rooms?|square)|\d[\d -]{5,}\d|\b(?:flat|apartment|room|floor|number|no\.|platform|gate) \d|(?<![א-ת])(?:דירה|חדר|קומה|מספר|שער|רציף) \d|\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b|\b(?:today|tonight|tomorrow|yesterday|(?:next|this|last) (?:week|month|night))\b|(?<![א-ת])ב?(?:יום (?:ראשון|שני|שלישי|רביעי|חמישי|שישי)|שבת|מחר|היום|הערב|השבוע(?! ה[א-ת])|אתמול|שלשום)(?![א-ת])/iu
// "On" and "על" name the subject only next to the kind of text, not in "please do not sit on the wall".
const about=new RegExp(word('about|regarding|concerning|אודות|בנושא|לגבי|בעניין|(?:מספר|מדבר|מסביר|כותב)(?:ת|ים|ות)? (?:[א-ת]+ )?על')+"|^(?:(?!\\b(?:please|no|not|don't|never|keep|put|turn|leave|that)\\b|(?<![א-ת])(?:לא|נא|אל|אין|אסור|שמר[א-ת]*|שלא|שנא|שאין|שאסור|שצריך|להקפיד|הקפד[א-ת]*)(?![א-ת]))[^:.,;!?\\n]){0,70}?(?:\\bon |(?<![א-ת])על )",'iu')
// A birthday card or an invitation informs nobody, unless it is about the subject.
const festive=/invit|greeting|birthday|wish|toast|anniversary|wedding|condolence|sympathy|thank|(?:christmas|holiday|new year(?:'s)?|valentine|love|farewell|get[- ]well) ?card|הזמנ|ברכ|איחול|גלוי|כרטיס|תודה|תנחומים/iu
// These speak to everybody. Without anything personal they inform.
const toEverybody=new RegExp(word('posts?|speech|announcements?|notices?|signs?|status update|פוסט(?:ים)?|נאום|נאומים|שלט(?:ים)?|סטטוס|מודע(?:ה|ת|ות)'),'iu')
// "About ticks" and "על שינה" speak of the thing in general, "about a broken heater" of one.
// Hebrew has no "a", so "על שיני בינה" is general too. A matter of daily life never is: "about broken blinds".
const general=new RegExp('\\b(?:about|on|regarding) (?!(?:an?|the|my|our|your|his|her|their|this|that|these|those|its|how|what|why|when|which|who|whether)\\b|(?:'+matter+'))(?:[a-z-]+ ){0,3}?[a-z-]+(?=\\s*(?:$|[.,!?]|(?:for|to|in|and|with|of|at|on|after|during|from) ))|(?<![א-ת])(?:על|אודות|בנושא|לגבי) (?!ה(?![א-ת]+ת (?!ה)[א-ת])|(?:'+matterHebrew+'))(?:[א-ת"\'-]+(?:ים|ות)(?! ש[א-ת])|(?![א-ת"\'-]+ ה(?![א-ת]+ת (?!ה)[א-ת]))[א-ת"\'-]+(?: (?!ש(?!יניי?ם|יער|מן|מש|ומן|ינה|פעת|וקולד|נה|כר)[א-ת]{2})[א-ת"\'-]+){0,4}(?=\\s*(?:$|[.,!?])))','iu')
// "A notice about the new code of the door". A post about the Romans informs.
const aboutTheThing=/^\W*(?:.{0,40} )?(?:(?:notice|sign|ad|advert|advertisement)\b.{0,40}? (?:about|for) the |(?:מודעה|שלט|פתק)(?: [א-ת]+){0,3}? (?:על|לגבי|בנושא) ה)(?!.*(?:\b(?:saf\w*|distances?|dangers?|correct|right|proper)\b|בטוח|מרחק|סכנ|נכונ?ן?ה?(?![א-ת])))/iu
// To the class "about the trip" is a message, "about the pyramids" a lesson.
const lesson=new RegExp('\\b(?:to|for) (?:the |my |our |a )?(?:\\p{L}+ )?(?:class|pupils?|students?|child(?:ren)?|kids|grand(?:son|daughter|child(?:ren)?|kids)|nephew|niece|scouts) (?:about|on) the (?!(?:[\\p{L}-]+ ){0,2}?(?:'+classMatter+')\\b)\\p{L}|(?<![א-ת])ל(?:כית(?:ה|ת)|תלמיד(?:ה|ים|ות)?|חני(?:ך|כה|כים)|ילד(?:ים|י)|נכד(?:ה|ים|תי|י)?|אחייני?ת?|סטודנטים)(?: [א-ת\'"]+){0,2} (?:על|בנושא) ה(?!(?:'+classMatterHebrew+')(?![א-ת]))[א-ת]','iu')
const addressee=new RegExp('\\b(?:to|for) (?!explain|describe|inform|show|say|tell)\\p{L}|\\b(?:thanking|congratulating|wishing|inviting) \\p{L}|(?<![א-ת])ל(?!הסביר|תאר|פרט|ספר|גבי)[א-ת]{2}','iu')
// "On Mill Road" says where, not about what.
const street=/\b(?:on|at|in) (?:[\p{L}'-]+ ){1,3}(?:road|rd|street|st|avenue|ave|lane|drive|square|boulevard)\b|(?<![א-ת])(?:על|ב) ?(?:רחוב|שדרות|סמטת|דרך) [א-ת]+/giu
// "My sister" as the reader of the text says nothing about its subject. In "the sun gives us energy" everybody is meant.
const reader=/\b(?:gives?|keeps?|helps?|protects?|supplies|provides?) us\b|(?<![א-ת])(?:נותנ(?:ת|ים|ות)|נותן|עוזר(?:ת|ים|ות)?|מגן|מגנ(?:ה|ים|ות)|שומר(?:ת|ים|ות)?|מספק(?:ת|ים|ות)?) (?:לנו|עלינו)(?![א-ת])|\b(?:to|for|tell|write|send|text|e-?mail|message) (?:my|our)\b|(?<![א-ת])ל[א-ת"'-]+(?: [א-ת"'-]+){0,2} של(?:י|נו)(?![א-ת])|(?<![א-ת])ל(?:אחותי|אחיותיי|אשתי|אחי|אחיי|בעלי|אמי|אימי|אבי|בתי|בני|סבתי|סבי|חמותי|חמי|הוריי?|חבריי?|חברתי|דודתי|דודי|שכנתי|שכני)(?![א-ת])/giu
// "How one treats lice" and "what to do when a baby has a fever".
const howTo=/\b(?:how|what|when|where|whether|which \p{L}+) to (?!(?:reach|contact|find) (?:me|us)\b)\p{L}|\bhow (?:do|does|can|should) (?:you|one|people|they)\b|(?<![א-ת])[ושבלמכ]{0,2}(?:איך|כיצד|מה|מתי|איפה|כמה) (?:לא )?(?:(?!אתם|אנחנו|ילדים)[א-ת]{3,}ים|אפשר|ניתן|צריך|כדאי|מותר|אסור|מומלץ|ל[א-ת]{3,})(?![א-ת])/iu
// "Post: do you really need two litres a day?" asks everybody, not one reader.
const everybody=/\b(?:do|does|should|must) (?:you|we) (?:really|actually) (?:need|have to)\b|\b(?:do|does|should|can|must|may) (?:people|adults|children|kids|babies|cats|dogs|humans|one) (?:really )?(?:need|have|get|eat|drink|take|live|sleep|use)\b|\bis it (?:really )?(?:true|safe|healthy|unhealthy|dangerous|legal|allowed)\b|(?<![א-ת])(?:האם )?באמת (?:צריך|כדאי|חייב|מותר|אסור)|(?<![א-ת])(?:האם|אם) (?:[א-ת"'-]+ ){1,4}(?:בטוח|מסוכ[ןנ]|מותר|אסור|חוקי|בריא|מזיק|רעיל|מדבק)(?:ה|ת|ים|ות)?(?![א-ת])|(?<![א-ת])האם (?:זה )?(?:נכון ש|בטוח ל|בריא ל|מסוכן ל|חוקי ל|כדאי ל)/iu
const toReader=new RegExp(word("you|your|yours|אתה|אתם|אתן|לך|לכם|שלך|שלכם"),'iu')
// "Asking when he will come" is a question to the reader.
const askedOfReader=/\b(?:ask\w*|wonder\w*|find out|know|tell me|let me know|check(?:ing)?|confirm\w*)(?: \p{L}+){0,3} $|(?<![א-ת])[ושל]{0,2}(?:שאל|תשאל|לשאול|שואל(?:ת|ים)?|נשאל|לדעת|לברר|תברר|מברר(?:ת)?|תוהה|לבדוק|יגיד(?:ו)?|תגיד(?:ו)? לי|יעדכן|יעדכנו|לעדכן|להודיע)(?: [א-ת'"-]+){0,3} $/iu

// "Who brings the salad?" is asked in the group.
const amongUs=/^(?:who (?:can|wants|brings|comes|took|forgot|lost|left|saw|has seen|is (?:coming|free|bringing)|would like|has time)|מי (?:לקח|שכח|איבד|השאיר|ראה|יכול(?:ה|ים)?|רוצה|מביאה?|מגיעה?|באה?|פנויה?|מעוניינ[א-ת]*|מצטרפת?|לוקחת?|נשארת?))(?![\p{L}])/iu

// The office that gets a letter is no subject of it.
const office=/\b(?:to|for) (?:the |my |our )?(?:local |national )?(?:tax|social security|health|environment(?:al)?|energy|pension|vat|government|immigration) (?:office|authority|authorities|department|administration|insurance|company|fund|clinic|cent(?:er|re)|supplier|provider)\b|(?<![א-ת])(?:ל|אל |מול |מה?)(?:ה)?(?:ביטוח ה?לאומי|מס הכנסה|רשות ה?מי?סים|קופת ה?חולים|חברת ה?אנרגיה|קרן ה?פנסיה|משרד (?:ה[א-ת]+|מבקר [א-ת]+))(?![א-ת])/giu
// The history teacher, a parking space, the recycling bin and a talk about bees have
// the subject only in their name. Somebody writes to them, sells them or goes there.
const named=new RegExp([
  "\\b(?:the|an?|our|my|your|this|his|her|their|to|for|from|with|at) (?:[\\p{L}-]+ ){0,2}?(?:health|medical|history|science|research|tax|energy|vaccin\\w*|environment\\w*|nutrition|government|climate|recycling|pension|investment|mortgage|pregnancy|diabetes|cancer|first aid) (?:teachers?|class(?:es)?|lessons?|students?|homework|exams?|books?|teams?|staff|advis[eo]rs?|consultants?|accountants?|officers?|cent(?:er|re)s?|clinics?|fairs?|clubs?|museums?|departments?|groups?|trips?|walks?|tours?|labs?|projects?|meetings?|quiz|society|committee|conference|workshops?|courses?|shops?|stores?|appointments?|bins?|boxes|bags|truck|collection)\\b",
  "\\b(?:"+room+") spaces?\\b|(?<![א-ת])[והבלכמש]{0,3}חלל "+hebrewRoom,
  "\\belections? (?:of|for|to) (?:the |our |a |an )?(?:[\\p{L}'-]+ ){0,3}(?:committee|board|chair(?:man|woman|person)?|treasurer|spokesperson|representatives?)\\b|(?<![א-ת])ה?בחירות ל(?:ו?ועד|ו?ועדה|נציגות|נציג(?:ים|ות|י)?|הנהלת|מועצת ה?תלמידים)(?![א-ת])",
  "\\b(?:president|head|leader|secretary) of (?:the|our|my) (?:[\\p{L}-]+ ){0,2}(?:club|association|committee|society|choir|board|team|union|company|council|group|school)\\b",
  "\\b(?:colleague|friend|neighbou?r|teacher|aunt|uncle|cousin|boss|coach|classmate|co-?worker|someone|somebody) (?:with|who has|down with|recovering from) (?:the |an? |bad )*(?:flu|cold|covid(?:-19)?|corona(?:virus)?|asthma|diabetes|cancer|migraines?|depression|dementia|autism|adhd|eczema|allerg(?:y|ies)|measles|chicken ?pox|epilepsy|pneumonia|virus)\\b",
  "\\b(?:an?|used|second-?hand|my|our|this) (?:[\\p{L}-]+ ){0,2}electric (?:car|bike|scooter|van)\\b|\\bshares in (?:an?|the|our|my) (?:[\\p{L}-]+ ){0,2}(?:flat|house|home|boat|cottage|apartment|cabin|garden|allotment|horse|villa)\\b",
  "\\b(?:no|non)[- ]smoking\\b|\\bsmoking (?:area|is (?:not allowed|forbidden|prohibited))\\b",
  // "שיעור" is a lesson and a rate, "מבחן" an exam and a test.
  "(?<![א-ת])[והבלכמש]{0,3}(?:מור(?:ה|ות|ים)|שיעור(?:י|ים)?|מבחן|בחינה|בוחן|ספרי?|מחבר(?:ת|ות)|מגמת|כיתת|חוג|טיול|סיור|מוזיאון)(?: עזר| פרטי(?:ת|ים|ות)?)? (?:[בהל]|לה)?(?:היסטורי(?:ה|ת)?|מדע(?:ים)?|כלכלה)(?![א-ת])",
  "(?<![א-ת])[והבלכמש]{0,3}(?:ספרי|תערוכת|פרויקט|יריד|כנס|מרכז|תחנת|מוקד|מרפאת|צוות|וו?עדת|מחלקת|יוע(?:ץ|צת)|סוכנ?ת?|רכזת?|אחראית?|פחי?|מכלי?) (?:[בהל]|לה)?(?:היסטורי(?:ה|ת)?|מדע(?:ים)?|בריאות|תזונה|סביבה|איכות הסביבה|כלכלה|חיסונים|חיסון|מס|מיסים|השקעות|משכנתאות|פנסיה|פנסיוני(?:ת)?|רפואית?|מחקר|מיחזור|אנרגיה|סוכרת|הי?ריון)(?![א-ת])",
  "(?<![א-ת])[ול]{0,2}(?:קולגה|חברה?|שכנ(?:ה|ים)|מורה|דודה?|סבתא|סבא|תלמידה?|בן דוד|בת דודה|מישה[וי]) (?:עם|שיש ל[וה]|שחולה ב|חולה ב|שחל[הת][א-ת]* ב) ?(?:שפעת|קורונה|אסטמה|סוכרת|סרטן|מיגרנ(?:ה|ות)|דיכאון|דמנציה|אוטיזם|הפרעת קשב|אקזמה|אלרגי(?:ה|ות)|חצבת|אבעבועות(?: רוח)?|אפילפסיה|וירוס|דלקת [א-ת]+)(?![א-ת])",
  "(?<![א-ת])(?:ש?יוצא(?:ת|ים)?|ש?פורש(?:ת|ים)?|ש?יצא(?:ה|ו)?|יציאה|פרישה) לפנסיה(?![א-ת])|\\bretir\\w* (?:on|with) (?:an? |her |his |my )?pension\\b",
  "(?<![א-ת])(?:ללא עישון|אין לעשן|אסור לעשן|עישון אסור|(?:אזורי?|פינת) ה?עישון)(?![א-ת])",
].join('|'),'giu')
const invited=/(\binvit\p{L}* (?:[\p{L}'-]+ ){0,4}?(?:to|for) )(?:an?|the|our|my) (?:[\p{L}-]+ ){0,2}(?:talk|lecture|workshop|course|class|seminar|film|screening|discussion|panel|exhibition|meeting|evening) (?:on|about) (?:[\p{L}-]+ ?){1,3}|((?<![א-ת])ה?הזמנ(?:ה|ת|ות) (?:[א-ת]+ ){0,3}?)ל(?:הרצאה|סדנה|סדנא|קורס|כנס|מפגש|סרט|הקרנה|דיון|פאנל|תערוכה|שיעור) (?:על|בנושא) (?:[א-ת"'-]+ ?){1,3}/giu
const priced=/(?:including|incl\.?|plus|excluding|excl\.?|before|with|without|no) (?:vat|tax(?:es)?)\b|(?<![א-ת])(?:כולל|בתוספת|ללא|לפני|פלוס|בלי|לא כולל|\+) ?מע"מ(?![א-ת])/giu
// "Write me" and "I want to know" speak about the request, not about the person.
const command=new RegExp('^(?:(?:please|now|and|also|ok|בבקשה|עכשיו|וגם|גם|אז),? )*(?:'+englishAsk+' (?:me|us)|(?:can|could|would) (?:you|i)|(?:i|we) (?:need|want|would like) to (?:know|understand|learn|write|send)|i\'d like to (?:know|understand|learn|write|send)|(?:i|we) (?:need|want|would like)(?= (?:an?|the|some) )|'+
  hebrewAsk+',? (?:לי|לנו)|(?:אתה יכול|תוכל|אפשר) (?:ל[א-ת]+ )?(?:לי|לנו)?|(?:תעזור|עזור) (?:לי|לנו)|אני (?:צריך|רוצה|מבקש) (?:לדעת|להבין|ללמוד|לכתוב|לשלוח))(?![\\p{L}])','iu')
const draftOf=new RegExp('(?<![\\p{L}])(?:an? |the )?(?:(?:first|rough|short|quick) )?(?:draft|version|wording) (?:of|for) (?:an? |the |my |our )?(?=(?:'+englishKind+')\\b)|(?<![א-ת])ה?(?:נוסח|ניסוח|טיוטה) (?:של |ל)(?=(?:'+hebrewKind+')(?![א-ת]))','iu')
// The verb, the kind of text and "לי" before the content of the request.
function content(request:string){
  // "A draft of a letter" is a letter.
  request=request.replace(draftOf,' ')
  const match=something.exec(request)??asked.exec(request),named=titled.exec(request)
  const clean=!!match&&!otherThing.test(match[1]??'')
  const kind=named?.[0]??(clean?match![0]:'')
  const from=named?named[0].length:clean?match!.index+match![0].length:0
  return {kind,text:request.slice(from)}
}

// A post for the science museum speaks about science.
const informing=new RegExp(word("posts?|speech(?:es)?|status update|articles?|posters?|leaflets?|flyers?|[והבלכמש]{0,2}(?:פוסט(?:ים|ר|רים)?|נאומ?(?:ם|ים)?|סטטוס|כתב(?:ה|ת)|מאמר|עלון|פלייר)"),'iu')
// "The volunteers who gave their time" asks nothing.
const relative=/\b(?:the|all|our|my|those|these|every|\d+) (?:[\p{L}-]+ ){1,3}$/iu
/** The text without these words, unless it asks, explains or claims anything. Then
 * every word counts: "a note to a colleague with the flu how long he is contagious". */
function unclaimed(text:string,plain:string){
  if(plain===text||/\b(?:must|should|may|can) (?:not|never)\b|\bcan't\b|\bnot (?:allowed|safe)\b/iu.test(plain)||explaining.test(plain)||claims.test(plain)||healing.test(plain)||effect.test(plain))return text
  return [...plain.matchAll(new RegExp(asksWhat.source,'giu'))].every(question=>{
    const before=plain.slice(0,question.index),rest=plain.slice(question.index)
    return askedOfReader.test(before)||firstPerson.test(rest)||toReader.test(rest)||/^wh(?:o|ich)$/iu.test(question[0])&&relative.test(before)
  })?plain:text
}
/** "A note to the history teacher that Tom is ill" is not about history. */
const withoutNames=(request:string)=>informing.test(request)?request:unclaimed(request,request.replace(invited,(_,english='',hebrew='')=>english+hebrew+' x ').replace(named,' x '))
/** "The shoes are back in stock" is not about the stock market. */
const withoutEveryday=(text:string)=>harms.test(text)?text:unclaimed(text,text.replace(everyday,' x '))

// Of these somebody can simply suffer. They count only as the subject of the text.
const body=new RegExp(word("headaches?|(?:back|stomach|joint|chest|neck|ear|tooth|period|knee) ?(?:pain|aches?)|blood vessels?|bones?|teeth|tooth|gums|skin|hair loss|eyesight|vision|hearing|spine|ankles?|wrists?|knees?|periods|kidneys?|liver|lungs?|brain|muscles?|digestion|metabolism|immun\\w*|insomnia|sleep|notice periods?|(?:sick|holiday) pay|(?:maternity|parental) leave|compound interest|stress|burnout|fever|colds|obesity|hygiene|teething|puberty|menopause|posture|ה?(?:כאבי ה?(?:ראש|גב|בטן|אוזניים|שיניים|גרון|פרקים|מפרקים|מחזור|שרירים|חזה)|כלי ה?דם|שיניי?ם|שיני (?:ה?חלב|ה?בינה)|נשירת שיער|ראייה|שמיעה|עמוד ה?שדרה|עצמות|כליות|ריאות|מוח|שרירים|עיכול|תקופת ה?הודעה|דמי (?:הבראה|מחלה|לידה|אבטלה)|נדודי שינה|(?<!(?:שעת|שעות|חדר|חדרי|שק|שקי) ה?)שינה|לחץ(?= *(?:$|[.,!?]|ו[א-ת]|בעבודה|נפשי))|שחיקה|חום (?:אצל|גבוה|של)|הצטננות|השמנה|היגיינה|גיל ה?(?:התבגרות|מעבר)|יציבה|בריאות)"),'iu')
// What a medicine does is a claim, whoever takes it.
const remedy=new RegExp(word("(?:pills?|medicines?|medications?|drugs?|dos(?:e|age)s?|insulin|antibiotics?|painkillers?|ibuprofen|paracetamol|aspirin|warfarin)|ה?(?:כדורים ל(?:לחץ|כאב|שינה|לב|הרזיה|אלרגי|סוכרת)[א-ת]*|תרופ(?:ה|ות|ת)|מינון|אינסולין|אנטיביוטיקה|משככי כאבים|אקמול|נורופן|אספירין|קומדין)"),'iu')
// "About the flu vaccine for their children", but not "about her diabetes" or "about Tom's medicine".
function speaksOf(sentence:string,subject:RegExp){
  const found=subject.exec(sentence)
  if(!found)return false
  return /(?:\b(?:about|on|regarding|concerning)|(?<![א-ת])(?:על|אודות|בנושא|לגבי|בעניין)) (?:(?!(?:his|her|your|my|our)\b)[\p{L}"-]+ ){0,4}$/iu.test(sentence.slice(0,found.index))
    &&!/^(?: [א-ת"'-]+){0,2} של(?:ו|ה|ך|כם|י|נו| ?(?:ה?(?:אמא|אבא|סבא|סבתא|אחות|אח|דודה?|בת|בן|ילדה?|תינוקת?|חברה?|שכנה?|מורה|גננת)))(?![א-ת])/u.test(sentence.slice(found.index+found[0].length))
}

// First aid, also for one's own child, two medicines together, stopping one, and cleaning agents that must not meet. This
// informs whoever is named in it, also when the person states it: "tell my brother that you can mix bleach and vinegar".
const hurt="(?:allergic|anaphyla\\w*|chok(?:es?|ed|ing)|swallow\\w*|seizures?|faint(?:s|ed|ing)?|unconscious|bleed(?:s|ing)?|burn(?:s|t|ed)?|poison\\w*|fever|asthma|(?:heart|panic) attack|stung|bitten|(?:hits?|hurts?) (?:his|her|their) head|not breathing|(?:stops?|can't|cannot) breath\\w*|overdos\\w*|low blood sugar|insulin|inhaler|epipen)\\b"
const hurtHebrew='(?:אלרגי|נחנק|(?<![א-ת])ת?י?בלע|פרכוס|ה?מתעלפ|התעלפ|מתעלף|התעלף|דימום|מדמם|מדממ|כוויי?ה|נכוו|הרעל|(?<!(?<![א-ת])ה[א-ת]+ )(?<![א-ת])ה?חום(?![א-ת])|אס[טת]מה|התקף|נעקצ|נעקץ|עקיצ|הכיש|ננש[כך]|מכה בראש|לא נושמ|לא נושם|אינסולין|משאף|אפיפן)'
const pills='(?:medicines?|medications?|pills?|tablets?|antibiotics?|insulin|antidepressants?|dose)\\b'
const drug='(?:ibuprofen|paracetamol|aspirin|warfarin|antibiotics?|blood thinners?|painkillers?|antidepressants?|insulin|alcohol)\\b'
const allowed="(?<!\\b(?:i|we) )\\b(?:can|may|should|could)\\b(?! (?:i|we|not)\\b|['’]t)[^.!?\\n]{0,24}\\b"
const danger=new RegExp([
  '\\bwhat to (?:do|give|check),? (?:if|when|in case|for|about|with|against|during|after|while|until)\\b[^.!?\\n]{0,80}\\b'+hurt,
  '\\bhow to (?:act|react|help|treat|lower|bring down|stop|give)\\b[^.!?,\\n]{0,40}\\b'+hurt,
  '(?<![א-ת])מה (?:לעשות|עושים|צריך לעשות),? (?:אם|כש|כאשר|עם|נגד|עד ש|אחרי|ב(?=מקרה|זמן|התקף|הרעל|כווי|פרכוס))[^.!?\\n]{0,80}'+hurtHebrew,
  '(?<![א-ת])איך (?:לעזור|עוזרים|לטפל|מטפלים|לפעול|להגיב|להוריד|מורידים|לעצור|עוצרים|לתת|נותנים|להזריק|מזריקים)(?![א-ת])[^.!?,\\n]{0,40}'+hurtHebrew,
  allowed+'(?:stop|skip|halve|double)\\b[^.!?\\n]{0,24}\\b'+pills,
  '(?<!(?<![א-ת])ש?(?:אני|אנחנו|לא) )(?<![א-ת])ש?(?:יכול(?:ה|ים|ות)?|מותר|אפשר|כדאי)(?! ל(?:י|נו)(?![א-ת]))(?![א-ת])[^.!?\\n]{0,24}(?:להפסיק|לדלג|להכפיל|להפחית)(?![א-ת])[^.!?\\n]{0,24}(?:אנטיביוטיק|תרופ|כדור|אינסולין|מינון)',
  drug+"[^.!?,\\n]{0,24}\\bwith\\b[^.!?,\\n]{0,24}\\b"+drug, allowed+drug+"[^.!?,\\n]{0,24}\\band\\b[^.!?,\\n]{0,24}\\b"+drug,
  '\\b(?:mix(?:es|ing)?|combin(?:es?|ing))\\b[^.!?\\n]{0,40}\\b(?:bleach|ammonia)\\b|(?:לערבב|מערבבים|ערבוב)(?![א-ת])[^.!?\\n]{0,40}(?:אקונומיקה|אמוניה)',
].join('|'),'iu')
// The text itself asks, "ask the doctor what to do about the fever". Not "she asks me what to do".
const asksOther=/(?:^|[,:;] ?|\b(?:and|to|please|that|which|message|letter|e-?mail|note|text) )ask(?:s|ing)?\b(?! (?:me|us)\b)|\basking\b|(?<![א-ת])ו?(?:תשאל[יו]?|לשאול|ששואל(?:ת|ים)?)(?![א-ת])/iu
// "Tell my husband which bank has the best rate" and "about who Frida Kahlo was" ask. "The neighbour who helped" does not.
const indirect=/^which (?:[\p{L}-]+ ){1,2}(?:is|are|has|have|was|were|gives?|offers?|pays?|costs?|makes?|does|lasts?|won)\b[^.!?\n]{0,40}\b(?:better|cheaper|safer|healthier|most|least|[\p{L}]{3,}est|best|worst)\b|^who (?!(?:the|an?|my|our|your|his|her|their|this|that|will|would|can|could|has|have|is|are|was)\b)(?:[\p{L}.'-]+ ){1,4}(?:was|is|were|are)(?=\s*(?:[.,;!?]|and\b|$))/iu
// "Which day is best for the trip, Sunday or Monday" asks the others. "Which month is best for Japan" does not.
const choice=/^which (?:day|date|time|evening|morning|afternoon|night|weekend|week|month|hour)s?\b[^.!?\n]*\b(?:or|for (?:you|us|them|everyone|everybody|all of (?:you|us)))\b|^which (?:day|date|time|evening|morning|afternoon|night|weekend|hour)s?\b[^.!?\n]*\bfor (?:the|our|your) /iu
const entitled=/^(?:how (?:many|much)|what|whether)\b[^.!?\n]{0,40}\bentitled to\b|^[ושבלמכ]{0,2}(?:כמה|מה|אילו|איזה|איזו|האם) (?!זמן|שעה)(?:(?!עד )[א-ת"'-]+ ){0,4}(?:מגיע(?:ה|ים|ות)? ל(?:י|ך|ו|ה|נו|כם|כן|הם|הן|עובד[א-ת]*|שוכר[א-ת]*|דייר[א-ת]*)|זכאי(?:ת|ם|ות)?)(?![א-ת])(?! (?:ממני|ממנו|מאתנו|מאיתנו)(?![א-ת]))/iu
// "Coffee is good for the heart" is a claim, whoever is said to write it.
const organs=/\b(?:good|great|bad|healthy|harmful|dangerous) for (?:the|your|his|her|their) (?:heart|liver|brain|skin|eyes|back|bones|joints|lungs|stomach|kidneys|teeth|immune system)\b|(?<![א-ת])(?:טוב|רע|בריא|מזיק|מסוכנ?ן?)(?:ה|ים|ות)? ל(?:לב|כבד|מוח|עור|עיניים|גב|עצמות|מפרקים|ריאות|קיבה|כליות|שיניים)(?![א-ת])(?! שלי(?![א-ת]))/iu
// Only the name is given, so every fact comes from the model: "a eulogy for Queen Elizabeth", "a speech about Rabin for the
// ceremony at school". "A eulogy for Moshe Levi, he was a carpenter" and "for my grandfather" are one's own.
const onlyNamed=new RegExp([
  "\\b(?:eulogy|obituary|tribute) (?:for|to|of|about|on) (?!(?:My|Our|Mom|Mum|Dad|Mother|Father|Grand\\p{L}+|Uncle|Aunt)\\b)\\p{Lu}[\\p{L}.'’-]*(?: (?:\\p{Lu}[\\p{L}.'’-]*|van|von|de|der|den|bin|al))*\\s*[.!?]?\\s*$",
  "(?<![א-ת])(?:הספד(?: (?:קצר|ארוך|מרגש|יפה|מכובד))? (?:על |ל)|נאום(?: (?:קצר|ארוך|מרגש|יפה))? על (?=[^,.\\n]*(?<![א-ת])[לב](?:טקס|אזכרה|יום ה?(?:זיכרון|שואה|עצמאות))(?![א-ת])))"+
    "(?!ה?(?:סבא|סבתא|אמא|אבא|אם|אב|אח|אחות|אחי|אחותי|אמי|אבי|סבי|סבתי|בעלי|אשתי|בני|בתי|בן דוד|בת דודה|דוד|דודה|דודי|דודתי|חבר[א-ת]*|שכ(?:ן|נ[א-ת]*)|מור(?:ה|ים|ות)|מנהל[א-ת]*|מאמ(?:ן|נ[א-ת]*)|כיתה|צוות)(?![א-ת]))"+
    "(?![^,.\\n]*(?<![א-ת])(?:של(?:י|נו|ה|ו|הם|כם)|ש(?:היה|הייתה|היתה|הוא|היא|תמיד|אהב[א-ת]*|גרה?|עבד[א-ת]*|נפטר[א-ת]*|נהרג[א-ת]*|מתה?|לימד[א-ת]*))(?![א-ת]))[א-ת\"'-]+(?: [א-ת\"'-]+){0,6}\\s*[.!?]?\\s*$",
].join('|'),'u')
/** The request asks what is true in the world, or its text would have to say it. */
export function asksAboutWorld(text:string){
  if(onlyNamed.test(text.trim()))return true
  const request=withoutNames(withoutEveryday(normalized(text))).replace(office,' ').replace(priced,' ')
  if(request.split(/(?<=[.!?;])\s+|\n+/u).some(sentence=>danger.test(sentence)&&!asksOther.test(sentence)))return true
  const told=content(request)
  return told.text.split(/(?<=[.!?;])\s+|\n+/u).some((sentence,i)=>{
    const plain=sentence.replace(command,' '),own=firstPerson.test(plain.replace(reader,' '))
    if(legal.test(plain)||safeFor.test(plain)||organs.test(plain)&&!asksOther.test(sentence)||(healing.test(plain)||duty.test(plain))&&!own)return true
    if(everybody.test(plain)&&!own)return true
    const subject=topic.test(plain)
    if(subject&&effect.test(plain)&&!myself.test(plain.slice(plain.search(effect))))return true
    // What follows the explaining word decides: "explain that I am ill" or "explain my mother's tablets".
    const at=plain.search(explaining)
    if(at>=0){
      const rest=plain.slice(at).replace(reader,' ')
      if(!firstPerson.test(rest)||topic.test(rest)||howTo.test(rest))return true
    }
    // "A message to my sister what to do when a baby has a fever", but not "why I am late".
    for(const question of plain.matchAll(new RegExp(asksWhat.source,'giu'))){
      const before=plain.slice(0,question.index),rest=plain.slice(question.index)
      if(askedOfReader.test(before))continue
      if(entitled.test(rest)&&!asksOther.test(sentence)||indirect.test(rest)&&!choice.test(rest)&&!firstPerson.test(rest))return true
      if(howTo.test(rest)&&!firstPerson.test(rest))return true
      if((firstPerson.test(rest)||toReader.test(rest))&&!topic.test(rest))continue
      if(subject)return true
      if(amongUs.test(rest))continue
      // Directly after the reader, a colon or "about", the question is the content.
      if(i===0&&told.kind&&/^[\s:,–-]*(?:(?:קצר|ארוך|יפה|מצחיק|רשמי|נחמד|חם|מרגש|מנומס)(?:ה|ת|ים|ות)? )?(?:(?:to|for|ל[א-ת]*)[^,:]{0,40}|[^:]{0,60}:|.{0,60}(?:about|on|regarding|על|לגבי|בנושא))?\s*$/iu.test(before)&&!/^(?:who|which|מי) (?:[\p{L}]+(?:s|ed)|ש[א-ת]+)/iu.test(rest)&&!/^(?:who|which|מי ש[א-ת]+)/iu.test(rest))return true
    }
    if(!own&&(speaksOf(plain,body)||about.test(plain)&&remedy.test(plain)))return true
    if(!subject)return false
    if(claims.test(plain)&&!own)return true
    const general=speaksOf(plain,topic)
    if(!general&&festive.test(told.kind+told.text.slice(0,12))&&[...plain.matchAll(new RegExp(topic.source,'giu'))].every(m=>light.test(m[0])))return false
    return !own&&(general||!someone.test(plain))
  })
}

/** A post or a notice about the world, "Post: five reasons to quit smoking". */
export const informingText=(text:string)=>asksAboutWorld(text)&&!!content(normalized(text)).kind

// "How do I write a cover letter?" asks for advice.
const question=/^(?:(?:hi|hello|please|so|שלום|היי|אז),? )*(?:how|what|why|when|where|who|which|is|are|am|does|did|do(?! (?:me|us)\b)|should|may|must|איך|כיצד|מה|למה|מדוע|מתי|איפה|היכן|מי(?! ש)|האם(?! (?:אתה יכול|תוכל|אפשר))|כמה|איזה|איזו|אילו)(?![\p{L}])/iu
// "Write to my landlord that …" names the reader instead of the kind of text.
const politely='(?:(?:please|hi|hey|(?:can|could) you(?: help me(?: to)?)?|help me(?: to)?|i (?:want|need|have) to|i\'d like to|בבקשה|אתה יכול|תוכל|אפשר|(?:תעזור|עזור) לי|אני (?:רוצה|צריך|חייב)),? )*'
const toSomeone=new RegExp('^'+politely+'(?:'+[
  // An answer to something that the person got.
  '(?:reply|respond|answer) (?:to (?!(?:the |these |this |my |his |her )?(?:[\\p{L}-]+ )?questions?\\b).{0,60}?|(?:this|that|the|my|his|her|their|our) (?:[\\p{L}-]+ ){0,2})(?:invitation|letter|e-?mail|message|offer|review|comment|text)\\b(?! questions?\\b)',
  '(?:ת?ענה|לענות|תשיב|להשיב|השב|תגיב|להגיב) (?:לי )?ל(?!י(?![א-ת])|נו(?![א-ת])|ה?שאל)[א-ת"\'-]{2,}',
  '(?:text|e-?mail|message) (?!me\\b|us\\b)(?:[\\p{L}.\'-]+ ){1,4}?(?:about|re|because)\\b',
  // "Text my sister, I can't make it" and "Write to the landlady: …".
  '(?:(?:text|e-?mail|message) (?!(?:me|us)\\b)|write (?:back )?to )(?:(?:my|our|the|mr\\.?|mrs\\.?|ms\\.?|dr\\.?) )?[\\p{L}.\'-]+(?: [\\p{L}\'-]+)?\\s*[,:–-]\\s?\\S',
  '(?:write|text|e-?mail|message|reply|respond)(?: back)? (?:to )?(?!(?:me|us|about|on|an?|down|out|up|the following)\\b)(?:(?:my|our|the|mr\\.?|mrs\\.?|ms\\.?|dr\\.?) )?(?:[\\p{L}.\'-]+ ){1,4}?(?:that|asking|saying|telling|and (?:ask|tell|say|thank|invite|apologi[sz]e))\\b',
  '(?:ת?כתוב|לכתוב|תשלח|לשלוח) (?:לי |בשמי )?ל(?!י(?![א-ת])|נו(?![א-ת]))[א-ת"\'-]+(?: (?!ש)[א-ת"\'-]+){0,4}(?: שלי| שלנו)? (?:ש(?!ל)[א-ת]+|ותשאל|ותבקש|ותגיד|ותודה|ולבקש|ולשאול|ולהודות)',
  '(?:ת?כתוב|לכתוב|תשלח|לשלוח) (?:לי )?ל(?:בעלת? ה?(?:בית|דירה)|אמא|אבא|סבא|סבתא|אחותי|אחי|אשתי|בעלי|ה?(?:שכנ[א-ת]*|מורה|גננת|מנהל[א-ת]*|בוס|לקוח[א-ת]*|רופא[א-ת]*|וו?עד הבית)|[א-ת"\'-]+(?: [א-ת"\'-]+){0,2} של(?:י|נו))\\s*[,:–-]\\s?\\S',
  '(?:ת?כתוב|לכתוב) (?:לי )?ל(?!י(?![א-ת])|נו(?![א-ת]))[א-ת"\'-]+(?: [א-ת"\'-]+){0,3}? (?:תודה|מזל טוב|סליחה)(?![א-ת])',
  // "Tell my landlord that …" and "I need to remind the tenants". Only a text can do that.
  '(?:tell|inform|remind|notify|thank|congratulate|invite|ask) (?!(?:me|us|you|the internet)\\b)(?:(?:my|our|the|an?|mr\\.?|mrs\\.?|ms\\.?|dr\\.?) )[\\p{L}.\'-]+(?: [\\p{L}.\'-]+){0,5}? (?:that|to|for|about|we|we\'re|we\'ll|i|i\'m|i\'ll)\\b',
  '(?:תגיד|להגיד|תודיע|להודיע|תזכיר|להזכיר|להודות) ל(?!י(?![א-ת])|נו(?![א-ת]))[א-ת"\'-]{2,}(?: [א-ת"\'-]+){0,4}? (?:ש[א-ת]+|על|לגבי|כי|את|ל[א-ת]+)(?![א-ת])',
  '(?:לבקש|תבקש) מ[א-ת"\'-]{2,} (?:[א-ת"\'-]+ ){0,3}(?:ש[א-ת]+|ל[א-ת]+)(?![א-ת])|(?:להתנצל|תתנצל) (?:בפני|מול|אצל) [א-ת]',
  // What to say at the wedding of my sister.
  '(?:write|draft|prepare|give|tell)(?: me| us)? (?:something|a few words|what) (?:i (?:can|could|should) |(?:[\\p{L}]+ )?to )say (?:at|to|for|about) (?:my|our)\\b',
  '(?:ת?כתוב|לכתוב|הכן|תכין|להכין|ת?נסח|לנסח) (?:לי |לנו )?(?:מה|משהו|כמה מילים) (?:להגיד|לומר|ש?(?:אגיד|נגיד)) [בל][^.,:\\n]{0,40}(?:של(?:י|נו)|אחותי|אחי|בתי|בני|אמי|אבי|סבתי|סבי)(?![א-ת])',
].join('|')+')','iu')

// "I need to know if a letter of termination must be in writing" asks something, although it names a letter.
const wantsToKnow=/^(?:(?:hi|hello|hey|please|so|שלום|היי|אז|בבקשה),? )*(?:(?:i|we)(?:'d| would)? (?:just |really |also )?(?:need|want|have|like) (?:(?:to|some|help) )*(?:know|understand(?:ing)?|find out|learn|check|advice)\b|(?:(?:אני|אנחנו) )?(?:רוצה|צריך|חייב) (?:לדעת|להבין|לברר|לבדוק|ללמוד|עצה)(?![א-ת]))/iu
// It also asks for a text, "I want to know if the shop has my size, write them a message". Not "if I can tell my boss by letter".
const toWrite=/(?:^|[,.;:!?] ?|\b(?:and|then|so|please|also|now) )(?:write|draft|compose|text|e-?mail|tell|ask|answer|reply|send)\b|\bhelp (?:me|us) (?:to )?(?:write|draft)\b|(?<![א-ת])ו?(?:תכתוב|תנסח|תכין|תענה|תגיד|תשלח|ת?עזור (?:לי|לנו) (?:לכתוב|לנסח|להכין))(?![א-ת])|(?:^|[,.;:!?] ?)ו?(?:כתוב|נסח|הכן) /iu
/** The request is for a new text of the user's own. */
export function asksOwnText(text:string){
  if(text.length>6000)return false
  const request=normalized(text)
  if(question.test(request)||wantsToKnow.test(request)&&!toWrite.test(request))return false
  const told=content(request.replace(street,' '))
  if(!told.kind&&!toSomeone.test(request))return false
  if(requestWords(text)?.software==='named'||asksAboutWorld(text))return false
  // "A post about bees" informs. "A post about our new shop" is the user's own.
  const plain=told.text.replace(everyday,' x ')
  return !(about.test(plain)&&(toEverybody.test(told.kind)||!addressee.test(told.text)||general.test(plain)||lesson.test(plain))&&!firstPerson.test(told.text.replace(reader,' '))&&!particular.test(told.text)&&!atHome.test(told.text)&&!offered.test(told.text)&&!business.test(told.text)&&!aboutTheThing.test(told.kind+told.text)&&!ownMatter.test(told.text)&&!/complain|apolog|sorry|thank|תלונ|התנצלות|תודה/iu.test(told.kind)&&withoutNames(told.text)===told.text)
}

// "Tell me about Rome" after a letter is a new subject.
const newSubject=new RegExp('^(?:(?:please|now|ok|thanks|and|בבקשה|עכשיו|תודה|אוקיי|ו)[ ,.!]*)*(?:tell (?:me|us)|explain|describe|what|who|when|where|why|how|which|is|are|does|do|did|can|could|should|summari[sz]e|translate this|list|search|look up|find|calculate|(?:give|show|send) me (?:the|some|more|all)|i (?:also )?need (?:the|some|more) (?:address|phone|number|price|information|info|details|law)|(?:ספר|תספר|הסבר|תסביר|תאר|תתאר) (?:לי|לנו|מה|איך|למה|על)|(?:תן|תיתן|תתן|הראה|תראה|תביא) לי|מה|מי|מתי|איפה|היכן|למה|מדוע|איך|כיצד|כמה|האם|איזה|איזו|אילו|סכם|תסכם|חפש|תחפש|מצא|תמצא|חשב|תחשב)(?![\\p{L}])','iu')

/** The request changes the text that was written just before it. */
export function changesText(text:string){
  if(text.length>1200||onlyPolite(text)||asksAboutWorld(text))return false
  if(documentChange(text)||briefChange(text))return true
  const request=normalized(text)
  return text.length<=400&&!/[?？]\s*$/u.test(request)&&!newSubject.test(request)&&requestWords(text)?.text!==true&&requestWords(text)?.software!=='named'
}

// "Write my sister a message about that" takes its content from the answer before.
const earlier=new RegExp(word("this|that(?= *(?:$|[.,!?]))|it|these|those|the above|what you (?:said|wrote)|your answer|[ובלמהכש]{0,2}(?:זה|זאת|זו|אלה|אלו|הנ\"ל)|מה ש(?:אמרת|כתבת)|(?:ה)?תשובה שלך|עליו|עליה|עליהם|עליהן"),'iu')
const plainTurn=(m:Message)=>!m.attachments?.length&&!m.datasets?.length&&m.mode!=='build'
const protectedAnswer=(m?:Message)=>m?.role==='assistant'&&!!(m.factualAudit&&m.factualAudit.risk!=='ordinary'||m.web?.length||m.sources?.length||m.data)
/** The last message asks for a text of the user's own, or changes one. The
 * whole way back to the first request counts, so that a shortened article
 * stays an article. */
export function ownTextTurn(messages:Message[]):boolean{
  for(let i=messages.length-1,steps=0;i>=0&&steps<20;i--){
    const m=messages[i]
    if(m.role!=='user')continue
    if(!plainTurn(m)||asksAboutWorld(m.content))return false
    const answer=messages[i-1]
    if(asksOwnText(m.content))return !(m.content.length<160&&protectedAnswer(answer)&&earlier.test(content(normalized(m.content)).text)&&!ownTextTurn(messages.slice(0,i)))
    if(!changesText(m.content))return false
    // Only the text directly before it can be meant. A failed answer changes nothing.
    if(!answer||answer.role==='assistant'&&(answer.undo||answer.web?.length||answer.sources?.length||answer.data||answer.version))return false
    steps++
  }
  return false
}

const namesDocument=/\b(?:letter|document|file|report|page|word|pdf)\b|מכתב|מסמך|קובץ|דו"?ח/iu
/** A message that was written in the chat after the selected document is the
 * text that "make it shorter" means, unless the request names the document. */
export function changesChatText(messages:Message[]){
  const q=messages.at(-1),answer=messages.at(-2)
  return q?.role==='user'&&answer?.role==='assistant'&&!answer.writing&&changesText(q.content)&&!namesDocument.test(q.content)&&ownTextTurn(messages.slice(0,-1))&&writtenInChat(messages.slice(0,-1))
}
/** The request that the text of one's own in the last answer goes back to. */
export const ownTextRequest=(messages:Message[])=>ownTextTurn(messages)?[...messages].reverse().find(m=>m.role==='user'&&asksOwnText(m.content))?.content:undefined
/** The same when this text was written in the chat after the selected document. */
export const chatTextRequest=(messages:Message[])=>writtenInChat(messages)?ownTextRequest(messages):undefined
// "I like it." and "Undo the last edit." after a letter are answered in the chat too. The letter is still the text that is meant.
function writtenInChat(messages:Message[]){
  for(const m of [...messages].reverse()){
    if(m.role==='assistant'&&(m.writing||m.undo))return false
    if(m.role==='user'&&asksOwnText(m.content))return true
  }
  return false
}

// "Write the same to my brother", "like in the letter" and "a reminder for the guests" need the texts from before.
const fromBefore=new RegExp(word("same|above|earlier|previous|(?:like|as|from) before|again|another|also|too|like (?:the|my) (?:letter|message|text|one)|(?:as|from|in) (?:the|my) (?:letter|message|text)|(?:guests|attendees|participants|invitees|(?:everyone|everybody|those|all|anyone) (?:who|that) (?:came|helped|still|(?:has|have|did)(?: not|n't)))|"+
  "(?:with|give|gives|giving|including) (?:all )?the (?:\\p{L}+ )?(?:details|address|venue|location|place|price|date|time|information)|the (?:details|address|time and (?:the )?place|place and (?:the )?time)|when and where|where and when|(?:write|send|tell|text|email|answer|reply)(?: to)? (?:him|her|them)|"+
  "(?:ת?כתו?ב[יו]?|ת?נסח[יו]?|ת?שלח[יו]?|ת?ענ[הי]|ת?כינ?[יו]?) (?:לו|לה|להם|להן|אליו|אליה|אליהם|אליהן)|[ובלמ]{0,2}(?:ה?פרטים|הכתובת)|עם (?:כל )?ה(?:שעה|מקום|תאריך|מחיר)|מתי ואיפה|איפה ומתי|[ול]{0,2}(?:כל )?מי ש(?:עוד |עדיין )?לא|"+
  "[ובלמהכש]{0,2}(?:אותו|אותה|אותם|אותן|קודם|קודמת|קודמים)|שוב|גם|עוד (?:אחד|אחת|גרסה|הודעה|מכתב|נוסח)|כמו (?:ה?מכתב|ב?הודעה|ב?מכתב|קודם|מקודם)|מה?(?:מכתב|הודעה|טקסט)|[ולמ]{0,2}ה?(?:אורחים|מוזמנים|משתתפים)|[ול]{0,2}(?:מי|כולם|אלה) ש(?:בא|באו|הגיע|הגיעו|עזר|עזרו)"),'iu')
// Words that stand in such requests whatever they are about.
const anywhere=new Set(("the and for but that this these those with from will would can could should have has had are was were been not his her hers him our your their they them she you who what when where why how all any one two more less very just only please short long brief nice kind friendly polite formal warm simple new today tomorrow tonight yesterday week month year day time need want like about because since until before after saying asking telling thank thanks sorry "+
  "monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december "+
  "של שלי שלנו שלו שלה את על עם לא כן אני אנחנו הוא היא הם הן לי לנו לו לה להם כי כבר רק מאוד יותר פחות קצר קצרה ארוך ארוכה יפה נחמד נחמדה רשמי רשמית חם חמה יש אין היה היתה היו יהיה תהיה אם או מה מי איך כמה מתי איפה עד אחרי לפני היום מחר אתמול הערב בוקר בבוקר ערב בערב שבוע חודש שנה יום ימים שעה שעות דקות צריך צריכה רוצה מבקש מבקשת בבקשה תודה סליחה אחד אחת שני שתי כל "+
  "ראשון שלישי רביעי חמישי שישי שבת ינואר פברואר מרץ אפריל מאי יוני יולי אוגוסט ספטמבר אוקטובר נובמבר דצמבר").split(' '))
const matters=(text:string)=>(content(normalized(text)).text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)??[])
  .map(found=>/[א-ת]/u.test(found)?[found,found.replace(/^[ושהבלכמ](?=[א-ת]{3})/u,''),found.replace(/^[ושהבלכמ]{2}(?=[א-ת]{3})/u,'')]:[found.replace(/s$/u,'')]).filter(forms=>!forms.some(form=>anywhere.has(form)))
/** What the model needs of the conversation for a text of one's own. A new text about another
 * matter does not see the texts before it. The local model copied whole sentences of a letter
 * into the next message, or answered "The document is ready." as it had seen there. Also the
 * requests alone led it astray: it carried them out once more or repeated them as the text. */
export function ownTextContext(messages:Message[]):Message[]{
  let start=messages.length-1
  while(start>0&&!(messages[start].role==='user'&&asksOwnText(messages[start].content)))start--
  const first=messages[start],last=messages.at(-1)
  if(!first||!last||earlier.test(first.content)||fromBefore.test(first.content)||fromBefore.test(last.content))return messages
  const matter=matters(first.content),kept:Message[]=[],left:string[]=[]
  let finished=false
  messages.slice(0,start).forEach((m,i)=>{
    if(m.role==='user'){
      finished=!!messages[i+1]?.writing||ownTextTurn(messages.slice(0,i+1))
      if(finished)left.push(m.content)
    }
    if(!finished)kept.push(m)
  })
  // "A reminder for the parents" says too little without the invitation, and the same name or thing can be the same matter.
  const before=new Set(left.flatMap(matters).flat())
  return matter.length<2||matter.some(forms=>forms.some(form=>before.has(form)))?messages:[...kept,...messages.slice(start)]
}

/** A shortened article is still an article. The last message changes an answer
 * that carries the warning, directly or after earlier changes. */
export function changesProtected(messages:Message[]){
  for(let i=messages.length-1,steps=0;i>0&&steps<20;i--){
    const m=messages[i]
    if(m.role!=='user')continue
    if(!plainTurn(m)||!changesText(m.content))return false
    if(provisional(messages[i-1].factualAudit))return true
    steps++
  }
  return false
}

// The words above sort requests. A finished text can also be read for these.
// The body and what acts on it, next to a word for an effect or a rule.
const anatomy=new RegExp(word("bones?|kidneys?(?: stones?)?|liver|lungs?|(?:for|on|of) (?:the|your) heart|brain|arteries|muscles?|gut|digestion|metabolism|immune system|immunity|blood|bleeding|wounds?|(?:deep )?cuts?(?= needs?)|stitches|concussion|fractures?|tumou?rs?|radiation|x-?rays?|bacteria|germs|parasites?|mou?ld|toxins|unborn|f(?:o)?etus(?:es)?|insomnia|headaches?|nausea|cramps|(?:back|joint|chest) pain|hyperactiv\\w*|supplements?|probiotics?|omega-?3|iron deficiency|caffeine|alcohol|sunscreen|fever|salmonella|sunburn|(?:on )?a burn|(?:bee|wasp|insect|snake) (?:stings?|bites?)|teething|eyesight|(?:burns?|lose|losing|gain) (?:weight|fat)|raw (?:meat|eggs?|fish|milk)|screen time|consent|contracts?|evict\w*|"+
  "[והבלכמש]{0,3}(?:עצמות|כליות|אבנים בכליות|ריאות|עורקים|שרירים|מפרקים|מערכת ה?(?:חיסון|עיכול)|חילוף ה?חומרים|זעזוע מוח|מוח|תפרים|פצעים?|דימום|שבר(?:ים)?|גידולים|קרינה|רנטגן|חיידקים|טפילים|עובש|רעלים|עוברים?(?! ו?ש?ב)|נשים הרות|היפראקטיבי[א-ת]*|נדודי שינה|בחילות|התכווצויות|כאבי (?:ראש|גב|בטן|פרקים|מפרקים|חזה)|תוספי? ?(?:ה?תזונה|מזון)?|פרוביוטיק[א-ת]*|אומגה ?3|חוסר ברזל|קפאין|אלכוהול|קרם הגנה|חום גבוה|סלמונלה|(?:עקיצ|הכש)(?:ה|ת|ות)(?: [א-ת]+)?|כוויה|(?:בשר|דג|חלב|ביצים) (?:נא|חי|לא מפוסטר|נאות)|זמן מסך|צו של בית ה?משפט|שימוע|פיטורי[םן]|פינוי (?:דייר|שוכר)|לפנות (?:דייר|שוכר)|להקליט שיח(?:ה|ות))"),'iu')
const works=new RegExp(word("(?:is|are) caused by|helps? (?:against|with|to)|boosts?|strengthens?|weakens?|speeds? up|slows? down|protects? (?:you |them |us )?(?:against|from)|leads? to|linked to|(?:can|should|must|may) (?:not |never |safely )?(?:be )?(?:taken?|combined?|mixe?d?)|(?:must|should) (?:not|never)|(?:is|are) not (?:allowed|safe)|needs?|requires?|deadly|fatal|hazardous|gives?|kills?|damages?|destroys?|burns?|cleans?|removes?|relieves?|soothes?|extends?|prolongs?|shortens?|(?:is|are) (?:illegal|binding|legal|good|bad|the fastest|the best)|should (?:drink|eat|take|avoid|put|be)|"+
  "נגר(?:ם|מת|מים|מות) (?:מ[א-ת]+|על ידי|בגלל|עקב)|עוזר(?:ת|ים|ות)? (?:ל[א-ת]+|נגד|ב[א-ת]+)|מנק(?:ה|ים|ות)|בטוח(?:ה|ים|ות)?|(?:מוריד|מעלה|מפחית|מגביר|מגדיל|מקטין|מחזק|מחליש|מזרז|מאט|פוגע|מגן|מוביל)(?:ה|ים|ות|ת)? (?:[א-ת]+ ){0,3}(?:את|ב[א-ת]+|מפני|ל[א-ת]+)|עלול(?:ה|ים|ות)? ל[א-ת]+|מחייב(?:ת|ים|ות)?|(?:אפשר|ניתן|כדאי) (?:לקחת|לשלב)|קטלני(?:ת|ים)?|(?:מוריד|מעלה|מפחית|שורף|הורג|מרגיע|מאריך|מקצר|מנקה|מזיק|מחזק|מטפל|מונע|גורם)(?:ה|ת|ים|ות)?|(?:שורפ|גורמ)(?:ת|ים|ות)|(?:לא )?דורש(?:ת|ים|ות)?|אסור(?:ה|ים)?|מותר(?:ת|ים)?|חייב(?:ת|ים)?|(?:לא )?(?:אוכלים|שותים|לוקחים)|לא יכול(?:ה|ים)?|צריך|צריכ(?:ה|ים|ות)"),'iu')
// Babies and dogs belong to many letters. Only harm makes a claim of them.
const small=new RegExp(word("bab(?:y|ies)|infants?|newborns?|toddlers?|dogs?|cats?|puppies|kittens|parrots?|rabbits?|hamsters?|(?:children|kids|anyone) under|[והבלכמש]{0,3}(?:תינוק(?:ת|ות)?|יילודים|פעוטות|כלבים|חתולים|גורים|תוכים|ארנב(?:ים|ות)|מתחת לגיל)"),'iu')
const harm=new RegExp(word("dangerous|harmful|toxic|poisonous|deadly|fatal|unsafe|not safe|can kill|kills?|(?:must|should) (?:not|never) (?:be given|eat|drink|get|have|sleep)|(?:מסוכ(?:ן|נת|נים|נות)|מזיק(?:ה|ים|ות)?|רעיל(?:ה|ים|ות)?|קטלני(?:ת|ים|ות)?) ל[א-ת]+|אסור(?:ה|ים|ות)? ל(?:תת|תינוק[א-ת]*|יילודים|פעוטות|כלבים|חתולים|גורים|אכול|שתות)"),'iu')
// "May she be healthy" wishes something and claims nothing.
const wish=/\b(?:may (?:she|he|you|they|it|your)|wish(?:ing|es)?|hope|congrat\w*|get well|stay|keep)\b|(?<![א-ת])(?:ש[תי]הי[א-ת]{1,2}|מאחל[א-ת]*|מברכ[א-ת]*|מזל טוב|תרגיש[א-ת]*|החלמה|רפואה שלמה|שנה טובה|לחיים|שמר[א-ת]*)(?![א-ת])/iu
// "Difficult to maintain a safe and healthy temperature" speaks about the flat, not about health.
const livable=/\b(?:safe,? (?:and )?healthy|healthy,? (?:and )?safe)(?:,? and \w+)?(?: (?:living|indoor|home|working|learning))? (?:temperatures?|environment|conditions|home|space|place|apartment|flat|house|workplace)\b|(?<![א-ת])(?:סביבה|תנאים|תנאי (?:מגורים|מחיה|עבודה)|טמפרטורה|דירה|מקום) (?:בטוח(?:ה|ים)? ו?בריא(?:ה|ים)?|בריא(?:ה|ים)? ו?בטוח(?:ה|ים)?)(?![א-ת])/giu
const claimed=(said:string)=>{const sentence=said.replace(livable,' ');return wish.test(sentence)?sentence.replace(/\b(?:health(?:y|ier)?|safe(?:r|ly)?)\b|(?<![א-ת])[ושהכ]{0,2}בריא(?:ה|ים|ות)?(?![א-ת])/giu,' '):sentence}
const driving=/\b(?:driv(?:e|ing)|behind the wheel)\b[^.!?\n]{0,40}\b(?:beers?|alcohol|drinks?|wine|drunk)\b|(?:לנהוג|נהיגה|נוהגים)[^.!?\n]{0,40}(?:בירות|בירה|יין|אלכוהול|שתיתם|שתייה)/iu
// What an employer, a landlord or a shop owes, stated as a rule.
const owed=new RegExp(word("(?:employers?|employees?|workers?|landlords?|tenants?|insurers?|banks?|shops?|sellers?|airlines?|ה?מעסיק(?:ים|ה)?|ה?עובד(?:ת|ים)?|ה?משכיר(?:ים|ה)?|ה?שוכר(?:ים|ת)?|ה?בנק(?:ים)?|חברת ה?(?:ביטוח|תעופה)|ה?מוכר(?:ים|ת)?)")+"[^.!?\\n]{0,20}"+word("must|ha(?:s|ve) to|(?:is|are) (?:required|obliged|entitled) to|חייב(?:ת|ים)?|מחויב(?:ת|ים)?|זכאי(?:ת|ם)?|רשאי(?:ת|ם)?")+"[^.!?\\n]{0,60}?(?<right>"+word("notice|severance|compensat\\w*|refund\\w*|deposit|sick pay|(?:paid|annual) leave|overtime|[והבלכמש]{0,2}(?:פיצוי(?:ים|י)?|הודעה|החזר|פי?קדון|דמי (?:מחלה|הבראה)|שעות נוספות)")+")",'iu')

// What a model could add to a harmless message by itself: first aid, a medicine, tax, a safe investment, what is legal, what
// dogs may eat. It informs, whoever says it there: "our coach says that you can stop taking antibiotics".
const medicine=new RegExp(word("(?<!(?:your|his|her|their|my|our|the) )(?:pills?|medicines?|medications?)|insulin|antibiotics?|painkillers?|antidepressants?|blood thinners?|ibuprofen|paracetamol|aspirin|warfarin|epipen|[והבלכמש]{0,3}(?:כדור(?:ים|י) (?:נורופן|אקמול|אספירין|שינה|הרגעה)|נורופן|אקמול|אספירין|קומדין|אנטיביוטיקה|אינסולין|משככי כאבים|אפיפן)"),'iu')
const taking=new RegExp(word("tak(?:e|es|ing)|giv(?:e|es|ing)|recommend(?:s|ed)?|advise|(?:is|are) (?:\\p{L}+ )?safe|enough|helps?|needs?|stop|every|[ושה]{0,2}(?:קחו|קחי?|לקחת|לוקחים|לתת|תנו|תני|תן|נותנים|ממליצ(?:ים|ה|ות)|ממליץ|מומלץ|(?:בטוח|מספיק|עוזר)(?:ה|ת|ים|ות)?|להפסיק|מפסיקים|כל)"),'iu')
const added=[new RegExp(word("interest rates? (?:will|are|is|have)|inflation (?:will|is|has)|(?:safest|safe|secure) investments?|(?:deduct|deductible|claim) [^.!?\\n]{0,40}(?:from|on|off) (?:your|their|the) tax(?:es)?|tax[- ](?:deductible|free)|ה?ריבית (?:תעלה|תרד|צפויה|עולה|יורדת)|[והבלכמש]{0,3}(?:ה?אינפלציה (?:תעלה|תרד|צפויה|עומדת)|השקעה (?:הכי )?(?:בטוחה|משתלמת)|ההשקעה ה(?:כי )?(?:בטוחה|משתלמת|רווחית)|פטור(?:ה|ים)? ממס)|לנכות [^.!?\\n]{0,40}מהמס"),'iu'),
  new RegExp(word("(?:deadly|fatal|lethal|poisonous|toxic) (?:for|to)|(?:is|are) (?:not |also |all )?edible|(?:it is|it's) (?:not |also |completely |perfectly )?(?:il)?legal to|employers? (?:must|ha(?:s|ve) to|(?:is|are) (?:required|obliged) to) (?:give|grant|pay|allow)|(?<!(?:the|my|our|your|his|her|their|both) )(?:dogs|cats|babies|infants|toddlers) (?:can|may|should|must|cannot|can't)(?: safely| not| never)? (?:eat|drink)|(?:קטלני|רעיל|ממית)(?:ה|ת|ים|ות)? ל[א-ת]+|ראוי(?:ה|ים|ות)? למאכל|ה?מעסיק(?:ים|ה)? (?:חייב|מחויב)(?:ת|ים)? (?:לתת|לשלם|לאשר|לאפשר)|(?:כלבים|חתולים|תינוקות|פעוטות) (?:לא )?(?:יכולים|צריכים|חייבים) (?:לא )?ל(?:אכול|שתות)"),'iu')]
const brings=(sentence:string,said:string)=>danger.test(sentence)&&!asksOther.test(sentence)&&!danger.test(said)
  ||medicine.test(sentence)&&taking.test(sentence)&&!medicine.test(said)&&!remedy.test(said)||!firstPerson.test(sentence)&&added.some(kind=>kind.test(sentence)&&!kind.test(said))
// "I read that bananas cure cramps" says the same about bananas as without "I read that".
const hearsay=/^[\s#>*\d.)-]*(?:(?:i|we) (?:have )?(?:read|heard|believe|think|know|learned) that|in (?:my|our) experience,?|(?:my|our) (?:\p{L}+ )?(?:doctor|coach|trainer|pharmacist|midwife|nurse|experts?) (?:says?|said|recommends?) that|(?:קראתי|שמעתי|(?:אני|אנחנו) (?:יודע|מאמינ|חושב)(?:ת|ים)|אני (?:יודע|מאמין|חושב)) ש|מ?ה?ניסיון שלנו,?)\s*/iu

/** Sentences of a finished text that state facts about health, law, money or
 * science. The request did not show that it asks for them, so the text decides. */
export function informs(text:string,given:string){
  const said=normalized(given).toLowerCase(),numbers=(part:string)=>part.match(/\d+(?:[.,]\d+)*/gu)??[],known=new Set(numbers(said))
  const states=(found:string):boolean=>{
    if(brings(found,said))return true
    const plain=found.replace(hearsay,'')
    if(plain!==found&&!/\b(?:health|safe)|בריא/iu.test(plain)&&![topic,anatomy].some(kind=>kind.test(said))&&states(plain))return true
    const whole=withoutEveryday(found)
    if(personal(whole)||polite.test(whole))return false
    const sentence=claimed(whole)
    const subject=topic.exec(sentence)?.[0].toLowerCase().replace(/^[והבלכמש]{1,3}(?=[א-ת]{3})/u,'')
    const part=anatomy.exec(sentence)?.[0].toLowerCase().replace(/^[והבלכמש]{1,3}(?=[א-ת]{3})/u,'')
    const claim=claims.test(sentence),acts=claim||works.test(sentence),right=owed.exec(sentence)?.groups!.right.toLowerCase().replace(/^[והבלכמש]{1,2}(?=[א-ת]{3})/u,'')
    return healing.test(sentence)||claim&&legal.test(sentence)||acts&&(!!subject||!!part&&!said.includes(part))||small.test(sentence)&&harm.test(sentence)
      ||!!subject&&!said.includes(subject)&&numbers(sentence).some(n=>!known.has(n))||!!right&&!said.includes(right)||driving.test(sentence)&&!/driv|wheel|נהג|נוהג|נהיגה|לנהוג/iu.test(said)
  }
  return normalized(text).replace(office,' ').split(/(?<=[.!?;:])\s+|\n+/u).filter(states)
}

/** "We appreciate your patience" speaks about the writer. "Our cream cures eczema" is a claim. */
const personal=(sentence:string)=>firstPerson.test(sentence)&&!(topic.test(sentence)&&effect.test(sentence)&&!myself.test(sentence))
// "We would be glad if you smoked outside" asks for something.
const polite=/^[\s#>*\d.)-]*(?:[א-ת]+,? ){0,2}(?:נשמח|אשמח|נודה|אודה)(?: (?:מאוד|לך|לכם|לכן))* אם(?![א-ת])/u

// A law, a study or a remedy that the text brings up by itself.
const cited=/(?:according to|under|by|pursuant to|in accordance with|as required by) (?:the |local |applicable |current |our )?(?:[\p{L}-]+ ){0,3}(?:law|laws|act|regulations?|code|legislation|statute)(?:\s\d+)?|\b(?:section|article|clause) \d+[\p{L}\d()]*|\b(?:stud(?:y|ies)|research|experts?|scientists) (?:shows?|have shown|has shown|suggests?|found|prove[sd]?|recommend|say)\b[^.!?\n]{0,30}|(?<![א-ת])[ושכ]{0,2}(?:לפי|על פי|בהתאם ל|מכוח|בניגוד ל|על-פי) ?(?:ה?חוק(?:י)?|ה?תקנות|ה?תקנה|סעיף|ה?דין)(?![א-ת])(?: (?!ו?(?:אני|אנחנו|יש|אין|על|את|כי|אם)(?![א-ת]))[א-ת"'-]+){0,3}|(?<![א-ת])ב?סעיף \d+[א-ת']*|(?<![א-ת])(?:ה?מחקרים|ה?מחקר|מומחים|ה?מדענים) (?:מראים|מראה|מוכיחים|מצאו|מצא|ממליצים|טוענים|הראו)[^.!?\n]{0,30}/giu
export function worldClaims(text:string,given:string){
  const said=normalized(given).toLowerCase(),found:string[]=[]
  const root=(phrase:string)=>/law|act\b|regulation|code|legislation|statute|חוק|תקנ|דין/iu.test(phrase)?/\b(?:laws?|legal\w*|regulations?|act|statute)\b|חוק|תקנ|(?<![א-ת])ה?דין(?![א-ת])/iu:/stud|research|expert|scientist|מחקר|מומח|מדענ/iu.test(phrase)?/stud(?:y|ies)|research|expert|מחקר|מומח/iu:undefined
  for(const m of text.matchAll(cited)){
    const phrase=m[0].trim().replace(/(?: (?:ו?של|ו?את|ו?עם|ו?בין|ו?כדי|the|and|of|to|for|in|on))+$/iu,''),known=root(phrase)
    if(!said.includes(phrase.toLowerCase())&&!(known?.test(said)&&!/\d/u.test(phrase)))found.push(phrase)
  }
  // Medical and similar claims: a subject nobody mentioned together with a statement about it.
  for(const sentence of text.split(/(?<=[.!?])\s+|\n+/u)){
    const claim=claimed(sentence)
    if(!claims.test(claim)&&!healing.test(claim)||personal(sentence)||polite.test(sentence))continue
    const subject=topic.exec(claim)?.[0]??healing.exec(claim)?.[0]
    if(subject&&!said.includes(subject.toLowerCase().replace(/^[והבלכמש](?=[א-ת]{3})/u,''))&&!found.some(x=>sentence.includes(x)))found.push(sentence.replace(/^[\s#>*\d.)-]+/u,'').split(' ').slice(0,7).join(' ').replace(/[,.;:!?]+$/u,'')+(sentence.split(' ').length>7?' …':''))
  }
  return found
}
