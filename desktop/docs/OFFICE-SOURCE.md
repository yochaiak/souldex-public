# Which cell did I change?

Open a saved Excel or PowerPoint revision in the preview pane. SOULDEX checks the saved file against its record before showing the extracted contents of an edited copy or an older copy without a recognized origin. A newly generated file with the corresponding marker keeps its designed preview.

* **Workbook.** Pick a worksheet by its original position. If the second sheet is hidden, the third still appears at position 3. Read the address next to each value. A star marks a saved formula result. It can be missing or out of date. Open the original in Excel to recalculate.
* **Presentation.** Select a slide by its original position. Blank or hidden slides can leave a position without readable text. Open the presentation to inspect images and layout.
* **Verification failed.** Copy and PDF export from the preview are unavailable. Locate the saved file and check that you selected the intended version before relying on it.

## Try the browser example

From `apps/desktop` with the project dependencies and Chrome available, run the following command. For another local Chromium installation, set `CHROMIUM_BIN` to its executable.

~~~sh
node --test --test-concurrency=1 tests/office-preview.test.mjs
~~~

The example supplies a simulated workbook read. In both desktop English and narrow Hebrew views, the preview should show `B2` as `-4.25` and copy that value. The old draft must stay hidden. A second read fails so you can check that the copy and export controls are unavailable. The test substitutes file access, clipboard and file actions. It does not open a real workbook or create a PDF.

## איזה תא השתנה?

פתחו את העותק השמור בתצוגה המקדימה. אחרי עריכה, או כשמקורו של עותק ישן אינו ידוע, התוכנה מאמתת את הקובץ מול פרטי הגרסה לפני הצגת התוכן שחולץ.

* **חוברת עבודה.** בחרו גיליון לפי מיקומו המקורי. גם אם הגיליון השני מוסתר, השלישי יישאר במקום השלישי. כוכבית ליד כתובת תא מציינת תוצאת נוסחה שמורה. התוצאה עלולה להיות חסרה או ישנה. לחישוב מחדש פתחו את הקובץ ב־Excel.
* **מצגת.** בחרו שקופית לפי מספרה המקורי. שקופית ריקה או מוסתרת עשויה להופיע ללא טקסט. לבדיקת התמונות והעיצוב פתחו את המצגת.
* **האימות נכשל.** העתקה וייצוא ל־PDF מהתצוגה המקדימה אינם זמינים. אתרו את הקובץ השמור ובדקו שזו הגרסה הרצויה.

בדיקת הדפדפן שלמעלה מדמה קריאת קובץ באנגלית ובעברית. התא `B2` אמור להציג את הערך `-4.25`. לאחר כישלון הקריאה הבאה, התוכן הקודם אמור להיעלם. הבדיקה אינה פותחת קובץ אמיתי ואינה יוצרת PDF.
