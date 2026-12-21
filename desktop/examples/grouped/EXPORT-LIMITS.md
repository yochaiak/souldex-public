# What survives an editable export?

Immediately after a verified grouped reconciliation, keep the same complete local sources selected. Ask **Export this grouped reconciliation as Excel** or **Export this grouped reconciliation as Word**. Each request needs the preceding verified result in the current conversation. A new calculation requires a new source check.

The report includes all totals and coverage counts. The second table shows at most 32 mismatched or unused keys in key order. It gives the complete count so readers can see what was omitted. Treat these rows as examples when more than 32 keys qualify. Recalculating totals from the excerpt would lose information.

## What was checked

Two synthetic exports used 74 payments and 45 invoices, eight without payments. The signed difference was −1,166 USD cents. The absolute differences summed to 1,608 cents. Both files included the first 32 of 43 qualifying keys. Neither export repeated the analysis or called a model.

- The English XLSX uses editable text cells. The original keys included `0005`, `1.0`, `=1+2`, punctuation and surrounding spaces. The file preserved those strings and integers above 2⁵³. It contained no formulas or charts. The saved cells supplied the preview even after the saved preview marker was altered. Treat any subsequent conversion to numbers or formulas as a separate edit.
- The Hebrew DOCX contained two editable right-to-left tables. A simulated verification interruption followed a successful native write. After reopening the conversation, **המשך** verified the same saved file without writing another copy.

Reordering saved fields preserved the proof. Changed fields or values failed verification. A malformed saved proof produced a warning in the view and in copied answer text. The tests checked the text prepared for copying. They did not inspect a system clipboard.

## When access changes

Five cases stopped before writing a file. They covered no prior result, detached or changed sources, revoked access and a corrupted proof. In a sixth case access was revoked **after** the private write. The application withheld the document and result from the answer. A private file had already been created. Test cleanup removed the isolated workspace. This earlier run left cleanup unverified. The [follow-up](../../docs/LIFECYCLE.md) checks cleanup for newly marked reports with an isolated native journal. Older files stay outside that process.

The checks used synthetic files, native document operations, independent Office XML readback and a browser view with a test bridge. They do not establish installed-app behavior, compatibility after editing in Microsoft Office, or equivalent coverage for every combination of language, file type and interruption.
