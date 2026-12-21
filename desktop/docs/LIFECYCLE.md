# What happens if an export stops halfway?

Imagine the workbook has reached disk, but the conversation still has no download link. Saving a file and adding it to a conversation are two separate steps. SOULDEX records a reservation before writing an exact grouped report. That record lets the app check which file belongs to the request, whether you still have access and whether it can safely finish the export.

## Try the example

Follow the [English or Hebrew export walkthrough](../examples/grouped/EXPORT.md) with its two sample files. Compare the full totals and the limited detail table with the example. If verification stops and **Continue** appears, keep both sources selected and continue in the same conversation. If the files or permissions have changed, review the selection and run the comparison again.

| Situation | What to expect |
| --- | --- |
| The app has a reservation but missed the write confirmation | It checks for the exact file first. A matching saved file can be reused. |
| Access expires before the final save | The conversation withholds the report. The app queues an unfinished file for a safety check. |
| You move on to another task | A completed report stays in place. An abandoned, unreferenced report with a matching marker and digest can be removed. |
| A file changed, gained a link or has an unexpected neighbor | Cleanup stops and keeps the files. A blocked file can still occupy disk space. |

### אם הייצוא נקטע

אם מופיעה האפשרות **המשך**, השאירו את שני קובצי המקור מסומנים והמשיכו באותה שיחה. לפני יצירת עותק נוסף, היישום בודק אם הקובץ הנכון כבר נשמר. אם ההרשאה פגה, בדקו את הגישה למקורות ובצעו את ההתאמה מחדש. כשאי אפשר לוודא שקובץ שייך לייצוא שננטש, הוא נשאר בדיסק.

## What the recorded checks show

An [earlier check](../examples/grouped/EXPORT-LIMITS.md) left an unpublished 8,494-byte workbook until the test workspace was removed. The follow-up covered **16 synthetic cases** using the source interface and an isolated native journal and Office handlers.

- Three exports passed file inspection. The Hebrew Word resume and the Excel recovery after a stopped native process kept the same file ID and SHA-256 digest. Each continuation used one recovery call, zero extra writes and zero data queries.
- Five requests stopped before a write. Two more lost permission after writing, one immediately before the final save. In both races the file and its directory were gone before test cleanup. A separate abandoned report was removed while a completed workbook and an ordinary Word file kept their digests.
- Five altered cases retained the files. They covered changed bytes with a replacement receipt, a changed marker, an extra file, a hard link and a symbolic link.

These checks apply to newly marked version 1 grouped reports. Cleanup examines at most eight queued items per call. A temporary I/O failure can leave work queued. The app does not scan older exports for removal. Revoking access cannot recall copies already saved.

The [native journal](../apps/desktop/src-tauri/src/studio/grouped_report_stage.rs) checks saved references across conversations. The earlier study left alternate references across conversations untested. A [later compatibility check](COMPATIBILITY.md) covers that specific case and recovery of a staged version 1 document with the version 2 implementation. Simultaneous revocation during in-memory rendering, power loss and a full installed app remain untested. The [scenario tests](../apps/desktop/tests/data-key-discovery.test.mjs) require a native test build for the file checks. A skipped test provides no evidence of recovery.
