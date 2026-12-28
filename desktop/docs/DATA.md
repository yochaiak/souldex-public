# Working with local data

1. Open **Analyze data** in the chat toolbar. For a large collection, use **Choose working folder** first and select a private folder on a drive with room for indexes and temporary files.
2. Click **Choose files or folders**. Select each mounted drive separately. Folder scans skip hidden entries, symbolic links, unsupported files and nested mounts.
3. Ask “Which tables are available and how many records does each contain?” Then name the fields you want to compare. For example, “Sum Revenue minus Cost by region and save the result as Excel.”

SOULDEX can compile some questions directly or use a local model to interpret them. While sources are connected, this chat uses local analysis without web lookup. Use **Stop** to cancel or × to disconnect a source. Earlier replies and exports remain available.

A locally built bundle carries reader scripts and a separately prepared package payload. Hebrew OCR needs an optional data file. Journals and grants live under the current user’s profile. The supported interpreter stays on the host. See [installation](INSTALL.md) and [profile recovery](UPGRADE.md).

## Sources

| Source | What the reader uses |
| --- | --- |
| XLS, XLSX, XLSM, ODS | Visible worksheet cells and saved formula results. Check headers and recalculate before saving if necessary. Macros never run. |
| CSV, TSV, JSON, JSONL, NDJSON, XML | Delimited records, nested JSON fields or direct children of the XML root. CSV and TSV decimals support up to 12 places after the decimal point. |
| Parquet, Arrow, Feather | Local columnar files and Arrow IPC streams. |
| SQLite, SQLite3, DB, DuckDB | Ordinary tables. Close active writers and checkpoint outstanding journals before selection. |
| PDF, DOCX, PPTX, TXT, Markdown, HTML, EML, logs | Extracted text with page, paragraph, slide or line references. Local OCR can recover some PDFs without a readable text layer. |

Use **Connect a local database** for one table at a time with a read-only account on `127.0.0.1`. PostgreSQL defaults to port 5432 and schema `public`. MySQL defaults to 3306 and requires InnoDB and only SELECT and USAGE privileges. Credentials stay in macOS Keychain. Live queries read fresh snapshots that can differ in time across connections.

## Checking an answer

The financial metric templates in **Analyze data** let you define an additive calculation with explicit currency, period, unique record key and approved grouping fields. In the same chat, run the metric over the unchanged authorized source versions and inspect the verified result. See the [finance metric workflow](#desktop-finance-metric-workflow) for English examples. Hebrew templates are available in the application.

Try “What are the minimum, maximum and average of Amount?” or “מה הסכום, המקסימום והממוצע של Amount?” For a single table with unambiguous integer or decimal columns, the engine can compute several measures in one scan. It calculates means from the sum and non-null count. A repeating result can appear as an exact fraction. Specify filters explicitly, especially when different measures cover different populations.

For a single complete table with integer values, ask “Find the exact linear relationship between X and Y. Evaluate at 5, -2.” The portable SOUL arithmetic core learns the coefficients of an affine equation from the exact paired observations. The data broker checks the resulting equation independently on every source row before showing it, and the hypothetical evaluations are exact. Missing or noninteger values, ambiguous or inconsistent evidence, an unavailable source, or an exceeded integer precision bound can prevent a verified result. A learned equation describes the observed population; evaluations on hypothetical inputs are conditional on that equation. Ask “Evaluate the learned relationship at 8, -5” in a subsequent turn of the same conversation to reuse that verified relationship. SOULDEX rechecks access and the source version, and re-establishes the full relationship when the retained proof is unavailable. If an earlier question narrowed the source, request the relationship explicitly “across all rows” to use the full table.

To discover the form of the relationship as well as its coefficients, ask “Find the exact mathematical relationship between X and Y. Evaluate at 5, -2.” The local core chooses the lowest degree that fits among constant, linear and quadratic equations. At least four distinct integer input values are required, and the data broker verifies every row of the complete selected table, including duplicate input values, before presenting the equation. Nonmatching, insufficient or inexact observations leave the relationship unestablished. The answer identifies the selected degree and candidate family. The same follow-up and full-table scope rules apply, including use of current source grants and a fresh check when learning is disabled or a previous proof cannot be reused.

When two complete local tables have unfamiliar field names, ask “Discover how the two tables relate across all rows.” SOULDEX profiles supported exact text and numeric columns and checks the full key domains. A unique correspondence requires nonblank, unique values in each selected table, at least two rows, equal populations, compatible physical types and exact equality of the observed key domains. It checks every proposed candidate within the supported family of one to eight eligible columns per table. Incomplete and ambiguous evidence is withheld. The result names both tables and key fields and reports checked candidates and coverage. Matching observed values provides structural evidence. Confirm the intended business relationship before using it.

After discovery, you can ask “Reconcile "InvoiceCents" with "PaidMinor" using the discovered key in USD minor units; currency fields "Currency" and "CCY".” Replace the field names with those belonging to the displayed table order. The amount values must be integer minor units and the specified currency must agree across every row. SOULDEX checks both complete source totals independently, verifies every joined pair, and calculates signed and absolute differences, each side's excess, and the count of equal and different amounts. The app rechecks authorized source versions before reusing a previously verified key. If the renderer's trusted proof is unavailable or learning is disabled it re-establishes the correspondence. The supported reconciliation is one-to-one with one authored currency and exact values.

If no complete single-column key matches, the same discovery also checks two-column identifiers, such as an office code and a locally repeated sequence number. It examines up to eight eligible columns per table, screens component types, exact marginal ranges and cardinalities, checks complete tuple uniqueness, and verifies possible mappings over all rows. It publishes a key only when one complete structural correspondence is established at the smallest examined key width. Multiple possible mappings or a search requiring more than 64 complete two-column overlap checks require clarification. The user should confirm the meaning of the displayed key before using it. Three-or-more-column keys, unmatched populations, automatic currency conversion and semantic matching remain outside the exact proof.

If two systems use different integer encodings of the same identifiers, explicitly ask “Discover an exact transformed key between the two selected tables”. SOULDEX derives possible affine identifier expressions from complete extrema and sums. It uses independently measured exact squared distances to exclude impossible candidates, then measures the complete overlap for every remaining candidate. The second-moment test uses exact divisibility and preserves previously verified mappings, including stored proofs without squared moments. It publishes the formula only if one candidate matches every observed key uniquely. The supported key range is ±10¹² and the population is at least three distinct complete rows, with up to eight eligible integer-valued numeric columns per table and 64 full candidate overlap checks. Values may use different exact integer storage types. The formula applies to identifiers; confirm their business meaning and specify each monetary amount and currency field explicitly before reconciliation. In a newly selected source version, discover the relationship again. Old grants, prior receipts and partial matching cannot authorize new financial results.

A follow-up reconciliation may reuse previously verified independent source totals for the same amount field, currency field and authored currency. Ask a series of reconciliation questions using different amount fields in the same uninterrupted authorized conversation. Up to eight previously checked monetary operands are retained locally for the current scope. Two reused operands can eliminate the independent subtotal query altogether; one reused operand allows the query to read only the other table. Each new reconciliation still checks every joined key, the currency, exact integer amounts, counts and financial identities, and compares the combined result with the independent totals. Access and source versions are checked again before and after use. The proof displays any reused totals. Learning opt-out, changed history or source, and restored renderer state require fresh verification.

When learning is enabled, a successful reconciliation with explicitly named fields teaches the financial field instructions within the current live conversation. After discovering a unique key in two newly authorized tables, you may ask “Reconcile using the learned fields and the discovered key”. SOULDEX checks whether exactly one previously verified set of amount and currency field instructions applies to both current tables. If it does, every monetary value and current authorization is independently checked again and the answer identifies the recalled instructions. Changed file names, column order and key identifiers can coexist with familiar amount and currency fields. If several sets fit, none fit, learning is off or the renderer no longer has the verified live history, the application asks you to supply the four field names and currency explicitly. It does not infer the business meaning of renamed monetary fields. Old source totals, grants and key proofs never transfer to a changed source version.

To teach equivalent field names, append “; learn equivalent field names” to a fully specified reconciliation. SOULDEX compares supported columns of the same physical type and retains names whose values agree with each authored monetary or currency field on every source row. The amount fields, currency fields, current key and complete reconciliation must be independently verified. The answer shows the exact observed names. In a later newly authorized source version, first discover its current key and then ask “Reconcile using the learned equivalent fields and the discovered key”. When matching instructions agree and one earlier complete authorized recipe covers all available candidates, the application checks every co-present compatible alternative against the selected same-type representative on every current source row. Equal alternatives give the same monetary calculation and the receipt shows the freshly verified names separately from historical evidence. A differing or missing value, incompatible type, or competing uncovered recipe requires explicit field instructions. The earlier equality evidence is specific to the source where it was observed. The optional acquisition checks up to eight supported candidate columns per table and retains the names with live-conversation provenance. Both teaching and current revalidation can share the independent source-total query. Within the same live immutable source version, successful complete comparisons also supply an exact equality path between observed equivalent names. A later authorized reconciliation can use that path to avoid remeasuring equality or an independently verified source total when both the amount and currency vectors agree pointwise with a previously measured operand. The receipt identifies the original measured turns, including alternate operand names. The current key, grants, currency, every joined pair and financial identities remain independently verified. A new grant or unavailable trusted live proof requires fresh measurement.

After a calculation, ask “How did you verify that?”, “Which model did you use?” or “מה עשה SOUL כאן?”. SOULDEX reads the saved record for the same sources. You can ask several such questions in a row. A change of source or an unrelated turn ends this sequence. The response time covers the turn, including planning. The calculation view shows worker timing separately.

In a small collection with complete records, you can ask for the highest daily utilization across closed reports, then “And the lowest?” or “ומה לגבי 2031-01-02?”. SOULDEX recomputes ratios from summed quantities before rounding. Check the dates and cited reports. It can also reconcile an inventory with an explicit final requirement, a quoted price per unit and period, a whole-lot size and an availability limit. Check the supporting cells, deadline and approval terms. A draft order still needs human approval.

- Filter, group, sort and count records. Combine compatible tables or join two tables with a unique key on the right. Ask for sums of row expressions or arithmetic on totals, counts, minima, maxima and means. For a margin calculation try “What percentage of total revenue remains after subtracting total cost?” Arithmetic uses a restricted expression compiler with `+`, `-`, `*` and `/`. The worker rejects arbitrary Python, SQL and package installation.
- Statistics include means, quantiles, medians, sample variance and standard deviation, correlations, simple linear regression, Welch’s two-sample t-test and a one-step linear forecast. Regression slopes and mean differences include 95% confidence intervals. Forecasts include a 95% prediction interval. For forecasts, provide at least four observations in distinct, equally spaced periods. Check the assumptions before interpreting a result.
- Check the matching count and warnings. Queries display up to 40 results by default, 100 at most. Aggregates include all eligible matching rows. Document search counts matching passages. A local semantic model can rerank lexical matches when available. If an interpretive document search finds no passages, SOULDEX can ask the local model for revised terminology and translations, run that search under the same grant and retain both search attempts in the calculation and sources view. Explicit literal-phrase counts and publication comparisons keep their original query. Summaries select up to 48 excerpts across documents and sections, then use bounded groups to select original passages for the final interpretation. Check how many sections and documents are represented. Summary coverage can be partial even when every document was indexed.
- Expand **Calculation and sources** to inspect the operation, parameters and source versions. For file-based aggregates, **Inspect records** shows up to 20 matching rows and the first 12 fields. Select a group to narrow the records when available. The `__row` field identifies the source row for spreadsheets. Disconnecting a source removes drill-down access. Expand numbered excerpts to check supporting text. Eligible grouped results offer **Chart** and **Table** views. Reports in XLSX, DOCX, PPTX or PDF contain the displayed results, subject to export limits.

## Questions about an attached table

Attach a CSV, TSV or Excel (XLSX) table with the paperclip in the chat and ask. SOULDEX reads the whole table and calculates the answer itself. No language model takes part. For example:

- “What is the total?”, “How many invoices are there?”, “What is the average per month?”
- “How much per supplier?”, “Which supplier cost the most?”, “Which are the three largest suppliers?”
- “How much is not paid yet?”, “Which invoices are over 500?”, “How much did we pay Bezeq in March?”
- “How much money came in?”, “What was the biggest expense?” and “What is the last balance?” in a bank statement
- “Is anything wrong in this table?”
- “כמה עוד לא שולם?”, “כמה יצא לכל ספק?”, “מה הסכום הכולל במרץ?”

The answer says which rows were counted, for example *That is 8 of 73 rows, where “paid” is “no”.* When an invoice number is in the table twice, the answer names both rows and says that both are in the sum. Questions about several files or sheets get one figure for each of them, never one for all.

**Lines below the list.** The last lines of an invoice, a quote or a list of costs, such as “Subtotal”, “VAT 18%”, “Total”, “Paid”, “Balance due” or “Average”, are no rows of the list. SOULDEX calculates without them and names them in the answer, for example *“Total” is 448.40 (row 6): 380.00 for the 2 rows of the list and 68.40 for “VAT 18%”.* “What is the balance due?” gives you one of these lines, and “What is the total without VAT?” the sum without the VAT. A row that you added below the total is counted, and the answer says so.

**Letters and explanations.** When you ask for a letter, a message or an explanation about the table, a language model writes it. It gets the finished figures, and SOULDEX compares the numbers in its text with the table and with these figures. A text with another number is written once more. A sentence that is still wrong is left out, and the answer says so. The check does not understand every sentence, so read a letter before you send it. From a long table the model can read only a part, from about 100 rows on. The figures still cover all rows, and the answer says how many rows the model read.

**When there is no number.** SOULDEX calculates only when it understands the whole question. Otherwise it names the words that it did not understand, and gives a question that works. Write a name as it stands in the table. There is also no number when

- the question asks for a percentage, a difference, a median or a forecast
- one sentence asks two things with conditions of their own, such as “How much did we spend on Bezeq in May and on Ikea in June?”. Ask for one of them at a time
- the table has several amounts side by side, such as “Price” and “Shipping” or “Income” and “Expenses”, and “What is the total?” names none of them. Ask “What is the sum of Price?” or “How much did we spend?”
- the question is about spending, and the table only says what came in. With “Income”, “Rent” and “Food”, “How much did we spend?” gets “No column of this table says what was spent.” Ask “What is the sum of Rent?”
- a column holds amounts in several currencies, or amounts that cannot be read
- the sheet has hidden or empty rows between the others, because the attachment leaves them out
- a CSV file is larger than 256 KB

For the last two, open the file with **Analyze data**. It reads the whole file and uses a language model only to choose the calculation. SOULDEX compares this choice with your question. When a condition such as “not paid” is missing in it, the model is asked once more. When it is missing again, you get no number, and the answer names the words that were not understood.

“Analyze data” counts a row “Total” at the end of a table like any other row, so a sum is twice as large. Take this row out of the file first, or attach the file with the paperclip.

## Finding rows that disagree with a rule

Connect a CSV, TSV, Excel or OpenDocument table and ask “Check this table for rows that don't add up” or “What rule connects these columns?”. In Hebrew, ask “בדוק אם יש בטבלה שורות שלא מסתדרות” or “איזה כלל מחבר בין העמודות?”. No language model takes part. The answer states:

- the exact rule with your column names, such as `Total = Net + VAT`
- how many rows follow it
- the rows that disagree, with their row numbers in the file, their values and the difference
- a column that may be missing from the rule, when it holds exactly the difference in most of these rows
- what is proven about other rules
- which rows and columns were compared, and what was left out

For example, the United States Treasury publishes its total debt every day together with two parts. In 5,500 of the 5,501 rows that have all three amounts, `tot_pub_debt_out_amt = debt_held_public_amt + intragov_hold_amt`. The row for 1 February 2011 has a total of 14,109,842,878,903.50 and its parts add up to 14,109,842,878,903.53. The file does not show why a row disagrees, so SOULDEX reports the difference and does not call it an error.

Continue with “Show me those rows”, “Check Total only”, “More rules”, “Which columns are equal?” or “Check again”. When a workbook has several sheets or a folder has several tables, name the one you mean, as in “Check the sheet May for rows that don't add up”.

### What is compared

SOULDEX compares number, date and time columns. It looks for sums and differences, fixed rates such as `VAT = 0.17 × Net`, products such as `Amount = Quantity × Price`, a fixed number of days between two dates, and a column that holds the days or time between two others. A rule counts when about 7 of 8 rows or more follow it and the rows support each of its parts. A sum that unrelated numbers could fit by accident, as in a table of four rows with answers from 1 to 5, is left out. The most useful rules come first, up to three in the first answer. Pairs of equal columns are counted, and listed when you ask for them.

Columns with one value in every row, running numbers, record numbers, codes and text are left out. Expand **What was checked** under the answer to see each of them with the reason.

Values are compared exactly. A number that was saved with binary rounding, such as `30.873170000000002`, is read as `30.87317`, as Excel shows it. **What was checked** gives the number of such cells.

### What the proof means

“No other rule of this kind fits these columns as well” is proven for the rows that were checked. It covers every other choice of fixed weights and constant for the same columns, and the answer gives the largest number of rows that any of them can fit. Some long totals are compared only with other sums of neighbouring columns, and the answer says so. When neither can be shown, it says “I could not prove that this is the only rule that fits.” A proof says nothing about other columns or about what the rule was meant to be.

### Limits

- The first 250,000 rows and the first 64 number columns are checked. The answer says so when a table is larger.
- In a long or wide table, the search uses a sample of at least 2,000 rows. Each rule it finds is then checked on every row.
- Rules that hold only after rounding are not recognised yet. When a rate is rounded in a few rows, those rows are listed and the answer says that rounding can explain them. Running balances from row to row, sums down a column and numbers with a decimal comma in CSV files are not checked either.
- A list has at most 200 rows. The counts always cover every checked row.
- Hidden rows and columns of a worksheet are not read. Formulas count with their saved results.

Two programs calculate every answer. A search in the application finds the rule, and the sandboxed reader opens the file again and evaluates the rule with its own decimal arithmetic. The answer appears only if both report the same number of rows and the same rows that disagree. The chat view calculates each listed row once more before showing it, also when a saved chat is reopened. The Engine documents the [proofs, measurements and limits](https://github.com/yochaiak/soul-engine/blob/v0.4.0/docs/EXCEPTIONS.md) of the module that certifies a rule.

## Open-ended investigations

Ask for the outcome in chat. For example, “Investigate the change in revenue between January and February. Check which regions account for the difference and whether order volume or average order value changed.” SOULDEX continues while the work produces new evidence. There is no fixed operation count. Repeated work, insufficient evidence and resource limits can stop an investigation. For individually traceable calculations, give a numbered list and specify “separate queries”.

When a file operation runs out of memory, SOULDEX checks macOS pressure and waits for it to stabilize before automatically retrying the interrupted operation. It keeps completed calculations in the current investigation. The app shows the wait and lets you press **Stop**. It rechecks file permissions and versions before a retry. A revoked grant or source change prevents publication. Automatic recovery can restart an interrupted scan from the beginning.

A single answer can pause between queries after 15 minutes or when the stored calculation history approaches 900 KiB. Completed checks survive a model stall or worker memory warning during the next check. When the app offers to resume, type **continue** in the same chat, including after restarting SOULDEX. Keep the same file grants and versions. The next answer continues the Q numbers. An interrupted query may run again. Earlier results remain on their original turns. A changed source, revoked permission or live database requires a new run.

For a model-planned investigation whose calculations are already verified, stopping the final evidence review preserves those calculations, including when they span several saved segments. Continue rechecks the original grants and the exact chain of earlier receipts before resuming the review. An ordinary investigation also offers Continue if the bounded model recovery ends because of pressure, interruption or a stall. An explicitly requested Office or PDF report can still contain the verified calculations when the model cannot finish its interpretation. If stopped after the report file was written, continuation can verify the saved file without writing it again.

For a single table with exact numeric fields, try “Check seq for gaps”, “Count rows where seq exceeds 1200” or “Exact average Amount”. Supported complete requests use the local SQL compiler without model inference. Compatible numbered checks can share one scan in groups of up to 16. Integer gap checks measure distinct coverage between the observed endpoints, additional copies and nulls. They cannot establish whether records are missing outside that interval. Averages use exact sums and counts. Recurring decimals appear as fractions. Additional filters, ambiguous fields and broader requests go to the local planner.

To check a single table for repeated identifiers, ask “Check CustomerID for duplicates” or “כמה כפילויות יש בעמודה מזהה?”. Combine up to eight columns with “How many duplicate keys are there in Client and Site where Region = East?”. A follow-up like “And where Region = West?” reruns the same check for the new region. The answer separates the number of distinct repeated keys, all rows sharing those keys, and occurrences beyond the first. For one key that occurs three times those counts are 1, 3 and 2. Rows with a SQL NULL anywhere in the key are counted separately. Ask “Which ones?” to inspect identifiers and their exact occurrence counts. A preview lists up to 100 repeating keys in descending frequency order and includes the total number of repeated keys and affected rows. A narrowed filter reruns the check on the new population. Each combination is grouped on the original column values. A repeated key alone cannot establish that a row should be deleted.

For multiple fully discovered tables, ask “Count rows in each table” or “Sum Amount in each table where Region = East”. Each table is calculated independently with its own query reference. Tables without compatible fields or filters are named in the partial answer. A subsequent filter question rebinds the requested population to each table.

Direct local statistics include “Median Amount”, “Sample variance Amount”, “Pearson correlation between X and Y”, “Linear regression of Y on X”, “One-step linear forecast of Y ordered by Date” and “Welch's t-test comparing X and Y”. Basic statistics include eligible observation counts. Variance and standard deviation use the sample formula. Floating-point statistics and forecasts are labeled as estimates, with null exclusions and confidence or prediction intervals where supported. Forecasts require distinct regularly spaced observations.

For a column-by-column check, ask “Count missing values in each column” or “כמה ערכים חסרים בכל עמודה?”. For a filtered table, try “Count nulls per field where Region = North”. An explicit follow-up such as “And where Year >= 2025?” keeps the region. For groups, ask “Count missing values in each column by Region”. These questions run locally without a model or a background service.

The direct calculation requires a complete schema for one logical table with supported scalar fields. It counts SQL nulls after import. A blank string, zero, whitespace or NaN counts as present when the reader keeps it as a value. Generated row numbers are excluded. For each field the engine checks that present values plus nulls equal the matching row count. Each query covers up to 31 fields, subject to the SQL byte limit. Wide ungrouped checks use multiple queries and verify that the source and matching counts agree across them. After interruption, “continue” rechecks the earlier batches before reporting totals. A grouped check must fit in one query. A preview cannot verify every group. Use **Q** references to review the actual operation, result and input size.

Simple natural-language totals also work without a language model when all fields and the population are explicit. For a table with `Subsystem` and `Bytes` columns, ask **For each Subsystem, what is the total of Bytes?** or **How many Bytes belong to Core Subsystem records collectively?** Quote multiword category values. The direct planner binds the actual current column names, applies exact case-preserving category equality and checks the source population. Ambiguous fields, unclear row subjects and additional unsupported requirements use the ordinary planning path.

[Scheduled checks](BACKGROUND.md) can track changes to one file across versions. These are separate, optional permissions.

The local model sees the catalog, bounded intermediate results and relevant earlier calculations. It can select another comparison, correct a rejected query, or ask for missing information. Each query starts from authorized sources. The workflow stops if a source has changed.

For a numbered table on one readable PDF page, try naming the printed caption, column and row labels. Ask “In the PDF table titled [caption], compare [field] for [row A] and [row B]”. The verifier requires a unique matching page, aligned header and row positions, complete integer cells and consistent totals where present. It withholds a result when the table or labels are ambiguous.

Open a source reference in a finished receipt and choose the original-source preview. A supported PDF source opens as a bounded static page image inside SOULDEX. A plain-text line opens with its neighboring lines. Current source grants and versions are checked again. Unsupported cell and range previews retain the original cited excerpt.

Open a **Q** reference to inspect the step that produced a finding. It includes the SQL, source table sizes, any calculation program and a result preview. A source row count describes the table before the query runs. The output count describes the result after filters, grouping and any explicit SQL limit. **S** references open supporting text. You can refer to an earlier operation by number in a follow-up, including after reopening this conversation. The application stores earlier results as previews when the shared history budget fills. It preserves the calculation and source counts. Large reports include a labeled excerpt, with an operation index when space permits. Check the query when the business definition matters, especially the time window, join and denominator. Model interpretations are labeled separately. Expand the calculation panel to see the number of result sets checked, any count reconciliations and the automatic retry count. The verifier compares the submitted and returned plans, checks row widths and counts, and reconciles source table sizes across steps for unchanged files. For grouped counts it checks covered records against the matched population when the result is complete. With the necessary fields present it also checks populated and missing counts, and the upper bound on distinct values.

A model finding must be traceable to visible result cells, a source excerpt or an explicit limitation. The evidence panel records the supporting operation, row and column or passage for each accepted finding. Row numbers are one-based within the displayed query output. The verifier rejects unsupported units, mismatched group labels and figures borrowed from unrelated operations. For a direct numerical question that identifies a group and measure, such as a specific region's revenue, it checks the requested scope against the offered result tables and verified simple SQL equality filters, including scalar calculations that omit the grouping column. English and Hebrew regression questions exercise both prose findings and cell selection against uncached local DuckDB results. For model-planned explanatory investigations, the final scalar may belong to a supporting or contrasting query. The application presents reviewed findings as the answer and keeps the verified calculations available through their query receipts. If interpretation cannot be verified, individually labeled calculations remain available with their scope references. If it cannot support any finding, it can ask the model once for exact cells or an original sentence. Unverified text is withheld. In a mixed answer, the app keeps the supported findings and records how many candidates were rejected. These checks cannot prove a model chose the right business definition or that every qualitative statement is correct. If review fails, inspect the calculated values and sources. An unsuccessful review is excluded from scheduling feedback. Statistical associations alone cannot establish a cause.

For segmented or time-based calculations, use plain language such as “Find repeat customers by acquisition month” or “Compare daily volume with a seven-day moving average”. The engine validates DuckDB SELECT and WITH syntax, specific scalar and aggregate functions, window operations and equijoins with a unique right side. Complex currency or join rules may require a narrower question. Advanced queries on live servers stream selected tables to temporary local snapshots. Ordinary supported aggregations can run directly on the server.

For comparisons across two periods, ask for one row per period and segment. The comparison view pairs the rows by segment and shows before, after and the signed difference. When two factors multiply to the reported total in every row, the midpoint method attributes the change to each factor. For example, the volume contribution equals the change in volume times the average of the two unit prices. The price contribution equals the change in price times the average of the two volumes. The two contributions sum to the change in total. This is an arithmetic breakdown. It cannot establish why prices or volumes changed. The calculation uses the displayed values and retains rounding warnings. Missing pairs, duplicate pairs and ambiguous products can prevent attribution.

For a two-factor investigation on one file table, SOULDEX can finish after a baseline and a breakdown when it verifies both totals and volumes against the baseline in each period. The answer links to both queries. A match checks the arithmetic across the two results. Inspect their filters and grouping to verify the population is the one you intended.

### Custom calculations

A question can specify an algorithm in everyday language. The model can generate a small local Python function for work that remains after filtering and grouping. You can also submit a standalone SELECT over table IDs or paste one SQL block followed by one Python block as the entire message. This example assumes the first table has Region, Revenue and Cost columns.

In a large local folder you can name a table beyond the catalog preview. The preview favors explicitly requested tables and relevant tables from a verified follow-up. Direct local SQL can reference an authorized file slot outside that preview. The worker validates the statement, the file version and the actual relation. A quoted string or a SQL comment cannot grant access to a table. Live databases and model-selected queries require visible catalog entries.

```sql
SELECT Region, SUM(Revenue) AS sales, SUM(Cost) AS costs
FROM t0
GROUP BY Region
ORDER BY Region
```
```python
def analyze(rows):
    return [{"region": r["Region"], "profit": r["sales"] - r["costs"]} for r in rows]
```

The local engine chooses an execution method for each calculation. Open its **Q** reference to see the input row count, method and source query.

- **Native reductions** combine compatible sums, minima, maxima, means and counts into one DuckDB scan. The interpreter handles the final scalar calculation with rational arithmetic. It rejects unhandled nulls and flags floating-point inputs.
- **Streaming Python** handles single-pass loops, many generator expressions and explicit batch calculations. An Arrow reader passes at most 1,024 records per batch. Neither streaming nor native reductions impose a row count limit on the SQL output. Runtime, storage and memory still limit the size of a job.
- **In-memory Python** supports operations requiring simultaneous access to rows. The input must fit within 200,000 cells and an estimated 8 MiB of values. When the full result cannot fit, SOULDEX can replan using SQL or a streaming calculation. A directly supplied program fails with guidance. It never substitutes a sample for the full input.

For example, to measure a cumulative drawdown, submit the following blocks together. Use a unique ordering field when sequence matters. The initial state is an empty dictionary. Only the returned state survives each batch. The final function runs once, including for an empty input.

```sql
SELECT EventID, Amount FROM t0 WHERE Amount IS NOT NULL ORDER BY EventID
```
```python
def update(state, rows):
    balance = state.get("balance", 0)
    high = state.get("high", 0)
    drawdown = state.get("drawdown", 0)
    for r in rows:
        balance += r["Amount"]
        high = max(high, balance)
        drawdown = max(drawdown, high - balance)
    return {"balance": balance, "high": high, "drawdown": drawdown}

def finish(state):
    return {"maximum_drawdown": state.get("drawdown", 0)}
```

Streaming state is limited to 1 MiB, 8,192 values and keys, and eight levels of nesting. The interpreter limits operations, time and allocations. It returns one dictionary or up to 100 dictionaries with matching field names. Programs cannot import packages, open files, reach the network or run a shell. Use SQL for large joins, grouping, ordering and window calculations. Choose a working folder with enough space for any required sort or index before running a large investigation.

## Comparing figures reported in two documents

Ask **Do the two reports agree about North depot orders, and by how much?** For a direct answer without a language model, attach two local documents totaling up to 8 MiB, each with one unambiguous matching statement in its text layer. Other complete sentences can appear around it. SOULDEX rechecks both versions and requires complete coverage of both sources. A truncated summary cannot verify agreement. When two complete passages clearly refer to the same subject, unit, measurement and period, the app can compare the exact reported figures directly. It quotes the matching sentence from each source and can show the absolute difference. Differences between percentages are reported in percentage points. A difference does not establish which source is correct. Missing evidence, ambiguous amounts or additional conflicting passages can prevent this comparison. English, Hebrew and Arabic question forms are supported. The comparison requires matching source wording and does not convert between currencies or translate measurements.

## Reopening and storage

Reopening a conversation restores source references. While working with a complete collection the app can keep a bounded index in memory, rebuilding it from authorized sources after restart. For ordinary table analysis the app can reuse a complete schema in the current renderer after two qualifying verified calculations, independently of their memory cost. Automatic mode also retains one small complete schema for an unchanged single CSV, TSV, Parquet, Arrow or Feather source after a fresh native inspection. Reopening the same conversation can reuse that schema after checking the grant, source version and reader release again. The subsequent calculation runs and verifies normally. Revocation removes the saved schema with the grant. Live connections and incomplete schemas always require fresh discovery.

Reopen the same chat to continue. The engine checks the same ordered source grants and revisions before using earlier plans. Repeated requests with matching model, local date, question, prior analysis and schema can skip planning. Live connections always query fresh snapshots. Follow-ups can reuse the prior plan when source versions match. File versions track identity, size and timestamps. After changes, use **Refresh sources** beside the attached sources or in Source details. The scan can be stopped and retried without changing your draft or earlier receipts. If a file was replaced, disconnect it and select it again. Reconnect missing drives before retrying.

The private Studio database stores source grants and chat results. Treat working folders as sensitive. They may hold compressed records, text indexes and cached answers. The default is `datasets` under the active [Studio journal](PRIVACY.md). A chosen working folder stores data under a hidden `.souldex-data-…` directory. The default internal cache is capped at 2 GiB with a 20 GiB free-space reserve.

For larger private indexes on the Mac, open **Analyze data → Storage for large indexes** and select **Choose local folder for 4 GiB**. Only the native folder picker can activate this separate allowance. It applies across conversations and all folders enrolled in this mode. The application leaves 20 GiB free and counts temporary work against the limit. **Use default 2 GiB cache** returns to ordinary storage. Switching does not delete existing indexes. Revoking a source still invalidates its associated data. Choose an external working folder for collections that require more space.

The local disk limits apply independently of source size. A 100 GiB read-in-place source can require much more or less index space depending on content. The new storage ledger only removes folders whose original ownership and physical identity can be verified. Indexes created before 0.10.1 may remain on disk and require rebuilding. External-drive workloads above 100 GB remain unverified.

## Local setup and checks

Follow the [source installation](INSTALL.md) and run the [three-invoice walkthrough](../examples/reconcile/README.md). Large private benchmarks are excluded from this source edition.

## Searching collections

Pick a folder once and ask a question about its contents. The source list shows recognized formats and exclusions. Search uses the PDF text layer. For large collections the first search builds a local full-text index, then reuses unchanged documents. Stopping during indexing leaves previously committed documents available for the next attempt.

“How many files are attached?” shows the selected file count and size by format using the file list. “כמה מסמכים זמינים לחיפוש?” builds or checks the document index and reports how many documents were readable. The preview shows up to 80 sources. The totals cover the entire selection. For mixed folders, file counts include tables and document text searches exclude table cells. A request about all files that searches only documents is marked partial.

You can also ask “What percentage of all files are PDFs?” or “איזה אחוז מהנפח הכולל תופסים קובצי CSV?”. A dot before an extension means that exact extension. “Excel” combines XLS, XLSX and XLSM. The answer shows the numerator and denominator alongside a rounded percentage. After a question about one or more file types, try “And CSV?” or “ומה הגודל שלהם?”. SOULDEX checks the selected sources again before answering. It can restore the metric and file types after reopening the conversation when the previous answer was complete and the selection is unchanged.

File inventories use the file system metadata without reading file contents. For local selections of at least 256 files, the native broker sends a short request first. On a cache hit the worker can skip receiving the list. When it needs the full list, the broker sends batches of up to 256 entries. For a catalog preview of more than 512 documents with no tables, the worker ranks names as they arrive and keeps up to 96 entries. The broker still checks every selected file before and after a query. The batch size and preview size do not limit the number of files included in a count.

- “Find documents containing both "annual report" and "retained earnings".” The two phrases can occur on different pages.
- “Compare how many documents mention "annual report" and "cash flow".” Each document counts once per phrase. The result separates shared and exclusive hits.
- “השווה בכמה מסמכים מופיע "תקציב" לעומת "ביצוע".”
- “How many documents mention at least two of these phrases: "annual report", "cash flow", "retained earnings"?” The chart shows the number of documents matching each number of distinct phrases. The calculation panel shows how often each phrase appeared alone or with others.
- “כמה מסמכים מזכירים בדיוק שניים מהביטויים ״תקציב״, ״ביצוע״, ״תזרים״?”
- For a selection that contains only PDFs, paste two to eight counting questions in one message, one per line: “1. How many PDFs mention "annual report"?” and “2. How many PDFs mention "cash flow"?”. The reply gives an exact count for each and quotes an example when there is one. It does not need a local model. “כמה קובצי PDF מזכירים ״תזרים״?” works the same way.
- After the first count, try “What about all of them?”, “Which phrase appears in the most documents?” or “כמה מסמכים מזכירים ״תקציב״ בלי שאר הביטויים?” in the same conversation. Keep the same source versions. Tied phrases are listed together.
- “Compare the publication years of "First title" and "Second title".” Use the actual complete titles. The answer requires unique title-page headings and explicit, consistent dates. An isolated year in a reference is insufficient.
- “Which was published first, "First title" or "Second title"?” The order must follow from the available date precision. A tie requires both full dates. A difference in calendar years does not measure elapsed time.
- With the same papers selected, ask “How many days apart?” or “איזה מהם פורסם קודם?” after a comparison. This works after reopening the conversation if the source grants and versions still match. An intervening topic ends this context. Counting days requires two full, unambiguous dates.
- When only the year or month is known, ask “What is the possible range in days?” or “מה טווח הימים האפשרי?” The answer gives the smallest and largest gaps consistent with the dates shown, including leap days. Two complete dates give an exact count.

Quoted matching uses normalized Unicode tokens within extracted passages. Punctuation, case and some diacritics are ignored. A phrase split across passage boundaries can be missed. Distinct phrases can occur on different pages. Each document contributes at most one match per phrase. A single distribution accepts up to 48 distinct phrases within the 64-token search budget. Check the readable document denominator, exclusions, OCR notes and source excerpts before treating an absence as evidence.

Publication comparisons have a separate search plan. A missing long title can trigger a bounded check for a complete heading split across text chunks, a joined word or a lost ligature. An alternate PDF reader can recover tabular digits when the font encoding and indexed digits agree. This leaves literal search and phrase counts unchanged.

Inspect the linked heading and date together. **Bibliographic year only** means the journal imprint, issue masthead or article's own citation supports a year. It cannot establish the exact online date. A correction needs evidence for the notice itself. When an issue follows acceptance in a different year, look for an explicit publication date. Neither acceptance nor copyright alone establishes publication.

When a publication label gives a date such as 03/02/2024, the day and month may be ambiguous. SOULDEX can use a second statement on the first page if the article’s self-citation spells out the date, identifies the same work by full title and DOI, and matches one interpretation of the printed field. The answer cites both statements. A self-citation on its own cannot establish an exact publication date.

The reader also checks structured editorial histories on later pages. A date printed as an image is labeled separately. Two local readings at different resolutions must agree with each other and fit the printed history and year. A first-page footer also requires the title and DOI on that page. Check the linked image before relying on the date.

Some scanned journals omit the running header from the text layer. **Printed issue year (scanned header)** indicates that the reader found a year beside a printed page number and confirmed consecutive pagination on an adjacent page. The source link identifies both pages. This evidence establishes only the print year. A damaged or inline heading can be used when the PDF's two embedded title fields agree, the full heading is present on the first page within narrow typographic checks, and no numbers change. The source view preserves the original extracted spelling.

SOUL can reuse a verified comparison across consecutive follow-ups in the same session after two eligible searches on unchanged grants. This includes asking about the same two titles in the opposite order. SOULDEX swaps the per-title counts, preserves the source links and recalculates which paper came first. Each turn checks authorization before and after reuse and calculates the requested answer from the original excerpts. Reuse adds no SOUL observation. Editing the relevant conversation, reopening it or breaking the chain of verified answers requires the normal search path. Withheld comparisons cannot contribute a success to that decision.

The verifier checks the total number of documents, the union of matching documents, each phrase count and each group in the distribution. The cited passages are examples. Expand **Calculation and sources** for the number of index readers used. Small searches use one reader. Broad searches can use up to four when the native supervisor permits it. Only verified, uncached searches on unchanged sources with known resource limits can raise that budget. Cached answers still require current permissions and source versions.

An explicit request to list all matches has a stronger requirement than a count. Every requested document or passage must have supporting evidence in the answer. Results with more matches than the available excerpts are marked partial. The response holds at most 48 citations. SOUL excludes incomplete lists from successful query history, including older saved results that did not distinguish between the two requests.

For one folder of Parquet files with compatible schemas, the analytical engine validates the file footers and exposes a combined relation alongside individual files. A question such as “Sum Amount by Region where Amount > 100” can use one projected, filtered scan across all files. A selection containing skipped entries or inconsistent schemas does not qualify for automatic grouping. Inspect the file count, filters and query in the result.

See measuring local document search (historical) for the reproducible physical-storage tests.

## Resolving evidence and exploring scenarios

When several documents have the same complete heading, inspect the linked title pages and reply with “Use [S2]” or “השתמש במקור 2”. The selection applies to that comparison. SOULDEX checks the heading against the current evidence again. If the dates disagree, it shows the competing dates and their sources. A title choice cannot resolve conflicting publication dates.

After a verified comparison you can immediately ask a follow-up, including in the other language. The application rechecks permissions and file versions before and after reusing the evidence. It recalculates each answer, including which work came first. Reuse requires an uninterrupted chain of checked answers in this window and an enabled policy. Reopened chats use the ordinary checked worker path. Cached evidence supplies no new SOUL learning observations.

For an unchanged table, ask “Sum Amount”, then “Count non-null Amount”, then “Average Amount”. With an enabled learning policy, two consecutive verified exact calculations can supply the operands for the average in the same conversation. SOULDEX checks the source access and version again and computes the exact ratio locally, displaying the verified operands in **Calculation and sources**. The calculation can also resume after reopening the conversation when the original native proof receipts are still available and the source grant and revision are unchanged. An unrelated field, different population, filter, edited branch or missing proof uses the ordinary calculation.

For one table, try “What if Amount increased by 12.5%?” or “What if Price fell by 10% with Quantity unchanged?” A Hebrew example is “מה יקרה אם Amount ירד ב־10%?” The exact calculation supports integer and decimal fields. It compares the observed sum with a uniform percentage change, holding the named weight fixed for every row. The weighted calculation sums the product of the two columns. It excludes rows missing either value, reports the exclusions and checks that negative and nonnegative subtotals reconcile. The scenario assumes no other behavior changes. It cannot predict a demand response.

## Checking differences between result rows

Ask for the difference in a specific numerical measure between two named groups. If the same groups appear in different years, specify the year. A verified difference requires one changing dimension and consistent units. SOULDEX withholds the comparison when it cannot distinguish the measure or rule out a change of scale or population. For a complete result the local model can identify both rows and one column. SOULDEX looks up both values, subtracts using exact decimal arithmetic and displays both labels, the original operands and the direction of subtraction. Both cells remain in the verification record. This check requires distinct group labels and consistent units. It cannot establish a cause, compare unlike currencies or validate a percentage change. The values are as precise as the original calculation.

For a local collection of documents containing PDFs, a decoder can retain memory after a file closes. When the current worker reaches its indexing budget, SOULDEX commits finished documents to the private index, drops the worker and checks the grants, versions and working folder before resuming. The number of committed files must continue to increase. An intermediate checkpoint never counts as a complete answer. Each pass retains the original deadline and resource limits. A single exceptionally large file can still trip the memory watchdog before a checkpoint. Mixed tables and documents and live server queries do not use this handoff.

## Source sentences in multilingual questions

For an explicit question about one camelCase identifier, such as “What is rustModules?”, SOULDEX can search the separated words after an unsuccessful initial search. It can quote a single, fully covered original factual statement when the complete subject matches the identifier. If the split is ambiguous or yields no verified statement, the ordinary alternative search still runs.

When a model's proposed statement cannot be checked, the second attempt can select a complete source sentence using a passage and sentence number. SOULDEX supplies the exact original wording and citation. This allows an English measurement to answer a Hebrew question without relying on an unverified translation. The selection is restricted to short, intact measurements and status statements. OCR-only evidence, clipped text, unsafe instructions and possible conflicts can prevent selection. The check looks for shared subject words across the retained citations, including those removed from the model's input to fit its context. Related wording can cause an abstention. Different terminology or different languages can conceal a conflict. A verified quotation establishes what the source said.

## Desktop finance metric workflow

Use **Analyze data** to select a synthetic table. Ask `Metric fields t0` or `עמודות למדד` to inspect the authorized columns. For a table with the columns shown below, enter the following definition.

```text
Define metric "Actual spend"
Table: t0
Sum: Amount
Unit: currency ILS
Currency field: Currency
Period field: FiscalYear
Period grain: fiscal-year
Record key: EntryId
Group fields: Department
```

Run it with the exact period value from the selected records.

```text
Run metric "Actual spend"
Period: 2025
Group by: Department
```

The definition stays with that conversation and the authorized source versions. The calculation requires a unique record key, compatible amounts, matching units and complete result coverage. The app cannot infer fiscal periods or convert currencies in this workflow.
