# Version history

## Enterprise 0.28.0 · keep your place, and a wider safety check

- When the reply to the release of a finance or grouped report is lost, the workspace asks the service what happened. If the files were released, it offers recovery of the same approved files. Before, it offered a second release, which the service refuses.
- A refresh of your access keeps the selected source, also when it is on a later page of the list. If you no longer have access to that source, nothing is selected. Before, the workspace selected the only remaining source without saying so.
- The gateway bundles SQLite 3.54.1 in place of 3.50.2. The older version can return stale process memory when a database is opened with a tampered write-ahead log ([RUSTSEC-2026-0459](https://rustsec.org/advisories/RUSTSEC-2026-0459)). Keep the service folder and its backups private in every version.
- [New tests](docs/ENTERPRISE-PILOT.md#check-tenant-separation-crash-recovery-and-queue-limits) cover three things an organization relies on. A member of another tenant is refused on every API route that works with tenant data, and each refusal is audited. An approval is used once, even when the gateway is killed during the release. The waiting queue holds its limits before and after a crash.
- The source check `tools/review_source.py` works on its own edition again. In 0.27.0 it stopped with an error.
- The stopped-copy upgrade and rollback now start from 0.27.0. The data worker is unchanged, so an existing worker approval stays valid.

## Enterprise 0.27.0 · governed personnel and payments evaluation

- Add a reproducible synthetic staffing and payments scenario to the ministry evaluation. Use explicitly versioned assignments and a separate decimal calculation to verify period totals, mismatches and exceptions.
- Exercise distinct requester and reviewer identities, exact CSV and JSON delivery, current source grants and one consumption across recovery. Keep individual source rows out of the grouped export.
- Document the supported stopped-copy upgrade and rollback procedure for the separately approved Apple silicon worker. Retain the native model-free Linux x86-64 and Apple silicon integrity paths.

## Enterprise 0.26.0 · managed saved-queue operations

- Document the shared managed saved-comparison queue and the optional pending ceiling per tenant. The release verification records observed outcomes for bounded synthetic workloads on Apple silicon.
- Qualify revocation, cancellation, pending-work recovery and current-policy stopped restore against the managed receiver. The reviewed checkpoint and approved worker digest are bound to the running configuration.
- Retain the native model-free Linux x86-64 and Apple silicon gateway paths.

## Enterprise 0.25.0 · synthetic connector and stopped-copy upgrade evaluation

- Document the read-only directory and source connector evaluation on Apple silicon, with scoped authorization, complete synthetic observations, replay, expiry, revocation and restart.
- Document the model-free stopped-copy upgrade from 0.24.0. Guarded startup requires an independently reviewed checkpoint bound to the exact 0.25.0 edition and current policy. Rollback uses the preserved 0.24.0 state and matching approved executable.
- Retain the model-free native Linux and Apple silicon integrity and JSON Lines paths. The separately approved managed worker scope stays Apple silicon macOS.

## Enterprise 0.24.0 · native Linux gateway evaluation

- Add a documented Linux x86-64 source path for the model-free native integrity and JSON Lines gateway. The release verification records offline build, corresponding source, authorization and current-policy stopped restore.
- Keep managed CSV, finance and PDF on the separate Apple silicon macOS worker path. Configured managed startup on Linux remains unavailable without falling back to an integrity service.
- Retain the existing runtime logic, locked registry dependencies and source and recovery contracts.

## Enterprise 0.23.0 - guarded offline restoration

Check a stopped restore against the independently approved current authorization checkpoint immediately before the gateway starts. Use an explicit loopback integrity or standalone mode.

## Enterprise 0.23.0 - financial reports in the workspace

Open Financial reports directly after selecting an authorized source. Check an existing approval and recover verified files without reopening the metrics catalog.

## Enterprise 0.23.0 - standalone finance evaluation

Use the local budget walkthrough with an independently pinned standalone worker. The synthetic ministry workflow verifies reviewed payment export and exact recovery after restart, and requires a fresh authorized receipt after physically copying the source.

## Enterprise 0.23.0 - compare JSON Lines schemas

The member can compare two independently completed and currently authorized native schema inspections after reload. The gateway reopens both original receipts without creating a new analytical job. The source kit includes a gateway-only synthetic comparison.

## Enterprise 0.23.0 - JSON Lines structure

- Inspect the structure of a complete authorized JSON Lines source. Distinguish literal paths, explicit nulls and missing fields.
- Keep the result hidden while a restored job is being checked. A malformed response cannot confirm an earlier display.
- Include the [structure guide](docs/JSONL.md) and three new code files in the 165-file source offer.

## Enterprise 0.23.0 - recover an approved comparison

- Request independent approval for one ordered pair of saved searches. Release a CSV of counts and JSON evidence for both searches together.
- Recover the same files after a lost response. The recorded exercise used the approval once. Recovery still requires access to every selected source.
- Include the paired export module and [recovery guide](docs/PAIRED.md) in the 161-file source offer.

## Enterprise 0.23.0 - compare two saved searches

- Compare literal matches for the same authorized source identities, versions and formats.
- Display matching lines, occurrences and PDF text gaps separately. Withhold the entire comparison if either receipt fails verification.
- Keep report approvals separate. Include the [comparison guide](docs/COMPARISON.md) in the 159-file source offer.

## Enterprise 0.23.0 - reopen a reviewed report

- Restore a report from the original workspace after a page reload. Check the search independently from the approval.
- Withhold file recovery if a reference changes or access is lost. Keep recovery explicit.
- Retain existing search codes, endpoints and schema. Include the [report guide](docs/REPORT-REOPEN.md) in the 158-file source offer.

## Enterprise 0.23.0 - suggest a reader before search

- Suggest a document format only for files the member explicitly selected for detection. Retain manual choices and source order.
- Verify the entire authorized file. Examine up to 8,192 initial bytes for a reader suggestion.
- Withhold confirmation when suggestions are incomplete or belong to another selection. A separate, confirmed search checks the full documents.
- Include the detection module and [format guide](docs/FORMAT.md) in the 157-file source offer.

## Enterprise 0.23.0 - release a document report

- Let a separate reviewer inspect and approve the exact files from a completed literal search.
- Deliver coverage and quotations as CSV with explicit cell types, alongside JSON containing the verified evidence. Check every source again at delivery.
- Recover the same files after an interrupted reply using the committed consumption receipt. Keep the existing receipt format and database schema.
- Include the report module in this edition's 155-file source offer.

## Enterprise 0.23.0 - reopen a verified search

- Reopen completed text, Markdown, PDF text-layer and mixed literal searches with a code the original owner chooses to retain.
- Recheck the ordered source versions, current permissions and receipt before showing the earlier result. The stored receipt format and database schema remain unchanged.
- Include the reopening module in this edition's 154-file source offer.

## Enterprise 0.23.0 - mobile job tracking

- Keep active job controls visible. Let completed jobs scroll above the approval form.
- Add a narrow-screen browser check and exercise expiry of a quality report download.
- Use this edition's matching source offer. Its 153 names are unchanged and its contents have changed.

## Enterprise 0.23.0 - single-source report recovery

- Recover a consumed finance bundle or quality report while the original approval and signing permissions remain live. Check the current source, report and receipt.
- Refresh the status before showing a saved release. Verify the quality result again before download.
- Pair this source edition with its 153-file offer. The earlier 152-file edition supported grouped recovery only.

## Enterprise 0.23.0 - interrupted grouped delivery

- Allow the original requester to recover the same two files after a lost reply while both sources and the original decision remain valid. A recovery preserves the consumption receipt.
- Use the matching 152-file source offer. The earlier 151-file edition had no grouped recovery endpoint.

## Enterprise 0.23.0 - ordered review of grouped reports

- Add independent review of a completed two-source comparison. Bind the inbox to the original source order. Check permission on each source before release.
- Offer the exact approved CSV and JSON together. Use the matching 151-file source offer. An interrupted delivery after consumption may require operator intervention.

## Enterprise 0.23.0 - grouped record comparison

- Choose an approved reference for matching several payment rows to one parent record. Inspect totals, unmatched groups and unmatched rows separately.
- Keep existing one-to-one requests unchanged by omitting the optional reference. Use the matching 149-file source offer for this gateway.

## Enterprise 0.23.0 - source evaluation with mixed document search

- Search UTF-8 text, Markdown and PDF text layers together under one shared quotation limit.
- Recheck authorization for every selected source before reopening a receipt. Pending native text jobs can need a fresh search ID after a reader change.
- Keep the queue controls, previous homogeneous endpoints and the standalone worker manifest format. This revision embeds 148 source paths.

## Enterprise 0.23.0 - source evaluation with an optional queue limit

- Add a persistent per-tenant ceiling for waiting comparisons while retaining the global limit of eight.
- Preserve authorized replay for previously submitted tasks. Keep the original queue when the limit is lowered.
- Rebuild the corresponding source offer and retain the original support route. A new gateway build is needed.

## Enterprise 0.23.0 · standalone source evaluation

- Added [standalone preflight and service modes](crates/enterprise/DEPLOYMENT.md#standalone-managed-runtime) with a required, independently supplied trust decision. The signed-app path remains separate.
- Added the local comparison fixture and policy checks. The 145-file source offer includes both. A matching new gateway build is required.
- Preserved the direct source download and the optional, selectable support address in English and Hebrew. No payment or account operation runs in the workspace.


## Enterprise 0.23.0 · evaluation packaging revision 2

- Added the [managed runtime check](crates/enterprise/DEPLOYMENT.md), disposable workflow tests and guidance in English and Hebrew for a job that cannot reopen after a physical copy.
- Preserved source identity checks and permission requirements. A new job on the restored copy requires independent authorization. The old receipt remains bound to the original object.
- Updated the embedded source inventory to 143 files. The diagnostic is available in a fresh build. The earlier executable and earlier source offer belong to revision 1.


## Enterprise 0.23.0 · source package with sponsorship information

- Added [voluntary sponsorship](SUPPORT.md), repository funding metadata and issue templates tailored to the synthetic budget exercise.
- Updated source-only setup instructions. The gateway, API, browser workspace and all 139 embedded source-offer inputs remain unchanged.


## Enterprise 0.23.0 · evaluation packaging revision 1

- Added a loopback driver with disposable accounts, approved synthetic finance, an independently calculated total, audit checks, a cold-copy restore and an offline HTML result.
- Added a separate source kit and a private Apple silicon evaluation build with local notice files and a read-only source check.
- Preserved the gateway API and storage schema. Desktop 0.73.0 is the tested separate runtime for managed operations. No client installation, model or production credentials are included.
- A copied managed object can make the previous job unreadable with HTTP 409. See [recovery](evaluation/enterprise/OPERATIONS.md#backup-upgrade-and-rollback). Test restoration before any real deployment.
