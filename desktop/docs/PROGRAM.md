# Do all the payments point to real invoices?

A valid invoice number on every payment can hide a shortfall. Consider three payments of 5 cents each and three invoices of 5 cents each. The totals agree. The payment references tell a different story.

| Invoice | Payments | Paid | Expected | Paid minus expected |
| --- | ---: | ---: | ---: | ---: |
| I1 | 2 | 10 | 5 | +5 |
| I2 | 1 | 5 | 5 | 0 |
| I3 | 0 | 0 | 5 | −5 |
| Total | 3 | 15 | 15 | 0 |

All three payments refer to a known invoice. I1 received 5 cents too much and I3 received nothing. Check the direction of the link, then look at individual differences. A complete match alone cannot establish what a column means.

## Try the two-table example

Use the [source setup](INSTALL.md) with the local data reader and an isolated test profile. Save these synthetic files together in an otherwise empty directory.

**Payments.csv**

~~~csv
InvoiceRef,ReceiptId,PaidMinor,ISOChild
I1,TX1,5,USD
I1,TX2,5,USD
I2,TX3,5,USD
~~~

**Invoices.csv**

~~~csv
InvoiceId,OtherId,ExpectedMinor,ISOParent
I1,TX1,5,USD
I2,TX2,5,USD
I3,TX3,5,USD
~~~

Select the two tables, allow local access and ask this question.

> Discover foreign-key relationships between the two selected tables across all rows

Inspect the direction from `Payments.csv` → `InvoiceRef` to `Invoices.csv` → `InvoiceId`. A second pair of identifiers also happens to match. Choose the invoice link explicitly when asking the follow-up.

> Reconcile child "Payments.csv" key "InvoiceRef" amount "PaidMinor" currency field "ISOChild" with parent "Invoices.csv" key "InvoiceId" expected amount "ExpectedMinor" currency field "ISOParent" using the discovered foreign key in USD minor units across all rows

The recorded example rechecked the selected direction against the current rows before computing the amounts. Compare the result with the table above. [Inspect a larger worked example](../examples/grouped/README.md) to see how unused invoices appear.

## Read the evidence

The application profiles the two current tables separately. For each eligible direction it checks how many child rows have values in a unique parent column. Repeated child values count separately. The proof version identifies how the comparison ran.

| Version | Method |
| --- | --- |
| v1 | Direct checks for individual directions, including cases with no eligible link. |
| v2 | Pooled checks for compatible columns. Older results can still be checked. |
| v3 | One bounded program reads the current text columns after both profiles and returns counts for the candidate directions. |

The v3 path requires two complete CSV or TSV files with more than four eligible directions. Selected keys must be exact text. The combined limits are 16 KiB of source data, 2,048 rows and a sum of at most 256 distinct values across the participating fields. Currency column names can exclude a table. Equal spelling matters. Case and significant whitespace can change a match.

A file outside those limits can still qualify for an earlier method. If the program is explicitly unsupported, the application rechecks access before trying an earlier method. A changed source, revoked permission, unsafe type, exhausted resource limit or invalid proof can prevent a result. A saved link is never sufficient on its own for a new calculation.

This procedure uses conventional computation supplied with the software. It learns no program from earlier tables. Two small synthetic comparisons used three queries each with v3, including the two profiles. The historical v2 comparison used eleven. Larger tables and other data types may take a different route.

## Check the source

From the source root, use Node to check syntax without starting a worker.

~~~sh
cd apps/desktop
node --check tests/data-foreign-key-current-program.test.mjs
node --check tests/data-foreign-key-pooled.test.mjs
node --check tests/data-key-discovery.test.mjs
~~~

The current program tests cover text, refusal, altered evidence and the grouped example. An earlier mutation assertion expected one particular error. The reader instead reported a newer source version and withheld the result. The corrected test accepts either signal and still requires the changed-source explanation and absence of a proof.

Two later test revisions are separate from that recorded run. The pooled suite deliberately declines program execution where needed to exercise v2. The wider discovery suite expects v3 on an eligible case with 128 directions. The project later ran ten grouped and current checks and four checks of the earlier route successfully, including native fallback after an injected capability refusal, on a different native build. These separate checks add no timing measurements. The source package itself has no bundled worker.

Full tests require a matching native test build, local dependencies and disposable synthetic data. The wider suite also uses browser, office and data fixtures. Historical comparison drivers and their inputs are omitted. Treat skipped tests as unverified. [Report an issue](../CONTRIBUTING.md) with a synthetic example. [Support independent work](../SUPPORT.md) if this helps your team.
