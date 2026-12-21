# Save verified quotations in Excel

A line in a text file starts with `=HYPERLINK`. A reviewer needs to see the exact line in a spreadsheet without turning it into an active link. This private example follows four synthetic passages into an editable workbook and shows how to inspect the saved cells.

## Try it locally · נסו במחשב המקומי

1. Follow the [local setup](INSTALL.md) with the data and Office readers. Use a disposable profile and test files. Make a [numbered quotation request](QUOTES.md) for up to four references from one local search answer.
2. Immediately after the saved quotation reply, keep the original conversation, selected files, source versions, permissions and selection order. Ask for the Excel export in either language.

   > Export these verified quotations to Excel

   > ייצא את הציטוטים המאומתים לאקסל

3. Open the saved worksheet in the local viewer. Compare the previous and current reference numbers, filename, original location, exact quotation and source note against the selected files. Preserve the original workbook and edit a separate copy.

בחרו עד ארבע הפניות מאותה תשובת חיפוש. מיד אחרי שמירת תשובת הציטוטים, בקשו את הייצוא באותה שיחה ובלי לשנות את המקורות, סדר הבחירה או ההרשאות. פתחו את הגיליון השמור ובדקו את נוסח הציטוט, את מיקומו במקור ואת הערת המקור. ההערות וכותרות העמודות בעברית, והציטוטים נשארים בשפת המקור.

## Inspect the four recorded rows

The English and right-to-left Hebrew workbooks each contained one table with six text columns and four data rows. Your citation numbers and row contents will depend on your search.

| Earlier → current | Original location | Quotation cell | What to check |
| --- | --- | --- | --- |
| S4 → S1 | PowerPoint slide 4 | E4 | The first line ends in `[S77].` and the next begins with `Pending review`. The line break matters. |
| S7 → S2 | Email body line 2 | E5 | The selected HTML body includes `גוף מקור`. Authorship remains unverified. |
| S5 → S3 | Text file line 1 | E6 | The formula-like text, tab, citation-like marker and escape sequences remain characters. |
| S3 → S4 | PDF page 1 | E7 | `Raven dispatch page source approved 17 units.` comes from the PDF text layer. |

Column A keeps the earlier reference and B the current one. Columns C and D locate the source. E holds the passage and F the provenance note. See the [slides and email guide](MESSAGE-QUOTES.md) for extraction limits.

### Why E6 is a text cell

The synthetic quotation begins with a formula-like string. A tab separates its closing parenthesis from `[S99]`. The following is the recorded cell content for inspection. Avoid pasting formula-like text into a blank spreadsheet cell, where the receiving application may interpret it differently.

~~~text
=HYPERLINK("https://example.invalid","Raven dispatch")	[S99] _x0041_ _x005F_x0041_ _x000A_ **literal**
~~~

An independent inspection of the workbook's XML found **every nonempty cell typed as text**, zero formulas, zero hyperlinks, no external relationships and no charts. The saved-file reader decodes spreadsheet escapes once. For example, the stored spelling `_x005F_x0041_` displays as the literal `_x0041_`. A second decoding would incorrectly replace that text with the letter A. The independent inspection checked the stored representation. The local reader and browser checked the resulting visible cell.

These checks apply to the generated quotation workbooks. The reader rejects encoded NUL, unsafe control characters, unpaired surrogates and invalid noncharacters. When the Office reader would remove source characters, the quotation export is withheld. The ordinary editor and independent tabular dataset reader retain their existing input rules.

## What happens if the reply is lost?

A separate Hebrew example used four lines of recognized text from a scanned PDF. The workbook kept the recognition warning beside the passage.

> קטע שזוהה באמצעות OCR. יש לבדוק את עמוד המקור.

Compare recognized text with the original page. Export checks the recorded wording and cannot correct recognition errors. In this example, the workbook was written before the response was lost. An explicit continuation in a fresh native process recovered the same pending Excel v3 report with the same file digest. Recovery made no second quotation request or workbook write.

The [Word workflow](QUOTE-WORD.md) has its own compatibility checks. A previous native writer created a v2 Word report and lost its reply. The current runtime recovered the same file, stage and binding. The earlier v1 checks also passed, including retirement of an interrupted slide or email report from the old recipe. That case requires a fresh quotation.

## When the workbook was withheld

- References to another conversation's document were refused for both primary and alternate receipts.
- Altered saved text, a forged workbook cell and a changed final response were refused.
- Revoking access after the write prevented final delivery. The failed forgery and late-revocation exercises retired their pending files.
- After source withdrawal, an explicit Excel request made zero new data or document calls.

## Evidence and scope

In the mixed browser exercise the application rechecked quotations once, staged one workbook and read the verified saved file once. It made no new search or model generation. The original source files stayed unchanged. The displayed cells came from verified file bytes even when the saved preview origin had been changed.

All recorded development checks passed on their first attempt. The focused suite passed four of four cases. The full suite passed 25 of 25 cases and subcases, including repeats of the new checks. These totals overlap. Separate checks covered two native reading controls, earlier three-format Office recovery and a grouped finance workbook. Recovery preserved the file within each exercise. Different runs produced different file hashes.

This route exports an adjacent saved quotation reply. General document conversion, arbitrary spreadsheets and runs in an installed desktop or external Office application were outside the exercise. The examples used synthetic files and required no network connection. For a reproducible issue, share only disposable examples through the [support](../SUPPORT.md) or [contribution](../CONTRIBUTING.md) process.
