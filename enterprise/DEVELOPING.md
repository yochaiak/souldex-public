# Trace one result before building the gateway

Start at the repository root with Python 3.11. This first check reads the original files locally. It creates no service, runtime, report or account.

~~~sh
python3.11 -IBS tools/review_source.py
~~~

The check compares the source files with the fixed inventory, verifies that every gateway path is included and reads the [eight fictional allocations](evaluation/enterprise/allocations.csv). It prints both counts. Files that are only in the inventory include the pilot, review forms and source edition guides. Repository-only additions are outside both inventories.

| Lines including the header as line 1 | Decision | Result |
| --- | --- | ---: |
| 2–4 | Add the three 2024 ILS entries including the reversal | 16,000.00 ILS |
| 5–7 | Add the three 2025 ILS entries including the reversal | 18,000.00 ILS |
| 8 | Exclude the USD entry. There is no exchange rate | |
| 9 | Exclude the 2026 entry | |

The change is **+2,000.00 ILS**. This is independent arithmetic on the supplied fixture. It cannot establish permission, approval, audit integrity or recovery. To check those behaviors, continue with the [operator exercise](evaluation/enterprise/README.md).

## Choose a path

- **Gateway only.** Prepare the compiler and offline dependencies described in [BUILD.md](BUILD.md). The [basic pilot](README.md#run-locally) checks permissions and recovery with invented identities. It does no financial calculation.
- **Managed calculation.** Read the [deployment guide](crates/enterprise/DEPLOYMENT.md) first. The app-backed exercise needs a separately approved sealed runtime. The standalone mode requires a separately provisioned worker and independent approval of its manifest and host. Generating an inventory cannot authorize the files that produced it.
- **Source review.** Inspect the [manifest](releases/enterprise-files.txt), [generator](tools/source_offer.py) and [build integration](crates/enterprise/build.rs). The gateway embeds its source at build time. The [source test](crates/enterprise/tests/source_offer.py) exercises the live endpoint after a build.

Use the build commands above for development. The separate [macOS packaging helper](tools/package-enterprise) installs a local executable and applies an ad hoc signature. It changes local installation state and supplies no publisher identity. The fixture check needs neither installation nor signing.

For an existing ZIP saved from the gateway’s anonymous `GET /source` endpoint, give the checker a local file. It reads the complete member list and compares each file without extraction.

~~~sh
python3.11 -IBS tools/review_source.py --offer source.zip
~~~

A match covers paths and contents. Compression can change the archive digest. Obtain the expected digest independently before trusting an archive or running its code. A repository snapshot includes extra files and different packaging. Utilities pinned to the original source ZIP require that exact ZIP.

## What belongs in a change?

1. Reproduce the current behavior from an unchanged checkout. Keep synthetic results and all runtime state outside the repository.
2. Describe the smallest changed decision and show a relevant refusal. Use the [API](evaluation/enterprise/API.md) and [recovery guide](evaluation/enterprise/OPERATIONS.md) to distinguish a fresh result from an older job.
3. Expect the fixed baseline check to flag edits to original files. Never silence it by excluding a modified input. For a new source edition, review the manifest, corresponding sources and [notices](THIRD_PARTY_NOTICES.md), refresh the inventory and baseline together, rebuild and check the served source. Preserve the earlier revision.
4. Read [contribution rules](CONTRIBUTING.md), [governance](GOVERNANCE.md) and [security reporting](SECURITY.md) before sharing a change. A diff with invented inputs and clear limitations is more useful than an unfiltered log.
