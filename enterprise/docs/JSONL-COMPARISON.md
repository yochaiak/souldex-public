# What changed between two JSON Lines sources?

Compare two independently inspected sources in a private Enterprise workspace. The gateway checks both original jobs, source identities, receipt digests, current policy and the original member's permission. You can compare after restarting the gateway. Comparing reopens the two receipts without creating another analytical job or stored receipt.

The workspace distinguishes the literal key `a.b` from the nested path `a` then `b`. It shows observed types and the counts of present and missing fields on each side. Explicit `null` is a present value. Field names in a report can be sensitive. Matching paths do not establish that two organizations use the fields for the same purpose.

## Run the synthetic comparison without a managed worker

Work in a fresh extraction of this source kit. Use Python 3.11 or later, OpenSSL, and the prepared Rust toolchain and locked dependencies from [BUILD.md](../BUILD.md). Start from the folder with `Cargo.lock`.

```sh
python3.11 -IBS verify-kit.py
CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0 cargo build --locked --offline -j 1 -p souldex-enterprise
python3.11 -B -E -s crates/enterprise/tests/jsonl_schema_comparison_http.py \
  --binary target/debug/souldex-enterprise
```

The command creates a temporary private service directory, uses only loopback HTTP, gives disposable synthetic members exact source permissions, and does not require a Desktop runtime, an external identity provider, or a model. It prints a JSON evidence record from the actual gateway. Under `forward`, the baseline has three records and one blank line, and the comparison has four records and one blank line. In the returned schema, look for these paths:

| Literal key path | Baseline present / missing | Comparison present / missing |
| --- | ---: | ---: |
| `["a.b"]` | 2 / 1 | 3 / 1 |
| `["a","b"]` | 2 / 1 | 2 / 2 |
| `["old_only"]` | 2 / 1 | 0 / 4 |
| `["new_only"]` | 0 / 3 | 3 / 1 |

An unobserved path has no row in its source's individual schema. The workspace derives the displayed zero present count using that source's verified record count. You can also examine the types and the `reverse` result, which preserves the same schema receipts with their order reversed. `refusal_cases` includes out-of-scope lookups, tampered metadata and source revocation. The synthetic run checks these outcomes without customer data.

To verify that this gateway serves its matching source, keep the matching separately supplied `source-offer.zip` beside the folder you extracted, then run:

```sh
python3.11 -IBS crates/enterprise/tests/source_offer.py target/debug/souldex-enterprise \
  --expected-archive ../source-offer.zip
```

This checks the gateway's loopback `GET /source` against the matching archive bytes and each source file. The authority for the supplied archive digest is separate from the gateway serving it.

## Use the comparison in an authorized workspace

1. Inspect both source schemas under the same signed-in member and workspace. Open **Verification receipt** on each completed result and save its schema comparison code.
2. Paste the codes into the **Baseline** and **Comparison** fields, then choose **Verify and compare schemas**.
3. Check the distinct literal paths, exact coverage and types. If verification fails after access changes, obtain currently authorized sources and inspect them again.

The actual browser path and managed-worker features require their own qualification. See the [API](../evaluation/enterprise/API.md#compare-two-inspected-json-lines-sources) and [original schema example](JSONL.md).
