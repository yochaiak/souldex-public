# Keep every cent in an editable report

**Synthetic example · [Check the sums](README.md) · [Evidence and limits](EXPORT-LIMITS.md)**

The supplied files use invoice IDs such as `INV-005`. The recorded export checks replaced five IDs to test leading zeros, punctuation, spaces and text resembling a formula. Both sets have the same amounts and counts. Expect different labels and detail order. These instructions use the original CSVs.

## Try Excel in English

1. Use a [source build](../../docs/INSTALL.md) with grouped export and the local document tools ready. The [Python example](sample.py) checks arithmetic independently. It creates no report.
2. Open a new chat. In **Analyze data**, select only `A-Expected obligations.csv` and `Z-Received payments.csv`. Keep both selected and unchanged.
3. Send each request separately. Wait for the verified reconciliation before sending the third request. Keep it as the very next turn.

> Discover foreign-key relationships between the two selected tables across all rows

> Reconcile child "Z-Received payments.csv" key "InvoiceRef" amount "PaidMinor" currency field "Currency" with parent "A-Expected obligations.csv" key "InvoiceId" expected amount "ExpectedMinor" currency field "CCY" using the discovered foreign key in USD minor units across all rows

> Export this grouped reconciliation as Excel

Open the saved `.xlsx` preview. Use **Worksheet** to move from the full summary to the detail and notes. This report uses editable text cells to preserve large integers and signs. It generates no formulas or charts. Keep the cells as text when checking the values.

For Word, repeat the first two requests in a fresh chat with the same files. Then send **Export this grouped reconciliation as Word**. The document has two editable tables.

## נסו לייצא מסמך Word בעברית

בקבצים המצורפים מופיעים מזהים כמו `INV-005`. בבדיקות הייצוא המתועדות הוחלפו חמישה מזהים כדי לבדוק שמירה על אפסים מובילים, סימני פיסוק, רווחים וטקסט שנראה כמו נוסחה. הסכומים והכמויות זהים. המזהים וסדר הפירוט עשויים להשתנות.

1. השתמשו ב[גרסה שנבנתה מהמקור](../../docs/INSTALL.md) עם תמיכה בייצוא התאמה מקובצת וכלי המסמכים המקומיים. [הבדיקה ב־Python](sample.py) מחשבת את הסכומים בנפרד ואינה יוצרת דוח.
2. פתחו שיחה חדשה. בניתוח נתונים בחרו רק את `A-Expected obligations.csv` ואת `Z-Received payments.csv`. השאירו את שניהם מסומנים וללא שינוי.
3. שלחו כל בקשה בנפרד. המתינו לתוצאת ההתאמה המאומתת ומיד אחריה שלחו את בקשת הייצוא.

> גלה מפתחות זרים בין שתי הטבלאות בכל השורות

> התאם ילד "Z-Received payments.csv" מפתח "InvoiceRef" סכום "PaidMinor" עמודת מטבע "Currency" מול אב "A-Expected obligations.csv" מפתח "InvoiceId" סכום צפוי "ExpectedMinor" עמודת מטבע "CCY" לפי המפתח הזר שנמצא ב USD ביחידות משנה בכל השורות

> ייצא את ההתאמה המקובצת לוורד

פתחו את קובץ ה־`.docx` השמור. בדקו את שתי הטבלאות הניתנות לעריכה מימין לשמאל. הראשונה מציגה סיכום מלא והשנייה מציגה פירוט מוגבל. אם היישום מציע להשלים אימות שנקטע, שלחו **המשך** באותה שיחה.

לבדיקת Excel חזרו על שתי הבקשות הראשונות בשיחה חדשה עם אותם קבצים. לאחר מכן שלחו **ייצא את ההתאמה המקובצת לאקסל**. בתצוגת הקובץ השמור עברו בין הגיליונות בעזרת **גיליון**. בדוח זה התאים מכילים טקסט מדויק, ללא נוסחאות או תרשימים שנוצרו אוטומטית.

## Check either file · בדקו את הקובץ

| Summary · סיכום | Expected · ערך לבדיקה |
| --- | ---: |
| Payments · תשלומים | 74 |
| Invoices · חשבוניות | 45 |
| Invoices without payments · חשבוניות ללא תשלומים | 8 |
| Received in USD cents · התקבל בסנט אמריקאי | 9007199254745911 |
| Expected in USD cents · צפוי בסנט אמריקאי | 9007199254747077 |
| Received minus expected · התקבל פחות הצפוי | -1166 |
| Sum of absolute differences · סכום ההפרשים המוחלטים | 1608 |

The detail includes the first **32 of 43** invoice keys with a difference or no payments, in key order. The full totals include all 45 invoices. Export reuses the verified result. If the selection or permission changes, start again with the two original files.

בפירוט מוצגות **32 מתוך 43** החשבוניות שיש בהן הפרש או שאין להן תשלומים, לפי סדר המפתחות. הסיכום כולל את כל 45 החשבוניות. הייצוא משתמש בתוצאה המאומתת. אם בחירת הקבצים או ההרשאה השתנו, התחילו מחדש עם שני קובצי הדוגמה המקוריים.
