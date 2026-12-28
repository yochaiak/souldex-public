# SOULDEX release history

## Desktop and Workbench 0.77.1

- **Wrong sums, repaired.** An attached table went to the language model as text, and the model added up by itself. With 73 invoices the small model gave 5 of 6 sums per supplier wrong, the larger one all 6. This was so in every version since 0.73.0. If you asked for a sum from an attached table, check that number again.
- SOULDEX now calculates on attached CSV and Excel tables itself, without a model: sum, number of rows, average, largest and smallest, per supplier or month, and with a condition such as “not paid”, “over 500” or “in March”, in English and Hebrew. The answer says which rows were counted. [See what it answers](docs/DATA.md#questions-about-an-attached-table).
- “Is anything wrong in this table?” lists numbers that are in it twice, rows that do not add up and empty cells, and says what was not checked.
- When the model writes or explains something about an attached table, SOULDEX checks each number in it. A sentence with a wrong number is written again or left out, and the answer says so.
- “Analyze data” keeps the condition of the question. Before, “Which invoices are not paid yet, and how much is that together?” could give the sum of all invoices. When the condition is lost twice, there is no number, and the answer names the words that were not understood.
- Sums are shown with the digits of their column. Before, a sum could end in “410881.429999999999”.

## Desktop and Workbench 0.77.0

- “Save it as a PDF.” makes the file from exactly the text that is meant, without a model, in English and Hebrew. After a letter and then a message, this is the message. “Save the letter as a PDF.” still means the letter.
- “Perfect, save it as a PDF.” and “Do not change anything, just save it as a PDF.” work the same way. In 0.76.0 the small model wrote the text again. “My name is Dana Cohen, save it as a PDF.” changes the name and gives you the file.
- When the small model returns only one sentence instead of the changed letter, the letter stays as it is, and SOULDEX says so. In 0.76.0 this sentence was saved as the letter.
- “How do I save the letter as a PDF?” gets the sentence that does it, and “Is this a PDF?” no longer makes a file.
- After a correction in one sentence, the line below the letter still names what is missing.

## Desktop and Workbench 0.76.0

- Letters, messages, invitations, notices and lists come without warnings or marks inside the text, in English and Hebrew. One line below the text names what is still missing and what was added. It is not part of what you copy or export. Texts and answers about the world still say that details are not verified.
- Correct a finished text in one sentence: “It is for Noa Cohen, not Dana Levi.”, “My new phone is 0507654321.”, “Give them a 10% discount.” or “זה בשביל נועה כהן, לא דנה לוי.” SOULDEX changes it without a model and says what it changed. When it is not clear which place is meant, nothing changes and the places are shown.
- “I like it.”, a question or “Leave it as it is.” no longer changes a document.
- “Save the letter as a PDF.” makes the file from your letter at once, without a model.
- Two chat models can be downloaded in the app, Qwen3 4B and Gemma 4 12B, which writes much better Hebrew. **Local models** compares them and recommends one for your Mac and language. macOS asks before every download. A stopped download continues where it was. [See both models](docs/LOCAL-MODELS.md).
- Chat with a local model works in the installed app. In 0.75.0, Ollama, the program that runs the model, ended right after its start there, and a newer Ollama from Homebrew was refused. The guided setup now brings the matching version along. You do not need to install one, and your own is not used or changed.
- A refusal of the model, or an answer about something else, is no longer saved as the new version of a document.
- An answer that repeats the same line is stopped early and asked for once more.
- When the memory is full, SOULDEX waits up to 15 seconds before it ends an answer.
- After an update, the language of the menus and the chosen model stay as they were. Documents that lost “Undo the last edit” and “Show in Finder” in the update from 0.73.1 to 0.74.0 get them back.
- SQLite 3.54.1 fixes [RUSTSEC-2026-0459](https://rustsec.org/advisories/RUSTSEC-2026-0459). The flaw could not be reached through a file that you open.

## Desktop and Workbench 0.75.0

- Attach a CSV or Excel table and ask “Check this table for rows that don't add up” or “בדוק אם יש בטבלה שורות שלא מסתדרות”. SOULDEX finds the exact rule that connects the columns, for example `Total = Net + VAT`, and lists the rows that do not follow it, with the row number in your file and the difference. You do not have to write the rule, and no language model is used. [See what is checked](docs/DATA.md#finding-rows-that-disagree-with-a-rule).
- The answer says what is proven about other rules, which rows and columns were compared and what was left out. Continue with “Show me those rows”, “Check Total only” or “More rules”.
- **Stop** ends the check of a large table. “Check again” repeats it.
- A finished Word document or PDF can be changed in words, in English and Hebrew: “Make it shorter”, “It was 3 bicycles, not 2. Correct the total.” or “קצר את זה”. Every change is saved as a new version. With the recommended small model, most changes failed in 0.74.0.
- When a change also replaces a number that you did not mention, the reply names it: “Numbers that changed: 8,400 is now 9,000. Please check them.”
- “Undo the last edit” and “Show me the original version” now also work for documents, without a model.
- A plan, a small table or a unit conversion is answered in the chat. With the recommended small model, 0.74.0 could start a software project for it and end with “The project exceeded the local context”.
- Text typed right after the first message of a new chat stays in the message field.
- When the local model only repeats itself, SOULDEX stops it and asks once more. When a text may end too early, the reply says so.
- Two amounts in one sentence, such as “Rent is $900 and food is $300”, are shown as text and no longer as a formula.

## Desktop and Workbench 0.74.0

- Paste two to eight counting questions about selected PDFs, one per line, in English or Hebrew. One reply gives an exact count for each and quotes an example when there is one. It does not need a local model. [See the wording](docs/DATA.md).
- “How many PDFs mention …” also works without a local model when every selected file is a PDF.
- After a sum and a count over the same unchanged table, SOULDEX answers the average from those two verified results. This also works after a restart and without a local model.
- A short question or a request for a short e-mail no longer ends with “I couldn’t finish the document” when the local model proposes a document without a file format. SOULDEX answers in the chat.
- When you ask only for a document, such as a letter, SOULDEX no longer also starts a program that the local model added to the plan. That could end with “The project exceeded the local context”.
- Correct sums in a bulleted chat reply stay correct. Earlier versions read the dash in `- 5 + 3 = 8` as a minus sign and showed `-2` as the computed result.
- When a line of a chat reply is an equation with a space between digits, such as `2 3 + 1 = 25`, SOULDEX says that it cannot verify it and asks for a clear version. It no longer joins the digits and shows a computed result. Equations inside a sentence are not checked.
- More unsupported claims that something does not exist are replaced by a statement that there is no evidence for them here, including “there isn’t any record” and the Hebrew form “אין אף”. When an attached document itself says so, the reply reports it and shows the passage.
- Text and attachments you add while a saved conversation opens at launch stay in the composer. If that conversation already has a draft, both are shown. Send becomes available when the conversation is open.
- If saving a reviewed patch is interrupted, choose **Resume export** or **Dismiss pending export** after reopening the project. Resuming checks the saved approval and does not write a second file.
- Searching chat history and asking about documents again are faster. On one busy Mac, typing a whole search over 40 synthetic conversations took 9 ms of search work instead of 86 ms. Repeated questions over 12 PDFs took a median of 67 ms instead of 87 ms.

## Desktop and Workbench 0.73.1

- Desktop now flags unverified Hebrew text recognition and explains how to supply the text offline. The bilingual guidance appears in the composer and source reader.
- Standalone one-word requests go directly to chat in English and Hebrew. Exact echoes of a supplied word stay in the requested form. Factual answers still use the existing review.

## Desktop source preview 1 · 21 December 2026

Desktop and Workbench 0.73.0 are a matched pair. Source preview numbers identify packaging and documentation changes. They never change runtime compatibility. Check the [version manifest](releases/compatibility.json) and [Engine pin](releases/engine.lock) for a specific build.

- Desktop can calculate a difference between two compatible quantities and cite the paragraphs in a Word document. [Try 37 seconds and 2 minutes](docs/WORD.md).
- The root workspace now contains only the local engine crate. All three Cargo lockfiles and the dependency ledger cover the Desktop source build.
- The source includes a [distribution matrix](docs/DISTRIBUTION.md), [license guide](RIGHTS.md) and explicit first-run routes. No installed database is automatically imported.

## Earlier behavior · Desktop 0.72.0

Literal retrieval can return current document fields without invoking a model. The [worked example](README.md#try-a-literal-document-lookup--0720) explains the scope of the timing.

Before moving working data, follow [migration and rollback](docs/UPGRADE.md). Retain the old binary, configuration and its matching backup until you have checked recovery.

## Desktop 0.73.0 local packaging preview

- Select packaged journals beneath the active home and keep loose development journals in the checkout. See [upgrade limits](docs/UPGRADE.md).
- Look up packaged resources beside the running executable. Optional tools still need verified local assets.
- Include an optional, read-only support address. No payment is required.

## Dependency preparation in this source preview

The data and Office setup commands check private runtime paths and staged package trees before importing dependencies. [Run the path checks](docs/INSTALL.md#check-the-working-directory) without installing packages. The native app version and data format are unchanged.

## Reviewing claims joined in a sentence

In English and Hebrew, the local reviewer can now check a separate assertion after a negative qualification. A negative statement about several objects can still keep its original scope. [Run the example](docs/CLAIMS.md). This change adds no model call.

## Reviewing short factual answers

A one-word reply can identify a place. The local reviewer can now flag a short factual draft for verification, preserve a matching source citation or leave a requested label alone. [Try the English and Hebrew checks](docs/CLAIMS.md).

## Office source previews

Use stored file content and original coordinates when inspecting imported spreadsheets or presentations. [See the limits on formulas and rendering](docs/OFFICE-SOURCE.md).

## Complete single-column references

Check both directions between two selected local tables. Child references may repeat. Inspect every confirmed match before assigning a business meaning. [Open the two sample CSVs](examples/foreign-key/README.md).

## Compare grouped payments with invoice amounts

After a verified reference match, explicitly choose the keys, amounts and currency. Compare all selected records in integer minor units. Inspect the [example](examples/grouped/README.md) and its [scope](examples/grouped/boundaries.md) before using the result.

## Preserve the exact result when writing a report

Export the current verified comparison to an editable workbook or document. Check currency, exact amounts, full counts and detail limits. Review the [worked example](examples/grouped/EXPORT.md) and [known limits](examples/grouped/EXPORT-LIMITS.md).

## Keep missing evidence in scope

Qualify unsupported assertions of absence in English and Hebrew. See the [two authored cases](docs/ABSENCE.md) and the limits of this local wording check.

## Handle interrupted report exports

Track newly marked report exports during an interrupted write. See [Recovery limits](docs/LIFECYCLE.md) before relying on cleanup. Keep older reports and unrelated files separate.

## Reopen earlier reports

Keep the original proof version when resuming an unfinished report. Reuse a matching file and protect references in other conversations. See [document compatibility](docs/COMPATIBILITY.md).

## Revisit a source

Use an explicit citation to recheck the original wording. Confirm that a possible link between tables still holds before using it in a grouped calculation. See [quotation and table checks](docs/QUOTES.md).

## Compare current text keys

Check eligible directions in two small text tables from current rows after profiling each source. Existing checks remain available for other inputs. See [current text comparisons](docs/PROGRAM.md).

## Save verified quotations in Word

Recheck selected passages and export editable text with its source locations. Resume an interrupted write in the same conversation. See [Word export](docs/QUOTE-WORD.md).

## Check quotations from slides and email

Keep slide positions, line breaks and email provenance with exact quotations. See [Slides and email](docs/MESSAGE-QUOTES.md).

## Save verified quotations in Excel

Export up to four quotations from the preceding verified reply as text cells. Keep the original source positions and source notes with the wording. See [Excel quotations](docs/QUOTE-EXCEL.md).

## Check a rational rule

Use an authorized table of integer pairs to check a proposed rule. A zero denominator leaves the requested value undefined. See [Projective laws](docs/PROJECTIVE.md) for the example and limits.

## Follow a rule through a conversation

[Follow four recorded requests](docs/COMPOSER.md) in English and Hebrew. Compare a reused proof with a fresh check after reopening. See what happens when access changes.

## Try a fraction as input

[Check exact rational requests](docs/RATIONAL.md) using rules fitted to integer observations. See how a fractional input can give a value or reach a zero denominator.

## Compose two exact source relationships

See [the cross-source guide](docs/CROSS-SOURCE-LAWS.md).
