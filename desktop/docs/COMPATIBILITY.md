# Can I finish an export started with an older version?

A Hebrew Word report was already on disk when verification stopped. A newer build reopened the same journal. **Continue** recovered the same file ID, binding and SHA-256 digest with one recovery call, no new writes and no data queries. This was an isolated compatibility check using synthetic data and two native builds. It covered one pending report.

## What the versions mean

The version identifies how the app checks a grouped reconciliation. It travels with the saved result and with the reservation for the report. It is separate from the app version.

| Receipt | What the app checks |
| --- | --- |
| Version 1 | Preserve the original binding when upgrading the journal. Finish a pending report using the original proof. |
| Version 2 | Check totals and key coverage separately, then compute the summary and ordered detail together. Reject a version change between reservation and final save. |
| Version 2 with separate queries | Use the split calculation only on an explicit SQL capability refusal. A changed source or unsafe amount still stops the calculation. |

The [worked example](../examples/grouped/EXPORT.md) lets you compare full totals with the first 32 qualifying invoice keys. If verification is interrupted, keep the two original files selected. Choose **Continue** when offered in the original conversation. If access or content changes, check the files and run the comparison again.

### המשך ייצוא לאחר עדכון

בבדיקה עם נתוני דוגמה, מסמך Word בעברית שנשמר לפני העדכון נפתח שוב עם אותו מזהה ואותו תוכן. אם מופיעה האפשרות **המשך**, השאירו את שני המקורות מסומנים והמשיכו בשיחה המקורית. אם הקבצים או ההרשאות השתנו, בדקו אותם ובצעו את ההתאמה מחדש.

## What was measured

Three paired runs used one synthetic dataset and the same native broker. Combining the summary and detail reduced uncached queries from four to three. Median elapsed time for the reconciliation turn went from **548.082 ms to 413.173 ms**. The time covers that turn only. It excludes Office export and says nothing about CPU savings or other workloads. The improvement came from a supplied SQL change.

The later native integration checks covered an English workbook, a resumed Hebrew Word report, a Word export after an injected capability refusal, and the older pending report. When a test substituted version 1 before saving a version 2 result, the journal rejected the save and the unfinished file was removed. In another check two workbooks had identical bytes and different IDs. Only one had a valid alternate reference from another conversation. That copy survived cleanup even after the reference was removed.

The [earlier lifecycle checks](LIFECYCLE.md) explain the limits of automatic cleanup. The follow-up used a local journal and native Office handlers. It did not exercise a full installed app, power loss or simultaneous revocation during in-memory rendering.

## Check the source

After [preparing the Mac toolchain and local caches](INSTALL.md), run the schema regression from the source root. It upgrades an in-memory version 1 registry twice and checks the saved binding and receipt. It does not require an old binary or reproduce the historical Word run.

~~~sh
cargo test --offline --locked --manifest-path apps/desktop/src-tauri/Cargo.toml \
  studio::grouped_report_stage::tests::migrate_v1_registry_twice -- --exact --test-threads=1
~~~

For the [three calculation tests](../apps/desktop/tests/data-grouped-fusion.test.mjs), use the absolute path of the native test executable built from this checkout as SOULDEX_DATA_TEST_BINARY. Use a fresh local test profile and the data dependencies prepared by tools/prepare-data. Run the following from the source root.

~~~sh
(
  : "${SOULDEX_DATA_TEST_BINARY:?Set the path to the local native test executable}"
  export SOULDEX_DATA_TEST_BINARY SOULDEX_LOCAL_ONLY=1
  cd apps/desktop && node --test --test-concurrency=1 tests/data-grouped-fusion.test.mjs
)
~~~

Check for three passes and zero skips. The tests cover changed inputs, invalid receipts, split fallback and integer overflow. The [alternate reference test](../apps/desktop/src-tauri/src/studio/grouped_report_stage.rs) also requires a prepared Office runtime. It runs separately from the calculation tests.
