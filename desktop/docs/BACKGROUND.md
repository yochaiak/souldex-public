# Optional file checks on macOS

Open **Memory and library** in the chat toolbar. The service starts off. Choose **Enable at login** to install the local menu bar helper. In a saved conversation with an attached data source, select one file or folder and **Schedule this source**. The 15-minute, hourly and daily intervals are minimum times between successful checks. A folder grant includes eligible files in nested folders. Network volumes and database server connections are excluded.

Each check compares the folder or file metadata with the previous successful check. A newly scheduled source starts from its version in the conversation. The service records a version digest, timing, status and whether there was a change. It keeps aggregate measurements without storing a second file list or sending text to a model. A change indicator stays visible until acknowledged. A scan cannot determine who edited a file or explain its contents. Open the conversation and ask about the data to refresh the analytical index and check the answer.

The menu bar shows overall counts and offers pause, resume, disable and open. Use the conversation's library for individual results, acknowledgement and removal. Removing a data grant or deleting its conversation removes the schedule. Disabling unloads the login service and retains inactive schedules. Re-enabling it resumes all saved schedules on this Mac.

The helper checks at most one due grant per minute. It defers work on battery, under memory pressure, while system load is high or with less than 20 GiB free. If a source goes missing, its previous digest is retained. A different drive or replacement file cannot inherit the old permission. Reattach the replacement to authorize it. A job interrupted by a process crash becomes eligible again once its 90-second lease expires. The helper retries after login using the same private journal.

The main window owns registration of the per-user LaunchAgent. A fixed, signed helper invokes only the bundled executable with a small set of status and control commands. Generated programs, documents and model responses cannot enroll a path or register the service through an analytical plan. Scheduled checks never execute saved prompts, model responses, stored SQL or Python programs.

## Comparing versions in chat

A folder can return to a previous state. For example, start with one 3-byte file, add an 11-byte file, remove it, then add a 17-byte file. The first and third observations describe the same contents. Select either of them by time to compare with the latest snapshot. Both comparisons should show one more file and 17 additional bytes. Compare with the second observation instead and the count is unchanged, with 6 additional bytes. Repeated entries have separate observation labels within the current list. Positions can change as history grows. Re-select after a refresh.


Ask **What changed in my monitored folders?** or **מה השתנה בתיקיות שבמעקב?** to open this conversation's scheduled reports without sending a question to a model. Opening a report has no effect on enrollment or login settings. Each schedule retains file counts, exact byte totals by format, excluded entry counts, version hashes and timestamps for up to 12 distinct successive observations. A repeated scan of an unchanged version does not add another row.

Choose an earlier observation for the comparison. The change column subtracts that observation from the latest successful measurement. A missing source leaves the previous measurement intact. A zero net change can conceal replacements, moves or offsetting additions and removals. This view does not identify individual filenames or establish changes in document content. The initial scan establishes the first measurement, even if the source had already changed since attachment. Removing the schedule, detaching its source or deleting the conversation also removes its measurement history.

## Checking a table for missing values

When scheduling a single CSV, TSV, Parquet, Arrow or Feather file, select **Count rows and missing values** to allow a read of the table. This option starts unchecked. Existing schedules keep checking metadata only. Remove and recreate a schedule to change its permissions. Removing a schedule deletes its history.

The first check and each changed version use the local analytics reader. The worker counts rows, present values and SQL nulls in each parsed column. The supervisor verifies that present and missing counts add up to the total for every column. It checks permission and source identity again before saving the result. The schedule stores column labels and counts in the conversation's private journal. It stores no row samples. A CSV or TSV header can contain sensitive text, especially when the parser mistakes the first data record for a header.

Ask **Show scheduled quality checks** or **הצג את בדיקות הנתונים המתוזמנות**. The report compares columns by parsed name, marks added and removed columns and shows whether the first delimited record was treated as headers. A change in header detection suppresses differences. Review the header assumption before relying on the counts. Spaces, sentinel values and empty strings count as present if the reader retains them as values.

The service yields to interactive inference and analysis. The scheduled worker uses one DuckDB thread, a 512 MiB engine limit and a 768 MiB resident memory watchdog. It receives one read-only file and no writable dataset cache, temporary spill area or network access. Each check has about 42 seconds to finish. A table may have up to 128 columns with printable labels of up to 256 UTF-8 bytes each. A timeout or failed verification preserves the last successful result and retries at the configured interval. Use foreground analysis for larger scans or custom calculations.

## Repeating a calculation from chat

Ask about a single attached CSV, TSV, Parquet, Arrow or Feather file. For example, try **Sum and average of Total where Area = "West"** using the column labels in your own table. A supported result offers a schedule in **Memory and library**. Enable the service only if you want background checks. Choose the source, select **Repeat a calculation from chat** and review every field and condition. Confirm with **Schedule this calculation**. The default remains a file version check. There is one schedule per grant.

The first check repeats the calculation against the original version and compares the answer with the conversation receipt. A file that changed before that check needs a fresh question and a new schedule. Later checks read only changed versions. They verify that the selected column types, header interpretation, filter coverage and non-null and missing counts agree. A failed check leaves the last successful measurement in place. The service keeps up to 12 measurements locally, including counts and exact aggregates. Removing the schedule, the receipt, the grant or the conversation deletes those measurements.

Ask **Show scheduled calculations** or **הצג את החישובים המתוזמנים**. Select an earlier observation to see the difference. For every average, the worker retains the exact sum and count. Repeating decimals appear as fractions. The change column shows a dash if a result is absent or the comparison lacks two decimal values.

Only complete scalar results with supported filters are eligible. Supported calculations include row counts, counts of present, missing or distinct values, sums, minima, maxima and averages. Numeric measures must use integers or fixed-point decimals. A recognized currency field requires an explicit currency equality filter for monetary calculations. A schema change, a missing header or a timeout can prevent verification. Groups, joins, custom programs, forecasts, standalone SQL and calculations across multiple files require foreground analysis. Older chat results need a fresh calculation to create the scheduling information.

## Excluding a directory

Place an empty file named `SOULDEX-EXCLUDE` or `.souldex-exclude` in a directory before selecting sources. Native dataset and project folder pickers check the selected path and its ancestors. Data scans count a marked subtree as one omitted entry and avoid listing its contents. A selection that requires more than 1,024 separate worker permissions across an exclusion boundary may require a narrower source.

Browser folder selections can check only markers present in the files supplied by the browser. Use the visible marker when a browser might hide dotfiles. A single pasted attachment, a file picked without a parent path or a copy outside the directory carries no reliable ancestry. Markers do not erase earlier messages, notes or results. Revoke existing grants and remove previously retained material separately.
