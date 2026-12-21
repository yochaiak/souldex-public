# Recover both files after a lost response

A reviewer approves a comparison. The gateway releases the files, but the browser misses the reply. Should the requester issue another release?

**Recover the original pair.** In a recorded browser exercise, the requester rebuilt the comparison, attached the same approval and recovered both files byte for byte. The gateway recorded one use of the approval.

## Five-minute walkthrough

Follow the two recorded exercises below. Both used synthetic documents. No installation, account or download is required to read the results.

1. **Check the searches.** Start with two completed searches for different literal strings. Match the same source identities, versions, formats and text coverage in the same order. Keep both original search receipts in order. Each receipt records what its search returned.
2. **Read one source row.** In the HTTP exercise below, the first search found two occurrences in Markdown and returned zero passages from that source. The quotation count alone would miss both matches.
3. **Review both files together.** The editable CSV contains counts per source for both searches. The JSON preserves the original evidence for each. An independent reviewer checks the pair. Viewing a comparison or approving a single report cannot authorize this export.
4. **Follow the lost reply.** In the browser exercise, the release had already succeeded. Recovery returned the exact approved files. Rebuilding the same ordered comparison and attaching the same approval recovered the identical pair again.
5. **Check the boundary.** After access to a selected source was withdrawn, the browser could no longer check approval status or recover the files.

You have followed the example if you can explain why two matches can yield no quotation, and why recovering the files did not use the approval twice.

## Read the recorded counts

These figures come from the native HTTP exercise. Each row counts one search in one source.

| Search | Source | Matching lines | Occurrences | Passages returned |
| --- | --- | ---: | ---: | ---: |
| First | Text | 2 | 3 | 2 |
| First | PDF | 2 | 3 | 1 |
| First | Markdown | 2 | 2 | 0 |
| **First** | **Total** | **6** | **8** | **3** |
| Second | Text | 1 | 1 | 1 |
| Second | PDF | 1 | 1 | 1 |
| Second | Markdown | 1 | 1 | 1 |
| **Second** | **Total** | **3** | **3** | **3** |

The PDF had three pages. One yielded no text. Its visible contents remain unknown. The exercise used no OCR or model, started no new search job and made no judgment about contradictions.

## Check recovery within each exercise

The two exercises used different synthetic inputs. Compare recovered bytes with the originals from the **same** exercise. File size alone cannot establish an exact match.

| Recorded exercise | CSV bytes | JSON bytes | What was recovered |
| --- | ---: | ---: | --- |
| Native HTTP | 926 | 16,199 | The original files after a gateway restart. A duplicate release was refused. |
| Browser | 924 | 16,467 | Both approved files after the lost response and again after rebuilding the pair. |

The files were named `document-search-comparison.csv` and `document-search-comparison-evidence.json`. This guide contains no exported documents.

## When to stop

The gateway checks both original jobs, the current sources and the two receipts together. Self-approval, changed receipt order, a cancelled second job, altered evidence and a change to a selected PDF without a displayed quotation all blocked release in the recorded checks. The artifact limit is 512 KiB. Keep the files and approval references private. These local checks do not establish production deployment or external delivery.

You can [support SOUL on GitHub](https://github.com/sponsors/yochaiak). Sponsorship is optional and grants no access to documents or approvals.
