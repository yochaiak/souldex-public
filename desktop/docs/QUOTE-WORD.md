# Save verified quotations in Word

A handover note may need the exact sentence behind a figure. Save the quotation, its filename and the place where a colleague can check it in one editable Word document.

## From a citation to an editable document

Use the [local source setup](INSTALL.md) with the data and Office readers. Start in a separate test profile with disposable files. Follow [the numbered quotation example](QUOTES.md) to get a saved quotation reply from a local dataset.

1. Inspect the quotation against its original source. Select at most four numbered references from the same preceding dataset answer.
2. Immediately after the quotation reply, keep the same conversation, files and selection order. Ask for the export in either language.

   > Export these verified quotations to Word

   > ייצא את הציטוטים המאומתים לוורד

3. Open the saved document. Check the earlier and current reference numbers, the filename and the original page or line. Compare the quoted characters and line breaks with the source. Keep the original file intact and make edits on a separate copy.

The export rereads the selected passages with the current permissions. A literal marker like `[S99]` stays ordinary text. Quoted asterisks remain characters, even where a text editor would interpret them as formatting. When the writer cannot reproduce the passage exactly, the application can withhold the document.

A quotation confirms what a source said. Editors still need to resolve conflicting claims. If a passage came from a scan, the document labels it as recognized text. Check it against the page image before using it.

## If the write was interrupted

Return to the same saved conversation with unchanged sources. If the export is pending, enter `Continue`. The application checks whether the reserved document already exists. In a recorded interruption, the writer completed its work but its reply was lost. After restart the application recovered the same file, with the same digest and no repeat quotation request or second write.

A new export requires a fresh quotation check. An earlier committed document stays in its original conversation. Withdrawing permission can prevent a pending export from being saved. If the file or source changed, keep the original and review the discrepancy before making a fresh request. [Read about recovery and file ownership](LIFECYCLE.md).

## What the recorded run established

The local browser opened a saved conversation containing passages from synthetic HTML and PDF sources. After one fresh citation check and one write, the application reopened the saved Word document. A separate reader checked the editable paragraphs in the underlying document XML. The visible HTML passage retained its literal characters and line break. Hidden text stayed out of the document. The export used no model generation or new data search.

A separate Hebrew example preserved the recognition warning and four lines from a scanned page. The checks also covered changed sources, revoked access, altered contents, misplaced messages and attempts to reuse a document in a different conversation. A changed file was blocked and preserved. The original committed document was unaffected.

Two earlier browser cases initially failed before submission. The input appeared before the saved conversation had finished loading. A test-only correction waited for the previous request to appear. All 17 cases and subcases then passed with the same development binary. This evidence covers a local development worker and browser with synthetic data. Installed builds, presentation files and email need separate end-to-end coverage.

## Inspect the tests

From the source root, check the test file's syntax without running the application.

~~~sh
cd apps/desktop
node --check tests/dataset-citation-followup.test.mjs
~~~

For the two request-routing checks, first prepare the local development dependencies described in [installation](INSTALL.md). In the same Desktop directory run the following command.

~~~sh
node --test --test-concurrency=1 --test-name-pattern='^(exact dataset citation follow-up is scoped|explicit Word quotation intent is local)' tests/dataset-citation-followup.test.mjs
~~~

The full suite needs a matching local native test binary, prepared Office and data libraries, the local browser and the Mac Hebrew font used by the fixture. Hebrew scan checks also require the optional OCR resources in the installation guide. Skipped checks provide no acceptance evidence. No test documents or OCR weights are bundled with this guide.

Use a synthetic example when [reporting a problem](../CONTRIBUTING.md). Keep real documents, conversation history, file locations and verification records private. [Support independent work](../SUPPORT.md) to help maintain local document tools.
