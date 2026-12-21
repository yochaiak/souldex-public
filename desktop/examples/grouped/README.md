# Why do 42 discrepancies produce 43 entries?

**Five minutes · synthetic invoices · USD cents**  
**חמש דקות · חשבוניות לדוגמה · סכומים בסנט אמריקאי**

## Check the sums offline · בדיקה מקומית

Open this folder in a terminal with Python 3.11. The [independent calculation](sample.py) reads only the two original CSV files beside it. It uses integer arithmetic throughout. Keep the original files unchanged. A spreadsheet may round these large numbers.

פתחו מסוף בתיקייה הזאת עם Python 3.11. התוכנית קוראת רק את שני קובצי הדוגמה המקוריים ומחשבת בסנטים שלמים, ללא המרת מטבע. שמרו על הקבצים המקוריים. גיליון אלקטרוני עלול לעגל את המספרים הגדולים.

~~~sh
python3.11 -IBS sample.py
~~~

The first invoice, `INV-000`, shows why the order matters. Add the two payments first. Subtract the expected amount once.

בחשבונית הראשונה מחברים תחילה את שני התשלומים. רק אז מחסרים את הסכום הצפוי פעם אחת.

~~~text
9007199254740991 + (-7) = 9007199254740984
9007199254740984 - 9007199254740993 = -9
~~~

| All rows · כל השורות | USD cents · סנט |
| --- | ---: |
| Received · התקבל | 9007199254745911 |
| Expected · צפוי | 9007199254747077 |
| Received minus expected · התקבל פחות הצפוי | -1166 |
| Sum of absolute differences · סכום ההפרשים המוחלטים | 1608 |

All 74 payments match exactly one of 45 invoices. Eight invoices have no payment rows. Their received amount is zero. **42** amounts differ. One more invoice, `INV-005`, has no payments and zero expected. That makes **43** invoices to inspect. You see the first **32** in key order. All 45 enter the totals.

כל אחד מ־74 התשלומים שייך לחשבונית אחת מתוך 45. לשמונה חשבוניות אין שורות תשלום, ולכן הסכום שהתקבל עבורן הוא אפס. ב־42 חשבוניות יש הפרש. בחשבונית `INV-005` אין תשלום וגם הסכום הצפוי הוא אפס. זו החשבונית ה־43 שדורשת בדיקה. הפירוט מציג את 32 הראשונות לפי סדר המפתחות. הסיכום כולל את כל ה־45.

## Try the source build · בדיקה ביישום

The Python calculation runs independently of SOULDEX. To try the application with a compatible source build, start a new chat. In **Analyze data**, select only `A-Expected obligations.csv` and `Z-Received payments.csv`. Send the next two requests in order, one at a time. Keep the same files selected.

> Discover foreign-key relationships between the two selected tables across all rows

> Reconcile child "Z-Received payments.csv" key "InvoiceRef" amount "PaidMinor" currency field "Currency" with parent "A-Expected obligations.csv" key "InvoiceId" expected amount "ExpectedMinor" currency field "CCY" using the discovered foreign key in USD minor units across all rows

החישוב ב־Python פועל בנפרד מ־SOULDEX. בגרסה תואמת שנבנתה מהמקור פתחו שיחה חדשה, בחרו בניתוח נתונים וסמנו רק את שני קובצי הדוגמה שצוינו למעלה. שלחו כל בקשה בנפרד לפי הסדר, בלי לשנות את בחירת הקבצים.

> גלה מפתחות זרים בין שתי הטבלאות בכל השורות

> התאם ילד "Z-Received payments.csv" מפתח "InvoiceRef" סכום "PaidMinor" עמודת מטבע "Currency" מול אב "A-Expected obligations.csv" מפתח "InvoiceId" סכום צפוי "ExpectedMinor" עמודת מטבע "CCY" לפי המפתח הזר שנמצא ב USD ביחידות משנה בכל השורות

The first request checks which references match. Two invoice columns contain the same IDs. You choose `InvoiceRef` → `InvoiceId`, the amounts and the currency in the second request. The program verifies the selected relationship and groups the payments. A key match alone cannot establish business meaning. Tests withheld the result for a wrong direction or mixed currencies.

The recorded English check used these 45 invoices. The recorded Hebrew check used a smaller set of eight invoices. Both used the native test broker and source renderer. This example makes no claim about an installed release.

הבקשה הראשונה בודקת אילו הפניות מתאימות. בשתי עמודות בחשבוניות מופיעים אותם מזהים. בבקשה השנייה אתם בוחרים במפורש את הקשר מ־`InvoiceRef` אל `InvoiceId`, את עמודות הסכומים ואת המטבע. היישום מאמת את הקשר ומקבץ את התשלומים. התאמת המפתחות לבדה אינה קובעת משמעות עסקית. בבדיקות עם כיוון שגוי או מטבעות מעורבים לא נמסרה תוצאה.

בבדיקה המתועדת באנגלית שימשו 45 החשבוניות המצורפות. בבדיקה בעברית שימשו שמונה חשבוניות. הבדיקות הפעילו את רכיב הנתונים המקומי ואת ממשק התצוגה מקוד המקור. גרסה מותקנת לא נבדקה כאן.
