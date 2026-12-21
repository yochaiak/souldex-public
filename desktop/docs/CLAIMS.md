# Does one “no” cover both claims?

A writer can qualify one claim and make a second, unsupported promise in the same sentence. The desktop reviewer now checks a narrow group of English and Hebrew sentence patterns for that mistake. This check runs locally on a supplied draft. It does not call a model or retrieve new evidence.

## Try the supplied examples

The first sentence restates a claim with its own subject and verb. The second lists two objects after one verb.

| Draft | What the test checks |
| --- | --- |
| The method does not guarantee perfect accuracy and it guarantees maximal accuracy. | Keep the negative qualification. Remove the unsupported guarantee. |
| The method does not guarantee speed and perfect accuracy. | Keep both objects within the negation. |

### איך קוראים את הדוגמאות בעברית

> השיטה אינה מאפשרת חיזוי מושלם והיא מבטיחה את הדיוק המרבי.

כאן ההסתייגות בתחילת המשפט אינה מספקת ראיה להבטחה שבסופו. הבדיקה מוודאת שההסתייגות נשמרת ושההבטחה אינה מופיעה בתשובה.

> השיטה אינה מבטיחה מהירות ודיוק מרבי.

כאן השלילה חלה על שני הפריטים ברשימה. הבדיקה מוודאת ששניהם נשמרים.

## Run the regression check

Use the [Desktop setup guide](INSTALL.md) to prepare the tested Node version and locked JavaScript dependencies. From the source root, run

~~~sh
cd apps/desktop
node --test --test-name-pattern="independently asserted coordinated consequence" tests/factual-reliability.test.mjs
~~~

Expect one matching test with four supplied drafts. Other cases may be skipped by the name filter. Omit the filter to run the entire [factual review suite](../apps/desktop/tests/factual-reliability.test.mjs). The suite uses fixed draft inputs and checks specific retained and removed phrases. It cannot establish general truthfulness, language coverage, live model behavior or whether a production reply is correct.

[Review implementation](../apps/desktop/src/chat/factualReliability.ts) · [More developer examples](../CONTRIBUTING.md)

## What can one word prove?

A short answer can make a factual claim. In this exercise the reviewer receives a draft and any supplied source passages. It checks what those passages support. The length of the answer alone cannot establish that.

| Request | Draft | Supplied passage | What the regression test expects |
| --- | --- | --- | --- |
| Suggest a topic label | General discussion | None | Keep the label unchanged. |
| What is the capital of Belize? | Belmopan | None | Mark the draft as provisional and recommend independent verification. |
| What material was selected? | White quartz | Blue quartz | Treat the draft as provisional. Quote “Blue quartz” separately with its source marker. |

A provisional answer may be correct. A quotation identifies a passage. The reviewer cannot establish the truth of that passage from a text match alone.

### תשובה קצרה עם מקור

לבקשה ״הצע כותרת לשיחה״ הבדיקה משאירה את הכותרת ״דיון כללי״ כמות שהיא. לשאלה ״מהו החומר שנבחר?״ הטיוטה ״קוורץ כחול״ תואמת בדיוק לקטע המקור שסופק. הבדיקה מצפה לראות בתשובה גם את הסימון `[S1]` שמפנה לקטע הזה. אם אין מקור שתומך בתשובה עובדתית, גם מילה אחת עשויה לדרוש אימות נוסף.

### Asking for a title

“What is the short title of the regulation?” asks for an existing fact. With no supporting document the supplied draft “Common Records” remains provisional. “Suggest a title” requests a new label. The test checks the wording of those requests. It does not establish that every paraphrase will be identified.

בשאלה ״מהי הכותרת הקצרה של המסמך?״ התשובה ״זכויות עובדים״ דורשת אימות מול מסמך. לעומת זאת, כשמבקשים להציע כותרת, אפשר לתת שם חדש לשיחה.

### Try the short answers

From the Desktop source root with the same Node setup, run

~~~sh
cd apps/desktop
node --test --test-name-pattern="short labels do not receive factual disclaimers" tests/factual-reliability.test.mjs
~~~

One matching test checks both languages, including a yes-or-no reply and a requested name. It uses supplied drafts and passages. No model or external search is involved.
