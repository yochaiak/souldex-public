# Where did the 25 cents go?

**Two CSV files, three pairs of records, one mismatch.** The [invoices](baseline/01-invoices.csv) list A101, A102, A103. The [payments](baseline/02-settlements.csv) start with A103. Joining by position would compare the wrong rows.

## Read the recorded run

From the repository root, run `python3 -B tools/preview-sample.py`. Add `--transcript` for all eight original prompts and replies. This standard-library viewer checks the saved results against the supplied CSVs. It never runs the native app or calls a service.

## Repeat the conversation locally

1. In a [local build](../../docs/INSTALL.md), start a fresh conversation. Open **Analyze data** → **Choose files or folders**. Pick both files from `baseline/` in invoice then settlement order. Keep other sources disconnected.
2. Ask the first question exactly as written.

   > Discover how the two tables relate across all rows.

   Confirm that the answer pairs `InvoiceToken` with `SettlementReference`. A unique match establishes a structural relationship. Only the person supplying the tables can confirm whether these IDs actually refer to the same obligation. If SOULDEX displays the tables in reverse order, reverse both field pairs in the next question.
3. Supply the units and meaning yourself.

   > Reconcile "InvoiceCents" with "PaidMinor" using the discovered key in USD minor units; currency fields "Currency" and "CCY".

   A101 and A103 match. A102 was billed 2,000 cents and paid 1,975. The signed difference is invoices minus settlements. **+25 means the invoice total exceeds the payment total by $0.25.**
4. Disconnect the sources. Repeat in separate fresh conversations using `changed/`, `mixed/` and `ambiguous/`. Use new source selections for each run.

| Trial | Change | What to inspect |
| --- | --- | --- |
| [Corrected](changed/02-settlements.csv) | A102 paid 2,000 | A fresh calculation yields zero. |
| [Mixed](mixed/02-settlements.csv) | A102 is paid in EUR | The recorded run declines verification. No currency conversion was supplied. |
| [Ambiguous](ambiguous/01-invoices.csv) | Both files duplicate each ID | Two ID columns on each side give four possible pairs. An author must choose which pair has business meaning. |

## Check the evidence

The [receipt](receipt.jsonl) stores the dataset, exact prompt and full reply on each line. Where present, `rows` contains the native verifier's result. For key discovery, each row gives left and right column indices starting at zero, then each table's row count. For reconciliation the row contains left count, right count, matches, left total, right total, signed difference, equal pairs, unequal pairs, absolute difference summed over pairs, left excess and right excess. Amounts are integer minor units.

[The integration test](../../apps/desktop/tests/data-key-discovery.test.mjs) runs these same questions through the real chat route, native broker and local data reader. A test adapter supplies the sample file selection. It compares all eight replies, including unsuccessful attempts, byte for byte. This checks one product workflow. It does not measure learning, prove the business relationship, authorize a payment or establish accuracy on other files.

[Build and run the native test](../../docs/INSTALL.md) · [Inspect the boundaries](../../docs/API.md)
