# SOULDEX Enterprise 0.28.0

**Source edition · local evaluation with invented budget data**

Reconcile synthetic staffing entitlements and payments by approved assignment version. A separate reviewer can approve exact grouped CSV and JSON reports, and the requester can recover released files while both sources remain authorized. A separately approved Apple silicon runtime is required.

[Personnel and payments walkthrough](evaluation/enterprise/README.md#reconcile-personnel-and-payments) · [Current-policy recovery](crates/enterprise/RESTORE-RECONNECT.md) · [Queue limits](crates/enterprise/DEPLOYMENT.md#limit-the-waiting-queue)

**New in 0.28.0.** The workspace keeps your selected source after a refresh and offers recovery when the reply to a release is lost. The gateway bundles a newer SQLite that closes a memory exposure. [All changes](CHANGELOG.md)

Use the native gateway for integrity and JSON Lines inspection on the documented Linux x86-64 receiver. Review the verification attached to this release for the operating system, toolchain and exercised scope. Managed finance and PDF use a separate approved Apple silicon macOS runtime.

Can one person propose a calculation, another approve it and a third check the audit without seeing the ledger? Start with [eight invented rows](evaluation/enterprise/allocations.csv) and the [operator walkthrough](evaluation/enterprise/README.md). The exercise uses a temporary local gateway and disposable identities. No model, external login or payment is required.

[Build offline](BUILD.md) · [API](evaluation/enterprise/API.md) · [Recovery](evaluation/enterprise/OPERATIONS.md#backup-upgrade-and-rollback) · [Contribute](CONTRIBUTING.md) · [Security](SECURITY.md) · [Support the work](SUPPORT.md)

## Reconnect a restored service

Compare a stopped restore against the independently approved current authorization checkpoint before opening the loopback listener. [Follow the guarded offline restore procedure](crates/enterprise/RESTORE-RECONNECT.md).

## Who can release the report?

In the managed workspace, select the original authorized source and open **Financial reports** to check an approval ID or recover the exact previously released files. [Run the standalone browser exercise](evaluation/enterprise/README.md#recover-a-financial-report-in-the-workspace).


[Follow a two-person review](docs/ENTERPRISE-PILOT.md#release-a-grouped-report) with synthetic invoices and payments. The requester proposes an exact CSV and JSON pair. A second person checks the source order, totals and file hashes before approval. Only the requester can release the approved files. This exercise requires a separately approved managed worker.

What if the browser loses the reply? [Recover the same files](docs/ENTERPRISE-PILOT.md#recover-an-interrupted-delivery) while the approval and both source permissions remain valid. The service checks the original receipt before returning the approved bytes again.

For a report from one source, [recover a finance bundle or a quality report](docs/ENTERPRISE-PILOT.md#recover-a-finance-or-quality-report). Start with the original approval ID. A successful recovery returns the original result and its receipt without consuming the approval again.

[Check the mobile approval form](docs/ENTERPRISE-PILOT.md#track-a-job-on-a-small-screen). Active controls stay in view. When the job ends the tracking panel scrolls with the page, leaving room to inspect a report or enter an approval ID.

## Do six payments settle four invoices?

[Follow the grouped example](docs/ENTERPRISE-PILOT.md#grouped-parent-key-reconciliation) with an approved worker. Six selected payments refer to three invoice numbers. Two of the four invoices have no selected payments. Two payments refer to a number outside the selected invoices. The full difference includes those payments.

You choose the reference from a reviewed schema. The server checks the relationship as supplied. It cannot establish what an invoice number means to the business.

## Search a note, a PDF and a policy together

[Try one literal search](docs/ENTERPRISE-PILOT.md#mixed-document-search) with an authorized PDF worker. In the synthetic HTTP example, the word `budget` occurs eight times on six lines. A limit of three shows two text lines and one PDF quotation. All three sources still contribute to the counts. The test also identifies a PDF page with no extracted text. The reader cannot tell whether that page contains words in an image.

Build this source revision before running the example. The earlier queue-only gateway and its matching source archive remain a separate pair.

**Need the same result after signing in again?** [Keep a reopen code](docs/ENTERPRISE-PILOT.md#reopen-a-verified-search) from the completed search. The original owner can use it while the receipt, sources and current permissions still match. Protect the code because it contains source identifiers.

**Need to share a verified result?** [Release a document report](docs/ENTERPRISE-PILOT.md#release-a-document-report) with an independent reviewer. The original requester can collect the exact approved CSV and JSON while every source remains authorized.

**Unsure which reader to use?** [Suggest a document format](docs/FORMAT.md) for the selected sources. Check the suggestions before confirming a search.

**Lost the reply to an approved report?** [Return after a reload](docs/REPORT-REOPEN.md). Check the current approval before explicitly recovering the earlier files.

**Do the same files contain both terms?** [Compare two saved searches](docs/COMPARISON.md). See how repeated words affect counts and why missing PDF text limits what you can conclude.

**Did the release succeed before the connection dropped?** [Recover the approved comparison](docs/PAIRED.md). Follow two search receipts through one independent approval, then check what happens after access changes.

**Is a dot part of a key?** [Read a JSON Lines structure report](docs/JSONL.md). Separate nested keys from literal names and count missing fields without displaying record values.

**What changed between two JSON Lines sources?** [Run the comparison locally](docs/JSONL-COMPARISON.md) with the gateway alone. It checks both complete schemas, current permission and exact receipt recovery.

## Sharing a worker

[Set or clear an optional waiting limit](crates/enterprise/DEPLOYMENT.md#limit-the-waiting-queue) on a disposable server built from this source. Choose a gateway with queue controls and the matching source offer. The example is local. No hosted service is included.

## Check the source

Obtain the archive digest through a separate trusted channel. Extract into an empty local directory. From the folder containing Cargo.lock, verify the listed files with Python 3.11 or newer. This step needs no compiler. It checks the inventory and does not authenticate the publisher.

~~~sh
python3 -IBS verify-kit.py
python3 -IBS evaluation/enterprise/pilot.py --help
~~~

This archive includes source and evaluation materials. The gateway embeds a separate [176-file source offer](releases/enterprise-files.txt) at `GET /source`. That endpoint remains available without authentication or sponsorship. The repository’s support information and the evaluation guide travel with the outer archive. There is no prebuilt executable, model or Desktop bundle here.

## Run locally

Check [host requirements](evaluation/enterprise/OPERATIONS.md#host-requirements) first. Bring a prepared Rust toolchain, linker, offline Cargo cache, Python 3 and OpenSSL. Build time depends on the host. Run each exercise in a fresh output location.

~~~sh
CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0 cargo build --offline --locked -j 1 -p souldex-enterprise
python3 -IBS evaluation/enterprise/pilot.py --binary target/debug/souldex-enterprise \
  --report integrity.json --html integrity.html
~~~

Open `integrity.html`. Check for an authorized source verification by the planner and a denied attempt by the auditor. This exercise checks source integrity, permissions and cold recovery. It does not calculate the budget totals.

### Optional budget calculation on Apple silicon macOS

An independently pinned [standalone worker](evaluation/enterprise/README.md#run-the-approved-calculation) can produce the local finance report without a Desktop installation. Use the same approved worker for the [ministry release and recovery exercise](evaluation/enterprise/README.md#release-and-recover-a-report).

The signed Desktop option uses a separately supplied, sealed SOULDEX 0.73.0 app with its matching runtime on a supported Mac. Set `APP` to the bundle’s full path.

~~~sh
python3.11 -IBS evaluation/enterprise/pilot.py --binary target/debug/souldex-enterprise \
  --app "$APP" --report finance.json --html finance.html
~~~

The two authorized totals are 16,000.00 ILS and 18,000.00 ILS. The client computes the 2,000.00 ILS increase. Inspect the source lines and refusals. The recorded cold restore returned HTTP 409 for an old job after file identity changed. A fresh authorized calculation returned the same 2025 total. Historical job access and recomputing an amount are separate checks. This exercise does not qualify a production deployment.

## Check the managed runtime and recovery

Use a gateway built from this revision. Before supplying the sealed runtime to a service, run the [local compatibility check](crates/enterprise/DEPLOYMENT.md#verify-a-local-candidate-before-starting-a-service).

~~~sh
target/debug/souldex-enterprise verify-runtime "$APP/Contents/Resources/DataRuntime"
~~~

A ready result covers the generated CSV quality and finance checks. An unavailable result gives a stage and reason. For a second, distinct exercise, the [synthetic ministry workflow](crates/enterprise/DEPLOYMENT.md#reproduce-the-synthetic-ministry-workflow) checks approval, reconciliation, permission loss and recovery. It uses thirteen ledger rows and two conflicting budget notes. No organization or customer supplied data.

## Evaluate a standalone managed worker

This source edition adds [explicit standalone verification](crates/enterprise/DEPLOYMENT.md#standalone-managed-runtime) and a [local comparison](crates/enterprise/DEPLOYMENT.md#repeat-the-comparison-locally) against a separately approved signed app. The gateway requires an independently trusted manifest digest for standalone work. The source archive includes the first-party worker scripts, gateway, tests, host checks and build instructions. Supply platform tools, registry dependencies and separately approved runtime components yourself. No trusted manifest, runtime capsule or compiled extension is distributed. The signed-app pilot above remains available.

The workspace keeps its direct source download. Expanding the optional support panel reveals a read-only GitHub Sponsors address in English and Hebrew. It sends no contribution request.

## Support independent maintenance

Yochai Akoka maintains SOUL independently. Voluntary contributions support reproducible examples, permission checks and clearer recovery instructions. You can [sponsor monthly](https://github.com/sponsors/yochaiak?frequency=recurring), [give once](https://github.com/sponsors/yochaiak?frequency=one-time) or [support as an organization](https://yochaiak.github.io/soul-research/support.html#organization). Review the recipient and amount on [GitHub Sponsors](https://github.com/sponsors/yochaiak). The same software, source and review process are available to everyone.

[Operator reference](docs/ENTERPRISE-PILOT.md) · [Release notes](CHANGELOG.md) · [Dependency inventory](releases/dependencies.csv) · [Notices](THIRD_PARTY_NOTICES.md)

Original software is licensed under [AGPL-3.0-only](LICENSE). Original non-code material is available under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), excluding names, logos and trademarks. Third-party terms remain separate.
