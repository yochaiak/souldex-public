# Editing an Office attachment locally

Attach one XLSX, PPTX or DOCX file in a new message. A literal change in English or Hebrew can run locally without a model. SOULDEX saves a separate copy and checks it before showing the file card. The chat preview uses extracted text. Open the saved file to inspect layout, line wrapping and page breaks.

| File | English | עברית |
| --- | --- | --- |
| Excel | Set B4 to 27.5% on sheet 1 | שנה את תא B4 בגיליון 1 ל־27.5% |
| Excel by tab name | Set B2 to 22 on sheet "Budget FY 2026" | שנה את תא A2 בגיליון ״תקציב 2026״ ל־״=1+1״ |
| Excel multiple cells | Set B4 to 27.5% on sheet 1; set A5 to "Confirmed" on sheet 2 | עדכן תא B4 בגיליון 1 ל־27.5%; עדכן תא A5 בגיליון 2 ל־״אושר״ |
| PowerPoint | Replace "Draft" with "Approved" on slide 2 | החלף את ״טיוטה״ ב־״אושר״ בשקופית 2 |
| Word | Replace "Draft" with "Approved" in paragraph 3 | החלף את ״טיוטה״ ב־״אושר״ בפסקה 3 |
| Word or PowerPoint, multiple changes | Replace "Draft" with "Final"; replace "Pending" with "Approved" | החלף את ״טיוטה״ ב־״סופי״; החלף את ״ממתין״ ב־״אושר״ |

Excel edits require an existing, visible cell. Include a physical tab number or the exact quoted tab name if the same address occurs on multiple sheets. Tab numbers start at one and include hidden tabs. The title "2" selects a tab named 2. Unknown, hidden or ambiguous targets stop the change. Put identifiers and formula-like text in quotes to store them as literal text. Unquoted numbers support decimal points and percentages. Excel recalculates formulas and refreshes linked charts when you open the saved workbook. Until then cached values may be blank.

Apply up to 16 explicit cell assignments at once by separating them with semicolons or line breaks. You can also use a conjunction between cell commands. Quote each value or tab name that contains a separator. The entire update uses the original attachment bytes and publishes one verified workbook. Every target must be visible, unique and independently editable. A duplicate, unchanged, ambiguous, hidden, missing or formula cell stops the batch, as does any unsupported exact edit. Reattach the original if its bytes are no longer available.

Text replacements match the exact case and spelling in visible paragraphs. Leaving out the slide or paragraph number changes every matching occurrence. Numbering starts at one and follows the source reader. Word tables appear as one section. A match cannot cross paragraph or cell boundaries. A replacement spanning styled runs inherits the formatting of its first character. Longer text may overflow.

Apply up to 16 explicit text replacements to the same Word document or PowerPoint deck in one request, separated by semicolons or line breaks. Every change is resolved against the original visible text, including any selected slide or paragraph. Replacements with overlapping matches, missing matches or unsupported package edits stop the entire batch. One verified copy retains the original package members, layout and media supported by the editor. Reattach the original if its bytes are unavailable.

## Continuing from a saved Office file

Select a previously saved Word, Excel or PowerPoint version in its owning conversation. Ask for another literal edit using the same commands, including after reopening the application. A fresh local reader checks the saved file against its receipt and extracts its visible sections. The editor resolves every change against that file and checks the receipt again before producing a new verified copy linked to the selected version. This works offline without model inference. A changed file, a different conversation, an unsupported edit or an inaccessible selected version prevents the revision.

## When a copy has different formatting

Exact editing of an unsaved attachment requires its original bytes. They stay in a small in-memory cache for the current session. Reattach an unsaved original after a restart or if the bytes have been evicted. The chat journal holds the extracted text, and a verified Office copy saved in the conversation can be selected for further edits.

Supported copies retain original package parts such as pictures, layouts and styles. Signed or protected documents, external links, embedded workbooks, certain Word fields, unsupported formula functions and changes to a formula cell may require a new file made from visible content. SOULDEX identifies that fallback in chat. Such an export omits original layout, formulas, hidden material and embedded media. It carries no signature from the original document.

Invalid archives, macros, ambiguous targets and verification failures stop the edit. The original remains unchanged.
