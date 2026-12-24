# SOULDEX Enterprise · local evaluation

**Can one person propose a calculation, a second approve it and a third inspect the audit without seeing the ledger?** Exercise the 0.28.0 gateway on a fictional eight-row public budget. The operator and four disposable accounts share one local receiver. No identity provider, account signup, customer data, model or payment is needed.

[What you can verify](#what-you-can-verify) · [Operation and recovery](OPERATIONS.md) · [API](API.md) · [Synthetic ledger](allocations.csv) · [Operator reference](../../docs/ENTERPRISE-PILOT.md)

## First success

Start in the extracted source root containing `Cargo.lock`. Use a POSIX shell. Have Python 3.11 and OpenSSL on PATH. For a source build also have Cargo, Rust, the host linker, Python 3 and the locked Cargo dependencies cached locally. Building can take longer on an unprepared machine. The service binds only to a temporary IPv4 loopback port. This pilot creates disposable users and synthetic data, stops the service, makes a cold copy and starts a second service on the copy.

~~~sh
CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0 cargo build --offline --locked -j 1 -p souldex-enterprise
python3 -IBS evaluation/enterprise/pilot.py --binary target/debug/souldex-enterprise \
  --report integrity.json --html integrity.html
~~~

This source package requires the build and the `--binary` argument. Only use an executable from a verified local source. The validator compares the exact ZIP served at `GET /source` with this checkout. Start with the matching files and an empty output location. Each invocation refuses to replace an existing report. Use new output names for the next run. Open the generated HTML directly, even without a network connection. It is a record of the run. The service stops automatically.

For a quick check, find `planner_verify_source: 200` and `auditor_verify_source: 403` in the JSON. An anonymous audit request must return 401. Recovery must restore the same source and audit chains. The basic path checks source integrity and permissions only.

## Run the approved calculation

On Apple silicon macOS choose a separately authorized standalone worker or a sealed Desktop runtime. Follow the [offline worker requirements](../../crates/enterprise/DEPLOYMENT.md#standalone-managed-runtime) before using a standalone capsule. Obtain its exact manifest SHA-256 through your administrator's independent review.

~~~sh
binary=target/debug/souldex-enterprise
standalone_runtime=/approved/runtime
"$binary" verify-standalone-runtime "$standalone_runtime" "$trusted_manifest_sha256" &&
  python3.11 -IBS evaluation/enterprise/pilot.py --binary "$binary" \
    --standalone-runtime "$standalone_runtime" --standalone-digest "$trusted_manifest_sha256" \
    --report finance.json --html finance.html
~~~

For the signed option, use a separately provided, sealed `SOULDEX.app` and Python 3.11 from Homebrew on Apple silicon. See [host requirements](OPERATIONS.md#host-requirements) before running. Set `APP` to the path to that local bundle. The command reads its DataRuntime and validates the seal. It never starts the Desktop UI or reads its conversation history.

~~~sh
python3.11 -IBS evaluation/enterprise/pilot.py --binary target/debug/souldex-enterprise \
  --app "$APP" --report finance.json --html finance.html
~~~

The planner proposes a net allocation metric. Its own approval attempt must fail. An independent reviewer checks the exact definition and approves it. The planner runs it twice for each fiscal year with one idempotency key per year. The second request must return the same receipt. The observer can read the source grant but cannot run the metric or open the planner’s result. The auditor may inspect the workspace activity.

| Fiscal year | CSV lines including header | Calculation in ILS | Included / total |
| --- | --- | ---: | ---: |
| 2024 | 2–4 | 12,000.50 + 4,500.00 − 500.50 = 16,000.00 | 3 / 8 |
| 2025 | 5–7 | 14,000.00 + 4,600.25 − 600.25 = 18,000.00 | 3 / 8 |

The client subtracts the two verified totals to obtain **+2,000.00 ILS**. The USD entry on line 8 and the 2026 entry on line 9 are outside both selections. The script recomputes each total with Python decimal arithmetic and compares the exact authorized report and on-disk receipt. A restored copy has a new physical identity. The script records whether an old result can reopen and requires a fresh authorized calculation to return the same 2025 total. Never replace a stored receipt to force agreement.

## Release and recover a report

Use the same approved gateway and worker for the [synthetic ministry workflow](../../crates/enterprise/DEPLOYMENT.md#reproduce-the-synthetic-ministry-workflow). It checks the independent review of an exact payment CSV and JSON artifact pair, recovers the released bytes after a service restart and requires a fresh authorized calculation on the cold copied source.

## Reconcile personnel and payments

Use fictional staffing entitlements and payment transfers. Staff have stable identifiers. Each effective-date change has its own assignment key, and payment rows refer to the exact assignment version. An operator sets these versions and both input schemas explicitly. The service groups the approved records for the requested payroll date and currency. The requested date and currency select rows from those reviewed versions.

The example uses May and June selections and separates a stale assignment reference from an unknown reference. The expected delta is zero in May and −39.44 ILS in June. The June result has two equal groups, one amount mismatch, one entitlement without a matching payment and two payments without a matching entitlement. A duplicate transfer key makes the reconciliation ambiguous, even when its duplicate row is outside the selected date and currency.

Run the fixture with the [independently approved standalone worker](../../crates/enterprise/DEPLOYMENT.md#standalone-managed-runtime). The requester and reviewer use separate disposable identities. The reviewer checks the exact file hashes and the requester releases the CSV and JSON files. The fixture verifies the original consumption during recovery and checks that revocation of the personnel grant prevents another delivery. Its independent row accounting uses the input digests and row positions. The grouped export contains aggregate evidence and source pins.

Run this from the unpacked source kit. Supply the archive and offer checksums from a separately trusted release record, the reviewed built gateway digest and the operator-approved worker digest. Keep the evidence directory private and choose a path that does not already exist.

~~~sh
python3.11 -IBS crates/enterprise/tests/personnel_workflow_http.py run \
  --archive "$source_zip" --archive-sha256 "$trusted_source_sha256" \
  --offer-sha256 "$trusted_offer_sha256" \
  --binary "$binary" --approved-binary-sha256 "$trusted_binary_sha256" \
  --runtime "$standalone_runtime" --approved-worker-sha256 "$trusted_manifest_sha256" \
  --output "$private_evidence"
~~~

## Recover a financial report in the workspace

Copy the approval ID before releasing a report. If the release reply is lost, sign in with the requesting account, select the original authorized source and open **Financial reports**. Enter the approval ID and choose **Check financial approval status**. If the original release succeeded, choose **Recover released financial files** and download the approved CSV and JSON files. The service checks the current source, permissions and original approval each time.

Reproduce this with the approved standalone worker from the earlier walkthrough, a prepared Playwright installation resolvable by Node, Python 3.14, an approved local Chromium executable and a private output directory.

~~~sh
CHROMIUM_BIN="$chromium" node crates/enterprise/tests/workspace_browser.mjs \
  --binary "$binary" --runtime "$standalone_runtime" --standalone-digest "$trusted_manifest_sha256" \
  --finance-report-navigation --screenshots "$private_captures"
~~~

The fixture uses disposable loopback identities and a synthetic four-row ledger. It drops the reply after the native release commits, reloads the workspace, checks an incorrect source and recovers the original release from the new destination. Review and download remain in the production screens. Compare the receipt and both downloaded file hashes. The fixture also checks Hebrew layout and the effect of revoking the export grant.

## What you can verify

| Capability | Scope |
| --- | --- |
| Source | The Rust workspace, CLI administration, bundled browser assets, source ZIP builder and tests are included. Registry sources and platform tools are supplied by the operator. |
| Gateway | The 0.28.0 release verification records the native integrity and JSON Lines checks for Linux x86-64 and Apple silicon. The pilot uses local HTTP on a kernel-selected loopback port and a new disposable test issuer. No static passwords or owner signing material. |
| Finance | See the separate Apple silicon macOS qualification for gateway 0.23.0. The optional standalone or sealed Desktop worker remains Apple silicon macOS only. The Linux qualification covers the native gateway. |
| Recovery | Cold backup on one machine, byte-for-byte copy, audit-chain comparison and fresh run. Historical result availability can change when files move. No cross-host or live database restore qualification. |
| Browser | The generated report is offline. The managed web workspace is included in source and requires its own identity integration. This walkthrough uses the API. |
| Deployment | Local evaluation only. Multi-tenant production, external identity, TLS deployment, high availability, real customer data, Windows and larger workloads remain outside this release scope. |

### Version and contribution

Enterprise 0.28.0 has its own version number, separate from Desktop. The evaluation adds a package-local pilot, fixture and reader without changing runtime APIs. For a reproduction, provide the gateway version, OS family, mode, one failing step and expected status. Use fictional inputs only. Omit identifiers, accounts, paths, receipts, logs and tokens. Send private security reports through the project’s authorized security channel. Keep the service offline if that channel is unavailable. Never file a public report containing sensitive details.

Yochai Akoka · first-party software AGPL-3.0-only. Original non-code material CC BY 4.0 with names, logos and trademarks excluded. [Software license](../../LICENSE) · [Third-party notices](../../THIRD_PARTY_NOTICES.md). Runtime dependencies retain their terms. [Voluntary support](../../SUPPORT.md) has no effect on access, source availability or findings. You can [sponsor monthly](https://github.com/sponsors/yochaiak?frequency=recurring), [give once](https://github.com/sponsors/yochaiak?frequency=one-time) or [sponsor as an organization](https://yochaiak.github.io/soul-research/support.html#organization). Review the recipient on [GitHub Sponsors](https://github.com/sponsors/yochaiak).
