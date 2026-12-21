# Is `a.b` one key or two?

A dot can be part of a key. It can also be shorthand for opening an object and looking inside it. Confusing those two readings can make a field appear to change type. A JSON Lines structure report keeps the keys in order so you can tell which field you are reading.

## Five minutes with a recorded report

Use the tables here without installing software or opening any documents. These are results from earlier local tests with synthetic data.

### 1. Count the records

The native reader checked all 517 bytes of one mixed source. It found five physical lines, two of them blank. That leaves **three records**. The report described 15 distinct paths. Blank lines do not count as records with missing fields.

### 2. Look at the path before the count

These three rows come from that report. Brackets show a sequence of literal keys.

| Path | How to read it | Present | Missing | Types observed |
| --- | --- | ---: | ---: | --- |
| `["a.b"]` | One key containing a dot | 2 | 1 | One string, one array |
| `["a","b"]` | Open the object at `a`, then read `b` | 2 | 1 | One boolean, one number |
| `[""]` | One key whose name is empty | 1 | 2 | One string |

The first two rows have identical counts and different types. Keep them separate. The reader checks the contents of arrays but counts the array as a single field. It does not turn its elements into new record fields.

### 3. Distinguish a missing key from a null

Consider this **illustration**, separate from the recorded rows.

```jsonl
{"flag":null}
{}
```

The first record contains `flag` with an explicit null. The second lacks the key. The two records therefore give one present, one missing and one null. The null is already included in the present count.

For every field, present plus missing must equal the record count. The six type counts must add up to the present count. The types are null, boolean, number, string, array and object.

### 4. Compare like with like

| Recorded case | Records | Blank lines | Paths |
| --- | ---: | ---: | ---: |
| Mixed source in the native HTTP test | 3 | 2 | 15 |
| Separate source in the browser test | 3 | 1 | 10 |

These two counts describe different sources. The English and mobile Hebrew exercise recovered the same receipt after a reload. A separate reviewer could not open the member’s job.

### 5. Decide when to trust the view

The first native request returned HTTP 503. The gateway allowed 4 MiB while this job required 8 MiB. After the budget was corrected, the native reports agreed with an independent Python check on all six valid cases. The final run repeated those same cases.

The first browser test tried to type into a locked restore field after receiving a damaged response. The corrected test retried the tracked job. The workspace now hides the earlier result during revalidation. The final browser run withheld malformed results on both a fresh restore and a tracked status check, then recovered the verified report.

**Check your reading.** Which path contained an array? Only `["a.b"]` among the three paths shown. How many records lacked the empty key? Two of the three. The two blank lines are excluded.

## Conditions and limits

The native gateway checks the full source digest and current access. A changed source of the same size, a damaged receipt and withdrawn access were detected. Cancelling a running job left no receipt. Sixteen invalid cases were refused, including duplicate decoded keys, malformed JSON, non-object roots, invalid UTF-8 and exceeded bounds.

| Limit | Maximum |
| --- | ---: |
| Source | 512 MiB |
| Content of one line | 64 KiB |
| Distinct paths | 256 |
| Nesting depth | 8 levels |
| One key in UTF-8 | 128 bytes |
| All serialized paths combined | 65,536 bytes |

The native job reserves one slot and 8 MiB of admission capacity. The managed worker budget remains 1 GiB. These are configured limits. Physical memory use was not measured. JSON Lines inspection ran without a managed worker or a model. Other regression checks used an approved worker.

The report retains key paths and counts, omitting scalar source values. Key names can still be sensitive. Keep the report private. Observed types describe this source only. They cannot establish business meaning or predict future records. These checks establish no speed comparison or production deployment.

[Support SOUL on GitHub](https://github.com/sponsors/yochaiak) if you wish. Sponsorship grants no document access.
