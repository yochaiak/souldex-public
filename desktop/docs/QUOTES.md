# Check the words behind a citation

A PDF says 130 orders. A text file says 120. Which figure came from which source? A direct quotation gives you the words and location behind each claim. It cannot decide which author is right.

## Try a numbered request

Use disposable local files and a separate test profile. See the [installation guide](INSTALL.md) for the source build. The following steps require a running application with its local document reader.

1. Save two short text files in a new folder. Give each an April order count and make the counts different. Keep a literal marker such as `[S99]` inside one sentence.
2. Select the two files, allow local reading and ask which April order counts the files report. Inspect the numbered citations of the saved answer.
3. Immediately request the exact words using the **numbers that actually appeared**. If the relevant labels were S1 and S3, enter `Quote [S1] and [S3] exactly`. To ask about a single reference in Hebrew, try `מה בדיוק נאמר ב-[S1]?`.
4. Compare the two excerpts with the original lines. A marker inside quoted text remains literal. For a further request use the new answer’s numbering. Select at most four explicit references.
5. Revoke access to one of the original sources. The saved quotation remains in the conversation. A new request needs current permission to read the original. When an excerpt cannot be checked, repeat the source search with the intended files and use its fresh references.

This exercise illustrates a workflow. The recorded mixed-file check used a text-layer PDF, plain text, a Word paragraph and a separate Hebrew scan. Recognized text from a scan retains its OCR label. Recognition can be wrong. OCR is optional and disabled by default in this source configuration.

## What the broker checks

The renderer parses the request. The native broker checks the saved answer, conversation owner, selected sources in order, current versions and excerpt locations. It reopens the relevant passages. A successful read issues a single-use proof valid for five minutes. The journal checks the proof, the pending message, the selected references and the source versions again before committing a new or altered quote.

A missing number can be declined before any native read. Changed content, inconsistent references or withdrawn access can prevent a quote from being saved. The quoted passage itself requires no model generation. The source search leading to the original answer is a separate operation.

## Check a link between tables

Try [the grouped example](../examples/grouped/EXPORT.md) with synthetic records. Two complete tables may have several possible links. The current method can count compatible columns together while checking each direction separately. It retains two independent source checks and uses the earlier method where grouping is ineligible.

A saved link identifies what to examine next. The calculation checks the selected direction again against current rows. In one recorded example all three payments had a matching invoice. Payments totaled 31 and the expected amount was 30. The output also retained the unused invoice. A matching key alone does not establish business meaning.

## Run the focused checks

After installing local development dependencies, run these commands from the source root.

~~~sh
cd apps/desktop
node --test --test-concurrency=1 --test-name-pattern='^exact dataset citation follow-up is scoped' tests/dataset-citation-followup.test.mjs
node --check tests/data-foreign-key-pooled.test.mjs
~~~

The first command checks request routing. The second checks syntax. Neither invokes the native application. The additional end-to-end cases need a matching native test build, local workers and the documented browser environment. Treat skipped tests as unverified. Keep all test data synthetic.

See [document recovery](COMPATIBILITY.md) for interrupted exports. [Report reproducible issues](../CONTRIBUTING.md) without uploading conversations, receipts, document paths or personal data. [Voluntary support](../SUPPORT.md) helps maintain the offline tools.
