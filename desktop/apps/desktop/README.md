# Desktop workspace · local repair reference

The desktop supports one editable local module, its assertion test, up to 12 read-only helpers and a separate built-in invoice example. **Choose folder** preserves relative paths and allows an additional regression test. The native picker lists eligible paths and sizes. Only the selected UTF-8 texts are read on preview. Creating a draft sends the selected copies and their relative names to the engine. The native API exposes no shell, arbitrary filesystem command or network command. See the [four-file walkthrough](../../docs/WORKBENCH.md#work-with-a-folder).

## Build and start

Follow the [Mac installation guide](../../docs/INSTALL.md). The development shell resolves the matching Workbench under `crates/workbench/target/debug/`. Project-local packaging puts the paired tools together under `Contents/MacOS`.

## Use

When a picture’s Hebrew text recognition is unverified, paste the text into chat or attach a document with selectable text. The source reader still shows the image and any available observations.

In a named project, **Find a previous fix → Compare earlier changes** lets you [select two different verified originals](../../docs/WORKBENCH.md#choose-which-earlier-changes-to-compare). The bridge binds a selection to an ordered set of live source proofs. If the visible comparison expires, [refresh the matches](../../docs/WORKBENCH.md#refresh-matches-during-a-comparison) in the dialog.

Choose **New task**, then **Choose local files** for a source file and a direct Node assertion test or **Use the invoice example**. Enter the desired behavior and press Enter. Shift + Enter adds a line. Creation saves a draft only. Select **Review permissions** to inspect the scope and input digest before starting. While the engine works, the desktop polls for status. Use the header controls to pause or cancel. A paused task requires a new approval to resume.

**Changes** displays the staged diff. **Evidence** contains the local journal and source and artifact digests. Export writes the patch separately, with its own approval. Undo asks the engine to remove only the matching export. The shell has no ability to apply a patch to the input project.

Use **Reuse files** on an inactive original file task to inspect its saved inputs. Only a focused `snapshot` request returns the source, tests and helpers together. The dialog checks the project, task, attempt, digest, mode and file roles. Ordinary polling omits these bodies. A test replacement requires selecting a same-named file and confirming a new draft. See [the conflict walkthrough](../../docs/WORKBENCH.md#compare-conflicting-tests).

**Add an example** opens a focused question on eligible no-model tasks. The field starts empty. A valid integer displays the exact new assertion and a highlighted test preview. Confirming prepares a separate draft. The old task, original checks and authorization are unchanged. See the [postage walkthrough](../../docs/WORKBENCH.md#answer-a-missing-example).

The globe switches English and Hebrew. At narrow widths the project list and inspector move into keyboard-accessible dialogs. Notes are stored by the engine. A note does not authorize any action. The UI stores the language preference and active project ID in browser storage.

## Checks

Run `python3.11 -B tools/check-release.py --build` from the repository root. See the [Workbench guide](../../docs/WORKBENCH.md) to verify a separate repair exercise in the app.
