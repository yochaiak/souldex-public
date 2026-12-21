# Evaluation interface

The [driver](pilot.py) is a complete example of calls against the supplied Enterprise service. Its HTTP client opens only `127.0.0.1`. Each run creates new storage and chooses a free port. No raw data is sent to a model. All sample subjects belong to the synthetic tenant `training` and workspace `public-services`.

## Inspect JSON Lines structure

- `POST /v1/jobs/schema-jsonl`
- `POST /v1/jobs/schema-jsonl/status`

Keep the job and its source under current authorization when requesting status. Clear any previous result during revalidation or after refusal. Parse the path as an ordered list of literal keys. Report metadata can itself be sensitive. See the [worked example](../../docs/JSONL.md).

## Compare two inspected JSON Lines sources

When the workspace advertises `jsonl_schema_comparison`, send an authenticated `POST /v1/jobs/schema-jsonl/compare` with `baseline` and `comparison`. Each contains the original `receipt_sha256` and a `lookup` of `tenant`, `workspace`, `source` (`id`, `version`, `acl_revision`), and `job_id`. Use different sources and jobs owned by the same member in the same workspace. The returned `baseline` and `comparison` are the original completed views in the requested order; `policy_revision` is current. Hide stale results while revalidating and upon refusal. The route creates no new analytical job or receipt. [Run the local synthetic comparison](../../docs/JSONL-COMPARISON.md).

## Reopen a completed document search

With the `document_search_reopen` capability, submit the saved code as a JSON object to `POST /v1/document-search/reopen` under the original owner's current authorization.

| Fields | Required match |
| --- | --- |
| `tenant`, `workspace`, `policy_revision` | Current workspace and policy |
| `search_id`, `job_id`, `receipt_sha256` | Completed search and its original receipt |
| `documents`, `limit` | Original ordered source references and formats, with the same quotation limit |

Each document contains `source` (with `id`, `version` and `acl_revision`) and `format` (`text`, `markdown` or `pdf`). Send the unchanged code. The gateway obtains the original phrase from the receipt after validating the owner and the authorized scope. A successful response contains `plan` and `view`. Check both against the request before display. Hide earlier results during verification and on refusal.

Protect the code as workspace metadata. The response also contains the original phrase and may contain quotations. See the [workspace walkthrough](../../docs/ENTERPRISE-PILOT.md#reopen-a-verified-search).

## Suggest a document format

Send an authenticated `POST /v1/document-search/detect-formats` for the ordered sources selected for automatic detection. Exclude the search phrase and manually selected files. Treat every hint as provisional. Verify the returned references before displaying the proposed selection. Confirmation remains a separate action.

The gateway checks access, versions, worker availability and a digest of each complete file. It inspects up to 8,192 initial bytes for format hints. A suggestion creates no search job or receipt. The reader can still reject the full document. See [boundary cases](../../docs/FORMAT.md).

## Compare two saved searches

The workspace checks that both searches cover the same sources before using the existing search reopen route for each receipt. A different selection stops the comparison locally. The comparison stays in memory and depends on current permissions. It creates no new search job and grants no report approval. See [the two-search example](../../docs/COMPARISON.md).

## Recover an approved comparison

A comparison export requires its own approval. Use both completed searches in the reviewed order. Keep both original receipts and the same ordered source selection. A single-report approval cannot release the comparison.

The gateway adds these approval routes for the paired export.

- `POST /v1/approvals/approve-document-comparison`
- `POST /v1/approvals/recover-document-comparison`
- `POST /v1/approvals/release-document-comparison`
- `POST /v1/approvals/request-document-comparison`
- `POST /v1/approvals/review-document-comparison`
- `POST /v1/approvals/status-document-comparison`

Check both files together. `document-search-comparison.csv` gives the counts per source. `document-search-comparison-evidence.json` preserves the original evidence for both searches. The artifact limit is 512 KiB. If a reply is lost, check the original approval and recover the committed release. A second release is refused. Changed evidence or withdrawn access can block recovery. See [the paired walkthrough](../../docs/PAIRED.md).

## Return to a report

The workspace uses the existing search reopen and document approval status routes. The combined code is private client metadata. Do not send the entire code as a search locator. Recheck the locator first, then the actual owner, ordered selection, approval, policy, action and artifact. Keep the original result separate from the authorization to recover files. See [the reload example](../../docs/REPORT-REOPEN.md).

## Release a document report

With `document_report_exports` available, send authenticated JSON by `POST` under `/v1/approvals/`. Start with the [original search locator](#reopen-a-completed-document-search) for a completed text, Markdown, PDF text-layer or mixed search. Keep the original owner and the independent reviewer in separate sessions.

| Route suffix | Caller | JSON body |
| --- | --- | --- |
| `request-document` | Original owner with export access | `locator`, a fresh `approval_key` of 32 lowercase hexadecimal characters and `ttl_seconds` from 1 through 86400 |
| `status-document` | Requester | Lookup object |
| `review-document` | Independent reviewer | Lookup object |
| `approve-document` | Independent reviewer | `lookup` and the reviewed `action_sha256` |
| `release-document` | Requester | Lookup object |
| `recover-document` | Requester | `lookup` and `expected_consumption_receipt_sha256` from the committed release |

The lookup object contains `tenant`, `workspace`, ordered `sources` with each source's `id`, `version` and `acl_revision`, `approval_id` and `expected_document_receipt_sha256`. Use the original document receipt for the lookup and the distinct consumption receipt for recovery. Treat the approval code as private metadata. Check the action, artifact, file hashes and full ordered source set before approving. Reject any disagreement.

A successful release delivers `document-search-citations.csv` and `document-search-evidence.json`. Preserve the CSV cell prefixes and the original bytes of both files. The 512 KiB artifact limit applies to the complete artifact. If the response is lost, check status before attempting recovery. Recovery requires a current valid decision, source access and unchanged evidence. It cannot restore revoked access or create a second consumption.

See the [two-account walkthrough](../../docs/ENTERPRISE-PILOT.md#release-a-document-report). Keep the original and consumption receipts, approval codes and downloaded data private.

## Single-source recovery

Use `POST /v1/approvals/status-finance` or `POST /v1/approvals/status-quality` with the original `tenant`, `workspace`, `source` and `approval_id`. The original requester can recover a release only if that approval was consumed and remains valid.

Post the following three fields to `/v1/approvals/recover-finance` or `/v1/approvals/recover-quality` as appropriate.

| Request field | Value |
| --- | --- |
| `lookup` | The exact status request including the source version and ACL revision |
| `expected_artifact_sha256` | `operation.artifact_sha256` from the original approval, checked against current status |
| `expected_consumption_receipt_sha256` | `consumption.receipt_sha256` from current status |

The first digest identifies the whole artifact. The second identifies its recorded release. Neither can substitute for the other. Compare the finance files or the quality result with the original approval. See [the recovery walkthrough](../../docs/ENTERPRISE-PILOT.md#recover-a-finance-or-quality-report).

## Grouped report approval

Use a managed session advertising `grouped_report_exports`. These are POST requests under `/v1/approvals/`. A lookup contains `tenant`, `workspace`, `sources` in baseline then comparison order and `approval_id`. Use the same immutable source references, including version and ACL revision. For requester status and release, include `expected_record_receipt_sha256`. A reviewer may supply it to require the same exact receipt.

| Endpoint | Actor and input | Result |
| --- | --- | --- |
| `request-grouped` | Owner supplies the completed `plan`, a unique 32-character lowercase hexadecimal `approval_key` and `ttl_seconds` from 1 to 86400 | Approval, original receipt digest and file manifests |
| `pending-grouped` | Reviewer supplies `tenant`, `workspace`, ordered `sources`, `limit` and `after` | Matching metadata and a continuation cursor. Follow `next_after` even when filtering leaves an empty page. |
| `review-grouped` | Independent reviewer supplies a lookup | Exact artifact for inspection |
| `approve-grouped` | Independent reviewer supplies `lookup` and the reviewed `action_sha256` | Decision on those precise bytes |
| `status-grouped` | Requester supplies a lookup with receipt digest | Decision and consumption status |
| `release-grouped` | Requester supplies that same lookup after approval | Approved files and one durable consumption receipt |
| `recover-grouped` | Original requester supplies `lookup` with record digest and a top-level `expected_consumption_receipt_sha256` from current status | Same artifact and consumption receipt while the decision remains valid |

To recover a delivery, post the exact status lookup, including `expected_record_receipt_sha256`, under `lookup`. Copy the other digest from `consumption.receipt_sha256`. Do not interchange these hashes. A successful recovery keeps the original action, files and consumption record. The server checks the ordered source pair, current rights, decision expiry, signing leases, metric definitions and exact job again. See [interrupted delivery](../../docs/ENTERPRISE-PILOT.md#recover-an-interrupted-delivery).

The [walkthrough](../../docs/ENTERPRISE-PILOT.md#release-a-grouped-report) explains how to check the files and handle an interrupted release. The allocation pilot alone cannot exercise this workflow.

## Grouped records

When the session advertises `grouped_record_reconciliations`, the [record endpoints](../../docs/ENTERPRISE-PILOT.md#grouped-parent-key-reconciliation) accept `comparison_group_key` alongside the existing operands. Preserve the exact selected field in the request for status, cancellation and replay. For one-to-one matching, omit the field. The aggregate endpoints reject a grouping key.

The response separates group coverage from child row coverage in `result.grouping`. Keep decimal amounts and counts as strings. An empty selection has a null sum. The example uses a separate managed worker and two synthetic sources. The allocation pilot below does not run it.

## Mixed retrieval

The optional [mixed search](../../docs/ENTERPRISE-PILOT.md#mixed-document-search) uses a separate literal search fixture and a verified PDF worker. The allocation pilot below does not exercise document retrieval.

## Flow

1. Local administration writes accounts, roles, an immutable CSV object, its digest and explicit source grants. The process reads identity configuration at startup. The operator alone has direct CLI access to storage.
2. HTTP authenticates a disposable access token and derives the actor. The typed finance API checks source grants and a second actor reviews the exact definition. A permitted request executes against the separately supplied data worker. Exact totals are returned with a receipt reference.
3. The driver checks the receipt digest, definition, decimal total, idempotent retry and role denials. A stopped-service copy is reopened by a fresh process. The script checks its audit and runs a new job. Neither receipt bytes nor access tokens appear in the HTML.

| Transport | Purpose | Example decision |
| --- | --- | --- |
| Local stdin · `admin` | Account, role, source, grant and audit operations | Administrator only |
| GET `/health` | Readiness and operating mode | 200 |
| GET `/source` | Build-time Enterprise source ZIP | 200 without authentication. Every listed file must match. |
| POST `/v1/jobs/verify-source` | Verify the granted immutable source | Planner 200, auditor 403 |
| POST `/v1/audit/events` | Read workspace activity | Auditor 200, planner 403, anonymous 401 |
| POST `/v1/metrics/propose` | Submit a typed definition for review | Planner 200 |
| POST `/v1/metrics/review` and `/approve` | Inspect and approve the exact definition digest | Reviewer 200, planner approval 403 |
| POST `/v1/metrics/run` | Run an approved version for one period | Planner 200, observer 403 |
| POST `/v1/metrics/status` | Reopen that job under the same authorization | Owner 200 when verified, observer 403 |
| POST `/v1/metrics/list` | Confirm restored catalog | Planner 200 |

Use the [full finance API](../../docs/ENTERPRISE-PILOT.md#managed-finance-and-approvals) for exact field and policy requirements. The script never treats a rejected or missing calculation as zero. Authorization failures, version conflicts and unverified sources require a review of the current state before any retry.

## Interpreting the outputs

`--report` writes synthetic JSON and `--html` creates a static view. Both refuse to replace an existing file. `run_wall_ms` measures one local client request including minting a short-lived local token, submission and response. It excludes separate preparation and subsequent independent receipt checks. `total_wall_ms` includes both service lifetimes and restoration. It excludes compilation, final report rendering and process startup before the driver begins measuring. The driver returns nonzero on a failed invariant. Timings describe a single run and are unsuitable for capacity planning.

## Local runtime diagnosis

The [verify-runtime command](../../crates/enterprise/DEPLOYMENT.md) is a local process check. It takes a sealed runtime directory and returns a bounded JSON status. It opens no HTTP port, grants no access and reads no organizational document.

## Standalone worker selection

The gateway adds two local commands, `verify-standalone-runtime` and `serve-standalone`. Both require a runtime root and independently trusted manifest digest. These are process arguments. Never send the digest or a runtime path through a workspace form. Browser authorization and the anonymous source endpoint keep their existing roles. See the [operator procedure](../../crates/enterprise/DEPLOYMENT.md#standalone-managed-runtime).
